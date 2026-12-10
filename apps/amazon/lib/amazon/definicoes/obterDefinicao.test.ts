/**
 * The definitions service (`obterDefinicao.ts`) over the shared FakeDb, a scripted `fetch` and
 * the REAL context loader (counted through a pass-through mock): every rung of the ladder with
 * its near-misses, the editor authorization, the route contract, the stamp, the download
 * places, the size cap, a damaged copy, a confirm that loses to another writer, and the search.
 *
 * After EVERY test: the global `fetch` was never called, every download place is free, and no
 * log line names the schema's link or its signature, a checksum, the seller id, a label, the
 * search text or a token. Every Amazon failure body echoes the link, the seller id and the
 * search text, so that scan covers the failures too. Every value here is invented.
 */
import { gunzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  CAMINHO_TIPOS_PRODUTO,
  MARKETPLACE_ID_BR,
  MAX_ESQUEMA_DEFINICAO_BYTES,
} from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  type GrupoDefinicaoAmazon,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  PARENTESCO_DEFINICAO_AMAZON,
  type ParentescoDefinicaoAmazon,
  erroDefinicaoAmazonSchema,
  idDefinicaoAmazon,
  respostaDefinicaoAmazonSchema,
  respostaTiposAmazonSchema,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { ConfigAmazonAusenteError } from '../core/erros';
import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '../core/valvulas';
import type { AmbienteAmazon } from '../env';
import { FalhaTarefaAmazonError } from '../notificacoes/notificacao';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  DIA_MS,
  HORA_MS,
  type LinhaDeLog,
  SEGREDOS,
  SPID_A,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
  textoDe,
  tokenDeAcesso,
} from '../testing/fixtures';
import { PARAMETROS_DEFINICAO_GUARDADOS, comprimirConteudoDefinicao } from './armazemDefinicoes';
import { comVagaDeDownloadDefinicao, downloadsDefinicaoEmCurso } from './clienteDefinicoes';
import {
  type AutorizacaoDefinicao,
  CLASSE_FALHA_NAO_NOMEADA,
  type DepsDefinicaoAmazon,
  FLUXO_DEFINICAO_AMAZON,
  FLUXO_TIPOS_AMAZON,
  type PedidoDefinicaoAmazon,
  type ResultadoDefinicaoAmazon,
  type ResultadoTiposAmazon,
  STATUS_DO_CODIGO_DEFINICAO_AMAZON,
  autorizarPeloEditor,
  buscarTiposDeProdutoAmazon,
  obterDefinicaoAmazon,
} from './obterDefinicao';

/** Every context load, counted through the REAL loader. */
const h = vi.hoisted(() => ({ cargas: 0 }));
vi.mock('../core/contexto', async (original) => {
  const real = await original<typeof import('../core/contexto')>();
  return {
    ...real,
    loadAmazonContext: (...args: Parameters<typeof real.loadAmazonContext>) => {
      h.cargas += 1;
      return real.loadAmazonContext(...args);
    },
  };
});

const CONTA = 'conta-amz-definicao';
const TIPO = 'TIPO_TESTE';
const CHILD = PARENTESCO_DEFINICAO_AMAZON.filho;
const CAMINHO_DOC = `definicoesAmazon/${idDefinicaoAmazon(CHILD, TIPO, CONTA)}`;
const CHECKSUM = 'AbC+/teste==';
const ROTULO = 'Rotulo plantado do tipo';
const ROTULO_GUARDADO = 'Rotulo plantado guardado';
const TEXTO_BUSCA = 'texto plantado da busca';
const ASSINATURA = 'assinaturaplantada0000';
const LINK = `https://bucket-plantado.s3.amazonaws.com/esquema-teste?X-Amz-Signature=${ASSINATURA}`;
/** What no log line may ever carry. */
const PLANTADOS = [
  LINK,
  ASSINATURA,
  'bucket-plantado',
  SPID_A,
  CHECKSUM,
  ROTULO,
  ROTULO_GUARDADO,
  TEXTO_BUSCA,
  ...SEGREDOS,
];

/** The editor switch ON, beside the read switch and the LWA pair. */
const AMBIENTE_EDITOR: AmbienteAmazon = {
  ...AMBIENTE_LIGADO,
  [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on',
};

function autorizacao(): AutorizacaoDefinicao {
  const a = autorizarPeloEditor(AMBIENTE_EDITOR);
  if (a === null) throw new Error('editor desligado no teste');
  return a;
}

const ESQUEMA = {
  $schema: 'https://json-schema.org/draft/2019-09/schema',
  type: 'object',
  properties: { campo_teste: { title: 'Campo de teste' } },
};
const ESQUEMA_GUARDADO = { ...ESQUEMA, guardado: true };
const GRUPOS = [
  { id: 'grupo_teste', titulo: 'Grupo de teste', descricao: null, atributos: ['campo_teste'] },
];

/** The definition answer of `tipo`, in the shape of the model; `over` replaces keys. */
function definicaoWire(tipo: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    metaSchema: { link: { resource: LINK, verb: 'GET' }, checksum: 'meta==' },
    schema: { link: { resource: LINK, verb: 'GET' }, checksum: CHECKSUM },
    requirements: 'LISTING',
    requirementsEnforced: 'ENFORCED',
    propertyGroups: {
      grupo_teste: { title: 'Grupo de teste', description: null, propertyNames: ['campo_teste'] },
    },
    locale: 'pt_BR',
    marketplaceIds: [MARKETPLACE_ID_BR],
    productType: tipo,
    displayName: ROTULO,
    productTypeVersion: { version: 'versao-nova', latest: true, releaseCandidate: false },
    ...over,
  };
}

/** An SP-API failure whose body ECHOES the link, the seller id and the search text. */
const erroSpApi = (status: number) => ({
  status,
  corpo: {
    errors: [
      {
        code: 'InternalFailure',
        message: `texto da Amazon ${LINK} ${SPID_A} ${TEXTO_BUSCA}`,
        details: LINK,
      },
    ],
    sellerId: SPID_A,
    itemName: TEXTO_BUSCA,
  },
});

/* -------------------------------------------------------------------------- */
/*                                 the scenario                               */
/* -------------------------------------------------------------------------- */

interface Roteiro {
  readonly status?: number;
  readonly corpo?: unknown;
  /** Runs while the request is in flight (a slow answer moves the clock). */
  readonly durante?: () => void;
}

type Download = (sinal: AbortSignal | undefined) => Promise<Response>;

const DOWNLOAD_OK: Download = () => Promise.resolve(new Response(JSON.stringify(ESQUEMA)));

interface Cenario {
  readonly fake: FakeDb;
  readonly log: ReturnType<typeof loggerEspiao>;
  /** Every request that reached the scripted fetch, in order. */
  readonly chamadas: string[];
  /** The `sellerId` and `itemName` of every definition read and search. */
  readonly consultas: (string | null)[];
  def: Roteiro[];
  busca: Roteiro[];
  downloads: Download[];
  ambiente: AmbienteAmazon;
  relogio: number;
  deps(): DepsDefinicaoAmazon;
  obter(over?: Partial<PedidoDefinicaoAmazon>): Promise<ResultadoDefinicaoAmazon>;
  buscar(busca?: string): Promise<ResultadoTiposAmazon>;
}

const cenarios: Cenario[] = [];

function proxima<T>(fila: T[]): T | undefined {
  return fila.length > 1 ? fila.shift() : fila[0];
}

/** A connected Amazon conta with a fresh credential, and no stored schema. */
function cenario(): Cenario {
  const fake = new FakeDb();
  seedConta(fake, CONTA, { selling_partner_id: SPID_A });
  seedCredencial(fake, CONTA);
  const log = loggerEspiao();
  const c: Cenario = {
    fake,
    log,
    chamadas: [],
    consultas: [],
    def: [{}],
    busca: [{}],
    downloads: [DOWNLOAD_OK],
    ambiente: AMBIENTE_LIGADO,
    relogio: AGORA_MS,
    deps: () => ({
      ambiente: c.ambiente,
      agora: () => c.relogio,
      logger: log.logger,
      gerarCorrelationId: () => 'corr-definicao-teste',
      fetch: (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/auth/o2/token') {
          c.chamadas.push('LWA');
          return Promise.resolve(tokenDeAcesso());
        }
        if (url.hostname.endsWith('.amazonaws.com')) {
          c.chamadas.push('DOWNLOAD');
          return (proxima(c.downloads) ?? DOWNLOAD_OK)(init?.signal ?? undefined);
        }
        if (url.pathname === CAMINHO_TIPOS_PRODUTO) {
          c.chamadas.push('BUSCA');
          c.consultas.push(url.searchParams.get('itemName'));
          const r = proxima(c.busca) ?? {};
          return Promise.resolve(respostaJson(r.status ?? 200, r.corpo ?? buscaWire()));
        }
        if (url.pathname.startsWith(`${CAMINHO_TIPOS_PRODUTO}/`)) {
          const tipo = url.pathname.slice(CAMINHO_TIPOS_PRODUTO.length + 1);
          c.chamadas.push(`GET ${tipo}`);
          c.consultas.push(url.searchParams.get('sellerId'));
          const r = proxima(c.def) ?? {};
          r.durante?.();
          return Promise.resolve(respostaJson(r.status ?? 200, r.corpo ?? definicaoWire(tipo)));
        }
        return Promise.reject(new Error(`rota não roteirizada: ${url.pathname}`));
      },
    }),
    obter: (over = {}) =>
      obterDefinicaoAmazon(
        asDb(fake),
        {
          integracaoId: CONTA,
          productType: TIPO,
          parentesco: CHILD,
          autorizacao: autorizacao(),
          ...over,
        },
        c.deps(),
      ),
    buscar: (busca = TEXTO_BUSCA) =>
      buscarTiposDeProdutoAmazon(
        asDb(fake),
        { integracaoId: CONTA, busca, autorizacao: autorizacao() },
        c.deps(),
      ),
  };
  cenarios.push(c);
  return c;
}

function buscaWire(): Record<string, unknown> {
  return {
    productTypes: [
      { name: TIPO, displayName: ROTULO, marketplaceIds: [MARKETPLACE_ID_BR] },
      { name: 'OUTRO_TIPO', displayName: null, marketplaceIds: [MARKETPLACE_ID_BR] },
      { name: 'TERCEIRO_TIPO', displayName: '  ', marketplaceIds: [MARKETPLACE_ID_BR] },
    ],
    productTypeVersion: 'versao-teste',
  };
}

/** A stored copy of `TIPO` for `CONTA`, confirmed at `verificadoEmMs`; `over` replaces fields. */
async function semear(
  c: Cenario,
  verificadoEmMs: number,
  over: Record<string, unknown> = {},
  grupos: GrupoDefinicaoAmazon[] = GRUPOS,
): Promise<void> {
  const conteudo = await comprimirConteudoDefinicao({ esquema: ESQUEMA_GUARDADO, grupos });
  c.fake.seed(CAMINHO_DOC, {
    contaId: CONTA,
    productType: TIPO,
    parentesco: CHILD,
    parametros: PARAMETROS_DEFINICAO_GUARDADOS,
    checksum: CHECKSUM,
    versao: 'versao-antiga',
    displayName: ROTULO_GUARDADO,
    conteudo,
    bytesRecebidos: 500,
    bytesGuardados: conteudo.byteLength,
    // Fetched an hour before it was last confirmed: an answer must read the CONFIRM clock.
    buscadoEmMs: verificadoEmMs - HORA_MS,
    verificadoEmMs,
    ...over,
  });
}

function ok(r: ResultadoDefinicaoAmazon) {
  expect(r.status).toBe(200);
  return respostaDefinicaoAmazonSchema.parse(r.corpo);
}

function erro(r: ResultadoDefinicaoAmazon | ResultadoTiposAmazon) {
  expect(r.status).not.toBe(200);
  const corpo = erroDefinicaoAmazonSchema.parse(r.corpo);
  // One status per code: the service answers the map the routes will read.
  const mapa: Readonly<Record<string, number>> = STATUS_DO_CODIGO_DEFINICAO_AMAZON;
  expect(r.status).toBe(
    corpo.code === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS ? 503 : mapa[corpo.code],
  );
  return corpo;
}

/** The service's own lines. */
function linhasDefinicao(c: Cenario): LinhaDeLog[] {
  return c.log.linhas.filter((l) => l.meta?.evento === 'definicao');
}

/** Its ONE line, asserted to be the only one. */
function aUnicaLinha(c: Cenario): LinhaDeLog {
  const linhas = linhasDefinicao(c);
  expect(linhas).toHaveLength(1);
  const [linha] = linhas;
  if (linha === undefined) throw new Error('sem linha');
  return linha;
}

/** The Amazon call lines (the observer's), asserted to exist. */
function linhasDeChamadaDo(c: Cenario): LinhaDeLog[] {
  const linhas = c.log.linhas.filter((l) => l.meta?.evento === 'chamada');
  expect(linhas.length).toBeGreaterThan(0);
  return linhas;
}

const contar = (c: Cenario, chamada: string) => c.chamadas.filter((x) => x === chamada).length;

let fetchGlobal: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.cargas = 0;
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  fetchGlobal = vi.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  expect(fetchGlobal).not.toHaveBeenCalled();
  fetchGlobal.mockRestore();
  expect(downloadsDefinicaoEmCurso()).toBe(0);
  for (const c of cenarios.splice(0)) {
    const texto = textoDe(c.log.linhas);
    for (const plantado of PLANTADOS) expect(texto, plantado).not.toContain(plantado);
  }
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
});

/* -------------------------------------------------------------------------- */
/*                               the authorization                            */
/* -------------------------------------------------------------------------- */

describe('the editor authorization', () => {
  it.each<[string, string | undefined]>([
    ['unset', undefined],
    ['blank', ''],
    ['ON', 'ON'],
    ['on with a space', 'on '],
    ['true', 'true'],
    ['dry-run', 'dry-run'],
  ])('NEAR-MISS: %s gives none', (_c, valor) => {
    expect(
      autorizarPeloEditor({ ...AMBIENTE_LIGADO, [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: valor }),
    ).toBeNull();
  });

  it('exactly `on` gives one, whatever the read switch says', () => {
    expect(autorizarPeloEditor({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on' })).not.toBeNull();
    // NEAR-MISS: the read switch alone opens nothing.
    expect(autorizarPeloEditor(AMBIENTE_LIGADO)).toBeNull();
  });

  it('★ a forged authorization is a TypeError before ANY read, in both services', async () => {
    const c = cenario();
    const forjada = { origem: 'editor' } as unknown as AutorizacaoDefinicao;
    await expect(c.obter({ autorizacao: forjada })).rejects.toBeInstanceOf(TypeError);
    await expect(
      buscarTiposDeProdutoAmazon(
        asDb(c.fake),
        { integracaoId: CONTA, busca: 'ab', autorizacao: forjada },
        c.deps(),
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(c.fake.leituras).toEqual([]);
    expect(c.chamadas).toEqual([]);
    expect(h.cargas).toBe(0);
  });

  it.each<[string, Partial<PedidoDefinicaoAmazon>]>([
    ['a lower-case product type', { productType: 'shirt' }],
    ['a product type with a dot', { productType: 'TIPO.TESTE' }],
    ['another parentage', { parentesco: 'FILHO' as ParentescoDefinicaoAmazon }],
    ['a conta id with a slash', { integracaoId: 'conta/outra' }],
  ])(
    '★ a definition request outside the route contract (%s): a TypeError before ANY read',
    async (_c, over) => {
      const c = cenario();
      await expect(c.obter(over)).rejects.toBeInstanceOf(TypeError);
      expect(c.fake.leituras).toEqual([]);
      expect(c.chamadas).toEqual([]);
      expect(h.cargas).toBe(0);
      expect(linhasDefinicao(c)).toEqual([]);
    },
  );

  it.each<[string, string]>([
    ['blank', '   '],
    ['one character', ' a '],
    ['201 characters', 'a'.repeat(201)],
  ])(
    '★ a search outside the route contract (%s): a TypeError before ANY read',
    async (_c, busca) => {
      const c = cenario();
      await expect(c.buscar(busca)).rejects.toBeInstanceOf(TypeError);
      expect(c.fake.leituras).toEqual([]);
      expect(c.chamadas).toEqual([]);
      expect(h.cargas).toBe(0);
    },
  );

  it('NEAR-MISS: a search text with edge spaces is the route’s: trimmed, then sent', async () => {
    const c = cenario();
    expect((await c.buscar(`  ${TEXTO_BUSCA}  `)).status).toBe(200);
    expect(c.consultas).toEqual([TEXTO_BUSCA]);
  });

  it('the authorization is a required parameter (compile-time)', () => {
    const c = cenario();
    const chamar = () =>
      obterDefinicaoAmazon(
        asDb(c.fake),
        // @ts-expect-error -- no authorization: refused by the type.
        { integracaoId: CONTA, productType: TIPO, parentesco: CHILD },
        c.deps(),
      );
    expect(typeof chamar).toBe('function');
  });

  it('pins the two flow names and the unnamed failure class', () => {
    expect([FLUXO_DEFINICAO_AMAZON, FLUXO_TIPOS_AMAZON, CLASSE_FALHA_NAO_NOMEADA]).toEqual([
      'definicao-produto',
      'tipos-de-produto',
      '<outro>',
    ]);
  });

  it('pins one status per code', () => {
    expect(STATUS_DO_CODIGO_DEFINICAO_AMAZON).toEqual({
      AMAZON_DEFINICAO_CONSULTA_INVALIDA: 400,
      AMAZON_DEFINICAO_EDITOR_DESLIGADO: 503,
      AMAZON_DEFINICAO_TIPO_DESCONHECIDO: 404,
      AMAZON_DEFINICAO_AMAZON_INDISPONIVEL: 503,
      AMAZON_DEFINICAO_CONTA_INDISPONIVEL: 503,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                          rung 1: a fresh stored copy                       */
/* -------------------------------------------------------------------------- */

describe('rung 1: a fresh stored copy', () => {
  it('★ calls OFF, a fresh copy: 200 with NO context, NO conta read and NO fetch', async () => {
    const c = cenario();
    c.ambiente = AMBIENTE_DESLIGADO;
    await semear(c, AGORA_MS - HORA_MS);
    const corpo = ok(await c.obter());
    expect(corpo).toMatchObject({
      productType: TIPO,
      displayName: ROTULO_GUARDADO,
      versao: 'versao-antiga',
      checksum: CHECKSUM,
      esquema: ESQUEMA_GUARDADO,
      grupos: GRUPOS,
      verificadoEmMs: AGORA_MS - HORA_MS,
      desatualizada: false,
    });
    expect(c.chamadas).toEqual([]);
    expect(h.cargas).toBe(0);
    expect(c.fake.leituras).toEqual([CAMINHO_DOC]);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'info',
      mensagem: '[amazon] definicao guardada',
      meta: {
        acao: 'definicao',
        resultado: 'guardada',
        conta: CONTA,
        fluxo: FLUXO_DEFINICAO_AMAZON,
        codigo: null,
        motivo: null,
        productType: TIPO,
        parentesco: CHILD,
        bytesRecebidos: 500,
        bytesGuardados: c.fake.ler(CAMINHO_DOC)?.bytesGuardados,
        naoGuardada: false,
      },
    });
  });

  it('24 h − 1 ms: still fresh, 0 calls', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - DIA_MS + 1);
    ok(await c.obter());
    expect(c.chamadas).toEqual([]);
  });

  it('NEAR-MISS: exactly 24 h: ONE definition read, and the same checksum downloads nothing', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - DIA_MS);
    const corpo = ok(await c.obter());
    expect(c.chamadas).toEqual([`GET ${TIPO}`]);
    expect(corpo).toMatchObject({ verificadoEmMs: AGORA_MS, desatualizada: false });
    expect(aUnicaLinha(c).meta).toMatchObject({ resultado: 'confirmada' });
  });

  it('NEAR-MISS: a stamp in the future is not fresh: ONE read, and the stamp is corrected', async () => {
    const c = cenario();
    await semear(c, AGORA_MS + HORA_MS);
    ok(await c.obter());
    expect(c.chamadas).toEqual([`GET ${TIPO}`]);
    expect(c.fake.ler(CAMINHO_DOC)?.verificadoEmMs).toBe(AGORA_MS);
  });

  it('a valid copy with an unknown extra key is still read', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - HORA_MS, { campoFuturo: 'x' });
    expect(ok(await c.obter()).esquema).toEqual(ESQUEMA_GUARDADO);
    expect(c.chamadas).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['bytes that do not inflate', { conteudo: new Uint8Array([1, 2, 3]) }],
    ['a wrong shape', { conteudo: 'texto' }],
    [
      'another locale in the parameters',
      { parametros: PARAMETROS_DEFINICAO_GUARDADOS.replace('pt_BR', 'en_US') },
    ],
  ])(
    '★ a damaged fresh copy (%s) is absent: read and downloaded again, then replaced',
    async (_c, over) => {
      const c = cenario();
      await semear(c, AGORA_MS - HORA_MS, over);
      const corpo = ok(await c.obter());
      expect(c.chamadas).toEqual([`GET ${TIPO}`, 'DOWNLOAD']);
      expect(corpo.esquema).toEqual(ESQUEMA);
      expect(c.fake.ler(CAMINHO_DOC)).toMatchObject({
        parametros: PARAMETROS_DEFINICAO_GUARDADOS,
        checksum: CHECKSUM,
        verificadoEmMs: AGORA_MS,
      });
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                     rungs 2–4: the request, the checksum                   */
/* -------------------------------------------------------------------------- */

describe('rungs 2 to 4: the request and the checksum', () => {
  it('no copy: the context, ONE read for this seller, ONE download, ONE set', async () => {
    const c = cenario();
    const corpo = ok(await c.obter());
    expect(c.chamadas).toEqual([`GET ${TIPO}`, 'DOWNLOAD']);
    expect(c.consultas).toEqual([SPID_A]);
    expect(h.cargas).toBe(1);
    expect(corpo).toEqual({
      productType: TIPO,
      displayName: ROTULO,
      parentesco: CHILD,
      versao: 'versao-nova',
      checksum: CHECKSUM,
      esquema: ESQUEMA,
      grupos: GRUPOS,
      verificadoEmMs: AGORA_MS,
      desatualizada: false,
    });
    expect(c.fake.escritasEm(CAMINHO_DOC).map((e) => e.verbo)).toEqual(['set']);
    const linha = aUnicaLinha(c);
    expect(linha.meta).toMatchObject({
      resultado: 'baixada',
      productType: TIPO,
      parentesco: CHILD,
      bytesRecebidos: JSON.stringify(ESQUEMA).length,
      naoGuardada: false,
    });
    const guardado = c.fake.ler(CAMINHO_DOC);
    expect(guardado).toMatchObject({
      versao: 'versao-nova',
      displayName: ROTULO,
      bytesRecebidos: JSON.stringify(ESQUEMA).length,
      buscadoEmMs: AGORA_MS,
      verificadoEmMs: AGORA_MS,
    });
    expect(linha.meta?.bytesGuardados).toBe(guardado?.bytesGuardados);
    expect(linha.meta?.bytesGuardados).not.toBe(linha.meta?.bytesRecebidos);
    const conteudo = guardado?.conteudo;
    if (!(conteudo instanceof Uint8Array)) throw new Error('sem conteúdo');
    expect(JSON.parse(gunzipSync(conteudo).toString('utf8'))).toEqual({
      esquema: ESQUEMA,
      grupos: GRUPOS,
    });
    // Every Amazon call line names this route's flow and the request's correlation id.
    for (const l of linhasDeChamadaDo(c)) {
      expect(l.meta).toMatchObject({
        fluxo: FLUXO_DEFINICAO_AMAZON,
        correlationId: 'corr-definicao-teste',
      });
    }
  });

  it('★ the same checksum: NO download', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    expect(ok(await c.obter()).esquema).toEqual(ESQUEMA_GUARDADO);
    expect(contar(c, 'DOWNLOAD')).toBe(0);
  });

  it.each<[string, string]>([
    ['one letter of another case', 'abC+/teste=='],
    ['a trailing `=` missing', 'AbC+/teste='],
  ])('NEAR-MISS: a stored checksum with %s is ANOTHER one: downloaded', async (_c, checksum) => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS, { checksum });
    expect(ok(await c.obter()).esquema).toEqual(ESQUEMA);
    expect(contar(c, 'DOWNLOAD')).toBe(1);
    expect(c.fake.ler(CAMINHO_DOC)?.checksum).toBe(CHECKSUM);
  });

  it('★ the same groups: the stamp alone is written, under the read’s update time; the content is NOT rewritten', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    ok(await c.obter());
    const escritas = c.fake.escritasEm(CAMINHO_DOC);
    expect(escritas.map((e) => [e.verbo, e.comPrecondicao])).toEqual([['update', true]]);
    expect(Object.keys(escritas[0]?.dados ?? {}).sort()).toEqual([
      'displayName',
      'verificadoEmMs',
      'versao',
    ]);
  });

  it('★ changed groups, same checksum: the new groups are served and stored WITH the checksum', async () => {
    const c = cenario();
    const antigos = [{ id: 'grupo_antigo', titulo: null, descricao: null, atributos: ['x'] }];
    await semear(c, AGORA_MS - 2 * DIA_MS, {}, antigos);
    const tamanhoAntigo = c.fake.ler(CAMINHO_DOC)?.bytesGuardados;
    const corpo = ok(await c.obter());
    expect(corpo).toMatchObject({
      esquema: ESQUEMA_GUARDADO,
      grupos: GRUPOS,
      displayName: ROTULO,
      versao: 'versao-nova',
    });
    const [escrita] = c.fake.escritasEm(CAMINHO_DOC);
    expect(escrita?.dados).toMatchObject({ checksum: CHECKSUM, verificadoEmMs: AGORA_MS });
    expect(escrita?.dados).toHaveProperty('conteudo');
    const guardado = c.fake.ler(CAMINHO_DOC);
    expect(guardado).toMatchObject({ versao: 'versao-nova', displayName: ROTULO });
    expect(guardado?.bytesGuardados).not.toBe(tamanhoAntigo);
    expect(aUnicaLinha(c).meta).toMatchObject({
      resultado: 'confirmada',
      bytesRecebidos: 500,
      bytesGuardados: guardado?.bytesGuardados,
    });
    // The next request, fresh, answers the new groups AND the stored schema with no call.
    const antes = c.chamadas.length;
    expect(ok(await c.obter())).toMatchObject({ grupos: GRUPOS, esquema: ESQUEMA_GUARDADO });
    expect(c.chamadas).toHaveLength(antes);
  });

  it('a document deleted while it was being confirmed is not recreated, and the answer is served', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.fake.antesDaProximaEscrita(CAMINHO_DOC, () => {
      c.fake.apagar(CAMINHO_DOC);
    });
    const corpo = ok(await c.obter());
    expect(corpo.esquema).toEqual(ESQUEMA_GUARDADO);
    expect(c.fake.ler(CAMINHO_DOC)).toBeUndefined();
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'warn',
      meta: { resultado: 'confirmada', naoGuardada: true },
    });
  });

  it('★ a confirm crossing a NEWER schema another request stored writes nothing: the stored copy stays whole', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    const esquemaDoOutro = { ...ESQUEMA, doOutroPedido: true };
    const conteudoDoOutro = await comprimirConteudoDefinicao({
      esquema: esquemaDoOutro,
      grupos: GRUPOS,
    });
    c.fake.antesDaProximaEscrita(CAMINHO_DOC, () => {
      c.fake.seed(CAMINHO_DOC, {
        ...c.fake.ler(CAMINHO_DOC),
        checksum: 'doOutro==',
        versao: 'versao-do-outro',
        conteudo: conteudoDoOutro,
        bytesGuardados: conteudoDoOutro.byteLength,
        verificadoEmMs: AGORA_MS,
      });
    });
    // This request is answered with what Amazon confirmed to it.
    expect(ok(await c.obter())).toMatchObject({
      checksum: CHECKSUM,
      versao: 'versao-nova',
      esquema: ESQUEMA_GUARDADO,
    });
    expect(c.fake.escritasEm(CAMINHO_DOC)).toEqual([]);
    expect(c.fake.ler(CAMINHO_DOC)).toMatchObject({
      checksum: 'doOutro==',
      versao: 'versao-do-outro',
      verificadoEmMs: AGORA_MS,
    });
    expect(aUnicaLinha(c).meta).toMatchObject({ resultado: 'confirmada', naoGuardada: true });
    // An hour later the fresh copy is the other request's, whole: its version with its schema.
    c.relogio = AGORA_MS + HORA_MS;
    expect(ok(await c.obter())).toMatchObject({
      checksum: 'doOutro==',
      versao: 'versao-do-outro',
      esquema: esquemaDoOutro,
    });
  });

  it('★ the stamp is the clock BEFORE the definition read, never the clock after a slow read or download', async () => {
    const c = cenario();
    c.def = [
      {
        durante: () => {
          c.relogio = AGORA_MS + 60_000;
        },
      },
    ];
    c.downloads = [
      () => {
        c.relogio = AGORA_MS + HORA_MS;
        return DOWNLOAD_OK(undefined);
      },
    ];
    expect(ok(await c.obter()).verificadoEmMs).toBe(AGORA_MS);
    expect(c.fake.ler(CAMINHO_DOC)).toMatchObject({
      verificadoEmMs: AGORA_MS,
      buscadoEmMs: AGORA_MS + HORA_MS,
    });
  });

  it('★ the same checksum after a slow read: the stamp is still the clock before it', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.def = [
      {
        durante: () => {
          c.relogio = AGORA_MS + HORA_MS;
        },
      },
    ];
    expect(ok(await c.obter()).verificadoEmMs).toBe(AGORA_MS);
    expect(c.fake.ler(CAMINHO_DOC)?.verificadoEmMs).toBe(AGORA_MS);
  });

  it('★ the schema link is never stored nor answered: only the schema behind it', async () => {
    const c = cenario();
    const corpo = ok(await c.obter());
    expect(textoDe(corpo)).not.toContain(ASSINATURA);
    const guardado = c.fake.ler(CAMINHO_DOC);
    expect(textoDe(guardado)).not.toContain(ASSINATURA);
    const conteudo = guardado?.conteudo;
    if (!(conteudo instanceof Uint8Array)) throw new Error('sem conteúdo');
    const inflado = gunzipSync(conteudo).toString('utf8');
    expect(inflado).toContain('campo_teste');
    expect(inflado).not.toContain(ASSINATURA);
    expect(inflado).not.toContain('bucket-plantado');
  });

  it('the parentage is part of the key: a stored CHILD does not answer a PARENT', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - HORA_MS);
    ok(await c.obter({ parentesco: PARENTESCO_DEFINICAO_AMAZON.pai }));
    expect(c.chamadas).toEqual([`GET ${TIPO}`, 'DOWNLOAD']);
    expect(
      c.fake.ler(
        `definicoesAmazon/${idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.pai, TIPO, CONTA)}`,
      ),
    ).toBeDefined();
  });
});

/* -------------------------------------------------------------------------- */
/*                               the size cap                                 */
/* -------------------------------------------------------------------------- */

/** `n` characters deflate cannot shrink below ~3/4: a fixed xorshift over base64 letters. */
function textoIncompressivel(n: number): string {
  const letras = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let x = 0x2545f491;
  let s = '';
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    s += letras[(x >>> 0) % 64];
  }
  return s;
}

describe('the size cap', () => {
  it('an indented document over 1 MB with a small compact form is stored', async () => {
    const c = cenario();
    const esquema = { linhas: Array.from({ length: 20_000 }, (_, i) => ({ campo: i % 7 })) };
    const texto = JSON.stringify(esquema, null, 8);
    expect(texto.length).toBeGreaterThan(1_000_000);
    c.downloads = [() => Promise.resolve(new Response(texto))];
    ok(await c.obter());
    expect(c.fake.ler(CAMINHO_DOC)).toMatchObject({ bytesRecebidos: texto.length });
    expect(aUnicaLinha(c)).toMatchObject({ nivel: 'info', meta: { naoGuardada: false } });
  });

  it('★ over 900,000 compressed bytes: served, NOT stored, an old copy left as it was, ONE WARNING with both sizes', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS, { checksum: 'outro==' });
    const texto = JSON.stringify({ dados: textoIncompressivel(1_300_000) });
    c.downloads = [() => Promise.resolve(new Response(texto))];
    const corpo = ok(await c.obter());
    expect(corpo.checksum).toBe(CHECKSUM);
    expect(c.fake.escritasEm(CAMINHO_DOC)).toEqual([]);
    expect(c.fake.ler(CAMINHO_DOC)?.checksum).toBe('outro==');
    const linha = aUnicaLinha(c);
    expect(linha.nivel).toBe('warn');
    expect(linha.meta).toMatchObject({ naoGuardada: true, bytesRecebidos: texto.length });
    expect(Number(linha.meta?.bytesGuardados)).toBeGreaterThan(900_000);
  });
});

/* -------------------------------------------------------------------------- */
/*                       rungs 5 and 6: when Amazon fails                     */
/* -------------------------------------------------------------------------- */

describe('rungs 5 and 6: when Amazon fails', () => {
  it('★ calls OFF, a copy 2 days old: 200 `desatualizada`, 0 fetches', async () => {
    const c = cenario();
    c.ambiente = AMBIENTE_DESLIGADO;
    await semear(c, AGORA_MS - 2 * DIA_MS);
    const corpo = ok(await c.obter());
    expect(corpo).toMatchObject({ desatualizada: true, verificadoEmMs: AGORA_MS - 2 * DIA_MS });
    expect(c.chamadas).toEqual([]);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'warn',
      meta: {
        resultado: 'desatualizada',
        motivo: 'chamadas-desligadas',
        bytesRecebidos: 500,
        bytesGuardados: c.fake.ler(CAMINHO_DOC)?.bytesGuardados,
      },
    });
  });

  it('★ calls OFF, no copy: 503 with the shared switch code, 0 fetches', async () => {
    const c = cenario();
    c.ambiente = AMBIENTE_DESLIGADO;
    const r = await c.obter();
    expect(r.status).toBe(503);
    expect(erro(r).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect(c.chamadas).toEqual([]);
    expect(c.log.linhas.some((l) => l.meta?.evento === 'chamada-bloqueada')).toBe(true);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'info',
      meta: { resultado: 'recusada', codigo: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS, motivo: null },
    });
  });

  it('NEAR-MISS: calls OFF and a copy stamped in the future: 503, never served', async () => {
    const c = cenario();
    c.ambiente = AMBIENTE_DESLIGADO;
    await semear(c, AGORA_MS + HORA_MS);
    expect(erro(await c.obter()).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
  });

  it('★ a 503 from Amazon and a copy 29 days old: 200 `desatualizada`', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 29 * DIA_MS);
    c.def = [erroSpApi(503)];
    expect(ok(await c.obter())).toMatchObject({ desatualizada: true, esquema: ESQUEMA_GUARDADO });
    expect(aUnicaLinha(c).meta).toMatchObject({ motivo: MOTIVO.transitorio });
  });

  it('NEAR-MISS: a 503 and a copy 31 days old: 503 with its motivo', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 31 * DIA_MS);
    c.def = [erroSpApi(503)];
    const r = await c.obter();
    expect(r.status).toBe(503);
    expect(erro(r)).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.transitorio });
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'warn',
      meta: {
        resultado: 'recusada',
        codigo: CODIGO.AMAZON_INDISPONIVEL,
        motivo: MOTIVO.transitorio,
      },
    });
  });

  it('a 429 with a copy 2 days old: served `desatualizada`, motivo `limite`', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.def = [erroSpApi(429)];
    expect(ok(await c.obter()).desatualizada).toBe(true);
    expect(aUnicaLinha(c).meta).toMatchObject({ motivo: MOTIVO.limite });
  });

  it('★ a 404 with a copy recent enough: the 404, never the copy', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.def = [erroSpApi(404)];
    const r = await c.obter();
    expect(r.status).toBe(404);
    expect(erro(r).code).toBe(CODIGO.TIPO_DESCONHECIDO);
    expect(aUnicaLinha(c).nivel).toBe('info');
  });

  it('★ a 403 after the one forced refresh, with a copy: 503 CONTA_INDISPONIVEL, never the copy', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.def = [erroSpApi(403)];
    const r = await c.obter();
    expect(c.chamadas).toEqual([`GET ${TIPO}`, 'LWA', `GET ${TIPO}`]);
    expect(erro(r)).toMatchObject({ code: CODIGO.CONTA_INDISPONIVEL, motivo: MOTIVO.authSpApi });
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'warn',
      meta: { codigo: CODIGO.CONTA_INDISPONIVEL, motivo: MOTIVO.authSpApi },
    });
  });

  it('another refusal of the request (a 400), with a copy: 503 `http`, never the copy', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS);
    c.def = [erroSpApi(400)];
    const corpo = erro(await c.obter());
    expect(corpo).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.http });
    // A refusal is not a throttle: the text never promises a retry or denies the copy.
    expect(corpo.error).toContain('recusou');
    expect(corpo.error).not.toContain('Tente de novo');
    expect(corpo.error).not.toContain('cópia');
  });

  it('NEAR-MISS: a 503 with no copy keeps the throttle text (a retry may help)', async () => {
    const c = cenario();
    c.def = [erroSpApi(503)];
    const corpo = erro(await c.obter());
    expect(corpo).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.transitorio });
    expect(corpo.error).toContain('Tente de novo');
    expect(corpo.error).not.toContain('recusou');
  });

  it('an unusable conta, with a copy: 503 CONTA_INDISPONIVEL, nothing asked', async () => {
    const c = cenario();
    seedConta(c.fake, CONTA, { selling_partner_id: SPID_A, ativo: false });
    await semear(c, AGORA_MS - 2 * DIA_MS);
    expect(erro(await c.obter())).toMatchObject({
      code: CODIGO.CONTA_INDISPONIVEL,
      motivo: MOTIVO.contaInativa,
    });
    expect(c.chamadas).toEqual([]);
  });

  it('a seller id outside its grammar: 503 CONTA_INDISPONIVEL, nothing asked', async () => {
    const c = cenario();
    seedConta(c.fake, CONTA, { selling_partner_id: 'A B' });
    expect(erro(await c.obter())).toMatchObject({
      code: CODIGO.CONTA_INDISPONIVEL,
      motivo: MOTIVO.contaIndisponivel,
    });
    expect(c.chamadas).toEqual([]);
  });

  it.each<[string, Download, string]>([
    ['a 500', () => Promise.resolve(new Response('x', { status: 500 })), MOTIVO.esquemaHttp],
    ['a 403', () => Promise.resolve(new Response('x', { status: 403 })), MOTIVO.esquemaExpirado],
    ['not JSON', () => Promise.resolve(new Response('<html>')), MOTIVO.esquemaJsonInvalido],
    ['a network failure', () => Promise.reject(new TypeError('rede')), MOTIVO.esquemaRede],
    [
      'valid JSON one byte over the download cap',
      () =>
        Promise.resolve(
          new Response(JSON.stringify(ESQUEMA).padEnd(MAX_ESQUEMA_DEFINICAO_BYTES + 1, ' ')),
        ),
      MOTIVO.esquemaGrandeDemais,
    ],
  ])(
    '★ a download failure (%s): its motivo in the 503, the place released',
    async (_c, d, motivo) => {
      const c = cenario();
      c.downloads = [d];
      expect(erro(await c.obter())).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo });
      expect(c.fake.escritasEm(CAMINHO_DOC)).toEqual([]);
    },
  );

  it('a download failure with an older copy of another checksum: served `desatualizada`', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS, { checksum: 'outro==' });
    c.downloads = [() => Promise.resolve(new Response('x', { status: 500 }))];
    expect(ok(await c.obter())).toMatchObject({ desatualizada: true, esquema: ESQUEMA_GUARDADO });
  });

  it('a link outside Amazon’s document hosts: `esquema-url-invalida`, nothing downloaded', async () => {
    const c = cenario();
    c.def = [
      {
        corpo: definicaoWire(TIPO, {
          schema: { link: { resource: 'https://example.com/x' }, checksum: CHECKSUM },
        }),
      },
    ];
    expect(erro(await c.obter()).motivo).toBe(MOTIVO.esquemaUrlInvalida);
    expect(contar(c, 'DOWNLOAD')).toBe(0);
  });

  it('★ no free download place, with a copy 2 days old of another checksum: 200 `desatualizada`, motivo `ocupado`', async () => {
    const c = cenario();
    await semear(c, AGORA_MS - 2 * DIA_MS, { checksum: 'outro==' });
    let soltar = (): void => undefined;
    const portao = new Promise<void>((r) => {
      soltar = r;
    });
    const ocupando = [1, 2].map(() => comVagaDeDownloadDefinicao(() => portao));
    try {
      expect(ok(await c.obter())).toMatchObject({ desatualizada: true, esquema: ESQUEMA_GUARDADO });
      expect(contar(c, 'DOWNLOAD')).toBe(0);
      expect(aUnicaLinha(c)).toMatchObject({
        nivel: 'warn',
        meta: { resultado: 'desatualizada', motivo: MOTIVO.ocupado },
      });
    } finally {
      soltar();
      await Promise.all(ocupando);
    }
  });

  it('★ three types at once: TWO downloads, the third `ocupado`; every place released', async () => {
    const c = cenario();
    let soltar = (): void => undefined;
    const portao = new Promise<void>((r) => {
      soltar = r;
    });
    c.downloads = [
      async () => {
        await portao;
        return new Response(JSON.stringify(ESQUEMA));
      },
    ];
    const pedidos = ['TIPO_UM', 'TIPO_DOIS', 'TIPO_TRES'].map((productType) =>
      c.obter({ productType }),
    );
    const primeiro = await Promise.race(pedidos);
    expect(erro(primeiro)).toMatchObject({
      code: CODIGO.AMAZON_INDISPONIVEL,
      motivo: MOTIVO.ocupado,
    });
    expect(downloadsDefinicaoEmCurso()).toBe(2);
    soltar();
    const todos = await Promise.all(pedidos);
    expect(todos.filter((r) => r.status === 200)).toHaveLength(2);
    expect(contar(c, 'DOWNLOAD')).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */
/*                            what leaves as a 500                            */
/* -------------------------------------------------------------------------- */

describe('what leaves as a 500', () => {
  it('★ a Firestore read failure is rethrown, with ONE ERROR line, and nothing asked', async () => {
    const c = cenario();
    c.fake.falharLeitura(CAMINHO_DOC, grpc(14, 'UNAVAILABLE'));
    await expect(c.obter()).rejects.toMatchObject({ code: 14 });
    expect(c.chamadas).toEqual([]);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', motivo: 'Firestore/14' },
    });
  });

  it('★ a failed cache write is rethrown, never hidden behind the answer', async () => {
    const c = cenario();
    c.fake.falharEscrita(CAMINHO_DOC, grpc(7, 'PERMISSION_DENIED'));
    await expect(c.obter()).rejects.toMatchObject({ code: 7 });
    expect(aUnicaLinha(c).meta).toMatchObject({ resultado: 'falhou', motivo: 'Firestore/7' });
  });

  it.each<[string, GrupoDefinicaoAmazon[]]>([
    ['the stamp alone', GRUPOS],
    [
      'the content rewritten',
      [{ id: 'grupo_antigo', titulo: null, descricao: null, atributos: [] }],
    ],
  ])(
    '★ a failed CONFIRM write (%s) is rethrown with ONE ERROR line, nothing downloaded',
    async (_c, grupos) => {
      const c = cenario();
      await semear(c, AGORA_MS - 2 * DIA_MS, {}, grupos);
      c.fake.falharEscrita(CAMINHO_DOC, grpc(14, 'UNAVAILABLE'));
      await expect(c.obter()).rejects.toMatchObject({ code: 14 });
      expect(contar(c, 'DOWNLOAD')).toBe(0);
      expect(aUnicaLinha(c)).toMatchObject({
        nivel: 'error',
        meta: { resultado: 'falhou', motivo: 'Firestore/14' },
      });
    },
  );

  it('a TypeError from our own code is rethrown as itself, its place released, ONE line naming no class', async () => {
    const c = cenario();
    const bug = new TypeError('bug de teste');
    c.fake.falharEscrita(CAMINHO_DOC, bug);
    await expect(c.obter()).rejects.toBe(bug);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', motivo: CLASSE_FALHA_NAO_NOMEADA },
    });
    expect(textoDe(c.log.linhas)).not.toContain('bug de teste');
  });

  it('a stored access token the package refuses to send: a 500, SANITIZED, its class named, nothing asked', async () => {
    const c = cenario();
    seedCredencial(c.fake, CONTA, { access_token: 'token de teste com espaco' });
    const falha = await c.obter().then(
      () => null,
      (e: unknown) => e,
    );
    expect(falha).toBeInstanceOf(FalhaTarefaAmazonError);
    expect(c.chamadas).toEqual([]);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', motivo: 'AmazonConfigError' },
    });
    expect(textoDe(c.log.linhas)).not.toContain('token de teste');
  });

  it('the LWA pair missing from the deploy propagates', async () => {
    const c = cenario();
    c.ambiente = { ...AMBIENTE_LIGADO, AMAZON_LWA_CLIENT_SECRET: undefined };
    await expect(c.obter()).rejects.toBeInstanceOf(ConfigAmazonAusenteError);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'error',
      meta: { resultado: 'falhou', motivo: 'ConfigAmazonAusenteError' },
    });
  });

  it('the LWA pair missing propagates from the search too, through its ONE exit', async () => {
    const c = cenario();
    c.ambiente = { ...AMBIENTE_LIGADO, AMAZON_LWA_CLIENT_SECRET: undefined };
    await expect(c.buscar()).rejects.toBeInstanceOf(ConfigAmazonAusenteError);
    expect(aUnicaLinha(c)).toMatchObject({
      nivel: 'error',
      meta: { acao: 'busca', resultado: 'falhou', motivo: 'ConfigAmazonAusenteError' },
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the search                                */
/* -------------------------------------------------------------------------- */

describe('the search', () => {
  it('★ rows in Amazon’s order, `nome` falling back to the type; the text is sent and never logged', async () => {
    const c = cenario();
    const r = await c.buscar();
    expect(r.status).toBe(200);
    expect(respostaTiposAmazonSchema.parse(r.corpo)).toEqual({
      tipos: [
        { productType: TIPO, nome: ROTULO },
        { productType: 'OUTRO_TIPO', nome: 'OUTRO_TIPO' },
        { productType: 'TERCEIRO_TIPO', nome: 'TERCEIRO_TIPO' },
      ],
    });
    expect(c.chamadas).toEqual(['BUSCA']);
    expect(c.consultas).toEqual([TEXTO_BUSCA]);
    expect(c.fake.escritas).toEqual([]);
    expect(aUnicaLinha(c)).toMatchObject({
      mensagem: '[amazon] busca baixada',
      meta: { acao: 'busca', resultado: 'baixada', tipos: 3, fluxo: FLUXO_TIPOS_AMAZON },
    });
    for (const l of linhasDeChamadaDo(c)) {
      expect(l.meta).toMatchObject({ fluxo: FLUXO_TIPOS_AMAZON });
    }
  });

  it('a 403, then the one forced refresh: the search is asked again and answered', async () => {
    const c = cenario();
    c.busca = [erroSpApi(403), {}];
    const r = await c.buscar();
    expect(r.status).toBe(200);
    expect(c.chamadas).toEqual(['BUSCA', 'LWA', 'BUSCA']);
  });

  it('calls OFF: 503 with the shared switch code, 0 fetches', async () => {
    const c = cenario();
    c.ambiente = AMBIENTE_DESLIGADO;
    expect(erro(await c.buscar()).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect(c.chamadas).toEqual([]);
  });

  it.each<[string, Roteiro, Record<string, string>]>([
    ['a 429', erroSpApi(429), { code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.limite }],
    ['a 403', erroSpApi(403), { code: CODIGO.CONTA_INDISPONIVEL, motivo: MOTIVO.authSpApi }],
    // NEAR-MISS: a search 404 is not an unknown type.
    ['a 404', erroSpApi(404), { code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.http }],
  ])('%s: a 503 with its motivo', async (_c, roteiro, esperado) => {
    const c = cenario();
    c.busca = [roteiro];
    const r = await c.buscar();
    expect(r.status).toBe(503);
    expect(erro(r)).toMatchObject(esperado);
  });

  it('a search refusal (a 400) says Amazon refused; a 429 says try again', async () => {
    const recusa = cenario();
    recusa.busca = [erroSpApi(400)];
    const textoRecusa = erro(await recusa.buscar()).error;
    expect(textoRecusa).toContain('recusou');
    expect(textoRecusa).not.toContain('Tente de novo');
    const limite = cenario();
    limite.busca = [erroSpApi(429)];
    const textoLimite = erro(await limite.buscar()).error;
    expect(textoLimite).toContain('Tente de novo');
    expect(textoLimite).not.toContain('recusou');
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the logs                                  */
/* -------------------------------------------------------------------------- */

describe('the logs', () => {
  it('★ anti-vacuity: the planted values DO reach the requests and the answers, never a line', async () => {
    const c = cenario();
    const corpo = ok(await c.obter());
    expect(corpo).toMatchObject({ checksum: CHECKSUM, displayName: ROTULO });
    expect(c.consultas).toEqual([SPID_A]);
    // The call line of the definition read exists, and its path is kept.
    const chamadas = c.log.linhas.filter((l) => l.meta?.evento === 'chamada');
    expect(chamadas.length).toBeGreaterThan(0);
    expect(textoDe(chamadas)).toContain('/definitions/2020-09-01/productTypes/TIPO_TESTE');
    // The afterEach scan of this scenario is the assertion.
  });
});
