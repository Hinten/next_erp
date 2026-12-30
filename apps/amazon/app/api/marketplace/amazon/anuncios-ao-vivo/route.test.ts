/**
 * `POST /api/marketplace/amazon/anuncios-ao-vivo` — the thin route over
 * `responderAnunciosAoVivoAmazon` (the ladder, the partial answers and the turn are
 * `corpoAnunciosAoVivo.test.ts`'s). Here, END TO END through the Admin singleton, the real clock
 * and sleep, the process environment and the stdout logger: BOTH permission bits, in front of
 * everything else, the two switches, a whole answer, the pace and the turn in real time, a 500, and
 * both headers on every answer.
 *
 * Mocked: the Admin singleton (the fake db, a token verifier). D11: the route hands the body no
 * `fetch`, so the global one is what it reaches; here that global is a script. Every value is
 * invented; no line may carry the seller id, a secret, the caller's uid, or, in this flow's own
 * lines, a SKU, a title or a value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_LISTINGS, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON as CODIGO,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON as ESTADO,
  MOTIVO_ANUNCIOS_AO_VIVO_AMAZON as MOTIVO,
  erroAnunciosAoVivoAmazonSchema,
  respostaAnunciosAoVivoAmazonSchema,
} from '@delfrance/schemas';

import { pedidosAoVivoEmCurso } from '@/lib/amazon/anunciosAoVivo/vezAoVivo';
import { CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON } from '@/lib/amazon/core/valvulas';
import { INTERVALO_GETS_LISTINGS_AMAZON_MS } from '@/lib/amazon/listings/leituraLoteListings';
import { FakeDb, asDb, grpc } from '@/lib/amazon/testing/fakeDb';
import {
  AMBIENTE_LIGADO,
  type ChamadaFetch,
  SEGREDOS,
  SPID_A,
  caminhoConta,
  espiaoDeFetch,
  espiarStdout,
  respostaJson,
  seedConta,
  seedCredencial,
  stubAmbiente,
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

const { POST } = await import('./route');

const CONTA = 'conta-amz-rota-ao-vivo';
const CAMINHO_BUSCA = `${CAMINHO_LISTINGS}/${SPID_A}`;
const UID = 'u-sentinela-ao-vivo';
const TITULO = 'Titulo plantado da rota';
const VALOR = 'valor-plantado-da-rota';
const SKU = 'SKU-PLANTADO-1';
const SKU_FORA = 'SKU-PLANTADO-2';
const SKU_FORA_2 = 'SKU-PLANTADO-3';

/** A caller with exactly these bits; the uid is a sentinel no line may carry. */
const com = (permissoes: bigint) => ({ uid: UID, permissions: permissoes.toString() });
const AMBOS = PERM.produto.read | PERM.integracao.read;

let db: FakeDb;
let stdout: ReturnType<typeof espiarStdout>;
let chamadasFetch: ChamadaFetch[];
let statusDoGet: number;
/** Holds a search until it settles. */
let portao: Promise<void> | null;
/** When each single read reached Amazon. */
let getsEmMs: number[];

const CORPO = { integracaoId: CONTA, skus: [SKU, SKU_FORA] };

function post(corpo: unknown = CORPO, opts: { semAuth?: boolean } = {}): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (opts.semAuth !== true) headers.set('authorization', 'Bearer id-token-de-teste');
  return POST(
    new Request('http://localhost:3011/api/marketplace/amazon/anuncios-ao-vivo', {
      method: 'POST',
      headers,
      body: JSON.stringify(corpo),
    }),
  );
}

function cabecalhosOk(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
}

/** Nothing was read, written or asked of Amazon. */
function nadaFeito() {
  expect(db.operacoes).toBe(0);
  expect(chamadasFetch).toEqual([]);
}

async function erroDe(res: Response, status: number) {
  expect(res.status).toBe(status);
  cabecalhosOk(res);
  return erroAnunciosAoVivoAmazonSchema.parse(await res.json());
}

const linhas = () => stdout.linhas().map((l) => JSON.parse(l) as Record<string, unknown>);
const respostas = () =>
  linhas().filter((l) => l.evento === 'anuncios-ao-vivo' && l.fase === 'resposta');

beforeEach(() => {
  vi.clearAllMocks();
  __resetAllReadCaches();
  db = new FakeDb();
  h.db = asDb(db);
  seedConta(db, CONTA, { selling_partner_id: SPID_A });
  // The route binds the real clock: the credential is fresh against it.
  seedCredencial(db, CONTA, { expirationDate: Date.now() + 30 * 60 * 1000 });
  h.verifyIdToken.mockResolvedValue(com(AMBOS));
  stubAmbiente({ ...AMBIENTE_LIGADO, [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on' });
  statusDoGet = 404;
  portao = null;
  getsEmMs = [];
  const espiao = espiaoDeFetch(async (c) => {
    const { pathname } = new URL(c.url);
    if (pathname === CAMINHO_BUSCA) {
      if (portao !== null) await portao;
      const item = {
        sku: SKU,
        summaries: [{ marketplaceId: MARKETPLACE_ID_BR, itemName: TITULO }],
        attributes: { campo_de_teste: [{ value: VALOR }] },
      };
      return respostaJson(200, { numberOfResults: 1, items: [item] });
    }
    if ([SKU_FORA, SKU_FORA_2].some((s) => pathname === `${CAMINHO_BUSCA}/${s}`)) {
      getsEmMs.push(Date.now());
      return respostaJson(statusDoGet, { errors: [{ code: 'NOT_FOUND', message: VALOR }] });
    }
    throw new Error(`rota não roteirizada: ${pathname}`);
  });
  chamadasFetch = espiao.chamadas;
  vi.stubGlobal('fetch', espiao.fetch);
  stdout = espiarStdout();
});

afterEach(() => {
  const todas = stdout.linhas().join('\n');
  const nossas = linhas()
    .filter((l) => l.evento === 'anuncios-ao-vivo')
    .map((l) => JSON.stringify(l))
    .join('\n');
  stdout.restaurar();
  for (const plantado of [SPID_A, UID, ...SEGREDOS]) {
    expect(todas, plantado).not.toContain(plantado);
  }
  for (const plantado of [TITULO, VALOR, 'SKU']) expect(nossas, plantado).not.toContain(plantado);
  expect(db.escritas).toEqual([]);
  expect(pedidosAoVivoEmCurso()).toBe(0);
  __resetAllReadCaches();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/marketplace/amazon/anuncios-ao-vivo', () => {
  it('exports POST only, on the node runtime, never cached', async () => {
    const rota = await import('./route');
    expect(Object.keys(rota).sort()).toEqual(['POST', 'dynamic', 'runtime']);
    expect(rota.dynamic).toBe('force-dynamic');
    expect(rota.runtime).toBe('nodejs');
  });

  it('no Bearer token ⇒ 401, with both headers, nothing read or asked', async () => {
    const res = await post(CORPO, { semAuth: true });
    expect(res.status).toBe(401);
    cabecalhosOk(res);
    nadaFeito();
    expect(respostas()).toEqual([]);
  });

  it.each([
    ['produto.read alone', PERM.produto.read],
    ['integracao.read alone', PERM.integracao.read],
    ['the conta routes’ pair', PERM.integracao.read | PERM.integracao.write],
    ['the two WRITE bits', PERM.produto.write | PERM.integracao.write],
  ])('★ BOTH bits are required: %s ⇒ 403, with both headers, nothing read', async (_n, bits) => {
    h.verifyIdToken.mockResolvedValue(com(bits));
    const res = await post();
    expect(res.status).toBe(403);
    cabecalhosOk(res);
    nadaFeito();
  });

  it('★ the permission comes FIRST: a 403 even for a bad body with the editor off', async () => {
    h.verifyIdToken.mockResolvedValue(com(PERM.produto.read));
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: undefined });
    expect((await post({ skus: [] })).status).toBe(403);
    nadaFeito();
  });

  it('★ NEAR-MISS both bits ⇒ 200 end to end: the search, then the missed SKU alone', async () => {
    const antes = Date.now();
    const res = await post();
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    const corpo = respostaAnunciosAoVivoAmazonSchema.parse(await res.json());
    expect(corpo.anuncios).toMatchObject([
      {
        sku: SKU,
        estado: ESTADO.listado,
        titulo: TITULO,
        atributos: { campo_de_teste: [{ value: VALOR }] },
      },
      { sku: SKU_FORA, estado: ESTADO.ausente, atributos: null },
    ]);
    expect(corpo.lidoEmMs).toBeGreaterThanOrEqual(antes);
    expect(corpo.lidoEmMs).toBeLessThanOrEqual(Date.now());
    expect(chamadasFetch).toHaveLength(2);
    expect(respostas()).toEqual([
      expect.objectContaining({ severity: 'INFO', resultado: 'lida', conta: CONTA }),
    ]);
  });

  it('★ a single read that fails ⇒ still 200, that SKU `nao-lido`, never `ausente`', async () => {
    statusDoGet = 429;
    const res = await post();
    expect(res.status).toBe(200);
    const corpo = respostaAnunciosAoVivoAmazonSchema.parse(await res.json());
    expect(corpo.anuncios.map((a) => [a.estado, a.motivo])).toEqual([
      [ESTADO.listado, null],
      [ESTADO.naoLido, MOTIVO.limite],
    ]);
    expect(respostas()).toEqual([
      expect.objectContaining({ severity: 'WARNING', resultado: 'parcial' }),
    ]);
  });

  it('★ the route’s sleep is REAL, and in ms: the second single read arrives well after the first', async () => {
    const res = await post({ ...CORPO, skus: [SKU, SKU_FORA, SKU_FORA_2] });
    expect(res.status).toBe(200);
    expect(getsEmMs).toHaveLength(2);
    // The pace is kept between the STARTS of the calls (`corpoAnunciosAoVivo.test.ts`, by its own
    // clock); these are arrivals, which a busy machine moves. Half of it proves the sleep.
    expect((getsEmMs[1] ?? 0) - (getsEmMs[0] ?? 0)).toBeGreaterThanOrEqual(
      INTERVALO_GETS_LISTINGS_AMAZON_MS / 2,
    );
  });

  it('★ the wait for the turn is REAL: a second person is served after the first, not refused', async () => {
    let abrir: () => void = () => undefined;
    portao = new Promise((r) => {
      abrir = r;
    });
    const um = post();
    const dois = post();
    // Longer than a wait given in the wrong unit.
    await new Promise((r) => setTimeout(r, 60));
    expect(chamadasFetch).toHaveLength(1);
    abrir();
    expect((await um).status).toBe(200);
    expect((await dois).status).toBe(200);
    expect(respostas().map((l) => l.resultado)).toEqual(['lida', 'lida']);
  });

  it('a bad body ⇒ 400 with the field paths and both headers', async () => {
    const r = await erroDe(await post({ ...CORPO, skus: [SKU, SKU] }), 400);
    expect(r).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues: ['skus'] });
    nadaFeito();
  });

  it('★ the two switches, from the process environment: the editor off reads nothing; calls off, the shared code', async () => {
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: undefined });
    expect((await erroDe(await post(), 503)).code).toBe(CODIGO.EDITOR_DESLIGADO);
    stubAmbiente({ [CHAVE_EDITOR_ANUNCIOS_ENV_AMAZON]: 'on', AMAZON_CHAMADAS: undefined });
    expect((await erroDe(await post(), 503)).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    nadaFeito();
  });

  it('a Firestore failure PROPAGATES, after one ERROR line', async () => {
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharLeitura(caminhoConta(CONTA), falha);
    await expect(post()).rejects.toBe(falha);
    expect(chamadasFetch).toEqual([]);
    expect(respostas()).toEqual([
      expect.objectContaining({ severity: 'ERROR', resultado: 'falhou', motivo: 'Firestore/14' }),
    ]);
  });
});
