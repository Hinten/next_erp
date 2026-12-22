/**
 * `GET /api/marketplace/amazon/definicao-produto` — the thin route over
 * `responderDefinicaoAmazon` (the cache's own rules are `corpoDefinicao.test.ts`'s, the ladder
 * `obterDefinicao.test.ts`'s). Here, END TO END through the Admin singleton, the real clock,
 * the process environment and the stdout logger: BOTH permission bits (in front of a kept
 * answer too), the strict query, the editor switch (nothing read, nothing asked), the read
 * switch left to the service, the read cache seen from HTTP (one download for equal requests,
 * the third type `ocupado`, what is never kept, an answer a later request does not change),
 * the sanitized 500, and both headers on every answer.
 *
 * Mocked: the Admin singleton (the fake db, a token verifier). D11: the route hands the body no
 * `fetch`, so the global one is what it reaches; here that global is a script. Every value is
 * invented; no line may carry the schema's link, its signature, a checksum, a label, the seller
 * id, a secret or the caller's uid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_TIPOS_PRODUTO, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  PARENTESCO_DEFINICAO_AMAZON,
  erroDefinicaoAmazonSchema,
  idDefinicaoAmazon,
  respostaDefinicaoAmazonSchema,
} from '@delfrance/schemas';

import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '@/lib/amazon/core/valvulas';
import {
  PARAMETROS_DEFINICAO_GUARDADOS,
  comprimirConteudoDefinicao,
} from '@/lib/amazon/definicoes/armazemDefinicoes';
import { downloadsDefinicaoEmCurso } from '@/lib/amazon/definicoes/clienteDefinicoes';
import type { AmbienteAmazon } from '@/lib/amazon/env';
import { FalhaTarefaAmazonError } from '@/lib/amazon/notificacoes/notificacao';
import { FakeDb, asDb, grpc } from '@/lib/amazon/testing/fakeDb';
import {
  AMBIENTE_LIGADO,
  type ChamadaFetch,
  DIA_MS,
  SEGREDOS,
  SPID_A,
  espiaoDeFetch,
  espiarStdout,
  respostaJson,
  seedConta,
  seedCredencial,
  stubAmbiente,
  textoDe,
} from '@/lib/amazon/testing/fixtures';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  db: undefined as unknown,
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
  getAdminApp: () => ({ name: 'app-de-teste' }),
}));

const { GET } = await import('./route');

const CONTA = 'conta-amz-rota-definicao';
const TIPO = 'TIPO_TESTE';
const CHILD = PARENTESCO_DEFINICAO_AMAZON.filho;
const CAMINHO_DOC = `definicoesAmazon/${idDefinicaoAmazon(CHILD, TIPO, CONTA)}`;
const URL_ROTA = 'http://localhost:3011/api/marketplace/amazon/definicao-produto';
const CHECKSUM = 'RotaPlantada==';
const ROTULO = 'Rotulo plantado da rota';
const ASSINATURA = 'assinaturaplantadarota';
const LINK = `https://bucket-rota.s3.amazonaws.com/esquema?X-Amz-Signature=${ASSINATURA}`;
const UID = 'u-sentinela-definicao';
const PLANTADOS = [LINK, ASSINATURA, SPID_A, CHECKSUM, ROTULO, UID, ...SEGREDOS];
const ESQUEMA = { type: 'object', properties: { campo_rota: { title: 'Campo' } } };

const AMBIENTE_EDITOR: AmbienteAmazon = {
  ...AMBIENTE_LIGADO,
  [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on',
};

/** A caller with exactly these bits; the uid is a sentinel no line may carry. */
const com = (permissoes: bigint) => ({ uid: UID, permissions: permissoes.toString() });
const AMBOS = PERM.produto.read | PERM.integracao.read;

function definicaoWire(tipo: string): Record<string, unknown> {
  return {
    metaSchema: { link: { resource: LINK, verb: 'GET' }, checksum: 'meta==' },
    schema: { link: { resource: LINK, verb: 'GET' }, checksum: CHECKSUM },
    requirements: 'LISTING',
    requirementsEnforced: 'ENFORCED',
    propertyGroups: {
      grupo: { title: 'Grupo', description: null, propertyNames: ['campo_rota'] },
    },
    locale: 'pt_BR',
    marketplaceIds: [MARKETPLACE_ID_BR],
    productType: tipo,
    displayName: ROTULO,
    productTypeVersion: { version: 'versao-rota', latest: true, releaseCandidate: false },
  };
}

let db: FakeDb;
let stdout: ReturnType<typeof espiarStdout>;
let chamadasFetch: ChamadaFetch[];
/** The definition read's answer status (200: the wire above). */
let statusDefinicao: number;
/** Held downloads wait on this gate when set. */
let portao: Promise<void> | null;

const QUERY = `?integracaoId=${CONTA}&tipo=${TIPO}&parentesco=${CHILD}`;

function get(consulta = QUERY, opts: { semAuth?: boolean } = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.semAuth !== true) headers.set('authorization', 'Bearer id-token-de-teste');
  return GET(new Request(`${URL_ROTA}${consulta}`, { method: 'GET', headers }));
}

const consultaDo = (tipo: string) => `?integracaoId=${CONTA}&tipo=${tipo}&parentesco=${CHILD}`;

function cabecalhosOk(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
}

/** Nothing was read, written or asked of Amazon. */
function nadaFeito() {
  expect(db.operacoes).toBe(0);
  expect(chamadasFetch).toEqual([]);
}

const contar = (o: 'DOWNLOAD' | 'DEFINICAO') =>
  chamadasFetch.filter((c) =>
    o === 'DOWNLOAD'
      ? new URL(c.url).hostname.endsWith('.amazonaws.com')
      : new URL(c.url).pathname.startsWith(`${CAMINHO_TIPOS_PRODUTO}/`),
  ).length;

const leiturasDoArmazem = () => db.leituras.filter((p) => p.startsWith('definicoesAmazon/'));

const linhasJson = () => stdout.linhas().map((l) => JSON.parse(l) as Record<string, unknown>);
const linhasDefinicao = () => linhasJson().filter((l) => l.evento === 'definicao');
const resultados = () => linhasDefinicao().map((l) => l.resultado);

async function erroDe(res: Response, status: number) {
  expect(res.status).toBe(status);
  cabecalhosOk(res);
  return erroDefinicaoAmazonSchema.parse(await res.json());
}

/** A stored copy of `TIPO`, confirmed `idadeMs` ago. */
async function semear(idadeMs: number): Promise<void> {
  const conteudo = await comprimirConteudoDefinicao({ esquema: ESQUEMA, grupos: [] });
  const verificadoEmMs = Date.now() - idadeMs;
  db.seed(CAMINHO_DOC, {
    contaId: CONTA,
    productType: TIPO,
    parentesco: CHILD,
    parametros: PARAMETROS_DEFINICAO_GUARDADOS,
    checksum: CHECKSUM,
    versao: 'versao-rota',
    displayName: ROTULO,
    conteudo,
    bytesRecebidos: 200,
    bytesGuardados: conteudo.byteLength,
    buscadoEmMs: verificadoEmMs,
    verificadoEmMs,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetAllReadCaches();
  db = new FakeDb();
  h.db = asDb(db);
  seedConta(db, CONTA, { selling_partner_id: SPID_A });
  // The route binds the real clock: the credential is fresh against it.
  seedCredencial(db, CONTA, { expirationDate: Date.now() + 30 * 60 * 1000 });
  h.verifyIdToken.mockResolvedValue(com(AMBOS));
  stubAmbiente(AMBIENTE_EDITOR);
  statusDefinicao = 200;
  portao = null;
  const espiao = espiaoDeFetch(async (c) => {
    const url = new URL(c.url);
    if (url.hostname.endsWith('.amazonaws.com')) {
      if (portao !== null) await portao;
      return new Response(JSON.stringify(ESQUEMA));
    }
    if (url.pathname.startsWith(`${CAMINHO_TIPOS_PRODUTO}/`)) {
      const tipo = url.pathname.slice(CAMINHO_TIPOS_PRODUTO.length + 1);
      return statusDefinicao === 200
        ? respostaJson(200, definicaoWire(tipo))
        : respostaJson(statusDefinicao, { errors: [{ code: 'NotFound', message: LINK }] });
    }
    throw new Error(`rota não roteirizada: ${url.pathname}`);
  });
  chamadasFetch = espiao.chamadas;
  vi.stubGlobal('fetch', espiao.fetch);
  stdout = espiarStdout();
});

afterEach(() => {
  const texto = stdout.linhas().join('\n');
  stdout.restaurar();
  for (const plantado of PLANTADOS) expect(texto, plantado).not.toContain(plantado);
  expect(downloadsDefinicaoEmCurso()).toBe(0);
  __resetAllReadCaches();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/marketplace/amazon/definicao-produto', () => {
  it('exports GET only, on the node runtime, never cached', async () => {
    const rota = await import('./route');
    expect(Object.keys(rota).sort()).toEqual(['GET', 'dynamic', 'runtime']);
    expect(rota.dynamic).toBe('force-dynamic');
    expect(rota.runtime).toBe('nodejs');
  });

  it('no Bearer token ⇒ 401, with both headers, nothing read or asked', async () => {
    const res = await get(QUERY, { semAuth: true });
    expect(res.status).toBe(401);
    cabecalhosOk(res);
    nadaFeito();
  });

  it.each([
    ['produto.read alone', PERM.produto.read],
    ['integracao.read alone', PERM.integracao.read],
    [
      'the conta routes’ pair (integracao.read + integracao.write)',
      PERM.integracao.read | PERM.integracao.write,
    ],
  ])('★ BOTH bits are required: %s ⇒ 403, with both headers, nothing read', async (_n, bits) => {
    h.verifyIdToken.mockResolvedValue(com(bits));
    const res = await get();
    expect(res.status).toBe(403);
    cabecalhosOk(res);
    nadaFeito();
  });

  it('★ a KEPT answer never reaches a caller with one bit: a 200 first, then each bit alone ⇒ 403, nothing read, no `memoria` line (NEAR-MISS: both bits again, the hit)', async () => {
    expect((await get()).status).toBe(200);
    const operacoes = db.operacoes;
    const pedidos = chamadasFetch.length;
    for (const bits of [PERM.produto.read, PERM.integracao.read]) {
      h.verifyIdToken.mockResolvedValue(com(bits));
      const res = await get();
      expect(res.status).toBe(403);
      cabecalhosOk(res);
    }
    expect(db.operacoes).toBe(operacoes);
    expect(chamadasFetch).toHaveLength(pedidos);
    expect(resultados()).toEqual(['baixada']);
    h.verifyIdToken.mockResolvedValue(com(AMBOS));
    expect((await get()).status).toBe(200);
    expect(resultados()).toEqual(['baixada', 'memoria']);
  });

  it('★ the permission comes FIRST: a 403 even for a bad query with the editor off', async () => {
    h.verifyIdToken.mockResolvedValue(com(PERM.produto.read));
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: undefined });
    expect((await get('?tipo=shirt')).status).toBe(403);
    nadaFeito();
  });

  it('★ NEAR-MISS both bits ⇒ 200 end to end: the definition read, ONE download, the stored copy', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    const corpo = respostaDefinicaoAmazonSchema.parse(await res.json());
    expect(corpo).toMatchObject({
      productType: TIPO,
      parentesco: CHILD,
      esquema: ESQUEMA,
      desatualizada: false,
    });
    expect(contar('DEFINICAO')).toBe(1);
    expect(contar('DOWNLOAD')).toBe(1);
    expect(db.escritas.map((e) => e.caminho)).toEqual([CAMINHO_DOC]);
    expect(linhasDefinicao()).toEqual([
      expect.objectContaining({ severity: 'INFO', resultado: 'baixada', conta: CONTA }),
    ]);
  });
});

describe('the strict query', () => {
  it.each<[string, string, string[], string | null]>([
    ['an unknown key', `${QUERY}&extra=valorplantado`, ['extra'], 'valorplantado'],
    ['a REPEATED key', `${QUERY}&tipo=${TIPO}`, ['tipo'], null],
    [
      'a repeated key with another value',
      `${QUERY}&tipo=OUTRO_PLANTADO`,
      ['tipo'],
      'OUTRO_PLANTADO',
    ],
    ['a missing key', `?integracaoId=${CONTA}&tipo=${TIPO}`, ['parentesco'], null],
    ['no query at all', '', ['integracaoId', 'parentesco', 'tipo'], null],
    [
      'a lower-case type',
      `?integracaoId=${CONTA}&tipo=shirt&parentesco=${CHILD}`,
      ['tipo'],
      'shirt',
    ],
    [
      'a type with a dot',
      `?integracaoId=${CONTA}&tipo=TIPO.PLANTADO&parentesco=${CHILD}`,
      ['tipo'],
      'TIPO.PLANTADO',
    ],
    [
      'another parentage',
      `?integracaoId=${CONTA}&tipo=${TIPO}&parentesco=FILHOPLANTADO`,
      ['parentesco'],
      'FILHOPLANTADO',
    ],
    [
      'a lower-case parentage',
      `?integracaoId=${CONTA}&tipo=${TIPO}&parentesco=child`,
      ['parentesco'],
      null,
    ],
    [
      'a conta id with a slash',
      `?integracaoId=conta%2Fplantada&tipo=${TIPO}&parentesco=${CHILD}`,
      ['integracaoId'],
      'conta/plantada',
    ],
  ])(
    '★ %s ⇒ 400 with the field PATHS, never a value; nothing read or asked',
    async (_c, consulta, caminhos, valor) => {
      const res = await get(consulta);
      const corpo = await erroDe(res, 400);
      expect(corpo).toMatchObject({ code: CODIGO.CONSULTA_INVALIDA, issues: caminhos });
      nadaFeito();
      expect(linhasDefinicao()).toEqual([
        expect.objectContaining({
          resultado: 'recusada',
          codigo: CODIGO.CONSULTA_INVALIDA,
          conta: null,
          productType: null,
          parentesco: null,
        }),
      ]);
      if (valor !== null) {
        expect(JSON.stringify(corpo)).not.toContain(valor);
        expect(stdout.linhas().join('\n')).not.toContain(valor);
      }
    },
  );

  it.each([
    ['NONE', PARENTESCO_DEFINICAO_AMAZON.nenhum],
    ['PARENT', PARENTESCO_DEFINICAO_AMAZON.pai],
    ['CHILD', PARENTESCO_DEFINICAO_AMAZON.filho],
  ])('NEAR-MISS: parentage %s is accepted', async (_n, parentesco) => {
    const res = await get(`?integracaoId=${CONTA}&tipo=${TIPO}&parentesco=${parentesco}`);
    expect(res.status).toBe(200);
  });

  it('★ the query comes BEFORE the editor switch: a bad query with the editor off is a 400', async () => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: undefined });
    expect((await erroDe(await get('?tipo=shirt'), 400)).code).toBe(CODIGO.CONSULTA_INVALIDA);
    nadaFeito();
  });
});

describe('the editor switch', () => {
  it.each<[string, string | undefined]>([
    ['unset', undefined],
    ['blank', ''],
    ['off', 'off'],
    ['ON', 'ON'],
    ['on with a space', 'on '],
    ['true', 'true'],
  ])('★ %s ⇒ 503 EDITOR_DESLIGADO, ZERO Firestore operations, ZERO fetches', async (_c, valor) => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: valor });
    const corpo = await erroDe(await get(), 503);
    expect(corpo.code).toBe(CODIGO.EDITOR_DESLIGADO);
    nadaFeito();
    expect(resultados()).toEqual(['recusada']);
  });

  it('NEAR-MISS: exactly `on` passes', async () => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on' });
    expect((await get()).status).toBe(200);
  });
});

describe('the read switch is the service’s, never the route’s', () => {
  beforeEach(() => {
    stubAmbiente({ AMAZON_CHAMADAS: undefined });
  });

  it('★ a FRESH stored copy answers 200 with calls off, 0 fetches', async () => {
    await semear(0);
    const res = await get();
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    expect(respostaDefinicaoAmazonSchema.parse(await res.json()).desatualizada).toBe(false);
    expect(chamadasFetch).toEqual([]);
  });

  it('★ a copy 2 days old answers 200 `desatualizada` with calls off, 0 fetches', async () => {
    await semear(2 * DIA_MS);
    const res = await get();
    expect(res.status).toBe(200);
    expect(respostaDefinicaoAmazonSchema.parse(await res.json()).desatualizada).toBe(true);
    expect(chamadasFetch).toEqual([]);
  });

  it('★ NEAR-MISS no copy: 503 AMAZON_CHAMADAS_DESLIGADAS, 0 fetches', async () => {
    const corpo = await erroDe(await get(), 503);
    expect(corpo.code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect(chamadasFetch).toEqual([]);
  });
});

describe('the read cache, seen from HTTP', () => {
  it('★ two equal requests at once: ONE download, both 200 with the same body', async () => {
    const [a, b] = await Promise.all([get(), get()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    cabecalhosOk(a);
    cabecalhosOk(b);
    expect(await a.json()).toEqual(await b.json());
    expect(contar('DOWNLOAD')).toBe(1);
    expect(contar('DEFINICAO')).toBe(1);
    expect(resultados()).toEqual(['baixada', 'memoria']);
  });

  it('★ three different types at once: TWO downloads, the third `ocupado` — and that 503 is not kept', async () => {
    let soltar = (): void => undefined;
    portao = new Promise<void>((r) => {
      soltar = r;
    });
    const tipos = ['TIPO_UM', 'TIPO_DOIS', 'TIPO_TRES'];
    const pedidos = tipos.map(async (tipo) => [tipo, await get(consultaDo(tipo))] as const);
    const [tipoOcupado, primeiro] = await Promise.race(pedidos);
    const corpo = await erroDe(primeiro, 503);
    expect(corpo).toMatchObject({ code: CODIGO.AMAZON_INDISPONIVEL, motivo: MOTIVO.ocupado });
    expect(downloadsDefinicaoEmCurso()).toBe(2);
    soltar();
    const todos = await Promise.all(pedidos);
    expect(todos.filter(([, r]) => r.status === 200)).toHaveLength(2);
    expect(contar('DOWNLOAD')).toBe(2);
    // NEAR-MISS: asked again, the busy type is downloaded now.
    portao = null;
    expect((await get(consultaDo(tipoOcupado))).status).toBe(200);
    expect(contar('DOWNLOAD')).toBe(3);
  });

  it('★ a `desatualizada` 200 is not kept: the next request asks the service again', async () => {
    stubAmbiente({ AMAZON_CHAMADAS: undefined });
    await semear(2 * DIA_MS);
    await get();
    await get();
    expect(leiturasDoArmazem()).toHaveLength(2);
    expect(resultados()).toEqual(['desatualizada', 'desatualizada']);
  });

  it('★ a 404 is not kept: the next request asks Amazon again', async () => {
    statusDefinicao = 404;
    expect((await erroDe(await get(), 404)).code).toBe(CODIGO.TIPO_DESCONHECIDO);
    await get();
    expect(contar('DEFINICAO')).toBe(2);
  });

  it('★ a 503 is not kept: with calls back on, the next request downloads', async () => {
    stubAmbiente({ AMAZON_CHAMADAS: undefined });
    await erroDe(await get(), 503);
    stubAmbiente({ AMAZON_CHAMADAS: 'on' });
    expect((await get()).status).toBe(200);
    expect(contar('DOWNLOAD')).toBe(1);
  });

  it('★ a 500 is not kept, and leaves SANITIZED: ONE ERROR line, no message; the next request answers', async () => {
    db.falharLeitura(CAMINHO_DOC, grpc(14, 'UNAVAILABLE'));
    await expect(get()).rejects.toMatchObject({ code: 14 });
    expect(linhasDefinicao()).toEqual([
      expect.objectContaining({ severity: 'ERROR', resultado: 'falhou', motivo: 'Firestore/14' }),
    ]);
    expect(linhasJson().filter((l) => l.severity === 'ERROR')).toHaveLength(1);
    db.falharLeitura(CAMINHO_DOC, null);
    expect((await get()).status).toBe(200);
  });

  it('★ a package failure leaves as a 500 SANITIZED: its class only, the stored token in no line and no error text', async () => {
    seedCredencial(db, CONTA, {
      access_token: 'token plantado com espaco',
      expirationDate: Date.now() + 30 * 60 * 1000,
    });
    const falha = await get().then(
      () => null,
      (e: unknown) => e,
    );
    expect(falha).toBeInstanceOf(FalhaTarefaAmazonError);
    expect(textoDe(falha)).not.toContain('token plantado');
    expect(linhasDefinicao()).toEqual([
      expect.objectContaining({ severity: 'ERROR', motivo: 'AmazonConfigError' }),
    ]);
    expect(stdout.linhas().join('\n')).not.toContain('token plantado');
    expect(chamadasFetch).toEqual([]);
  });

  it('★ a kept answer is not changed by a later request: the hit answers the same body, with no Firestore operation', async () => {
    const primeira: unknown = await (await get()).json();
    const operacoes = db.operacoes;
    // Another key in between, then the hit.
    await get(consultaDo('OUTRO_TIPO'));
    const depois = db.operacoes;
    const segunda = await get();
    cabecalhosOk(segunda);
    expect(await segunda.json()).toEqual(primeira);
    expect(db.operacoes).toBe(depois);
    expect(depois).toBeGreaterThan(operacoes);
    expect(resultados()).toEqual(['baixada', 'baixada', 'memoria']);
  });
});
