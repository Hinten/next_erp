/**
 * The link routes' ladder (master plan step 9, `vinculoManual.ts`) over the shared FakeDb, a
 * scripted `fetch` and the REAL producers over recording queues: every guard with its
 * near-miss, and the counters that pin the ladder's ORDER — Firestore reads, context loads
 * (the real loader, counted through a pass-through mock), credential reads and Amazon calls.
 *
 * After EVERY test: the global `fetch` was never called, and no `evento: 'vinculo'` line names
 * a SKU, an ASIN, a listing title or a produto id.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  AmazonAuthError,
  AmazonConfigError,
  AmazonHttpError,
  AmazonNotFoundError,
  AmazonSchemaError,
  AmazonThrottleError,
  CAMINHO_LISTINGS,
  type ContextoRequisicaoAmazon,
  MARKETPLACE_ID_BR,
} from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON as CODIGO,
  ESTOQUE_VINCULO_AMAZON as ESTOQUE,
  INTEGRACAO_TIPO,
  MARKETPLACE_PEDIDO_TIPO,
  MAX_UNIDADES_SKU_VINCULO_AMAZON,
  MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON as NAO_ENCONTRADO,
  MOTIVO_RECUSA_VINCULO_AMAZON as RECUSA,
  REIMPORTACAO_VINCULO_AMAZON as REIMPORTACAO,
  RESULTADO_VINCULO_AMAZON as RESULTADO,
  erroVinculoAmazonSchema,
  produtoAmazonLinkSchema,
  respostaVinculoAmazonSchema,
  tarefaAmazonSchema,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import {
  ChamadasAmazonDesligadasError,
  ConfigAmazonAusenteError,
  ContaAmazonInativaError,
  ContaAmazonNaoConectadaError,
} from '../core/erros';
import type { AmbienteAmazon } from '../env';
import {
  AmazonEstoqueRegiaoDaFilaInvalidaError,
  type FilaEstoqueAmazon,
  criarProdutorEstoqueAmazon,
} from '../estoque/produtorEstoque';
import {
  MAX_UNIDADES_SKU_TAREFA_ESTOQUE,
  ORIGEM_TAREFA_ESTOQUE_AMAZON,
  type TarefaEstoqueAmazon,
} from '../estoque/tarefaEstoque';
import { criarAgendadorAmazon } from '../notificacoes/agendador';
import {
  FalhaTarefaAmazonError,
  type PayloadNotificacaoAmazon,
  docIdNotificacaoAmazon,
} from '../notificacoes/notificacao';
import { PedidoAmazonIlegivelError } from '../pedidos/erros';
import {
  FALHA_LEITURA_AMAZON as FALHA,
  type FalhaLeituraAmazon,
  classificarFalhaDeLeituraAmazon,
} from '../pedidos/falhaLeituraAmazon';
import { CHAVE_SEM_PRODUTO } from '../pedidos/itensAmazon';
import { makePedidoIdAmazon } from '../pedidos/orderIds';
import { CAMPOS_UNIDADE_DO_DONO_AMAZON } from '../pedidos/vinculoProdutoAmazon';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { falhaDeConfiguracaoDoFunctions, falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import {
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  SPID_A,
  caminhoConta,
  caminhoCredencial,
  type LinhaDeLog,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
  tokenDeAcesso,
} from '../testing/fixtures';
import { ATUALIZADO_US, ORDER_ID_TESTE } from '../testing/pedidoWireAmazon';
import { idVinculoAmazon } from './idVinculoAmazon';
import {
  CAMPOS_CONTA_VINCULO_AMAZON,
  CAMPOS_PEDIDO_VINCULO_AMAZON,
  type DepsVinculoPedidoAmazon,
  ROTA_VINCULO_PEDIDO_AMAZON,
  ROTA_VINCULO_SKU_AMAZON,
  type ResultadoVinculoManualAmazon,
  vincularItemPedidoAmazon,
  vincularSkuAmazon,
} from './vinculoManual';

/** Every context load, counted through the REAL loader — or failed with `falha`, when set. */
const h = vi.hoisted(() => ({ cargas: 0, falha: null as Error | null }));

vi.mock('../core/contexto', async (original) => {
  const real = await original<typeof import('../core/contexto')>();
  return {
    ...real,
    loadAmazonContext: (...args: Parameters<typeof real.loadAmazonContext>) => {
      h.cargas += 1;
      return h.falha === null ? real.loadAmazonContext(...args) : Promise.reject(h.falha);
    },
  };
});

const CONTA = 'conta-amz-vinculo';
const PRODUTO = 'prod-vinc-1';
const SKU = 'SKU-VINC-1';
const ASIN = 'ASIN-UM';
const TITULO = 'Titulo do anuncio de teste';
const ORDER = ORDER_ID_TESTE;
const PEDIDO_ID = makePedidoIdAmazon(CONTA, ORDER);
const ITEM = 'ITEM-VINC-0001';
const URL_SKU = 'http://localhost:3011/api/marketplace/amazon/vincular';
const URL_PEDIDO = 'http://localhost:3011/api/marketplace/amazon/vincular-pedido';
const CAMINHO_BUSCA = `${CAMINHO_LISTINGS}/${SPID_A}`;
const REF_CONTA = `documents/integracao/${CONTA}`;

/** What both live reads ask for: the gate's three datasets (the channel and the relationships). */
const INCLUIDOS = 'summaries,fulfillmentAvailability,relationships';

const LWA = 'LWA';
const BUSCA = 'BUSCA';
const GET = 'GET';

/** Where the link of `sku` lands under `detentor`. */
const caminhoVinculo = (detentor: string, sku = SKU) =>
  `produtos/${detentor}/prodAmazon/${idVinculoAmazon(CONTA, sku)}`;

/* -------------------------------------------------------------------------- */
/*                               the wire fixtures                            */
/* -------------------------------------------------------------------------- */

interface Roteiro {
  readonly status?: number;
  readonly corpo?: unknown;
}

/** A merchant-fulfilled BR listing of `sku`, titled, with no relationship. */
function listingWire(sku = SKU, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sku,
    summaries: [
      {
        marketplaceId: MARKETPLACE_ID_BR,
        asin: ASIN,
        productType: 'PRODUCT',
        status: ['BUYABLE'],
        itemName: TITULO,
      },
    ],
    fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 3 }],
    relationships: [{ marketplaceId: MARKETPLACE_ID_BR, relationships: [] }],
    ...extra,
  };
}

/** A BR relationship block of `type`, with one child. */
const relacao = (type: string) => ({
  relationships: [
    { marketplaceId: MARKETPLACE_ID_BR, relationships: [{ type, childSkus: ['FILHO-1'] }] },
  ],
});

const busca = (...itens: Record<string, unknown>[]): Roteiro => ({
  status: 200,
  corpo: { numberOfResults: itens.length, items: itens },
});

const erroHttp = (status: number, codigo: string): Roteiro => ({
  status,
  corpo: { errors: [{ code: codigo, message: 'texto da Amazon' }] },
});

/* -------------------------------------------------------------------------- */
/*                                 the scenario                               */
/* -------------------------------------------------------------------------- */

interface FilaDeTeste<T> {
  readonly enfileiradas: { readonly payload: T; readonly id: string | null }[];
  /** A transport failure, thrown at the NEXT enqueue (the real producer names it). */
  falha: (() => unknown) | null;
}

interface Cenario {
  readonly fake: FakeDb;
  readonly log: ReturnType<typeof loggerEspiao>;
  /** Every request that reached the scripted fetch, in order. */
  readonly chamadas: string[];
  /** The `identifiers` of every search. */
  readonly identificadores: (string | null)[];
  /** The decoded SKU segment of every listing read. */
  readonly lidos: string[];
  /** The `includedData` of every search and listing read. */
  readonly incluidos: (string | null)[];
  busca: Roteiro[];
  get: Roteiro[];
  ambiente: AmbienteAmazon;
  filaEstoqueDesligada: boolean;
  /** The stock producer's OWN valve (closed after the root read it). */
  produtorDesligado: boolean;
  filaLeituraDesligada: boolean;
  regiao: () => string;
  /** What `gerarReferencia` answers instead of its counter, when set. */
  referenciaFixa: string | null;
  readonly estoque: FilaDeTeste<TarefaEstoqueAmazon>;
  readonly leitura: FilaDeTeste<PayloadNotificacaoAmazon>;
  readonly referencias: string[];
  /** How many times a route built the Firestore handle. */
  bancos: number;
  readonly respostas: ResultadoVinculoManualAmazon[];
  deps(): DepsVinculoPedidoAmazon;
  sku(corpo?: unknown): Promise<ResultadoVinculoManualAmazon>;
  pedido(corpo?: unknown): Promise<ResultadoVinculoManualAmazon>;
}

const cenarios: Cenario[] = [];

function requisicao(url: string, corpo: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  });
}

function proxima(fila: Roteiro[]): Roteiro {
  const r = fila.length > 1 ? fila.shift() : fila[0];
  if (r === undefined) throw new Error('sem resposta roteirizada');
  return r;
}

function filaDeTeste<T>(): FilaDeTeste<T> {
  return { enfileiradas: [], falha: null };
}

/** A connected Amazon conta with a fresh credential, and ONE plain produto. */
function cenario(): Cenario {
  const fake = new FakeDb();
  seedConta(fake, CONTA, { selling_partner_id: SPID_A });
  seedCredencial(fake, CONTA);
  produto(fake, PRODUTO);
  fake.exigirMascaraEm('produtos');
  fake.exigirMascaraEm('pedidos');
  fake.exigirMascaraEm('prodAmazon');
  const log = loggerEspiao();
  const c: Cenario = {
    fake,
    log,
    chamadas: [],
    identificadores: [],
    lidos: [],
    incluidos: [],
    busca: [busca(listingWire())],
    get: [{ status: 200, corpo: listingWire() }],
    ambiente: AMBIENTE_LIGADO,
    filaEstoqueDesligada: false,
    produtorDesligado: false,
    filaLeituraDesligada: false,
    regiao: () => 'regiao-teste1',
    referenciaFixa: null,
    estoque: filaDeTeste(),
    leitura: filaDeTeste(),
    referencias: [],
    bancos: 0,
    respostas: [],
    deps: () => ({
      ambiente: c.ambiente,
      db: () => {
        c.bancos += 1;
        return asDb(fake);
      },
      filaEstoqueDesligada: c.filaEstoqueDesligada,
      filaLeituraDesligada: c.filaLeituraDesligada,
      regiao: () => c.regiao(),
      produtor: () =>
        criarProdutorEstoqueAmazon({
          desligado: c.produtorDesligado,
          fila: (): FilaEstoqueAmazon => ({
            enqueue: (tarefa, opcoes) => {
              const falha = c.estoque.falha;
              if (falha !== null) return Promise.reject(falha());
              c.estoque.enfileiradas.push({ payload: tarefa, id: opcoes?.id ?? null });
              return Promise.resolve();
            },
          }),
        }),
      agendador: () =>
        criarAgendadorAmazon({
          desligado: c.filaLeituraDesligada,
          fila: () => ({
            enqueue: (payload) => {
              const falha = c.leitura.falha;
              if (falha !== null) return Promise.reject(falha());
              c.leitura.enfileiradas.push({ payload, id: null });
              return Promise.resolve();
            },
          }),
        }),
      agora: () => AGORA_MS,
      gerarReferencia: () => {
        const ref = c.referenciaFixa ?? `ref-vinculo-${String(c.referencias.length + 1)}`;
        c.referencias.push(ref);
        return ref;
      },
      logger: log.logger,
      fetch: (input, init) => {
        const url = new URL(String(input));
        const metodo = init?.method ?? 'GET';
        if (url.pathname === '/auth/o2/token') {
          c.chamadas.push(LWA);
          return Promise.resolve(tokenDeAcesso());
        }
        if (metodo === 'GET' && url.pathname === CAMINHO_BUSCA) {
          c.chamadas.push(BUSCA);
          c.identificadores.push(url.searchParams.get('identifiers'));
          c.incluidos.push(url.searchParams.get('includedData'));
          const r = proxima(c.busca);
          return Promise.resolve(respostaJson(r.status ?? 200, r.corpo ?? {}));
        }
        if (metodo === 'GET' && url.pathname.startsWith(`${CAMINHO_BUSCA}/`)) {
          c.chamadas.push(GET);
          c.lidos.push(decodeURIComponent(url.pathname.slice(CAMINHO_BUSCA.length + 1)));
          c.incluidos.push(url.searchParams.get('includedData'));
          const r = proxima(c.get);
          return Promise.resolve(respostaJson(r.status ?? 200, r.corpo ?? {}));
        }
        return Promise.reject(new Error(`rota não roteirizada: ${metodo} ${url.pathname}`));
      },
      gerarCorrelationId: () => 'corr-vinculo-teste',
    }),
    sku: async (corpo = { integracaoId: CONTA, sku: SKU, produtoId: PRODUTO }) => {
      const r = await vincularSkuAmazon(requisicao(URL_SKU, corpo), c.deps());
      c.respostas.push(r);
      return r;
    },
    pedido: async (corpo = { pedidoId: PEDIDO_ID, orderItemId: ITEM, produtoId: PRODUTO }) => {
      const r = await vincularItemPedidoAmazon(requisicao(URL_PEDIDO, corpo), c.deps());
      c.respostas.push(r);
      return r;
    },
  };
  cenarios.push(c);
  return c;
}

/** A produto document: a `nome` (the children seek orders by it) and the family fields. */
function produto(fake: FakeDb, id: string, raw: Record<string, unknown> = {}): void {
  fake.seed(`produtos/${id}`, { nome: `Produto ${id}`, paiId: null, ...raw });
}

/** A link doc of the conta under `dono` (the canonical conta-ref form by default). */
function vinculo(
  fake: FakeDb,
  dono: string,
  linkId: string,
  over: Record<string, unknown> = {},
): void {
  fake.seed(`produtos/${dono}/prodAmazon/${linkId}`, {
    contaAmazonOuterRef: REF_CONTA,
    sku: SKU,
    asin: ASIN,
    name: TITULO,
    ...over,
  });
}

/** One stored order line. */
function linhaPedido(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mktplaceId: ITEM,
    sku: SKU,
    nomeDeVenda: 'Item de teste',
    quantidade: 1,
    precoDeVenda: 10,
    ...over,
  };
}

/** The pedido as the importer wrote it, its line unbound under `'NONE'`. */
function seedPedido(
  fake: FakeDb,
  over: Record<string, unknown> = {},
  itens: Record<string, unknown> = { [CHAVE_SEM_PRODUTO]: [linhaPedido()] },
): void {
  fake.seed(`pedidos/${PEDIDO_ID}`, {
    numero: ORDER,
    integracaoPedidoOuterRef: REF_CONTA,
    marketplace: { tipo: MARKETPLACE_PEDIDO_TIPO.amazon },
    lastMarketplaceUpdate: ATUALIZADO_US,
    hasUserInteraction: false,
    itens,
    ...over,
  });
}

/** The answer's body, when it is a 200. */
function ok(r: ResultadoVinculoManualAmazon) {
  expect(r.status).toBe(200);
  return respostaVinculoAmazonSchema.parse(r.corpo);
}

/** The answer's envelope, when it is not. */
function erro(r: ResultadoVinculoManualAmazon) {
  expect(r.status).not.toBe(200);
  return erroVinculoAmazonSchema.parse(r.corpo);
}

/** Lines other than the context's call lines. */
const linhasDaRota = (c: Cenario) => c.log.linhas.filter((l) => l.meta?.evento !== 'chamada');

const credenciaisLidas = (c: Cenario) =>
  c.fake.leituras.filter((p) => p === caminhoCredencial(CONTA)).length;

/** The produto DOCUMENT reads (never a link doc), one per path per read. */
const leiturasDeProduto = (c: Cenario) =>
  c.fake.leiturasDetalhadas.filter((l) => /^produtos\/[^/]+$/.test(l.caminho));
const produtosLidos = (c: Cenario) => leiturasDeProduto(c).length;

const criacoes = (c: Cenario) => c.fake.escritas.filter((e) => e.verbo === 'create');

const REQUISICAO_SP: ContextoRequisicaoAmazon = {
  destino: 'sp-api',
  operacao: 'searchListingsItems',
  metodo: 'GET',
  caminho: CAMINHO_BUSCA,
  correlationId: 'corr-vinculo-teste',
  requestIdAmazon: null,
  refCredencial: 'ref.1',
};

/** One failure per class of the shared ladder that has an answer, and the code it answers. */
const FALHAS_DE_LEITURA: readonly (readonly [FalhaLeituraAmazon, Error, string])[] = [
  [
    FALHA.authLwa,
    new AmazonAuthError({
      ...REQUISICAO_SP,
      destino: 'lwa',
      status: 400,
      codigoLwa: 'invalid_grant',
    }),
    CODIGO.CONTA_INDISPONIVEL,
  ],
  [
    FALHA.authSpApi,
    new AmazonAuthError({ ...REQUISICAO_SP, status: 403, codigoLwa: null }),
    CODIGO.CONTA_INDISPONIVEL,
  ],
  [FALHA.contaInativa, new ContaAmazonInativaError(CONTA), CODIGO.CONTA_INDISPONIVEL],
  [FALHA.contaIndisponivel, new ContaAmazonNaoConectadaError(CONTA), CODIGO.CONTA_INDISPONIVEL],
  [
    FALHA.pausa,
    new AmazonThrottleError({ ...REQUISICAO_SP, status: 429, limiteTaxa: null }),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.transitorio,
    new AmazonHttpError({ ...REQUISICAO_SP, status: 503 }),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.naoEncontrado,
    new AmazonNotFoundError({ ...REQUISICAO_SP, status: 404 }),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.httpDefinitivo,
    new AmazonHttpError({ ...REQUISICAO_SP, status: 400 }),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.esquema,
    new AmazonSchemaError({ ...REQUISICAO_SP, status: 200, motivo: 'formato', campos: [] }),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.ilegivel,
    new PedidoAmazonIlegivelError(ORDER, 'linha-duplicada'),
    CODIGO.AMAZON_INDISPONIVEL,
  ],
  [
    FALHA.chamadasDesligadas,
    new ChamadasAmazonDesligadasError(CONTA),
    CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
  ],
];

/** Nothing reached Amazon, no context was loaded, nothing was written or enqueued. */
function nadaFeito(c: Cenario): void {
  expect(c.chamadas).toEqual([]);
  expect(h.cargas).toBe(0);
  expect(c.fake.escritas).toEqual([]);
  expect(c.estoque.enfileiradas).toEqual([]);
  expect(c.leitura.enfileiradas).toEqual([]);
}

const rede: string[] = [];

beforeEach(() => {
  h.cargas = 0;
  h.falha = null;
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', (input: unknown) => {
    rede.push(String(input));
    return Promise.reject(new Error('teste: o fetch global nunca deve ser chamado'));
  });
});

const texto = (l: LinhaDeLog) => `${l.mensagem} ${JSON.stringify(l.meta ?? {})}`;

afterEach(() => {
  vi.unstubAllGlobals();
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  const globais = rede.splice(0);
  const vistos = cenarios.splice(0);
  expect(globais).toEqual([]);
  for (const c of vistos) {
    for (const l of c.log.linhas.filter((x) => x.meta?.evento === 'vinculo')) {
      for (const proibido of [SKU, ASIN, TITULO, PRODUTO, 'prod-']) {
        expect(texto(l), proibido).not.toContain(proibido);
      }
    }
  }
});

/* -------------------------------------------------------------------------- */
/*                            rungs 1–3 (both routes)                         */
/* -------------------------------------------------------------------------- */

describe('rungs 1–3: the body, the switch and the region, before any read', () => {
  it('a body with an unknown key ⇒ 400 with the field PATH, the handle never built', async () => {
    const c = cenario();
    const r = await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: PRODUTO, extra: 1 });
    expect(r.status).toBe(400);
    expect(erro(r)).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues: ['extra'] });
    expect(c.bancos).toBe(0);
    nadaFeito(c);
    expect(linhasDaRota(c)).toHaveLength(1);
  });

  it('★ a SKU with an edge space ⇒ 400 `sku`; NEAR-MISS an inner space is a valid body', async () => {
    const c = cenario();
    const r = await c.sku({ integracaoId: CONTA, sku: ' X', produtoId: PRODUTO });
    expect(erro(r)).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues: ['sku'] });
    expect(c.bancos).toBe(0);

    const d = cenario();
    d.get = [{ status: 200, corpo: listingWire('X Y') }];
    expect(ok(await d.sku({ integracaoId: CONTA, sku: 'X Y', produtoId: PRODUTO })).vinculo).toBe(
      RESULTADO.criado,
    );
  });

  it('★ the pedido body takes NO `sku` key (an extra key ⇒ 400)', async () => {
    const c = cenario();
    const r = await c.pedido({
      pedidoId: PEDIDO_ID,
      orderItemId: ITEM,
      produtoId: PRODUTO,
      sku: SKU,
    });
    expect(erro(r)).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues: ['sku'] });
    expect(c.bancos).toBe(0);
  });

  it('★ a body past 16 KiB ⇒ 400 `(corpo)`, the handle never built; NEAR-MISS exactly 16 KiB (a valid body padded with spaces) ⇒ linked', async () => {
    const corpo = JSON.stringify({ integracaoId: CONTA, sku: SKU, produtoId: PRODUTO });
    const c = cenario();
    const r = await c.sku(corpo.padEnd(16_385, ' '));
    expect(r.status).toBe(400);
    expect(erro(r)).toMatchObject({ code: CODIGO.CORPO_INVALIDO, issues: ['(corpo)'] });
    expect(c.bancos).toBe(0);

    const d = cenario();
    expect(ok(await d.sku(corpo.padEnd(16_384, ' '))).vinculo).toBe(RESULTADO.criado);
  });

  it('the read switch off ⇒ 503 AMAZON_CHAMADAS_DESLIGADAS, ONE blocked-call line, 0 reads, on both routes', async () => {
    for (const rota of ['sku', 'pedido'] as const) {
      const c = cenario();
      c.ambiente = AMBIENTE_DESLIGADO;
      const r = await c[rota]();
      expect(r.status).toBe(503);
      expect(erro(r).code).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
      expect(c.bancos).toBe(0);
      expect(c.fake.operacoes).toBe(0);
      nadaFeito(c);
      const linhas = linhasDaRota(c);
      expect(linhas).toHaveLength(1);
      expect(linhas[0]?.meta).toMatchObject({
        evento: 'chamada-bloqueada',
        rota: rota === 'sku' ? ROTA_VINCULO_SKU_AMAZON : ROTA_VINCULO_PEDIDO_AMAZON,
      });
    }
  });

  it('★ a missing region ⇒ ONE ERROR line and the error propagates, 0 reads; NEAR-MISS the valve closed ⇒ no region is resolved, the link is made', async () => {
    const c = cenario();
    c.regiao = () => {
      throw new MissingRegionError('sem região', ['AMAZON_TASKS_REGION']);
    };
    await expect(c.sku()).rejects.toBeInstanceOf(MissingRegionError);
    expect(c.fake.operacoes).toBe(0);
    const linhas = linhasDaRota(c);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.nivel).toBe('error');
    expect(linhas[0]?.meta).toMatchObject({
      resultado: 'falhou',
      motivo: 'AMAZON_TASKS_REGION/MissingRegionError',
    });

    const d = cenario();
    d.filaEstoqueDesligada = true;
    d.regiao = () => {
      throw new Error('a região não deveria ser lida');
    };
    expect(ok(await d.sku())).toMatchObject({
      vinculo: RESULTADO.criado,
      estoque: ESTOQUE.naoTentado,
    });
  });

  it('★ the stock queue region malformed ⇒ its class, 0 reads', async () => {
    const c = cenario();
    c.regiao = () => 'Região/Inválida';
    await expect(c.sku()).rejects.toBeInstanceOf(AmazonEstoqueRegiaoDaFilaInvalidaError);
    expect(c.fake.operacoes).toBe(0);
  });

  it('★ (pedido route) the READS queue is checked too: stock valve closed, reads valve open, a malformed region ⇒ propagates with 0 reads; NEAR-MISS both valves closed ⇒ the pedido is read', async () => {
    const c = cenario();
    seedPedido(c.fake);
    c.filaEstoqueDesligada = true;
    c.regiao = () => 'Região/Inválida';
    await expect(c.pedido()).rejects.toBeInstanceOf(TypeError);
    expect(c.fake.operacoes).toBe(0);
    expect(linhasDaRota(c)[0]?.meta).toMatchObject({ motivo: 'AMAZON_TASKS_REGION/TypeError' });

    const d = cenario();
    seedPedido(d.fake);
    d.filaEstoqueDesligada = true;
    d.filaLeituraDesligada = true;
    d.regiao = () => 'Região/Inválida';
    expect(ok(await d.pedido())).toMatchObject({
      estoque: ESTOQUE.naoTentado,
      reimportacao: REIMPORTACAO.adiada,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the holder                                 */
/* -------------------------------------------------------------------------- */

describe('★ the holder, the I/O half', () => {
  it('a plain family-of-one root ⇒ the link lands under its MEMBER, and the answer names it', async () => {
    const c = cenario();
    produto(c.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(c.fake, 'membro', { paiId: 'raiz' });
    const r = ok(await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' }));
    expect(r.produtoId).toBe('membro');
    expect(c.fake.ler(caminhoVinculo('membro'))).toBeDefined();
    expect(c.fake.ler(caminhoVinculo('raiz'))).toBeUndefined();
  });

  it('a kit root ⇒ itself (its sole member is no variation)', async () => {
    const c = cenario();
    produto(c.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(c.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    expect(ok(await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit' })).produtoId).toBe(
      'kit',
    );
  });

  it('★ a kit’s sole member picked ⇒ the KIT ROOT, with ONE extra read; NEAR-MISSES a kit-variation child of a family of two stays itself, and a plain member stays itself with no extra read', async () => {
    const c = cenario();
    produto(c.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(c.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    expect(ok(await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit-m' })).produtoId).toBe(
      'kit',
    );
    expect(c.fake.ler(caminhoVinculo('kit'))).toBeDefined();
    const comSalto = produtosLidos(c);

    const d = cenario();
    produto(d.fake, 'fam', {});
    produto(d.fake, 'var-kit', { ehKit: true, paiId: 'fam' });
    produto(d.fake, 'var-2', { paiId: 'fam' });
    expect(ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'var-kit' })).produtoId).toBe(
      'var-kit',
    );

    const e = cenario();
    produto(e.fake, 'pai-comum', {});
    produto(e.fake, 'membro-comum', { paiId: 'pai-comum' });
    expect(
      ok(await e.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'membro-comum' })).produtoId,
    ).toBe('membro-comum');
    expect(comSalto - produtosLidos(e)).toBe(1);
  });

  it('★ a family-of-one root whose `filhoUnicoId` names a produto that is GONE ⇒ 404 `produto`, 0 context loads, 0 writes; NEAR-MISS the member there ⇒ `criado`, with exactly ONE extra produto read', async () => {
    const c = cenario();
    produto(c.fake, 'raiz', { filhoUnicoId: 'membro-sumido' });
    const r = await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' });
    expect(r.status).toBe(404);
    expect(erro(r)).toMatchObject({ code: CODIGO.NAO_ENCONTRADO, motivo: NAO_ENCONTRADO.produto });
    // Existence first: no children seek under a produto that is not there.
    expect(c.fake.consultas.filter((q) => q.colecao === 'produtos')).toEqual([]);
    nadaFeito(c);

    const d = cenario();
    produto(d.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(d.fake, 'membro', { paiId: 'raiz' });
    expect(ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' })).vinculo).toBe(
      RESULTADO.criado,
    );
    expect(leiturasDeProduto(d).map((l) => l.caminho)).toEqual([
      'produtos/raiz',
      'produtos/membro',
    ]);

    // The pick that IS the holder costs no second read.
    const e = cenario();
    ok(await e.sku());
    expect(leiturasDeProduto(e).map((l) => l.caminho)).toEqual([`produtos/${PRODUTO}`]);
  });

  it('★ a root whose `filhoUnicoId` is no document id ⇒ 404 `produto` and no read of it, with or without a link under the root; a kit whose `paiId` is none is its own unit, with no hop read', async () => {
    for (const comVinculo of [false, true]) {
      const c = cenario();
      produto(c.fake, 'raiz', { filhoUnicoId: 'produtos/x' });
      if (comVinculo) vinculo(c.fake, 'raiz', 'link-raiz');
      const r = await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' });
      expect(r.status).toBe(404);
      expect(erro(r).motivo).toBe(NAO_ENCONTRADO.produto);
      expect(leiturasDeProduto(c).map((l) => l.caminho)).toEqual(['produtos/raiz']);
      nadaFeito(c);
    }

    const d = cenario();
    produto(d.fake, 'kit', { ehKit: true, paiId: 'produtos/x' });
    expect(ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit' })).produtoId).toBe(
      'kit',
    );
    expect(leiturasDeProduto(d).map((l) => l.caminho)).toEqual(['produtos/kit']);
  });
});

/* -------------------------------------------------------------------------- */
/*                               the live read                                */
/* -------------------------------------------------------------------------- */

describe('★ the live read', () => {
  it('a searchable hit ⇒ ONE search (the exact SKU alone), 0 listing reads; the link doc is the parsed 15-key write', async () => {
    const c = cenario();
    const r = ok(await c.sku());
    expect(r).toEqual({
      vinculo: RESULTADO.criado,
      produtoId: PRODUTO,
      asin: ASIN,
      estoque: ESTOQUE.enfileirado,
      reimportacao: null,
    });
    expect(c.chamadas).toEqual([BUSCA]);
    expect(c.identificadores).toEqual([SKU]);
    expect(c.incluidos).toEqual([INCLUIDOS]);
    expect(h.cargas).toBe(1);
    // The context reads the credential once, and the search once more.
    expect(credenciaisLidas(c)).toBe(2);
    const criadas = criacoes(c);
    expect(criadas.map((e) => e.caminho)).toEqual([caminhoVinculo(PRODUTO)]);
    const doc = c.fake.ler(caminhoVinculo(PRODUTO)) ?? {};
    expect(Object.keys(doc)).toHaveLength(15);
    expect('produtoAmazonPaiOuterRef' in doc).toBe(false);
    expect(produtoAmazonLinkSchema.parse(doc)).toMatchObject({
      contaAmazonOuterRef: REF_CONTA,
      sku: SKU,
      asin: ASIN,
      name: TITULO,
      productType: 'PRODUCT',
    });
  });

  it('★ a miss (a near SKU and a case fold only) with a path ⇒ ONE search + ONE listing read, which links; its 404 ⇒ `nao-listado`, nothing created', async () => {
    const c = cenario();
    c.busca = [busca(listingWire(`${SKU}X`), listingWire(SKU.toLowerCase()))];
    expect(ok(await c.sku()).vinculo).toBe(RESULTADO.criado);
    expect(c.chamadas).toEqual([BUSCA, GET]);
    expect(c.lidos).toEqual([SKU]);

    const d = cenario();
    d.busca = [busca()];
    d.get = [erroHttp(404, 'NOT_FOUND')];
    const r = await d.sku();
    expect(r.status).toBe(409);
    expect(erro(r)).toMatchObject({ code: CODIGO.RECUSADO, motivo: RECUSA.naoListado });
    expect(d.chamadas).toEqual([BUSCA, GET]);
    expect(d.fake.escritas).toEqual([]);
  });

  it('a truncated page holding no hit is confirmed by the listing read too', async () => {
    const c = cenario();
    c.busca = [{ status: 200, corpo: { numberOfResults: 3, items: [] } }];
    expect(ok(await c.sku()).vinculo).toBe(RESULTADO.criado);
    expect(c.chamadas).toEqual([BUSCA, GET]);
  });

  it('★ an unsearchable SKU with a path (`A B`) ⇒ 0 searches, ONE listing read of its exact bytes', async () => {
    const c = cenario();
    c.get = [{ status: 200, corpo: listingWire('A B') }];
    expect(ok(await c.sku({ integracaoId: CONTA, sku: 'A B', produtoId: PRODUTO })).vinculo).toBe(
      RESULTADO.criado,
    );
    expect(c.chamadas).toEqual([GET]);
    expect(c.lidos).toEqual(['A B']);
    expect(c.incluidos).toEqual([INCLUIDOS]);
  });

  it('★ a SKU neither searchable nor with a path (`A B/C`) ⇒ `sku-ilegivel` with 0 Firestore reads', async () => {
    const c = cenario();
    const r = await c.sku({ integracaoId: CONTA, sku: 'A B/C', produtoId: PRODUTO });
    expect(erro(r)).toMatchObject({ code: CODIGO.RECUSADO, motivo: RECUSA.skuIlegivel });
    expect(c.fake.operacoes).toBe(0);
    nadaFeito(c);
  });

  it('a searchable pathless SKU (`A/B`) that misses ⇒ ONE search, 0 listing reads, `nao-listado`', async () => {
    const c = cenario();
    c.busca = [busca()];
    const r = await c.sku({ integracaoId: CONTA, sku: 'A/B', produtoId: PRODUTO });
    expect(erro(r).motivo).toBe(RECUSA.naoListado);
    expect(c.chamadas).toEqual([BUSCA]);
  });

  it('a 429 on the search ⇒ 503 AMAZON_INDISPONIVEL, nothing created; a 5xx likewise', async () => {
    for (const roteiro of [erroHttp(429, 'QuotaExceeded'), erroHttp(503, 'ServiceUnavailable')]) {
      const c = cenario();
      c.busca = [roteiro];
      const r = await c.sku();
      expect(r.status).toBe(503);
      expect(erro(r).code).toBe(CODIGO.AMAZON_INDISPONIVEL);
      expect(c.fake.escritas).toEqual([]);
      expect(c.estoque.enfileiradas).toEqual([]);
      expect(linhasDaRota(c).at(-1)?.nivel).toBe('warn');
    }
  });

  it('the context refuses (no credential) ⇒ 503 CONTA_INDISPONIVEL, ONE load, 0 Amazon calls', async () => {
    const c = cenario();
    c.fake.apagar(caminhoCredencial(CONTA));
    const r = await c.sku();
    expect(erro(r)).toMatchObject({
      code: CODIGO.CONTA_INDISPONIVEL,
      motivo: 'conta-indisponivel',
    });
    expect(h.cargas).toBe(1);
    expect(c.chamadas).toEqual([]);
    expect(c.fake.escritas).toEqual([]);
  });

  it.each(FALHAS_DE_LEITURA)(
    '★ the failure class `%s` ⇒ its code, 503, ONE WARNING line, nothing created',
    async (token, falha, codigo) => {
      // The fixture is the class the ladder reads as this token.
      expect(classificarFalhaDeLeituraAmazon(falha)).toBe(token);
      h.falha = falha;
      const c = cenario();
      const r = await c.sku();
      expect(r.status).toBe(503);
      expect(erro(r).code).toBe(codigo);
      const bloqueada = codigo === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS;
      if (!bloqueada) expect(erro(r).motivo).toBe(token);
      expect(linhasDaRota(c).map((l) => [l.nivel, l.meta?.evento])).toEqual([
        ['warn', bloqueada ? 'chamada-bloqueada' : 'vinculo'],
      ]);
      expect(h.cargas).toBe(1);
      expect(c.chamadas).toEqual([]);
      expect(c.fake.escritas).toEqual([]);
      expect(c.estoque.enfileiradas).toEqual([]);
    },
  );

  it('the table above covers every class but the one that propagates', () => {
    expect([...FALHAS_DE_LEITURA.map(([token]) => token), FALHA.relancar].sort()).toEqual(
      Object.values(FALHA).sort(),
    );
  });

  it('★ a refusal the package makes before sending (a stored token outside its grammar) PROPAGATES from the live read, SANITIZED — no credential ref — after ONE ERROR line', async () => {
    const c = cenario();
    seedCredencial(c.fake, CONTA, { access_token: 'tok com espaço' });
    const err: unknown = await c.sku().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FalhaTarefaAmazonError);
    expect(err).not.toHaveProperty('refCredencial');
    expect(h.cargas).toBe(1);
    expect(c.chamadas).toEqual([]);
    expect(linhasDaRota(c)).toHaveLength(1);
    expect(linhasDaRota(c)[0]?.nivel).toBe('error');
    expect(linhasDaRota(c)[0]?.meta).toMatchObject({
      resultado: 'falhou',
      motivo: 'AmazonConfigError',
    });
    expect(c.fake.escritas).toEqual([]);
  });

  it('what the class ladder does not name (the LWA pair missing) ⇒ ONE ERROR line, then it propagates', async () => {
    const c = cenario();
    c.ambiente = { ...AMBIENTE_LIGADO, AMAZON_LWA_CLIENT_SECRET: undefined };
    await expect(c.sku()).rejects.toBeInstanceOf(ConfigAmazonAusenteError);
    const linha = linhasDaRota(c).at(-1);
    expect(linha?.nivel).toBe('error');
    expect(linha?.meta).toMatchObject({ resultado: 'falhou', motivo: 'ConfigAmazonAusenteError' });
    expect(c.fake.escritas).toEqual([]);
  });

  it('★ a Firestore failure while the context loads ⇒ ONE ERROR line naming its gRPC code, then it propagates', async () => {
    const c = cenario();
    c.fake.falharLeitura(caminhoCredencial(CONTA), grpc(7, 'permission denied'));
    await expect(c.sku()).rejects.toMatchObject({ code: 7 });
    expect(linhasDaRota(c).map((l) => [l.nivel, l.meta?.evento, l.meta?.motivo])).toEqual([
      ['error', 'vinculo', 'Firestore/7'],
    ]);
    expect(c.chamadas).toEqual([]);
    expect(c.fake.escritas).toEqual([]);
  });

  it('★ NEAR-MISS an error this route does not name (a bug) propagates as itself with NO line: its text never becomes a `motivo`', async () => {
    h.falha = new TypeError('detalhe-interno');
    const c = cenario();
    await expect(c.sku()).rejects.toBe(h.falha);
    expect(linhasDaRota(c)).toEqual([]);
  });

  it('★ a package error out of the context load leaves SANITIZED too: no credential ref', async () => {
    h.falha = new AmazonConfigError('token', { operacao: 'teste', refCredencial: 'ref-sentinela' });
    const c = cenario();
    const err: unknown = await c.sku().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FalhaTarefaAmazonError);
    expect(err).not.toHaveProperty('refCredencial');
    expect(linhasDaRota(c).map((l) => [l.nivel, l.meta?.motivo])).toEqual([
      ['error', 'AmazonConfigError'],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                      the gate and the container rule                       */
/* -------------------------------------------------------------------------- */

describe('the gate and the container rule', () => {
  it('a BR VARIATION parent ⇒ `pai`; a non-DEFAULT channel ⇒ `afn`; nothing created', async () => {
    const c = cenario();
    c.busca = [busca(listingWire(SKU, relacao('VARIATION')))];
    expect(erro(await c.sku()).motivo).toBe(RECUSA.pai);

    const d = cenario();
    d.busca = [
      busca(
        listingWire(SKU, {
          fulfillmentAvailability: [{ fulfillmentChannelCode: 'AMAZON_NA', quantity: 3 }],
        }),
      ),
    ];
    expect(erro(await d.sku()).motivo).toBe(RECUSA.afn);
    expect([...c.fake.escritas, ...d.fake.escritas]).toEqual([]);
  });

  it('★ a container on a non-kit holder ⇒ 409 CONFIRMAR_PACOTE, nothing created; re-posted with `confirmarPacote: true` ⇒ created; NEAR-MISS a kit holder ⇒ created at once', async () => {
    const c = cenario();
    c.busca = [busca(listingWire(SKU, relacao('PACKAGE_HIERARCHY')))];
    const r = await c.sku();
    expect(r.status).toBe(409);
    expect(erro(r).code).toBe(CODIGO.CONFIRMAR_PACOTE);
    expect(c.fake.escritas).toEqual([]);
    expect(c.estoque.enfileiradas).toEqual([]);
    const confirmado = await c.sku({
      integracaoId: CONTA,
      sku: SKU,
      produtoId: PRODUTO,
      confirmarPacote: true,
    });
    expect(ok(confirmado).vinculo).toBe(RESULTADO.criado);

    const d = cenario();
    produto(d.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(d.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    d.busca = [busca(listingWire(SKU, relacao('PACKAGE_HIERARCHY')))];
    expect(ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit' })).vinculo).toBe(
      RESULTADO.criado,
    );
  });

  it('★ a container under a family-of-one root’s member ⇒ the MEMBER’s `ehKit` decides, its one read reused: CONFIRMAR_PACOTE; NEAR-MISS a non-kit root over a KIT member ⇒ linked on the member, nothing to confirm', async () => {
    const c = cenario();
    produto(c.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(c.fake, 'membro', { paiId: 'raiz' });
    c.busca = [busca(listingWire(SKU, relacao('PACKAGE_HIERARCHY')))];
    const r = await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' });
    expect(erro(r).code).toBe(CODIGO.CONFIRMAR_PACOTE);
    expect(c.fake.leituras.filter((p) => p === 'produtos/membro')).toHaveLength(1);

    const d = cenario();
    produto(d.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(d.fake, 'membro', { paiId: 'raiz', ehKit: true });
    d.busca = [busca(listingWire(SKU, relacao('PACKAGE_HIERARCHY')))];
    expect(ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' }))).toMatchObject({
      vinculo: RESULTADO.criado,
      produtoId: 'membro',
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                          the SKU's existing links                          */
/* -------------------------------------------------------------------------- */

describe('★ the SKU’s existing links', () => {
  it('one dono on the holder ⇒ `existente`, 0 context loads, 0 Amazon calls, 0 writes; its ASIN answered', async () => {
    const c = cenario();
    vinculo(c.fake, PRODUTO, 'link-antigo');
    const r = ok(await c.sku());
    expect(r).toEqual({
      vinculo: RESULTADO.existente,
      produtoId: PRODUTO,
      asin: ASIN,
      estoque: ESTOQUE.jaCoberto,
      reimportacao: null,
    });
    nadaFeito(c);
  });

  it('★ NEAR-MISS the dono is the family-of-one ROOT and the pick its member (one unit) ⇒ `existente`', async () => {
    const c = cenario();
    produto(c.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(c.fake, 'membro', { paiId: 'raiz' });
    vinculo(c.fake, 'raiz', 'link-raiz');
    const r = ok(await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'membro' }));
    expect(r).toMatchObject({ vinculo: RESULTADO.existente, produtoId: 'membro' });
    nadaFeito(c);
  });

  it('★ a dono on another unit ⇒ 409 `ja-vinculado` with THAT unit, 0 context loads', async () => {
    const c = cenario();
    produto(c.fake, 'outro');
    vinculo(c.fake, 'outro', 'link-outro');
    const r = await c.sku();
    expect(erro(r)).toMatchObject({
      code: CODIGO.RECUSADO,
      motivo: RECUSA.jaVinculado,
      produtoId: 'outro',
    });
    nadaFeito(c);
  });

  it('★ a link under a kit’s SOLE MEMBER: the member picked ⇒ `existente` naming it; NEAR-MISS the kit root picked ⇒ 409 `ja-vinculado` naming the member, and posting THAT id again ⇒ `existente`; 0 Amazon calls throughout', async () => {
    const c = cenario();
    produto(c.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(c.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    vinculo(c.fake, 'kit-m', 'link-do-membro');
    const escolher = (produtoId: string) => c.sku({ integracaoId: CONTA, sku: SKU, produtoId });
    const existente = {
      vinculo: RESULTADO.existente,
      produtoId: 'kit-m',
      asin: ASIN,
      estoque: ESTOQUE.jaCoberto,
      reimportacao: null,
    };
    expect(ok(await escolher('kit-m'))).toEqual(existente);

    const recusa = erro(await escolher('kit'));
    expect(recusa).toMatchObject({ motivo: RECUSA.jaVinculado, produtoId: 'kit-m' });
    expect(ok(await escolher(recusa.produtoId ?? ''))).toEqual(existente);
    nadaFeito(c);
  });

  it('★ a kit’s sole member picked, the link on its kit root ⇒ `existente` naming the root, the root read ONCE (the dono in hand is the hop’s parent)', async () => {
    const c = cenario();
    produto(c.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(c.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    vinculo(c.fake, 'kit', 'link-do-kit');
    expect(ok(await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit-m' }))).toMatchObject({
      vinculo: RESULTADO.existente,
      produtoId: 'kit',
    });
    expect(
      leiturasDeProduto(c)
        .map((l) => l.caminho)
        .sort(),
    ).toEqual(['produtos/kit', 'produtos/kit-m']);
    nadaFeito(c);
  });

  it('★ two docs under one dono, one of them this route’s ⇒ the answered ASIN is OUR link’s, whatever the other’s id sorts as', async () => {
    const c = cenario();
    const nosso = idVinculoAmazon(CONTA, SKU);
    const outro = '-antes';
    expect([nosso, outro].sort()).toEqual([outro, nosso]);
    vinculo(c.fake, PRODUTO, outro, { asin: 'ASIN-OUTRO' });
    vinculo(c.fake, PRODUTO, nosso, { asin: ASIN });
    expect(ok(await c.sku())).toMatchObject({
      vinculo: RESULTADO.existente,
      asin: ASIN,
      estoque: ESTOQUE.enfileirado,
    });
  });

  it('★ a GONE dono holding the SAME link id (it hashes no produto) beside the live one ⇒ the answered ASIN is the LIVE link’s', async () => {
    const c = cenario();
    const nosso = idVinculoAmazon(CONTA, SKU);
    // Never seeded as a produto, and sorted before the live dono.
    vinculo(c.fake, 'a-sumido', nosso, { asin: 'ASIN-OUTRO' });
    vinculo(c.fake, PRODUTO, nosso, { asin: ASIN });
    expect(ok(await c.sku())).toEqual({
      vinculo: RESULTADO.existente,
      produtoId: PRODUTO,
      asin: ASIN,
      estoque: ESTOQUE.enfileirado,
      reimportacao: null,
    });
    expect(c.chamadas).toEqual([]);
  });

  it('★ NEAR-MISS this route’s id only under the GONE dono, another id under the live one ⇒ `ja-coberto`, 0 enqueues', async () => {
    const c = cenario();
    vinculo(c.fake, 'a-sumido', idVinculoAmazon(CONTA, SKU), { asin: 'ASIN-OUTRO' });
    vinculo(c.fake, PRODUTO, 'link-de-outro-caminho');
    expect(ok(await c.sku())).toMatchObject({
      vinculo: RESULTADO.existente,
      asin: ASIN,
      estoque: ESTOQUE.jaCoberto,
    });
    nadaFeito(c);
  });

  it('a GONE dono alone ⇒ the create path', async () => {
    const c = cenario();
    vinculo(c.fake, 'sumido', 'link-sumido');
    expect(ok(await c.sku()).vinculo).toBe(RESULTADO.criado);
  });

  it('★ two donos ⇒ `vinculo-ambiguo`; NEAR-MISS two docs under ONE dono ⇒ `existente`', async () => {
    const c = cenario();
    produto(c.fake, 'outro');
    vinculo(c.fake, PRODUTO, 'link-a');
    vinculo(c.fake, 'outro', 'link-b');
    expect(erro(await c.sku()).motivo).toBe(RECUSA.vinculoAmbiguo);
    nadaFeito(c);

    const d = cenario();
    vinculo(d.fake, PRODUTO, 'link-a');
    vinculo(d.fake, PRODUTO, 'link-b');
    expect(ok(await d.sku()).vinculo).toBe(RESULTADO.existente);
  });

  it('★ the lookup’s limit: 10 docs under one dono ⇒ `vinculo-ambiguo`; NEAR-MISS 9 ⇒ `existente`', async () => {
    const c = cenario();
    for (let i = 0; i < 10; i += 1) vinculo(c.fake, PRODUTO, `link-${String(i)}`);
    expect(erro(await c.sku()).motivo).toBe(RECUSA.vinculoAmbiguo);
    nadaFeito(c);

    const d = cenario();
    for (let i = 0; i < 9; i += 1) vinculo(d.fake, PRODUTO, `link-${String(i)}`);
    expect(ok(await d.sku()).vinculo).toBe(RESULTADO.existente);
  });

  it('the bare conta-ref form is found too', async () => {
    const c = cenario();
    vinculo(c.fake, PRODUTO, 'link-nu', { contaAmazonOuterRef: `integracao/${CONTA}` });
    expect(ok(await c.sku()).vinculo).toBe(RESULTADO.existente);
    nadaFeito(c);
  });

  it('the picked produto absent ⇒ 404 `produto`, 0 context loads', async () => {
    const c = cenario();
    const r = await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'nao-existe' });
    expect(r.status).toBe(404);
    expect(erro(r)).toMatchObject({ code: CODIGO.NAO_ENCONTRADO, motivo: NAO_ENCONTRADO.produto });
    nadaFeito(c);
  });

  it('the reads are masked: the conta; every produto (the donos, the pick, the holder, the hop’s parent) to the family fields alone; the lookup to `asin`', async () => {
    const c = cenario();
    produto(c.fake, 'raiz', { filhoUnicoId: 'membro' });
    produto(c.fake, 'membro', { paiId: 'raiz' });
    await c.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'raiz' });
    const conta = c.fake.leiturasDetalhadas.find((l) => l.caminho === caminhoConta(CONTA));
    expect(conta?.mascara).toEqual([...CAMPOS_CONTA_VINCULO_AMAZON]);
    const familia = [...CAMPOS_UNIDADE_DO_DONO_AMAZON];
    expect(leiturasDeProduto(c).map((l) => [l.caminho, l.mascara])).toEqual([
      ['produtos/raiz', familia],
      ['produtos/membro', familia],
    ]);
    const busca = c.fake.consultas.filter((q) => q.colecao === 'prodAmazon');
    expect(busca.map((q) => q.selecao)).toEqual([['asin']]);

    const d = cenario();
    produto(d.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
    produto(d.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
    ok(await d.sku({ integracaoId: CONTA, sku: SKU, produtoId: 'kit-m' }));
    expect(leiturasDeProduto(d).map((l) => [l.caminho, l.mascara])).toEqual([
      ['produtos/kit-m', familia],
      ['produtos/kit', familia],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                               the conta rung                               */
/* -------------------------------------------------------------------------- */

describe('★ the conta rung', () => {
  const casos: readonly [string, (f: FakeDb) => void, number, string][] = [
    ['absent', (f) => f.apagar(caminhoConta(CONTA)), 404, CODIGO.NAO_ENCONTRADO],
    [
      'not Amazon',
      (f) =>
        seedConta(f, CONTA, { selling_partner_id: SPID_A, tipo: INTEGRACAO_TIPO.mercadoLivre }),
      404,
      CODIGO.NAO_ENCONTRADO,
    ],
    [
      'inactive',
      (f) => seedConta(f, CONTA, { selling_partner_id: SPID_A, ativo: false }),
      404,
      CODIGO.NAO_ENCONTRADO,
    ],
    ['not connected', (f) => seedConta(f, CONTA, {}), 503, CODIGO.CONTA_INDISPONIVEL],
  ];

  for (const [nome, preparar, status, codigo] of casos) {
    it(`${nome} ⇒ ${String(status)}, before any lookup, on both routes`, async () => {
      for (const rota of ['sku', 'pedido'] as const) {
        const c = cenario();
        seedPedido(c.fake);
        preparar(c.fake);
        const r = await c[rota]();
        expect(r.status).toBe(status);
        expect(erro(r).code).toBe(codigo);
        if (status === 404) expect(erro(r).motivo).toBe(NAO_ENCONTRADO.conta);
        expect(c.fake.consultas).toEqual([]);
        nadaFeito(c);
      }
    });
  }

  it('★ `existente` still reads the conta: an inactive conta with this route’s own link ⇒ 404', async () => {
    const c = cenario();
    vinculo(c.fake, PRODUTO, idVinculoAmazon(CONTA, SKU));
    seedConta(c.fake, CONTA, { selling_partner_id: SPID_A, ativo: false });
    expect(erro(await c.sku()).motivo).toBe(NAO_ENCONTRADO.conta);
    nadaFeito(c);
  });

  it('★ a conta with NO `ativo` key is active (only `false` is inactive) ⇒ linked', async () => {
    const c = cenario();
    c.fake.seed(caminhoConta(CONTA), {
      tipo: INTEGRACAO_TIPO.amazon,
      nome: 'Conta de teste',
      selling_partner_id: SPID_A,
    });
    expect(ok(await c.sku()).vinculo).toBe(RESULTADO.criado);
  });

  it('a selling partner id outside its grammar ⇒ 503 CONTA_INDISPONIVEL', async () => {
    const c = cenario();
    seedConta(c.fake, CONTA, { selling_partner_id: 'id com espaço' });
    expect(erro(await c.sku()).code).toBe(CODIGO.CONTA_INDISPONIVEL);
    nadaFeito(c);
  });
});

/* -------------------------------------------------------------------------- */
/*                           refusals before Amazon                           */
/* -------------------------------------------------------------------------- */

describe('★ the ordering: a unit with variations answers with 0 context loads and 0 Amazon calls', () => {
  it('a holder with a child ⇒ 409 `unidade-com-variacoes`; NEAR-MISS a childless holder reaches Amazon', async () => {
    const c = cenario();
    produto(c.fake, 'filho-1', { paiId: PRODUTO });
    const r = await c.sku();
    expect(erro(r)).toMatchObject({ code: CODIGO.RECUSADO, motivo: RECUSA.unidadeComVariacoes });
    nadaFeito(c);
    expect(credenciaisLidas(c)).toBe(0);
    // ★ The refusal's ONE line: INFO (a 4xx is an answer, not a fault), its motivo, its flow.
    expect(
      linhasDaRota(c).map((l) => [l.nivel, l.meta?.resultado, l.meta?.motivo, l.meta?.fluxo]),
    ).toEqual([['info', CODIGO.RECUSADO, RECUSA.unidadeComVariacoes, ROTA_VINCULO_SKU_AMAZON]]);

    const d = cenario();
    await d.sku();
    expect(d.chamadas).toEqual([BUSCA]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the create                                 */
/* -------------------------------------------------------------------------- */

describe('★ the create', () => {
  it('ALREADY_EXISTS ⇒ `existente` (the link is ours: its stock task goes); NEAR-MISS UNAVAILABLE propagates', async () => {
    const c = cenario();
    c.fake.falharEscrita(caminhoVinculo(PRODUTO), grpc(6, 'already exists'));
    expect(ok(await c.sku())).toMatchObject({
      vinculo: RESULTADO.existente,
      estoque: ESTOQUE.enfileirado,
    });
    expect(c.estoque.enfileiradas).toHaveLength(1);

    const d = cenario();
    d.fake.falharEscrita(caminhoVinculo(PRODUTO), grpc(14, 'unavailable'));
    await expect(d.sku()).rejects.toMatchObject({ code: 14 });
    expect(d.estoque.enfileiradas).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                               the stock task                               */
/* -------------------------------------------------------------------------- */

describe('★ the stock task', () => {
  it('`criado` ⇒ exactly ONE named task, `origem: manual`, the fresh reference, identities only', async () => {
    const c = cenario();
    ok(await c.sku());
    expect(c.estoque.enfileiradas).toHaveLength(1);
    const [enfileirada] = c.estoque.enfileiradas;
    expect(enfileirada?.payload).toMatchObject({
      contaId: CONTA,
      sku: SKU,
      origem: ORIGEM_TAREFA_ESTOQUE_AMAZON.manual,
      referencia: 'ref-vinculo-1',
      depositoId: null,
    });
    expect(enfileirada?.id).not.toBeNull();
    expect(enfileirada?.payload.referencia).not.toBe(idVinculoAmazon(CONTA, SKU));
    expect(linhasDaRota(c)).toEqual([
      expect.objectContaining({
        nivel: 'info',
        meta: expect.objectContaining({
          evento: 'vinculo',
          rota: ROTA_VINCULO_SKU_AMAZON,
          resultado: RESULTADO.criado,
          estoque: ESTOQUE.enfileirado,
          referencia: 'ref-vinculo-1',
          conta: CONTA,
        }) as unknown,
      }),
    ]);
  });

  it('★ `existente` with THIS route’s id ⇒ ONE task; NEAR-MISS another id ⇒ 0 enqueues, `ja-coberto`', async () => {
    const c = cenario();
    vinculo(c.fake, PRODUTO, idVinculoAmazon(CONTA, SKU));
    expect(ok(await c.sku())).toMatchObject({
      vinculo: RESULTADO.existente,
      estoque: ESTOQUE.enfileirado,
    });
    expect(c.estoque.enfileiradas).toHaveLength(1);
    expect(c.chamadas).toEqual([]);

    const d = cenario();
    vinculo(d.fake, PRODUTO, 'link-de-outro-escritor');
    expect(ok(await d.sku()).estoque).toBe(ESTOQUE.jaCoberto);
    expect(d.estoque.enfileiradas).toEqual([]);
    expect(d.referencias).toEqual([]);
  });

  it('★ the conta screen’s SKU bound IS the stock task’s: a longer SKU would link and its task be `pulado`', () => {
    expect(MAX_UNIDADES_SKU_VINCULO_AMAZON).toBe(MAX_UNIDADES_SKU_TAREFA_ESTOQUE);
  });

  it('a pathless SKU ⇒ `pulado`, 0 enqueues, no reference minted', async () => {
    const c = cenario();
    c.busca = [busca(listingWire('A/B'))];
    expect(ok(await c.sku({ integracaoId: CONTA, sku: 'A/B', produtoId: PRODUTO })).estoque).toBe(
      ESTOQUE.pulado,
    );
    expect(c.estoque.enfileiradas).toEqual([]);
    expect(c.referencias).toEqual([]);
  });

  it('★ a generated reference outside its grammar is a bug: a RangeError, never a silent `pulado`', async () => {
    const c = cenario();
    c.referenciaFixa = 'ref/inválida';
    await expect(c.sku()).rejects.toBeInstanceOf(RangeError);
    expect(c.estoque.enfileiradas).toEqual([]);
  });

  it('the valve ⇒ `nao-tentado` and the link kept — read by the root, or closed under the producer', async () => {
    const c = cenario();
    c.filaEstoqueDesligada = true;
    expect(ok(await c.sku()).estoque).toBe(ESTOQUE.naoTentado);
    expect(c.fake.ler(caminhoVinculo(PRODUTO))).toBeDefined();

    const d = cenario();
    d.produtorDesligado = true;
    expect(ok(await d.sku()).estoque).toBe(ESTOQUE.naoTentado);
    expect(d.estoque.enfileiradas).toEqual([]);
  });

  it('★ a transient ⇒ `nao-enfileirado` + ONE WARNING line, 200', async () => {
    const c = cenario();
    c.estoque.falha = () => falhaDoFunctions('unavailable', 503);
    expect(ok(await c.sku())).toMatchObject({
      vinculo: RESULTADO.criado,
      estoque: ESTOQUE.naoEnfileirado,
    });
    const linhas = linhasDaRota(c);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.nivel).toBe('warn');
    expect(linhas[0]?.meta).toMatchObject({
      falhaEstoque: 'enfileiramento/AmazonTarefasTransitoriasError/functions/unavailable',
    });
  });

  it('★ a RAW SDK failure ⇒ `nao-enfileirado` + ONE ERROR line, 200', async () => {
    for (const falha of [
      () => falhaDoFunctions('permission-denied', 403),
      () => falhaDeConfiguracaoDoFunctions('projeto'),
    ]) {
      const c = cenario();
      c.estoque.falha = falha;
      expect(ok(await c.sku()).estoque).toBe(ESTOQUE.naoEnfileirado);
      const linhas = linhasDaRota(c);
      expect(linhas).toHaveLength(1);
      expect(linhas[0]?.nivel).toBe('error');
    }
  });

  it('★ any other enqueue failure PROPAGATES (the link stays)', async () => {
    const c = cenario();
    c.estoque.falha = () => new RangeError('um bug');
    await expect(c.sku()).rejects.toBeInstanceOf(RangeError);
    expect(c.fake.ler(caminhoVinculo(PRODUTO))).toBeDefined();
  });
});

/* -------------------------------------------------------------------------- */
/*                              vincular-pedido                               */
/* -------------------------------------------------------------------------- */

describe('★ vincular-pedido', () => {
  it('links the stored line’s SKU and re-imports the order: the poll’s payload, the stored µs', async () => {
    const c = cenario();
    seedPedido(c.fake);
    const r = ok(await c.pedido());
    expect(r).toEqual({
      vinculo: RESULTADO.criado,
      produtoId: PRODUTO,
      asin: ASIN,
      estoque: ESTOQUE.enfileirado,
      reimportacao: REIMPORTACAO.enfileirada,
    });
    expect(c.leitura.enfileiradas).toHaveLength(1);
    const payload = c.leitura.enfileiradas[0]?.payload;
    expect(tarefaAmazonSchema.safeParse(payload).success).toBe(true);
    expect(payload).toMatchObject({
      origem: 'poll',
      sellerId: SPID_A,
      amazonOrderId: ORDER,
      contaId: CONTA,
      lastUpdatedUs: ATUALIZADO_US,
    });
    const leitura = c.fake.leiturasDetalhadas.find((l) => l.caminho === `pedidos/${PEDIDO_ID}`);
    expect(leitura?.mascara).toEqual([...CAMPOS_PEDIDO_VINCULO_AMAZON]);
    expect(linhasDaRota(c)).toHaveLength(1);
    expect(linhasDaRota(c)[0]?.meta).toMatchObject({
      rota: ROTA_VINCULO_PEDIDO_AMAZON,
      pedido: ORDER,
      reimportacao: REIMPORTACAO.enfileirada,
    });
  });

  it('★ `lastUpdatedUs` is 0 on a pedido this importer never wrote', async () => {
    const c = cenario();
    seedPedido(c.fake, { marketplace: null });
    ok(await c.pedido());
    expect(c.leitura.enfileiradas[0]?.payload).toMatchObject({ lastUpdatedUs: 0 });
  });

  it('the pedido absent ⇒ 404 `pedido`; its line absent ⇒ 404 `item`', async () => {
    const c = cenario();
    expect(erro(await c.pedido()).motivo).toBe(NAO_ENCONTRADO.pedido);
    nadaFeito(c);

    const d = cenario();
    seedPedido(d.fake, {}, { [CHAVE_SEM_PRODUTO]: [linhaPedido({ mktplaceId: 'OUTRO' })] });
    expect(erro(await d.pedido()).motivo).toBe(NAO_ENCONTRADO.item);
    nadaFeito(d);
  });

  it('★ the digest proof fails ⇒ `pedido-nao-amazon`', async () => {
    const c = cenario();
    // Another well-formed order number (the sanitizer's fake format): its digest is not this id.
    seedPedido(c.fake, { numero: '000-0000000-0000001' });
    expect(erro(await c.pedido())).toMatchObject({
      code: CODIGO.RECUSADO,
      motivo: RECUSA.pedidoNaoAmazon,
    });
    nadaFeito(c);
  });

  it('★ a line whose RESOLVED produtoUid is set ⇒ `item-ja-vinculado` — under a produto key, and under `NONE` with its own produtoUid; NEAR-MISSES under `NONE` with none, and under key `` ⇒ linked', async () => {
    for (const itens of [
      { [PRODUTO]: [linhaPedido()] },
      { [CHAVE_SEM_PRODUTO]: [linhaPedido({ produtoUid: 'prod-vinc-9' })] },
    ]) {
      const c = cenario();
      seedPedido(c.fake, {}, itens);
      expect(erro(await c.pedido()).motivo).toBe(RECUSA.itemJaVinculado);
      nadaFeito(c);
    }
    for (const itens of [
      { [CHAVE_SEM_PRODUTO]: [linhaPedido({ produtoUid: null })] },
      { '': [linhaPedido()] },
    ]) {
      const c = cenario();
      seedPedido(c.fake, {}, itens);
      expect(ok(await c.pedido()).vinculo).toBe(RESULTADO.criado);
    }
  });

  it('a line with no SKU ⇒ `item-sem-sku`', async () => {
    const c = cenario();
    seedPedido(c.fake, {}, { [CHAVE_SEM_PRODUTO]: [linhaPedido({ sku: null })] });
    expect(erro(await c.pedido()).motivo).toBe(RECUSA.itemSemSku);
    nadaFeito(c);
  });

  it('★ a stored SKU with a trailing space links, its id hashing the EXACT bytes (the conta screen refuses an edge space)', async () => {
    const c = cenario();
    const comEspaco = `${SKU} `;
    seedPedido(c.fake, {}, { [CHAVE_SEM_PRODUTO]: [linhaPedido({ sku: comEspaco })] });
    c.get = [{ status: 200, corpo: listingWire(comEspaco) }];
    expect(ok(await c.pedido()).vinculo).toBe(RESULTADO.criado);
    expect(c.chamadas).toEqual([GET]);
    expect(c.lidos).toEqual([comEspaco]);
    expect(c.fake.ler(caminhoVinculo(PRODUTO, comEspaco))).toMatchObject({ sku: comEspaco });
    expect(c.fake.ler(caminhoVinculo(PRODUTO))).toBeUndefined();
  });

  it('★ a frozen pedido ⇒ linked, its stock task made, NO re-import (`congelado`); NEAR-MISS the string `true` ⇒ re-imported', async () => {
    const c = cenario();
    seedPedido(c.fake, { hasUserInteraction: true });
    expect(ok(await c.pedido())).toMatchObject({
      vinculo: RESULTADO.criado,
      estoque: ESTOQUE.enfileirado,
      reimportacao: REIMPORTACAO.congelado,
    });
    expect(c.leitura.enfileiradas).toEqual([]);

    const d = cenario();
    seedPedido(d.fake, { hasUserInteraction: 'true' });
    expect(ok(await d.pedido()).reimportacao).toBe(REIMPORTACAO.enfileirada);
    expect(d.leitura.enfileiradas).toHaveLength(1);
  });

  it('★ the valve, a transient or a raw SDK failure ⇒ ONE failure document, `adiada`; NEAR-MISS the document already there ⇒ still `adiada`', async () => {
    const preparos: readonly ((c: Cenario) => void)[] = [
      (c) => {
        c.filaLeituraDesligada = true;
      },
      (c) => {
        c.leitura.falha = () => falhaDoFunctions('unavailable', 503);
      },
      (c) => {
        c.leitura.falha = () => falhaDoFunctions('permission-denied', 403);
      },
    ];
    for (const preparar of preparos) {
      const c = cenario();
      seedPedido(c.fake);
      preparar(c);
      expect(ok(await c.pedido()).reimportacao).toBe(REIMPORTACAO.adiada);
      const docs = c.fake.caminhos().filter((p) => p.startsWith('notificacoesAmazon/'));
      expect(docs).toHaveLength(1);
      expect(linhasDaRota(c)).toHaveLength(1);
    }

    const d = cenario();
    seedPedido(d.fake);
    d.leitura.falha = () => falhaDoFunctions('unavailable', 503);
    const payload = {
      tipo: 'pedido',
      origem: 'poll',
      sellerId: SPID_A,
      amazonOrderId: ORDER,
      contaId: CONTA,
      lastUpdatedUs: ATUALIZADO_US,
    } as PayloadNotificacaoAmazon;
    const caminho = `notificacoesAmazon/${docIdNotificacaoAmazon(payload)}`;
    d.fake.seed(caminho, { status: 'deferred' });
    expect(ok(await d.pedido()).reimportacao).toBe(REIMPORTACAO.adiada);
    expect(d.fake.ler(caminho)).toEqual({ status: 'deferred' });
  });

  it('★ the raw SDK failure of the re-import logs ERROR; a transient one WARNING', async () => {
    const c = cenario();
    seedPedido(c.fake);
    c.leitura.falha = () => falhaDoFunctions('permission-denied', 403);
    ok(await c.pedido());
    expect(linhasDaRota(c)[0]?.nivel).toBe('error');

    const d = cenario();
    seedPedido(d.fake);
    d.leitura.falha = () => falhaDoFunctions('unavailable', 503);
    ok(await d.pedido());
    expect(linhasDaRota(d)[0]?.nivel).toBe('warn');
    expect(linhasDaRota(d)[0]?.meta).toMatchObject({
      falhaReimportacao: `enfileiramento/AmazonTarefasTransitoriasError/functions/unavailable`,
    });
  });

  it('★ any other re-import enqueue failure PROPAGATES; no failure document', async () => {
    const c = cenario();
    seedPedido(c.fake);
    c.leitura.falha = () => new RangeError('um bug');
    await expect(c.pedido()).rejects.toBeInstanceOf(RangeError);
    expect(c.fake.caminhos().filter((p) => p.startsWith('notificacoesAmazon/'))).toEqual([]);
  });

  it('another unit holds the SKU ⇒ 409 `ja-vinculado` with its `produtoId`; re-posting that id ⇒ `existente` and the re-import', async () => {
    const c = cenario();
    seedPedido(c.fake);
    produto(c.fake, 'outro');
    vinculo(c.fake, 'outro', 'link-outro');
    expect(erro(await c.pedido())).toMatchObject({
      motivo: RECUSA.jaVinculado,
      produtoId: 'outro',
    });
    const r = ok(await c.pedido({ pedidoId: PEDIDO_ID, orderItemId: ITEM, produtoId: 'outro' }));
    expect(r).toMatchObject({
      vinculo: RESULTADO.existente,
      produtoId: 'outro',
      reimportacao: REIMPORTACAO.enfileirada,
    });
    expect(c.chamadas).toEqual([]);
  });

  it('★ the link under a kit’s sole member, that member picked ⇒ `existente` naming it and the re-import; its stock task ONLY when the link id is this route’s own', async () => {
    for (const [linkId, estoque, tarefas] of [
      [idVinculoAmazon(CONTA, SKU), ESTOQUE.enfileirado, 1],
      ['link-do-membro', ESTOQUE.jaCoberto, 0],
    ] as const) {
      const c = cenario();
      seedPedido(c.fake);
      produto(c.fake, 'kit', { ehKit: true, filhoUnicoId: 'kit-m' });
      produto(c.fake, 'kit-m', { ehKit: true, paiId: 'kit' });
      vinculo(c.fake, 'kit-m', linkId);
      expect(
        ok(await c.pedido({ pedidoId: PEDIDO_ID, orderItemId: ITEM, produtoId: 'kit-m' })),
      ).toMatchObject({
        vinculo: RESULTADO.existente,
        produtoId: 'kit-m',
        estoque,
        reimportacao: REIMPORTACAO.enfileirada,
      });
      expect(c.estoque.enfileiradas).toHaveLength(tarefas);
      expect(c.leitura.enfileiradas).toHaveLength(1);
      expect(c.chamadas).toEqual([]);
      expect(c.fake.escritas).toEqual([]);
    }
  });
});
