import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READ_CACHE_DISABLED_ENV, __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  SHOPEE_ERROR_KIND,
  SHOPEE_GET_VARIATIONS_PATH,
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_LOGISTICS_FEE_TYPE,
  SHOPEE_SURFACE,
  ShopeeApiError,
  ShopeeApiPartialError,
  ShopeeConfigError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeRateLimitError,
  ShopeeSchemaError,
  shopeeErrorFromEnvelope,
  shopeeItemListPayloadSchema,
  shopeeLogisticsChannelSchema,
  shopeeSizeChartListSchema,
  type GetItemListParams,
  type ShopeeClient,
  type ShopeeItemBaseInfo,
  type ShopeeItemList,
  type ShopeeItemWriteResponse,
  type ShopeeModelList,
  type ShopeeTierWriteResponse,
  type ShopeeUnlistItemResponse,
} from '@delfrance/integrations-shopee';
import {
  AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS,
  CODIGO_RASCUNHO_SHOPEE,
  ESTADO_ANUNCIO_SHOPEE,
  INTEGRACAO_TIPO,
  MARGEM_ENVIO_SHOPEE_MS,
  PUBLICACAO_EM_CURSO_SHOPEE_TTL_MS,
  SHOPEE_ITEM_STATUS,
  SHOPEE_MODEL_STATUS,
  TIPO_ACAO_SUGERIDA_PUBLICACAO_SHOPEE,
  dimensoesEfetivas,
  entradaTabelaShopeeSchema,
  inicioDaJanelaDaCriacaoShopeeS,
  logisticaGravadaPeloErpShopee,
  produtoParaDimensoesArmazenado,
  varianteFakePath,
} from '@delfrance/schemas';

import { ShopeeRefreshEmAndamentoError } from '../core/tokenStore';
import { FIXTURE_SIZE_CHART_DETAIL_DOC, lerDetalheDeTabelaDeMedidas } from '../fixtures/wireCorpus';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { listarTabelasDaCategoria } from '../tabelaMedidas/listarTabelasMedidas';
import { construirIndice } from '../taxonomia/categorias';
import { __setShopeeTaxonomiaClockForTests, type ShopeeTaxonomiaCtx } from '../taxonomia/cache';
import {
  CriacaoDeAnuncioIncertaError,
  mensagemDoAnuncioIncerto,
  skuDaBuscaShopee,
} from './criacaoIncerta';
import {
  ETAPA_PUBLICACAO,
  MOTIVO_PROBLEMA_PUBLICACAO,
  MOTIVO_PUBLICACAO_BLOQUEADA,
  ShopeePublishBlockedError,
  ShopeePublishRejectedError,
} from './errosPublicacao';
import {
  MOTIVO_FOTO_PUBLICACAO,
  type MotivoFotoPublicacao,
  type ResolvedorDeImagensShopee,
  type ResultadoFotosPublicacao,
} from './fotosPublicacao';
import { ORDEM_RELISTAGEM, planejarPublicacao, type PlanoPublicacao } from './planoPublicacao';
import { descreverErroPublicacao } from './publicarAnuncioCli';
import { publicarShopee } from './publicarShopee';
import {
  ConflitoDeRascunhoShopeeError,
  reservarRascunhoShopee,
  type ControlesDaPublicacaoAoVivo,
} from './reservaRascunho';
import { RecriacaoNaoConfirmadaError, type AutorizacaoDeRecriacao } from './recriarVariacoes';
import {
  aplicarPublicacao,
  criarResolvedorDePublicacao,
  dadosDoWriteBack1,
  prepararPublicacao,
  publicarAnuncioShopee,
  resolverFotosDaPublicacao,
  type EntradaDePublicacao,
  type PublicarAnuncioDeps,
} from './publicarAnuncio';

/* -------------------------------------------------------------------------- */
/*  Fixtures — invented ids only. Never a real partner, shop, item or buyer.  */
/* -------------------------------------------------------------------------- */

const INTEGRACAO = 'int-1';
const REF_CONTA = `documents/integracao/${INTEGRACAO}`;
const REF_OUTRA_CONTA = 'documents/integracao/int-2';

const PAI = 'prod-pai';
const FILHO = 'prod-filho-a';
const LINK_PAI = 'link-1';
const CAMINHO_LINK = `produtos/${PAI}/prodshopee/${LINK_PAI}`;

const GRUPO = 'grupo-cor';
const VARIANTE = 'var-azul';
const CAMINHO_VARIANTE = varianteFakePath(GRUPO, VARIANTE);

const ITEM_ID = 2500139861;
const MODEL_A = 2000458802;
const CATEGORIA = 100_017;
const CANAL = 90_003;
const TABELA_NORMAL = 'tab-normal';
const DEPOSITO = 'documents/depositos/dep-1';
const OPERACAO = 'documents/operacao/op-1';
const MARCA_ID = 1234;

const AGORA = 1_757_000_000_000;

/** The BR all-or-nothing sentence, verbatim — the ONE code the C13 retry narrows. */
const FRASE_BR = 'all BR tax field should be empty or be filled at same time';

/* --------------------------------- the db --------------------------------- */

function semearCatalogo(db: FakeDb, over: Record<string, unknown> = {}): void {
  // #1911 (K1-5): a no-link live create MINTS its draft through the draft
  // route's create, whose first check is the conta — the route already loaded it.
  db.seed(`integracao/${INTEGRACAO}`, {
    tipo: INTEGRACAO_TIPO.shopee,
    ativo: true,
    nome: 'Loja Sandbox',
    shop_id: 987654,
  });
  db.seed(`produtos/${PAI}`, {
    nome: 'Camiseta básica branca',
    sku: 'CAM-BR',
    gtin: '07891234567895',
    paiId: null,
    pesoBrutoKg: 0.32,
    alturaCm: 2.1,
    larguraCm: 21.4,
    profundidadeCm: 29.2,
    precos: { [TABELA_NORMAL]: { valor: 49.9 } },
    fotos: [{ arquivoOuterRef: 'documents/arquivos/arq-1' }],
    ...over,
  });
  db.seed(`produtos/${PAI}/extraData/singleton`, {
    descricao: 'Camiseta de algodão penteado, gola redonda, unissex.',
  });
  db.seed(`produtos/${PAI}/estoques/est-pai`, {
    depositoOuterRef: DEPOSITO,
    quantidade: 10,
    quantidadeReservada: 0,
  });
}

function semearFilho(db: FakeDb, over: Record<string, unknown> = {}): void {
  db.seed(`produtos/${FILHO}`, {
    nome: 'Camiseta básica branca P',
    sku: 'CAM-BR-P',
    paiId: PAI,
    ordem: 1,
    variacoesUid: [CAMINHO_VARIANTE],
    precos: { [TABELA_NORMAL]: { valor: 49.9 } },
    fotos: [],
    ...over,
  });
  db.seed(`produtos/${FILHO}/estoques/est-filho`, {
    depositoOuterRef: DEPOSITO,
    quantidade: 7,
    quantidadeReservada: 0,
  });
  semearGrupo(db);
}

/**
 * The grupo, WITH a STORED `(integração, categoria)` binding entry — a CUSTOM
 * one (`variation_id: 0`: outside Fashion every tier is custom and only the
 * NAMES identify options), the shape the import writes.
 *
 * Since #1911 (D12) the entry is no longer required: a grupo with NO entry for
 * the pair publishes the same custom tier, named `grupo.nome`, one option per
 * variante named after it (`tiersPublicacao.ts`'s fallback; an entry that names
 * the pair but cannot be parsed still refuses `variacao-sem-vinculo`). It stays
 * here so these suites drive the stored-entry arm. On an UPDATE it pairs with
 * the live tier by name (`'Cor'`, see {@link modelList}) — both sides through
 * the shared name fold, ends trimmed (#1911 batch-A); an unpaired custom tier at
 * the same depth is refused, never re-coded (Q2).
 */
function semearGrupo(db: FakeDb, over: Record<string, unknown> = {}): void {
  db.seed(`grupoDeVariacoes/${GRUPO}`, {
    nome: 'Cor',
    ordem: 1,
    permiteFotos: false,
    variacoes: [{ id: VARIANTE, nome: 'Azul' }],
    linksVariacoesShopee: [
      {
        name: 'Cor',
        category_id: CATEGORIA,
        variation_id: 0,
        variation_group_list: 0,
        integracaoShopeeId: INTEGRACAO,
        variationOptions: [
          { shopee_option_id: 0, shopee_option_name: 'Azul', arakene_variation_id: [VARIANTE] },
        ],
      },
    ],
    ...over,
  });
}

function semearLink(db: FakeDb, extra: Record<string, unknown> = {}): void {
  db.seed(CAMINHO_LINK, {
    contaProdutoShopeeOuterRef: REF_CONTA,
    item_name: 'Camiseta básica branca',
    item_id: ITEM_ID,
    category_id: CATEGORIA,
    brand_id: 0,
    estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
    ...extra,
  });
}

/**
 * #1911 (K1-5): a no-link live create MINTS its draft first, so the ONLY
 * document a create refused before (or at) `add_item` may have written is
 * that draft — never a listing link. Answers it, after asserting both.
 */
function soORascunhoCunhado(db: FakeDb, rotulo = ''): Record<string, unknown> {
  const colecao = `produtos/${PAI}/prodshopee`;
  expect(
    db.writes.filter((w) => !w.path.startsWith(`${colecao}/`)),
    rotulo,
  ).toEqual([]);
  const ids = db.idsEm(colecao);
  expect(ids, rotulo).toHaveLength(1);
  const doc = db.store[`${colecao}/${ids[0] ?? ''}`]?.data ?? {};
  // Still a draft — nothing was created — and its lock handed back.
  expect(doc, rotulo).toMatchObject({ item_id: null, publicacaoEmCurso: null });
  return doc;
}

function patchesDoLink(db: FakeDb): Record<string, unknown>[] {
  return db.writes
    .filter((w) => w.path.startsWith(`produtos/${PAI}/prodshopee/`))
    .map((w) => w.patch);
}

/* ------------------------------ the wire doubles --------------------------- */

function ecoDeItem(
  over: Record<string, unknown> = {},
  warning: string | null = null,
): ShopeeItemWriteResponse {
  return {
    request_id: 'req-1',
    error: '',
    message: null,
    warning,
    response: { item_id: ITEM_ID, item_status: SHOPEE_ITEM_STATUS_WRITABLE.unlist, ...over },
  } as unknown as ShopeeItemWriteResponse;
}

/**
 * One `get_model_list` reading. With models it carries the live CUSTOM tier
 * they sit on — `'Cor'` / `['Azul']`, the names {@link semearGrupo} seeds —
 * because the wire always does (`__wire__/get_model_list.sg-kit.json`), and
 * since #1911 (Q2) a custom grupo that pairs with NO live tier at the same depth
 * is REFUSED rather than re-coded. Without models it is the empty listing
 * (`get_model_list.sg-item-sem-variacao.json`): no tier either.
 */
function modelList(modelos: readonly Record<string, unknown>[] = [modelo()]): ShopeeModelList {
  return {
    tier_variation:
      modelos.length === 0 ? null : [{ name: 'Cor', option_list: [{ option: 'Azul' }] }],
    standardise_tier_variation: null,
    model: modelos,
  } as unknown as ShopeeModelList;
}

function modelo(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model_id: MODEL_A,
    tier_index: [0],
    model_status: SHOPEE_MODEL_STATUS.normal,
    model_sku: 'CAM-BR-P',
    ...over,
  };
}

function ecoDeTier(): ShopeeTierWriteResponse {
  return {
    request_id: 'req-1',
    error: '',
    message: null,
    warning: null,
    response: { model: [{ model_id: MODEL_A, tier_index: [0] }] },
  } as unknown as ShopeeTierWriteResponse;
}

function ackDeUnlist(
  sucesso: boolean,
  failedReason: string | null = null,
): ShopeeUnlistItemResponse {
  return {
    request_id: 'req-1',
    error: '',
    message: null,
    warning: null,
    response: {
      success_list: sucesso ? [{ item_id: ITEM_ID, unlist: false }] : [],
      failure_list: sucesso ? [] : [{ item_id: ITEM_ID, failed_reason: failedReason }],
    },
  } as unknown as ShopeeUnlistItemResponse;
}

function linhaDeLeitura(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    item_id: ITEM_ID,
    item_name: 'Camiseta básica branca',
    item_status: SHOPEE_ITEM_STATUS.normal,
    condition: 'NEW',
    deboost: false,
    has_model: true,
    scheduled_publish_time: null,
    category_id: CATEGORIA,
    brand: { brand_id: 0, original_brand_name: 'No Brand' },
    logistic_info: [{ logistic_id: CANAL, enabled: true }],
    ...over,
  };
}

function baseInfo(linhas: readonly (Record<string, unknown> | null)[]): ShopeeItemBaseInfo {
  return { item_list: linhas } as unknown as ShopeeItemBaseInfo;
}

const BANDAS_DA_LOJA = {
  response: {
    price_limit: { min_limit: 1, max_limit: 1000, min: null, max: null },
    stock_limit: { min_limit: 2, max_limit: 1_000_000, min: null, max: null },
    item_name_length_limit: { min_limit: 10, max_limit: 120, min: null, max: null },
    item_image_count_limit: { min_limit: 1, max_limit: 9, min: null, max: null },
    item_description_length_limit: { min_limit: 20, max_limit: 3000, min: null, max: null },
    dts_limit: {
      days_to_ship_limit: { min_limit: 1, max_limit: 30, min: null, max: null },
      non_pre_order_days_to_ship: 3,
    },
  },
  gtin_limit: { gtin_validation_rule: 'Optional' },
};

const CANAL_DA_LOJA = shopeeLogisticsChannelSchema.parse({
  logistics_channel_id: CANAL,
  enabled: true,
  fee_type: SHOPEE_LOGISTICS_FEE_TYPE.sizeInput,
});

interface OpcoesCliente {
  /** `get_item_limit`'s answer; absent ⇒ {@link BANDAS_DA_LOJA}. */
  readonly bandas?: unknown;
  readonly addItem?: (body: Record<string, unknown>) => ShopeeItemWriteResponse;
  readonly updateItem?: (body: Record<string, unknown>) => ShopeeItemWriteResponse;
  readonly initTierVariation?: (body: Record<string, unknown>) => ShopeeTierWriteResponse;
  readonly updateTierVariation?: (body: Record<string, unknown>) => unknown;
  readonly addModel?: (body: Record<string, unknown>) => ShopeeTierWriteResponse;
  readonly updateModel?: (body: Record<string, unknown>) => unknown;
  readonly getModelList?: (p: { itemId: number }) => ShopeeModelList;
  readonly unlistItem?: (body: Record<string, unknown>) => ShopeeUnlistItemResponse;
  readonly getItemBaseInfo?: (p: { itemIds: readonly number[] }) => ShopeeItemBaseInfo;
  /** The `response` of `update_stock`. */
  readonly updateStock?: (body: Record<string, unknown>) => unknown;
  readonly getBrandList?: (p: { offset: number }) => unknown;
  /**
   * `get_item_list` — #1911 P5's ENSURE and, since P5b, every `livre` draft's
   * FIRST create (the same-SKU look-up before `add_item`). Absent ⇒ an EMPTY
   * shop: one complete page, no row — so the look-up costs exactly ONE
   * recorded `get_item_list` (an empty candidate set reads no base info), and
   * a case that must never look asserts it on `ops`.
   */
  readonly getItemList?: (p: GetItemListParams) => ShopeeItemList;
}

/** `get_item_list` of a shop holding no listing: one complete, empty page. */
function lojaSemAnuncios(): ShopeeItemList {
  return shopeeItemListPayloadSchema.parse({
    item: [],
    total_count: 0,
    has_next_page: false,
    next_offset: null,
    next: '',
  });
}

interface ClienteFake {
  readonly client: ShopeeClient;
  /** Every wire operation AND the wait, in call order. */
  readonly ops: string[];
  readonly corpos: Record<string, unknown>[];
}

/**
 * A `ShopeeClient` answering only what a publish may call. An operation the case
 * did not arrange THROWS, so "never calls X" needs no spy.
 */
function clienteFake(op: OpcoesCliente = {}): ClienteFake {
  const ops: string[] = [];
  const corpos: Record<string, unknown>[] = [];
  const naoArranjado = (nome: string): never => {
    throw new Error(`fixture: ${nome} inesperado`);
  };
  const client = {
    getItemLimit: () => {
      ops.push('get_item_limit');
      return Promise.resolve(op.bandas ?? BANDAS_DA_LOJA);
    },
    getAttributeTree: () => {
      ops.push('get_attribute_tree');
      return Promise.resolve({ list: [] });
    },
    getChannelList: () => {
      ops.push('get_channel_list');
      return Promise.resolve({ logistics_channel_list: [CANAL_DA_LOJA] });
    },
    getItemList: (p: GetItemListParams) => {
      ops.push('get_item_list');
      return Promise.resolve((op.getItemList ?? lojaSemAnuncios)(p));
    },
    getBrandList: (p: { offset: number }) => {
      ops.push('get_brand_list');
      if (op.getBrandList === undefined) return naoArranjado('getBrandList');
      return Promise.resolve(op.getBrandList(p));
    },
    addItem: (body: Record<string, unknown>) => {
      ops.push('add_item');
      corpos.push(body);
      if (op.addItem === undefined) return naoArranjado('addItem');
      return Promise.resolve(op.addItem(body));
    },
    updateItem: (body: Record<string, unknown>) => {
      ops.push('update_item');
      corpos.push(body);
      if (op.updateItem === undefined) return naoArranjado('updateItem');
      return Promise.resolve(op.updateItem(body));
    },
    initTierVariation: (body: Record<string, unknown>) => {
      ops.push('init_tier_variation');
      corpos.push(body);
      return Promise.resolve((op.initTierVariation ?? (() => ecoDeTier()))(body));
    },
    updateTierVariation: (body: Record<string, unknown>) => {
      ops.push('update_tier_variation');
      corpos.push(body);
      return Promise.resolve(
        (
          op.updateTierVariation ??
          (() => ({ request_id: 'r', error: '', message: null, warning: null, response: {} }))
        )(body),
      );
    },
    addModel: (body: Record<string, unknown>) => {
      ops.push('add_model');
      corpos.push(body);
      return Promise.resolve((op.addModel ?? (() => ecoDeTier()))(body));
    },
    updateModel: (body: Record<string, unknown>) => {
      ops.push('update_model');
      corpos.push(body);
      return Promise.resolve(
        (
          op.updateModel ??
          (() => ({ request_id: 'r', error: '', message: null, warning: null, response: {} }))
        )(body),
      );
    },
    getModelList: (p: { itemId: number }) => {
      ops.push('get_model_list');
      return Promise.resolve((op.getModelList ?? (() => modelList()))(p));
    },
    unlistItem: (body: Record<string, unknown>) => {
      ops.push('unlist_item');
      corpos.push(body);
      return Promise.resolve((op.unlistItem ?? (() => ackDeUnlist(true)))(body));
    },
    updateStock: async (body: Record<string, unknown>) => {
      ops.push('update_stock');
      if (op.updateStock === undefined) return naoArranjado('updateStock');
      return { request_id: 'r', error: '', response: op.updateStock(body) };
    },
    getItemBaseInfo: (p: { itemIds: readonly number[] }) => {
      ops.push('get_item_base_info');
      return Promise.resolve((op.getItemBaseInfo ?? (() => baseInfo([linhaDeLeitura()])))(p));
    },
  } as unknown as ShopeeClient;
  return { client, ops, corpos };
}

/* ----------------------------- the photo double --------------------------- */

interface ResolvedorFake {
  readonly resolvedor: ResolvedorDeImagensShopee;
  readonly passes: { readonly cap: number | null; readonly fotos: number }[];
}

function resolvedorFake(imageIds: readonly string[] = ['img-1', 'img-2']): ResolvedorFake {
  const passes: { cap: number | null; fotos: number }[] = [];
  let opcoes = 0;
  const resolvedor: ResolvedorDeImagensShopee = {
    resolver: (fotos, op) => {
      const cap = op?.cap ?? null;
      passes.push({ cap, fotos: fotos.length });
      const ids = cap === 1 ? [`img-opcao-${String((opcoes += 1))}`] : imageIds;
      const resultado: ResultadoFotosPublicacao = {
        imageIds: ids,
        reutilizadas: 0,
        enviadas: ids.length,
        falhas: [],
        consideradas: fotos.length,
        descartadasPeloLimite: 0,
      };
      return Promise.resolve(resultado);
    },
    resumo: () => ({
      consideradas: 1,
      reutilizadas: 0,
      enviadas: imageIds.length,
      falhas: 0,
      descartadasPeloLimite: 0,
    }),
  };
  return { resolvedor, passes };
}

/** A resolver that must never be called — the write-free proof of `preparar`. */
function resolvedorQueRecusa(): ResolvedorDeImagensShopee {
  return {
    resolver: () => {
      throw new Error('fixture: preparar NÃO deve resolver foto nenhuma');
    },
    resumo: () => {
      throw new Error('fixture: preparar NÃO deve resumir foto nenhuma');
    },
  };
}

/* ---------------------------------- deps ---------------------------------- */

function taxonomia(client: ShopeeClient): ShopeeTaxonomiaCtx {
  return { integracaoId: INTEGRACAO, client, variationsPath: SHOPEE_GET_VARIATIONS_PATH };
}

const INDICE = construirIndice([
  { category_id: CATEGORIA, parent_category_id: 0, has_children: false } as never,
]);

function deps(
  db: FakeDb,
  fake: ClienteFake,
  over: Partial<PublicarAnuncioDeps> = {},
): PublicarAnuncioDeps {
  return {
    db: asDb(db),
    client: fake.client,
    partnerClient: () => {
      throw new Error('fixture: o partner client só é usado pelo resolvedor de imagens');
    },
    integracaoId: INTEGRACAO,
    tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_NORMAL}`,
    depositoOuterRef: DEPOSITO,
    operacaoOuterRef: null,
    nowMs: AGORA,
    esperar: (ms: number) => {
      fake.ops.push(`esperar:${String(ms)}`);
      return Promise.resolve();
    },
    taxonomia: taxonomia(fake.client),
    categorias: { carregar: () => Promise.resolve(INDICE) },
    // The route's and the CLI's live controls (#1911): a first create MINTS a
    // draft and publishes it under its lock, which needs the live clock.
    aoVivo: {
      agora: () => AGORA,
      prazoDaRequisicao: null,
      aquecerCredencial: () => Promise.resolve(),
      confirmarSegundoAnuncio: false,
      confirmarCriacaoIncerta: false,
    },
    ...over,
  };
}

function entrada(over: Partial<EntradaDePublicacao> = {}): EntradaDePublicacao {
  return {
    produtoId: PAI,
    // C36: the operator's choice, used ONLY when the stored link has none.
    categoryId: CATEGORIA,
    statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.normal,
    ...over,
  };
}

/** preparar → fotos → planejar, the sequence `publicarAnuncioShopee` runs. */
async function planejar(
  db: FakeDb,
  fake: ClienteFake,
  over: Partial<PublicarAnuncioDeps> = {},
  ent: Partial<EntradaDePublicacao> = {},
  fotos = resolvedorFake(),
): Promise<{
  plano: PlanoPublicacao;
  contexto: NonNullable<Awaited<ReturnType<typeof prepararPublicacao>>>;
}> {
  const d = deps(db, fake, over);
  const contexto = await prepararPublicacao(d, entrada(ent), fotos.resolvedor);
  if (contexto === null) throw new Error('fixture: o contexto não deveria ser nulo');
  const resolvidas = await resolverFotosDaPublicacao(contexto);
  return { plano: planejarPublicacao(contexto, resolvidas), contexto };
}

function erroApi(
  code: string,
  message = `Shopee respondeu ${code} (HTTP 200)`,
  path = '/api/v2/product/add_item',
): ShopeeApiError {
  return new ShopeeApiError(message, {
    code,
    kind: SHOPEE_ERROR_KIND.other,
    httpStatus: 200,
    path,
  });
}

/* ------------------------------- console spies ---------------------------- */

const infos: unknown[][] = [];
const avisos: unknown[][] = [];

beforeEach(() => {
  __resetAllReadCaches();
  __setShopeeTaxonomiaClockForTests();
  vi.stubEnv(READ_CACHE_DISABLED_ENV, '');
  vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    infos.push(args);
  });
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    avisos.push(args);
  });
});

afterEach(() => {
  __resetAllReadCaches();
  __setShopeeTaxonomiaClockForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  infos.length = 0;
  avisos.length = 0;
});

function logInteiro(): string {
  return [...infos, ...avisos]
    .map((args) => args.map((a) => JSON.stringify(a)).join(' '))
    .join('|');
}

/* ========================================================================== */
/*  (1) preparar — reads only                                                 */
/* ========================================================================== */

describe('prepararPublicacao — a leitura', () => {
  it('não escreve NADA, não lê get_model_list e não resolve foto nenhuma', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    const fake = clienteFake();

    const contexto = await prepararPublicacao(
      deps(db, fake),
      entrada(),
      // ⚠️ Um resolvedor que LANÇA: se `preparar` chamasse uma foto, o teste
      // morreria aqui em vez de passar em silêncio.
      resolvedorQueRecusa(),
    );

    expect(contexto).not.toBeNull();
    expect(db.writes).toEqual([]);
    // ⚠️ A árvore viva é lida FRESCA dentro de `aplicarModelos`. Uma leitura
    // aqui seria a lista velha que `update_tier_variation` depois APAGA.
    expect(fake.ops).not.toContain('get_model_list');
    expect(fake.ops).toEqual(['get_item_limit', 'get_attribute_tree', 'get_channel_list']);
  });

  it('projeta o produto, os filhos, os grupos e o estoque disponível', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake();

    const contexto = await prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa());

    expect(contexto?.produto.nome).toBe('Camiseta básica branca');
    expect(contexto?.ownDisponivel).toBe(10);
    expect(contexto?.filhos).toEqual([
      expect.objectContaining({ produtoId: FILHO, estoque: 7, preco: 49.9, ordem: 1 }),
    ]);
    expect(contexto?.grupos).toEqual([
      expect.objectContaining({ grupoId: GRUPO, permiteFotos: false }),
    ]);
    // ⚠️ A `ordem` da variante é o ÍNDICE dentro de `grupo.variacoes` — a regra
    // de wire do legado, não um campo armazenado.
    expect(contexto?.grupos[0]?.variacoes).toEqual([
      { varianteId: VARIANTE, nome: 'Azul', ordem: 0 },
    ]);
    // O id da tabela é o SEGMENTO FINAL do outerRef; um ref inteiro não resolve preço nenhum.
    expect(contexto?.tabelaNormalId).toBe(TABELA_NORMAL);
  });

  it('um produto ausente e um linkDocId de outra conta respondem null (404)', async () => {
    const db = new FakeDb();
    const fake = clienteFake();
    expect(await prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa())).toBeNull();

    semearCatalogo(db);
    db.seed(CAMINHO_LINK, { contaProdutoShopeeOuterRef: REF_OUTRA_CONTA, item_id: ITEM_ID });
    expect(
      await prepararPublicacao(
        deps(db, fake),
        entrada({ linkDocId: LINK_PAI }),
        resolvedorQueRecusa(),
      ),
    ).toBeNull();
  });

  it('sem linkDocId, um vínculo de outra conta é um PRIMEIRO publish — não um 404', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    db.seed(CAMINHO_LINK, { contaProdutoShopeeOuterRef: REF_OUTRA_CONTA, item_id: ITEM_ID });
    const fake = clienteFake();

    const contexto = await prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa());
    expect(contexto?.link).toBeNull();
    expect(contexto?.ehAtualizacao).toBe(false);
  });
});

describe('prepararPublicacao — o vínculo e as linhas de variação (passo 19)', () => {
  it('M185: produto NÃO-kit com o anúncio REMOVIDO ordenando primeiro ao lado de um vivo ⇒ listagem-removida no removido, exatamente como no main', async () => {
    // L10(3)/L10-R1: o resolvedor da PUBLICAÇÃO continua léxico em todo PR. Um
    // resolvedor por degraus aqui planejaria o vínculo VIVO e publicaria num
    // anúncio que o main nunca tocaria — a mudança que o Lucas vetou.
    const db = new FakeDb();
    semearCatalogo(db);
    db.seed(`produtos/${PAI}/prodshopee/link-a`, {
      contaProdutoShopeeOuterRef: REF_CONTA,
      item_name: 'Camiseta básica branca',
      item_id: ITEM_ID,
      category_id: CATEGORIA,
      brand_id: 0,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido,
    });
    db.seed(`produtos/${PAI}/prodshopee/link-b`, {
      contaProdutoShopeeOuterRef: REF_CONTA,
      item_name: 'Camiseta básica branca',
      item_id: ITEM_ID + 1,
      category_id: CATEGORIA,
      brand_id: 0,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
    });

    const { contexto, plano } = await planejar(db, clienteFake());

    expect(contexto.linkDocId).toBe('link-a');
    expect(plano.problemas.map((p) => p.motivo)).toContain(
      MOTIVO_PUBLICACAO_BLOQUEADA.listagemRemovida,
    );
  });

  it('as linhas de variação lidas são SÓ as do vínculo resolvido — a de outra listagem do mesmo filho fica de fora', async () => {
    // R-12(e): um filho pode carregar as linhas de DUAS listagens (o kit nativo
    // ao lado do anúncio comum que ele substituiu, L8). Planejar o update deste
    // anúncio com o `model_id` da OUTRA listagem mandaria o id errado.
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-deste`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    db.seed(`produtos/${FILHO}/variashopee/v-do-kit`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/produtos/${PAI}/prodshopee/link-kit`,
      model_id: 2000458820,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });

    const contexto = await prepararPublicacao(
      deps(db, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );

    expect(contexto?.linkDocId).toBe(LINK_PAI);
    expect(contexto?.linksDeVariacao.map((l) => l.linkDocId)).toEqual(['v-deste']);
  });
});

describe('prepararPublicacao — as duas recusas de produto', () => {
  it('um produto FILHO é recusado antes de qualquer leitura de foto ou de canal', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { paiId: 'prod-outro-pai' });
    const fake = clienteFake();

    await expect(
      prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa()),
    ).rejects.toMatchObject({
      name: 'ShopeePublishBlockedError',
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.produtoEFilho,
    });
    expect(fake.ops).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it('⚠️ PAR: um produto ehKit com vínculo ORDINÁRIO publica, com o estoque dos componentes', async () => {
    // O apagão do catálogo legado que o passo 11 tinha: o ERP tem MILHARES de
    // produtos `ehKit` que o app legado publicava como anúncios comuns, e
    // recusá-los por esse flag os tornava permanentemente impublicáveis.
    const db = new FakeDb();
    semearCatalogo(db, { ehKit: true, componentesKit: { 'comp-1': { quantidade: 2 } } });
    semearLink(db, { kitNativo: false });
    db.seed('produtos/comp-1/estoques/e1', {
      depositoOuterRef: DEPOSITO,
      quantidade: 9,
      quantidadeReservada: 0,
    });

    const contexto = await prepararPublicacao(
      deps(db, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );
    expect(contexto?.disponivelByProdutoId).toEqual({ 'comp-1': 9 });
  });

  it('um vínculo legado, sem o campo kitNativo, publica igual — é o corpo importado antes do passo 12', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { ehKit: true, componentesKit: { 'comp-1': { quantidade: 2 } } });
    semearLink(db);
    db.seed('produtos/comp-1/estoques/e1', {
      depositoOuterRef: DEPOSITO,
      quantidade: 9,
      quantidadeReservada: 0,
    });

    const contexto = await prepararPublicacao(
      deps(db, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );
    expect(contexto?.disponivelByProdutoId).toEqual({ 'comp-1': 9 });
  });

  it('o vínculo com kitNativo true é recusado com produto-e-kit, e o campo é kitNativo', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { ehKit: true, componentesKit: { 'comp-1': { quantidade: 1 } } });
    semearLink(db, { kitNativo: true });
    const fake = clienteFake();

    await expect(
      prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa()),
    ).rejects.toMatchObject({
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit,
      problemas: [{ campo: 'kitNativo' }],
    });
    expect(fake.ops).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it('⚠️ NEAR-MISS: na PRIMEIRA publicação, um ehKitVirtual é recusado, e o campo é ehKitVirtual', async () => {
    // Sem vínculo não há o que a Shopee tenha reportado, e `ehKitVirtual` é a
    // afirmação do próprio ERP de que o MARKETPLACE resolve a composição — o
    // que na Shopee é `add_kit_item`, o passo 19.
    const db = new FakeDb();
    semearCatalogo(db, {
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: { 'comp-1': { quantidade: 1 } },
    });
    const fake = clienteFake();

    await expect(
      prepararPublicacao(deps(db, fake), entrada(), resolvedorQueRecusa()),
    ).rejects.toMatchObject({
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit,
      problemas: [{ campo: 'ehKitVirtual' }],
    });
    expect(fake.ops).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it('e com vínculo ordinário o MESMO ehKitVirtual publica — o vínculo é a autoridade', async () => {
    const db = new FakeDb();
    semearCatalogo(db, {
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: { 'comp-1': { quantidade: 2 } },
    });
    semearLink(db, { kitNativo: false });
    db.seed('produtos/comp-1/estoques/e1', {
      depositoOuterRef: DEPOSITO,
      quantidade: 9,
      quantidadeReservada: 0,
    });

    const contexto = await prepararPublicacao(
      deps(db, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );
    expect(contexto?.disponivelByProdutoId).toEqual({ 'comp-1': 9 });
  });
});

/* ========================================================================== */
/*  (2) the ORDER                                                             */
/* ========================================================================== */

describe('aplicarPublicacao — a ORDEM dos onze passos', () => {
  it('um create COM filhos: fotos → add_item → vínculo → esperar → tiers → links → relistagem → leitura', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });
    const fotos = resolvedorFake();

    const { plano } = await planejar(db, fake, {}, {}, fotos);
    expect(plano.problemas).toEqual([]);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    // ⚠️ `esperar(5000)` está ENTRE add_item e init_tier_variation, não depois:
    // a Shopee ainda não terminou de indexar o item recém-criado.
    expect(fake.ops).toEqual([
      'get_item_limit',
      'get_attribute_tree',
      'get_channel_list',
      'add_item',
      `esperar:${String(5000)}`,
      'init_tier_variation',
      'get_model_list',
      'unlist_item',
      'get_item_base_info',
      'get_model_list',
    ]);

    // ⚠️ A ORDEM das escritas: o vínculo do PAI é a PRIMEIRA, no instante em que
    // a Shopee confirma — é isso que torna uma publicação meio-falha retomável.
    expect(db.writes.map((w) => w.path)).toEqual([
      `produtos/${PAI}/prodshopee/auto-1`,
      `produtos/${FILHO}/variashopee/auto-2`,
      `produtos/${PAI}/prodshopee/auto-1`,
    ]);
    expect(db.writes[0]?.patch).toMatchObject({
      item_id: ITEM_ID,
      ultimaPublicacao: { em: AGORA, etapa: 'add_item', itemId: ITEM_ID },
    });
    expect(db.writes[2]?.patch).toMatchObject({ estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo });

    expect(r.itemId).toBe(ITEM_ID);
    expect(r.linkDocId).toBe('auto-1');
    expect(r.relistagem).toBe('unlist');
    expect(r.modelos.acao).toBe('init');
    expect(r.modelos.criados).toBe(1);
    // A passagem de ITEM vem sem cap; a de opção viria com cap 1 (aqui o grupo
    // não permite fotos, então há exatamente UMA passagem).
    expect(fotos.passes).toEqual([{ cap: null, fotos: 1 }]);
  });

  it('um create SEM filhos não espera, não abre o leg de modelos e não re-lista', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(fake.ops).toEqual([
      'get_item_limit',
      'get_attribute_tree',
      'get_channel_list',
      'add_item',
      'get_item_base_info',
      'get_model_list',
    ]);
    expect(r.relistagem).toBeNull();
    expect(r.modelos.acao).toBe('nenhuma');
    // `add_item` de um item sem filhos leva o status PEDIDO direto.
    expect(plano.statusInicial).toBe(SHOPEE_ITEM_STATUS_WRITABLE.normal);
  });

  it('um update lê o get_model_list FRESCO, não espera e não re-lista', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      // O sku vivo DIVERGE do nosso, então o leg tem trabalho: é o que faz a
      // reconciliação responder `update` em vez de `nenhuma`.
      getModelList: () => modelList([modelo({ model_sku: 'CAM-BR-P-ANTIGO' })]),
    });

    const { plano } = await planejar(db, fake);
    expect(plano.ehAtualizacao).toBe(true);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(fake.ops).toEqual([
      'get_item_limit',
      'get_attribute_tree',
      'get_channel_list',
      // Antes da primeira escrita: recriar as variações pede confirmação.
      'get_model_list',
      'update_item',
      // ⚠️ A árvore viva, lida DE NOVO aqui e não no preparar: `update_tier_variation`
      // é um replace de lista INTEIRA, e uma lista velha apaga mapeamento.
      'get_model_list',
      'update_tier_variation',
      'update_model',
      'get_model_list',
      'get_item_base_info',
      'get_model_list',
    ]);
    expect(fake.ops).not.toContain('unlist_item');
    expect(fake.ops.some((o) => o.startsWith('esperar'))).toBe(false);
    expect(r.modelos.acao).toBe('update');

    // ⚠️ `chamadasShopee` conta o APLICAR chamada a chamada, e a leitura de volta
    // de um anúncio COM modelos são DUAS (`get_item_base_info` + `get_model_list`).
    // Um `1` fixo ali fazia o número desta publicação não poder ser comparado com o
    // do `reverificarAnuncio.ts`, que conta honesto.
    const chamadasDoAplicar = fake.ops.slice(fake.ops.indexOf('get_model_list'));
    expect(r.chamadasShopee).toBe(chamadasDoAplicar.length);
    expect(r.chamadasShopee).toBe(8);
  });

  it('⚠️ um bloqueio vindo da ÁRVORE FRESCA carimba a falha COM os problemas', async () => {
    // A árvore viva volta com a opção do índice 0 ilegível (nome vazio, id 0), que
    // é uma posição que não pode ser reescrita — `montarTiers` recusa antes do
    // `update_item`. `ShopeePublishBlockedError` não é um
    // `ShopeeApiError`, e o classificador respondia `[]` para ele: o carimbo
    // dizia "1 problema" e guardava lista vazia, perdendo o ÚNICO texto que
    // nomeia QUAL posição de QUAL tier falhou.
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getModelList: () =>
        ({
          tier_variation: [{ name: 'Cor', option_list: [{ option: '' }, { option: 'Azul' }] }],
          standardise_tier_variation: null,
          model: [modelo()],
        }) as unknown as ShopeeModelList,
    });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishBlockedError',
    });

    const carimbo = patchesDoLink(db).at(-1)?.falhaPublicacao as Record<string, unknown>;
    expect(carimbo).toMatchObject({ em: AGORA, erro: 'ShopeePublishBlockedError' });
    expect(carimbo.problemas).toHaveLength(1);
    expect((carimbo.problemas as { campo: string }[])[0]?.campo).not.toBe('');
  });

  it('⚠️ #1911 (Q2): um tier CUSTOM que não casa pelo nome com o tier vivo é recusado ANTES do update_item — nada é enviado', async () => {
    // The ERP grupo is 'Cor' (semearGrupo, a STORED `variation_id: 0` entry —
    // the import's shape); the live listing calls its tier 'Cores' (a renamed
    // grupo, or a tier the legacy app named by `tipo`). Rewriting that tier in
    // place would re-code the live model's option. The publish refuses where
    // the hole refusal does: before `update_item`, stamped, with nothing sent. The paired twin ('Cor' live) is the update test
    // above, which goes on to `update_tier_variation`.
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getModelList: () =>
        ({
          tier_variation: [{ name: 'Cores', option_list: [{ option: 'Azul' }] }],
          standardise_tier_variation: null,
          model: [modelo()],
        }) as unknown as ShopeeModelList,
    });

    const { plano } = await planejar(db, fake);
    expect(plano.ehAtualizacao).toBe(true);
    const err = await aplicarPublicacao(deps(db, fake), plano).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ShopeePublishBlockedError);
    // S1 (#1911 P14b, P14a open point 5): the live tier is CUSTOM, so only a rename
    // exits — the sentence no longer offers the import, which cannot heal it.
    const esperado = {
      campo: 'standardise_tier_variation',
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
      mensagem:
        'O tier "Cor" não casa pelo nome com nenhum tier do anúncio (grupo renomeado, ou anúncio exportado pelo app antigo) — republicar reescreveria as opções. Ajuste o nome do grupo em Variações, ou o do tier no Seller Centre, para que os dois fiquem iguais.',
    };
    expect((err as ShopeePublishBlockedError).problemas).toEqual([esperado]);

    for (const escrita of [
      'update_item',
      'update_tier_variation',
      'init_tier_variation',
      'update_model',
      'add_model',
    ]) {
      expect(fake.ops, escrita).not.toContain(escrita);
    }
    const carimbo = patchesDoLink(db).at(-1)?.falhaPublicacao as Record<string, unknown>;
    expect(carimbo).toMatchObject({ em: AGORA, erro: 'ShopeePublishBlockedError' });
    expect(carimbo.problemas).toEqual([esperado]);
  });

  it('um update sem nada a mudar no leg de modelos NÃO manda nada', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    const fake = clienteFake({ updateItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.modelos.acao).toBe('nenhuma');
    expect(fake.ops).not.toContain('update_tier_variation');
    expect(fake.ops).not.toContain('add_model');
    // O leg fechou sem uma segunda leitura: nada foi enviado, então a leitura
    // que ele já tem é a corrente. As três: antes do update_item, a do leg e a
    // de volta.
    expect(fake.ops.filter((o) => o === 'get_model_list')).toHaveLength(3);
  });
});

/* ========================================================================== */
/*  (2b) #1911 batch-A — the tier NAMES on the wire, and their bands          */
/* ========================================================================== */

describe('publicar — os nomes de tier e de opção (#1911 batch-A)', () => {
  /** The body of the ONE `init_tier_variation` the fake received. */
  function arvoreDoInit(fake: ClienteFake): unknown {
    const corpo = fake.corpos.find((c) => 'model' in c && 'standardise_tier_variation' in c);
    if (corpo === undefined) throw new Error('fixture: nenhum init_tier_variation foi enviado');
    return corpo.standardise_tier_variation;
  }

  /** `get_item_limit` with the tier-NAME band set to `1..max`. */
  function bandasComNomeAte(max: number): unknown {
    return {
      ...BANDAS_DA_LOJA,
      response: {
        ...BANDAS_DA_LOJA.response,
        tier_variation_name_length_limit: { min_limit: 1, max_limit: max, min: null, max: null },
      },
    };
  }

  it("⚠️ PAR: o grupo 'Cor ' com a variante 'Azul ' — gravados assim, sem vínculo — vão ao init_tier_variation como 'Cor' / 'Azul', o que a leitura devolve", async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearGrupo(db, {
      nome: 'Cor ',
      variacoes: [{ id: VARIANTE, nome: 'Azul ' }],
      linksVariacoesShopee: [],
    });
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    expect(plano.problemas).toEqual([]);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(arvoreDoInit(fake)).toEqual([
      {
        variation_id: 0,
        variation_name: 'Cor',
        variation_option_list: [{ variation_option_id: 0, variation_option_name: 'Azul' }],
      },
    ]);
  });

  it('um nome de tier FORA da faixa de get_item_limit é RECUSADO antes do add_item — nada é criado nem escrito', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    // 'Cor' has 3 characters; the band admits 2.
    const fake = clienteFake({ bandas: bandasComNomeAte(2), addItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    expect(plano.problemas).toEqual([
      {
        campo: 'standardise_tier_variation',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
        mensagem:
          'O nome do tier "Cor" tem 3 caracteres, fora da faixa da categoria (1..2) — nunca truncado; encurte o nome em Variações.',
      },
    ]);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
      ShopeePublishBlockedError,
    );
    expect(fake.ops).not.toContain('add_item');
    expect(fake.ops).not.toContain('init_tier_variation');
    expect(db.writes).toEqual([]);
  });

  it('⛔ QUASE-PAR: a MESMA faixa num UPDATE cujo anúncio já tem o tier "Cor" — o nome que a Shopee aceitou não é recusado, e o leg não manda nada', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });
    const fake = clienteFake({ bandas: bandasComNomeAte(2), updateItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    expect(plano.problemas).toEqual([]);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.modelos.acao).toBe('nenhuma');
    expect(fake.ops).toContain('update_item');
    expect(fake.ops).not.toContain('update_tier_variation');
  });

  it('#1911 batch-A (verifier): numa ATUALIZAÇÃO o leg de modelos confere a opção NOVA contra a faixa e a árvore FRESCA — recusada depois do update_item, antes de qualquer escrita de tier; ⛔ QUASE-PAR: a opção que o anúncio JÁ tem (mais longa que a faixa) passa', async () => {
    // The plan withholds the name bands on an update (it holds no live tree),
    // so the model leg is the ONLY check on that path. The live listing holds
    // 'Cor' = ['Azul'] (`modelList`); the option band admits 2 characters.
    function bandasComOpcaoAte(max: number): unknown {
      return {
        ...BANDAS_DA_LOJA,
        response: {
          ...BANDAS_DA_LOJA.response,
          tier_variation_option_length_limit: {
            min_limit: 1,
            max_limit: max,
            min: null,
            max: null,
          },
        },
      };
    }
    async function republicar(nomeDaVariante: string) {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db);
      // No binding: the implicit custom tier, so the option name IS the variante's.
      semearGrupo(db, {
        variacoes: [{ id: VARIANTE, nome: nomeDaVariante }],
        linksVariacoesShopee: [],
      });
      semearLink(db);
      db.seed(`produtos/${FILHO}/variashopee/v-1`, {
        contaVariacaoShopeeOuterRef: REF_CONTA,
        produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
        model_id: MODEL_A,
        tier_index: [0],
        model_status: SHOPEE_MODEL_STATUS.normal,
      });
      const fake = clienteFake({ bandas: bandasComOpcaoAte(2), updateItem: () => ecoDeItem() });
      const { plano } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(true);
      expect(plano.problemas).toEqual([]);
      const desfecho = await aplicarPublicacao(deps(db, fake), plano).then(
        (r) => ({ r, err: null }),
        (err: unknown) => ({ r: null, err }),
      );
      return { fake, ...desfecho };
    }

    const nova = await republicar('Verde');
    expect(nova.err).toBeInstanceOf(ShopeePublishBlockedError);
    expect((nova.err as ShopeePublishBlockedError).problemas).toEqual([
      {
        campo: 'standardise_tier_variation',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
        mensagem:
          'A opção "Verde" do grupo "Cor" tem 5 caracteres, fora da faixa da categoria (1..2) — nunca truncado; encurte o nome em Variações.',
      },
    ]);
    for (const escrita of [
      'update_item',
      'update_tier_variation',
      'init_tier_variation',
      'add_model',
    ]) {
      expect(nova.fake.ops, escrita).not.toContain(escrita);
    }

    const ja = await republicar('Azul');
    expect(ja.err).toBeNull();
    expect(ja.r?.modelos.acao).toBe('nenhuma');
    expect(ja.fake.ops).not.toContain('update_tier_variation');
  });
});

/* ========================================================================== */
/*  (3) sem-fotos                                                             */
/* ========================================================================== */

describe('aplicarPublicacao — sem fotos utilizáveis', () => {
  it('recusa com sem-fotos ANTES de add_item, e zero fotos não é um erro do resolvedor', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake();

    const { plano } = await planejar(db, fake, {}, {}, resolvedorFake([]));
    expect(plano.problemas.map((p) => p.motivo)).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.semFotos);

    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
      ShopeePublishBlockedError,
    );
    expect(fake.ops).not.toContain('add_item');
    expect(db.writes).toEqual([]);
  });
});

/* ========================================================================== */
/*  (4) the C13 one-shot fiscal retry                                         */
/* ========================================================================== */

describe('aplicarPublicacao — a retentativa fiscal C13', () => {
  const OPERACAO_DEPS = { operacaoOuterRef: OPERACAO };
  /** Two NCMs that must never be confused: the family's, and a child's. */
  const NCM_DO_PAI = '61091000';
  const NCM_DO_FILHO = '62034200';
  /** The only form the imposto schemas accept: any other drops the doc. */
  const REF_DO_ESCOPO = 'documents/operacao/op-1';

  function semearImposto(db: FakeDb): void {
    // A operação existe mas o bundle não resolve imposto nenhum: o corpo sai
    // SEM `tax_info`, o que é exatamente o caso em que a retentativa NÃO deve
    // acontecer — os casos abaixo injetam a chave pelo plano.
    db.seed('operacao/op-1', { nome: 'Operação padrão' });
  }

  function planoComTaxInfo(plano: PlanoPublicacao): PlanoPublicacao {
    return {
      ...plano,
      item: {
        ...plano.item,
        criar: { ...plano.item.criar, tax_info: { ncm: '61091000', cest: '2804200' } },
      },
    };
  }

  it('⚠️ o bloco fiscal é resolvido para o produto PAI, nunca para um filho', async () => {
    // `tax_info` é item-level: não existe bloco fiscal por modelo em lugar nenhum
    // do fio. Passar `filhos[0]?.produtoId ?? entrada.produtoId` resolveria a
    // cascata do FILHO — e como o fixture padrão não tem operação nenhuma, nada
    // do que existe hoje notaria. Os dois documentos abaixo DISCORDAM de
    // propósito.
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearImposto(db);
    db.seed(`produtos/${PAI}/imposto/imp-pai`, {
      impostoOpercaoOuterRef: REF_DO_ESCOPO,
      origem: '0',
      NCM: NCM_DO_PAI,
    });
    db.seed(`produtos/${FILHO}/imposto/imp-filho`, {
      impostoOpercaoOuterRef: REF_DO_ESCOPO,
      origem: '0',
      NCM: NCM_DO_FILHO,
    });
    const fake = clienteFake();

    const { plano, contexto } = await planejar(db, fake, OPERACAO_DEPS);

    expect(contexto.imposto.imposto?.NCM).toBe(NCM_DO_PAI);
    expect(db.caminhos).toContain(`produtos/${PAI}/imposto`);
    expect(db.caminhos).not.toContain(`produtos/${FILHO}/imposto`);
    expect(JSON.stringify(plano.item.criar.tax_info ?? {})).not.toContain(NCM_DO_FILHO);
  });

  it('reenvia UMA vez, sem a chave tax_info, e carimba recusado-incompleto', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearImposto(db);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        if (chamadas === 1) throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
        return ecoDeItem();
      },
    });

    const { plano } = await planejar(db, fake, OPERACAO_DEPS);
    const r = await aplicarPublicacao(deps(db, fake, OPERACAO_DEPS), planoComTaxInfo(plano));

    expect(chamadas).toBe(2);
    expect(fake.corpos[0]).toHaveProperty('tax_info');
    // ⚠️ A chave INTEIRA vai fora — nunca um bloco remendado. O bloco BR é
    // tudo-ou-nada, então um parcial é uma segunda recusa.
    expect('tax_info' in (fake.corpos[1] ?? {})).toBe(false);
    expect(r.taxInfoOmitido).toBe('recusado-incompleto');
    expect(patchesDoLink(db)[0]).toMatchObject({ taxInfoOmitido: 'recusado-incompleto' });
    expect(logInteiro()).toContain('tax_info recusado');
  });

  it('o reenvio acontece UMA vez — nunca duas', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearImposto(db);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        // A MESMA recusa nas duas: o limite é a AUSÊNCIA da chave, não um contador.
        throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
      },
    });

    const { plano } = await planejar(db, fake, OPERACAO_DEPS);
    await expect(
      aplicarPublicacao(deps(db, fake, OPERACAO_DEPS), planoComTaxInfo(plano)),
    ).rejects.toBeInstanceOf(ShopeePublishRejectedError);
    expect(chamadas).toBe(2);
  });

  it('⛔ NEAR-MISS: um error_param que NÃO é a frase do bloco BR não reenvia', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearImposto(db);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        throw erroApi('product.error_param', 'Shopee: item_name is too long');
      },
    });

    const { plano } = await planejar(db, fake, OPERACAO_DEPS);
    await expect(
      aplicarPublicacao(deps(db, fake, OPERACAO_DEPS), planoComTaxInfo(plano)),
    ).rejects.toBeInstanceOf(ShopeePublishRejectedError);
    expect(chamadas).toBe(1);
  });

  it('⛔ NEAR-MISS: a frase do bloco BR em um corpo SEM tax_info não reenvia', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        throw erroApi('error_param', `Shopee: ${FRASE_BR}`);
      },
    });

    const { plano } = await planejar(db, fake);
    // O plano NÃO carrega `tax_info` (nenhuma operação configurada).
    expect('tax_info' in plano.item.criar).toBe(false);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
      ShopeePublishRejectedError,
    );
    expect(chamadas).toBe(1);
  });
});

/* ========================================================================== */
/*  (5) O5 — the read-back is the only state source                            */
/* ========================================================================== */

describe('aplicarPublicacao — o item_status vem da LEITURA DE VOLTA', () => {
  it('o eco diz UNLIST e a releitura diz NORMAL: o vínculo grava NORMAL', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({
      // O caso EXATO que a sonda mediu: o eco da escrita traz um status velho.
      addItem: () => ecoDeItem({ item_status: SHOPEE_ITEM_STATUS_WRITABLE.unlist }),
      getItemBaseInfo: () =>
        baseInfo([linhaDeLeitura({ item_status: SHOPEE_ITEM_STATUS.normal, has_model: false })]),
    });

    const { plano } = await planejar(
      db,
      fake,
      {},
      { statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.unlist },
    );
    const r = await aplicarPublicacao(deps(db, fake), plano);

    const patches = patchesDoLink(db);
    expect(patches[1]).toMatchObject({
      item_status: SHOPEE_ITEM_STATUS.normal,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
      deboost: false,
      original_brand_name: 'No Brand',
      falhaPublicacao: null,
    });
    expect(r.itemStatus).toBe(SHOPEE_ITEM_STATUS.normal);
    // Nem o status PEDIDO (UNLIST) nem o eco (UNLIST) decidiram nada.
    expect(plano.statusPedido).toBe(SHOPEE_ITEM_STATUS_WRITABLE.unlist);
  });

  it('a leitura de volta que não acha o item NÃO transforma o publish em 422', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () => {
        throw erroApi(
          'error_item_not_found',
          'Shopee respondeu error_item_not_found',
          '/api/v2/product/get_item_base_info',
        );
      },
    });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.leituraDeVolta).toBe(false);
    expect(r.estadoAnuncio).toBeNull();
    // O write-back #1 aconteceu; o #2 foi PULADO — nada foi inventado.
    expect(patchesDoLink(db)).toHaveLength(1);
    expect(logInteiro()).toContain('leitura de volta não encontrou');
  });

  it('um deboost lido continua ATIVO e viaja para o vínculo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ deboost: true, has_model: false })]),
    });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.deboost).toBe(true);
    expect(r.estadoAnuncio).toBe(ESTADO_ANUNCIO_SHOPEE.ativo);
  });
});

/* ========================================================================== */
/*  (5b) step 19 R-1 — write-back #2 stamps kitNativo = ehKitDe(read-back)      */
/* ========================================================================== */

describe('aplicarPublicacao — kitNativo no write-back #2 (passo 19, R-1)', () => {
  /** The ONE patch write-back #2 wrote (the second write on the link). */
  async function kitNativoGravado(tag: Record<string, unknown> | null): Promise<unknown> {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () =>
        baseInfo([linhaDeLeitura({ has_model: false, ...(tag === null ? {} : { tag }) })]),
    });
    // A row reading `tag.kit: true` sends `lerAnuncioShopee` to the kit page; a
    // component-less one costs no further read.
    Object.assign(fake.client, {
      getKitItemInfo: () => {
        fake.ops.push('get_kit_item_info');
        return Promise.resolve({ product_info: { item_id: ITEM_ID, model_list: [] } });
      },
    });
    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);
    const patches = patchesDoLink(db);
    expect(patches).toHaveLength(2);
    // Write-back #1 claims nothing (the create's `add` carries only the schema
    // default): the request is not a reading of Shopee.
    expect(patches[0]?.kitNativo ?? null).toBeNull();
    return patches[1]?.kitNativo;
  }

  it('(M100) um publish ORDINÁRIO grava kitNativo: false — a leitura diz tag.kit false', async () => {
    expect(await kitNativoGravado({ kit: false })).toBe(false);
  });

  it('PAR: uma leitura SEM tag (anterior a 2024-10-18) também grava false — nunca null', async () => {
    expect(await kitNativoGravado(null)).toBe(false);
  });

  it('⚠️ NEAR-MISS: a MESMA leitura com tag.kit true grava true — o valor vem da leitura, não de uma constante', async () => {
    expect(await kitNativoGravado({ kit: true })).toBe(true);
  });
});

/* ========================================================================== */
/*  (5c) #2015 — the provenance stamp of logistic_info                          */
/* ========================================================================== */

describe('aplicarPublicacao — o carimbo de proveniência da logística (#2015)', () => {
  /** A list the LEGACY app left: `is_free: true` the produto flag (false) never asked for. */
  const LISTA_LEGADA = [{ logistic_id: CANAL, enabled: true, is_free: true }] as const;

  /** The ONE `update_item` / `add_item` body the fake received. */
  function corpoDoItem(fake: ClienteFake): Record<string, unknown> {
    const corpo = fake.corpos.find((c) => 'logistic_info' in c);
    if (corpo === undefined) throw new Error('fixture: nenhum corpo de item foi enviado');
    return corpo;
  }

  it('um UPDATE (merge) de um vínculo LEGADO sem carimbo: a passagem COMPLETA vai, o write-back #1 grava a lista ENVIADA + o carimbo, o #2 a LIDA + o carimbo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { logistic_info: LISTA_LEGADA });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    // Distrusted ⇒ the full pass: is_free from the produto flag (false), never the legacy `true`.
    const enviada = corpoDoItem(fake).logistic_info;
    expect(enviada).toEqual([{ logistic_id: CANAL, enabled: true, is_free: false }]);
    const [wb1, wb2, ...resto] = patchesDoLink(db);
    expect(resto).toEqual([]);
    // Write-back #1: the list AS SENT and the stamp, in the same patch.
    expect(wb1).toMatchObject({ logistic_info: enviada, logisticaGravadaEm: AGORA });
    // Write-back #2: the list AS READ and the stamp, in the same patch.
    expect(wb2?.logisticaGravadaEm).toBe(AGORA);
    expect(wb2?.logistic_info).toEqual([expect.objectContaining({ logistic_id: CANAL })]);
    // The next publish trusts what this one wrote.
    expect(logisticaGravadaPeloErpShopee(db.store[CAMINHO_LINK]?.data ?? null)).toBe(true);
  });

  it('⛔ PAR: o MESMO vínculo JÁ carimbado reenvia a lista gravada (is_free true) — a projeção leva o carimbo até o plano', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { logistic_info: LISTA_LEGADA, logisticaGravadaEm: AGORA - 86_400_000 });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });

    const { plano, contexto } = await planejar(db, fake);
    expect(contexto.link?.logisticaConfiavel).toBe(true);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(corpoDoItem(fake).logistic_info).toEqual([
      { logistic_id: CANAL, enabled: true, is_free: true },
    ]);
    // Re-stamped with THIS run's clock — the stored stamp is never carried.
    expect(patchesDoLink(db)[0]).toMatchObject({ logisticaGravadaEm: AGORA });
  });

  it('um CREATE (add): o write-back #1 cria o vínculo com a lista ENVIADA e o carimbo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(db.writes[0]?.path).toBe(`produtos/${PAI}/prodshopee/auto-1`);
    expect(db.writes[0]?.patch).toMatchObject({
      logistic_info: corpoDoItem(fake).logistic_info,
      logisticaGravadaEm: AGORA,
    });
  });

  it('a leitura de volta que não acha o item (item null) PULA o #2 — e o carimbo do #1 FICA no vínculo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { logistic_info: LISTA_LEGADA });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () => {
        throw erroApi(
          'error_item_not_found',
          'Shopee respondeu error_item_not_found',
          '/api/v2/product/get_item_base_info',
        );
      },
    });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.leituraDeVolta).toBe(false);
    const patches = patchesDoLink(db);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      logistic_info: corpoDoItem(fake).logistic_info,
      logisticaGravadaEm: AGORA,
    });
    expect(db.store[CAMINHO_LINK]?.data).toMatchObject({
      logistic_info: [{ logistic_id: CANAL, enabled: true, is_free: false }],
      logisticaGravadaEm: AGORA,
    });
  });
});

describe('aplicarPublicacao — os write-backs GUARDADOS contra uma edição do ERP (PR1, regra 7)', () => {
  it('uma republicação cuja revisão confere: grava o conteúdo e LIMPA a bandeira pendente', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { edicaoErpRevisao: 2, edicaoErpPendenteEm: AGORA - 1000 });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });

    const { plano } = await planejar(db, fake);
    expect(plano.revisaoDeEdicaoErp).toBe(2);
    await aplicarPublicacao(deps(db, fake), plano);

    const dados = db.store[CAMINHO_LINK]?.data ?? {};
    expect(dados.edicaoErpPendenteEm).toBeNull();
    expect(dados.edicaoErpRevisao).toBe(2);
    expect(dados.logistic_info).toEqual([expect.objectContaining({ logistic_id: CANAL })]);
  });

  it('⛔ uma edição estampada ENTRE o preparar e o write-back #1 sobrevive com o conteúdo, e a bandeira fica posta', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { item_name: 'Camiseta básica branca' });
    const fake = clienteFake({
      updateItem: () => {
        // The operator's edit lands while the update is in flight.
        semearLink(db, {
          item_name: 'EDITADO NO ERP',
          edicaoErpRevisao: 1,
          edicaoErpPendenteEm: AGORA - 5,
        });
        return ecoDeItem();
      },
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });

    const { plano } = await planejar(db, fake);
    expect(plano.revisaoDeEdicaoErp).toBeNull();
    await aplicarPublicacao(deps(db, fake), plano);

    const dados = db.store[CAMINHO_LINK]?.data ?? {};
    expect(dados.item_name).toBe('EDITADO NO ERP');
    expect(dados.edicaoErpPendenteEm).toBe(AGORA);
    // Status keys still landed.
    expect(dados.estadoAnuncio).toBeDefined();
    expect(dados.falhaPublicacao).toBeNull();
  });

  it('o write-back #2 não escreve logistic_info/attributes enquanto há edição pendente', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const listaDoErp = [{ logistic_id: 999, enabled: true, is_free: false }];
    const atributosDoErp = [
      { attribute_id: 77, attribute_value_list: [{ value_id: 0, original_value_name: 'do ERP' }] },
    ];
    semearLink(db, {});
    const fake = clienteFake({
      updateItem: () => {
        semearLink(db, {
          logistic_info: listaDoErp,
          logisticaGravadaEm: AGORA - 9,
          attributes: atributosDoErp,
          edicaoErpRevisao: 1,
          edicaoErpPendenteEm: AGORA - 5,
        });
        return ecoDeItem();
      },
      getItemBaseInfo: () =>
        baseInfo([
          linhaDeLeitura({
            has_model: false,
            attribute_list: [
              {
                attribute_id: 5,
                attribute_value_list: [{ value_id: 51, original_value_name: 'X' }],
              },
            ],
          }),
        ]),
    });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    const dados = db.store[CAMINHO_LINK]?.data ?? {};
    expect(dados.logistic_info).toEqual(listaDoErp);
    expect(dados.logisticaGravadaEm).toBe(AGORA - 9);
    expect(dados.attributes).toEqual(atributosDoErp);
  });

  it('NEAR-MISS: sem edição, o write-back #2 grava os atributos da LEITURA (o que a Shopee guardou), não os do corpo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, {});
    const lidos = [
      { attribute_id: 5, attribute_value_list: [{ value_id: 51, original_value_name: 'X' }] },
    ];
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () =>
        baseInfo([linhaDeLeitura({ has_model: false, attribute_list: lidos })]),
    });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(db.store[CAMINHO_LINK]?.data.attributes).toEqual(lidos);
  });
});

describe('dadosDoWriteBack1 — o carimbo vai na MESMA condição da lista (#2015)', () => {
  type Corpo = Parameters<typeof dadosDoWriteBack1>[1]['corpo'];
  const D = { integracaoId: INTEGRACAO, nowMs: AGORA };
  const ARGS = { itemId: ITEM_ID, etapa: ETAPA_PUBLICACAO.updateItem, taxInfoOmitido: null };
  const LISTA = [{ logistic_id: CANAL, enabled: true, is_free: false }];

  it('um corpo COM a lista grava as DUAS chaves — o carimbo é deps.nowMs, nunca o gravado', () => {
    const dados = dadosDoWriteBack1(
      D,
      { ...ARGS, corpo: { item_id: ITEM_ID, logistic_info: LISTA } as unknown as Corpo },
      { logistic_info: [{ logistic_id: 1 }], logisticaGravadaEm: 1 },
    );

    expect(dados.logistic_info).toBe(LISTA);
    expect(dados.logisticaGravadaEm).toBe(AGORA);
  });

  it('⛔ quase-par: um corpo SEM a lista não grava NENHUMA das duas — enquanto o ultimaPublicacao (incondicional) é gravado', () => {
    const dados = dadosDoWriteBack1(
      D,
      { ...ARGS, corpo: { item_id: ITEM_ID, item_name: 'Camiseta' } as unknown as Corpo },
      {},
    );

    expect(dados).not.toHaveProperty('logistic_info');
    expect(dados).not.toHaveProperty('logisticaGravadaEm');
    // The unconditional neighbour is still written — the stamp is not its sibling.
    expect(dados.ultimaPublicacao).toEqual({
      em: AGORA,
      etapa: ETAPA_PUBLICACAO.updateItem,
      itemId: ITEM_ID,
    });
    expect(dados.item_name).toBe('Camiseta');
  });
});

/* ========================================================================== */
/*  (6) the update body                                                        */
/* ========================================================================== */

describe('aplicarPublicacao — o corpo do update', () => {
  it('update_item nunca carrega item_status, original_price nem seller_stock', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db);
    const fake = clienteFake({ updateItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    const corpo = fake.corpos[0] ?? {};
    expect('item_status' in corpo).toBe(false);
    expect('original_price' in corpo).toBe(false);
    expect('seller_stock' in corpo).toBe(false);
    expect(corpo).toMatchObject({ item_id: ITEM_ID });
  });
});

/* ========================================================================== */
/*  (7) the envelope warning                                                   */
/* ========================================================================== */

describe('aplicarPublicacao — o warning do envelope', () => {
  it('vira avisoShopee, e o log nomeia a ETAPA sem a prosa da Shopee', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const PROSA = 'PROSA-AVISO: o prazo de envio deste anúncio muda em 2026-10-01';
    const fake = clienteFake({ addItem: () => ecoDeItem({}, PROSA) });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.avisoShopee).toBe(PROSA);
    expect(logInteiro()).toContain('respondeu um warning');
    expect(logInteiro()).toContain('add_item');
    // ⚠️ A prosa do provedor chega ao operador pelo RESULTADO, nunca pelo log.
    expect(logInteiro()).not.toContain('PROSA-AVISO');
  });

  it("⛔ NEAR-MISS: 'success' e a string vazia NÃO são avisos", async () => {
    for (const ruido of ['success', '']) {
      const db = new FakeDb();
      semearCatalogo(db);
      const fake = clienteFake({ addItem: () => ecoDeItem({}, ruido) });
      const { plano } = await planejar(db, fake);
      const r = await aplicarPublicacao(deps(db, fake), plano);
      expect(r.avisoShopee).toBeNull();
    }
  });
});

/* ========================================================================== */
/*  (8) the brand cascade (C17)                                                */
/* ========================================================================== */

describe('prepararPublicacao — a cascata de marca', () => {
  it('brand_id 0 sai como No Brand SEM leitura nenhuma', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { brand_id: 0 });
    const fake = clienteFake({ updateItem: () => ecoDeItem() });

    const { plano, contexto } = await planejar(db, fake);
    expect(contexto.marca).toEqual({ brandId: 0, nome: null });
    // ⚠️ Nenhum get_brand_list e — acima de tudo — nenhuma leitura de
    // `brandshopee`, a lista curada da conta: só o `apps/web` a lê (#1911 P9),
    // e a publicação lê o par de marca gravado no vínculo.
    expect(fake.ops).not.toContain('get_brand_list');
    expect(db.caminhos.some((c) => c.includes('brandshopee'))).toBe(false);
    // O nome de wire é do mapeador, e é o único lugar em que a literal existe.
    expect(plano.item.atualizar?.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
  });

  it('o original_brand_name ARMAZENADO vence, e custa zero chamadas', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { brand_id: MARCA_ID, original_brand_name: 'Delfrance' });
    const fake = clienteFake({ updateItem: () => ecoDeItem() });

    const { contexto } = await planejar(db, fake);
    expect(contexto.marca).toEqual({ brandId: MARCA_ID, nome: 'Delfrance' });
    expect(fake.ops).not.toContain('get_brand_list');
  });

  it('sem nome armazenado, pagina get_brand_list com o next_offset da Shopee', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { brand_id: MARCA_ID });
    const offsets: number[] = [];
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getBrandList: (p) => {
        offsets.push(p.offset);
        return p.offset === 0
          ? // ⚠️ `next_offset` NÃO é `offset + page_size` — é o cursor da Shopee.
            { brand_list: [], has_next_page: true, next_offset: 37 }
          : {
              brand_list: [{ brand_id: MARCA_ID, original_brand_name: 'Delfrance' }],
              has_next_page: false,
              next_offset: null,
            };
      },
    });

    const { contexto } = await planejar(db, fake);
    expect(offsets).toEqual([0, 37]);
    expect(contexto.marca).toEqual({ brandId: MARCA_ID, nome: 'Delfrance' });
  });

  it('a paginação é LIMITADA: cinco páginas e o nome fica nulo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, { brand_id: MARCA_ID });
    let paginas = 0;
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getBrandList: () => {
        paginas += 1;
        return { brand_list: [], has_next_page: true, next_offset: paginas * 100 };
      },
    });

    const { contexto } = await planejar(db, fake);
    expect(paginas).toBe(5);
    expect(contexto.marca).toEqual({ brandId: MARCA_ID, nome: null });
    // No UPDATE o bloco `brand` é OMITIDO — omitir não destrói nada, porque
    // `update_item` é campo a campo.
    expect(logInteiro()).toContain('marca não resolvida');
  });
});

/* ========================================================================== */
/*  (9) the failure stamp                                                      */
/* ========================================================================== */

describe('aplicarPublicacao — o carimbo de falha', () => {
  it('uma recusa no leg de modelos carimba falhaPublicacao{etapa} e RELANÇA', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      initTierVariation: () => {
        throw erroApi(
          'product.error_param',
          'Shopee: Model tier_index error',
          '/api/v2/product/init_tier_variation',
        );
      },
    });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishRejectedError',
      etapa: 'init_tier_variation',
      // VERBATIM, prefixo de módulo e tudo: o prefixo diz qual lista de erros ler.
      shopeeCode: 'product.error_param',
    });

    const patches = patchesDoLink(db);
    expect(patches).toHaveLength(2);
    expect(patches[1]).toMatchObject({
      falhaPublicacao: expect.objectContaining({
        em: AGORA,
        etapa: 'init_tier_variation',
        erro: 'product.error_param',
      }),
    });
    // ⚠️ O item_id JÁ está gravado — é isso que torna a próxima publicação um
    // UPDATE que roda o leg de modelos de novo.
    expect(patches[0]).toMatchObject({ item_id: ITEM_ID });
    // E a lista nunca sai vazia ao lado de uma mensagem que conta problemas.
    expect(
      (patches[1]?.falhaPublicacao as { problemas?: unknown[] } | undefined)?.problemas,
    ).toHaveLength(1);
  });

  it('51 variações: a recusa do add_model carimba a etapa DELE, com o item e as 50 primeiras já vinculadas', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const n = 51;
    const filhoDe = (i: number) => `prod-filho-${String(i)}`;
    for (let i = 0; i < n; i += 1) {
      db.seed(`produtos/${filhoDe(i)}`, {
        nome: `Camiseta ${String(i)}`,
        sku: `CAM-${String(i)}`,
        paiId: PAI,
        ordem: i,
        variacoesUid: [varianteFakePath(GRUPO, `v-${String(i)}`)],
        precos: { [TABELA_NORMAL]: { valor: 49.9 } },
        fotos: [],
      });
      db.seed(`produtos/${filhoDe(i)}/estoques/est`, {
        depositoOuterRef: DEPOSITO,
        quantidade: 7,
        quantidadeReservada: 0,
      });
    }
    semearGrupo(db, {
      variacoes: Array.from({ length: n }, (_, i) => ({
        id: `v-${String(i)}`,
        nome: `Cor ${String(i)}`,
      })),
      linksVariacoesShopee: null,
    });
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getModelList: () =>
        modelList(
          Array.from({ length: 50 }, (_, i) =>
            modelo({ model_id: 9000 + i, tier_index: [i], model_sku: `CAM-${String(i)}` }),
          ),
        ),
      addModel: () => {
        throw erroApi(
          'product.error_model_count_over_limit',
          'The count of model is too large. Should be under 20 (50 for TW)',
          '/api/v2/product/add_model',
        );
      },
    });

    const { plano } = await planejar(db, fake);
    expect(plano.problemas).toEqual([]);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishRejectedError',
      etapa: 'add_model',
      itemId: ITEM_ID,
      problemas: [expect.objectContaining({ campo: 'model_list', motivo: 'opcoes-demais' })],
    });

    expect(fake.ops.slice(-3)).toEqual(['init_tier_variation', 'get_model_list', 'add_model']);
    // ⚠️ Nada foi relistado: o anúncio fica UNLIST, e a próxima publicação completa.
    expect(fake.ops).not.toContain('unlist_item');
    const patches = patchesDoLink(db);
    expect(patches[0]).toMatchObject({ item_id: ITEM_ID });
    expect(patches.at(-1)).toMatchObject({
      falhaPublicacao: expect.objectContaining({ etapa: 'add_model' }),
    });
    expect(db.idsEm(`produtos/${filhoDe(49)}/variashopee`)).toHaveLength(1);
    expect(db.idsEm(`produtos/${filhoDe(50)}/variashopee`)).toEqual([]);
  });

  it('uma falha em add_item sem vínculo pré-existente não carimba nada e relança', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({
      addItem: () => {
        throw erroApi('product.error_busi', 'Shopee: this shop cannot create items');
      },
    });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishRejectedError',
      etapa: 'add_item',
    });
    // Um vínculo que não existe não pode ser um fantasma: nada é criado.
    expect(db.writes).toEqual([]);
    expect(logInteiro()).toContain('nada a carimbar');
  });

  it('um ShopeeRateLimitError NÃO vira uma recusa de publicação', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db);
    const { ShopeeRateLimitError } = await import('@delfrance/integrations-shopee');
    const fake = clienteFake({
      updateItem: () => {
        throw new ShopeeRateLimitError('Shopee respondeu error_limit', {
          code: 'error_limit',
          kind: SHOPEE_ERROR_KIND.burst,
          httpStatus: 200,
          path: '/api/v2/product/update_item',
        });
      },
    });

    const { plano } = await planejar(db, fake);
    // A classe original PROPAGA — tem mapeamento HTTP próprio (429) e é um
    // transiente, não uma recusa deste anúncio.
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
      ShopeeRateLimitError,
    );
    // ...e o carimbo ACONTECEU: o operador precisa ver por onde parou.
    expect(patchesDoLink(db)[0]).toMatchObject({
      falhaPublicacao: expect.objectContaining({ etapa: 'update_item', erro: 'error_limit' }),
    });
  });

  /**
   * #2015 (V-WRITERS-10): the failure stamp is a key-scoped MERGE that names
   * neither `logistic_info` nor `logisticaGravadaEm` — so a stamped list stays
   * trusted and an unstamped one stays distrusted. The rate-limited
   * `update_item` makes the stamp the run's ONLY link write.
   */
  async function falhaPorLimiteSobre(extra: Record<string, unknown>): Promise<{
    readonly db: FakeDb;
    readonly semeado: Record<string, unknown>;
  }> {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, {
      logistic_info: [{ logistic_id: CANAL, enabled: true, is_free: true }],
      ...extra,
    });
    const semeado = structuredClone(db.store[CAMINHO_LINK]?.data ?? {});
    const fake = clienteFake({
      updateItem: () => {
        throw new ShopeeRateLimitError('Shopee respondeu error_limit', {
          code: 'error_limit',
          kind: SHOPEE_ERROR_KIND.burst,
          httpStatus: 200,
          path: '/api/v2/product/update_item',
        });
      },
    });
    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
      ShopeeRateLimitError,
    );
    return { db, semeado };
  }

  it('#2015 PAR: num vínculo CARIMBADO o carimbo de falha é UM merge de exatamente {falhaPublicacao, ultimaModificacao} — a lista e o carimbo ficam', async () => {
    const { db, semeado } = await falhaPorLimiteSobre({ logisticaGravadaEm: AGORA - 60_000 });
    const patches = patchesDoLink(db);
    expect(patches).toHaveLength(1);
    const patch = patches[0] ?? {};
    expect(Object.keys(patch).sort()).toEqual(['falhaPublicacao', 'ultimaModificacao']);
    expect(Object.keys((patch.falhaPublicacao ?? {}) as Record<string, unknown>).sort()).toEqual([
      'em',
      'erro',
      'etapa',
      'mensagem',
      'problemas',
    ]);
    expect(db.store[CAMINHO_LINK]?.data).toEqual({
      ...semeado,
      falhaPublicacao: patch.falhaPublicacao,
      ultimaModificacao: AGORA,
    });
    expect(logisticaGravadaPeloErpShopee(db.store[CAMINHO_LINK]?.data ?? null)).toBe(true);
  });

  it('⛔ #2015 QUASE-PAR: o MESMO carimbo de falha num vínculo SEM carimbo não o cunha — continua desconfiado', async () => {
    const { db, semeado } = await falhaPorLimiteSobre({});
    expect(semeado).not.toHaveProperty('logisticaGravadaEm');
    const doc = db.store[CAMINHO_LINK]?.data;
    expect(doc).not.toHaveProperty('logisticaGravadaEm');
    expect(doc?.logistic_info).toEqual(semeado.logistic_info);
    expect(logisticaGravadaPeloErpShopee(doc ?? null)).toBe(false);
  });
});

/* ========================================================================== */
/*  (10) publicadoEm                                                           */
/* ========================================================================== */

describe('aplicarPublicacao — publicadoEm', () => {
  it('é escrito na primeira publicação e NUNCA reescrito', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });
    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);
    expect(patchesDoLink(db)[0]).toMatchObject({ publicadoEm: AGORA, dataCadastro: AGORA });

    const db2 = new FakeDb();
    semearCatalogo(db2);
    semearLink(db2, { publicadoEm: 1_700_000_000_000, dataCadastro: 1_700_000_000_000 });
    const fake2 = clienteFake({ updateItem: () => ecoDeItem() });
    const plan2 = await planejar(db2, fake2);
    await aplicarPublicacao(deps(db2, fake2), plan2.plano);
    const patch = patchesDoLink(db2)[0] ?? {};
    expect('publicadoEm' in patch).toBe(false);
    expect('dataCadastro' in patch).toBe(false);
  });
});

/* ========================================================================== */
/*  (11) relistagem                                                            */
/* ========================================================================== */

describe('aplicarPublicacao — a relistagem', () => {
  it('tenta unlist:false e cai para update_item em error_set_normal_unlisted_item', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      unlistItem: () =>
        ackDeUnlist(false, 'product.error_set_normal_unlisted_item: cannot set normal'),
      updateItem: () => ecoDeItem({ item_status: SHOPEE_ITEM_STATUS.normal }),
    });

    const { plano } = await planejar(db, fake);
    expect(plano.relistagem).toEqual(ORDEM_RELISTAGEM);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.relistagem).toBe('update');
    const corpoDoUpdate = fake.corpos.at(-1) ?? {};
    // ⚠️ A ÚNICA chamada do step 11 que manda `item_status`, e o corpo não leva
    // NADA além dele: um status junto de outros campos é ignorado em silêncio
    // em algumas listagens.
    expect(corpoDoUpdate).toEqual({ item_id: ITEM_ID, item_status: 'NORMAL' });
  });

  it('a ordem das portas é a do PLANO — invertê-la inverte a chamada', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      updateItem: () => ecoDeItem({ item_status: SHOPEE_ITEM_STATUS.normal }),
    });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), {
      ...plano,
      relistagem: ['update', 'unlist'],
    });

    expect(r.relistagem).toBe('update');
    expect(fake.ops).not.toContain('unlist_item');
  });

  it('as DUAS portas recusando ⇒ rejeitado em relistagem, sem terceira tentativa', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    let updates = 0;
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      unlistItem: () => ackDeUnlist(false, 'error_set_normal_unlisted_item'),
      updateItem: () => {
        updates += 1;
        throw erroApi(
          'product.error_set_normal_unlisted_item',
          'Shopee: error_set_normal_unlisted_item',
          '/api/v2/product/update_item',
        );
      },
    });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishRejectedError',
      etapa: 'relistagem',
    });
    expect(updates).toBe(1);
    expect(fake.ops.filter((o) => o === 'unlist_item')).toHaveLength(1);

    // ⚠️ E o carimbo carrega a lista do PRÓPRIO erro, mais o código da Shopee no
    // campo `erro`. `ShopeePublishRejectedError` não é um `ShopeeApiError`, então
    // o classificador respondia `[]` — um carimbo dizendo "1 problema" ao lado de
    // uma lista vazia, e o nome da CLASSE onde deveria estar o código.
    const carimbo = patchesDoLink(db).at(-1)?.falhaPublicacao as Record<string, unknown>;
    expect(carimbo).toMatchObject({
      etapa: 'relistagem',
      erro: 'product.error_set_normal_unlisted_item',
    });
    expect(carimbo.problemas).toHaveLength(1);
  });

  it('uma recusa que NÃO é a de relistagem não tenta a segunda porta', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      unlistItem: () => ackDeUnlist(false, 'product.error_cannt_unlisted_in_promotion'),
    });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      name: 'ShopeePublishRejectedError',
      etapa: 'relistagem',
      shopeeCode: 'error_cannt_unlisted_in_promotion',
    });
    expect(fake.ops).not.toContain('update_item');
  });
});

/* ========================================================================== */
/*  (12) the aviso resolver                                                    */
/* ========================================================================== */

describe('aplicarPublicacao — o aviso de violação', () => {
  it('uma leitura de volta limpa fecha o aviso aberto', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const { avisarAnuncioComViolacao, MOTIVO_AVISO_ANUNCIO } = await import('./avisoAnuncio');
    const { increment } = await import('../testing/fakeDb');
    await avisarAnuncioComViolacao(
      asDb(db),
      {
        integracaoId: INTEGRACAO,
        produtoId: PAI,
        itemId: ITEM_ID,
        motivo: MOTIVO_AVISO_ANUNCIO.violacao,
        violacaoTipo: 'Spam',
        prazoMs: null,
      },
      { increment, nowMs: AGORA - 1000 },
    );

    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });
    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.avisoResolvido).toBe(true);
  });

  it('⛔ NEAR-MISS: violações ARMAZENADAS mantêm o aviso aberto', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearLink(db, {
      violations: [{ violation_type: 'Spam', kind: 'status' }],
    });
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
    });

    const { plano } = await planejar(db, fake);
    const r = await aplicarPublicacao(deps(db, fake), plano);
    expect(r.avisoResolvido).toBe(false);
  });
});

/* ========================================================================== */
/*  (13) publicarAnuncioShopee — the glue                                      */
/* ========================================================================== */

describe('publicarAnuncioShopee', () => {
  it('resolve as fotos ANTES do plano e devolve o resultado inteiro', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });
    const fotos = resolvedorFake();

    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
      entrada(),
    );

    expect(r).not.toBeNull();
    expect(r?.itemId).toBe(ITEM_ID);
    // As fotos entram no corpo: sem ids, `montarAnuncio` recusaria com sem-fotos.
    expect(fake.corpos[0]).toMatchObject({ image: { image_id_list: ['img-1', 'img-2'] } });
    expect(fotos.passes).toEqual([{ cap: null, fotos: 1 }]);
    expect(r?.fotos.enviadas).toBe(2);
    expect(logInteiro()).toContain('publicação de anúncio');
  });

  it('um produto ausente responde null sem tocar a Shopee', async () => {
    const db = new FakeDb();
    const fake = clienteFake();
    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: resolvedorQueRecusa() }),
      entrada(),
    );
    expect(r).toBeNull();
    expect(fake.ops).toEqual([]);
  });
});

/* ========================================================================== */
/*  (14) the tier-1 option images                                              */
/* ========================================================================== */

describe('resolverFotosDaPublicacao — as imagens de opção do tier 1', () => {
  it('sobem com cap 1 e são chaveadas pelo fake path da variante', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db, { fotos: [{ arquivoOuterRef: 'documents/arquivos/arq-filho' }] });
    semearGrupo(db, { permiteFotos: true });
    const fake = clienteFake();
    const fotos = resolvedorFake();

    const contexto = await prepararPublicacao(deps(db, fake), entrada(), fotos.resolvedor);
    const resolvidas = await resolverFotosDaPublicacao(contexto!);

    expect(fotos.passes).toEqual([
      { cap: null, fotos: 1 },
      { cap: 1, fotos: 1 },
    ]);
    expect([...(resolvidas.imagensDeOpcao ?? new Map())]).toEqual([
      [CAMINHO_VARIANTE, 'img-opcao-1'],
    ]);
  });

  it('⛔ NEAR-MISS: uma opção sem foto própria é TUDO-OU-NADA — nenhuma sobe', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    // O filho não tem foto própria, e a regra NÃO herda a primeira do pai.
    semearFilho(db, { fotos: [] });
    semearGrupo(db, { permiteFotos: true });
    const fake = clienteFake();
    const fotos = resolvedorFake();

    const contexto = await prepararPublicacao(deps(db, fake), entrada(), fotos.resolvedor);
    const resolvidas = await resolverFotosDaPublicacao(contexto!);

    expect(resolvidas.imagensDeOpcao).toBeNull();
    // Só a passagem do ITEM rodou: nenhuma opção custou upload.
    expect(fotos.passes).toEqual([{ cap: null, fotos: 1 }]);
  });

  it('permiteFotos false não sobe imagem de opção nenhuma', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db, { fotos: [{ arquivoOuterRef: 'documents/arquivos/arq-filho' }] });
    const fake = clienteFake();
    const fotos = resolvedorFake();

    const contexto = await prepararPublicacao(deps(db, fake), entrada(), fotos.resolvedor);
    const resolvidas = await resolverFotosDaPublicacao(contexto!);

    expect(resolvidas.imagensDeOpcao).toBeNull();
    expect(fotos.passes).toEqual([{ cap: null, fotos: 1 }]);
  });
});

/* ========================================================================== */
/*  (2c) recriar as variações do anúncio                                      */
/* ========================================================================== */

describe('publicar — a atualização que RECRIA as variações', () => {
  const GRUPO_TAMANHO = 'grupo-tamanho';
  const MODEL_NOVO = 2000458999;
  const ESCRITAS = [
    'update_item',
    'unlist_item',
    'init_tier_variation',
    'update_tier_variation',
    'add_model',
    'update_model',
    'update_stock',
  ];

  /** Na Shopee só existe «Cor»; no ERP a variação é «Azul / P»: um tier a mais. */
  function cenario(
    op: { readonly estoque?: number; readonly status?: string; readonly precoShopee?: number } = {},
  ) {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db, {
      variacoesUid: [CAMINHO_VARIANTE, varianteFakePath(GRUPO_TAMANHO, 'var-p')],
    });
    db.seed(`produtos/${FILHO}/estoques/est-filho`, {
      depositoOuterRef: DEPOSITO,
      quantidade: op.estoque ?? 7,
      quantidadeReservada: 0,
    });
    db.seed(`grupoDeVariacoes/${GRUPO_TAMANHO}`, {
      nome: 'Tamanho',
      ordem: 2,
      permiteFotos: false,
      variacoes: [{ id: 'var-p', nome: 'P' }],
      linksVariacoesShopee: [],
    });
    semearLink(db);
    db.seed(`produtos/${FILHO}/variashopee/v-1`, {
      contaVariacaoShopeeOuterRef: REF_CONTA,
      produtoShopeeOuterRef: `documents/${CAMINHO_LINK}`,
      model_id: MODEL_A,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
    });

    // Uma Shopee de mentira com estado: o que cada escrita muda, a leitura mostra.
    const loja = {
      status: op.status ?? SHOPEE_ITEM_STATUS.normal,
      preco: op.precoShopee ?? 49.9,
      recriada: false,
      estoques: [] as unknown[],
      erroDeEstoque: null as Error | null,
      recusaDeEstoque: false,
    };
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getModelList: () =>
        loja.recriada
          ? ({
              tier_variation: [
                { name: 'Cor', option_list: [{ option: 'Azul' }] },
                { name: 'Tamanho', option_list: [{ option: 'P' }] },
              ],
              standardise_tier_variation: null,
              model: [modelo({ model_id: MODEL_NOVO, tier_index: [0, 0] })],
            } as unknown as ShopeeModelList)
          : modelList([
              modelo({
                price_info: [{ original_price: loja.preco, current_price: loja.preco }],
                stock_info_v2: { summary_info: { total_available_stock: 10 } },
              }),
            ]),
      initTierVariation: () => {
        loja.recriada = true;
        return {
          ...ecoDeTier(),
          response: { model: [{ model_id: MODEL_NOVO, tier_index: [0, 0] }] },
        } as unknown as ShopeeTierWriteResponse;
      },
      unlistItem: (body) => {
        const [linha] = body.item_list as { unlist: boolean }[];
        loja.status = linha?.unlist ? SHOPEE_ITEM_STATUS.unlist : SHOPEE_ITEM_STATUS.normal;
        return ackDeUnlist(true);
      },
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ item_status: loja.status })]),
      updateStock: (body) => {
        if (loja.erroDeEstoque !== null) throw loja.erroDeEstoque;
        loja.estoques.push(body);
        return loja.recusaDeEstoque
          ? { failure_list: [{ model_id: MODEL_NOVO, failed_reason: 'locked' }], success_list: [] }
          : { failure_list: [], success_list: [{ model_id: MODEL_NOVO }] };
      },
    });
    return { db, loja, fake };
  }

  type Cenario = ReturnType<typeof cenario>;

  /** Um clique em «Republicar»; `ops` guarda só o que ELE chamou depois do plano. */
  async function republicar(c: Cenario, recriacao?: Partial<AutorizacaoDeRecriacao>) {
    const { plano } = await planejar(c.db, c.fake);
    expect(plano.problemas).toEqual([]);
    c.fake.ops.length = 0;
    const autorizacao = {
      assinatura: null,
      baixarPreco: false,
      limites: { maxAltaPct: null, maxQuedaPct: 50 },
      ...recriacao,
    };
    return aplicarPublicacao(deps(c.db, c.fake, { recriacao: autorizacao }), plano).then(
      (r) => ({ r, err: null }),
      (err: unknown) => ({ r: null, err }),
    );
  }

  async function pedido(c: Cenario, recriacao?: Partial<AutorizacaoDeRecriacao>) {
    const { err } = await republicar(c, recriacao);
    expect(err).toBeInstanceOf(RecriacaoNaoConfirmadaError);
    return err as RecriacaoNaoConfirmadaError;
  }

  function nadaFoiEnviado(c: Cenario): void {
    expect(c.fake.ops.filter((o) => ESCRITAS.includes(o))).toEqual([]);
    expect(c.db.writes).toEqual([]);
  }

  it('sem confirmação nada é enviado nem gravado, e a resposta traz o resumo', async () => {
    const c = cenario();
    const err = await pedido(c);

    expect(err.motivo).toBe('confirmar');
    expect(err.resumo).toEqual({
      assinatura: expect.stringMatching(/^[0-9a-f]{64}$/),
      tiersAntes: ['Cor'],
      tiersDepois: ['Cor', 'Tamanho'],
      pausaDuranteATroca: false,
      maxQuedaPct: 50,
      variacoes: [
        {
          produtoId: FILHO,
          antes: { nome: 'Azul', preco: 49.9, estoque: 10 },
          depois: { nome: 'Azul / P', preco: 49.9, estoque: 7 },
          preco: 'livre',
        },
      ],
    });
    expect(c.fake.ops).toEqual(['get_model_list']);
    nadaFoiEnviado(c);
  });

  it('quem não entrega a dependência (a CLI) também só recebe o resumo', async () => {
    const c = cenario();
    const { plano } = await planejar(c.db, c.fake);
    await expect(aplicarPublicacao(deps(c.db, c.fake), plano)).rejects.toBeInstanceOf(
      RecriacaoNaoConfirmadaError,
    );
    nadaFoiEnviado(c);
  });

  it('confirmada, recria sem pausar e o vínculo passa para o modelo novo', async () => {
    const c = cenario();
    const { assinatura } = (await pedido(c)).resumo;
    const { r, err } = await republicar(c, { assinatura });

    expect(err).toBeNull();
    expect(c.fake.ops).toEqual([
      'get_model_list',
      'update_item',
      'get_model_list',
      'init_tier_variation',
      'get_model_list',
      'get_item_base_info',
      'get_model_list',
    ]);
    expect(r?.chamadasShopee).toBe(c.fake.ops.length);
    expect(r?.modelos).toMatchObject({ acao: 'init', repontados: 1, criados: 0 });
    expect(c.db.store[`produtos/${FILHO}/variashopee/v-1`]?.data).toMatchObject({
      model_id: MODEL_NOVO,
      tier_index: [0, 0],
    });
  });

  it('a Shopee mudou depois do resumo ⇒ pergunta de novo e não envia nada', async () => {
    const c = cenario();
    const { assinatura } = (await pedido(c)).resumo;
    c.loja.preco = 52;

    const err = await pedido(c, { assinatura });
    expect(err.motivo).toBe('mudou');
    expect(err.resumo.assinatura).not.toBe(assinatura);
    nadaFoiEnviado(c);
  });

  it('a Shopee muda ENTRE a conferência e o leg ⇒ o leg pergunta de novo, sem tocar nas variações', async () => {
    const c = cenario();
    const { assinatura } = (await pedido(c)).resumo;
    const { plano } = await planejar(c.db, c.fake);
    c.fake.ops.length = 0;
    const original = c.fake.client.updateItem;
    c.fake.client.updateItem = (body) => {
      c.loja.preco = 60;
      return original(body);
    };
    await expect(
      aplicarPublicacao(
        deps(c.db, c.fake, {
          recriacao: {
            assinatura,
            baixarPreco: false,
            limites: { maxAltaPct: null, maxQuedaPct: 50 },
          },
        }),
        plano,
      ),
    ).rejects.toMatchObject({ motivo: 'mudou' });
    expect(c.fake.ops).toEqual(['get_model_list', 'update_item', 'get_model_list']);
  });

  it('um preço que cai precisa do «Permitir baixar preços»; acima do limite nem com ele', async () => {
    // 49.9 no ERP contra 80 na Shopee: queda de 37,6 %.
    const queda = cenario({ precoShopee: 80 });
    const { resumo } = await pedido(queda);
    expect(resumo.variacoes[0]?.preco).toBe('autorizar');
    const semPermissao = await pedido(queda, { assinatura: resumo.assinatura });
    expect(semPermissao.motivo).toBe('preco-menor');
    nadaFoiEnviado(queda);
    const permitida = await republicar(queda, {
      assinatura: resumo.assinatura,
      baixarPreco: true,
    });
    expect(permitida.err).toBeNull();

    // Contra 100: queda de 50,1 %.
    const demais = cenario({ precoShopee: 100 });
    const { assinatura } = (await pedido(demais)).resumo;
    const err = await pedido(demais, { assinatura, baixarPreco: true });
    expect(err.motivo).toBe('preco-bloqueado');
    nadaFoiEnviado(demais);
  });

  it('variação sem estoque: pausa, recria no mínimo, manda o estoque real e só então reativa', async () => {
    const c = cenario({ estoque: 0 });
    const { resumo } = await pedido(c);
    expect(resumo.pausaDuranteATroca).toBe(true);
    expect(resumo.variacoes[0]?.depois?.estoque).toBe(0);
    c.fake.corpos.length = 0;

    const { r, err } = await republicar(c, { assinatura: resumo.assinatura });
    expect(err).toBeNull();
    expect(c.fake.ops).toEqual([
      'get_model_list',
      'get_item_base_info',
      'update_item',
      'get_model_list',
      'unlist_item',
      'init_tier_variation',
      'get_model_list',
      'update_stock',
      'unlist_item',
      'get_item_base_info',
      'get_model_list',
    ]);
    expect(r?.chamadasShopee).toBe(c.fake.ops.length);
    // Na criação vai o mínimo da loja (2); o número real vai depois.
    const init = c.fake.corpos.find((b) => 'model' in b);
    expect(init?.model).toEqual([expect.objectContaining({ seller_stock: [{ stock: 2 }] })]);
    expect(c.loja.estoques).toEqual([
      { item_id: ITEM_ID, stock_list: [{ model_id: MODEL_NOVO, seller_stock: [{ stock: 0 }] }] },
    ]);
    expect(
      c.fake.corpos
        .filter((b) => 'item_list' in b)
        .map((b) => (b.item_list as { unlist: boolean }[])[0]?.unlist),
    ).toEqual([true, false]);
    expect(c.loja.status).toBe(SHOPEE_ITEM_STATUS.normal);
  });

  it('um anúncio que já estava pausado continua pausado', async () => {
    const c = cenario({ estoque: 0, status: SHOPEE_ITEM_STATUS.unlist });
    const { resumo } = await pedido(c);
    expect(resumo.pausaDuranteATroca).toBe(false);

    const { r, err } = await republicar(c, { assinatura: resumo.assinatura });
    expect(err).toBeNull();
    expect(c.fake.ops).not.toContain('unlist_item');
    expect(c.loja.estoques).toHaveLength(1);
    expect(r?.itemStatus).toBe(SHOPEE_ITEM_STATUS.unlist);
  });

  it.each([
    {
      caso: 'a Shopee recusa o estoque',
      etapa: 'update_stock',
      quebrar: (loja: Cenario['loja']) => {
        loja.recusaDeEstoque = true;
      },
    },
    {
      // Um erro de rede não diz qual chamada caiu: a etapa é a do leg.
      caso: 'a rede cai no estoque',
      etapa: 'get_model_list',
      quebrar: (loja: Cenario['loja']) => {
        loja.erroDeEstoque = new ShopeeNetworkError('caiu no estoque');
      },
    },
  ])('$caso ⇒ o anúncio FICA pausado, e a recusa e o carimbo dizem isso', async (falha) => {
    const c = cenario({ estoque: 0 });
    const { assinatura } = (await pedido(c)).resumo;
    falha.quebrar(c.loja);

    const { err } = await republicar(c, { assinatura });
    expect(err).toBeInstanceOf(ShopeePublishRejectedError);
    const recusa = err as ShopeePublishRejectedError;
    expect(recusa.etapa).toBe(falha.etapa);
    expect(recusa.problemas.at(-1)).toMatchObject({
      motivo: 'anuncio-pausado',
      mensagem: expect.stringContaining('O anúncio ficou PAUSADO'),
    });
    // Pausou uma vez e nunca reativou.
    expect(c.fake.ops.filter((o) => o === 'unlist_item')).toHaveLength(1);
    expect(c.loja.status).toBe(SHOPEE_ITEM_STATUS.unlist);
    const carimbo = patchesDoLink(c.db).at(-1)?.falhaPublicacao as Record<string, unknown>;
    expect(carimbo.etapa).toBe(falha.etapa);
    expect(carimbo.problemas).toEqual(
      expect.arrayContaining([expect.objectContaining({ motivo: 'anuncio-pausado' })]),
    );
  });

  const CAMINHO_UNLIST = '/api/v2/product/unlist_item';
  /** A Shopee recebe a pausa, `aplica` ou não, e a resposta é `erro`. */
  async function pausarCom(erro: Error, aplica: boolean) {
    const c = cenario({ estoque: 0 });
    const { assinatura } = (await pedido(c)).resumo;
    const { unlistItem } = c.fake.client;
    c.fake.client.unlistItem = async (corpo) => {
      if (aplica) await unlistItem(corpo);
      throw erro;
    };
    const { err } = await republicar(c, { assinatura });
    expect(c.fake.ops).not.toContain('init_tier_variation');
    expect(c.loja.recriada).toBe(false);
    const carimbo = patchesDoLink(c.db).at(-1)?.falhaPublicacao as
      | { problemas?: { motivo: string; mensagem: string }[] }
      | undefined;
    return { c, err, carimbo: carimbo?.problemas ?? [] };
  }

  it.each([
    ['a rede cai', new ShopeeNetworkError('caiu na pausa')],
    [
      'a borda responde',
      new ShopeeHttpError('bad gateway', { httpStatus: 502, path: CAMINHO_UNLIST }),
    ],
    [
      'o corpo não se lê',
      new ShopeeSchemaError('ilegível', { httpStatus: 200, path: CAMINHO_UNLIST }),
    ],
    [
      'o servidor da Shopee falha',
      new ShopeeApiError('Something wrong. Please try later.', {
        code: 'product.error_server',
        kind: SHOPEE_ERROR_KIND.transient,
        httpStatus: 200,
        path: CAMINHO_UNLIST,
      }),
    ],
  ])(
    'a pausa sem resposta (%s) ⇒ a recusa e o carimbo dizem que PODE ter pausado',
    async (_, e) => {
      const { c, err, carimbo } = await pausarCom(e, true);
      expect(c.loja.status).toBe(SHOPEE_ITEM_STATUS.unlist);
      expect(err).toBeInstanceOf(ShopeePublishRejectedError);
      const aviso = {
        motivo: 'anuncio-pausado',
        mensagem: expect.stringContaining('PODE ter ficado pausado'),
      };
      expect((err as ShopeePublishRejectedError).problemas.at(-1)).toMatchObject(aviso);
      expect(carimbo.at(-1)).toMatchObject(aviso);
    },
  );

  it.each([
    ['uma recusa da Shopee', erroApi('product.error_cannt_unlisted_in_promotion')],
    [
      'o limite de chamadas',
      new ShopeeRateLimitError('Shopee respondeu error_limit', {
        code: 'error_limit',
        kind: SHOPEE_ERROR_KIND.daily,
        httpStatus: 200,
        path: CAMINHO_UNLIST,
      }),
    ],
    ['a nossa configuração', new ShopeeConfigError('host inválido')],
  ])('⛔ quase-par: %s não pausou nada, e ninguém diz que pausou', async (_, e) => {
    const { err, carimbo } = await pausarCom(e, false);
    expect(err).toBeInstanceOf(Error);
    const problemas = err instanceof ShopeePublishRejectedError ? err.problemas : [];
    for (const lista of [problemas, carimbo]) {
      expect(lista.map((p) => p.motivo)).not.toContain('anuncio-pausado');
    }
  });

  describe('a Shopee responde o estoque com erro E a lista por variação', () => {
    const parcial = (code: string, response: unknown) =>
      new ShopeeApiPartialError(`Shopee respondeu ${code} — please check failure_list`, {
        code,
        kind: SHOPEE_ERROR_KIND.other,
        httpStatus: 200,
        path: '/api/v2/product/update_stock',
        parsed: { request_id: 'r', error: code, message: 'please check failure_list', response },
      });
    const TRAVADA = {
      failure_list: [{ model_id: MODEL_NOVO, failed_reason: 'stock locked by promotion' }],
      success_list: [],
    };
    async function falharCom(erro: Error) {
      const c = cenario({ estoque: 0 });
      const { assinatura } = (await pedido(c)).resumo;
      c.loja.erroDeEstoque = erro;
      const { err } = await republicar(c, { assinatura });
      expect(err).toBeInstanceOf(ShopeePublishRejectedError);
      expect(c.loja.status).toBe(SHOPEE_ITEM_STATUS.unlist);
      const recusa = err as ShopeePublishRejectedError;
      expect(recusa.problemas.at(-1)).toMatchObject({ motivo: 'anuncio-pausado' });
      return recusa;
    }

    it('o operador lê a variação e o motivo', async () => {
      const code = 'product.error_busi_update_stock_failed';
      const recusa = await falharCom(parcial(code, TRAVADA));
      expect(recusa).toMatchObject({ etapa: 'update_stock', shopeeCode: code });
      expect(recusa.problemas[0]).toMatchObject({ campo: 'seller_stock' });
      expect(recusa.problemas[0]?.mensagem).toContain(String(MODEL_NOVO));
      expect(recusa.problemas[0]?.mensagem).toContain('stock locked by promotion');
    });

    it.each([
      // O transporte monta a mesma classe para QUALQUER recusa cujo corpo se lê.
      ['outro código', parcial('product.error_holiday_mode_change_stock', TRAVADA)],
      ['um corpo ilegível', parcial('error_busi_update_stock_failed', 'nada')],
      [
        'nenhuma variação recusada',
        parcial('error_busi_update_stock_failed', {
          failure_list: [],
          success_list: [{ model_id: MODEL_NOVO }],
        }),
      ],
    ])('⛔ quase-par: %s ⇒ a recusa da Shopee segue como veio', async (_, e) => {
      const recusa = await falharCom(e);
      expect(recusa.shopeeCode).toBe(e.code);
      expect(recusa.problemas.map((p) => p.campo)).not.toContain('seller_stock');
      expect(recusa.problemas[0]?.mensagem).toContain('please check failure_list');
    });
  });

  it('a Shopee não pausa ⇒ as variações antigas ficam, e a recusa não diz que pausou', async () => {
    const c = cenario({ estoque: 0 });
    const { assinatura } = (await pedido(c)).resumo;
    c.fake.client.unlistItem = () => {
      c.fake.ops.push('unlist_item');
      return Promise.resolve(ackDeUnlist(false, 'in promotion'));
    };

    const { err } = await republicar(c, { assinatura });
    expect(err).toMatchObject({ etapa: 'pausa' });
    expect((err as ShopeePublishRejectedError).problemas).toEqual([
      expect.objectContaining({ mensagem: expect.stringContaining('in promotion') }),
    ]);
    expect(c.fake.ops).not.toContain('init_tier_variation');
    expect(c.loja.recriada).toBe(false);
  });

  it('⛔ quase-par: sem recriar nada, uma variação sem estoque não recusa mais — nenhum estoque é enviado', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/estoques/est-filho`, {
      depositoOuterRef: DEPOSITO,
      quantidade: 0,
      quantidadeReservada: 0,
    });
    const fake = clienteFake({ updateItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    expect(plano.problemas).toEqual([]);
    const r = await aplicarPublicacao(deps(db, fake), plano);
    expect(r.modelos.acao).toBe('nenhuma');
    expect(fake.ops).toContain('update_item');
    expect(fake.ops).not.toContain('unlist_item');
  });

  it('⛔ quase-par: ACRESCENTAR uma variação sem estoque a um anúncio à venda continua recusado, antes de tudo', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearFilho(db);
    semearLink(db);
    db.seed(`produtos/${FILHO}/estoques/est-filho`, {
      depositoOuterRef: DEPOSITO,
      quantidade: 0,
      quantidadeReservada: 0,
    });
    const fake = clienteFake({ updateItem: () => ecoDeItem(), getModelList: () => modelList([]) });

    const { plano } = await planejar(db, fake);
    await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toMatchObject({
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.estoqueAbaixoDoMinimo,
    });
    expect(fake.ops).not.toContain('update_item');
    expect(fake.ops).not.toContain('init_tier_variation');
  });
});

/* ========================================================================== */
/*  (15) o preço do FILHO passa por precoDaTabela — passo 13 (#1521), M16/M17  */
/* ========================================================================== */

describe('publicar — o preço do filho é lido por precoDaTabela', () => {
  /** The body of the ONE `init_tier_variation` the fake received. */
  function modelosDoInit(fake: ClienteFake): unknown {
    const corpo = fake.corpos.find((c) => 'model' in c && 'standardise_tier_variation' in c);
    if (corpo === undefined) throw new Error('fixture: nenhum init_tier_variation foi enviado');
    return corpo.model;
  }

  function corpoDoAddItem(fake: ClienteFake): Record<string, unknown> {
    const corpo = fake.corpos.find((c) => 'item_name' in c);
    if (corpo === undefined) throw new Error('fixture: nenhum add_item foi enviado');
    return corpo;
  }

  /**
   * A live listing that has NO models yet (published without variations, the
   * produto gained a child since): the update's FRESH reading is empty, so the
   * leg answers `init` and the child's price rides `init_tier_variation`. Every
   * later reading is the model the init just minted.
   *
   * ⚠️ That is the path where a child priced `0` really REACHED the wire before
   * step 13: an update carries no item-level price refusal (they are CREATE-only),
   * so nothing but the tier mapper's `filho-sem-preco` stands in the way.
   */
  function leituraVaziaPrimeiro(): (p: { itemId: number }) => ShopeeModelList {
    let chamadas = 0;
    return () => {
      chamadas += 1;
      // Two readings before the first model write: the publish's and the leg's.
      return chamadas <= 2 ? modelList([]) : modelList();
    };
  }

  /**
   * ⚠️ D-9: the parent here does NOT propagate (`propagatePriceToChildren:
   * false`). These cases are about the CHILD's OWN price going through
   * `precoDaTabela`; under a propagating parent (an absent flag propagates) the
   * child's map is never read and they would test the parent's 49.9 instead.
   */
  const PAI_SEM_PROPAGACAO = { propagatePriceToChildren: false } as const;

  function semearUpdateComFilhoNovo(db: FakeDb, valor: number): void {
    semearCatalogo(db, PAI_SEM_PROPAGACAO);
    semearFilho(db, { precos: { [TABELA_NORMAL]: { valor } } });
    semearLink(db);
  }

  it('PAR: um filho a 10.567 chega ao init_tier_variation como 10.57 — e o descartável do add_item também', async () => {
    const db = new FakeDb();
    semearCatalogo(db, PAI_SEM_PROPAGACAO);
    semearFilho(db, { precos: { [TABELA_NORMAL]: { valor: 10.567 } } });
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    const { plano, contexto } = await planejar(db, fake);
    expect(contexto.filhos[0]?.preco).toBe(10.57);
    expect(plano.problemas).toEqual([]);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 10.57 })]);
    expect(corpoDoAddItem(fake).original_price).toBe(10.57);
  });

  it('⚠️ NEAR-MISS: um filho a 10.5 já está no centavo e chega intacto', async () => {
    const db = new FakeDb();
    semearCatalogo(db, PAI_SEM_PROPAGACAO);
    semearFilho(db, { precos: { [TABELA_NORMAL]: { valor: 10.5 } } });
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    const { plano } = await planejar(db, fake);
    await aplicarPublicacao(deps(db, fake), plano);

    expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 10.5 })]);
  });

  it('⚠️ um filho a 0 (ou 0.004, ou negativo) agora é RECUSADO com filho-sem-preco — antes ia ao fio como original_price no init_tier_variation', async () => {
    for (const valor of [0, 0.004, -5]) {
      const db = new FakeDb();
      semearUpdateComFilhoNovo(db, valor);
      const fake = clienteFake({
        updateItem: () => ecoDeItem(),
        getModelList: leituraVaziaPrimeiro(),
      });

      const { plano, contexto } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(true);
      expect(contexto.filhos[0]?.preco).toBeNull();
      // O MAPEADOR DE TIERS recusa (`campo: 'model'`) — num update não há recusa
      // de preço no nível do item, então sem ela o 0 era enviado.
      expect(plano.problemas).toEqual([
        expect.objectContaining({
          campo: 'model',
          motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
        }),
      ]);

      await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
        ShopeePublishBlockedError,
      );
      expect(fake.ops).not.toContain('update_item');
      expect(fake.ops).not.toContain('init_tier_variation');
      expect(db.writes).toEqual([]);
    }
  });

  it('⚠️ NEAR-MISS: o MESMO filho a 0.01 é ENVIADO — um centavo é preço', async () => {
    const db = new FakeDb();
    semearUpdateComFilhoNovo(db, 0.01);
    const fake = clienteFake({
      updateItem: () => ecoDeItem(),
      getModelList: leituraVaziaPrimeiro(),
    });

    const { plano, contexto } = await planejar(db, fake);
    expect(contexto.filhos[0]?.preco).toBe(0.01);
    expect(plano.problemas).toEqual([]);
    const r = await aplicarPublicacao(deps(db, fake), plano);

    expect(r.modelos.acao).toBe('init');
    expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 0.01 })]);
  });

  /* ------------------------------------------------------------------------ */
  /*  D-9: o preço do filho segue o PAI que propaga — a regra do Mercado Livre */
  /* ------------------------------------------------------------------------ */

  describe('D-9 — um pai que propaga dá o preço aos filhos (precoDoFilhoNaTabela)', () => {
    /**
     * A child with NO price of its own: one created after the parent's last price
     * edit, or step 9's import (it writes the parent's `precos` only). The produto
     * trigger copies the parent's map into the children only when the PARENT's
     * prices change, so this child is real under a propagating parent.
     */
    const SEM_PRECO_PROPRIO = { precos: {} } as const;

    it('PAR (UPDATE): pai que propaga, com preço, e um filho SEM preço próprio ⇒ nenhum filho-sem-preco, e o original_price do modelo é o do PAI', async () => {
      const db = new FakeDb();
      // Sem o campo `propagatePriceToChildren`: um documento anterior ao campo PROPAGA.
      semearCatalogo(db);
      semearFilho(db, SEM_PRECO_PROPRIO);
      semearLink(db);
      const fake = clienteFake({
        updateItem: () => ecoDeItem(),
        getModelList: leituraVaziaPrimeiro(),
      });

      const { plano, contexto } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(true);
      expect(contexto.filhos[0]?.preco).toBe(49.9);
      expect(plano.problemas).toEqual([]);
      const r = await aplicarPublicacao(deps(db, fake), plano);

      expect(r.modelos.acao).toBe('init');
      expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 49.9 })]);
    });

    it('PAR (CREATE): o MESMO par ⇒ o init_tier_variation E o descartável do add_item levam o preço do PAI', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db, SEM_PRECO_PROPRIO);
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const { plano, contexto } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(false);
      expect(contexto.filhos[0]?.preco).toBe(49.9);
      expect(plano.problemas).toEqual([]);
      await aplicarPublicacao(deps(db, fake), plano);

      expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 49.9 })]);
      expect(corpoDoAddItem(fake).original_price).toBe(49.9);
    });

    it('⛔ NEAR-MISS: a MESMA família com propagatePriceToChildren false ⇒ filho-sem-preco, no UPDATE também, e nada é escrito nem enviado', async () => {
      for (const comVinculo of [false, true]) {
        const db = new FakeDb();
        semearCatalogo(db, PAI_SEM_PROPAGACAO);
        semearFilho(db, SEM_PRECO_PROPRIO);
        if (comVinculo) semearLink(db);
        const fake = clienteFake({
          addItem: () => ecoDeItem(),
          updateItem: () => ecoDeItem(),
          getModelList: leituraVaziaPrimeiro(),
        });

        const { plano, contexto } = await planejar(db, fake);
        expect(plano.ehAtualizacao).toBe(comVinculo);
        // O pai tem 49.9 e NÃO é lido: sem propagação o preço é o do filho, e ele não tem.
        expect(contexto.filhos[0]?.preco).toBeNull();
        expect(plano.problemas).toContainEqual(
          expect.objectContaining({
            campo: 'model',
            motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
          }),
        );

        await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
          ShopeePublishBlockedError,
        );
        expect(fake.ops).not.toContain('add_item');
        expect(fake.ops).not.toContain('update_item');
        expect(fake.ops).not.toContain('init_tier_variation');
        expect(db.writes).toEqual([]);
      }
    });

    it('PAR: pai que propaga (49.9) + um filho com preço DIFERENTE (10.5) ⇒ o preço do PAI chega ao corpo — o mapa do filho está velho, não é um override', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db, { precos: { [TABELA_NORMAL]: { valor: 10.5 } } });
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const { plano, contexto } = await planejar(db, fake);
      expect(contexto.filhos[0]?.preco).toBe(49.9);
      expect(plano.problemas).toEqual([]);
      await aplicarPublicacao(deps(db, fake), plano);

      expect(modelosDoInit(fake)).toEqual([expect.objectContaining({ original_price: 49.9 })]);
      expect(corpoDoAddItem(fake).original_price).toBe(49.9);
    });

    it('⛔ NEAR-MISS: o propagatePriceToChildren do FILHO nunca é lido — false nele, com o pai propagando, ainda dá o preço do PAI', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db, {
        propagatePriceToChildren: false,
        precos: { [TABELA_NORMAL]: { valor: 10.5 } },
      });
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const { contexto } = await planejar(db, fake);
      expect(contexto.filhos[0]?.preco).toBe(49.9);
    });

    it('⚠️ o gêmeo do "filho a 0": um pai que PROPAGA a 0.004 (e o filho a 49.9) ⇒ ainda filho-sem-preco — o arredondamento vale no braço do pai, e o filho não é fallback', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { precos: { [TABELA_NORMAL]: { valor: 0.004 } } });
      semearFilho(db); // o filho TEM 49.9 próprio — e não é lido
      semearLink(db);
      const fake = clienteFake({
        updateItem: () => ecoDeItem(),
        getModelList: leituraVaziaPrimeiro(),
      });

      const { plano, contexto } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(true);
      expect(contexto.filhos[0]?.preco).toBeNull();
      expect(plano.problemas).toEqual([
        expect.objectContaining({
          campo: 'model',
          motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
        }),
      ]);

      await expect(aplicarPublicacao(deps(db, fake), plano)).rejects.toBeInstanceOf(
        ShopeePublishBlockedError,
      );
      expect(fake.ops).not.toContain('update_item');
      expect(fake.ops).not.toContain('init_tier_variation');
      expect(db.writes).toEqual([]);
    });
  });

  /* ------------------------------------------------------------------------ */
  /*  D-9: o TEXTO do filho-sem-preco nomeia quem tem o preço                  */
  /* ------------------------------------------------------------------------ */

  describe('D-9 — o texto do filho-sem-preco nomeia quem tem o preço (o motivo não muda)', () => {
    // Sob propagação a web RECUSA editar o preço de uma variação, então o texto
    // que mandava o operador ao preço do filho o mandava a um campo que ele não
    // pode editar. O remédio é o preço do PAI, ou desligar a propagação.
    const TEXTO_PAI_NO_ITEM =
      'o produto pai propaga o preço para as variações e não tem preço na tabela normal — ' +
      'defina o preço do pai ou desligue a propagação';
    const TEXTO_PAI_NO_TIER =
      `A variação ${FILHO} não tem preço: o produto pai propaga o preço para as variações e ` +
      'não tem preço na tabela normal — defina o preço do pai ou desligue a propagação.';
    const TEXTO_FILHO_NO_ITEM =
      'o primeiro filho não tem preço na tabela normal — é dele que sai o preço descartável do item';
    const TEXTO_FILHO_NO_TIER = `A variação ${FILHO} não tem preço e a Shopee exige um original_price por modelo.`;

    /** Every `filho-sem-preco` of the plan, as `[campo, mensagem]`. */
    function recusasDePreco(problemas: PlanoPublicacao['problemas']): [string | null, string][] {
      return problemas
        .filter((p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco)
        .map((p) => [p.campo, p.mensagem]);
    }

    /** Pai que PROPAGA (flag ausente) SEM preço; o filho tem 49.9 próprio, que não é lido. */
    const PAI_PROPAGA_SEM_PRECO = { pai: { precos: {} }, filho: {} };
    /** Pai que NÃO propaga (com 49.9, que não é lido); o filho não tem preço próprio. */
    const PAI_NAO_PROPAGA = { pai: { propagatePriceToChildren: false }, filho: { precos: {} } };

    async function planoDe(
      familia: { readonly pai: Record<string, unknown>; readonly filho: Record<string, unknown> },
      comVinculo: boolean,
    ) {
      const db = new FakeDb();
      semearCatalogo(db, familia.pai);
      semearFilho(db, familia.filho);
      if (comVinculo) semearLink(db);
      const fake = clienteFake({
        addItem: () => ecoDeItem(),
        updateItem: () => ecoDeItem(),
        getModelList: leituraVaziaPrimeiro(),
      });
      const { plano, contexto } = await planejar(db, fake);
      expect(plano.ehAtualizacao).toBe(comVinculo);
      expect(contexto.filhos[0]?.preco).toBeNull();
      return plano;
    }

    it('⚠️ PAR (CREATE): pai que PROPAGA sem preço na tabela normal ⇒ as DUAS recusas (a do item e a do tier) nomeiam o PAI e o remédio', async () => {
      const plano = await planoDe(PAI_PROPAGA_SEM_PRECO, false);
      expect(recusasDePreco(plano.problemas)).toEqual([
        ['original_price', TEXTO_PAI_NO_ITEM],
        ['model', TEXTO_PAI_NO_TIER],
      ]);
    });

    it('⚠️ PAR (UPDATE): o MESMO pai sem preço, anúncio já publicado ⇒ a recusa do tier nomeia o PAI', async () => {
      const plano = await planoDe(PAI_PROPAGA_SEM_PRECO, true);
      expect(recusasDePreco(plano.problemas)).toEqual([['model', TEXTO_PAI_NO_TIER]]);
    });

    it('⛔ QUASE-IGUAL (CREATE e UPDATE): pai que NÃO propaga + filho sem preço próprio ⇒ os textos de sempre, que nomeiam o FILHO — mesmo motivo', async () => {
      const criar = await planoDe(PAI_NAO_PROPAGA, false);
      expect(recusasDePreco(criar.problemas)).toEqual([
        ['original_price', TEXTO_FILHO_NO_ITEM],
        ['model', TEXTO_FILHO_NO_TIER],
      ]);
      const atualizar = await planoDe(PAI_NAO_PROPAGA, true);
      expect(recusasDePreco(atualizar.problemas)).toEqual([['model', TEXTO_FILHO_NO_TIER]]);
    });
  });
});

/* ========================================================================== */
/*  (14) size_chart_info — passo 18 (#1526), §2.7 + A.1                        */
/* ========================================================================== */

describe('publicar — size_chart_info (passo 18)', () => {
  const TABELA = 'tab-1';
  const REF_TABELA = `documents/tabMedi/${TABELA}`;
  /** Shopee's own doc-sample template id — never a real shop's. */
  const MODELO = 700_024_641;
  const OUTRA_CATEGORIA = CATEGORIA + 1;
  const ARQ_TABELA = 'arq-tabela-1';
  const ARQ_TABELA_2 = 'arq-tabela-2';
  const IMG_TABELA = 'img-tabela-1';
  const URL_LIDA = 'https://cf.shopee.invalido/file/sentinela-tabela';
  const FRASE_ID_INEXISTENTE = 'Size chart id not exist in this shop';
  const FRASE_VALIDADOR = 'Upload failed, please upload a more standard size chart image.';

  function entradaDaTabela(categoryId: number, sizeChartId = MODELO) {
    return { categoryId, size_chart_id: sizeChartId, name: 'Camisetas' };
  }

  /**
   * The tabela as the CORPUS carries it: another conta's per-key `null` and a
   * garbage ML map beside THIS conta's list (M77 — neither may cost a read),
   * plus two photos, so "the FIRST one" is a claim with a near-miss.
   */
  function semearTabela(db: FakeDb, entradas: readonly unknown[]): void {
    db.seed(`tabMedi/${TABELA}`, {
      nome: 'Camisetas',
      tabelasMedidasShopee: { 'int-2': null, [INTEGRACAO]: entradas },
      tabelasDeMedidasMercadoLivre: 'lixo-do-corpus',
      fotos: [
        { arquivoOuterRef: `documents/arquivos/${ARQ_TABELA}` },
        { arquivoOuterRef: `documents/arquivos/${ARQ_TABELA_2}` },
      ],
    });
  }

  function semearProdutoComTabela(db: FakeDb, over: Record<string, unknown> = {}): void {
    semearCatalogo(db, { tabelaDeMedidasModaUid: REF_TABELA, ...over });
  }

  interface PassagemDaFoto {
    readonly cap: number | null;
    readonly arquivos: readonly string[];
  }

  /**
   * The photo double, recording WHICH photos each pass asked for. The item pass
   * answers two ids; a pass over the tabela's photo answers {@link IMG_TABELA},
   * or a skipped picture when `falharTabela`.
   */
  function resolvedorDaTabela(
    op: {
      readonly falharTabela?: boolean;
      /** Why the tabela's photo failed — default: Shopee refused the upload. */
      readonly motivoDaFalha?: MotivoFotoPublicacao;
    } = {},
  ) {
    const passes: PassagemDaFoto[] = [];
    const resolvedor: ResolvedorDeImagensShopee = {
      resolver: (fotos, opcoes) => {
        const arquivos = fotos.map((f) => f.arquivoOuterRef);
        passes.push({ cap: opcoes?.cap ?? null, arquivos });
        const daTabela = arquivos.some((a) => a.includes('arq-tabela'));
        const falhou = daTabela && op.falharTabela === true;
        const ids = falhou ? [] : daTabela ? [IMG_TABELA] : ['img-1', 'img-2'];
        const resultado: ResultadoFotosPublicacao = {
          imageIds: ids,
          reutilizadas: 0,
          enviadas: ids.length,
          falhas: falhou
            ? [
                {
                  arquivoId: ARQ_TABELA,
                  motivo: op.motivoDaFalha ?? MOTIVO_FOTO_PUBLICACAO.uploadRecusado,
                  mensagem: 'upload recusado por índice: error_image_size',
                },
              ]
            : [],
          consideradas: fotos.length,
          descartadasPeloLimite: 0,
        };
        return Promise.resolve(resultado);
      },
      resumo: () => ({
        consideradas: 1,
        reutilizadas: 0,
        enviadas: 2,
        falhas: 0,
        descartadasPeloLimite: 0,
      }),
    };
    const daTabela = (): PassagemDaFoto[] =>
      passes.filter((p) => p.arquivos.some((a) => a.includes('arq-tabela')));
    return { resolvedor, passes, daTabela };
  }

  /** The category's `size_chart_limit`, answered by `get_item_limit`. */
  function comLimiteDeTabela(
    fake: ClienteFake,
    limite: {
      size_chart_mandatory: boolean | null;
      support_image_size_chart: boolean | null;
      support_template_size_chart: boolean | null;
    },
  ): void {
    Object.assign(fake.client, {
      getItemLimit: () => {
        fake.ops.push('get_item_limit');
        return Promise.resolve({
          ...BANDAS_DA_LOJA,
          response: { ...BANDAS_DA_LOJA.response, size_chart_limit: limite },
        });
      },
    });
  }

  /** The refusal exactly as the package's transport builds it from an envelope. */
  function erroDaTabela(code: string, frase: string, path = '/api/v2/product/add_item') {
    return shopeeErrorFromEnvelope(
      { error: code, message: frase, request_id: null, warning: null },
      { path, httpStatus: 200, surface: SHOPEE_SURFACE.business },
    );
  }

  function leiturasDaTabela(db: FakeDb): readonly string[] {
    return db.opLog.filter((o) => o.path.startsWith('tabMedi/')).map((o) => o.path);
  }

  it('M76: um produto SEM ref não lê tabMedi nenhum; COM ref, UMA leitura — e nenhuma escrita', async () => {
    const semRef = new FakeDb();
    semearCatalogo(semRef);
    semearTabela(semRef, [entradaDaTabela(CATEGORIA)]);
    const ctx = await prepararPublicacao(
      deps(semRef, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );
    expect(ctx?.tabelaDeMedidas).toEqual({ tipo: 'produto-sem-tabela' });
    expect(leiturasDaTabela(semRef)).toEqual([]);

    const comRef = new FakeDb();
    semearProdutoComTabela(comRef);
    semearTabela(comRef, [entradaDaTabela(CATEGORIA)]);
    const lido = await prepararPublicacao(
      deps(comRef, clienteFake()),
      entrada(),
      // ⚠️ preparar NUNCA sobe a foto da tabela: o resolvedor lança.
      resolvedorQueRecusa(),
    );
    expect(lido?.tabelaDeMedidas.tipo).toBe('lida');
    expect(leiturasDaTabela(comRef)).toEqual([`tabMedi/${TABELA}`]);
    expect(comRef.writes).toEqual([]);
  });

  it('M-A1: o modelo casa e a tabela TEM fotos ⇒ ZERO envios da foto, e o add_item leva só { size_chart_id }', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(CATEGORIA)]);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () =>
        baseInfo([linhaDeLeitura({ size_chart_id: MODELO, size_chart: URL_LIDA })]),
    });
    const fotos = resolvedorDaTabela();

    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
      entrada(),
    );

    expect(fotos.daTabela()).toEqual([]);
    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(r?.tabelaDeMedidas).toEqual({
      sizeChartId: MODELO,
      fonte: 'modelo',
      motivo: null,
      fotoOmitida: null,
      avisoObrigatoria: false,
      // A releitura ecoa o id CRU; a URL vira só PRESENÇA.
      lidaDeVolta: MODELO,
      fotoLidaDeVolta: true,
    });
    // A linha de log leva a decisão e o eco — por NOME, nunca a URL.
    const linha = infos.find((args) => args[0] === '[shopee/anuncios] publicação de anúncio');
    expect(linha?.[1]).toMatchObject({
      tabelaDeMedidas: {
        fonte: 'modelo',
        sizeChartId: MODELO,
        lidaDeVolta: MODELO,
        fotoLidaDeVolta: true,
      },
    });
    expect(logInteiro()).not.toContain(URL_LIDA);
  });

  it('M-A2/M-A3: sem modelo ⇒ UM resolver([fotos[0]], { cap: 1 }) — a PRIMEIRA foto, nunca a segunda', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(OUTRA_CATEGORIA)]);
    const fake = clienteFake({ addItem: () => ecoDeItem() });
    const fotos = resolvedorDaTabela();

    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
      entrada(),
    );

    expect(fotos.daTabela()).toEqual([{ cap: 1, arquivos: [`documents/arquivos/${ARQ_TABELA}`] }]);
    expect(JSON.stringify(fotos.passes)).not.toContain(ARQ_TABELA_2);
    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
    expect(r?.tabelaDeMedidas).toMatchObject({
      fonte: 'foto',
      sizeChartId: null,
      motivo: 'categoria-sem-entrada',
      // A releitura padrão não traz tabela nenhuma.
      lidaDeVolta: null,
      fotoLidaDeVolta: false,
    });
    // O image_id da foto nunca chega à linha de log.
    expect(logInteiro()).not.toContain(IMG_TABELA);
  });

  it('A.1.7: a releitura de uma FOTO — URL presente e size_chart_id 0 ⇒ fotoLidaDeVolta true, lidaDeVolta 0 (os dois ecos são independentes)', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      // Uma tabela de IMAGEM não tem modelo: o id volta zerado e a URL presente.
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ size_chart_id: 0, size_chart: URL_LIDA })]),
    });

    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: resolvedorDaTabela().resolvedor }),
      entrada(),
    );

    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
    expect(r?.tabelaDeMedidas).toMatchObject({
      fonte: 'foto',
      lidaDeVolta: 0,
      fotoLidaDeVolta: true,
    });
    expect(logInteiro()).not.toContain(URL_LIDA);
  });

  it('⚠️ NEAR-MISS do eco: um size_chart_id 0 de zero-fill fica 0 (DADO, nunca null) e uma URL em branco é AUSÊNCIA', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(CATEGORIA)]);
    const fake = clienteFake({
      addItem: () => ecoDeItem(),
      getItemBaseInfo: () => baseInfo([linhaDeLeitura({ size_chart_id: 0, size_chart: '  ' })]),
    });

    const r = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: resolvedorDaTabela().resolvedor }),
      entrada(),
    );

    expect(r?.tabelaDeMedidas.lidaDeVolta).toBe(0);
    expect(r?.tabelaDeMedidas.fotoLidaDeVolta).toBe(false);
  });

  it('⚠️ fotoLidaDeVolta = uma URL http(s) — o "-" da Shopee (a amostra da própria página) é AUSÊNCIA, nunca "lida de volta"', async () => {
    const lerDeVolta = async (sizeChart: string): Promise<boolean | null | undefined> => {
      __resetAllReadCaches();
      const db = new FakeDb();
      semearProdutoComTabela(db);
      semearTabela(db, []);
      const fake = clienteFake({
        addItem: () => ecoDeItem(),
        getItemBaseInfo: () =>
          baseInfo([linhaDeLeitura({ size_chart_id: 0, size_chart: sizeChart })]),
      });
      const r = await publicarAnuncioShopee(
        deps(db, fake, { resolvedorDeImagens: resolvedorDaTabela().resolvedor }),
        entrada(),
      );
      return r?.tabelaDeMedidas.fotoLidaDeVolta;
    };

    // PAR: qualquer URL http(s) — esquema em qualquer caixa, borda aparada.
    for (const url of [
      URL_LIDA,
      'http://cf.shopee.invalido/file/x',
      ` HTTPS://cf.shopee.invalido/x `,
    ]) {
      expect(await lerDeVolta(url), url).toBe(true);
    }
    // QUASE-PAR: o marcador de ausência da Shopee e o que não é uma URL de imagem.
    for (const quase of [
      '-',
      ' - ',
      '',
      '   ',
      'https://',
      'ftp://cf.shopee.invalido/x',
      '/file/x',
    ]) {
      expect(await lerDeVolta(quase), JSON.stringify(quase)).toBe(false);
    }
  });

  it('M-A4: support_image_size_chart === false ⇒ nenhum envio e nenhuma chave; null ⇒ envia', async () => {
    const recusa = new FakeDb();
    semearProdutoComTabela(recusa);
    semearTabela(recusa, []);
    const fakeRecusa = clienteFake({ addItem: () => ecoDeItem() });
    comLimiteDeTabela(fakeRecusa, {
      size_chart_mandatory: null,
      support_image_size_chart: false,
      support_template_size_chart: null,
    });
    const fotosRecusa = resolvedorDaTabela();

    const r = await publicarAnuncioShopee(
      deps(recusa, fakeRecusa, { resolvedorDeImagens: fotosRecusa.resolvedor }),
      entrada(),
    );
    expect(fotosRecusa.daTabela()).toEqual([]);
    expect('size_chart_info' in (fakeRecusa.corpos[0] ?? {})).toBe(false);
    expect(r?.tabelaDeMedidas).toMatchObject({
      fonte: 'nenhuma',
      fotoOmitida: 'categoria-sem-foto',
    });

    // ⚠️ NEAR-MISS: desconhecido (null) NÃO retém a foto.
    __resetAllReadCaches();
    const nulo = new FakeDb();
    semearProdutoComTabela(nulo);
    semearTabela(nulo, []);
    const fakeNulo = clienteFake({ addItem: () => ecoDeItem() });
    comLimiteDeTabela(fakeNulo, {
      size_chart_mandatory: null,
      support_image_size_chart: null,
      support_template_size_chart: null,
    });
    const fotosNulo = resolvedorDaTabela();
    await publicarAnuncioShopee(
      deps(nulo, fakeNulo, { resolvedorDeImagens: fotosNulo.resolvedor }),
      entrada(),
    );
    expect(fotosNulo.daTabela()).toHaveLength(1);
    expect(fakeNulo.corpos[0]?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
  });

  it('M-A5: um image_id já em cache em arquivos.externalIds ⇒ nenhum upload_image, nenhum download', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    const cache = (externalId: string) => ({
      externalIds: [{ integracaoPath: REF_CONTA, externalId }],
    });
    db.seed('arquivos/arq-1', cache('img-cache-item'));
    db.seed(`arquivos/${ARQ_TABELA}`, cache('img-cache-tabela'));
    const fake = clienteFake();
    const d = deps(db, fake, {
      fetchImpl: () => Promise.reject(new Error('fixture: nada deveria ser baixado')),
    });

    // O resolvedor REAL — com o allow-list e o cache do passo 11 —, e um
    // partner client que LANÇA: um upload_image aqui mataria o teste.
    const contexto = await prepararPublicacao(d, entrada(), criarResolvedorDePublicacao(d, PAI));
    if (contexto === null) throw new Error('fixture: contexto nulo');
    const fotos = await resolverFotosDaPublicacao(contexto);
    const plano = planejarPublicacao(contexto, fotos);

    expect(fotos.tabelaDeMedidas).toEqual({ imageId: 'img-cache-tabela', falha: null });
    expect(plano.item.criar.size_chart_info).toEqual({ size_chart: 'img-cache-tabela' });
    expect(plano.recusaTabelaDeMedidas).toBeNull();
    expect(fotos.resumo.enviadas).toBe(0);
  });

  it('M-A7: a foto da tabela NÃO sobe ⇒ 422 em size_chart_info (nunca image), ANTES de qualquer escrita — nem o carimbo', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    // Uma REpublicação: há vínculo, então um carimbo de falha SERIA possível.
    semearLink(db);
    const fake = clienteFake();
    const fotos = resolvedorDaTabela({ falharTabela: true });

    const erro = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
      entrada(),
    ).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ShopeePublishRejectedError);
    const recusa = erro as ShopeePublishRejectedError;
    expect(recusa.etapa).toBe(ETAPA_PUBLICACAO.fotos);
    expect(recusa.problemas).toEqual([
      expect.objectContaining({
        campo: 'size_chart_info',
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
      }),
    ]);
    expect(recusa.problemas[0]?.mensagem).toContain(MOTIVO_FOTO_PUBLICACAO.uploadRecusado);
    // A SHOPEE recusou o upload: a frase e o cabeçalho dizem isso — sem um "()" vazio.
    expect(recusa.problemas[0]?.mensagem).toContain('recusada pela Shopee');
    expect(recusa.recusadaPelaShopee).toBe(true);
    expect(recusa.message).toBe(
      `Publicação recusada pela Shopee em fotos no produto ${PAI} (item ${String(ITEM_ID)}): 1 problema`,
    );
    expect(fake.ops).not.toContain('add_item');
    expect(fake.ops).not.toContain('update_item');
    expect(db.writes).toEqual([]);
  });

  it('⛔ QUASE-PAR do M-A7: a foto que a Shopee NUNCA viu (download, rede) ⇒ o mesmo 422, mas "interrompida" e "tente de novo" — nunca "recusada pela Shopee"', async () => {
    for (const motivo of [
      MOTIVO_FOTO_PUBLICACAO.http,
      MOTIVO_FOTO_PUBLICACAO.contentType,
      MOTIVO_FOTO_PUBLICACAO.arquivoAusente,
    ]) {
      __resetAllReadCaches();
      const db = new FakeDb();
      semearProdutoComTabela(db);
      semearTabela(db, []);
      const fake = clienteFake();
      const fotos = resolvedorDaTabela({ falharTabela: true, motivoDaFalha: motivo });

      const erro = await publicarAnuncioShopee(
        deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
        entrada(),
      ).catch((e: unknown) => e);

      expect(erro, motivo).toBeInstanceOf(ShopeePublishRejectedError);
      const recusa = erro as ShopeePublishRejectedError;
      // A RECUSA não muda (Q1c): a mesma etapa, o mesmo campo, o mesmo motivo.
      expect(recusa.etapa, motivo).toBe(ETAPA_PUBLICACAO.fotos);
      expect(recusa.problemas, motivo).toEqual([
        expect.objectContaining({
          campo: 'size_chart_info',
          motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
        }),
      ]);
      // …mas ninguém culpa a Shopee, e o que fazer vem primeiro.
      expect(recusa.recusadaPelaShopee, motivo).toBe(false);
      expect(recusa.message, motivo).toBe(
        `Publicação interrompida em fotos no produto ${PAI}: 1 problema`,
      );
      expect(recusa.problemas[0]?.mensagem, motivo).toContain(
        'não foi possível enviar a foto da tabela de medidas — tente de novo',
      );
      expect(`${recusa.message} ${recusa.problemas[0]?.mensagem ?? ''}`, motivo).not.toContain(
        'Shopee',
      );
      expect(fake.ops, motivo).not.toContain('add_item');
      // Nothing reached Shopee: only the minted draft, released WITHOUT a stamp.
      expect(soORascunhoCunhado(db, motivo).falhaPublicacao ?? null, motivo).toBeNull();
    }
  });

  it('⛔ pelo resolvedor REAL: um fetch que REJEITA (TypeError) na foto da tabela ⇒ 422 "interrompida", "tente de novo"', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    // A foto do ITEM vem do cache; a da TABELA precisa ser baixada — e a rede cai.
    db.seed('arquivos/arq-1', {
      externalIds: [{ integracaoPath: REF_CONTA, externalId: 'img-cache-item' }],
    });
    db.seed(`arquivos/${ARQ_TABELA}`, {
      url: 'https://firebasestorage.googleapis.com/v0/b/fixture/o/tabela.jpg?alt=media',
    });
    const fake = clienteFake();
    // Sem `resolvedorDeImagens`: o publicador monta o REAL (allow-list, cache, falhas).
    const d = deps(db, fake, {
      fetchImpl: () => Promise.reject(new TypeError('fetch failed')),
    });

    const erro = await publicarAnuncioShopee(d, entrada()).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ShopeePublishRejectedError);
    const recusa = erro as ShopeePublishRejectedError;
    expect(recusa.message).toBe(`Publicação interrompida em fotos no produto ${PAI}: 1 problema`);
    expect(recusa.problemas[0]?.mensagem).toBe(
      'não foi possível enviar a foto da tabela de medidas — tente de novo; se repetir, troque a ' +
        `primeira foto ou escolha um modelo em /medidas (envio da foto: ${MOTIVO_FOTO_PUBLICACAO.http}, tabela ${TABELA})`,
    );
    expect(fake.ops).not.toContain('add_item');
  });

  it('M-A8/M78: um modelo VELHO recusado no add_item ⇒ 422 em size_chart_info, UMA chamada, e NENHUMA tentativa de foto', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(CATEGORIA)]);
    const fake = clienteFake({
      addItem: () => {
        throw erroDaTabela('product.error_param', FRASE_ID_INEXISTENTE);
      },
    });
    const fotos = resolvedorDaTabela();

    const erro = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: fotos.resolvedor }),
      entrada(),
    ).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ShopeePublishRejectedError);
    const recusa = erro as ShopeePublishRejectedError;
    expect(recusa.etapa).toBe(ETAPA_PUBLICACAO.addItem);
    expect(recusa.shopeeCode).toBe('product.error_param');
    expect(recusa.problemas).toEqual([
      expect.objectContaining({
        campo: 'size_chart_info',
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasRecusada,
      }),
    ]);
    // Sem retentativa sem a chave (Q4), e o fallback de FOTO nunca entra.
    expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(fotos.daTabela()).toEqual([]);
    // Num create recusado no add_item não há ANÚNCIO: só o rascunho cunhado
    // (#1911, K1-5), que guarda o carimbo da recusa e devolve a trava.
    expect(soORascunhoCunhado(db)).toHaveProperty('falhaPublicacao.etapa', 'add_item');
  });

  it('o mesmo modelo velho no update_item ⇒ 422 em size_chart_info, UMA chamada', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(CATEGORIA)]);
    semearLink(db);
    const fake = clienteFake({
      updateItem: () => {
        throw erroDaTabela(
          'product.error_param',
          FRASE_ID_INEXISTENTE,
          '/api/v2/product/update_item',
        );
      },
    });

    const erro = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: resolvedorDaTabela().resolvedor }),
      entrada(),
    ).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ShopeePublishRejectedError);
    expect((erro as ShopeePublishRejectedError).etapa).toBe(ETAPA_PUBLICACAO.updateItem);
    expect((erro as ShopeePublishRejectedError).problemas[0]).toMatchObject({
      campo: 'size_chart_info',
      motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasRecusada,
    });
    expect(fake.ops.filter((o) => o === 'update_item')).toHaveLength(1);
    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart_id: MODELO });
  });

  it('M-A6: o validador de IMAGEM da Shopee recusa a foto ⇒ 422 em size_chart_info, sem retentativa', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    const fake = clienteFake({
      addItem: () => {
        throw erroDaTabela('product.error_busi', FRASE_VALIDADOR);
      },
    });

    const erro = await publicarAnuncioShopee(
      deps(db, fake, { resolvedorDeImagens: resolvedorDaTabela().resolvedor }),
      entrada(),
    ).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ShopeePublishRejectedError);
    expect((erro as ShopeePublishRejectedError).problemas).toEqual([
      expect.objectContaining({
        campo: 'size_chart_info',
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
      }),
    ]);
    expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    expect(fake.corpos[0]?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
    expect(soORascunhoCunhado(db)).toHaveProperty('falhaPublicacao.etapa', 'add_item');
  });

  it('M75: a retentativa fiscal C13 tira SÓ tax_info — o size_chart_info fica no reenvio', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(CATEGORIA)]);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        if (chamadas === 1) throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
        return ecoDeItem();
      },
    });

    const { plano } = await planejar(db, fake);
    const comFiscal: PlanoPublicacao = {
      ...plano,
      item: {
        ...plano.item,
        criar: { ...plano.item.criar, tax_info: { ncm: '61091000', cest: '2804200' } },
      },
    };
    await aplicarPublicacao(deps(db, fake), comFiscal);

    expect(chamadas).toBe(2);
    expect(fake.corpos[0]).toHaveProperty('tax_info');
    expect('tax_info' in (fake.corpos[1] ?? {})).toBe(false);
    expect(fake.corpos[1]?.size_chart_info).toEqual({ size_chart_id: MODELO });
  });

  it('M75 (A.1.5): …e mantém o que foi enviado — a FOTO também sobrevive à retentativa fiscal', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, []);
    let chamadas = 0;
    const fake = clienteFake({
      addItem: () => {
        chamadas += 1;
        if (chamadas === 1) throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
        return ecoDeItem();
      },
    });

    const { plano } = await planejar(
      db,
      fake,
      {},
      {},
      { resolvedor: resolvedorDaTabela().resolvedor, passes: [] },
    );
    expect(plano.item.criar.size_chart_info).toEqual({ size_chart: IMG_TABELA });
    const comFiscal: PlanoPublicacao = {
      ...plano,
      item: {
        ...plano.item,
        criar: { ...plano.item.criar, tax_info: { ncm: '61091000', cest: '2804200' } },
      },
    };
    await aplicarPublicacao(deps(db, fake), comFiscal);

    expect(chamadas).toBe(2);
    expect('tax_info' in (fake.corpos[1] ?? {})).toBe(false);
    expect(fake.corpos[1]?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
  });

  it('⛔ M-A11: a passada da foto decide pela categoria do LINK — link 100017 + corpo 100018 + entrada só para 100018 ⇒ foto', async () => {
    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [entradaDaTabela(OUTRA_CATEGORIA)]);
    semearLink(db); // category_id = CATEGORIA
    const fake = clienteFake();
    const fotos = resolvedorDaTabela();

    const { plano } = await planejar(
      db,
      fake,
      {},
      { categoryId: OUTRA_CATEGORIA },
      { resolvedor: fotos.resolvedor, passes: [] },
    );

    // A entrada é do corpo da rota (100018); o anúncio está em 100017 ⇒ não casa,
    // a foto é a fonte — e a passada e o corpo concordam sobre isso.
    expect(plano.item.atualizar?.category_id).toBe(CATEGORIA);
    expect(fotos.daTabela()).toHaveLength(1);
    expect(plano.item.atualizar?.size_chart_info).toEqual({ size_chart: IMG_TABELA });
    expect(plano.recusaTabelaDeMedidas).toBeNull();
  });

  it('RT3: uma linha "700024641" em TEXTO no fio ⇒ o walker REAL da rota de lista ⇒ entrada do corpus ⇒ tabMedi ⇒ o add_item leva o NÚMERO JSON', async () => {
    // O PRODUTOR real da linha (`listarTabelasDaCategoria`, o que a rota `lista`
    // responde), sobre a página e o detalhe como o PACOTE os resolve — a linha
    // nunca é montada à mão. O detalhe é o da doc (pelo schema do pacote),
    // ecoando o id pedido — a amostra ecoa OUTRO id (A.3).
    const detalheDaDoc = lerDetalheDeTabelaDeMedidas(FIXTURE_SIZE_CHART_DETAIL_DOC);
    const fake = clienteFake();
    Object.assign(fake.client, {
      getSizeChartList: () => {
        fake.ops.push('get_size_chart_list');
        return Promise.resolve(
          shopeeSizeChartListSchema.parse({
            error: '',
            message: '',
            response: { size_chart_list: [{ size_chart_id: '700024641' }], next_cursor: '' },
          }).response,
        );
      },
      getSizeChartDetail: (p: { readonly sizeChartId: number }) => {
        fake.ops.push('get_size_chart_detail');
        return Promise.resolve({ ...detalheDaDoc, size_chart_id: p.sizeChartId });
      },
    });
    const lista = await listarTabelasDaCategoria({ client: fake.client }, CATEGORIA);
    expect(lista.tabelas.map((t) => t.sizeChartId)).toEqual([MODELO]);
    const [linha] = lista.tabelas;
    if (linha === undefined) throw new Error('fixture: a lista não trouxe a linha');

    // O que o /medidas grava a partir dessa linha: a entrada do corpus.
    const guardada = entradaTabelaShopeeSchema.parse({
      categoryId: CATEGORIA,
      size_chart_id: linha.sizeChartId,
      name: 'Camisetas',
    });

    const db = new FakeDb();
    semearProdutoComTabela(db);
    semearTabela(db, [guardada]);
    const { plano } = await planejar(db, fake);

    expect(JSON.stringify(plano.item.criar)).toContain(
      '"size_chart_info":{"size_chart_id":700024641}',
    );
  });
});

/* ========================================================================== */
/*  #1911 — a DRAFT's first create runs under its publish LOCK                 */
/* ========================================================================== */

describe('publicarAnuncioShopee — o RASCUNHO sob a trava (#1911, D4/D15)', () => {
  const RASCUNHO = 'rasc-1';
  const IRMAO = 'rasc-2';
  const COLECAO = `produtos/${PAI}/prodshopee`;
  const CAMINHO_RASCUNHO = `${COLECAO}/${RASCUNHO}`;
  const CAMINHO_IRMAO = `${COLECAO}/${IRMAO}`;
  const EXPIRA = AGORA + PUBLICACAO_EM_CURSO_SHOPEE_TTL_MS;
  const ITEM_ALHEIO = 2500139862;

  function semearRascunho(db: FakeDb, extra: Record<string, unknown> = {}, id = RASCUNHO): void {
    db.seed(`${COLECAO}/${id}`, {
      contaProdutoShopeeOuterRef: REF_CONTA,
      item_id: null,
      item_name: 'Camiseta básica branca',
      category_id: CATEGORIA,
      // "Sem marca" ESCOLHIDA — a única marca que não pede leitura nem recusa.
      brand_id: 0,
      ...extra,
    });
  }

  function travaAlheia(expiraEm: number) {
    return { desde: expiraEm - PUBLICACAO_EM_CURSO_SHOPEE_TTL_MS, expiraEm, token: 'token-alheio' };
  }

  /** A movable clock: the reservation reads `AGORA`; a test moves it mid-run. */
  function relogio(inicial = AGORA): { agora: () => number; mover: (t: number) => void } {
    let t = inicial;
    return {
      agora: () => t,
      mover: (novo: number) => {
        t = novo;
      },
    };
  }

  function aoVivo(over: Partial<ControlesDaPublicacaoAoVivo> = {}): ControlesDaPublicacaoAoVivo {
    return {
      agora: () => AGORA,
      prazoDaRequisicao: null,
      aquecerCredencial: () => Promise.resolve(),
      confirmarSegundoAnuncio: false,
      confirmarCriacaoIncerta: false,
      ...over,
    };
  }

  /** A photo resolver that runs `durante` first — the window between the lock and the send. */
  function resolvedorQueAge(durante: () => void): ResolvedorDeImagensShopee {
    const base = resolvedorFake().resolvedor;
    return {
      resolver: (fotos, op) => {
        durante();
        return base.resolver(fotos, op);
      },
      resumo: () => base.resumo(),
    };
  }

  function depsDoRascunho(
    db: FakeDb,
    fake: ClienteFake,
    // `null` = the deps carry NO `aoVivo` (an explicit `undefined` would take the default).
    controles: ControlesDaPublicacaoAoVivo | null = aoVivo(),
    resolvedor: ResolvedorDeImagensShopee = resolvedorFake().resolvedor,
  ): PublicarAnuncioDeps {
    const d = deps(db, fake, {
      resolvedorDeImagens: resolvedor,
      ...(controles === null ? {} : { aoVivo: controles }),
    });
    if (controles !== null) return d;
    const { aoVivo: _semControles, ...semAoVivo } = d;
    return semAoVivo;
  }

  function doRascunho(db: FakeDb, caminho = CAMINHO_RASCUNHO): Record<string, unknown> | undefined {
    return db.store[caminho]?.data;
  }

  function escritasNoRascunho(db: FakeDb): Record<string, unknown>[] {
    return db.writes.filter((w) => w.path === CAMINHO_RASCUNHO).map((w) => w.patch);
  }

  function erroComFrase(code: string, frase: string): ShopeeApiError {
    return new ShopeeApiError(`Shopee respondeu ${code} (HTTP 200) — ${frase}`, {
      code,
      kind: SHOPEE_ERROR_KIND.other,
      httpStatus: 200,
      path: '/api/v2/product/add_item',
      providerMessage: frase,
    });
  }

  async function falhaDe(p: Promise<unknown>): Promise<unknown> {
    return p.then(
      () => {
        throw new Error('esperava uma falha');
      },
      (e: unknown) => e,
    );
  }

  /** #1911 P5 — the look-up's one page of the attempt window. */
  function listaDaJanela(itemIds: readonly number[]): ShopeeItemList {
    return shopeeItemListPayloadSchema.parse({
      item: itemIds.map((item_id) => ({
        item_id,
        item_status: 'UNLIST',
        update_time: Math.floor(AGORA / 1000),
        tag: { kit: false },
      })),
      total_count: itemIds.length,
      has_next_page: false,
      next_offset: null,
      next: '',
    });
  }

  /** A base row with the catalogue's SKU, created inside any window opened before AGORA. */
  function achadoNaJanela(
    itemId: number,
    over: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return linhaDeLeitura({
      item_id: itemId,
      item_sku: 'CAM-BR',
      create_time: Math.floor(AGORA / 1000),
      tag: { kit: false },
      ...over,
    });
  }

  /** Every doc read / update and every collection scan, in CALL order. */
  function gravador(db: FakeDb): { db: FakeDb; eventos: string[] } {
    const eventos: string[] = [];
    const colecao = db.collection.bind(db);
    const proxy = new Proxy(db, {
      get(t, prop, r) {
        if (prop !== 'collection') return Reflect.get(t, prop, r) as unknown;
        return (colPath: string) => {
          const col = colecao(colPath);
          return new Proxy(col, {
            get(ct, cp, cr) {
              const original = Reflect.get(ct, cp, cr) as unknown;
              if (cp === 'get') {
                return () => {
                  eventos.push(`varre:${colPath}`);
                  return col.get();
                };
              }
              if (cp !== 'doc') return original;
              const construirRef = original as typeof ct.doc;
              return (id?: string) => {
                const ref = construirRef(id);
                return {
                  ...ref,
                  get: () => {
                    eventos.push(`le:${ref.path}`);
                    return ref.get();
                  },
                  update: (patch: Record<string, unknown>, pre?: { lastUpdateTime?: unknown }) => {
                    eventos.push(`atualiza:${ref.path}`);
                    return ref.update(patch, pre);
                  },
                };
              };
            },
          });
        };
      },
    });
    return { db: proxy, eventos };
  }

  it('o caminho feliz: TRAVA antes do preparar, UM add_item, e o write-back #1 REIVINDICA o MESMO documento', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearRascunho(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });
    const g = gravador(db);

    const r = await publicarAnuncioShopee(
      depsDoRascunho(g.db, fake),
      entrada({ linkDocId: RASCUNHO }),
    );

    expect(r?.linkDocId).toBe(RASCUNHO);
    expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    // ⚠️ A trava é a PRIMEIRA escrita e vem ANTES da leitura do produto (o preparar).
    const trava = g.eventos.indexOf(`atualiza:${CAMINHO_RASCUNHO}`);
    expect(trava).toBeGreaterThan(-1);
    expect(trava).toBeLessThan(g.eventos.indexOf(`le:produtos/${PAI}`));
    // O mesmo documento: o item_id, a trava devolvida, nenhum vínculo novo.
    expect(db.idsEm(COLECAO)).toEqual([RASCUNHO]);
    expect(doRascunho(db)).toMatchObject({
      item_id: ITEM_ID,
      publicacaoEmCurso: null,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
      publicadoEm: AGORA,
    });
    // O write-back #1 é um UPDATE guardado (está no log de patches) que zera a trava junto.
    const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
    expect(patches[0]).toHaveProperty('publicacaoEmCurso.token');
    // batch-A review: the pre-send re-read STAMPS the SKU the body sends on the
    // lock (token-guarded), before the add_item — then the claim.
    expect(patches[1]).toEqual({
      publicacaoEmCurso: { ...(patches[0]?.publicacaoEmCurso as object), sku: 'CAM-BR' },
    });
    expect(patches[2]).toMatchObject({ item_id: ITEM_ID, publicacaoEmCurso: null });
  });

  it('um plano BLOQUEADO (sem-peso) devolve a trava, SEM carimbo, e não chama add_item', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { pesoBrutoKg: null, pesoLiquidoKg: null });
    semearRascunho(db);
    const fake = clienteFake();

    const err = await falhaDe(
      publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
    );

    expect(err).toBeInstanceOf(ShopeePublishBlockedError);
    expect(fake.ops).not.toContain('add_item');
    expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
    expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
  });

  it('(D10) um rascunho SEM marca escolhida ⇒ 422 marca-nao-escolhida em `brand`: zero add_item, a trava devolvida SEM carimbo — ⟷ «Sem marca» (0) publica No Brand', async () => {
    for (const [brandId, recusa] of [
      [null, true],
      [0, false],
    ] as const) {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { brand_id: brandId });
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      ).catch((e: unknown) => e);

      if (recusa) {
        // The whole chain, not one module: the RAW draft → the flag → the
        // assembly's refusal → the 422 with nothing sent and the lock handed back.
        expect(r).toBeInstanceOf(ShopeePublishBlockedError);
        expect((r as ShopeePublishBlockedError).problemas).toContainEqual(
          expect.objectContaining({
            campo: 'brand',
            motivo: MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida,
          }),
        );
        expect(fake.ops).not.toContain('add_item');
        expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
        expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      } else {
        expect(r).toMatchObject({ itemId: ITEM_ID });
        expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
        expect(fake.corpos[0]).toMatchObject({ brand: { brand_id: 0 } });
      }
    }
  });

  it('uma trava ALHEIA viva ⇒ 409 EM_ANDAMENTO: zero chamadas à Shopee, zero escritas, nenhuma foto', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearRascunho(db, { publicacaoEmCurso: travaAlheia(AGORA + 30_000) });
    const fake = clienteFake();

    const err = await falhaDe(
      publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo(), resolvedorQueRecusa()),
        entrada({ linkDocId: RASCUNHO }),
      ),
    );

    expect(err).toBeInstanceOf(ConflitoDeRascunhoShopeeError);
    expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
      CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento,
    );
    expect((err as ConflitoDeRascunhoShopeeError).aguardarMs).toBe(30_000);
    expect(fake.ops).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it('(K1-15 → P5) um rascunho INCERTO é PROCURADO antes de qualquer add_item: dois achados ⇒ 422 ambígua, ZERO add_item, nenhuma foto', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
    const fake = clienteFake({
      getItemList: () => listaDaJanela([ITEM_ID, ITEM_ALHEIO]),
      getItemBaseInfo: (p) => baseInfo(p.itemIds.map((id) => achadoNaJanela(id))),
    });

    const err = await falhaDe(
      publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo(), resolvedorQueRecusa()),
        entrada({ linkDocId: RASCUNHO }),
      ),
    );

    expect(err).toBeInstanceOf(ShopeePublishBlockedError);
    expect((err as ShopeePublishBlockedError).motivo).toBe(
      MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaAmbigua,
    );
    expect(fake.ops).toEqual(['get_item_list', 'get_item_base_info']);
    expect(doRascunho(db)).toMatchObject({
      publicacaoEmCurso: null,
      criacaoIncertaDesde: AGORA - 600_000,
    });
  });

  it('⛔ (K1-3) um rascunho SEM deps.aoVivo é RECUSADO antes de qualquer leitura da Shopee ou escrita — nenhum relógio de reserva', async () => {
    const db = new FakeDb();
    semearCatalogo(db);
    semearRascunho(db);
    const fake = clienteFake({ addItem: () => ecoDeItem() });

    await expect(
      publicarAnuncioShopee(depsDoRascunho(db, fake, null), entrada({ linkDocId: RASCUNHO })),
    ).rejects.toThrow(/deps\.aoVivo/);
    expect(fake.ops).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it('⛔ (K1-3) os controles sem `agora` NÃO compilam', () => {
    const semAgora = { prazoDaRequisicao: null, confirmarSegundoAnuncio: false };
    // @ts-expect-error — `agora` is REQUIRED: a constant clock makes the send gate vacuous.
    const controles: ControlesDaPublicacaoAoVivo = semAgora;
    const base = deps(new FakeDb(), clienteFake());
    // @ts-expect-error — the same object rejected where the deps carry it.
    const d: PublicarAnuncioDeps = { ...base, aoVivo: semAgora };
    expect([controles, d.aoVivo]).toEqual([semAgora, semAgora]);
  });

  it('⛔ quase-par: um vínculo que NÃO é rascunho (republicação) não toma trava nenhuma — com ou sem aoVivo', async () => {
    for (const controles of [aoVivo(), null]) {
      const db = new FakeDb();
      semearCatalogo(db);
      semearLink(db);
      const fake = clienteFake({ updateItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake, controles),
        entrada({ linkDocId: LINK_PAI }),
      );

      expect(r?.ehAtualizacao).toBe(true);
      expect(patchesDoLink(db).some((p) => 'publicacaoEmCurso' in p)).toBe(false);
    }
  });

  describe('a releitura antes do envio e a porta POR PERNA', () => {
    it('(K1-2) o relógio VIVO chega a expiraEm − MARGEM durante as fotos ⇒ 409 PUBLICACAO_EXPIRADA, NADA enviado, a trava devolvida sem carimbo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const r = relogio();

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo({ agora: r.agora }),
            resolvedorQueAge(() => r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS)),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
    });

    it('⛔ quase-par: um milissegundo antes da margem ENVIA', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const r = relogio();

      const res = await publicarAnuncioShopee(
        depsDoRascunho(
          db,
          fake,
          aoVivo({ agora: r.agora }),
          resolvedorQueAge(() => r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS - 1)),
        ),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(res?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('(batch-A P3-F1) o AQUECIMENTO da credencial roda ANTES da porta: um refresh lento até expiraEm − MARGEM ⇒ 409 PUBLICACAO_EXPIRADA, NADA enviado, trava devolvida sem carimbo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const r = relogio();

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo({
              agora: r.agora,
              // A token refresh that answers only at the margin.
              aquecerCredencial: () => {
                r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS);
                return Promise.resolve();
              },
            }),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      expect(doRascunho(db)).not.toHaveProperty('criacaoIncertaDesde');
    });

    it('⛔ quase-par (batch-A P3-F1): o aquecimento que volta um milissegundo antes da margem ENVIA — e roda ANTES do add_item', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const r = relogio();

      const res = await publicarAnuncioShopee(
        depsDoRascunho(
          db,
          fake,
          aoVivo({
            agora: r.agora,
            aquecerCredencial: () => {
              fake.ops.push('aquecer');
              r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS - 1);
              return Promise.resolve();
            },
          }),
        ),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(res?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'aquecer' || o === 'add_item')).toEqual([
        'aquecer',
        'add_item',
      ]);
    });

    it('(batch-A P3-F1) o aquecimento que FALHA com um erro da Shopee (o refresh) ⇒ a MESMA instância propaga, nada enviado, trava devolvida SEM carimbo e sem registro de incerteza', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const falha = new ShopeeNetworkError('o refresh do token caiu');

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ aquecerCredencial: () => Promise.reject(falha) })),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect(err).toBe(falha);
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
      // ⛔ never the plain (unguarded) stamp: the refresh failed, not the listing.
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      expect(doRascunho(db)).not.toHaveProperty('criacaoIncertaDesde');

      // ⛔ quase-par: the SAME error class from `add_item` itself is `incerto` —
      // the 202, the lock kept and the attempt recorded.
      const db2 = new FakeDb();
      semearCatalogo(db2);
      semearRascunho(db2);
      const fake2 = clienteFake({
        addItem: () => {
          throw new ShopeeNetworkError('caiu no add_item');
        },
      });
      const incerto = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db2, fake2), entrada({ linkDocId: RASCUNHO })),
      );
      expect(incerto).toBeInstanceOf(CriacaoDeAnuncioIncertaError);
      expect(doRascunho(db2)?.publicacaoEmCurso).not.toBeNull();
      expect(doRascunho(db2)).toHaveProperty('criacaoIncertaDesde');
    });

    it('(batch-A P3-F1) o aquecimento roda antes da porta de CADA perna — a segunda perna fiscal é barrada pelo seu próprio aquecimento lento', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      db.seed('operacao/op-1', { nome: 'Operação padrão' });
      const r = relogio();
      const ordem: string[] = [];
      const fake = clienteFake({
        addItem: () => {
          ordem.push('add_item');
          // The first leg is refused for good, promptly.
          throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
        },
      });
      let aquecimentos = 0;
      const controles = aoVivo({
        agora: r.agora,
        aquecerCredencial: () => {
          aquecimentos += 1;
          ordem.push('aquecer');
          // The SECOND leg's warm is the slow refresh.
          if (aquecimentos === 2) r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS);
          return Promise.resolve();
        },
      });
      const d = deps(db, fake, { operacaoOuterRef: OPERACAO, aoVivo: controles });
      const travada = await reservarRascunhoShopee(
        asDb(db),
        { integracaoId: INTEGRACAO, produtoId: PAI, linkDocId: RASCUNHO },
        controles,
        { client: fake.client, nowMs: AGORA },
      );
      if (travada.tipo !== 'travada') throw new Error('fixture: o rascunho deveria travar');
      const { plano } = await planejar(
        db,
        fake,
        { operacaoOuterRef: OPERACAO },
        {
          linkDocId: RASCUNHO,
        },
      );
      const comTaxInfo: PlanoPublicacao = {
        ...plano,
        item: {
          ...plano.item,
          criar: { ...plano.item.criar, tax_info: { ncm: '61091000', cest: '2804200' } },
        },
      };

      const err = await falhaDe(
        // The send gate is the subject: the P5b look-up is skipped as if ENSURE had
        // searched this body's SKU (both halves pinned in their own describe).
        aplicarPublicacao(d, comTaxInfo, {
          reserva: travada.reserva,
          controles,
          skuJaBuscado: skuDaBuscaShopee(comTaxInfo.item.criar.item_sku),
        }),
      );

      expect(ordem).toEqual(['aquecer', 'add_item', 'aquecer']);
      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      expect(travada.reserva.fase).toBe('travada');
      // (R6-docs#3) One add_item WAS sent above (and refused): neither the
      // refusal's sentence nor the CLI's description of it may say «nada foi
      // enviado» — only that this run created nothing.
      expect((err as Error).message).not.toMatch(/nada foi enviado/i);
      expect((err as Error).message).toContain('Esta tentativa não criou nenhum anúncio.');
      const tela = descreverErroPublicacao(err).join('\n');
      expect(tela).not.toMatch(/nada foi enviado/i);
      expect(tela).toContain('Esta execução não criou nenhum anúncio.');
    });

    it('⛔ (batch-A P3-F1) os controles sem `aquecerCredencial` NÃO compilam', () => {
      const semAquecer = {
        agora: () => AGORA,
        prazoDaRequisicao: null,
        confirmarSegundoAnuncio: false,
        confirmarCriacaoIncerta: false,
      };
      // @ts-expect-error — the warm is REQUIRED: without it the client's own token ask could refresh after the gate.
      const controles: ControlesDaPublicacaoAoVivo = semAquecer;
      expect(controles).toBe(semAquecer);
    });

    it('o PRAZO DA REQUISIÇÃO limita antes da trava: prazo − MARGEM recusa; o mesmo instante sem prazo (a CLI) envia', async () => {
      const prazo = AGORA + 180_000;
      for (const [prazoDaRequisicao, envia] of [
        [prazo, false],
        [null, true],
      ] as const) {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({ addItem: () => ecoDeItem() });
        const r = relogio();

        const resultado = await publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo({ agora: r.agora, prazoDaRequisicao }),
            resolvedorQueAge(() => r.mover(prazo - MARGEM_ENVIO_SHOPEE_MS)),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ).catch((e: unknown) => {
          if (e instanceof ConflitoDeRascunhoShopeeError) return e;
          throw e;
        });

        expect(fake.ops.includes('add_item'), String(prazoDaRequisicao)).toBe(envia);
        if (!envia) {
          expect((resultado as ConflitoDeRascunhoShopeeError).message).toContain('requisição');
        }
      }
    });

    it('o token TROCADO antes do envio (outra execução assumiu) ⇒ nada enviado, a trava ALHEIA intocada', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const alheia = travaAlheia(AGORA + 200_000);

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo(),
            resolvedorQueAge(() =>
              db.seed(CAMINHO_RASCUNHO, { ...doRascunho(db), publicacaoEmCurso: alheia }),
            ),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toEqual(alheia);
      // Só a nossa trava foi escrita; a liberação guardada leu o token alheio e não gravou.
      expect(escritasNoRascunho(db)).toHaveLength(1);
    });

    it('(K1-2a) a SEGUNDA perna fiscal é barrada quando a primeira volta depois da margem — exatamente UM add_item', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      db.seed('operacao/op-1', { nome: 'Operação padrão' });
      const r = relogio();
      let chamadas = 0;
      const fake = clienteFake({
        addItem: () => {
          chamadas += 1;
          // The first leg comes back refused — and late.
          r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS);
          throw erroApi('product.error_param', `Shopee: ${FRASE_BR}`);
        },
      });
      const controles = aoVivo({ agora: r.agora });
      const d = deps(db, fake, { operacaoOuterRef: OPERACAO, aoVivo: controles });
      const travada = await reservarRascunhoShopee(
        asDb(db),
        { integracaoId: INTEGRACAO, produtoId: PAI, linkDocId: RASCUNHO },
        controles,
        { client: fake.client, nowMs: AGORA },
      );
      if (travada.tipo !== 'travada') throw new Error('fixture: o rascunho deveria travar');
      const { plano } = await planejar(
        db,
        fake,
        { operacaoOuterRef: OPERACAO },
        {
          linkDocId: RASCUNHO,
        },
      );
      const comTaxInfo: PlanoPublicacao = {
        ...plano,
        item: {
          ...plano.item,
          criar: { ...plano.item.criar, tax_info: { ncm: '61091000', cest: '2804200' } },
        },
      };

      const err = await falhaDe(
        // The send gate is the subject: the P5b look-up is skipped as if ENSURE had
        // searched this body's SKU (both halves pinned in their own describe).
        aplicarPublicacao(d, comTaxInfo, {
          reserva: travada.reserva,
          controles,
          skuJaBuscado: skuDaBuscaShopee(comTaxInfo.item.criar.item_sku),
        }),
      );

      expect(chamadas).toBe(1);
      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      // Nothing is outstanding — the first leg was refused for good — so the
      // caller's catch releases it; no stamp was written for a gate abort.
      expect(travada.reserva.fase).toBe('travada');
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
    });
  });

  describe('o add_item falhou: o CLASSIFICADOR decide o que acontece com a trava', () => {
    it('nao-criado (error_invalid_price) ⇒ 422, e a trava devolvida JUNTO com o carimbo, num update só', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => {
          throw erroApi('product.error_invalid_price');
        },
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishRejectedError);
      expect(doRascunho(db)).toMatchObject({
        publicacaoEmCurso: null,
        falhaPublicacao: expect.objectContaining({
          etapa: 'add_item',
          erro: 'product.error_invalid_price',
        }),
      });
      const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
      // The lock, the pre-send SKU stamp, then the release WITH the stamp.
      expect(patches).toHaveLength(3);
      expect(patches[2]).toHaveProperty('publicacaoEmCurso', null);
      expect(patches[2]).toHaveProperty('falhaPublicacao');
    });

    it('⛔ quase-par: error_inner "Invalid stock location ID" é nao-criado (devolvida + carimbo); "taking some time" é INCERTO (mantida, sem carimbo)', async () => {
      for (const [frase, criado] of [
        ['Invalid stock location ID', false],
        ['Our system is taking some time to respond, please try later.', true],
      ] as const) {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({
          addItem: () => {
            throw erroComFrase('error_inner', frase);
          },
        });

        await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        const armazenado = doRascunho(db);
        if (criado) {
          expect(armazenado?.publicacaoEmCurso, frase).toMatchObject({ desde: AGORA });
          expect(armazenado, frase).not.toHaveProperty('falhaPublicacao');
        } else {
          expect(armazenado?.publicacaoEmCurso, frase).toBeNull();
          expect(armazenado, frase).toHaveProperty('falhaPublicacao');
        }
      }
    });

    it('(K1-1, D5) INCERTO — a rede, ou um código DESCONHECIDO — vira o 202: a trava VIVA pela espera, a tentativa REGISTRADA, sem carimbo', async () => {
      for (const [falha, recusa] of [
        [new ShopeeNetworkError('Shopee add_item: conexão interrompida'), null],
        [
          erroComFrase('product.error_xyz_desconhecido', 'Algo novo'),
          { codigo: 'product.error_xyz_desconhecido', fraseShopee: 'Algo novo' },
        ],
      ] as const) {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({
          addItem: () => {
            throw falha;
          },
        });

        const err = await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        expect(err, falha.name).toBeInstanceOf(CriacaoDeAnuncioIncertaError);
        expect(err).not.toBeInstanceOf(ShopeePublishRejectedError);
        const incerto = err as CriacaoDeAnuncioIncertaError;
        expect(incerto.cause, falha.name).toBe(falha);
        expect(incerto.resultado, falha.name).toEqual({
          produtoId: PAI,
          linkDocId: RASCUNHO,
          aguardarMs: AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS,
          reenvioVerificaSku: true,
          recusa,
          mensagem: mensagemDoAnuncioIncerto(true),
        });
        const travada = escritasNoRascunho(db)[0]?.publicacaoEmCurso as Record<string, unknown>;
        expect(doRascunho(db), falha.name).toMatchObject({
          publicacaoEmCurso: {
            desde: AGORA,
            token: travada.token,
            expiraEm: AGORA + AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS,
          },
          criacaoIncertaDesde: AGORA,
          // batch-A review: the SKU the body SENT rides the record, from the
          // lock's pre-send stamp.
          criacaoIncertaSku: 'CAM-BR',
        });
        expect(doRascunho(db), falha.name).not.toHaveProperty('falhaPublicacao');
        // The lock, the pre-send SKU stamp, then the ONE guarded record — nothing else.
        expect(escritasNoRascunho(db), falha.name).toHaveLength(3);
        expect(
          fake.ops.filter((o) => o === 'add_item'),
          falha.name,
        ).toHaveLength(1);
      }
    });

    it('⛔ reenvioVerificaSku: um produto SEM SKU (só espaços) ⇒ false e a frase da flag; SKU-1 ⇒ true', async () => {
      for (const [sku, esperado] of [
        ['   ', false],
        ['SKU-1', true],
      ] as const) {
        const db = new FakeDb();
        semearCatalogo(db, { sku });
        semearRascunho(db);
        const fake = clienteFake({
          addItem: () => {
            throw new ShopeeNetworkError('caiu');
          },
        });

        const err = (await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        )) as CriacaoDeAnuncioIncertaError;

        expect(err.resultado.reenvioVerificaSku, sku).toBe(esperado);
        expect(err.resultado.mensagem, sku).toBe(mensagemDoAnuncioIncerto(esperado));
      }
    });

    it('a leitura depois do 202: 409 EM_ANDAMENTO com o RESTO da espera — nenhuma busca, nenhum add_item', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const primeira = clienteFake({
        addItem: () => {
          throw new ShopeeNetworkError('caiu');
        },
      });
      await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, primeira), entrada({ linkDocId: RASCUNHO })),
      );

      const segunda = clienteFake();
      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(
            db,
            segunda,
            aoVivo({ agora: () => AGORA + 60_000 }),
            resolvedorQueRecusa(),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento,
      );
      expect((err as ConflitoDeRascunhoShopeeError).aguardarMs).toBe(
        AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS - 60_000,
      );
      expect(segunda.ops).toEqual([]);
    });

    it('(batch-A review) o SKU que o corpo ENVIA já está carimbado na trava QUANDO o add_item sai', async () => {
      for (const [sku, carimbo] of [
        ['CAM-BR', 'CAM-BR'],
        ['  ', ''],
      ] as const) {
        const db = new FakeDb();
        semearCatalogo(db, { sku });
        semearRascunho(db);
        let naHoraDoEnvio: unknown = 'add_item nunca chamado';
        const fake = clienteFake({
          addItem: () => {
            naHoraDoEnvio = (doRascunho(db)?.publicacaoEmCurso as Record<string, unknown>).sku;
            return ecoDeItem();
          },
        });

        await publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO }));

        expect(naHoraDoEnvio, sku).toBe(carimbo);
      }
    });

    it('(batch-A review) um erro NOSSO depois do envio mantém a trava COM o SKU; a tomada o carrega, e o SKU mudado RECUSA sem busca', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const primeira = clienteFake({
        addItem: () => {
          throw new TypeError('defeito nosso depois do envio');
        },
      });
      await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, primeira), entrada({ linkDocId: RASCUNHO })),
      );
      // KEPT (the crash path — nothing classified it): it expires into `incerta`.
      expect(doRascunho(db)?.publicacaoEmCurso).toMatchObject({ sku: 'CAM-BR' });
      expect(doRascunho(db)).not.toHaveProperty('criacaoIncertaDesde');

      // The operator renames the SKU; the re-publish comes after the lock AND its grace.
      db.seed(`produtos/${PAI}`, { ...db.store[`produtos/${PAI}`]?.data, sku: 'CAM-BR-2' });
      const depois = EXPIRA + AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS;
      const segunda = clienteFake({ addItem: () => ecoDeItem() });
      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, segunda, aoVivo({ agora: () => depois }), resolvedorQueRecusa()),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaAmbigua,
      );
      // ⚠️ Looked up by the CURRENT SKU, the attempt's listing would be skipped and a
      // second add_item sent: here not even the scan runs.
      expect(segunda.ops).toEqual([]);
      expect(doRascunho(db)).toMatchObject({
        publicacaoEmCurso: null,
        criacaoIncertaDesde: AGORA,
        criacaoIncertaSku: 'CAM-BR',
      });
    });

    it('(P5, carried b) o passo do TOKEN do app (nunca chegou à Shopee) ⇒ a trava DEVOLVIDA, SEM carimbo, a classe propaga', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const falha = new ShopeeRefreshEmAndamentoError('lease ocupado', AGORA + 30_000);
      const fake = clienteFake({
        addItem: () => {
          throw falha;
        },
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBe(falha);
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      expect(doRascunho(db)).not.toHaveProperty('criacaoIncertaDesde');
    });

    it('um ShopeeRateLimitError é nao-criado: devolvida + carimbo, e a classe original propaga', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => {
          throw new ShopeeRateLimitError('Shopee respondeu error_limit', {
            code: 'error_limit',
            kind: SHOPEE_ERROR_KIND.burst,
            httpStatus: 200,
            path: '/api/v2/product/add_item',
          });
        },
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeeRateLimitError);
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
      expect(doRascunho(db)).toHaveProperty('falhaPublicacao.erro', 'error_limit');
    });

    it('um erro que NÃO é da Shopee depois do envio começar ⇒ a trava MANTIDA (expira), sem carimbo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => {
          throw new TypeError('defeito do cliente');
        },
      });

      await expect(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      ).rejects.toBeInstanceOf(TypeError);
      expect(doRascunho(db)?.publicacaoEmCurso).toMatchObject({ desde: AGORA });
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
    });

    it('⛔ (K1-14) o token ALHEIO na hora da falha ⇒ NENHUMA escrita: nem a liberação, nem o carimbo sobre quem venceu', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const alheia = travaAlheia(AGORA + 250_000);
      const fake = clienteFake({
        addItem: () => {
          // Another run took the draft while our refused create was in flight.
          db.seed(CAMINHO_RASCUNHO, { ...doRascunho(db), publicacaoEmCurso: alheia });
          throw erroApi('product.error_invalid_price');
        },
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishRejectedError);
      expect(doRascunho(db)?.publicacaoEmCurso).toEqual(alheia);
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      // Ours: the lock and the pre-send SKU stamp. Nothing over the winner.
      expect(escritasNoRascunho(db)).toHaveLength(2);
      expect(logInteiro()).toContain('não é desta execução');
    });
  });

  describe('o write-back #1 REIVINDICA o rascunho', () => {
    it('reivindicado por OUTRO item durante o add_item ⇒ um vínculo NOVO para o nosso; o do outro intocado', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => {
          db.seed(CAMINHO_RASCUNHO, {
            ...doRascunho(db),
            item_id: ITEM_ALHEIO,
            publicacaoEmCurso: null,
          });
          return ecoDeItem();
        },
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).not.toBe(RASCUNHO);
      expect(doRascunho(db)?.item_id).toBe(ITEM_ALHEIO);
      expect(doRascunho(db, `${COLECAO}/${String(r?.linkDocId)}`)).toMatchObject({
        item_id: ITEM_ID,
      });
      expect(db.idsEm(COLECAO)).toHaveLength(2);
    });

    it('APAGADO durante o add_item ⇒ um vínculo novo — o anúncio existe e nunca fica órfão', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => {
          delete db.store[CAMINHO_RASCUNHO];
          return ecoDeItem();
        },
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).not.toBe(RASCUNHO);
      expect(doRascunho(db, `${COLECAO}/${String(r?.linkDocId)}`)).toMatchObject({
        item_id: ITEM_ID,
      });
    });

    it('uma recusa DEPOIS da reivindicação carimba o vínculo reivindicado (o carimbo de sempre); a trava já é null', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db);
      semearRascunho(db);
      const fake = clienteFake({
        addItem: () => ecoDeItem(),
        initTierVariation: () => {
          throw erroApi(
            'product.error_param',
            'Shopee: Model tier_index error',
            '/api/v2/product/init_tier_variation',
          );
        },
      });

      await expect(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      ).rejects.toMatchObject({ etapa: 'init_tier_variation' });
      expect(doRascunho(db)).toMatchObject({
        item_id: ITEM_ID,
        publicacaoEmCurso: null,
        falhaPublicacao: expect.objectContaining({ etapa: 'init_tier_variation' }),
      });
    });
  });

  describe('D15 na publicação (K1-4) — o segundo anúncio é conferido onde ele acontece', () => {
    it('dois rascunhos da conta: publicar A ⇒ 409 CONTA_JA_TEM_ANUNCIO nomeando B, zero chamadas, a trava de A devolvida', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      semearRascunho(db, {}, IRMAO);
      const fake = clienteFake();

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo(), resolvedorQueRecusa()),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.contaJaTemAnuncio,
      );
      expect((err as ConflitoDeRascunhoShopeeError).vinculos).toEqual([
        { linkDocId: IRMAO, itemId: null, rascunho: true },
      ]);
      expect(fake.ops).toEqual([]);
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
    });

    it('⛔ quase-par: B REMOVIDO ⇒ publica sem confirmação', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      db.seed(CAMINHO_IRMAO, {
        contaProdutoShopeeOuterRef: REF_CONTA,
        item_id: ITEM_ALHEIO,
        estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido,
      });
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).toBe(RASCUNHO);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('com confirmarSegundoAnuncio ⇒ publica ao lado de B', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      semearRascunho(db, {}, IRMAO);
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo({ confirmarSegundoAnuncio: true })),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).toBe(RASCUNHO);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('⛔ B TRAVADO ⇒ 409 EM_ANDAMENTO MESMO com a confirmação — zero chamadas', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      semearRascunho(db, { publicacaoEmCurso: travaAlheia(AGORA + 20_000) }, IRMAO);
      const fake = clienteFake();

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ confirmarSegundoAnuncio: true })),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento,
      );
      expect((err as ConflitoDeRascunhoShopeeError).vinculos).toEqual([
        { linkDocId: IRMAO, itemId: null, rascunho: true },
      ]);
      expect(fake.ops).toEqual([]);
    });
  });

  describe('P5 — o rascunho INCERTO é procurado (ENSURE) antes de qualquer add_item', () => {
    const DESDE_VELHO = AGORA - 600_000;

    it('UM achado ⇒ ADOTADO no MESMO documento: ZERO add_item, update_item + o leg de modelos + a RELISTAGEM (retomandoCriacao)', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db);
      semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
      let leiturasDeModelo = 0;
      const fake = clienteFake({
        getItemList: () => listaDaJanela([ITEM_ID]),
        getItemBaseInfo: () => baseInfo([achadoNaJanela(ITEM_ID)]),
        updateItem: () => ecoDeItem(),
        // The lost attempt left the listing model-less: the FRESH read is empty.
        getModelList: () => (leiturasDeModelo++ < 2 ? modelList([]) : modelList()),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(fake.ops).not.toContain('add_item');
      expect(fake.ops.filter((o) => o === 'update_item')).toHaveLength(1);
      expect(fake.ops).toContain('init_tier_variation');
      // ⚠️ The resumed create is re-listed — an ordinary update never is.
      expect(fake.ops).toContain('unlist_item');
      expect(fake.ops.indexOf('get_item_list')).toBeLessThan(fake.ops.indexOf('update_item'));
      expect(r).toMatchObject({ itemId: ITEM_ID, linkDocId: RASCUNHO, ehAtualizacao: true });
      expect(r?.relistagem).toBe('unlist');
      expect(r?.plano.relistagem).not.toBeNull();
      expect(db.idsEm(COLECAO)).toEqual([RASCUNHO]);
      expect(doRascunho(db)).toMatchObject({
        item_id: ITEM_ID,
        publicacaoEmCurso: null,
        criacaoIncertaDesde: null,
      });
    });

    it('⛔ quase-par: a MESMA republicação COM filhos de um anúncio comum (sem adoção) NÃO re-lista', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearFilho(db);
      semearLink(db);
      const fake = clienteFake({ updateItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        deps(db, fake, { resolvedorDeImagens: resolvedorFake().resolvedor }),
        entrada({ linkDocId: LINK_PAI }),
      );

      expect(fake.ops).not.toContain('unlist_item');
      expect(r?.plano.relistagem).toBeNull();
    });

    it('a busca COMPLETA não acha nada ⇒ add_item, e o registro é LIMPO antes dele (a reivindicação o mantém null)', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
      const fake = clienteFake({
        getItemList: () => listaDaJanela([]),
        addItem: () => ecoDeItem(),
      });
      const g = gravador(db);

      const r = await publicarAnuncioShopee(
        depsDoRascunho(g.db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops.indexOf('get_item_list')).toBeLessThan(fake.ops.indexOf('add_item'));
      const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
      expect(patches[0]).toMatchObject({ criacaoIncertaDesde: DESDE_VELHO });
      expect(patches[1]).toEqual({ criacaoIncertaDesde: null, criacaoIncertaSku: null });
      expect(doRascunho(db)).toMatchObject({ item_id: ITEM_ID, criacaoIncertaDesde: null });
    });

    it('(K1-11) o produto COM SKU e confirmarCriacaoIncerta: a busca RODA mesmo assim — a flag nunca pula a busca', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
      const fake = clienteFake({
        getItemList: () => listaDaJanela([]),
        addItem: () => ecoDeItem(),
      });

      await publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo({ confirmarCriacaoIncerta: true })),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(fake.ops.filter((o) => o === 'get_item_list')).toHaveLength(1);
    });

    /**
     * #1911 batch-B review R4-1369-fold#0 (Lucas §I1): the web's adoption exit
     * promised «não cria outro». Between its 422 and the click the listing was
     * linked to ANOTHER produto (an import minted one for it); the bare flag
     * would then have sent `add_item` — a second listing behind a label that
     * promised none. The expectation makes THIS publish's fresh scan decide.
     */
    describe('(§I1) a atestação com a EXPECTATIVA — decidida na busca desta publicação', () => {
      const OUTRO_PRODUTO = 'prod-outro';

      function vinculadoAOutro(db: FakeDb): void {
        db.seed(`produtos/${OUTRO_PRODUTO}/prodshopee/link-outro`, {
          contaProdutoShopeeOuterRef: REF_CONTA,
          item_id: ITEM_ID,
        });
      }

      function lojaDaJanela(over: Partial<OpcoesCliente> = {}): ClienteFake {
        return clienteFake({
          getItemList: () => listaDaJanela([ITEM_ID]),
          getItemBaseInfo: () => baseInfo([achadoNaJanela(ITEM_ID)]),
          addItem: () => ecoDeItem(),
          updateItem: () => ecoDeItem(),
          ...over,
        });
      }

      it('⛔ adoção esperada, mas o anúncio foi vinculado a OUTRO produto desde a recusa ⇒ 422, ZERO add_item, NADA adotado', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
        vinculadoAOutro(db);
        const fake = lojaDaJanela();

        const err = await falhaDe(
          publicarAnuncioShopee(
            depsDoRascunho(
              db,
              fake,
              aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [ITEM_ID] }),
            ),
            entrada({ linkDocId: RASCUNHO }),
          ),
        );

        expect(err).toBeInstanceOf(ShopeePublishBlockedError);
        expect((err as ShopeePublishBlockedError).problemas[0]).toMatchObject({
          motivo: MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaJaVinculada,
          acao: {
            tipo: 'importar',
            itemIds: [ITEM_ID],
            vinculados: [{ itemId: ITEM_ID, produtoId: OUTRO_PRODUTO }],
          },
        });
        expect(fake.ops).not.toContain('add_item');
        expect(fake.ops).not.toContain('update_item');
        expect(doRascunho(db)).toMatchObject({
          item_id: null,
          publicacaoEmCurso: null,
          criacaoIncertaDesde: DESDE_VELHO,
        });
      });

      it('⛔ quase-par (o defeito que o review achou): a MESMA cena com a flag NUA cria o segundo anúncio — o sentido da CLI, mantido', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
        vinculadoAOutro(db);
        const fake = lojaDaJanela();

        await publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ confirmarCriacaoIncerta: true })),
          entrada({ linkDocId: RASCUNHO }),
        );

        expect(fake.ops).toContain('add_item');
      });

      it('adoção esperada e o anúncio ainda LIVRE ⇒ adotado: ZERO add_item, um update_item', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearFilho(db);
        semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
        let leiturasDeModelo = 0;
        const fake = lojaDaJanela({
          getModelList: () => (leiturasDeModelo++ < 2 ? modelList([]) : modelList()),
        });

        const r = await publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [ITEM_ID] }),
          ),
          entrada({ linkDocId: RASCUNHO }),
        );

        expect(fake.ops).not.toContain('add_item');
        expect(fake.ops.filter((o) => o === 'update_item')).toHaveLength(1);
        expect(r).toMatchObject({ itemId: ITEM_ID, linkDocId: RASCUNHO, ehAtualizacao: true });
      });

      it('criação esperada [] e o anúncio ainda vinculado a outro ⇒ o add_item SEGUE (o segundo anúncio de propósito)', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
        vinculadoAOutro(db);
        const fake = lojaDaJanela();

        const r = await publicarAnuncioShopee(
          depsDoRascunho(
            db,
            fake,
            aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [] }),
          ),
          entrada({ linkDocId: RASCUNHO }),
        );

        expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
        expect(r?.itemId).toBe(ITEM_ID);
      });

      it('⛔ criação esperada [], mas o anúncio está LIVRE agora ⇒ 422, ZERO add_item e ZERO update_item (nunca sobrescreve)', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, { criacaoIncertaDesde: DESDE_VELHO });
        const fake = lojaDaJanela();

        const err = await falhaDe(
          publicarAnuncioShopee(
            depsDoRascunho(
              db,
              fake,
              aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [] }),
            ),
            entrada({ linkDocId: RASCUNHO }),
          ),
        );

        expect((err as ShopeePublishBlockedError).motivo).toBe(
          MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaJaVinculada,
        );
        expect(fake.ops).not.toContain('add_item');
        expect(fake.ops).not.toContain('update_item');
        expect(doRascunho(db)).toMatchObject({ item_id: null, criacaoIncertaDesde: DESDE_VELHO });
      });

      /**
       * Round 2 (Lucas §I1: anything else ⇒ refuse, nothing sent). Between the
       * refusal the operator attested and the click, another run's complete
       * look-up cleared the record and then created nothing: the draft reads
       * `livre`. Before, the expectation was dropped there and the FIRST
       * create ran — with no same-SKU listing in the conta, `add_item` went
       * out although an ADOPTION was promised.
       */
      it('⛔ adoção esperada, mas o rascunho voltou a LIVRE (o registro sumiu desde a recusa) ⇒ 422, ZERO chamadas à Shopee, ZERO escritas', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({ addItem: () => ecoDeItem() });

        const err = await falhaDe(
          publicarAnuncioShopee(
            depsDoRascunho(
              db,
              fake,
              aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [ITEM_ID] }),
            ),
            entrada({ linkDocId: RASCUNHO }),
          ),
        );

        expect(err).toBeInstanceOf(ShopeePublishBlockedError);
        const problema = (err as ShopeePublishBlockedError).problemas[0];
        // Round 4: its OWN slug — never `-ja-vinculada`'s acao-less row (a look-up that ran).
        expect(problema?.motivo).toBe(MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaEncerrada);
        expect(problema).not.toHaveProperty('acao');
        expect(fake.ops).toEqual([]);
        expect(escritasNoRascunho(db)).toEqual([]);
        expect(doRascunho(db)?.item_id).toBeNull();
        expect(doRascunho(db)).not.toHaveProperty('publicacaoEmCurso');
      });

      it('⛔ quase-par: o MESMO rascunho livre com a flag NUA (a CLI) ⇒ a primeira criação segue — um add_item', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({ addItem: () => ecoDeItem() });

        const r = await publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ confirmarCriacaoIncerta: true })),
          entrada({ linkDocId: RASCUNHO }),
        );

        expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
        expect(r?.itemId).toBe(ITEM_ID);
      });

      it('⛔ criação esperada [] num rascunho que voltou a LIVRE ⇒ recusada também: ZERO add_item, ZERO escritas', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({ addItem: () => ecoDeItem() });

        const err = await falhaDe(
          publicarAnuncioShopee(
            depsDoRascunho(
              db,
              fake,
              aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: [] }),
            ),
            entrada({ linkDocId: RASCUNHO }),
          ),
        );

        expect((err as ShopeePublishBlockedError).motivo).toBe(
          MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaEncerrada,
        );
        expect(fake.ops).not.toContain('add_item');
        expect(escritasNoRascunho(db)).toEqual([]);
      });

      /**
       * Round 4 — Lucas §I4 (2026-11-03). Between the refusal the operator
       * attested and the click, ANOTHER run adopted (or claimed) the draft:
       * the link now records a listing. Before, the reservation's first read
       * answered `nao-e-rascunho` and the publish went on as an `update_item`
       * — neither the adoption nor the create that was confirmed. Now the
       * loop's own 409 `JA_PUBLICADO`, with nothing sent and nothing written.
       */
      function adotadoPorOutraExecucao(db: FakeDb): void {
        semearRascunho(db, { item_id: ITEM_ID, estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo });
      }

      it('⛔ (§I4) [L] ou [] num vínculo que outra execução ADOTOU/REIVINDICOU ⇒ 409 JA_PUBLICADO: ZERO chamadas à Shopee (nem update_item, nem add_item), ZERO escritas', async () => {
        for (const esperado of [[ITEM_ID], []]) {
          const db = new FakeDb();
          semearCatalogo(db);
          adotadoPorOutraExecucao(db);
          const antes = doRascunho(db);
          const fake = clienteFake({ addItem: () => ecoDeItem(), updateItem: () => ecoDeItem() });

          const err = await falhaDe(
            publicarAnuncioShopee(
              depsDoRascunho(
                db,
                fake,
                aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: esperado }),
              ),
              entrada({ linkDocId: RASCUNHO }),
            ),
          );

          const caso = JSON.stringify(esperado);
          expect(err, caso).toBeInstanceOf(ConflitoDeRascunhoShopeeError);
          expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
            CODIGO_RASCUNHO_SHOPEE.jaPublicado,
          );
          expect((err as ConflitoDeRascunhoShopeeError).linkDocId).toBe(RASCUNHO);
          expect(fake.ops, caso).toEqual([]);
          expect(db.writes, caso).toEqual([]);
          expect(doRascunho(db)).toEqual(antes);
        }
      });

      it('⛔ quase-par (§I4): o MESMO vínculo com a flag NUA, ou sem flag nenhuma ⇒ a atualização de sempre — um update_item, nenhum add_item', async () => {
        for (const controles of [
          aoVivo({ confirmarCriacaoIncerta: true }),
          aoVivo({ confirmarCriacaoIncerta: true, criacaoIncertaAdota: null }),
          aoVivo(),
        ]) {
          const db = new FakeDb();
          semearCatalogo(db);
          adotadoPorOutraExecucao(db);
          const fake = clienteFake({ addItem: () => ecoDeItem(), updateItem: () => ecoDeItem() });

          const r = await publicarAnuncioShopee(
            depsDoRascunho(db, fake, controles),
            entrada({ linkDocId: RASCUNHO }),
          );

          const caso = JSON.stringify(controles);
          expect(r?.ehAtualizacao, caso).toBe(true);
          expect(
            fake.ops.filter((o) => o === 'update_item'),
            caso,
          ).toHaveLength(1);
          expect(fake.ops, caso).not.toContain('add_item');
          expect(escritasNoRascunho(db).some((p) => 'publicacaoEmCurso' in p)).toBe(false);
        }
      });
    });

    it('o caminho da QUEDA: trava CARIMBADA vencida além da carência e SEM registro ⇒ a busca abre a janela no desde da trava VELHA', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      // Stamped by its run's pre-send re-read: that run may have SENT.
      const velha = { ...travaAlheia(AGORA - AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS), sku: 'CAM-BR' };
      semearRascunho(db, { publicacaoEmCurso: velha });
      const vistos: GetItemListParams[] = [];
      const fake = clienteFake({
        getItemList: (p) => {
          vistos.push(p);
          return listaDaJanela([]);
        },
        addItem: () => ecoDeItem(),
      });

      await publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO }));

      expect(vistos[0]?.updateTimeFromS).toBe(inicioDaJanelaDaCriacaoShopeeS(velha.desde));
      const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
      expect(patches[0]).toMatchObject({
        criacaoIncertaDesde: velha.desde,
        criacaoIncertaSku: 'CAM-BR',
      });
    });

    describe('⛔ (batch-A review, 2026-10-28) a trava que o run NUNCA carimbou: ele morreu ANTES do envio', () => {
      /** A listing a year OLDER than any attempt window: ENSURE's window never reaches it. */
      const ANTIGO = linhaDeLeitura({
        item_id: ITEM_ALHEIO,
        item_sku: 'CAM-BR',
        create_time: Math.floor(AGORA / 1000) - 365 * 86_400,
        tag: { kit: false },
      });

      it('vencida (expiraEm == agora), sem registro, + um anúncio ANTIGO sem vínculo com o SKU ⇒ SEM busca da janela: a primeira criação varre a loja inteira e RECUSA — ZERO add_item, nenhum registro gravado', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        // Before the fix: the grace, then `incerta` ⇒ ENSURE from the old
        // `desde`, which never sees ANTIGO ⇒ the first-create check skipped
        // for the SKU ENSURE searched ⇒ a duplicate `add_item`.
        semearRascunho(db, { publicacaoEmCurso: travaAlheia(AGORA) });
        const vistos: GetItemListParams[] = [];
        const fake = clienteFake({
          getItemList: (p) => {
            vistos.push(p);
            return listaDaJanela([ITEM_ALHEIO]);
          },
          getItemBaseInfo: (p) =>
            baseInfo(p.itemIds.map((id) => (id === ITEM_ALHEIO ? ANTIGO : null))),
          addItem: () => ecoDeItem(),
        });

        const err = await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        expect((err as ShopeePublishBlockedError).motivo).toBe(
          MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
        );
        // ONE walk, UN-narrowed: P5b's — never ENSURE's `update_time_from` window.
        expect(vistos).toHaveLength(1);
        expect(vistos[0]).not.toHaveProperty('updateTimeFromS');
        expect(fake.ops).not.toContain('add_item');
        const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
        expect(patches.some((p) => 'criacaoIncertaDesde' in p || 'criacaoIncertaSku' in p)).toBe(
          false,
        );
        expect(doRascunho(db)).toMatchObject({ item_id: null, publicacaoEmCurso: null });
        expect(doRascunho(db)?.criacaoIncertaDesde ?? null).toBeNull();
      });

      it('⛔ o DUPLICADO em si (verificador): a trava sem carimbo vencida ALÉM da carência, sem registro, + o anúncio ANTIGO ⇒ a primeira criação RECUSA — nunca a busca da janela seguida de add_item', async () => {
        // Past the grace the OLD rule read this lock `incerta`: the takeover
        // recorded its `desde`, ENSURE walked only "updated since" (ANTIGO is
        // outside the window ⇒ `prosseguir`), the first-create check was
        // skipped for the SKU ENSURE searched, and `add_item` created a
        // SECOND listing beside ANTIGO. The fixture's list answers ANTIGO to
        // ANY walk, so only the window check could have hidden it.
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, {
          publicacaoEmCurso: travaAlheia(AGORA - AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS),
        });
        const vistos: GetItemListParams[] = [];
        const fake = clienteFake({
          getItemList: (p) => {
            vistos.push(p);
            return listaDaJanela([ITEM_ALHEIO]);
          },
          getItemBaseInfo: (p) =>
            baseInfo(p.itemIds.map((id) => (id === ITEM_ALHEIO ? ANTIGO : null))),
          addItem: () => ecoDeItem(),
        });

        const err = await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        expect(fake.ops).not.toContain('add_item');
        expect((err as ShopeePublishBlockedError).motivo).toBe(
          MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
        );
        expect(vistos.map((p) => p.updateTimeFromS ?? null)).toEqual([null]);
        const patches = db.patches.filter((p) => p.path === CAMINHO_RASCUNHO).map((p) => p.patch);
        expect(patches.some((p) => 'criacaoIncertaDesde' in p || 'criacaoIncertaSku' in p)).toBe(
          false,
        );
        expect(doRascunho(db)).toMatchObject({ item_id: null, publicacaoEmCurso: null });
      });

      it('⛔ NEAR-MISS: a MESMA trava sem carimbo, 1 ms antes de vencer ⇒ 409 EM_ANDAMENTO, ZERO chamadas à Shopee', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, { publicacaoEmCurso: travaAlheia(AGORA + 1) });
        const fake = clienteFake({ addItem: () => ecoDeItem() });

        const err = await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
          CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento,
        );
        expect(fake.ops).toEqual([]);
      });

      it('⛔ NEAR-MISS: a trava sem carimbo num rascunho COM registro ⇒ ENSURE da janela do REGISTRO, como sempre', async () => {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, {
          publicacaoEmCurso: travaAlheia(AGORA),
          criacaoIncertaDesde: DESDE_VELHO,
          criacaoIncertaSku: 'CAM-BR',
        });
        const vistos: GetItemListParams[] = [];
        const fake = clienteFake({
          getItemList: (p) => {
            vistos.push(p);
            return listaDaJanela([]);
          },
          addItem: () => ecoDeItem(),
        });

        await publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO }));

        expect(vistos[0]?.updateTimeFromS).toBe(inicioDaJanelaDaCriacaoShopeeS(DESDE_VELHO));
      });
    });
  });

  describe('P5b (Lucas, 2026-10-26) — a PRIMEIRA criação procura um anúncio da conta com o MESMO SKU', () => {
    const OUTRO_PRODUTO = 'prod-outro';

    /** An ORDINARY listing of the shop carrying `sku`. */
    function anuncioDaLoja(itemId: number, sku: string | null): Record<string, unknown> {
      return linhaDeLeitura({ item_id: itemId, item_sku: sku, tag: { kit: false } });
    }

    /**
     * A shop holding `linhas` (one complete page) — and, for the read-back of a
     * create that does go out, the created listing `ITEM_ID` itself.
     */
    function lojaCom(
      linhas: readonly Record<string, unknown>[],
    ): Pick<OpcoesCliente, 'getItemList' | 'getItemBaseInfo'> {
      return {
        getItemList: () => listaDaJanela(linhas.map((l) => l.item_id as number)),
        getItemBaseInfo: (p) =>
          baseInfo(
            p.itemIds.map(
              (id) =>
                linhas.find((l) => l.item_id === id) ?? (id === ITEM_ID ? linhaDeLeitura() : null),
            ),
          ),
      };
    }

    function semearVinculoDe(db: FakeDb, produtoId: string, itemId: number): void {
      db.seed(`produtos/${produtoId}/prodshopee/link-${produtoId}`, {
        contaProdutoShopeeOuterRef: REF_CONTA,
        item_id: itemId,
        estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
      });
    }

    it('um anúncio da conta com o SKU e SEM vínculo ⇒ 422 anuncio-existente-sem-vinculo (importar), ZERO add_item, a trava devolvida SEM carimbo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      const bloqueio = err as ShopeePublishBlockedError;
      expect(bloqueio.motivo).toBe(MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo);
      expect(bloqueio.itemId).toBeNull();
      expect(bloqueio.problemas).toEqual([
        expect.objectContaining({
          campo: 'item_sku',
          acao: {
            tipo: TIPO_ACAO_SUGERIDA_PUBLICACAO_SHOPEE.importar,
            itemIds: [ITEM_ALHEIO],
            vinculados: [],
          },
        }),
      ]);
      expect(fake.ops).not.toContain('add_item');
      // Immediately before the send: the look-up's two reads are the LAST calls.
      expect(fake.ops.slice(-2)).toEqual(['get_item_list', 'get_item_base_info']);
      const rascunho = doRascunho(db);
      expect(rascunho).toMatchObject({ item_id: null, publicacaoEmCurso: null });
      expect(rascunho?.falhaPublicacao ?? null).toBeNull();
      expect(rascunho?.criacaoIncertaDesde ?? null).toBeNull();
      expect(db.idsEm(COLECAO)).toEqual([RASCUNHO]);
    });

    it("⛔ quase-par: o MESMO SKU noutra CAIXA ('cam-br') não é o mesmo ⇒ publica (um add_item, DEPOIS da busca)", async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'cam-br')]),
        addItem: () => ecoDeItem(),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
      expect(fake.ops.indexOf('get_item_list')).toBeLessThan(fake.ops.indexOf('add_item'));
    });

    it("o SKU do produto com espaços nas pontas (' CAM-BR ') É o do anúncio 'CAM-BR' ⇒ recusa — o corpo envia o aparado", async () => {
      const db = new FakeDb();
      semearCatalogo(db, { sku: ' CAM-BR ' });
      semearRascunho(db);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
      );
      expect(fake.ops).not.toContain('add_item');
    });

    it('vinculado a ESTE produto (o segundo anúncio do D15, confirmado) ⇒ publica ao lado dele', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      semearVinculoDe(db, PAI, ITEM_ALHEIO);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo({ confirmarSegundoAnuncio: true })),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).toBe(RASCUNHO);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('⛔ quase-par: o MESMO anúncio vinculado a OUTRO produto ⇒ 422 anuncio-existente-de-outro-produto, mesmo com a confirmação do segundo anúncio', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      semearVinculoDe(db, OUTRO_PRODUTO, ITEM_ALHEIO);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ confirmarSegundoAnuncio: true })),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteDeOutroProduto,
      );
      expect((err as ShopeePublishBlockedError).problemas[0]?.acao).toEqual({
        tipo: TIPO_ACAO_SUGERIDA_PUBLICACAO_SHOPEE.importar,
        itemIds: [ITEM_ALHEIO],
        vinculados: [{ itemId: ITEM_ALHEIO, produtoId: OUTRO_PRODUTO }],
      });
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
    });

    it('um produto SEM SKU ⇒ NENHUM get_item_list (nada a comparar), e o add_item sai', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { sku: null });
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops).not.toContain('get_item_list');
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('as chamadas da busca contam em chamadasShopee: o MESMO publish com SKU custa as DUAS leituras a mais', async () => {
      async function chamadas(sku: string | null): Promise<number> {
        const db = new FakeDb();
        semearCatalogo(db, { sku });
        semearRascunho(db);
        const fake = clienteFake({
          ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'OUTRO-SKU')]),
          addItem: () => ecoDeItem(),
        });
        const r = await publicarAnuncioShopee(
          depsDoRascunho(db, fake),
          entrada({ linkDocId: RASCUNHO }),
        );
        return r?.chamadasShopee ?? -1;
      }
      expect((await chamadas('CAM-BR')) - (await chamadas(null))).toBe(2);
    });

    it('uma falha da Shopee na busca ⇒ a MESMA instância propaga (o braço do kit): ZERO add_item, a trava devolvida, sem carimbo nem registro de incerteza', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const falha = new ShopeeNetworkError('caiu');
      const fake = clienteFake({
        getItemList: () => {
          throw falha;
        },
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      // Never classified as an `add_item` outcome: a network error THERE would be
      // the 202 (`incerto`) with the lock kept and the attempt recorded.
      expect(err).toBe(falha);
      expect(fake.ops).not.toContain('add_item');
      const rascunho = doRascunho(db);
      expect(rascunho?.publicacaoEmCurso).toBeNull();
      expect(rascunho?.falhaPublicacao ?? null).toBeNull();
      expect(rascunho?.criacaoIncertaDesde ?? null).toBeNull();
    });

    it('uma busca INCOMPLETA (um cursor que não avança) ⇒ 422 busca-de-anuncio-existente-incompleta, ZERO add_item', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        getItemList: () =>
          shopeeItemListPayloadSchema.parse({
            item: [],
            total_count: 0,
            has_next_page: true,
            next_offset: null,
            next: '',
          }),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.buscaDeAnuncioExistenteIncompleta,
      );
      expect(fake.ops).not.toContain('add_item');
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
    });

    it('⚠️ um rascunho INCERTO roda o ENSURE e NÃO esta busca (Lucas): um anúncio SEM vínculo criado ANTES da janela não recusa — UM get_item_list só', async () => {
      // The residual this decision accepts, pinned: ENSURE's window ignores a
      // listing created before the attempt, and the first create's look-up —
      // which would refuse it — does not run on that path.
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
      const velho = linhaDeLeitura({
        item_id: ITEM_ALHEIO,
        item_sku: 'CAM-BR',
        create_time: Math.floor((AGORA - 86_400_000) / 1000),
        tag: { kit: false },
      });
      const fake = clienteFake({ ...lojaCom([velho]), addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'get_item_list')).toHaveLength(1);
    });

    /* ---- batch-A review: a listed row with NO base row is a doubt ---------- */

    it('⛔ (batch-A) um anúncio LISTADO cuja base a Shopee não devolveu ⇒ 422 busca-de-anuncio-existente-incompleta nomeando-o, ZERO add_item, trava devolvida sem carimbo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        getItemList: () => listaDaJanela([ITEM_ALHEIO]),
        // Only the created listing's read-back would answer; ITEM_ALHEIO never does.
        getItemBaseInfo: (p) =>
          baseInfo(p.itemIds.map((id) => (id === ITEM_ID ? linhaDeLeitura() : null))),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      const bloqueio = err as ShopeePublishBlockedError;
      expect(bloqueio.motivo).toBe(MOTIVO_PUBLICACAO_BLOQUEADA.buscaDeAnuncioExistenteIncompleta);
      expect(bloqueio.problemas[0]?.mensagem).toContain(String(ITEM_ALHEIO));
      expect(fake.ops).not.toContain('add_item');
      const rascunho = doRascunho(db);
      expect(rascunho).toMatchObject({ item_id: null, publicacaoEmCurso: null });
      expect(rascunho?.falhaPublicacao ?? null).toBeNull();
    });

    it('⛔ quase-par (batch-A): o MESMO anúncio listado, com a base DEVOLVIDA e OUTRO SKU ⇒ publica', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'OUTRO-SKU')]),
        addItem: () => ecoDeItem(),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    /* ---- batch-A review: ENSURE covers ONLY the fold it searched ----------- */

    /**
     * Renames the produto's SKU right AFTER the first read of it that follows
     * the lock write — ENSURE's read — so `preparar`'s later read (and the body)
     * carries `novoSku`: the race the reservation's `skuBuscadoNaReserva` closes.
     */
    function renomearSkuDepoisDoEnsure(db: FakeDb, novoSku: string | null): void {
      let travado = false;
      let renomeado = false;
      const patches = db.patches.push.bind(db.patches);
      db.patches.push = (...e) => {
        for (const w of e) {
          const trava = (w.patch as Record<string, unknown>).publicacaoEmCurso;
          if (w.path === CAMINHO_RASCUNHO && trava !== null && trava !== undefined) travado = true;
        }
        return patches(...e);
      };
      const leituras = db.opLog.push.bind(db.opLog);
      db.opLog.push = (...e) => {
        const n = leituras(...e);
        if (
          travado &&
          !renomeado &&
          e.some((o) => o.op === 'get' && o.path === `produtos/${PAI}`)
        ) {
          renomeado = true;
          db.seed(`produtos/${PAI}`, { ...db.store[`produtos/${PAI}`]!.data, sku: novoSku });
        }
        return n;
      };
    }

    it('⛔ (batch-A) o SKU RENOMEADO entre a reserva (ENSURE buscou CAM-BR) e o preparar (o corpo envia CAM-NOVO), com um anúncio SEM vínculo de CAM-NOVO ⇒ 422 anuncio-existente-sem-vinculo, ZERO add_item', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
      renomearSkuDepoisDoEnsure(db, 'CAM-NOVO');
      // ENSURE ignores it (another REPORTED SKU); the first create's look-up must not.
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-NOVO')]),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
      );
      expect((err as ShopeePublishBlockedError).problemas[0]?.acao).toMatchObject({
        itemIds: [ITEM_ALHEIO],
      });
      expect(fake.ops).not.toContain('add_item');
      // ENSURE's walk, THEN the body's.
      expect(fake.ops.filter((o) => o === 'get_item_list')).toHaveLength(2);
      expect(doRascunho(db)?.publicacaoEmCurso).toBeNull();
    });

    it("⛔ quase-par (batch-A): o SKU NÃO mudou — o produto ' CAM-BR ' (com espaços) e o corpo 'CAM-BR' são a MESMA dobra ⇒ UMA busca só (a do ENSURE), e publica", async () => {
      const db = new FakeDb();
      semearCatalogo(db, { sku: '  CAM-BR ' });
      semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
      // A same-SKU listing created BEFORE the window: ENSURE ignores it, and the
      // first create's look-up — which would refuse it — must not run again.
      const velho = linhaDeLeitura({
        item_id: ITEM_ALHEIO,
        item_sku: 'CAM-BR',
        create_time: Math.floor((AGORA - 86_400_000) / 1000),
        tag: { kit: false },
      });
      const fake = clienteFake({ ...lojaCom([velho]), addItem: () => ecoDeItem() });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops.filter((o) => o === 'get_item_list')).toHaveLength(1);
      expect(fake.corpos[0]?.item_sku).toBe('CAM-BR');
    });

    it('⛔ (batch-A) o caminho ATESTADO sem SKU (ENSURE não buscou nada) + um SKU que aparece antes do preparar ⇒ a busca roda no CORPO: 422 anuncio-existente-sem-vinculo', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { sku: null });
      semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
      renomearSkuDepoisDoEnsure(db, 'CAM-BR');
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(db, fake, aoVivo({ confirmarCriacaoIncerta: true })),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
      );
      expect(fake.ops).not.toContain('add_item');
      // ENSURE never scanned (SKU-less, attested): the ONE walk is the body's.
      expect(fake.ops.filter((o) => o === 'get_item_list')).toHaveLength(1);
    });

    it('(batch-A) aplicarPublicacao compara na DOBRA: um corpo com espaços nas pontas é a busca já feita; OUTRA dobra roda a busca no corpo', async () => {
      async function aplicarCom(skuJaBuscado: string | null) {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const fake = clienteFake({
          ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
          addItem: () => ecoDeItem(),
        });
        const controles = aoVivo();
        const d = deps(db, fake, { aoVivo: controles });
        const travada = await reservarRascunhoShopee(
          asDb(db),
          { integracaoId: INTEGRACAO, produtoId: PAI, linkDocId: RASCUNHO },
          controles,
          { client: fake.client, nowMs: AGORA },
        );
        if (travada.tipo !== 'travada') throw new Error('fixture: o rascunho deveria travar');
        const { plano } = await planejar(db, fake, {}, { linkDocId: RASCUNHO });
        // A body the planner never builds (it trims), pinned on purpose: the
        // comparison lives in the fold's space, never the raw string's.
        const acolchoado: PlanoPublicacao = {
          ...plano,
          item: { ...plano.item, criar: { ...plano.item.criar, item_sku: ' CAM-BR ' } },
        };
        const ops = fake.ops.length;
        const r = await aplicarPublicacao(d, acolchoado, {
          reserva: travada.reserva,
          controles,
          skuJaBuscado,
        }).then(
          (v) => v,
          (e: unknown) => e,
        );
        return { r, buscas: fake.ops.slice(ops).filter((o) => o === 'get_item_list').length };
      }

      const mesma = await aplicarCom('CAM-BR');
      expect(mesma.buscas).toBe(0);
      expect(mesma.r).toMatchObject({ itemId: ITEM_ID });

      // ⛔ quase-par: ENSURE searched ANOTHER fold ⇒ the body is looked up — and refused.
      const outra = await aplicarCom('CAM-VELHO');
      expect(outra.buscas).toBe(1);
      expect((outra.r as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
      );
    });

    it('⛔ quase-par (batch-A): o caminho ATESTADO sem SKU e o corpo também SEM SKU ⇒ a busca do corpo custa ZERO chamadas, e o add_item sai', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { sku: null });
      semearRascunho(db, { criacaoIncertaDesde: AGORA - 600_000 });
      const fake = clienteFake({
        ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]),
        addItem: () => ecoDeItem(),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake, aoVivo({ confirmarCriacaoIncerta: true })),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.itemId).toBe(ITEM_ID);
      expect(fake.ops).not.toContain('get_item_list');
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
    });

    it('⛔ o DRY RUN (preparar + planejar) nunca busca: nenhum get_item_list', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ ...lojaCom([anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR')]) });

      const { plano } = await planejar(db, fake, {}, { linkDocId: RASCUNHO });

      expect(plano.ehAtualizacao).toBe(false);
      expect(fake.ops).not.toContain('get_item_list');
    });

    describe('⏱️ a busca para ANTES do prazo da requisição (batch-A review, 2026-10-28)', () => {
      /**
       * A shop of `paginas` whose `get_item_list` / `get_item_base_info`
       * each advance the route's clock by 1 ms — so with the request deadline
       * `AGORA + MARGEM + k` exactly k of THOSE calls fit (every other read of
       * the run leaves the clock alone).
       */
      function lojaNoRelogio(
        paginas: readonly (readonly Record<string, unknown>[])[],
        relogioDaRota: { t: number },
      ): Pick<OpcoesCliente, 'getItemList' | 'getItemBaseInfo'> {
        const todas = paginas.flat();
        return {
          getItemList: (p) => {
            relogioDaRota.t += 1;
            const i = p.offset / 100;
            const ha = i + 1 < paginas.length;
            return shopeeItemListPayloadSchema.parse({
              item: (paginas[i] ?? []).map((l) => ({
                item_id: l.item_id,
                item_status: 'NORMAL',
                update_time: Math.floor(AGORA / 1000),
                tag: { kit: false },
              })),
              total_count: todas.length,
              has_next_page: ha,
              next_offset: ha ? (i + 1) * 100 : null,
              next: '',
            });
          },
          getItemBaseInfo: (p) => {
            relogioDaRota.t += 1;
            return baseInfo(p.itemIds.map((id) => todas.find((l) => l.item_id === id) ?? null));
          },
        };
      }

      /** One unlinked 'CAM-BR' listing FIRST, then `outros` listings of another SKU. */
      function umAchadoE(outros: number): Record<string, unknown>[] {
        return [
          anuncioDaLoja(ITEM_ALHEIO, 'CAM-BR'),
          ...Array.from({ length: outros }, (_v, i) => anuncioDaLoja(ITEM_ALHEIO + 1 + i, 'OUTRO')),
        ];
      }

      async function publicarNoPrazo(
        paginas: readonly (readonly Record<string, unknown>[])[],
        k: number,
      ): Promise<{ db: FakeDb; fake: ClienteFake; err: unknown }> {
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db);
        const relogioDaRota = { t: AGORA };
        const fake = clienteFake({
          ...lojaNoRelogio(paginas, relogioDaRota),
          addItem: () => ecoDeItem(),
        });
        const err = await falhaDe(
          publicarAnuncioShopee(
            depsDoRascunho(
              db,
              fake,
              aoVivo({
                agora: () => relogioDaRota.t,
                prazoDaRequisicao: AGORA + MARGEM_ENVIO_SHOPEE_MS + k,
              }),
            ),
            entrada({ linkDocId: RASCUNHO }),
          ),
        );
        return { db, fake, err };
      }

      /** The cut: 409 PUBLICACAO_EXPIRADA, nothing sent, the lock handed back, NO record. */
      function cortada(db: FakeDb, fake: ClienteFake, err: unknown): void {
        expect(err).toBeInstanceOf(ConflitoDeRascunhoShopeeError);
        expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
          CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
        );
        expect((err as ConflitoDeRascunhoShopeeError).message).toContain(
          'a busca não coube no tempo desta requisição',
        );
        expect(fake.ops).not.toContain('add_item');
        const rascunho = doRascunho(db);
        expect(rascunho).toMatchObject({ item_id: null, publicacaoEmCurso: null });
        expect(rascunho?.criacaoIncertaDesde ?? null).toBeNull();
        expect(rascunho?.falhaPublicacao ?? null).toBeNull();
      }

      const doBusca = (fake: ClienteFake): string[] =>
        fake.ops.filter((o) => o === 'get_item_list' || o === 'get_item_base_info');

      it('o prazo já não cabe ANTES da 1ª página (agora + MARGEM == prazo) ⇒ 409, ZERO páginas', async () => {
        const { db, fake, err } = await publicarNoPrazo([umAchadoE(0)], 0);
        cortada(db, fake, err);
        expect(doBusca(fake)).toEqual([]);
      });

      it('o prazo acaba DEPOIS da página k (k = 2 de 3) ⇒ para em k, nenhum base-info', async () => {
        const { db, fake, err } = await publicarNoPrazo(
          [
            [anuncioDaLoja(ITEM_ALHEIO + 1, 'OUTRO')],
            [anuncioDaLoja(ITEM_ALHEIO + 2, 'OUTRO')],
            umAchadoE(0),
          ],
          2,
        );
        cortada(db, fake, err);
        expect(doBusca(fake)).toEqual(['get_item_list', 'get_item_list']);
      });

      it('⛔ o prazo acaba ENTRE dois lotes de base-info ⇒ 409 e NENHUMA decisão — nem sobre o anúncio sem vínculo do 1º lote', async () => {
        // 51 candidates ⇒ two chunks (50 + 1); the same-SKU listing is in chunk 1.
        const { db, fake, err } = await publicarNoPrazo([umAchadoE(50)], 2);
        cortada(db, fake, err);
        expect(err).not.toBeInstanceOf(ShopeePublishBlockedError);
        expect(doBusca(fake)).toEqual(['get_item_list', 'get_item_base_info']);
      });

      it('⛔ NEAR-MISS: o prazo cabe a busca inteira ⇒ ela DECIDE como sempre (422 anuncio-existente-sem-vinculo)', async () => {
        const { db, fake, err } = await publicarNoPrazo([umAchadoE(50)], 3);
        expect((err as ShopeePublishBlockedError).motivo).toBe(
          MOTIVO_PUBLICACAO_BLOQUEADA.anuncioExistenteSemVinculo,
        );
        expect(doBusca(fake)).toEqual([
          'get_item_list',
          'get_item_base_info',
          'get_item_base_info',
        ]);
        expect(fake.ops).not.toContain('add_item');
        expect(doRascunho(db)).toMatchObject({ publicacaoEmCurso: null });
      });
    });
  });

  describe('P5 (K1-5) — uma criação SEM vínculo CUNHA o rascunho antes', () => {
    it('exatamente UM create (o rascunho, marca 0 + a categoria) e DEPOIS a trava; o write-back reivindica ESSE documento', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const g = gravador(db);

      const r = await publicarAnuncioShopee(
        deps(g.db, fake, { resolvedorDeImagens: resolvedorFake().resolvedor }),
        entrada(),
      );

      const ids = db.idsEm(COLECAO);
      expect(ids).toHaveLength(1);
      const cunhado = ids[0] ?? '';
      expect(r?.linkDocId).toBe(cunhado);
      // The draft route's create is the FIRST write; the lock is the next one, on it.
      const primeira = db.writes[0];
      expect(primeira?.path).toBe(`${COLECAO}/${cunhado}`);
      expect(primeira?.patch).toMatchObject({
        item_id: null,
        brand_id: 0,
        original_brand_name: null,
        category_id: CATEGORIA,
        item_name: 'Camiseta básica branca',
      });
      const trava = g.eventos.indexOf(`atualiza:${COLECAO}/${cunhado}`);
      expect(trava).toBeGreaterThan(-1);
      expect(g.eventos.indexOf(`le:produtos/${PAI}`)).toBeGreaterThan(-1);
      // The body is today's byte for byte: «Sem marca».
      expect(fake.corpos[0]).toMatchObject({ brand: { brand_id: 0 } });
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
      expect(db.store[`${COLECAO}/${cunhado}`]?.data).toMatchObject({
        item_id: ITEM_ID,
        publicacaoEmCurso: null,
      });
    });

    it('a REDE no add_item de uma criação sem vínculo ⇒ o 202 leva o linkDocId CUNHADO', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const fake = clienteFake({
        addItem: () => {
          throw new ShopeeNetworkError('caiu');
        },
      });

      const err = (await falhaDe(
        publicarAnuncioShopee(
          deps(db, fake, { resolvedorDeImagens: resolvedorFake().resolvedor }),
          entrada(),
        ),
      )) as CriacaoDeAnuncioIncertaError;

      expect(err).toBeInstanceOf(CriacaoDeAnuncioIncertaError);
      const ids = db.idsEm(COLECAO);
      expect(ids).toHaveLength(1);
      expect(err.resultado.linkDocId).toBe(ids[0]);
      expect(db.store[`${COLECAO}/${ids[0] ?? ''}`]?.data).toMatchObject({
        item_id: null,
        criacaoIncertaDesde: AGORA,
      });
    });

    it('(K1-5) uma recusa ANTES do envio DEIXA o rascunho cunhado; a próxima criação sem vínculo ouve rascunho-nao-nomeado NELE — nada cunhado de novo', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      // 1ª: cunha, trava, e o plano recusa ANTES de qualquer envio (zero fotos ⇒ sem-fotos).
      const primeira = await falhaDe(
        publicarAnuncioShopee(
          deps(db, fake, { resolvedorDeImagens: resolvedorFake([]).resolvedor }),
          entrada(),
        ),
      );
      expect(primeira).toBeInstanceOf(ShopeePublishBlockedError);
      expect(fake.ops).not.toContain('add_item');
      const ids = db.idsEm(COLECAO);
      expect(ids).toHaveLength(1);
      const cunhado = ids[0] ?? '';
      expect(db.store[`${COLECAO}/${cunhado}`]?.data).toMatchObject({
        item_id: null,
        publicacaoEmCurso: null,
      });

      // 2ª: o MESMO pedido sem vínculo, pelo DESPACHO (a rota e a CLI chamam publicarShopee).
      const escritas = db.writes.length;
      const segunda = clienteFake({ addItem: () => ecoDeItem() });
      const err = await falhaDe(
        publicarShopee(
          { ...deps(db, segunda), increment: (n: number) => n },
          {
            ...entrada({ linkDocId: null }),
            principal: null,
            recriar: false,
            converterEmKit: false,
          },
        ),
      );

      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      expect((err as ShopeePublishBlockedError).problemas).toEqual([
        expect.objectContaining({
          motivo: MOTIVO_PUBLICACAO_BLOQUEADA.rascunhoNaoNomeado,
          acao: { tipo: TIPO_ACAO_SUGERIDA_PUBLICACAO_SHOPEE.republicar, linkDocId: cunhado },
        }),
      ]);
      // ⛔ Nada cunhado de novo, nada escrito, nada pedido à Shopee.
      expect(db.idsEm(COLECAO)).toEqual([cunhado]);
      expect(db.writes).toHaveLength(escritas);
      expect(segunda.ops).toEqual([]);
    });

    it('⛔ (K1-3) uma criação sem vínculo SEM deps.aoVivo LANÇA antes de cunhar — zero escritas, zero Shopee', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const { aoVivo: _sem, ...semControles } = deps(db, fake);

      await expect(publicarAnuncioShopee(semControles, entrada())).rejects.toThrow(/deps\.aoVivo/);
      expect(db.writes).toEqual([]);
      expect(fake.ops).toEqual([]);
    });

    it('⛔ quase-pares: um vínculo QUALQUER do produto na conta, um produto ausente ou SEM nome ⇒ nada cunhado', async () => {
      // A link of the conta (even a removed listing): step 11's resolver keeps the pick.
      const comLink = new FakeDb();
      semearCatalogo(comLink);
      semearLink(comLink, { estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido });
      await publicarAnuncioShopee(deps(comLink, clienteFake()), entrada()).catch(() => null);
      expect(comLink.idsEm(COLECAO)).toEqual([LINK_PAI]);

      // …but a DRAFT among them is never step 11's pick (batch-A review): 409
      // CONTENCAO, nothing written, nothing sent — even for a direct caller.
      const comRascunho = new FakeDb();
      semearCatalogo(comRascunho);
      semearRascunho(comRascunho);
      const fakeR = clienteFake({ addItem: () => ecoDeItem() });
      const errR = await falhaDe(publicarAnuncioShopee(deps(comRascunho, fakeR), entrada()));
      expect((errR as ConflitoDeRascunhoShopeeError).code).toBe(CODIGO_RASCUNHO_SHOPEE.contencao);
      expect(fakeR.ops).toEqual([]);
      expect(comRascunho.writes).toEqual([]);

      // No produto: preparar's 404, nothing written.
      const semProduto = new FakeDb();
      expect(await publicarAnuncioShopee(deps(semProduto, clienteFake()), entrada())).toBeNull();
      expect(semProduto.writes).toEqual([]);

      // No usable name: the plan refuses `sem-nome` before any send — no draft.
      const semNome = new FakeDb();
      semearCatalogo(semNome, { nome: '   ' });
      const fake = clienteFake();
      const err = await falhaDe(publicarAnuncioShopee(deps(semNome, fake), entrada()));
      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      expect(semNome.writes).toEqual([]);
      expect(fake.ops).not.toContain('add_item');
    });

    /** A db that runs `depois` right AFTER the FIRST read of the produto's links (the dispatcher's). */
    function depoisDaPrimeiraVarredura(db: FakeDb, depois: () => void): FakeDb {
      let feito = false;
      const colecao = db.collection.bind(db);
      return new Proxy(db, {
        get(t, prop, r) {
          if (prop !== 'collection') return Reflect.get(t, prop, r) as unknown;
          return (colPath: string) => {
            const col = colecao(colPath);
            if (colPath !== COLECAO) return col;
            return new Proxy(col, {
              get(ct, cp, cr) {
                const original = Reflect.get(ct, cp, cr) as unknown;
                if (cp !== 'get') return original;
                return async () => {
                  const snap = await col.get();
                  if (!feito) {
                    feito = true;
                    depois();
                  }
                  return snap;
                };
              },
            });
          };
        },
      });
    }

    const ALHEIO = 'rasc-de-outra-execucao';
    const TRAVA_ALHEIA = { desde: AGORA, expiraEm: EXPIRA, token: 'outra-execucao' };

    it('(batch-A review, a corrida do cunho) o rascunho de OUTRA execução que aparece DEPOIS da leitura do despacho ⇒ 409 CONTENCAO: ZERO chamadas à Shopee, a trava alheia intocada', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const corrida = depoisDaPrimeiraVarredura(db, () =>
        semearRascunho(db, { publicacaoEmCurso: TRAVA_ALHEIA }, ALHEIO),
      );
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const err = await falhaDe(
        publicarShopee(
          { ...deps(corrida, fake), increment: (n: number) => n },
          {
            ...entrada({ linkDocId: null }),
            principal: null,
            recriar: false,
            converterEmKit: false,
          },
        ),
      );

      expect(err).toBeInstanceOf(ConflitoDeRascunhoShopeeError);
      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(CODIGO_RASCUNHO_SHOPEE.contencao);
      expect((err as ConflitoDeRascunhoShopeeError).linkDocId).toBe(ALHEIO);
      // ⚠️ Refused at the mint — before preparar, so not one Shopee call (a
      // fall-through would plan, upload and send add_item on the OTHER run's draft).
      expect(fake.ops).toEqual([]);
      expect(db.idsEm(COLECAO)).toEqual([ALHEIO]);
      expect(db.store[`${COLECAO}/${ALHEIO}`]?.data).toMatchObject({
        item_id: null,
        publicacaoEmCurso: TRAVA_ALHEIA,
      });
      expect(db.writes).toEqual([]);
    });

    it('⛔ quase-par da corrida: um ANÚNCIO (não rascunho) que aparece depois da leitura do despacho ⇒ também 409 — o despacho disse "nenhum vínculo"', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const corrida = depoisDaPrimeiraVarredura(db, () => semearLink(db));
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      const err = await falhaDe(
        publicarShopee(
          { ...deps(corrida, fake), increment: (n: number) => n },
          {
            ...entrada({ linkDocId: null }),
            principal: null,
            recriar: false,
            converterEmKit: false,
          },
        ),
      );

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(CODIGO_RASCUNHO_SHOPEE.contencao);
      expect(fake.ops).toEqual([]);
    });

    it('(batch-A review) aplicarPublicacao recusa um create sobre um RASCUNHO sem a trava dele — zero escritas, zero Shopee', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { publicacaoEmCurso: TRAVA_ALHEIA });
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const { plano } = await planejar(db, fake, {}, { linkDocId: RASCUNHO });
      expect(plano.ehAtualizacao).toBe(false);
      const opsDoPlano = fake.ops.length;
      const escritasDoPlano = db.writes.length;

      const err = await falhaDe(aplicarPublicacao(deps(db, fake), plano));

      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(CODIGO_RASCUNHO_SHOPEE.contencao);
      expect(fake.ops).toHaveLength(opsDoPlano);
      expect(db.writes).toHaveLength(escritasDoPlano);
      expect(doRascunho(db)).toMatchObject({ item_id: null, publicacaoEmCurso: TRAVA_ALHEIA });
    });

    it('⛔ quase-par do guarda: um vínculo CORROMPIDO (item_id 0) NÃO é rascunho — o create sem trava segue para o add_item, nunca CONTENCAO', async () => {
      // The guard asks the ONE predicate on the raw document, never `linkDocId`
      // alone: a corrupt id is the recorded residual (neither vivo nor draft).
      const db = new FakeDb();
      semearCatalogo(db);
      semearLink(db, { item_id: 0 });
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const { plano } = await planejar(db, fake, {}, { linkDocId: LINK_PAI });
      expect(plano.ehAtualizacao).toBe(false);
      expect(plano.linkDocId).toBe(LINK_PAI);

      const desfecho = await aplicarPublicacao(deps(db, fake), plano).catch((e: unknown) => e);

      expect(desfecho).not.toBeInstanceOf(ConflitoDeRascunhoShopeeError);
      expect(fake.ops).toContain('add_item');
    });

    it('⛔ uma VARIAÇÃO (paiId) é recusada pela recusa do PRÓPRIO preparar — antes de cunhar, zero escritas', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { paiId: 'prod-avo' });
      const err = await falhaDe(publicarAnuncioShopee(deps(db, clienteFake()), entrada()));
      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      expect((err as ShopeePublishBlockedError).motivo).toBe(
        MOTIVO_PUBLICACAO_BLOQUEADA.produtoEFilho,
      );
      expect(db.writes).toEqual([]);
    });

    it('o DRY RUN (prepararPublicacao) não cunha nada', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      const contexto = await prepararPublicacao(
        deps(db, clienteFake()),
        entrada(),
        resolvedorQueRecusa(),
      );
      expect(contexto?.linkDocId).toBeNull();
      expect(db.writes).toEqual([]);
    });
  });

  describe('marcaNaoEscolhida (#1911, D10) — o preparar lê o documento CRU', () => {
    it.each([
      ['rascunho SEM brand_id', { item_id: null, brand_id: undefined }, true],
      ['rascunho com brand_id null', { item_id: null, brand_id: null }, true],
      // P5 made the predicate fail-closed: anything not a safe non-negative
      // integer. (A NEGATIVE id refuses too, but `preparar` first pays the brand
      // cascade's get_brand_list for it — known item 3, the projection's residual.)
      ["rascunho com brand_id '77' (texto)", { item_id: null, brand_id: '77' }, true],
      ['rascunho com "Sem marca" (0) — uma ESCOLHA', { item_id: null, brand_id: 0 }, false],
      [
        'anúncio importado com brand_id null — nunca do operador',
        { item_id: ITEM_ID, brand_id: null },
        false,
      ],
    ])('%s ⇒ %s', async (_nome, corpo, esperado) => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, corpo);
      const fake = clienteFake();

      const contexto = await prepararPublicacao(
        deps(db, fake),
        entrada({ linkDocId: RASCUNHO }),
        resolvedorQueRecusa(),
      );

      expect(contexto?.link?.marcaNaoEscolhida).toBe(esperado);
      expect(db.writes).toEqual([]);
    });
  });

  describe('logisticaConfiavel (#2015, Lucas D1) — o preparar lê o CARIMBO no documento CRU', () => {
    const LISTA = [{ logistic_id: CANAL, enabled: true, is_free: true }];
    /** What ENSURE's adoption leaves (`reservaRascunho.ts`): an item_id, the legacy list kept. */
    const ADOTADO = {
      item_id: ITEM_ID,
      logistic_info: LISTA,
      publicacaoEmCurso: null,
      criacaoIncertaDesde: null,
      criacaoIncertaSku: null,
      falhaPublicacao: null,
      ultimaModificacao: AGORA,
    };

    it.each([
      ['anúncio com a lista E o carimbo', { item_id: ITEM_ID, logisticaGravadaEm: AGORA }, true],
      [
        'carimbo 0 — a PRESENÇA decide, nunca a idade',
        { item_id: ITEM_ID, logisticaGravadaEm: 0 },
        true,
      ],
      ['rascunho CARIMBADO', { item_id: null, logisticaGravadaEm: AGORA }, true],
      ['anúncio LEGADO: a lista sem carimbo', { item_id: ITEM_ID }, false],
      ['carimbo null', { item_id: ITEM_ID, logisticaGravadaEm: null }, false],
      ['carimbo em TEXTO', { item_id: ITEM_ID, logisticaGravadaEm: String(AGORA) }, false],
      ['rascunho LEGADO com a lista, sem carimbo', { item_id: null }, false],
      ['ADOTADO pelo ENSURE: item_id + a lista legada, sem carimbo', ADOTADO, false],
      ['⛔ PAR: o MESMO adotado, carimbado', { ...ADOTADO, logisticaGravadaEm: AGORA }, true],
      [
        'ultimaPublicacao SEM carimbo (D1: não é sinal de confiança)',
        {
          item_id: ITEM_ID,
          ultimaPublicacao: { em: AGORA, etapa: ETAPA_PUBLICACAO.updateItem, itemId: ITEM_ID },
        },
        false,
      ],
    ])('%s ⇒ %s', async (_nome, corpo, esperado) => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { logistic_info: LISTA, ...corpo });
      const fake = clienteFake();

      const contexto = await prepararPublicacao(
        deps(db, fake),
        entrada({ linkDocId: RASCUNHO }),
        resolvedorQueRecusa(),
      );

      expect(contexto?.link?.logisticaConfiavel).toBe(esperado);
      // Projected either way: a distrusted list is never re-sent, but its
      // refusal reads it.
      expect(contexto?.link?.logistic_info).toEqual(LISTA);
      expect(db.writes).toEqual([]);
    });
  });

  describe('o carimbo da logística (#2015) — a reivindicação e a adoção', () => {
    const LISTA_LEGADA = [{ logistic_id: CANAL, enabled: true, is_free: true }];

    /** The `logistic_info` of the ONE item body sent — by `op`, the only item write of the run. */
    function corpoEnviado(fake: ClienteFake, op: 'add_item' | 'update_item'): unknown {
      expect(
        fake.ops.filter((o) => o === op),
        op,
      ).toHaveLength(1);
      const corpos = fake.corpos.filter((c) => 'logistic_info' in c);
      expect(corpos, op).toHaveLength(1);
      return corpos[0]?.logistic_info;
    }

    it('a reivindicação GUARDADA (ainda rascunho) grava a lista ENVIADA e o carimbo no MESMO update', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });

      await publicarAnuncioShopee(depsDoRascunho(db, fake), entrada({ linkDocId: RASCUNHO }));

      const reivindicacao = db.patches.find(
        (p) => p.path === CAMINHO_RASCUNHO && p.patch.item_id === ITEM_ID,
      )?.patch;
      expect(reivindicacao).toMatchObject({
        publicacaoEmCurso: null,
        logistic_info: corpoEnviado(fake, 'add_item'),
        logisticaGravadaEm: AGORA,
      });
      expect(logisticaGravadaPeloErpShopee(doRascunho(db) ?? null)).toBe(true);
    });

    it('a reivindicação BIFURCADA (o rascunho foi de OUTRO item) carimba o vínculo NOVO; o do outro fica como estava', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db, { logistic_info: LISTA_LEGADA });
      const fake = clienteFake({
        addItem: () => {
          db.seed(CAMINHO_RASCUNHO, {
            ...doRascunho(db),
            item_id: ITEM_ALHEIO,
            publicacaoEmCurso: null,
          });
          return ecoDeItem();
        },
        getItemBaseInfo: () => baseInfo([linhaDeLeitura({ has_model: false })]),
      });

      const r = await publicarAnuncioShopee(
        depsDoRascunho(db, fake),
        entrada({ linkDocId: RASCUNHO }),
      );

      expect(r?.linkDocId).not.toBe(RASCUNHO);
      const novo = `${COLECAO}/${String(r?.linkDocId)}`;
      expect(db.writes.find((w) => w.path === novo)?.patch).toMatchObject({
        item_id: ITEM_ID,
        logistic_info: corpoEnviado(fake, 'add_item'),
        logisticaGravadaEm: AGORA,
      });
      // The other run's document: its legacy list and its absent stamp untouched.
      expect(doRascunho(db)).not.toHaveProperty('logisticaGravadaEm');
      expect(doRascunho(db)?.logistic_info).toEqual(LISTA_LEGADA);
    });

    it('(carry-forward) a ADOÇÃO do ENSURE não carimba: o update_item retomado manda a passagem COMPLETA, nunca o is_free true LEGADO — ⛔ PAR: o MESMO rascunho carimbado reenvia a lista', async () => {
      for (const [carimbo, isFreeEnviado] of [
        [null, false],
        [AGORA - 86_400_000, true],
      ] as const) {
        const rotulo = carimbo === null ? 'legado' : 'carimbado';
        const db = new FakeDb();
        semearCatalogo(db);
        semearRascunho(db, {
          criacaoIncertaDesde: AGORA - 600_000,
          logistic_info: LISTA_LEGADA,
          ...(carimbo === null ? {} : { logisticaGravadaEm: carimbo }),
        });
        const fake = clienteFake({
          getItemList: () => listaDaJanela([ITEM_ID]),
          getItemBaseInfo: (p) =>
            baseInfo(p.itemIds.map((id) => achadoNaJanela(id, { has_model: false }))),
          updateItem: () => ecoDeItem(),
        });

        const r = await publicarAnuncioShopee(
          depsDoRascunho(db, fake),
          entrada({ linkDocId: RASCUNHO }),
        );

        expect(r, rotulo).toMatchObject({ itemId: ITEM_ID, ehAtualizacao: true });
        expect(fake.ops, rotulo).not.toContain('add_item');
        expect(corpoEnviado(fake, 'update_item'), rotulo).toEqual([
          { logistic_id: CANAL, enabled: true, is_free: isFreeEnviado },
        ]);
        // The adoption itself (ENSURE's tier-1 update) wrote no stamp…
        const adocao = db.patches.find(
          (p) => p.path === CAMINHO_RASCUNHO && p.patch.item_id === ITEM_ID,
        )?.patch;
        expect(adocao, rotulo).toMatchObject({ criacaoIncertaDesde: null });
        expect(adocao, rotulo).not.toHaveProperty('logisticaGravadaEm');
        // …and the resumed update's own write-backs did, with THIS run's clock.
        expect(doRascunho(db)?.logisticaGravadaEm, rotulo).toBe(AGORA);
      }
    });
  });

  describe('(#2050) uma liberação que FALHA nunca troca o erro que o operador vai ler', () => {
    /**
     * A db whose draft RELEASE — the update that clears `publicacaoEmCurso` —
     * rejects with `erro`, while every other update of the draft goes through
     * (the lock, and the pre-send stamp of the SKU being sent, which is a second
     * update of the same document BEFORE any release). Counts the release
     * ATTEMPTS, so "no second release" is observable. The double's own refs,
     * wrapped; never a raw Firestore ref.
     */
    function comLiberacaoQueFalha(
      db: FakeDb,
      erro: Error,
    ): { db: FakeDb; liberacoes: () => number } {
      let liberacoes = 0;
      const colecao = db.collection.bind(db);
      const proxy = new Proxy(db, {
        get(t, prop, r) {
          if (prop !== 'collection') return Reflect.get(t, prop, r) as unknown;
          return (colPath: string) => {
            const col = colecao(colPath);
            return new Proxy(col, {
              get(ct, cp, cr) {
                const original = Reflect.get(ct, cp, cr) as unknown;
                if (cp !== 'doc') return original;
                const construirRef = original as typeof ct.doc;
                return (id?: string) => {
                  const ref = construirRef(id);
                  if (ref.path !== CAMINHO_RASCUNHO) return ref;
                  return {
                    ...ref,
                    update: (
                      patch: Record<string, unknown>,
                      pre?: { lastUpdateTime?: unknown },
                    ) => {
                      if (patch.publicacaoEmCurso !== null) return ref.update(patch, pre);
                      liberacoes += 1;
                      return Promise.reject(erro);
                    },
                  };
                };
              },
            });
          };
        },
      });
      return { db: proxy, liberacoes: () => liberacoes };
    }

    /**
     * The lock is STILL there — the last one the run wrote: the reservation's,
     * plus the pre-send stamp of the SKU being sent when the run got that far —
     * no write of the draft ever released it, and nothing was stamped.
     */
    function travaIntacta(db: FakeDb): void {
      const escritas = escritasNoRascunho(db);
      const gravada = escritas.at(-1)?.publicacaoEmCurso;
      expect(gravada).toMatchObject({ desde: AGORA, expiraEm: EXPIRA });
      expect(doRascunho(db)?.publicacaoEmCurso).toEqual(gravada);
      expect(doRascunho(db)).not.toHaveProperty('falhaPublicacao');
      expect(escritas.length).toBeGreaterThan(0);
      expect(escritas.every((e) => e.publicacaoEmCurso !== null)).toBe(true);
    }

    it('a saída ANTES do envio — um plano BLOQUEADO — ⇒ o ShopeePublishBlockedError ORIGINAL sobe (não um erro do Firestore); a trava fica e expira', async () => {
      const db = new FakeDb();
      semearCatalogo(db, { pesoBrutoKg: null, pesoLiquidoKg: null });
      semearRascunho(db);
      const fake = clienteFake();
      const f = comLiberacaoQueFalha(db, grpc(14, 'UNAVAILABLE'));

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(f.db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishBlockedError);
      expect((err as ShopeePublishBlockedError).problemas.length).toBeGreaterThan(0);
      expect(fake.ops).not.toContain('add_item');
      // ONE release attempt: the failed hand-back, never a second one.
      expect(f.liberacoes()).toBe(1);
      travaIntacta(db);
      expect(logInteiro()).toContain('a liberação da trava falhou');
    });

    it('a porta de envio (409 PUBLICACAO_EXPIRADA) também chega intacta ao chamador', async () => {
      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = clienteFake({ addItem: () => ecoDeItem() });
      const r = relogio();
      const f = comLiberacaoQueFalha(db, grpc(4, 'DEADLINE_EXCEEDED'));

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(
            f.db,
            fake,
            aoVivo({ agora: r.agora }),
            resolvedorQueAge(() => r.mover(EXPIRA - MARGEM_ENVIO_SHOPEE_MS)),
          ),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect(err).toBeInstanceOf(ConflitoDeRascunhoShopeeError);
      expect((err as ConflitoDeRascunhoShopeeError).code).toBe(
        CODIGO_RASCUNHO_SHOPEE.publicacaoExpirada,
      );
      expect(fake.ops).not.toContain('add_item');
      travaIntacta(db);
    });

    it('o add_item RECUSADO (nao-criado) ⇒ o ShopeePublishRejectedError com os MESMOS problemas sobe; a trava e o documento intocados (o carimbo se perde com a liberação)', async () => {
      const recusar = () =>
        clienteFake({
          addItem: () => {
            throw erroApi('product.error_invalid_price');
          },
        });
      // Control: the release succeeds — the 422 the operator would read.
      const controle = new FakeDb();
      semearCatalogo(controle);
      semearRascunho(controle);
      const esperado = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(controle, recusar()),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );
      expect(esperado).toBeInstanceOf(ShopeePublishRejectedError);

      const db = new FakeDb();
      semearCatalogo(db);
      semearRascunho(db);
      const fake = recusar();
      const f = comLiberacaoQueFalha(db, grpc(14, 'UNAVAILABLE'));

      const err = await falhaDe(
        publicarAnuncioShopee(depsDoRascunho(f.db, fake), entrada({ linkDocId: RASCUNHO })),
      );

      expect(err).toBeInstanceOf(ShopeePublishRejectedError);
      const rejeitado = err as ShopeePublishRejectedError;
      expect(rejeitado.shopeeCode).toBe('product.error_invalid_price');
      expect(rejeitado.etapa).toBe('add_item');
      expect(rejeitado.problemas).toEqual((esperado as ShopeePublishRejectedError).problemas);
      expect(fake.ops.filter((o) => o === 'add_item')).toHaveLength(1);
      expect(f.liberacoes()).toBe(1);
      travaIntacta(db);
    });

    it('⛔ quase-par: um erro NÃO-gRPC da liberação (um defeito) SOBE no lugar — nos dois caminhos, ele é o erro lançado', async () => {
      for (const caso of ['bloqueado', 'nao-criado'] as const) {
        const defeito = new TypeError(`defeito na liberação (${caso})`);
        const db = new FakeDb();
        semearCatalogo(db, caso === 'bloqueado' ? { pesoBrutoKg: null, pesoLiquidoKg: null } : {});
        semearRascunho(db);
        const fake = clienteFake({
          addItem: () => {
            throw erroApi('product.error_invalid_price');
          },
        });
        const f = comLiberacaoQueFalha(db, defeito);

        const err = await falhaDe(
          publicarAnuncioShopee(depsDoRascunho(f.db, fake), entrada({ linkDocId: RASCUNHO })),
        );

        expect(err, caso).toBe(defeito);
      }
    });

    it('SEM erro a proteger — o produto sumiu (contexto null, a rota 404) — a falha gRPC da liberação É a resposta, e NÃO há segunda liberação', async () => {
      // Control: the release succeeds ⇒ the 404's `null`, the lock handed back.
      const controle = new FakeDb();
      semearRascunho(controle);
      await expect(
        publicarAnuncioShopee(
          depsDoRascunho(controle, clienteFake()),
          entrada({ linkDocId: RASCUNHO }),
        ),
      ).resolves.toBeNull();
      expect(controle.store[CAMINHO_RASCUNHO]?.data.publicacaoEmCurso).toBeNull();

      const db = new FakeDb();
      semearRascunho(db);
      const indisponivel = grpc(14, 'UNAVAILABLE');
      const f = comLiberacaoQueFalha(db, indisponivel);

      const err = await falhaDe(
        publicarAnuncioShopee(
          depsDoRascunho(f.db, clienteFake()),
          entrada({ linkDocId: RASCUNHO }),
        ),
      );

      expect(err).toBe(indisponivel);
      // The lock, then ONE failed release — the catch saw `encerrada` and stayed out.
      expect(f.liberacoes()).toBe(1);
      travaIntacta(db);
    });
  });
});

/* ========================================================================== */
/*  #2358 — a kit's parcel is COMPUTED from its components                    */
/* ========================================================================== */

describe('#2358 — o anúncio COMUM de um kit envia o peso e a caixa CALCULADOS', () => {
  /** A parcel no kit may send: every stored measure of the kit below is WRONG. */
  const ERRADO = {
    pesoBrutoKg: 9.9,
    pesoLiquidoKg: 9.5,
    alturaCm: 99,
    larguraCm: 99,
    profundidadeCm: 99,
  } as const;

  function semearComponentes(db: FakeDb): void {
    db.seed('produtos/comp-caneca', {
      nome: 'Caneca',
      sku: 'CAN',
      paiId: null,
      pesoBrutoKg: 0.4,
      pesoLiquidoKg: 0.35,
      alturaCm: 10,
      larguraCm: 12,
      profundidadeCm: 9,
    });
    db.seed('produtos/comp-pires', {
      nome: 'Pires',
      sku: 'PIR',
      paiId: null,
      pesoBrutoKg: 0.2,
      pesoLiquidoKg: 0.18,
      alturaCm: 2,
      larguraCm: 15,
      profundidadeCm: 15,
    });
  }

  /** The shared rule over the seeded documents — what the loader must reproduce. */
  function esperado(db: FakeDb): { peso: number; dimension: Record<string, number> } {
    const mapa = Object.fromEntries(
      Object.entries(db.store)
        .filter(([caminho]) => /^produtos\/[^/]+$/.test(caminho))
        .map(([caminho, d]) => [
          caminho.slice('produtos/'.length),
          produtoParaDimensoesArmazenado(d.data),
        ]),
    );
    const e = dimensoesEfetivas(PAI, mapa, { exigirCaixa: true });
    if (e.origem !== 'kit') throw new Error('fixture: o kit deveria ser calculado');
    return {
      peso: e.dimensoes.pesoBrutoKg,
      dimension: {
        package_height: Math.ceil(e.dimensoes.alturaCm!),
        package_width: Math.ceil(e.dimensoes.larguraCm!),
        package_length: Math.ceil(e.dimensoes.profundidadeCm!),
      },
    };
  }

  it('um kit que ARMAZENA peso e caixa errados: o add_item e o encaixe nos canais usam os calculados', async () => {
    const db = new FakeDb();
    semearCatalogo(db, {
      ...ERRADO,
      ehKit: true,
      componentesKit: { 'comp-caneca': { quantidade: 2 }, 'comp-pires': { quantidade: 1 } },
    });
    semearComponentes(db);
    const e = esperado(db);

    const { plano, contexto } = await planejar(db, clienteFake());

    // Nothing about the parcel is refused (the kit's stock is the components', unseeded here).
    expect(
      plano.problemas.filter((p) =>
        ['weight', 'dimension', 'logistic_info'].includes(p.campo ?? ''),
      ),
    ).toEqual([]);
    expect(plano.item.criar.weight).toBe(e.peso);
    expect(plano.item.criar.weight).not.toBe(ERRADO.pesoBrutoKg);
    expect(plano.item.criar.dimension).toEqual(e.dimension);
    expect(Object.values(plano.item.criar.dimension ?? {})).not.toContain(99);
    // The channel fit reads the SAME projection — `construirLogistica` is handed
    // `pesoParaPublicar(contexto.produto)`, never the stored document.
    expect(contexto.produto.pesoBrutoKg).toBe(e.peso);
    expect(contexto.produto.dimensoesCalculadas?.fonte).toBe('kit');
    expect(plano.logistica.logistic_info).toEqual([
      expect.objectContaining({ logistic_id: CANAL, enabled: true }),
    ]);
  });

  it('o update_item de um kit já publicado também leva os calculados', async () => {
    const db = new FakeDb();
    semearCatalogo(db, {
      ...ERRADO,
      ehKit: true,
      componentesKit: { 'comp-caneca': { quantidade: 2 }, 'comp-pires': { quantidade: 1 } },
    });
    semearComponentes(db);
    semearLink(db, { kitNativo: false });
    const e = esperado(db);

    const { plano } = await planejar(db, clienteFake());

    expect(plano.item.atualizar?.weight).toBe(e.peso);
    expect(plano.item.atualizar?.dimension).toEqual(e.dimension);
  });

  it('componentes sem caixa ⇒ sem-dimensoes NOMEANDO os componentes; o peso calculado continua no corpo', async () => {
    const db = new FakeDb();
    semearCatalogo(db, {
      ...ERRADO,
      ehKit: true,
      componentesKit: { 'comp-sem-caixa': { quantidade: 1 } },
    });
    db.seed('produtos/comp-sem-caixa', { nome: 'Sem caixa', sku: 'SC', paiId: null });

    const { plano } = await planejar(db, clienteFake());

    const semDimensoes = plano.problemas.filter(
      (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.semDimensoes,
    );
    expect(semDimensoes).toHaveLength(1);
    expect(semDimensoes[0]?.campo).toBe('dimension');
    expect(semDimensoes[0]?.mensagem).toContain('comp-sem-caixa');
    expect(semDimensoes[0]?.mensagem).toContain('aba Kit');
    // Owner decision 2: a component with no weight takes the shared fallback.
    expect(plano.problemas.map((p) => p.motivo)).not.toContain(MOTIVO_PUBLICACAO_BLOQUEADA.semPeso);
    expect(plano.item.criar.weight).not.toBe(ERRADO.pesoBrutoKg);
    expect(plano.item.criar.weight).toBeGreaterThan(0);
  });

  it('uma FAMÍLIA de kits envia o filho mais pesado', async () => {
    const db = new FakeDb();
    // A parent flagged ehKit with NO recipe of its own: its stored copy is ignored.
    semearCatalogo(db, { ...ERRADO, ehKit: true });
    semearComponentes(db);
    semearFilho(db, { ehKit: true, componentesKit: { 'comp-caneca': { quantidade: 3 } } });
    db.seed('produtos/prod-filho-b', {
      nome: 'Camiseta básica branca M',
      sku: 'CAM-BR-M',
      paiId: PAI,
      ordem: 2,
      ehKit: true,
      variacoesUid: [CAMINHO_VARIANTE],
      precos: { [TABELA_NORMAL]: { valor: 49.9 } },
      fotos: [],
      componentesKit: { 'comp-pires': { quantidade: 1 } },
    });

    const contexto = await prepararPublicacao(
      deps(db, clienteFake()),
      entrada(),
      resolvedorQueRecusa(),
    );

    // 3 × caneca (1.2 kg) beats 1 × pires (0.2 kg).
    expect(contexto?.produto.dimensoesCalculadas?.fonte).toBe('familia');
    expect(contexto?.produto.pesoBrutoKg).toBeCloseTo(1.2);
    expect(contexto?.produto.pesoBrutoKg).not.toBe(ERRADO.pesoBrutoKg);
    expect(contexto?.produto.alturaCm).not.toBe(ERRADO.alturaCm);
  });

  it('⚠️ NEAR-MISS: um NÃO-kit com os MESMOS valores armazenados envia exatamente os armazenados', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { ...ERRADO });
    semearComponentes(db);

    const { plano, contexto } = await planejar(db, clienteFake());

    expect(contexto.produto.dimensoesCalculadas).toBeUndefined();
    expect(plano.item.criar.weight).toBe(9.9);
    expect(plano.item.criar.dimension).toEqual({
      package_height: 99,
      package_width: 99,
      package_length: 99,
    });
  });

  it('⚠️ NEAR-MISS: um ehKit SEM componentes é um produto normal — os armazenados valem', async () => {
    const db = new FakeDb();
    semearCatalogo(db, { ...ERRADO, ehKit: true, componentesKit: {} });

    const { plano } = await planejar(db, clienteFake());

    expect(plano.item.criar.weight).toBe(9.9);
  });
});
