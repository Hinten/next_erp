/**
 * The store of product type schemas (`armazemDefinicoes.ts`) over the shared FakeDb: the
 * parameters text, the round trip, every way a stored copy is damaged (each read as absent),
 * the size cap measured AFTER gzip, and the two writes (a full `set`; a stamp under the read's
 * update time that rewrites the content, WITH its checksum, only when the groups changed and
 * fit). Every schema here is invented.
 */
import { promisify } from 'node:util';
import { gunzipSync, gzip } from 'node:zlib';

import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ESQUEMA_DEFINICAO_BYTES,
  PARAMETROS_DEFINICAO,
} from '@delfrance/integrations-amazon-sp-api';
import {
  type ConteudoDefinicaoAmazon,
  PARENTESCO_DEFINICAO_AMAZON,
  bytesDoDocumentoFirestore,
  idDefinicaoAmazon,
} from '@delfrance/schemas';

import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  type ChaveDefinicaoAmazon,
  MAX_BYTES_GUARDADOS_DEFINICAO,
  MAX_BYTES_INFLADOS_DEFINICAO,
  PARAMETROS_DEFINICAO_GUARDADOS,
  abrirConteudoDefinicao,
  cabeNoArmazemDefinicao,
  comprimirConteudoDefinicao,
  confirmarDefinicao,
  guardarDefinicao,
  lerDefinicaoGuardada,
} from './armazemDefinicoes';

// Several cases gzip about 1 MB: headroom for a busy machine, not a budget.
vi.setConfig({ testTimeout: 30_000 });

const comprimir = promisify(gzip);

const CHAVE: ChaveDefinicaoAmazon = {
  contaId: 'conta-amz-armazem',
  productType: 'TIPO_TESTE',
  parentesco: PARENTESCO_DEFINICAO_AMAZON.filho,
};
const CAMINHO = `definicoesAmazon/${idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.filho, 'TIPO_TESTE', 'conta-amz-armazem')}`;
const CHECKSUM = 'AbC+/teste==';

const CONTEUDO: ConteudoDefinicaoAmazon = {
  esquema: { type: 'object', properties: { campo_teste: { title: 'Campo de teste' } } },
  grupos: [{ id: 'grupo_teste', titulo: 'Grupo', descricao: null, atributos: ['campo_teste'] }],
};

/** A stored document as `guardarDefinicao` writes it, `over` applied last. */
async function docGuardado(over: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const conteudo = await comprimirConteudoDefinicao(CONTEUDO);
  return {
    ...CHAVE,
    parametros: PARAMETROS_DEFINICAO_GUARDADOS,
    checksum: CHECKSUM,
    versao: 'v1',
    displayName: null,
    conteudo,
    bytesRecebidos: 100,
    bytesGuardados: conteudo.byteLength,
    buscadoEmMs: 1,
    verificadoEmMs: 1,
    ...over,
  };
}

async function lerEAbrir(fake: FakeDb) {
  const lida = await lerDefinicaoGuardada(asDb(fake), CHAVE);
  return lida === null ? null : abrirConteudoDefinicao(lida.doc);
}

/** A document with its bytes as hex: the fake hands back a copy of another byte class. */
function emHex(doc: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const c = doc?.conteudo;
  return doc && { ...doc, conteudo: c instanceof Uint8Array ? Buffer.from(c).toString('hex') : c };
}

/** The stored copy as the service reads it, asserted present. */
async function lerPresente(fake: FakeDb) {
  const lida = await lerDefinicaoGuardada(asDb(fake), CHAVE);
  if (lida === null) throw new Error('sem documento');
  return lida;
}

describe('the parameters text', () => {
  it('is BUILT from the package constant, in its order', () => {
    expect(PARAMETROS_DEFINICAO_GUARDADOS).toBe(Object.values(PARAMETROS_DEFINICAO).join('|'));
    expect(PARAMETROS_DEFINICAO_GUARDADOS).toBe('A2Q3Y263D00KWC|LATEST|LISTING|ENFORCED|pt_BR');
  });
});

describe('the read: by id, and a damaged copy is an absent one', () => {
  it('a stored copy round-trips; an unknown extra key is still read', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado({ campoNovo: 'x' }));
    expect(await lerEAbrir(fake)).toEqual(CONTEUDO);
    expect(fake.leituras).toEqual([CAMINHO]);
  });

  it('absent: null', async () => {
    expect(await lerDefinicaoGuardada(asDb(new FakeDb()), CHAVE)).toBeNull();
  });

  it.each<[string, () => Promise<Record<string, unknown>>]>([
    ['bytes as a number list', () => docGuardado({ conteudo: [31, 139, 8] })],
    ['no checksum', () => docGuardado({ checksum: undefined })],
    [
      'another locale in the parameters',
      () => docGuardado({ parametros: PARAMETROS_DEFINICAO_GUARDADOS.replace('pt_BR', 'en_US') }),
    ],
    ['another conta inside', () => docGuardado({ contaId: 'outra-conta' })],
    ['another product type inside', () => docGuardado({ productType: 'OUTRO_TIPO' })],
    [
      'another parentage inside',
      () => docGuardado({ parentesco: PARENTESCO_DEFINICAO_AMAZON.pai }),
    ],
  ])('NEAR-MISS, the document: %s ⇒ absent', async (_c, montar) => {
    const fake = new FakeDb();
    const doc = await montar();
    fake.seed(CAMINHO, Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined)));
    expect(await lerDefinicaoGuardada(asDb(fake), CHAVE)).toBeNull();
  });

  it.each<[string, () => Promise<Uint8Array>]>([
    ['bytes that are not gzip', () => Promise.resolve(new Uint8Array([1, 2, 3, 4]))],
    ['gzip cut short', async () => (await comprimir(JSON.stringify(CONTEUDO))).subarray(0, 20)],
    ['an empty field', () => Promise.resolve(new Uint8Array(0))],
    [
      'valid JSON one byte over the inflate cap',
      () =>
        comprimir(
          JSON.stringify({ esquema: {}, grupos: [] }).padEnd(MAX_BYTES_INFLADOS_DEFINICAO + 1, ' '),
        ),
    ],
    ['text that is not JSON', () => comprimir('não é json')],
    ['bytes that are not UTF-8', () => comprimir(Buffer.from([0x7b, 0xff, 0x7d]))],
    [
      'a byte that is not UTF-8 inside a JSON string',
      () =>
        comprimir(
          Buffer.concat([
            Buffer.from('{"esquema":{"a":"'),
            Buffer.from([0xff]),
            Buffer.from('"},"grupos":[]}'),
          ]),
        ),
    ],
    ['JSON that is not an object', () => comprimir('[1,2]')],
    ['an array schema', () => comprimir(JSON.stringify({ esquema: [], grupos: [] }))],
    ['no groups', () => comprimir(JSON.stringify({ esquema: {} }))],
  ])('NEAR-MISS, the content: %s ⇒ absent', async (_c, bytes) => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado({ conteudo: await bytes() }));
    expect(await lerEAbrir(fake)).toBeNull();
  });

  it('pins the inflate cap: twice the download cap, 8 MiB', () => {
    expect(MAX_BYTES_INFLADOS_DEFINICAO).toBe(2 * MAX_ESQUEMA_DEFINICAO_BYTES);
    expect(MAX_BYTES_INFLADOS_DEFINICAO).toBe(8 * 1024 * 1024);
  });

  it('the inflate cap: exactly the cap still opens (anti-vacuity on the cap test)', async () => {
    const vazio = JSON.stringify({ esquema: { texto: '' }, grupos: [] }).length;
    const esquema = { texto: 'a'.repeat(MAX_BYTES_INFLADOS_DEFINICAO - vazio) };
    const json = JSON.stringify({ esquema, grupos: [] });
    expect(json.length).toBe(MAX_BYTES_INFLADOS_DEFINICAO);
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado({ conteudo: await comprimir(json) }));
    expect(await lerEAbrir(fake)).toEqual({ esquema, grupos: [] });
  });

  it('★ a Firestore failure is rethrown, never read as absent', async () => {
    const fake = new FakeDb();
    fake.falharLeitura(CAMINHO, grpc(14, 'UNAVAILABLE'));
    await expect(lerDefinicaoGuardada(asDb(fake), CHAVE)).rejects.toMatchObject({ code: 14 });
  });
});

describe('the size cap, after gzip', () => {
  it('900,000 compressed bytes fit; 900,001 do not', () => {
    expect(MAX_BYTES_GUARDADOS_DEFINICAO).toBe(900_000);
    expect(cabeNoArmazemDefinicao(900_000)).toBe(true);
    expect(cabeNoArmazemDefinicao(900_001)).toBe(false);
  });

  it('★ a document at the cap stays under Firestore’s 1 MiB', async () => {
    const doc = await docGuardado({ conteudo: new Uint8Array(MAX_BYTES_GUARDADOS_DEFINICAO) });
    expect(bytesDoDocumentoFirestore(CAMINHO, doc)).toBeLessThan(1024 * 1024);
  });

  it('★ an indented 1 MB document with a small compact form is stored: the size is the stored one', async () => {
    const fake = new FakeDb();
    const esquema = { linhas: Array.from({ length: 20_000 }, (_, i) => ({ campo: i % 7 })) };
    const recebido = JSON.stringify(esquema, null, 8).length;
    expect(recebido).toBeGreaterThan(1_000_000);
    const g = await guardarDefinicao(asDb(fake), CHAVE, {
      checksum: CHECKSUM,
      versao: null,
      displayName: null,
      conteudo: { esquema, grupos: [] },
      bytesRecebidos: recebido,
      buscadoEmMs: 2,
      verificadoEmMs: 1,
    });
    expect(g).toMatchObject({ guardada: true, grandeDemais: false });
    expect(g.bytesGuardados).toBeLessThan(MAX_BYTES_GUARDADOS_DEFINICAO);
    expect(fake.ler(CAMINHO)).toMatchObject({
      bytesRecebidos: recebido,
      bytesGuardados: g.bytesGuardados,
    });
  });

  it('★ a COMPACT form over the cap that gzips small is stored: the cap counts gzip bytes, not text', async () => {
    const fake = new FakeDb();
    const esquema = { linhas: Array.from({ length: 100_000 }, (_, i) => ({ campo: i % 7 })) };
    expect(JSON.stringify(esquema).length).toBeGreaterThan(MAX_BYTES_GUARDADOS_DEFINICAO);
    const g = await guardarDefinicao(asDb(fake), CHAVE, {
      checksum: CHECKSUM,
      versao: null,
      displayName: null,
      conteudo: { esquema, grupos: [] },
      bytesRecebidos: JSON.stringify(esquema).length,
      buscadoEmMs: 2,
      verificadoEmMs: 1,
    });
    expect(g).toMatchObject({ guardada: true, grandeDemais: false });
    expect(fake.escritas).toHaveLength(1);
  });

  it('over the cap after gzip: nothing written, an old copy left as it was', async () => {
    const fake = new FakeDb();
    const antigo = await docGuardado();
    fake.seed(CAMINHO, antigo);
    const esquema = { dados: textoIncompressivel(1_300_000) };
    const g = await guardarDefinicao(asDb(fake), CHAVE, {
      checksum: 'outro==',
      versao: null,
      displayName: null,
      conteudo: { esquema, grupos: [] },
      bytesRecebidos: 1_300_020,
      buscadoEmMs: 2,
      verificadoEmMs: 2,
    });
    expect(g.guardada).toBe(false);
    expect(g.grandeDemais).toBe(true);
    expect(g.bytesGuardados).toBeGreaterThan(MAX_BYTES_GUARDADOS_DEFINICAO);
    expect(fake.escritas).toEqual([]);
    expect(fake.ler(CAMINHO)?.checksum).toBe(CHECKSUM);
  });
});

describe('the writes', () => {
  it('a new schema: ONE full set, content and checksum together', async () => {
    const fake = new FakeDb();
    await guardarDefinicao(asDb(fake), CHAVE, {
      checksum: CHECKSUM,
      versao: 'v2',
      displayName: 'Rótulo',
      conteudo: CONTEUDO,
      bytesRecebidos: 10,
      buscadoEmMs: 3,
      verificadoEmMs: 2,
    });
    expect(fake.escritas.map((e) => [e.verbo, e.caminho])).toEqual([['set', CAMINHO]]);
    expect(fake.ler(CAMINHO)).toMatchObject({
      checksum: CHECKSUM,
      versao: 'v2',
      displayName: 'Rótulo',
      bytesRecebidos: 10,
      verificadoEmMs: 2,
      buscadoEmMs: 3,
    });
    expect(await lerEAbrir(fake)).toEqual(CONTEUDO);
    // The stored text is the COMPACT one: whitespace would only spend the cap.
    const bytes = fake.ler(CAMINHO)?.conteudo;
    if (!(bytes instanceof Uint8Array)) throw new Error('sem bytes');
    expect(gunzipSync(bytes).toString('utf8')).toBe(JSON.stringify(CONTEUDO));
  });

  it('★ the same groups: the stamp alone, the content NOT rewritten, under the read’s update time', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const g = await confirmarDefinicao(
      asDb(fake),
      CHAVE,
      await lerPresente(fake),
      CONTEUDO.esquema,
      {
        verificadoEmMs: 50,
        versao: 'v3',
        displayName: 'Rótulo',
        gruposNovos: null,
      },
    );
    expect(g.guardada).toBe(true);
    expect(fake.escritas).toHaveLength(1);
    expect(fake.escritas[0]).toMatchObject({ verbo: 'update', comPrecondicao: true });
    expect(Object.keys(fake.escritas[0]?.dados ?? {}).sort()).toEqual([
      'displayName',
      'verificadoEmMs',
      'versao',
    ]);
    // The answer's size is the one still stored; the label and the version are the new ones.
    const guardado = fake.ler(CAMINHO);
    expect(g.bytesGuardados).toBe(guardado?.bytesGuardados);
    expect(g.bytesGuardados).toBeGreaterThan(0);
    expect(guardado).toMatchObject({ verificadoEmMs: 50, versao: 'v3', displayName: 'Rótulo' });
  });

  it('★ changed groups with a COMPACT text over the cap that gzips small: the content IS rewritten', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const esquema = { linhas: Array.from({ length: 100_000 }, (_, i) => ({ campo: i % 7 })) };
    const gruposNovos = [{ id: 'novo', titulo: null, descricao: null, atributos: [] }];
    expect(JSON.stringify({ esquema, grupos: gruposNovos }).length).toBeGreaterThan(
      MAX_BYTES_GUARDADOS_DEFINICAO,
    );
    const g = await confirmarDefinicao(asDb(fake), CHAVE, await lerPresente(fake), esquema, {
      verificadoEmMs: 50,
      versao: null,
      displayName: null,
      gruposNovos,
    });
    expect(g).toMatchObject({ guardada: true, grandeDemais: false });
    expect(fake.escritas[0]?.dados).toHaveProperty('conteudo');
    expect(await lerEAbrir(fake)).toEqual({ esquema, grupos: gruposNovos });
  });

  it('★ changed groups: the content rewritten WITH its checksum and size, in the same write', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const gruposNovos = [{ id: 'novo', titulo: null, descricao: null, atributos: ['campo_teste'] }];
    await confirmarDefinicao(asDb(fake), CHAVE, await lerPresente(fake), CONTEUDO.esquema, {
      verificadoEmMs: 50,
      versao: null,
      displayName: null,
      gruposNovos,
    });
    expect(fake.escritas).toHaveLength(1);
    const dados = fake.escritas[0]?.dados ?? {};
    expect(Object.keys(dados).sort()).toEqual([
      'bytesGuardados',
      'checksum',
      'conteudo',
      'displayName',
      'verificadoEmMs',
      'versao',
    ]);
    expect(dados.checksum).toBe(CHECKSUM);
    expect(await lerEAbrir(fake)).toEqual({ esquema: CONTEUDO.esquema, grupos: gruposNovos });
  });

  it('a document deleted meanwhile is not recreated: `guardada: false`', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const lida = await lerPresente(fake);
    fake.apagar(CAMINHO);
    const g = await confirmarDefinicao(asDb(fake), CHAVE, lida, CONTEUDO.esquema, {
      verificadoEmMs: 50,
      versao: null,
      displayName: null,
      gruposNovos: null,
    });
    expect(g.guardada).toBe(false);
    expect(fake.ler(CAMINHO)).toBeUndefined();
  });

  it('a NOT_FOUND from the update is a missing document too: `guardada: false`, never a throw', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const lida = await lerPresente(fake);
    fake.falharEscrita(CAMINHO, grpc(5, 'NOT_FOUND'));
    const g = await confirmarDefinicao(asDb(fake), CHAVE, lida, CONTEUDO.esquema, {
      verificadoEmMs: 50,
      versao: null,
      displayName: null,
      gruposNovos: null,
    });
    expect(g.guardada).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a newer schema', { checksum: 'novo==', versao: 'v9', buscadoEmMs: 77 }],
    [
      'a copy labelled with other parameters by another deploy',
      { parametros: PARAMETROS_DEFINICAO_GUARDADOS.replace('pt_BR', 'en_US') },
    ],
  ])(
    '★ a document another writer replaced since the read (%s): NOTHING written, the winner’s copy whole',
    async (_c, vencedor) => {
      for (const gruposNovos of [
        null,
        [{ id: 'g', titulo: null, descricao: null, atributos: [] }],
      ]) {
        const fake = new FakeDb();
        fake.seed(CAMINHO, await docGuardado());
        const lida = await lerPresente(fake);
        const doOutro = await docGuardado(vencedor);
        fake.seed(CAMINHO, doOutro);
        const g = await confirmarDefinicao(asDb(fake), CHAVE, lida, CONTEUDO.esquema, {
          verificadoEmMs: 50,
          versao: 'v1',
          displayName: 'Rótulo',
          gruposNovos,
        });
        expect(g.guardada).toBe(false);
        expect(fake.escritas).toEqual([]);
        expect(emHex(fake.ler(CAMINHO))).toEqual(emHex(doOutro));
      }
    },
  );

  it('★ new groups over the cap: the stamp, version and label alone, the stored content and checksum kept', async () => {
    const fake = new FakeDb();
    const antigo = await docGuardado();
    fake.seed(CAMINHO, antigo);
    const esquemaGrande = { dados: textoIncompressivel(1_300_000) };
    const g = await confirmarDefinicao(asDb(fake), CHAVE, await lerPresente(fake), esquemaGrande, {
      verificadoEmMs: 50,
      versao: 'v4',
      displayName: 'Rótulo',
      gruposNovos: [{ id: 'novo', titulo: null, descricao: null, atributos: [] }],
    });
    expect(g).toMatchObject({ guardada: false, grandeDemais: true });
    expect(g.bytesGuardados).toBeGreaterThan(MAX_BYTES_GUARDADOS_DEFINICAO);
    expect(fake.escritas).toHaveLength(1);
    expect(Object.keys(fake.escritas[0]?.dados ?? {}).sort()).toEqual([
      'displayName',
      'verificadoEmMs',
      'versao',
    ]);
    expect(emHex(fake.ler(CAMINHO))).toMatchObject({
      checksum: CHECKSUM,
      conteudo: emHex(antigo)?.conteudo,
      bytesGuardados: antigo.bytesGuardados,
      verificadoEmMs: 50,
      versao: 'v4',
    });
  });

  it('a failed confirm is rethrown: only a lost precondition or a missing document is `false`', async () => {
    const fake = new FakeDb();
    fake.seed(CAMINHO, await docGuardado());
    const lida = await lerPresente(fake);
    fake.falharEscrita(CAMINHO, grpc(14, 'UNAVAILABLE'));
    await expect(
      confirmarDefinicao(asDb(fake), CHAVE, lida, CONTEUDO.esquema, {
        verificadoEmMs: 50,
        versao: null,
        displayName: null,
        gruposNovos: null,
      }),
    ).rejects.toMatchObject({ code: 14 });
  });

  it('a failed write is rethrown', async () => {
    const fake = new FakeDb();
    fake.falharEscrita(CAMINHO, grpc(7, 'PERMISSION_DENIED'));
    await expect(
      guardarDefinicao(asDb(fake), CHAVE, {
        checksum: CHECKSUM,
        versao: null,
        displayName: null,
        conteudo: CONTEUDO,
        bytesRecebidos: 1,
        buscadoEmMs: 1,
        verificadoEmMs: 1,
      }),
    ).rejects.toMatchObject({ code: 7 });
  });
});

/** `n` characters a deflate stream cannot shrink below ~3/4: a fixed xorshift, base64 letters. */
function textoIncompressivel(n: number): string {
  const letras = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let x = 0x9e3779b9;
  let s = '';
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    s += letras[(x >>> 0) % 64];
  }
  return s;
}
