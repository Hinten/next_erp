/**
 * `POST /api/marketplace/amazon/vincular-pedido` — the thin route over
 * `vincularItemPedidoAmazon` (whose ladder `vinculoManual.test.ts` covers rung by rung). Here:
 * BOTH permission bits, the bindings END TO END through the REAL App Hosting root
 * (`lib/firebase/filaLeitura.ts` — region, valve, the stock queue's path and the reads
 * queue's), and both headers on every answer.
 *
 * Mocked: the Admin singleton (the fake db, a token verifier) and the Admin SDK's
 * `getFunctions` (a recording queue). D11: the route hands the body no `fetch`, so the global
 * one is what it reaches; here that global is a script with TWO answers, the listing search
 * and the LWA refresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { CAMINHO_LISTINGS, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  ID_LOTE_FEED_AMAZON_REGEX,
  MARKETPLACE_PEDIDO_TIPO,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  erroVinculoAmazonSchema,
  respostaVinculoAmazonSchema,
  tarefaAmazonSchema,
} from '@delfrance/schemas';

import { type TarefaEstoqueAmazon, nomeDaTarefaEstoque } from '@/lib/amazon/estoque/tarefaEstoque';
import { CHAVE_SEM_PRODUTO } from '@/lib/amazon/pedidos/itensAmazon';
import { makePedidoIdAmazon } from '@/lib/amazon/pedidos/orderIds';
import { FakeDb, asDb } from '@/lib/amazon/testing/fakeDb';
import {
  CORPO_DA_RESPOSTA_DO_TASKS,
  falhaDoFunctions,
} from '@/lib/amazon/testing/falhaDeEnfileiramento';
import {
  AMBIENTE_LIGADO,
  type ChamadaFetch,
  SPID_A,
  espiaoDeFetch,
  espiarStdout,
  respostaJson,
  seedConta,
  seedCredencial,
  stubAmbiente,
  tokenDeAcesso,
} from '@/lib/amazon/testing/fixtures';
import { ATUALIZADO_US, ORDER_ID_TESTE } from '@/lib/amazon/testing/pedidoWireAmazon';
import { idVinculoAmazon } from '@/lib/amazon/vinculos/idVinculoAmazon';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  db: undefined as unknown,
  getFunctions: vi.fn(),
  caminhos: [] as string[],
  chamadas: [] as unknown[][],
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
  getAdminApp: () => ({ name: 'app-de-teste' }),
}));

vi.mock('firebase-admin/functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-admin/functions')>();
  return { ...original, getFunctions: h.getFunctions };
});

const { POST } = await import('./route');

const CONTA = 'conta-amz-vinculo';
const SKU = 'SKU-VINC-1';
const ASIN = 'ASIN-UM';
const URL_ROTA = 'http://localhost:3011/api/marketplace/amazon/vincular-pedido';
const ITEM = 'ITEM-VINC-0001';
const PEDIDO_ID = makePedidoIdAmazon(CONTA, ORDER_ID_TESTE);
const CAMINHO_BUSCA = `${CAMINHO_LISTINGS}/${SPID_A}`;
const CAMINHO_LWA = '/auth/o2/token';
const CAMINHO_VINCULO = `produtos/p1/prodAmazon/${idVinculoAmazon(CONTA, SKU)}`;
const CORPO = { pedidoId: PEDIDO_ID, orderItemId: ITEM, produtoId: 'p1' };
const FILA_ESTOQUE = 'locations/xx-tarefas-1/functions/processAmazonStockPatch';
const FILA_LEITURA = 'locations/xx-tarefas-1/functions/filaLeituraAmazon';

/** A caller with exactly these bits; the uid is a sentinel no line may carry. */
const com = (permissoes: bigint) => ({
  uid: 'u-sentinela',
  permissions: permissoes.toString(),
});

let db: FakeDb;
let stdout: ReturnType<typeof espiarStdout>;
let chamadasFetch: ChamadaFetch[];

function post(corpo: unknown, opts: { semAuth?: boolean } = {}): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (opts.semAuth !== true) headers.set('authorization', 'Bearer id-token-de-teste');
  return POST(new Request(URL_ROTA, { method: 'POST', headers, body: JSON.stringify(corpo) }));
}

function cabecalhosOk(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
}

/** Nothing was read, written, enqueued or asked of Amazon. */
function nadaFeito() {
  expect(db.operacoes).toBe(0);
  expect(h.getFunctions).not.toHaveBeenCalled();
  expect(chamadasFetch).toEqual([]);
}

const linhasDoVinculo = () =>
  stdout
    .linhas()
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.evento === 'vinculo');

beforeEach(() => {
  vi.clearAllMocks();
  __resetAllReadCaches();
  db = new FakeDb();
  h.db = asDb(db);
  seedConta(db, CONTA, { selling_partner_id: SPID_A });
  // The route binds the real clock: the credential is fresh against it.
  seedCredencial(db, CONTA, { expirationDate: Date.now() + 30 * 60 * 1000 });
  db.seed('produtos/p1', { nome: 'Produto 1', paiId: null });
  db.seed(`pedidos/${PEDIDO_ID}`, {
    numero: ORDER_ID_TESTE,
    integracaoPedidoOuterRef: `documents/integracao/${CONTA}`,
    marketplace: { tipo: MARKETPLACE_PEDIDO_TIPO.amazon },
    lastMarketplaceUpdate: ATUALIZADO_US,
    hasUserInteraction: false,
    itens: {
      [CHAVE_SEM_PRODUTO]: [
        { mktplaceId: ITEM, sku: SKU, nomeDeVenda: 'Item', quantidade: 1, precoDeVenda: 10 },
      ],
    },
  });
  h.caminhos.length = 0;
  h.chamadas.length = 0;
  h.verifyIdToken.mockResolvedValue(com(PERM.produto.write | PERM.pedido.write));
  h.getFunctions.mockImplementation(() => ({
    taskQueue: (caminho: string) => {
      h.caminhos.push(caminho);
      return {
        enqueue: (...args: unknown[]) => {
          h.chamadas.push(args);
          return Promise.resolve();
        },
      };
    },
  }));
  stubAmbiente({
    ...AMBIENTE_LIGADO,
    AMAZON_TASKS_REGION: 'xx-tarefas-1',
    FUNCTIONS_REGION: '',
    AMAZON_TASKS_DISABLED: '',
    // What WOULD stop a stock write — the route must not care (the task reads it).
    AMAZON_MODO_ESTOQUE: 'off',
    AMAZON_CANARIO_ESTOQUE: '',
  });
  stdout = espiarStdout();
  const espiao = espiaoDeFetch((c) => {
    const url = new URL(c.url);
    if (c.metodo === 'POST' && url.pathname === CAMINHO_LWA) return tokenDeAcesso();
    if (c.metodo !== 'GET' || url.pathname !== CAMINHO_BUSCA) {
      throw new Error(`rota não roteirizada: ${c.metodo} ${url.pathname}`);
    }
    return respostaJson(200, {
      numberOfResults: 1,
      items: [
        {
          sku: SKU,
          summaries: [{ marketplaceId: MARKETPLACE_ID_BR, asin: ASIN, productType: 'PRODUCT' }],
          fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 3 }],
          relationships: [{ marketplaceId: MARKETPLACE_ID_BR, relationships: [] }],
        },
      ],
    });
  });
  chamadasFetch = espiao.chamadas;
  vi.stubGlobal('fetch', espiao.fetch);
});

afterEach(() => {
  // ★ The caller's uid reaches no line; the link's own line names no SKU, ASIN or produto.
  expect(stdout.linhas().join('\n')).not.toContain('u-sentinela');
  for (const linha of linhasDoVinculo()) {
    for (const proibido of [SKU, ASIN, 'Produto 1', '"p1"']) {
      expect(JSON.stringify(linha), proibido).not.toContain(proibido);
    }
  }
  stdout.restaurar();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  __resetAllReadCaches();
});

describe('POST /api/marketplace/amazon/vincular-pedido', () => {
  it('exports POST only, on the node runtime, never cached', async () => {
    const rota = await import('./route');
    expect(Object.keys(rota).sort()).toEqual(['POST', 'dynamic', 'runtime']);
    expect(rota.dynamic).toBe('force-dynamic');
    expect(rota.runtime).toBe('nodejs');
  });

  it('no Bearer token ⇒ 401, with both headers, nothing read, called or enqueued', async () => {
    const res = await post(CORPO, { semAuth: true });
    expect(res.status).toBe(401);
    cabecalhosOk(res);
    nadaFeito();
  });

  it.each([
    ['produto.write alone', PERM.produto.write],
    ['pedido.write alone', PERM.pedido.write],
    [
      'the conta screen’s pair (produto.write + integracao.write)',
      PERM.produto.write | PERM.integracao.write,
    ],
  ])('★ BOTH bits are required: %s ⇒ 403, with both headers, nothing read', async (_n, bits) => {
    h.verifyIdToken.mockResolvedValue(com(bits));
    const res = await post(CORPO);
    expect(res.status).toBe(403);
    cabecalhosOk(res);
    nadaFeito();
  });

  it('★ NEAR-MISS both bits ⇒ 200 end to end: the stored line’s SKU linked, ONE NAMED task onto the stock queue, then ONE unnamed re-import onto the READS queue, both REGION-QUALIFIED', async () => {
    const res = await post(CORPO);
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    // ★ The RAW body, EXACTLY these keys (the schema strips unknown ones), then the contract.
    const corpo: unknown = await res.json();
    expect(corpo).toEqual({
      vinculo: RESULTADO_VINCULO_AMAZON.criado,
      produtoId: 'p1',
      asin: ASIN,
      estoque: ESTOQUE_VINCULO_AMAZON.enfileirado,
      reimportacao: REIMPORTACAO_VINCULO_AMAZON.enfileirada,
    });
    expect(respostaVinculoAmazonSchema.safeParse(corpo).success).toBe(true);
    expect(chamadasFetch).toHaveLength(1);
    expect(db.escritas.map((e) => [e.verbo, e.caminho])).toEqual([['create', CAMINHO_VINCULO]]);

    expect(h.caminhos).toEqual([FILA_ESTOQUE, FILA_LEITURA]);
    expect(h.chamadas).toHaveLength(2);
    const [estoque, reimportacao] = h.chamadas;
    const [tarefa, extras] = estoque as [TarefaEstoqueAmazon, { id: string }];
    expect(tarefa).toMatchObject({ contaId: CONTA, sku: SKU, origem: 'manual' });
    expect(tarefa.referencia).toMatch(ID_LOTE_FEED_AMAZON_REGEX);
    expect(extras).toEqual({ id: nomeDaTarefaEstoque(tarefa) });
    // The poll's own payload, ALONE: no task id, no delay.
    expect(reimportacao).toHaveLength(1);
    expect(tarefaAmazonSchema.safeParse(reimportacao?.[0]).success).toBe(true);
    expect(reimportacao?.[0]).toMatchObject({
      origem: 'poll',
      contaId: CONTA,
      sellerId: SPID_A,
      amazonOrderId: ORDER_ID_TESTE,
      lastUpdatedUs: ATUALIZADO_US,
    });
    expect(linhasDoVinculo()).toEqual([
      expect.objectContaining({
        severity: 'INFO',
        rota: 'vincular-pedido',
        resultado: 'criado',
        pedido: ORDER_ID_TESTE,
        estoque: 'enfileirado',
        reimportacao: 'enfileirada',
      }),
    ]);
  });

  it('★ a repeat answers `existente` and mints its OWN reference (a second stock task name): a fixed one would be dropped inside the name’s tombstone window', async () => {
    await post(CORPO);
    const corpo = respostaVinculoAmazonSchema.parse(await (await post(CORPO)).json());
    expect(corpo).toMatchObject({
      vinculo: RESULTADO_VINCULO_AMAZON.existente,
      estoque: ESTOQUE_VINCULO_AMAZON.enfileirado,
    });
    // The stock enqueues alone are NAMED; the two re-imports carry no id.
    const nomes = h.chamadas.flatMap(([, extras]) =>
      extras === undefined ? [] : [(extras as { id: string }).id],
    );
    expect(nomes).toHaveLength(2);
    expect(new Set(nomes).size).toBe(2);
  });

  it('★ the route’s clock is the real one: an access token one minute past its end is refreshed BEFORE the search', async () => {
    seedCredencial(db, CONTA, { expirationDate: Date.now() - 60_000 });
    const res = await post(CORPO);
    expect(res.status).toBe(200);
    expect(chamadasFetch.map((c) => new URL(c.url).pathname)).toEqual([CAMINHO_LWA, CAMINHO_BUSCA]);
  });

  it('the read switch off ⇒ 503 AMAZON_CHAMADAS_DESLIGADAS, ZERO Firestore operations', async () => {
    vi.stubEnv('AMAZON_CHAMADAS', '');
    const res = await post(CORPO);
    expect(res.status).toBe(503);
    cabecalhosOk(res);
    expect(await res.json()).toMatchObject({ code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS });
    nadaFeito();
  });

  it('★ AMAZON_TASKS_DISABLED=1 with no region set ⇒ 200, linked, `nao-tentado` and `adiada` (ONE failure document for the sweep), the SDK untouched', async () => {
    vi.stubEnv('AMAZON_TASKS_DISABLED', '1');
    vi.stubEnv('AMAZON_TASKS_REGION', '');
    const res = await post(CORPO);
    expect(res.status).toBe(200);
    cabecalhosOk(res);
    expect(respostaVinculoAmazonSchema.parse(await res.json())).toMatchObject({
      vinculo: RESULTADO_VINCULO_AMAZON.criado,
      estoque: ESTOQUE_VINCULO_AMAZON.naoTentado,
      reimportacao: REIMPORTACAO_VINCULO_AMAZON.adiada,
    });
    expect(db.ler(CAMINHO_VINCULO)).toBeDefined();
    expect(db.caminhos().filter((p) => p.startsWith('notificacoesAmazon/'))).toHaveLength(1);
    expect(h.getFunctions).not.toHaveBeenCalled();
  });

  it('★ a `sku` in the body ⇒ 400 AMAZON_VINCULO_CORPO_INVALIDO, with both headers, nothing read', async () => {
    const res = await post({ ...CORPO, sku: SKU });
    expect(res.status).toBe(400);
    cabecalhosOk(res);
    expect(erroVinculoAmazonSchema.parse(await res.json())).toMatchObject({
      code: CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO,
      issues: ['sku'],
    });
    nadaFeito();
  });

  it('a 409 carries its `motivo` through the envelope', async () => {
    db.seed(`pedidos/${PEDIDO_ID}`, { numero: ORDER_ID_TESTE, integracaoPedidoOuterRef: null });
    const res = await post(CORPO);
    expect(res.status).toBe(409);
    cabecalhosOk(res);
    expect(erroVinculoAmazonSchema.parse(await res.json())).toMatchObject({
      code: CODIGO_ERRO_VINCULO_AMAZON.RECUSADO,
      motivo: MOTIVO_RECUSA_VINCULO_AMAZON.pedidoNaoAmazon,
    });
    expect(chamadasFetch).toEqual([]);
    expect(db.escritas).toEqual([]);
  });

  it('★ an unset region PROPAGATES before ANY Firestore read, after ONE ERROR line', async () => {
    vi.stubEnv('AMAZON_TASKS_REGION', '');
    await expect(post(CORPO)).rejects.toThrow(/AMAZON_TASKS_REGION/);
    nadaFeito();
    expect(linhasDoVinculo()).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        rota: 'vincular-pedido',
        resultado: 'falhou',
        motivo: 'AMAZON_TASKS_REGION/MissingRegionError',
      }),
    ]);
  });

  it('★ a RAW SDK failure (permission-denied 403) on both queues keeps the 200 (`nao-enfileirado`, `adiada`), and nothing of the answered body reaches the answer, the failure document or a line', async () => {
    h.getFunctions.mockImplementation(() => ({
      taskQueue: () => ({
        enqueue: () => Promise.reject(falhaDoFunctions('permission-denied', 403)),
      }),
    }));
    const res = await post(CORPO);
    expect(res.status).toBe(200);
    const texto = await res.text();
    expect(respostaVinculoAmazonSchema.parse(JSON.parse(texto))).toMatchObject({
      estoque: ESTOQUE_VINCULO_AMAZON.naoEnfileirado,
      reimportacao: REIMPORTACAO_VINCULO_AMAZON.adiada,
    });
    const documentos = db
      .caminhos()
      .filter((p) => p.startsWith('notificacoesAmazon/'))
      .map((p) => db.ler(p));
    expect(documentos).toHaveLength(1);
    expect(linhasDoVinculo()).toEqual([expect.objectContaining({ severity: 'ERROR' })]);
    for (const saida of [texto, JSON.stringify(documentos), stdout.linhas().join('\n')]) {
      expect(saida).not.toContain(CORPO_DA_RESPOSTA_DO_TASKS);
    }
  });
});
