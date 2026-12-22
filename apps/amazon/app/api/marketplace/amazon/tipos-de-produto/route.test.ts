/**
 * `GET /api/marketplace/amazon/tipos-de-produto` — the thin route over `responderTiposAmazon`
 * (the search's own rungs are `obterDefinicao.test.ts`'s). Here, END TO END through the Admin
 * singleton, the real clock, the process environment and the stdout logger: BOTH permission
 * bits, the strict query (the text trimmed, then 2–200 UTF-16 units; a piece of an unencoded
 * text never named as a key), the editor switch (nothing read, nothing asked), the read
 * switch, rows outside the product type grammar dropped, no cache, the sanitized 500, and both
 * headers on every answer.
 *
 * Mocked: the Admin singleton (the fake db, a token verifier). D11: the route hands the body no
 * `fetch`, so the global one is what it reaches; here that global is a script. Every value is
 * invented; no line may carry the search text, a label, the seller id, a secret or the
 * caller's uid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_TIPOS_PRODUTO } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  consultaDefinicaoAmazonSchema,
  erroDefinicaoAmazonSchema,
  respostaTiposAmazonSchema,
} from '@delfrance/schemas';

import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '@/lib/amazon/core/valvulas';
import { CHAVE_SEM_NOME } from '@/lib/amazon/definicoes/corpoDefinicao';
import type { AmbienteAmazon } from '@/lib/amazon/env';
import { FalhaTarefaAmazonError } from '@/lib/amazon/notificacoes/notificacao';
import { FakeDb, asDb } from '@/lib/amazon/testing/fakeDb';
import {
  AMBIENTE_LIGADO,
  type ChamadaFetch,
  SEGREDOS,
  SPID_A,
  espiaoDeFetch,
  espiarStdout,
  respostaJson,
  seedConta,
  seedCredencial,
  stubAmbiente,
  textoDe,
  tokenDeAcesso,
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

const CONTA = 'conta-amz-rota-tipos';
const URL_ROTA = 'http://localhost:3011/api/marketplace/amazon/tipos-de-produto';
const TEXTO = 'textoplantadodabusca';
const ROTULO = 'Rotulo plantado da busca';
const UID = 'u-sentinela-tipos';
const PLANTADOS = [TEXTO, ROTULO, SPID_A, UID, ...SEGREDOS];
const CAMINHO_LWA = '/auth/o2/token';

const AMBIENTE_EDITOR: AmbienteAmazon = {
  ...AMBIENTE_LIGADO,
  [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on',
};

const com = (permissoes: bigint) => ({ uid: UID, permissions: permissoes.toString() });
const AMBOS = PERM.produto.read | PERM.integracao.read;

let db: FakeDb;
let stdout: ReturnType<typeof espiarStdout>;
let chamadasFetch: ChamadaFetch[];
let linhasDaBusca: unknown[];

const consultaDe = (busca: string) => `?integracaoId=${CONTA}&busca=${encodeURIComponent(busca)}`;
const QUERY = consultaDe(TEXTO);

function get(consulta = QUERY, opts: { semAuth?: boolean } = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.semAuth !== true) headers.set('authorization', 'Bearer id-token-de-teste');
  return GET(new Request(`${URL_ROTA}${consulta}`, { method: 'GET', headers }));
}

function cabecalhosOk(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
}

function nadaFeito() {
  expect(db.operacoes).toBe(0);
  expect(chamadasFetch).toEqual([]);
}

/** What Amazon was asked to search for, per search. */
const buscasEnviadas = () =>
  chamadasFetch
    .map((c) => new URL(c.url))
    .filter((u) => u.pathname === CAMINHO_TIPOS_PRODUTO)
    .map((u) => u.searchParams.get('itemName'));

const linhasJson = () => stdout.linhas().map((l) => JSON.parse(l) as Record<string, unknown>);
const linhasDefinicao = () => linhasJson().filter((l) => l.evento === 'definicao');

async function erroDe(res: Response, status: number) {
  expect(res.status).toBe(status);
  cabecalhosOk(res);
  return erroDefinicaoAmazonSchema.parse(await res.json());
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetAllReadCaches();
  db = new FakeDb();
  h.db = asDb(db);
  seedConta(db, CONTA, { selling_partner_id: SPID_A });
  seedCredencial(db, CONTA, { expirationDate: Date.now() + 30 * 60 * 1000 });
  h.verifyIdToken.mockResolvedValue(com(AMBOS));
  stubAmbiente(AMBIENTE_EDITOR);
  linhasDaBusca = [
    { name: 'TIPO_TESTE', displayName: ROTULO },
    { name: 'OUTRO_TIPO', displayName: null },
  ];
  const espiao = espiaoDeFetch((c) => {
    const url = new URL(c.url);
    if (url.pathname === CAMINHO_TIPOS_PRODUTO) {
      return respostaJson(200, { productTypes: linhasDaBusca, productTypeVersion: 'v-teste' });
    }
    if (url.pathname === CAMINHO_LWA) return tokenDeAcesso();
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
  __resetAllReadCaches();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/marketplace/amazon/tipos-de-produto', () => {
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
  ])('★ BOTH bits are required: %s ⇒ 403, with both headers, nothing read', async (_n, bits) => {
    h.verifyIdToken.mockResolvedValue(com(bits));
    const res = await get();
    expect(res.status).toBe(403);
    cabecalhosOk(res);
    nadaFeito();
  });

  it('★ NEAR-MISS both bits ⇒ 200 end to end: ONE search with the text, the rows in Amazon’s order', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    expect(respostaTiposAmazonSchema.parse(await res.json())).toEqual({
      tipos: [
        { productType: 'TIPO_TESTE', nome: ROTULO },
        { productType: 'OUTRO_TIPO', nome: 'OUTRO_TIPO' },
      ],
    });
    expect(buscasEnviadas()).toEqual([TEXTO]);
    expect(db.escritas).toEqual([]);
    expect(linhasDefinicao()).toEqual([
      expect.objectContaining({ acao: 'busca', resultado: 'baixada', tipos: 2 }),
    ]);
  });
});

describe('the strict query', () => {
  it.each<[string, string, string[]]>([
    ['an unknown key', `${QUERY}&extra=1`, ['extra']],
    [
      'a piece of an unencoded text as a key',
      `?integracaoId=${CONTA}&busca=camisa&${TEXTO}%20azul`,
      [CHAVE_SEM_NOME],
    ],
    ['a REPEATED key', `${QUERY}&busca=${TEXTO}`, ['busca']],
    ['a repeated conta', `${QUERY}&integracaoId=${CONTA}`, ['integracaoId']],
    ['no text', `?integracaoId=${CONTA}`, ['busca']],
    ['no conta', `?busca=${TEXTO}`, ['integracaoId']],
    ['a blank text', consultaDe('    '), ['busca']],
    ['ONE character after the trim', consultaDe(' a '), ['busca']],
    ['201 characters after the trim', consultaDe(` ${'a'.repeat(201)} `), ['busca']],
    ['a conta id with a slash', `?integracaoId=conta%2Foutra&busca=${TEXTO}`, ['integracaoId']],
  ])(
    '★ %s ⇒ 400 with the field PATHS, never a value; nothing read or asked',
    async (_c, consulta, caminhos) => {
      const corpo = await erroDe(await get(consulta), 400);
      expect(corpo).toMatchObject({ code: CODIGO.CONSULTA_INVALIDA, issues: caminhos });
      expect(JSON.stringify(corpo)).not.toContain(TEXTO);
      nadaFeito();
      expect(linhasDefinicao()).toEqual([
        expect.objectContaining({
          acao: 'busca',
          resultado: 'recusada',
          codigo: CODIGO.CONSULTA_INVALIDA,
          conta: null,
        }),
      ]);
    },
  );

  it.each<[string, string, string]>([
    ['2 characters', 'ab', 'ab'],
    ['2 characters after the trim', '  ab  ', 'ab'],
    ['200 characters after the trim', ` ${'a'.repeat(200)} `, 'a'.repeat(200)],
  ])('NEAR-MISS: %s is searched, trimmed', async (_c, busca, enviada) => {
    expect((await get(consultaDe(busca))).status).toBe(200);
    expect(buscasEnviadas()).toEqual([enviada]);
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
    expect((await erroDe(await get(), 503)).code).toBe(CODIGO.EDITOR_DESLIGADO);
    nadaFeito();
    expect(linhasDefinicao()).toEqual([
      expect.objectContaining({ acao: 'busca', resultado: 'recusada', conta: CONTA }),
    ]);
  });

  it('NEAR-MISS: exactly `on` passes', async () => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on' });
    expect((await get()).status).toBe(200);
  });

  it('★ the query comes BEFORE the switch: a bad query with the editor off is a 400', async () => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: undefined });
    expect((await erroDe(await get(consultaDe('a')), 400)).code).toBe(CODIGO.CONSULTA_INVALIDA);
    nadaFeito();
  });
});

describe('the service', () => {
  it('★ calls off: 503 AMAZON_CHAMADAS_DESLIGADAS, 0 fetches (a search has no stored copy)', async () => {
    stubAmbiente({ AMAZON_CHAMADAS: undefined });
    expect((await erroDe(await get(), 503)).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect(chamadasFetch).toEqual([]);
  });

  it('★ rows outside the product type grammar are dropped; every answered row is a `tipo` the definition route accepts (NEAR-MISS kept beside each)', async () => {
    linhasDaBusca = [
      { name: 'tipo_minusculo', displayName: null },
      { name: 'TIPO_VALIDO', displayName: null },
      { name: '9TIPO', displayName: null },
      { name: 'T', displayName: null },
      { name: `T${'A'.repeat(64)}`, displayName: null },
    ];
    const res = await get();
    expect(res.status).toBe(200);
    const { tipos } = respostaTiposAmazonSchema.parse(await res.json());
    expect(tipos.map((t) => t.productType)).toEqual(['TIPO_VALIDO', 'T']);
    for (const t of tipos) {
      expect(consultaDefinicaoAmazonSchema.shape.tipo.safeParse(t.productType).success).toBe(true);
    }
  });

  it('★ the route binds the real clock: a token 30 s from its expiry is renewed before the search (NEAR-MISS: 30 min left, nothing renewed)', async () => {
    const caminhos = () => chamadasFetch.map((c) => new URL(c.url).pathname);
    expect((await get()).status).toBe(200);
    expect(caminhos()).toEqual([CAMINHO_TIPOS_PRODUTO]);
    seedCredencial(db, CONTA, { expirationDate: Date.now() + 30_000 });
    expect((await get()).status).toBe(200);
    expect(caminhos()).toEqual([CAMINHO_TIPOS_PRODUTO, CAMINHO_LWA, CAMINHO_TIPOS_PRODUTO]);
  });

  it('★ NOT cached: two equal searches are two Amazon calls', async () => {
    await get();
    await get();
    expect(buscasEnviadas()).toEqual([TEXTO, TEXTO]);
  });

  it('★ a package failure leaves as a 500 SANITIZED: ONE ERROR line, its class only, nothing asked', async () => {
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
    expect(linhasJson().filter((l) => l.severity === 'ERROR')).toEqual([
      expect.objectContaining({ evento: 'definicao', acao: 'busca', motivo: 'AmazonConfigError' }),
    ]);
    expect(stdout.linhas().join('\n')).not.toContain('token plantado');
    expect(chamadasFetch).toEqual([]);
  });
});
