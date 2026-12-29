import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_LOGISTICS_FEE_TYPE,
  SHOPEE_TIER_MAX_OPTIONS,
  shopeeLogisticsChannelSchema,
  shopeeModelListPayloadSchema,
  shopeeTierVariationSchema,
  shopeeTierWriteSchema,
  shopeeUnlistItemSchema,
  shopeeUpdateStockSchema,
  shopeeWriteAckSchema,
  type ShopeeLogisticsChannel,
  type ShopeeModelList,
  type ShopeeTierWriteResponse,
  type ShopeeWriteAck,
} from '@delfrance/integrations-shopee';
import { ESTADO_ANUNCIO_SHOPEE, SHOPEE_MODEL_STATUS, varianteFakePath } from '@delfrance/schemas';

import { INDICES_COMPOSTOS_SHOPEE } from '../pedidos/produtoResolve';
import { FakeDb, asDb } from '../testing/fakeDb';
import type { AtributosProjetados } from '../taxonomia/dto';
import type { LimitesDeItemDto, LimitesDeItemLidos } from '../taxonomia/limites';
import { ShopeePublishBlockedError } from './errosPublicacao';
import type {
  ResolvedorDeImagensShopee,
  ResultadoFotosPublicacao,
  ResumoFotosPublicacao,
} from './fotosPublicacao';
import type { LinkDeVariacao } from './linkAnuncio';
import {
  type ClienteDeModelos,
  type DepsModelos,
  aplicarModelos,
  padronizadasDeTiers,
} from './modelosPublicacao';
import type { LinkListagemLido, ProdutoParaPublicar } from './montagemAnuncio';
import {
  type ContextoPublicacao,
  type FotosResolvidas,
  type PlanoPublicacao,
  planejarPublicacao,
} from './planoPublicacao';
import {
  SEM_AUTORIZACAO_DE_RECRIACAO,
  type ControleDeRecriacao,
  decidirModelos,
  resumirRecriacao,
} from './recriarVariacoes';
import type { FilhoParaPublicar, GrupoParaTier } from './tiersPublicacao';

/* -------------------------------------------------------------------------- */
/*                                  fixtures                                  */
/* -------------------------------------------------------------------------- */

const [INDICE_VARIACAO] = INDICES_COMPOSTOS_SHOPEE;

const INTEGRACAO = 'int-1';
const ITEM_ID = 2500139861;
const CATEGORIA = 100017;
const TABELA_NORMAL = 'tab-normal';
const CANAL = 90003;
const PAI = 'prod-pai';
const FILHO_A = 'prod-filho-a';
const FILHO_B = 'prod-filho-b';
const FILHO_C = 'prod-filho-c';
const GRUPO = 'g-cor';
const LINK_PAI = 'link-1';
const MODEL_A = 2000458802;
const MODEL_B = 2000458803;
const MODEL_ORFAO = 2000458804;
const MODEL_NOVO = 2000458805;
const AGORA = 1_757_000_000_000;
const REF_CONTA = `documents/integracao/${INTEGRACAO}`;
const REF_LINK_PAI = `documents/produtos/${PAI}/prodshopee/${LINK_PAI}`;

const BANDAS: LimitesDeItemDto = {
  priceLimit: { min: 1, max: 1000 },
  wholesalePriceThresholdPercentage: null,
  stockLimit: { min: 2, max: 1_000_000 },
  itemNameLengthLimit: { min: 10, max: 120 },
  itemImageCountLimit: { min: 1, max: 9 },
  itemDescriptionLengthLimit: { min: 20, max: 3000 },
  tierVariationNameLengthLimit: null,
  tierVariationOptionLengthLimit: null,
  itemCountLimit: null,
  extendedDescriptionLimit: null,
  dtsLimit: { daysToShipLimit: { min: 1, max: 30 }, nonPreOrderDaysToShip: 3 },
  weightLimit: null,
  dimensionLimit: null,
  sizeChartLimit: null,
};

const LIMITES: LimitesDeItemLidos = {
  limites: BANDAS,
  gtinLimit: { gtinValidationRule: 'Optional' },
  supportsPreOrder: true,
};

const PRODUTO: ProdutoParaPublicar = {
  id: PAI,
  nome: 'Camiseta básica branca',
  sku: 'CAM-BR',
  gtin: null,
  paiId: null,
  ehKit: false,
  ehKitVirtual: false,
  ehUsado: false,
  ofereceFreteGratis: false,
  crossdocking: null,
  pesoBrutoKg: 0.32,
  pesoLiquidoKg: 0.28,
  alturaCm: 2.1,
  larguraCm: 21.4,
  profundidadeCm: 29.2,
  precos: { [TABELA_NORMAL]: { valor: 49.9 } },
  variacoesUid: [],
  componentesKit: null,
  fotos: [],
};

const DESCRICAO = 'Camiseta de algodão penteado, gola redonda, unissex.';

function canal(): ShopeeLogisticsChannel {
  return shopeeLogisticsChannelSchema.parse({
    logistics_channel_id: CANAL,
    enabled: true,
    fee_type: SHOPEE_LOGISTICS_FEE_TYPE.sizeInput,
  });
}

const VARIANTES = [
  { varianteId: 'v-azul', nome: 'Azul', ordem: 1 },
  { varianteId: 'v-preto', nome: 'Preto', ordem: 2 },
  { varianteId: 'v-vermelho', nome: 'Vermelho', ordem: 3 },
];

function grupo(parcial: Partial<GrupoParaTier> = {}): GrupoParaTier {
  return {
    grupoId: GRUPO,
    nome: 'Cor',
    ordem: 1,
    permiteFotos: false,
    variacoes: VARIANTES,
    linksVariacoesShopee: [
      {
        name: 'Cor',
        category_id: CATEGORIA,
        variation_id: 0,
        variation_group_list: 0,
        integracaoShopeeId: INTEGRACAO,
        variationOptions: [],
      },
    ],
    ...parcial,
  };
}

function filho(
  produtoId: string,
  varianteId: string,
  parcial: Partial<FilhoParaPublicar> = {},
): FilhoParaPublicar {
  return {
    produtoId,
    sku: `SKU-${varianteId}`,
    gtin: null,
    ordem: 1,
    variacoesUid: [varianteFakePath(GRUPO, varianteId)],
    preco: 39.9,
    estoque: 5,
    fotos: [],
    linkModelId: null,
    linkDocId: null,
    tierIndexArmazenado: null,
    ...parcial,
  };
}

const LINK: LinkListagemLido = {
  item_id: ITEM_ID,
  item_name: null,
  description: null,
  category_id: CATEGORIA,
  brand_id: null,
  attributes: null,
  logistic_info: null,
  estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
  marcaNaoEscolhida: false,
  logisticaConfiavel: false,
};

const RESUMO: ResumoFotosPublicacao = {
  consideradas: 1,
  reutilizadas: 1,
  enviadas: 0,
  falhas: 0,
  descartadasPeloLimite: 0,
};

const PASSAGEM: ResultadoFotosPublicacao = {
  imageIds: ['img-1'],
  reutilizadas: 1,
  enviadas: 0,
  falhas: [],
  consideradas: 1,
  descartadasPeloLimite: 0,
};

const FOTOS: FotosResolvidas = {
  item: PASSAGEM,
  imagensDeOpcao: null,
  // Step 18: no size-chart photo was due (the contexto names no tabela).
  tabelaDeMedidas: null,
  resumo: RESUMO,
};

function resolvedorProibido(): ResolvedorDeImagensShopee {
  return {
    resolver: () => {
      throw new Error('o leg de modelos chamou o resolvedor de imagens');
    },
    resumo: () => {
      throw new Error('o leg de modelos leu o resumo do resolvedor');
    },
  };
}

const SEM_ATRIBUTOS: AtributosProjetados = { atributos: [], truncated: false };

function contexto(parcial: Partial<ContextoPublicacao> = {}): ContextoPublicacao {
  return {
    integracaoId: INTEGRACAO,
    produto: PRODUTO,
    descricao: DESCRICAO,
    filhos: [],
    grupos: [grupo()],
    link: null,
    linkDocId: null,
    linksDeVariacao: [],
    limites: LIMITES,
    atributos: SEM_ATRIBUTOS,
    veredictoFolha: 'folha',
    categoryId: CATEGORIA,
    marca: { brandId: 1234, nome: 'Delfrance' },
    canais: [canal()],
    imposto: { imposto: null, motivo: null },
    // Step 18: no tabela, so the item mapper attaches no size chart.
    tabelaDeMedidas: { tipo: 'produto-sem-tabela' },
    resolvedorDeImagens: resolvedorProibido(),
    ehAtualizacao: false,
    statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.normal,
    tabelaNormalId: TABELA_NORMAL,
    ownDisponivel: 7,
    disponivelByProdutoId: {},
    nowMs: AGORA,
    ...parcial,
  };
}

function plano(parcial: Partial<ContextoPublicacao> = {}): PlanoPublicacao {
  const p = planejarPublicacao(contexto(parcial), FOTOS);
  if (p.problemas.length > 0) {
    throw new Error(`fixture bloqueada: ${p.problemas.map((x) => x.motivo).join(',')}`);
  }
  return p;
}

/**
 * A live reading of ONE custom tier with the named options, plus its models.
 *
 * ⚠️ `model_status` defaults to `MODEL_NORMAL` so a fresh row AGREES with what
 * {@link semearVinculo} stored: most cases here are about what a CHANGE writes,
 * and a fixture silently disagreeing on a second field would make every one of
 * them write for the wrong reason.
 */
function arvore(
  nomes: readonly string[],
  modelos: readonly Record<string, unknown>[],
): ShopeeModelList {
  return shopeeModelListPayloadSchema.parse({
    tier_variation: [
      shopeeTierVariationSchema.parse({
        name: 'Cor',
        option_list: nomes.map((option) => ({ option })),
      }),
    ],
    standardise_tier_variation: null,
    model: modelos.map((m) => ({ model_status: SHOPEE_MODEL_STATUS.normal, ...m })),
  });
}

function tierWrite(
  modelos: readonly (Record<string, unknown> | null)[],
  warning: string | null = null,
): ShopeeTierWriteResponse {
  return shopeeTierWriteSchema.parse({
    error: '',
    warning,
    response: { item_id: ITEM_ID, model: modelos },
  });
}

function ack(warning: string | null = null): ShopeeWriteAck {
  return shopeeWriteAckSchema.parse({ error: '', warning });
}

/* ------------------------------ the fake client --------------------------- */

interface ChamadaShopee {
  readonly op: string;
  readonly corpo: unknown;
}

/** O que a publicação sabe sobre recriar variações: nada confirmado, nada lido. */
function controle(patch: Partial<ControleDeRecriacao> = {}): ControleDeRecriacao {
  return {
    autorizacao: SEM_AUTORIZACAO_DE_RECRIACAO,
    statusAntes: null,
    pausado: false,
    ...patch,
  };
}

/** O operador leu o resumo desta leitura e confirmou, com "Permitir baixar preços". */
function confirmado(
  p: PlanoPublicacao,
  viva: ShopeeModelList,
  patch: Partial<ControleDeRecriacao> = {},
): ControleDeRecriacao {
  const { assinatura } = resumirRecriacao(
    decidirModelos(p.modelosEntrada, viva, ITEM_ID),
    controle(),
    ITEM_ID,
  );
  return controle({
    autorizacao: { ...SEM_AUTORIZACAO_DE_RECRIACAO, assinatura, baixarPreco: true },
    ...patch,
  });
}

interface ClienteFake {
  readonly client: ClienteDeModelos;
  readonly chamadas: ChamadaShopee[];
  readonly ops: () => readonly string[];
  corpoDe: (op: string) => unknown;
}

/**
 * A client over the five ops this leg owns, recording every call IN ORDER.
 *
 * `leituras` is a QUEUE: the update path consumes one at the top of the leg and
 * one as the reconciliation read, so the two readings can differ — which is the
 * only way to prove the sent `model_list` came from the second.
 */
function clienteFake(cfg: {
  readonly leituras?: readonly ShopeeModelList[];
  readonly init?: ShopeeTierWriteResponse;
  readonly add?: ShopeeTierWriteResponse;
  readonly ackTier?: ShopeeWriteAck;
  readonly ackModel?: ShopeeWriteAck;
  readonly falhaEm?: { readonly op: string; readonly erro: Error };
}): ClienteFake {
  const chamadas: ChamadaShopee[] = [];
  const fila = [...(cfg.leituras ?? [])];

  function registrar(op: string, corpo: unknown): void {
    chamadas.push({ op, corpo });
    if (cfg.falhaEm?.op === op) throw cfg.falhaEm.erro;
  }

  const client: ClienteDeModelos = {
    getModelList: (p) => {
      registrar('getModelList', p);
      // A QUEUE that never empties: the last reading answers every further call,
      // so a test supplies one entry when both reads see the same tree and two
      // when they must differ.
      const proxima = fila.length > 1 ? fila.shift() : fila[0];
      return Promise.resolve(proxima ?? arvore([], []));
    },
    initTierVariation: (body) => {
      registrar('initTierVariation', body);
      return Promise.resolve(cfg.init ?? tierWrite([]));
    },
    updateTierVariation: (body) => {
      registrar('updateTierVariation', body);
      return Promise.resolve(cfg.ackTier ?? ack());
    },
    addModel: (body) => {
      registrar('addModel', body);
      return Promise.resolve(cfg.add ?? tierWrite([]));
    },
    updateModel: (body) => {
      registrar('updateModel', body);
      return Promise.resolve(cfg.ackModel ?? ack());
    },
    unlistItem: (body) => {
      registrar('unlistItem', body);
      return Promise.reject(new Error('unlistItem fora do roteiro'));
    },
    updateStock: (body) => {
      registrar('updateStock', body);
      return Promise.reject(new Error('updateStock fora do roteiro'));
    },
  };

  return {
    client,
    chamadas,
    ops: () => chamadas.map((c) => c.op),
    corpoDe: (op) => chamadas.find((c) => c.op === op)?.corpo,
  };
}

function deps(db: FakeDb, cliente: ClienteFake): DepsModelos {
  return { db: asDb(db), client: cliente.client, integracaoId: INTEGRACAO, nowMs: AGORA };
}

/* ------------------------------- db seeding ------------------------------- */

function semearFilhos(db: FakeDb, ...ids: readonly string[]): void {
  for (const id of ids) db.seed(`produtos/${id}`, { nome: `Filho ${id}`, paiId: PAI });
}

function semearVinculo(
  db: FakeDb,
  filhoId: string,
  docId: string,
  extra: Record<string, unknown> = {},
): void {
  db.seed(`produtos/${filhoId}/variashopee/${docId}`, {
    contaVariacaoShopeeOuterRef: REF_CONTA,
    produtoShopeeOuterRef: REF_LINK_PAI,
    model_id: MODEL_A,
    tier_index: [0],
    model_status: SHOPEE_MODEL_STATUS.normal,
    ...extra,
  });
}

function vinculo(
  produtoId: string,
  linkDocId: string,
  modelId: number,
  tierIndex: readonly number[],
): LinkDeVariacao {
  return {
    produtoId,
    linkDocId,
    raw: {},
    modelId,
    tierIndex,
    modelStatus: SHOPEE_MODEL_STATUS.normal,
    modeloAusenteEm: null,
  };
}

function docsEm(db: FakeDb, filhoId: string): Record<string, unknown>[] {
  return db
    .idsEm(`produtos/${filhoId}/variashopee`)
    .map(
      (id) =>
        (db.store[`produtos/${filhoId}/variashopee/${id}`]?.data ?? {}) as Record<string, unknown>,
    );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */
/*                  (1) o caminho de CREATE — init + mintagem                  */
/* -------------------------------------------------------------------------- */

describe('aplicarModelos — o create com filhos', () => {
  it('manda UM init_tier_variation e só depois lê o get_model_list de reconciliação', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' },
            { model_id: MODEL_B, tier_index: [1], model_sku: 'SKU-v-preto' },
          ],
        ),
      ],
      init: tierWrite([
        { model_id: MODEL_A, tier_index: [0] },
        { model_id: MODEL_B, tier_index: [1] },
      ]),
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual(['initTierVariation', 'getModelList']);
    expect(r.acao).toBe('init');
    expect(r.total).toBe(2);
    expect(r.criados).toBe(2);
    expect(r.passos.map((x) => x.tipo)).toEqual(['init_tier_variation', 'get_model_list']);
  });

  it('o corpo do init carrega os modelos completos e a árvore padronizada', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' },
            { model_id: MODEL_B, tier_index: [1], model_sku: 'SKU-v-preto' },
          ],
        ),
      ],
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.corpoDe('initTierVariation')).toEqual({
      item_id: ITEM_ID,
      model: [
        {
          tier_index: [0],
          original_price: 39.9,
          seller_stock: [{ stock: 5 }],
          model_sku: 'SKU-v-azul',
        },
        {
          tier_index: [1],
          original_price: 39.9,
          seller_stock: [{ stock: 5 }],
          model_sku: 'SKU-v-preto',
        },
      ],
      standardise_tier_variation: [
        {
          variation_id: 0,
          variation_name: 'Cor',
          variation_option_list: [
            { variation_option_id: 0, variation_option_name: 'Azul' },
            { variation_option_id: 0, variation_option_name: 'Preto' },
          ],
        },
      ],
    });
  });

  it('os vínculos novos nascem apontando para o documento do LINK PAI', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0] },
            { model_id: MODEL_B, tier_index: [1] },
          ],
        ),
      ],
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(docsEm(db, FILHO_A)).toEqual([
      {
        contaVariacaoShopeeOuterRef: REF_CONTA,
        produtoShopeeOuterRef: REF_LINK_PAI,
        model_id: MODEL_A,
        tier_index: [0],
        model_status: SHOPEE_MODEL_STATUS.normal,
        promotion_id: null,
        modeloAusenteEm: null,
        // Step 12's two child diagnostics — born null, stamped only by the stock
        // sender's refusal write-back (`variacaoShopeeLinkSchema`).
        estoqueRecusaEm: null,
        estoqueRecusaCodigo: null,
        // Step 13's four child price diagnostics — born null, stamped only by the
        // price sender's write-backs (`variacaoShopeeLinkSchema`).
        precoEnviado: null,
        precoEnviadoEm: null,
        precoRecusaEm: null,
        precoRecusaCodigo: null,
        // Step 19's kit-recipe fingerprint — born null; stamped only on a kit model row
        // whose read-back folds equal (`variacaoShopeeLinkSchema`).
        receitaKitConferida: null,
      },
    ]);
    expect(docsEm(db, FILHO_B)[0]?.model_id).toBe(MODEL_B);
  });

  it('⛔ um modelo que a Shopee devolveu com model_id 0 NUNCA vira vínculo', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0] },
            { model_id: 0, tier_index: [1] },
          ],
        ),
      ],
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(r.criados).toBe(1);
    expect(r.ignorados).toBe(1);
    expect(r.semFilho).toEqual([]);
    expect(docsEm(db, FILHO_B)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*            (2) o republish — a lista vem da leitura FRESCA (M-50)           */
/* -------------------------------------------------------------------------- */

/** The three children, the three live options and the two stored links. */
function cenarioDeRepublish(db: FakeDb): {
  readonly p: PlanoPublicacao;
  readonly fresca: ShopeeModelList;
  /** The reconciliation reading, AFTER `add_model` minted the third position. */
  readonly depois: ShopeeModelList;
} {
  semearFilhos(db, FILHO_A, FILHO_B, FILHO_C);
  semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [1] });
  semearVinculo(db, FILHO_B, 'v-b', { model_id: MODEL_B, tier_index: [0] });

  // ⚠️ The live models sit at the OPPOSITE positions from ours, and a third
  // model (`MODEL_ORFAO`) has no child at all.
  const fresca = arvore(
    ['Azul', 'Preto', 'Verde'],
    [
      { model_id: MODEL_A, tier_index: [1], model_sku: 'SKU-v-azul' },
      { model_id: MODEL_B, tier_index: [0], model_sku: 'SKU-v-preto' },
      { model_id: MODEL_ORFAO, tier_index: [2], model_sku: 'SKU-do-vendedor' },
    ],
  );

  const depois = arvore(
    ['Azul', 'Preto', 'Verde', 'Vermelho'],
    [
      { model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' },
      { model_id: MODEL_B, tier_index: [1], model_sku: 'SKU-v-preto' },
      { model_id: MODEL_ORFAO, tier_index: [2], model_sku: 'SKU-do-vendedor' },
      { model_id: MODEL_NOVO, tier_index: [3], model_sku: 'SKU-v-vermelho' },
    ],
  );

  const p = plano({
    ehAtualizacao: true,
    link: LINK,
    linkDocId: LINK_PAI,
    filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto'), filho(FILHO_C, 'v-vermelho')],
    linksDeVariacao: [vinculo(FILHO_A, 'v-a', MODEL_A, [1]), vinculo(FILHO_B, 'v-b', MODEL_B, [0])],
  });

  return { p, fresca, depois };
}

describe('aplicarModelos — o republish', () => {
  it('M-50: o model_list vem da leitura FRESCA, nunca dos vínculos armazenados', async () => {
    const db = new FakeDb();
    const { p, fresca, depois } = cenarioDeRepublish(db);
    const cliente = clienteFake({
      leituras: [fresca, depois],
      add: tierWrite([{ model_id: MODEL_NOVO, tier_index: [3] }]),
    });

    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    const corpo = cliente.corpoDe('updateTierVariation') as {
      readonly model_list: readonly { readonly model_id: number }[];
    };
    expect(corpo.model_list.map((m) => m.model_id)).toEqual([MODEL_A, MODEL_B, MODEL_ORFAO]);
  });

  it('M-51: o model_list RE-LISTA todo modelo vivo, inclusive o que não tem filho', async () => {
    const db = new FakeDb();
    const { p, fresca, depois } = cenarioDeRepublish(db);
    const cliente = clienteFake({
      leituras: [fresca, depois],
      add: tierWrite([{ model_id: MODEL_NOVO, tier_index: [3] }]),
    });

    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    const corpo = cliente.corpoDe('updateTierVariation') as {
      readonly model_list: readonly { readonly model_id: number }[];
      readonly standardise_tier_variation: readonly {
        readonly variation_option_list: readonly { readonly variation_option_name: string }[];
      }[];
    };
    expect(corpo.model_list.map((m) => m.model_id)).toContain(MODEL_ORFAO);
    // A opção ocupada por um modelo sem filho permanece no conjunto enviado.
    expect(
      corpo.standardise_tier_variation[0]?.variation_option_list.map(
        (o) => o.variation_option_name,
      ),
    ).toEqual(['Azul', 'Preto', 'Verde', 'Vermelho']);
    expect(r.semFilho).toEqual([{ model_id: MODEL_ORFAO, model_sku: 'SKU-do-vendedor' }]);
  });

  it('M-52: add_model roda DEPOIS de update_tier_variation', async () => {
    const db = new FakeDb();
    const { p, fresca, depois } = cenarioDeRepublish(db);
    const cliente = clienteFake({
      leituras: [fresca, depois],
      add: tierWrite([{ model_id: MODEL_NOVO, tier_index: [3] }]),
    });

    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual([
      'getModelList',
      'updateTierVariation',
      'addModel',
      'getModelList',
    ]);
    const corpo = cliente.corpoDe('addModel') as {
      readonly model_list: readonly { readonly model_sku?: string }[];
    };
    expect(corpo.model_list.map((m) => m.model_sku)).toEqual(['SKU-v-vermelho']);
  });

  it('a posição de cada modelo casado é a NOSSA, e a do modelo sem filho é a dele', async () => {
    const db = new FakeDb();
    const { p, fresca, depois } = cenarioDeRepublish(db);
    const cliente = clienteFake({
      leituras: [fresca, depois],
      add: tierWrite([{ model_id: MODEL_NOVO, tier_index: [3] }]),
    });

    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.corpoDe('updateTierVariation')).toMatchObject({
      item_id: ITEM_ID,
      model_list: [
        { model_id: MODEL_A, tier_index: [0] },
        { model_id: MODEL_B, tier_index: [1] },
        { model_id: MODEL_ORFAO, tier_index: [2] },
      ],
    });
  });

  it('update_model entra só pelo sku divergente, e nunca leva preço nem estoque', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0] });
    const fresca = arvore(
      ['Azul'],
      [{ model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-ANTIGO' }],
    );
    const cliente = clienteFake({ leituras: [fresca, fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [vinculo(FILHO_A, 'v-a', MODEL_A, [0])],
    });
    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual([
      'getModelList',
      'updateTierVariation',
      'updateModel',
      'getModelList',
    ]);
    expect(cliente.corpoDe('updateModel')).toEqual({
      item_id: ITEM_ID,
      model: [{ model_id: MODEL_A, model_sku: 'SKU-v-azul' }],
    });
  });

  it('nada a mandar: UMA leitura só, e ela mesma serve de reconciliação', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0] });
    const fresca = arvore(
      ['Azul'],
      [{ model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' }],
    );
    const cliente = clienteFake({ leituras: [fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [vinculo(FILHO_A, 'v-a', MODEL_A, [0])],
    });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual(['getModelList']);
    expect(r.acao).toBe('nenhuma');
    expect(r.atualizados).toBe(0);
    expect(r.criados).toBe(0);
  });

  it('só a CAPA da variação mudou: update_tier_variation com a imagem nova e o model_list intacto', async () => {
    // O cenário do sandbox: as fotos foram trocadas, nenhum modelo mudou. Antes,
    // o leg planejava `nenhuma` e a capa nova nunca saía.
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0] });
    semearVinculo(db, FILHO_B, 'v-b', { model_id: MODEL_B, tier_index: [1] });
    const fresca = shopeeModelListPayloadSchema.parse({
      tier_variation: [
        shopeeTierVariationSchema.parse({
          name: 'Cor',
          option_list: [
            { option: 'Azul', image: { image_id: 'img-azul-velha', image_url: null } },
            { option: 'Preto', image: { image_id: 'img-preto-velha', image_url: null } },
          ],
        }),
      ],
      standardise_tier_variation: null,
      model: [
        { model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' },
        { model_id: MODEL_B, tier_index: [1], model_sku: 'SKU-v-preto' },
      ].map((m) => ({ model_status: SHOPEE_MODEL_STATUS.normal, ...m })),
    });
    const cliente = clienteFake({ leituras: [fresca] });

    const p = planejarPublicacao(
      contexto({
        ehAtualizacao: true,
        link: LINK,
        linkDocId: LINK_PAI,
        grupos: [grupo({ permiteFotos: true })],
        filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')],
        linksDeVariacao: [
          vinculo(FILHO_A, 'v-a', MODEL_A, [0]),
          vinculo(FILHO_B, 'v-b', MODEL_B, [1]),
        ],
      }),
      {
        ...FOTOS,
        imagensDeOpcao: new Map([
          [varianteFakePath(GRUPO, 'v-azul'), 'img-azul-nova'],
          [varianteFakePath(GRUPO, 'v-preto'), 'img-preto-nova'],
        ]),
      },
    );
    expect(p.problemas).toEqual([]);
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual(['getModelList', 'updateTierVariation', 'getModelList']);
    expect(r.acao).toBe('update');
    expect(cliente.corpoDe('updateTierVariation')).toEqual({
      item_id: ITEM_ID,
      model_list: [
        { model_id: MODEL_A, tier_index: [0] },
        { model_id: MODEL_B, tier_index: [1] },
      ],
      standardise_tier_variation: [
        {
          variation_id: 0,
          variation_name: 'Cor',
          variation_option_list: [
            { variation_option_id: 0, variation_option_name: 'Azul', image_id: 'img-azul-nova' },
            { variation_option_id: 0, variation_option_name: 'Preto', image_id: 'img-preto-nova' },
          ],
        },
      ],
    });
  });

  it('uma mudança de PROFUNDIDADE cai no init, não no update', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0, 0] });
    // Dois níveis vivos contra UM nosso.
    const fresca = shopeeModelListPayloadSchema.parse({
      tier_variation: [
        shopeeTierVariationSchema.parse({ name: 'Cor', option_list: [{ option: 'Azul' }] }),
        shopeeTierVariationSchema.parse({ name: 'Tam', option_list: [{ option: 'P' }] }),
      ],
      model: [{ model_id: MODEL_A, tier_index: [0, 0] }],
    });
    const depois = arvore(['Azul'], [{ model_id: MODEL_B, tier_index: [0] }]);
    const cliente = clienteFake({ leituras: [fresca, depois] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul', { linkDocId: 'v-a' })],
      linksDeVariacao: [vinculo(FILHO_A, 'v-a', MODEL_A, [0, 0])],
    });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, confirmado(p, fresca));

    expect(cliente.ops()).toEqual(['getModelList', 'initTierVariation', 'getModelList']);
    expect(r.acao).toBe('init');
    // O init invalidou o model_id: o vínculo é RE-APONTADO no lugar, nunca duplicado.
    expect(r.repontados).toBe(1);
    expect(docsEm(db, FILHO_A)).toHaveLength(1);
    expect(docsEm(db, FILHO_A)[0]?.model_id).toBe(MODEL_B);
    expect(docsEm(db, FILHO_A)[0]?.modeloAusenteEm).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                      (3) a sincronização dos vínculos                       */
/* -------------------------------------------------------------------------- */

describe('aplicarModelos — os vínculos de variação', () => {
  it('o vínculo cujo modelo desapareceu é MARCADO, e o patch é PLANO', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0] });
    semearVinculo(db, FILHO_B, 'v-b', { model_id: MODEL_B, tier_index: [1] });
    const fresca = arvore(
      ['Azul', 'Preto'],
      [{ model_id: MODEL_A, tier_index: [0], model_sku: 'SKU-v-azul' }],
    );
    const cliente = clienteFake({ leituras: [fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [
        vinculo(FILHO_A, 'v-a', MODEL_A, [0]),
        vinculo(FILHO_B, 'v-b', MODEL_B, [1]),
      ],
    });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(r.marcados).toBe(1);
    expect(r.desaparecidos).toEqual([{ produtoId: FILHO_B, modelId: MODEL_B }]);
    const patch = db.patches.find((x) => x.path.includes(FILHO_B))?.patch ?? {};
    expect(patch).toEqual({
      model_status: SHOPEE_MODEL_STATUS.unavailable,
      modeloAusenteEm: AGORA,
    });
    for (const valor of Object.values(patch)) {
      expect(typeof valor === 'object' && valor !== null).toBe(false);
    }
  });

  it('o vínculo que mudou de POSIÇÃO é refrescado no lugar, nunca recriado', async () => {
    const db = new FakeDb();
    const { p, fresca, depois } = cenarioDeRepublish(db);
    const cliente = clienteFake({
      leituras: [fresca, depois],
      add: tierWrite([{ model_id: MODEL_NOVO, tier_index: [3] }]),
    });

    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    // O update_tier_variation mudou os modelos vivos para as NOSSAS posições, e
    // a leitura de reconciliação reporta as novas: os dois vínculos são
    // refrescados — no MESMO documento, com o model_id intacto.
    expect(r.atualizados).toBe(2);
    expect(r.marcados).toBe(0);
    expect(docsEm(db, FILHO_A)).toHaveLength(1);
    expect(docsEm(db, FILHO_A)[0]).toMatchObject({ model_id: MODEL_A, tier_index: [0] });
    expect(docsEm(db, FILHO_B)).toHaveLength(1);
    expect(docsEm(db, FILHO_B)[0]).toMatchObject({ model_id: MODEL_B, tier_index: [1] });
    // E o filho NOVO ganha o vínculo que ainda não existia, do modelo que o
    // add_model acabou de criar.
    expect(r.criados).toBe(1);
    expect(docsEm(db, FILHO_C)[0]?.model_id).toBe(MODEL_NOVO);
  });

  it('a conta do vínculo é filtrada: um vínculo de OUTRA conta não é tocado', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    semearVinculo(db, FILHO_A, 'v-a', {
      [INDICE_VARIACAO.campos[1]]: 'documents/integracao/outra',
      model_id: MODEL_B,
      tier_index: [9],
    });
    const fresca = arvore(['Azul'], [{ model_id: MODEL_A, tier_index: [0] }]);
    const cliente = clienteFake({ leituras: [fresca, fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [],
    });
    await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(db.patches.filter((x) => x.path.endsWith('variashopee/v-a'))).toEqual([]);
  });

  it('a LISTAGEM do vínculo é filtrada (passo 19): a linha de OUTRA listagem do mesmo filho não é marcada', async () => {
    // R-12(e): o filho carrega também a linha do kit nativo que substituiu este
    // anúncio (L8). A leitura DESTE anúncio não conhece o modelo do kit, e uma
    // sincronização por PRODUTO o marcaria ausente — e os passos 12/13 deixariam
    // de servir um anúncio que continua vendendo.
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    semearVinculo(db, FILHO_A, 'v-a', { model_id: MODEL_A, tier_index: [0] });
    semearVinculo(db, FILHO_A, 'v-kit', {
      produtoShopeeOuterRef: `documents/produtos/${PAI}/prodshopee/link-kit`,
      model_id: 2000458820,
      tier_index: [0],
    });
    const fresca = arvore(['Azul'], [{ model_id: MODEL_A, tier_index: [0] }]);
    const cliente = clienteFake({ leituras: [fresca, fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [vinculo(FILHO_A, 'v-a', MODEL_A, [0])],
    });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(r.marcados).toBe(0);
    expect(db.patches.filter((x) => x.path.endsWith('variashopee/v-kit'))).toEqual([]);
    const doKit = db.store[`produtos/${FILHO_A}/variashopee/v-kit`]?.data;
    expect(doKit?.model_status).toBe(SHOPEE_MODEL_STATUS.normal);
    expect(doKit?.modeloAusenteEm).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/*                   (4) o cruzamento, os avisos e as falhas                   */
/* -------------------------------------------------------------------------- */

describe('aplicarModelos — o eco da escrita nunca é a autoridade', () => {
  it('uma divergência de contagem no pareamento é UM console.warn, nunca um valor', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0] },
            { model_id: MODEL_B, tier_index: [1] },
          ],
        ),
      ],
      // Mandamos DOIS modelos e a resposta pareou UM (a outra linha veio ilegível).
      init: tierWrite([{ model_id: MODEL_A, tier_index: [0] }, null]),
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    const linhas = warn.mock.calls.filter((c) => String(c[0]).includes('pareamento'));
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.[1]).toEqual({
      etapa: 'init_tier_variation',
      esperados: 2,
      recebidos: 1,
    });
    // O eco não decidiu nada: os dois vínculos saíram da leitura de reconciliação.
    expect(r.criados).toBe(2);
  });

  it('o warning do envelope é coletado no resultado, e o ruído da Shopee é descartado', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0] },
            { model_id: MODEL_B, tier_index: [1] },
          ],
        ),
      ],
      init: tierWrite([], 'model created with a deadline notice'),
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(r.avisos).toEqual(['model created with a deadline notice']);
  });

  it('⚠️ NEAR-MISS: "success" e "" são ruído e não entram nos avisos', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    const cliente = clienteFake({
      leituras: [arvore(['Azul'], [{ model_id: MODEL_A, tier_index: [0] }])],
      init: tierWrite([], 'success'),
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul')] });
    const r = await aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle());

    expect(r.avisos).toEqual([]);
  });

  it('⛔ uma falha da Shopee PROPAGA — nada aqui a engole', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A, FILHO_B);
    const erro = new Error('error_param: Model tier_index error');
    const cliente = clienteFake({
      leituras: [
        arvore(
          ['Azul', 'Preto'],
          [
            { model_id: MODEL_A, tier_index: [0] },
            { model_id: MODEL_B, tier_index: [1] },
          ],
        ),
      ],
      falhaEm: { op: 'initTierVariation', erro },
    });

    const p = plano({ filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto')] });
    await expect(aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle())).rejects.toBe(
      erro,
    );

    expect(cliente.ops()).toEqual(['initTierVariation']);
    expect(docsEm(db, FILHO_A)).toEqual([]);
  });

  it('a árvore FRESCA que estoura o teto de opções BLOQUEIA antes de qualquer escrita', async () => {
    const db = new FakeDb();
    semearFilhos(db, FILHO_A);
    const nomes = Array.from({ length: SHOPEE_TIER_MAX_OPTIONS }, (_, i) => `Cor ${String(i)}`);
    const fresca = arvore(nomes, [{ model_id: MODEL_A, tier_index: [0] }]);
    const cliente = clienteFake({ leituras: [fresca, fresca] });

    const p = plano({
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      filhos: [filho(FILHO_A, 'v-azul')],
      linksDeVariacao: [],
    });

    await expect(
      aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle()),
    ).rejects.toBeInstanceOf(ShopeePublishBlockedError);
    expect(cliente.ops()).toEqual(['getModelList']);
    expect(db.writes).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*          (5) mais de 50 variações — uma chamada leva 50, um item 100         */
/* -------------------------------------------------------------------------- */

interface ModeloVivoFake {
  model_id: number;
  tier_index: readonly number[];
  model_sku: string;
}

type OpDeModelos = keyof ClienteDeModelos;

/**
 * Uma Shopee de mentira COM ESTADO, para as sequências em que uma chamada depende
 * da anterior — e para a RETOMADA, em que a segunda publicação encontra o que a
 * primeira deixou.
 *
 * Ela recusa o que a de verdade documenta: mais de 50 modelos numa chamada, e um
 * modelo numa posição já ocupada. `update_tier_variation` é troca de lista
 * COMPLETA: o modelo omitido some. ⚠️ O teto do ITEM ela não impõe — quem tem de
 * impor somos nós, antes da primeira escrita.
 */
class LojaFake {
  readonly chamadas: { readonly op: OpDeModelos; readonly corpo: unknown }[] = [];
  /** A enésima chamada de uma op que falha, ANTES de a loja mudar. */
  falha: { readonly op: OpDeModelos; readonly n: number; readonly erro: Error } | null = null;
  private proximoId = 7000;

  constructor(
    public opcoes: readonly string[] = [],
    public modelos: ModeloVivoFake[] = [],
  ) {}

  ops(): readonly OpDeModelos[] {
    return this.chamadas.map((c) => c.op);
  }

  /** O que `getModelList` responderia agora, sem contar uma chamada. */
  leitura(): ShopeeModelList {
    return arvore(
      this.opcoes,
      this.modelos.map((m) => ({ ...m })),
    );
  }

  /** O tamanho da lista de modelos de cada chamada de `op`, em ordem. */
  tamanhos(op: OpDeModelos): readonly number[] {
    return this.corpos(op).map((c) => (c.model_list ?? c.model ?? []).length);
  }

  corpos(op: OpDeModelos): readonly {
    readonly model?: readonly { readonly model_sku?: string }[];
    readonly model_list?: readonly { readonly model_sku?: string; readonly model_id?: number }[];
  }[] {
    return this.chamadas.filter((c) => c.op === op).map((c) => c.corpo as never);
  }

  private entrar(op: OpDeModelos, corpo: unknown): void {
    this.chamadas.push({ op, corpo });
    const n = this.chamadas.filter((c) => c.op === op).length;
    if (this.falha?.op === op && this.falha.n === n) throw this.falha.erro;
  }

  private criar(
    novos: readonly { readonly tier_index: readonly number[]; readonly model_sku?: string }[],
  ): ShopeeTierWriteResponse {
    if (novos.length < 1 || novos.length > 50) {
      throw new Error(`a chamada levou ${String(novos.length)} modelos`);
    }
    const criados = novos.map((m) => {
      const posicao = JSON.stringify(m.tier_index);
      if (this.modelos.some((v) => JSON.stringify(v.tier_index) === posicao)) {
        throw new Error(`a posição ${posicao} já tem modelo`);
      }
      const vivo = {
        model_id: this.proximoId++,
        tier_index: m.tier_index,
        model_sku: m.model_sku ?? '',
      };
      this.modelos.push(vivo);
      return vivo;
    });
    return tierWrite(criados.map(({ model_id, tier_index }) => ({ model_id, tier_index })));
  }

  readonly client: ClienteDeModelos = {
    getModelList: async (p) => {
      this.entrar('getModelList', p);
      return this.leitura();
    },
    initTierVariation: async (body) => {
      this.entrar('initTierVariation', body);
      this.modelos = [];
      this.opcoes = nomesDasOpcoes(body.standardise_tier_variation);
      return this.criar(body.model);
    },
    updateTierVariation: async (body) => {
      this.entrar('updateTierVariation', body);
      const lista = body.model_list ?? [];
      this.modelos = this.modelos.flatMap((m) => {
        const linha = lista.find((l) => l.model_id === m.model_id);
        return linha === undefined ? [] : [{ ...m, tier_index: linha.tier_index }];
      });
      this.opcoes = nomesDasOpcoes(body.standardise_tier_variation);
      return ack();
    },
    addModel: async (body) => {
      this.entrar('addModel', body);
      return this.criar(body.model_list);
    },
    updateModel: async (body) => {
      this.entrar('updateModel', body);
      if (body.model.length > 50) throw new Error('update_model levou mais de 50 modelos');
      for (const linha of body.model) {
        const vivo = this.modelos.find((m) => m.model_id === linha.model_id);
        if (vivo !== undefined && linha.model_sku !== undefined) vivo.model_sku = linha.model_sku;
      }
      return ack();
    },
    unlistItem: async (body) => {
      this.entrar('unlistItem', body);
      return shopeeUnlistItemSchema.parse({
        error: '',
        response: { success_list: body.item_list, failure_list: [] },
      });
    },
    updateStock: async (body) => {
      this.entrar('updateStock', body);
      return shopeeUpdateStockSchema.parse({
        error: '',
        response: { success_list: body.stock_list, failure_list: [] },
      });
    },
  };
}

function nomesDasOpcoes(
  tiers:
    | readonly {
        readonly variation_option_list: readonly { readonly variation_option_name?: string }[];
      }[]
    | undefined,
): readonly string[] {
  return (tiers?.[0]?.variation_option_list ?? []).map((o) => o.variation_option_name ?? '');
}

describe('aplicarModelos — mais de 50 variações', () => {
  const idDoFilho = (i: number) => `filho-${String(i)}`;
  const nomeDaOpcao = (i: number) => `Cor ${String(i)}`;
  const indices = (n: number, de = 0) => Array.from({ length: n }, (_, i) => de + i);

  function grupoDe(n: number): GrupoParaTier {
    return grupo({
      variacoes: indices(n).map((i) => ({
        varianteId: `v-${String(i)}`,
        nome: nomeDaOpcao(i),
        ordem: i,
      })),
    });
  }

  function linksGravados(db: FakeDb, i: number): Record<string, unknown>[] {
    return docsEm(db, idDoFilho(i));
  }

  /** O plano que a publicação montaria AGORA, com os vínculos lidos do banco. */
  function planoAtual(db: FakeDb, n: number, ehAtualizacao: boolean): PlanoPublicacao {
    const links = indices(n).flatMap((i): LinkDeVariacao[] => {
      const [docId] = db.idsEm(`produtos/${idDoFilho(i)}/variashopee`);
      const [dados] = linksGravados(db, i);
      if (docId === undefined || dados === undefined) return [];
      return [
        vinculo(
          idDoFilho(i),
          docId,
          dados.model_id as number,
          dados.tier_index as readonly number[],
        ),
      ];
    });
    return plano({
      grupos: [grupoDe(n)],
      filhos: indices(n).map((i) =>
        filho(idDoFilho(i), `v-${String(i)}`, {
          ordem: i,
          linkDocId: links.find((l) => l.produtoId === idDoFilho(i))?.linkDocId ?? null,
        }),
      ),
      ...(ehAtualizacao
        ? { ehAtualizacao, link: LINK, linkDocId: LINK_PAI, linksDeVariacao: links }
        : {}),
    });
  }

  function semearVinculos(db: FakeDb, n: number, tierIndexDe: (i: number) => number[]): void {
    for (const i of indices(n)) {
      semearVinculo(db, idDoFilho(i), `l-${String(i)}`, {
        model_id: 100 + i,
        tier_index: tierIndexDe(i),
        modeloAusenteEm: null,
      });
    }
  }

  function publicar(
    db: FakeDb,
    loja: LojaFake,
    n: number,
    ehAtualizacao = false,
    ctrl = controle(),
  ) {
    return aplicarModelos(
      { db: asDb(db), client: loja.client, integracaoId: INTEGRACAO, nowMs: AGORA },
      planoAtual(db, n, ehAtualizacao),
      ITEM_ID,
      LINK_PAI,
      ctrl,
    );
  }

  /** Republicar com a recriação confirmada sobre o que a loja tem AGORA. */
  function recriar(db: FakeDb, loja: LojaFake, n: number) {
    return publicar(db, loja, n, true, confirmado(planoAtual(db, n, true), loja.leitura()));
  }

  function bancoCom(n: number): FakeDb {
    const db = new FakeDb();
    semearFilhos(db, ...indices(n).map(idDoFilho));
    return db;
  }

  /** Cada filho com UM vínculo, vivo, no modelo que ocupa a posição DELE. */
  function conferirVinculos(db: FakeDb, loja: LojaFake, n: number): void {
    for (const i of indices(n)) {
      const vivo = loja.modelos.find((m) => m.tier_index[0] === i);
      expect(vivo?.model_sku).toBe(`SKU-v-${String(i)}`);
      expect(linksGravados(db, i)).toEqual([
        expect.objectContaining({
          model_id: vivo?.model_id,
          tier_index: [i],
          model_status: SHOPEE_MODEL_STATUS.normal,
          modeloAusenteEm: null,
        }),
      ]);
    }
  }

  const OP_DO_PASSO: Readonly<Record<string, OpDeModelos>> = {
    get_model_list: 'getModelList',
    init_tier_variation: 'initTierVariation',
    update_tier_variation: 'updateTierVariation',
    add_model: 'addModel',
    update_model: 'updateModel',
  };

  it('PAR: 50 cabem numa chamada — a sequência de sempre, sem add_model', async () => {
    const db = bancoCom(50);
    const loja = new LojaFake();
    const r = await publicar(db, loja, 50);

    expect(loja.ops()).toEqual(['initTierVariation', 'getModelList']);
    expect(loja.tamanhos('initTierVariation')).toEqual([50]);
    expect(r).toMatchObject({ acao: 'init', total: 50, criados: 50, marcados: 0 });
    conferirVinculos(db, loja, 50);
  });

  it.each([
    { n: 51, partes: [50, 1] },
    { n: 100, partes: [50, 50] },
  ])(
    '$n variações: init com TODAS as opções e 50 modelos, e o resto em add_model',
    async ({ n, partes }) => {
      const db = bancoCom(n);
      const loja = new LojaFake();
      const r = await publicar(db, loja, n);

      expect(loja.ops()).toEqual(['initTierVariation', 'getModelList', 'addModel', 'getModelList']);
      expect([...loja.tamanhos('initTierVariation'), ...loja.tamanhos('addModel')]).toEqual(partes);
      // As opções vão TODAS no init: add_model só ocupa uma posição que já existe.
      expect(loja.opcoes).toEqual(indices(n).map(nomeDaOpcao));
      expect(loja.modelos).toHaveLength(n);
      expect(r).toMatchObject({ total: n, criados: n, repontados: 0, marcados: 0, semFilho: [] });
      conferirVinculos(db, loja, n);

      // O que o plano ANUNCIA é o que a loja recebeu, chamada por chamada.
      expect(r.passos.map((p) => OP_DO_PASSO[p.tipo])).toEqual(loja.ops());
      expect(planoAtual(new FakeDb(), n, false).passos.map((p) => p.tipo)).toEqual(
        expect.arrayContaining(['init_tier_variation', 'add_model']),
      );
    },
  );

  it('a recusa da SEGUNDA chamada deixa as 50 primeiras vinculadas, e a retomada manda só as que faltam', async () => {
    const db = bancoCom(100);
    const loja = new LojaFake();
    const recusa = new Error('a Shopee recusou a segunda chamada');
    loja.falha = { op: 'addModel', n: 1, erro: recusa };

    await expect(publicar(db, loja, 100)).rejects.toBe(recusa);
    expect(loja.modelos).toHaveLength(50);
    for (const i of indices(50)) {
      expect(linksGravados(db, i)[0]?.model_id).toBe(
        loja.modelos.find((m) => m.tier_index[0] === i)?.model_id,
      );
    }
    for (const i of indices(50, 50)) expect(linksGravados(db, i)).toEqual([]);

    // A publicação seguinte é uma ATUALIZAÇÃO: o item já existe.
    const idsDaPrimeira = loja.modelos.map((m) => m.model_id);
    loja.falha = null;
    loja.chamadas.length = 0;
    const r = await publicar(db, loja, 100, true);

    expect(loja.ops()).toEqual(['getModelList', 'updateTierVariation', 'addModel', 'getModelList']);
    // Os 50 vivos vão re-listados (omitir um o apagaria) e só os outros 50 são criados.
    expect(loja.corpos('updateTierVariation')[0]?.model_list?.map((m) => m.model_id)).toEqual(
      idsDaPrimeira,
    );
    expect(loja.corpos('addModel')[0]?.model_list?.map((m) => m.model_sku)).toEqual(
      indices(50, 50).map((i) => `SKU-v-${String(i)}`),
    );
    expect(loja.modelos.slice(0, 50).map((m) => m.model_id)).toEqual(idsDaPrimeira);
    expect(r).toMatchObject({ acao: 'update', total: 100, criados: 50, marcados: 0 });
    conferirVinculos(db, loja, 100);
  });

  it('⚠️ a falha é na LEITURA entre as duas chamadas: nada foi vinculado, e a retomada não duplica modelo', async () => {
    const db = bancoCom(60);
    const loja = new LojaFake();
    const queda = new Error('a leitura caiu');
    loja.falha = { op: 'getModelList', n: 1, erro: queda };

    await expect(publicar(db, loja, 60)).rejects.toBe(queda);
    expect(loja.modelos).toHaveLength(50);
    expect(linksGravados(db, 0)).toEqual([]);

    // Sem vínculo gravado, o que casa é o sku / a posição da leitura fresca.
    loja.falha = null;
    const r = await publicar(db, loja, 60, true);
    expect(loja.tamanhos('addModel')).toEqual([10]);
    expect(r).toMatchObject({ total: 60, criados: 60 });
    conferirVinculos(db, loja, 60);
  });

  it('ATUALIZAR um anúncio de 75: a lista completa numa chamada, os skus em partes de 50', async () => {
    const db = bancoCom(75);
    const loja = new LojaFake(
      indices(75).map(nomeDaOpcao),
      indices(75).map((i) => ({ model_id: 100 + i, tier_index: [i], model_sku: 'ANTIGO' })),
    );
    semearVinculos(db, 75, (i) => [i]);
    const r = await publicar(db, loja, 75, true);

    expect(loja.ops()).toEqual([
      'getModelList',
      'updateTierVariation',
      'updateModel',
      'updateModel',
      'getModelList',
    ]);
    expect(loja.tamanhos('updateTierVariation')).toEqual([75]);
    expect(loja.tamanhos('updateModel')).toEqual([50, 25]);
    expect(r.passos.map((p) => OP_DO_PASSO[p.tipo])).toEqual(loja.ops());
    expect(loja.modelos).toHaveLength(75);
    conferirVinculos(db, loja, 75);
  });

  it('de 10 para 100 variações: os 90 novos vão em 50 + 40, com os vínculos gravados entre as duas', async () => {
    const db = bancoCom(100);
    const loja = new LojaFake(
      indices(10).map(nomeDaOpcao),
      indices(10).map((i) => ({
        model_id: 100 + i,
        tier_index: [i],
        model_sku: `SKU-v-${String(i)}`,
      })),
    );
    semearVinculos(db, 10, (i) => [i]);
    loja.falha = { op: 'addModel', n: 2, erro: new Error('caiu na segunda parte') };
    await expect(publicar(db, loja, 100, true)).rejects.toThrow('caiu na segunda parte');
    expect(loja.ops()).toEqual([
      'getModelList',
      'updateTierVariation',
      'addModel',
      'getModelList',
      'addModel',
    ]);
    expect(linksGravados(db, 59)).toHaveLength(1);
    expect(linksGravados(db, 60)).toEqual([]);

    loja.falha = null;
    loja.chamadas.length = 0;
    const r = await publicar(db, loja, 100, true);
    expect(loja.tamanhos('addModel')).toEqual([40]);
    expect(r).toMatchObject({ total: 100, criados: 40 });
    conferirVinculos(db, loja, 100);
  });

  it('⚠️ mudança de profundidade com 60 vínculos: re-apontados em duas partes, nenhum duplicado nem marcado', async () => {
    const db = bancoCom(60);
    // O anúncio vivo tem DOIS tiers; o ERP monta um ⇒ init, e todo model_id morre.
    const loja = new LojaFake(
      indices(60).map(nomeDaOpcao),
      indices(60).map((i) => ({ model_id: 100 + i, tier_index: [i, 0], model_sku: '' })),
    );
    semearVinculos(db, 60, (i) => [i, 0]);
    const r = await recriar(db, loja, 60);

    expect(loja.ops()).toEqual([
      'getModelList',
      'initTierVariation',
      'getModelList',
      'addModel',
      'getModelList',
    ]);
    // A leitura do MEIO só conhece 50 modelos: sincronizar contra ela marcaria os
    // outros dez como ausentes. `marcados` 0 é a prova de que ninguém fez isso.
    expect(r).toMatchObject({ acao: 'init', repontados: 60, criados: 0, marcados: 0 });
    for (const i of indices(60)) {
      expect(db.idsEm(`produtos/${idDoFilho(i)}/variashopee`)).toEqual([`l-${String(i)}`]);
    }
    expect(db.patches.filter((p) => 'modeloAusenteEm' in p.patch)).toEqual([]);
    conferirVinculos(db, loja, 60);
  });

  /** Um anúncio vivo de DOIS tiers com `n` filhos vinculados; o ERP monta um tier só. */
  function anuncioDeDoisTiers(n: number): { readonly db: FakeDb; readonly loja: LojaFake } {
    const db = bancoCom(n);
    const loja = new LojaFake(
      indices(n).map(nomeDaOpcao),
      indices(n).map((i) => ({ model_id: 100 + i, tier_index: [i, 0], model_sku: '' })),
    );
    semearVinculos(db, n, (i) => [i, 0]);
    return { db, loja };
  }

  function conferirUmVinculoPorFilho(db: FakeDb, n: number): void {
    for (const i of indices(n)) {
      expect(db.idsEm(`produtos/${idDoFilho(i)}/variashopee`)).toEqual([`l-${String(i)}`]);
    }
  }

  it('⚠️ mudança de profundidade com a SEGUNDA chamada recusada: a retomada re-aponta os vínculos mortos, sem criar um segundo', async () => {
    const { db, loja } = anuncioDeDoisTiers(60);
    const recusa = new Error('a Shopee recusou a segunda chamada');
    loja.falha = { op: 'addModel', n: 1, erro: recusa };
    await expect(recriar(db, loja, 60)).rejects.toBe(recusa);

    loja.falha = null;
    const r = await publicar(db, loja, 60, true);
    expect(r).toMatchObject({ acao: 'update', repontados: 10, criados: 0, marcados: 0 });
    conferirUmVinculoPorFilho(db, 60);
    conferirVinculos(db, loja, 60);

    // E a publicação seguinte não tem mais nada a curar.
    const terceira = await publicar(db, loja, 60, true);
    expect(terceira).toMatchObject({ acao: 'nenhuma', repontados: 0, desaparecidos: [] });
  });

  it('⚠️ a mesma mudança com a LEITURA do meio caída: os 50 que casam pelo sku também são re-apontados', async () => {
    const { db, loja } = anuncioDeDoisTiers(60);
    const queda = new Error('a leitura caiu');
    // A 1ª leitura é a do anúncio vivo; a 2ª é a que vincularia a primeira parte.
    loja.falha = { op: 'getModelList', n: 2, erro: queda };
    await expect(recriar(db, loja, 60)).rejects.toBe(queda);
    expect(loja.modelos).toHaveLength(50);

    loja.falha = null;
    const r = await publicar(db, loja, 60, true);
    expect(r).toMatchObject({ acao: 'update', repontados: 60, criados: 0, marcados: 0 });
    conferirUmVinculoPorFilho(db, 60);
    conferirVinculos(db, loja, 60);
  });

  it('⚠️ com até 50, a leitura FINAL caída deixa tudo morto: a retomada não manda nada e mesmo assim re-aponta', async () => {
    const { db, loja } = anuncioDeDoisTiers(50);
    const queda = new Error('a leitura caiu');
    loja.falha = { op: 'getModelList', n: 2, erro: queda };
    await expect(recriar(db, loja, 50)).rejects.toBe(queda);

    loja.falha = null;
    const r = await publicar(db, loja, 50, true);
    expect(r).toMatchObject({ acao: 'nenhuma', repontados: 50, criados: 0, marcados: 0 });
    conferirUmVinculoPorFilho(db, 50);
    conferirVinculos(db, loja, 50);
  });

  it('um modelo apagado no Seller Centre e criado de novo: o vínculo antigo vai para o modelo novo', async () => {
    const db = bancoCom(2);
    const loja = new LojaFake(indices(2).map(nomeDaOpcao), [
      { model_id: 100, tier_index: [0], model_sku: 'SKU-v-0' },
    ]);
    semearVinculos(db, 2, (i) => [i]);
    // Uma reverificação já tinha marcado o que sumiu.
    db.seed(`produtos/${idDoFilho(1)}/variashopee/l-1`, {
      ...linksGravados(db, 1)[0],
      model_status: SHOPEE_MODEL_STATUS.unavailable,
      modeloAusenteEm: AGORA - 1,
    });

    const r = await publicar(db, loja, 2, true);
    expect(r).toMatchObject({ acao: 'update', repontados: 1, criados: 0, desaparecidos: [] });
    conferirUmVinculoPorFilho(db, 2);
    conferirVinculos(db, loja, 2);
  });

  it('⚠️ NEAR-MISS: o filho que JÁ tem dois vínculos fica com um só vivo — o morto não rouba o modelo do outro', async () => {
    const db = bancoCom(1);
    const loja = new LojaFake(indices(1).map(nomeDaOpcao), [
      { model_id: 900, tier_index: [0], model_sku: 'SKU-v-0' },
    ]);
    // `a-morto` é o que o publicador lê primeiro; `b-vivo` é o que vale.
    const morto = { model_id: 100, tier_index: [0], modeloAusenteEm: AGORA - 1 };
    semearVinculo(db, idDoFilho(0), 'a-morto', {
      ...morto,
      model_status: SHOPEE_MODEL_STATUS.unavailable,
    });
    semearVinculo(db, idDoFilho(0), 'b-vivo', {
      model_id: 900,
      tier_index: [0],
      model_status: SHOPEE_MODEL_STATUS.normal,
      modeloAusenteEm: null,
    });
    const p = plano({
      grupos: [grupoDe(1)],
      filhos: [filho(idDoFilho(0), 'v-0', { ordem: 0, linkDocId: 'a-morto' })],
      ehAtualizacao: true,
      link: LINK,
      linkDocId: LINK_PAI,
      linksDeVariacao: [
        vinculo(idDoFilho(0), 'a-morto', 100, [0]),
        vinculo(idDoFilho(0), 'b-vivo', 900, [0]),
      ],
    });
    const r = await aplicarModelos(
      { db: asDb(db), client: loja.client, integracaoId: INTEGRACAO, nowMs: AGORA },
      p,
      ITEM_ID,
      LINK_PAI,
      controle(),
    );
    expect(r).toMatchObject({ repontados: 0, criados: 0 });
    expect(r.desaparecidos).toEqual([{ produtoId: idDoFilho(0), modelId: 100 }]);
    expect(db.store[`produtos/${idDoFilho(0)}/variashopee/a-morto`]?.data).toMatchObject(morto);
    expect(db.store[`produtos/${idDoFilho(0)}/variashopee/b-vivo`]?.data).toMatchObject({
      model_id: 900,
      modeloAusenteEm: null,
    });
  });

  it('o teto do ITEM conta os modelos vivos sem filho: 100 passam, 101 BLOQUEIAM antes de qualquer escrita', async () => {
    // Num eixo só, as opções estouram junto; é com DOIS que só a soma mostra: 60
    // modelos do vendedor (P e M) mais os do ERP (G e GG), sobre 30 cores.
    const TAMANHOS = ['P', 'M', 'G', 'GG'];
    const viva = shopeeModelListPayloadSchema.parse({
      tier_variation: [
        { name: 'Cor', option_list: indices(30).map((i) => ({ option: nomeDaOpcao(i) })) },
        { name: 'Tamanho', option_list: TAMANHOS.map((option) => ({ option })) },
      ],
      standardise_tier_variation: null,
      model: indices(60).map((i) => ({
        model_id: 100 + i,
        tier_index: [i % 30, Math.floor(i / 30)],
        model_status: SHOPEE_MODEL_STATUS.normal,
      })),
    });
    const publicarNovos = (n: number) => {
      const db = bancoCom(n);
      const cliente = clienteFake({ leituras: [viva] });
      const p = plano({
        ehAtualizacao: true,
        link: LINK,
        linkDocId: LINK_PAI,
        grupos: [
          grupoDe(30),
          grupo({
            grupoId: 'g-tam',
            nome: 'Tamanho',
            ordem: 2,
            variacoes: TAMANHOS.map((nome, i) => ({ varianteId: nome, nome, ordem: i })),
            linksVariacoesShopee: null,
          }),
        ],
        filhos: indices(n).map((i) =>
          filho(idDoFilho(i), `v-${String(i % 30)}`, {
            sku: `SKU-${String(i)}`,
            ordem: i,
            variacoesUid: [
              varianteFakePath(GRUPO, `v-${String(i % 30)}`),
              varianteFakePath('g-tam', i < 30 ? 'G' : 'GG'),
            ],
          }),
        ),
      });
      return {
        db,
        cliente,
        r: aplicarModelos(deps(db, cliente), p, ITEM_ID, LINK_PAI, controle()),
      };
    };

    const cem = publicarNovos(40);
    expect((await cem.r).semFilho).toHaveLength(60);
    expect(cem.cliente.ops()).toEqual([
      'getModelList',
      'updateTierVariation',
      'addModel',
      'getModelList',
    ]);

    const demais = publicarNovos(41);
    const erro = await demais.r.then(
      () => null,
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(ShopeePublishBlockedError);
    expect((erro as ShopeePublishBlockedError).problemas).toEqual([
      {
        campo: 'model',
        motivo: 'opcoes-demais',
        mensagem:
          'O anúncio ficaria com 101 variações: 60 já na Shopee (60 sem produto no ERP) e 41 a criar; ' +
          'a Shopee aceita no máximo 100 por anúncio.',
      },
    ]);
    expect(demais.cliente.ops()).toEqual(['getModelList']);
    expect(demais.db.writes).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                        (6) o leg que não precisa rodar                      */
/* -------------------------------------------------------------------------- */

describe('aplicarModelos — quando não há leg nenhum', () => {
  it('sem filhos e sem vínculos armazenados: ZERO chamadas à Shopee e ZERO escritas', async () => {
    const db = new FakeDb();
    const cliente = clienteFake({});

    const r = await aplicarModelos(deps(db, cliente), plano(), ITEM_ID, LINK_PAI, controle());

    expect(cliente.ops()).toEqual([]);
    expect(db.writes).toEqual([]);
    expect(r).toEqual({
      acao: 'nenhuma',
      total: 0,
      criados: 0,
      repontados: 0,
      atualizados: 0,
      marcados: 0,
      semFilho: [],
      desaparecidos: [],
      ignorados: 0,
      avisos: [],
      passos: [],
      chamadasDeEstoque: 0,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                         (7) padronizadasDeTiers                            */
/* -------------------------------------------------------------------------- */

describe('padronizadasDeTiers — a projeção mecânica', () => {
  it('manda variation_id sempre; variation_name e variation_group_id só quando existem', () => {
    const projetado = padronizadasDeTiers([
      {
        grupoId: 'g-1',
        variation_id: 0,
        variation_group_id: null,
        variation_name: 'Cor',
        opcoes: [
          {
            varianteId: 'v-1',
            variation_option_id: 0,
            variation_option_name: 'Azul',
            image_id: null,
            ocupadaPorModeloSemFilho: false,
          },
        ],
      },
      {
        grupoId: 'g-2',
        variation_id: 100026,
        variation_group_id: 7,
        variation_name: null,
        opcoes: [
          {
            varianteId: 'v-2',
            variation_option_id: 4,
            variation_option_name: 'P',
            image_id: 'img-op',
            ocupadaPorModeloSemFilho: false,
          },
        ],
      },
    ]);

    expect(projetado).toEqual([
      {
        variation_id: 0,
        variation_name: 'Cor',
        variation_option_list: [{ variation_option_id: 0, variation_option_name: 'Azul' }],
      },
      {
        variation_id: 100026,
        variation_group_id: 7,
        variation_option_list: [
          { variation_option_id: 4, variation_option_name: 'P', image_id: 'img-op' },
        ],
      },
    ]);
    expect('variation_group_id' in (projetado[0] ?? {})).toBe(false);
    expect('variation_name' in (projetado[1] ?? {})).toBe(false);
  });

  it('⚠️ variation_option_id 0 é um VALOR e vai sempre — é o sentinela de opção custom', () => {
    const projetado = padronizadasDeTiers([
      {
        grupoId: 'g-1',
        variation_id: 0,
        variation_group_id: null,
        variation_name: 'Cor',
        opcoes: [
          {
            varianteId: null,
            variation_option_id: 0,
            variation_option_name: 'Azul',
            image_id: null,
            ocupadaPorModeloSemFilho: true,
          },
        ],
      },
    ]);

    expect(projetado[0]?.variation_option_list[0]).toEqual({
      variation_option_id: 0,
      variation_option_name: 'Azul',
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                   (8) C10 — UMA sincronização, importada                    */
/* -------------------------------------------------------------------------- */

describe('modelosPublicacao.ts — a disciplina do arquivo', () => {
  const fonte = readFileSync(
    fileURLToPath(new URL('./modelosPublicacao.ts', import.meta.url)),
    'utf8',
  );

  it('importa sincronizarLinksDeVariacao e NÃO declara nenhuma função sincronizar*', () => {
    expect(fonte).toContain("import { sincronizarLinksDeVariacao } from './linkAnuncio'");
    expect(/\bfunction\s+sincronizar/.exec(fonte)).toBeNull();
    expect(/\bconst\s+sincronizar\w*\s*=/.exec(fonte)).toBeNull();
  });

  it('chama a sincronização UMA vez, em um único lugar', () => {
    const chamadas = fonte.match(/sincronizarLinksDeVariacao\(/g) ?? [];
    expect(chamadas).toHaveLength(1);
  });

  it('não declara nenhum relógio nem espera — os dois são do publicador', () => {
    expect(/Date\.now\(|setTimeout\(/.exec(fonte)).toBeNull();
    expect(fonte).not.toContain('esperar(');
  });
});
