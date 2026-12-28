import { describe, expect, it, vi } from 'vitest';

import {
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_LOGISTICS_FEE_TYPE,
  shopeeLogisticsChannelSchema,
  type ShopeeLogisticsChannel,
} from '@delfrance/integrations-shopee';
import {
  ESTADO_ANUNCIO_SHOPEE,
  fotoSchema,
  lerEntradasShopeeDaConta,
  varianteFakePath,
  type Foto,
} from '@delfrance/schemas';

import type { AtributosProjetados } from '../taxonomia/dto';
import type { LimitesDeItemDto, LimitesDeItemLidos } from '../taxonomia/limites';
import { RELIST_PRIMEIRO, ESPERA_APOS_ADD_ITEM_MS } from './constantesAnuncio';
import { MOTIVO_PROBLEMA_PUBLICACAO, MOTIVO_PUBLICACAO_BLOQUEADA } from './errosPublicacao';
import {
  MOTIVO_FOTO_PUBLICACAO,
  type ResolvedorDeImagensShopee,
  type ResultadoFotosPublicacao,
  type ResumoFotosPublicacao,
} from './fotosPublicacao';
import type { LinkDeVariacao } from './linkAnuncio';
import type { LinkListagemLido, ProdutoParaPublicar } from './montagemAnuncio';
import {
  ORDEM_RELISTAGEM,
  type ContextoPublicacao,
  type FotosResolvidas,
  type PassoPublicacao,
  fotoDaTabelaRecusadaPelaShopee,
  legDeModelosNecessario,
  passosDoLegDeModelos,
  planejarPublicacao,
  primeiroFilhoDoItem,
} from './planoPublicacao';
import {
  MENSAGEM_TABELA_MEDIDAS_FOTO_NAO_ENVIADA,
  MENSAGEM_TABELA_MEDIDAS_FOTO_RECUSADA,
} from './problemasPublicacao';
import { MOTIVO_TAX_INFO_OMITIDO } from './taxInfoPublicacao';
import type {
  FilhoParaPublicar,
  GrupoParaTier,
  ModeloMontado,
  PlanoDeModelos,
} from './tiersPublicacao';

/* -------------------------------------------------------------------------- */
/*                                  fixtures                                  */
/* -------------------------------------------------------------------------- */

const INTEGRACAO = 'int-1';
const ITEM_ID = 2500139861;
const CATEGORIA_FOLHA = 100017;
const CATEGORIA_DO_CORPO = 100099;
const TABELA_NORMAL = 'tab-normal';
const CANAL = 90003;
const PAI = 'prod-pai';
const FILHO_A = 'prod-filho-a';
const FILHO_B = 'prod-filho-b';
const GRUPO = 'g-cor';
const AGORA = 1_757_000_000_000;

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

function limites(bandas: Partial<LimitesDeItemDto> = {}): LimitesDeItemLidos {
  return {
    limites: { ...BANDAS, ...bandas },
    gtinLimit: { gtinValidationRule: 'Optional' },
    supportsPreOrder: true,
  };
}

const PRODUTO: ProdutoParaPublicar = {
  id: PAI,
  nome: 'Camiseta básica branca',
  sku: 'CAM-BR',
  gtin: '07891234567895',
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

function canal(parcial: Record<string, unknown> = {}): ShopeeLogisticsChannel {
  return shopeeLogisticsChannelSchema.parse({
    logistics_channel_id: CANAL,
    enabled: true,
    fee_type: SHOPEE_LOGISTICS_FEE_TYPE.sizeInput,
    ...parcial,
  });
}

const SEM_ATRIBUTOS: AtributosProjetados = { atributos: [], truncated: false };

/** One `linkVariacoesShopee` entry: a CUSTOM variation (`variation_id: 0`). */
function entradaDeGrupo(categoryId: number, integracaoShopeeId: string = INTEGRACAO): unknown {
  return {
    name: 'Cor',
    category_id: categoryId,
    variation_id: 0,
    variation_group_list: 0,
    integracaoShopeeId,
    variationOptions: [],
  };
}

/**
 * A STANDARD entry (`variation_id: 77`) that binds only `v-azul` to an option,
 * so a child on `v-preto` has nowhere to sit.
 */
function entradaPadraoSoAzul(categoryId: number): unknown {
  return {
    name: 'Cor',
    category_id: categoryId,
    variation_id: 77,
    variation_group_list: 0,
    integracaoShopeeId: INTEGRACAO,
    variationOptions: [
      { shopee_option_id: 5, shopee_option_name: 'Azul', arakene_variation_id: ['v-azul'] },
    ],
  };
}

/**
 * A grupo bound to this conta for BOTH categories the fixtures use — the
 * requested leaf and the one the stored link carries — so a create and a
 * republish of the same fixture differ only in the arm under test.
 */
function grupo(parcial: Partial<GrupoParaTier> = {}): GrupoParaTier {
  return {
    grupoId: GRUPO,
    nome: 'Cor',
    ordem: 1,
    permiteFotos: false,
    variacoes: [
      { varianteId: 'v-azul', nome: 'Azul', ordem: 1 },
      { varianteId: 'v-preto', nome: 'Preto', ordem: 2 },
    ],
    linksVariacoesShopee: [entradaDeGrupo(CATEGORIA_FOLHA), entradaDeGrupo(CATEGORIA_DO_CORPO)],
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
  category_id: CATEGORIA_DO_CORPO,
  brand_id: null,
  attributes: null,
  logistic_info: null,
  estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
  marcaNaoEscolhida: false,
  logisticaConfiavel: false,
};

/**
 * A resolver that THROWS on every method.
 *
 * ⚠️ This is the whole proof that the plan is pure: the resolver is the one
 * async, Shopee-touching thing on the contexto, and reaching for it at plan time
 * is already the defect — whether or not the result is awaited.
 */
function resolvedorProibido(): ResolvedorDeImagensShopee {
  return {
    resolver: () => {
      throw new Error('o plano chamou o resolvedor de imagens');
    },
    resumo: () => {
      throw new Error('o plano leu o resumo do resolvedor');
    },
  };
}

const RESUMO: ResumoFotosPublicacao = {
  consideradas: 3,
  reutilizadas: 2,
  enviadas: 1,
  falhas: 0,
  descartadasPeloLimite: 0,
};

const PASSAGEM_DO_ITEM: ResultadoFotosPublicacao = {
  imageIds: ['img-1', 'img-2'],
  reutilizadas: 2,
  enviadas: 1,
  falhas: [],
  consideradas: 3,
  descartadasPeloLimite: 0,
};

function fotos(parcial: Partial<FotosResolvidas> = {}): FotosResolvidas {
  return {
    item: PASSAGEM_DO_ITEM,
    imagensDeOpcao: null,
    tabelaDeMedidas: null,
    resumo: RESUMO,
    ...parcial,
  };
}

function contexto(parcial: Partial<ContextoPublicacao> = {}): ContextoPublicacao {
  return {
    integracaoId: INTEGRACAO,
    produto: PRODUTO,
    descricao: DESCRICAO,
    filhos: [],
    grupos: [],
    link: null,
    linkDocId: null,
    linksDeVariacao: [],
    limites: limites(),
    atributos: SEM_ATRIBUTOS,
    veredictoFolha: 'folha',
    categoryId: CATEGORIA_FOLHA,
    marca: { brandId: 1234, nome: 'Delfrance' },
    canais: [canal()],
    imposto: { imposto: null, motivo: null },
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

/** A create WITH children, everything else valid. */
function comFilhos(parcial: Partial<ContextoPublicacao> = {}): ContextoPublicacao {
  return contexto({
    grupos: [grupo()],
    filhos: [filho(FILHO_A, 'v-azul'), filho(FILHO_B, 'v-preto', { ordem: 2 })],
    ...parcial,
  });
}

function tipos(passos: readonly PassoPublicacao[]): readonly string[] {
  return passos.map((p) => p.tipo);
}

function planoDeModelos(parcial: Partial<PlanoDeModelos> = {}): PlanoDeModelos {
  return {
    acao: 'nenhuma',
    mudouProfundidade: false,
    modelList: [],
    novos: [],
    atualizarSku: [],
    modelosSemFilho: [],
    desaparecidos: [],
    ...parcial,
  };
}

function modeloMontado(produtoId: string, tierIndex: readonly number[]): ModeloMontado {
  return {
    produtoId,
    linkDocId: null,
    tier_index: tierIndex,
    original_price: 39.9,
    seller_stock: [{ stock: 5 }],
  };
}

/* -------------------------------------------------------------------------- */
/*                              (1) os passos                                 */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — os passos são UMA derivação', () => {
  it('um create simples é fotos → add_item → leitura-de-volta, e mais nada', () => {
    const plano = planejarPublicacao(contexto(), fotos());

    expect(plano.problemas).toEqual([]);
    expect(tipos(plano.passos)).toEqual(['fotos', 'add_item', 'leitura-de-volta']);
    expect(plano.relistagem).toBeNull();
    expect(plano.temFilhos).toBe(false);
  });

  it('um create COM filhos espera entre o add_item e o leg, e planeja a relistagem', () => {
    const plano = planejarPublicacao(comFilhos(), fotos());

    expect(plano.problemas).toEqual([]);
    expect(tipos(plano.passos)).toEqual([
      'fotos',
      'add_item',
      'esperar',
      'init_tier_variation',
      'get_model_list',
      'relistagem',
      'leitura-de-volta',
    ]);
    expect(plano.passos[2]).toEqual({ tipo: 'esperar', ms: ESPERA_APOS_ADD_ITEM_MS });
  });

  it('um republish lê o get_model_list ANTES da chamada de tier, sem esperar e sem relistagem', () => {
    const plano = planejarPublicacao(
      comFilhos({ ehAtualizacao: true, link: LINK, linkDocId: 'link-1' }),
      fotos(),
    );

    const seq = tipos(plano.passos);
    expect(seq).toEqual([
      'fotos',
      // Antes da primeira escrita: recriar as variações pede confirmação.
      'get_model_list',
      'update_item',
      'get_model_list',
      'init_tier_variation',
      'get_model_list',
      'leitura-de-volta',
    ]);
    expect(seq).not.toContain('esperar');
    expect(seq).not.toContain('relistagem');
    expect(plano.itemId).toBe(ITEM_ID);
  });

  it('um plano BLOQUEADO carrega todos os problemas e nenhum passo além do diagnóstico', () => {
    const plano = planejarPublicacao(
      contexto({ produto: { ...PRODUTO, nome: '', pesoBrutoKg: null, pesoLiquidoKg: null } }),
      fotos(),
    );

    expect(plano.problemas.map((p) => p.motivo)).toEqual([
      MOTIVO_PUBLICACAO_BLOQUEADA.semNome,
      MOTIVO_PUBLICACAO_BLOQUEADA.semPeso,
    ]);
    expect(tipos(plano.passos)).toEqual(['fotos']);
  });

  it('os problemas saem na ordem: os do item e DEPOIS os dos tiers', () => {
    // #1911 (P7, D12) — this fixture CHANGED ON PURPOSE. It used to draw its
    // tier refusal from a grupo bound only to category 999999; since the custom
    // fallback a grupo with no entry for the leaf publishes a CUSTOM tier, so
    // that fixture refuses nothing any more (the test below pins it). The order
    // now rides a STANDARD entry for the leaf that binds `v-azul` and leaves
    // `v-preto` — which FILHO_B uses — unbound.
    const plano = planejarPublicacao(
      comFilhos({
        produto: { ...PRODUTO, nome: '' },
        grupos: [grupo({ linksVariacoesShopee: [entradaPadraoSoAzul(CATEGORIA_FOLHA)] })],
      }),
      fotos(),
    );

    expect(plano.problemas.map((p) => [p.campo, p.motivo])).toEqual([
      ['item_name', MOTIVO_PUBLICACAO_BLOQUEADA.semNome],
      ['standardise_tier_variation', MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo],
      ['model', MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo],
    ]);
  });

  it('⚠️ INVERTIDO DE PROPÓSITO (#1911, D12): um grupo vinculado só a OUTRA categoria não recusa — publica o tier CUSTOM', () => {
    // Before #1911 this exact fixture (an entry for 999999 only) refused
    // `variacao-sem-vinculo`. Outside Fashion every Shopee tier is custom, so
    // "no binding for this leaf" now means the implicit custom tier.
    const plano = planejarPublicacao(
      comFilhos({ grupos: [grupo({ linksVariacoesShopee: [entradaDeGrupo(999999)] })] }),
      fotos(),
    );

    expect(plano.problemas).toEqual([]);
    expect(
      plano.tiers.map((t) => [t.variation_id, t.variation_group_id, t.variation_name]),
    ).toEqual([[0, null, 'Cor']]);
    expect(
      plano.tiers[0]!.opcoes.map((o) => [o.variation_option_id, o.variation_option_name]),
    ).toEqual([
      [0, 'Azul'],
      [0, 'Preto'],
    ]);
    expect(tipos(plano.passos)).toContain('init_tier_variation');
  });

  it('#1911 batch-A: um nome de tier FORA da faixa de get_item_limit RECUSA o CREATE antes do add_item — o plano para em [fotos]', () => {
    // Shopee's own `error_tier_var_name_too_long` arrives only at
    // `init_tier_variation`, after `add_item` created the listing: a linked,
    // model-less UNLIST listing that every republish refused again.
    const plano = planejarPublicacao(
      comFilhos({
        grupos: [grupo({ nome: 'Tamanho do Calçado' })],
        limites: limites({
          tierVariationNameLengthLimit: { min: 1, max: 14 },
          tierVariationOptionLengthLimit: { min: 1, max: 20 },
        }),
      }),
      fotos(),
    );

    expect(plano.problemas).toEqual([
      {
        campo: 'standardise_tier_variation',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
        mensagem:
          'O nome do tier "Tamanho do Calçado" tem 18 caracteres, fora da faixa da categoria (1..14) — nunca truncado; encurte o nome em Variações.',
      },
    ]);
    expect(tipos(plano.passos)).toEqual(['fotos']);
  });

  it('⛔ quase-pares: 14 caracteres passam; e numa ATUALIZAÇÃO o plano NÃO confere (não distingue o nome que o anúncio já tem) — o leg de modelos confere, com as faixas', () => {
    const bandas = limites({
      tierVariationNameLengthLimit: { min: 1, max: 14 },
      tierVariationOptionLengthLimit: { min: 1, max: 20 },
    });
    const cabe = planejarPublicacao(
      comFilhos({ grupos: [grupo({ nome: 'Tamanho de Pés' })], limites: bandas }),
      fotos(),
    );
    expect(cabe.problemas).toEqual([]);
    expect(tipos(cabe.passos)).toContain('add_item');

    const atualizacao = planejarPublicacao(
      comFilhos({
        grupos: [grupo({ nome: 'Tamanho do Calçado' })],
        limites: bandas,
        ehAtualizacao: true,
        link: LINK,
        linkDocId: 'link-1',
      }),
      fotos(),
    );
    expect(atualizacao.problemas).toEqual([]);
    expect(tipos(atualizacao.passos)).toContain('update_item');
    // The model leg re-runs `montarTiers` from these, against the fresh tree.
    expect(atualizacao.modelosEntrada.bandaNomeDoTier).toEqual({ min: 1, max: 14 });
    expect(atualizacao.modelosEntrada.bandaNomeDaOpcao).toEqual({ min: 1, max: 20 });
  });

  it('⛔ quase-par: um nome de tier EM BRANCO é recusado também numa ATUALIZAÇÃO — nenhum anúncio guarda um nome em branco', () => {
    const plano = planejarPublicacao(
      comFilhos({
        grupos: [grupo({ nome: '   ' })],
        ehAtualizacao: true,
        link: LINK,
        linkDocId: 'link-1',
      }),
      fotos(),
    );
    expect(plano.problemas.map((p) => [p.campo, p.motivo])).toEqual([
      ['standardise_tier_variation', MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais],
    ]);
    expect(tipos(plano.passos)).toEqual(['fotos']);
  });

  it('⛔ quase-par: uma entrada da conta para a folha que NÃO pôde ser lida continua recusando', () => {
    const quebrada = {
      ...(entradaDeGrupo(CATEGORIA_FOLHA) as Record<string, unknown>),
      variation_group_list: [1, 2],
    };
    const plano = planejarPublicacao(
      comFilhos({ grupos: [grupo({ linksVariacoesShopee: [quebrada] })] }),
      fotos(),
    );

    expect(plano.problemas.map((p) => p.motivo)).toEqual([
      MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
    ]);
    expect(plano.tiers).toEqual([]);
    expect(tipos(plano.passos)).toEqual(['fotos']);
  });
});

/* -------------------------------------------------------------------------- */
/*                     (2) o status inicial e a relistagem                    */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — o status inicial de um create com filhos', () => {
  it('nasce UNLIST mesmo quando o operador pediu NORMAL', () => {
    const plano = planejarPublicacao(comFilhos(), fotos());

    expect(plano.statusPedido).toBe(SHOPEE_ITEM_STATUS_WRITABLE.normal);
    expect(plano.statusInicial).toBe(SHOPEE_ITEM_STATUS_WRITABLE.unlist);
    expect(plano.item.criar.item_status).toBe(SHOPEE_ITEM_STATUS_WRITABLE.unlist);
    expect(plano.passos[1]).toEqual({
      tipo: 'add_item',
      statusInicial: SHOPEE_ITEM_STATUS_WRITABLE.unlist,
    });
  });

  it('um create SEM filhos manda o status pedido direto e não planeja relistagem', () => {
    const plano = planejarPublicacao(contexto(), fotos());

    expect(plano.statusInicial).toBe(SHOPEE_ITEM_STATUS_WRITABLE.normal);
    expect(plano.relistagem).toBeNull();
  });

  it('⚠️ pedindo UNLIST, um create com filhos NÃO planeja relistagem', () => {
    const plano = planejarPublicacao(
      comFilhos({ statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.unlist }),
      fotos(),
    );

    expect(plano.statusInicial).toBe(SHOPEE_ITEM_STATUS_WRITABLE.unlist);
    expect(plano.relistagem).toBeNull();
    expect(tipos(plano.passos)).not.toContain('relistagem');
  });

  it('a ordem da relistagem é DERIVADA de RELIST_PRIMEIRO — nunca um segundo literal', () => {
    expect(ORDEM_RELISTAGEM).toHaveLength(2);
    expect(ORDEM_RELISTAGEM[0]).toBe(RELIST_PRIMEIRO === 'unlist' ? 'unlist' : 'update');
    expect([...ORDEM_RELISTAGEM].sort()).toEqual(['unlist', 'update']);

    const plano = planejarPublicacao(comFilhos(), fotos());
    expect(plano.relistagem).toEqual(ORDEM_RELISTAGEM);
    expect(plano.passos[5]).toEqual({ tipo: 'relistagem', ordem: ORDEM_RELISTAGEM });
  });
});

describe('planejarPublicacao — o update que RETOMA uma criação incerta (#1911, D5: retomandoCriacao)', () => {
  const republicar = (parcial: Partial<ContextoPublicacao> = {}) =>
    comFilhos({ ehAtualizacao: true, link: LINK, linkDocId: 'link-1', ...parcial });

  it('com filhos e NORMAL ⇒ o update planeja a RELISTAGEM depois do leg de modelos — a tentativa perdida deixou o anúncio UNLIST', () => {
    const plano = planejarPublicacao(republicar({ retomandoCriacao: true }), fotos());

    expect(plano.relistagem).toEqual(ORDEM_RELISTAGEM);
    expect(tipos(plano.passos)).toEqual([
      'fotos',
      'get_model_list',
      'update_item',
      'get_model_list',
      'init_tier_variation',
      'get_model_list',
      'relistagem',
      'leitura-de-volta',
    ]);
    // Still an UPDATE: no wait, no add_item.
    expect(tipos(plano.passos)).not.toContain('add_item');
    expect(tipos(plano.passos)).not.toContain('esperar');
  });

  it('⛔ quase-pares: sem retomandoCriacao (ausente ou false), pedindo UNLIST, ou SEM filhos ⇒ nenhuma relistagem', () => {
    for (const [rotulo, ctx] of [
      ['ausente', republicar()],
      ['false', republicar({ retomandoCriacao: false })],
      [
        'UNLIST',
        republicar({ retomandoCriacao: true, statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.unlist }),
      ],
      [
        'sem filhos',
        contexto({ ehAtualizacao: true, link: LINK, linkDocId: 'link-1', retomandoCriacao: true }),
      ],
    ] as const) {
      const plano = planejarPublicacao(ctx, fotos());
      expect(plano.relistagem, rotulo).toBeNull();
      expect(tipos(plano.passos), rotulo).not.toContain('relistagem');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                        (3) passosDoLegDeModelos                            */
/* -------------------------------------------------------------------------- */

describe('passosDoLegDeModelos — a ONE derivação que o dry run e o aplicador leem', () => {
  it('a leitura fresca abre o leg só quando o chamador diz que leu', () => {
    const plano = planoDeModelos({ acao: 'init', novos: [modeloMontado(FILHO_A, [0])] });

    expect(tipos(passosDoLegDeModelos(plano, 1, false))).toEqual([
      'init_tier_variation',
      'get_model_list',
    ]);
    expect(tipos(passosDoLegDeModelos(plano, 1, true))).toEqual([
      'get_model_list',
      'init_tier_variation',
      'get_model_list',
    ]);
  });

  it('add_model existe só na ação update e sempre DEPOIS de update_tier_variation', () => {
    const plano = planoDeModelos({
      acao: 'update',
      modelList: [{ model_id: 2000458802, tier_index: [0] }],
      novos: [modeloMontado(FILHO_B, [1])],
    });

    expect(tipos(passosDoLegDeModelos(plano, 1, true))).toEqual([
      'get_model_list',
      'update_tier_variation',
      'add_model',
      'get_model_list',
    ]);
  });

  it('⚠️ mais modelos do que uma chamada leva: um passo por PARTE, com uma leitura entre duas', () => {
    const novos = (n: number) =>
      Array.from({ length: n }, (_, i) => modeloMontado(`p-${String(i)}`, [i]));
    const vivos = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ model_id: 2000458802 + i, tier_index: [i] }));

    expect(
      passosDoLegDeModelos(planoDeModelos({ acao: 'init', novos: novos(100) }), 1, false),
    ).toEqual([
      { tipo: 'init_tier_variation', tiers: 1, modelos: 50 },
      { tipo: 'get_model_list' },
      { tipo: 'add_model', modelos: 50 },
      { tipo: 'get_model_list' },
    ]);
    expect(
      passosDoLegDeModelos(
        planoDeModelos({
          acao: 'update',
          modelList: vivos(49),
          novos: novos(51),
          atualizarSku: vivos(49).map(({ model_id }) => ({ model_id, model_sku: 'S' })),
        }),
        1,
        true,
      ),
    ).toEqual([
      { tipo: 'get_model_list' },
      { tipo: 'update_tier_variation', modelos: 49 },
      { tipo: 'add_model', modelos: 50 },
      { tipo: 'get_model_list' },
      { tipo: 'add_model', modelos: 1 },
      { tipo: 'update_model', modelos: 49 },
      { tipo: 'get_model_list' },
    ]);
    // ⛔ update_tier_variation NUNCA é dividido: ele troca a lista inteira.
    const de100 = passosDoLegDeModelos(
      planoDeModelos({
        acao: 'update',
        modelList: vivos(100),
        atualizarSku: vivos(100).map(({ model_id }) => ({ model_id, model_sku: 'S' })),
      }),
      1,
      true,
    );
    expect(de100.filter((p) => p.tipo !== 'get_model_list')).toEqual([
      { tipo: 'update_tier_variation', modelos: 100 },
      { tipo: 'update_model', modelos: 50 },
      { tipo: 'update_model', modelos: 50 },
    ]);
  });

  it('⚠️ na ação init, os novos que cabem numa chamada vão DENTRO do init — nunca um add_model separado', () => {
    const plano = planoDeModelos({
      acao: 'init',
      novos: [modeloMontado(FILHO_A, [0]), modeloMontado(FILHO_B, [1])],
    });

    const passos = passosDoLegDeModelos(plano, 1, false);
    expect(tipos(passos)).not.toContain('add_model');
    expect(passos[0]).toEqual({ tipo: 'init_tier_variation', tiers: 1, modelos: 2 });
  });

  it('update_model entra só quando há sku divergente, e carrega a contagem', () => {
    const plano = planoDeModelos({
      acao: 'update',
      modelList: [{ model_id: 2000458802, tier_index: [0] }],
      atualizarSku: [{ model_id: 2000458802, model_sku: 'SKU-NOVO' }],
    });

    const passos = passosDoLegDeModelos(plano, 1, true);
    expect(tipos(passos)).toEqual([
      'get_model_list',
      'update_tier_variation',
      'update_model',
      'get_model_list',
    ]);
    expect(passos[2]).toEqual({ tipo: 'update_model', modelos: 1 });
  });

  it('a ação nenhuma não emite chamada de tier nem leitura de reconciliação', () => {
    expect(passosDoLegDeModelos(planoDeModelos(), 0, false)).toEqual([]);
    expect(tipos(passosDoLegDeModelos(planoDeModelos(), 0, true))).toEqual(['get_model_list']);
  });
});

/* -------------------------------------------------------------------------- */
/*                       (4) legDeModelosNecessario                           */
/* -------------------------------------------------------------------------- */

describe('legDeModelosNecessario — a ONE regra que abre (ou não) o leg', () => {
  const base = {
    integracaoId: INTEGRACAO,
    produtoPaiId: PAI,
    categoryId: CATEGORIA_DO_CORPO,
    grupos: [],
    bandaDeEstoque: null,
    bandaNomeDoTier: null,
    bandaNomeDaOpcao: null,
    imagensDeOpcao: null,
  } as const;

  it('sem filhos e sem vínculos armazenados o leg não é necessário', () => {
    expect(legDeModelosNecessario({ ...base, filhos: [], armazenados: [] })).toBe(false);
  });

  it('só um vínculo armazenado já basta — é ele que pode ter ficado órfão', () => {
    expect(
      legDeModelosNecessario({
        ...base,
        filhos: [],
        armazenados: [
          {
            produtoId: FILHO_A,
            linkDocId: 'v-1',
            modelId: 2000458802,
            modelSku: null,
            tierIndex: [0],
          },
        ],
      }),
    ).toBe(true);
  });

  it('só um filho já basta', () => {
    expect(
      legDeModelosNecessario({ ...base, filhos: [filho(FILHO_A, 'v-azul')], armazenados: [] }),
    ).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                    (5) a entrada que o aplicador re-roda                    */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — modelosEntrada', () => {
  it('o categoryId vem do CORPO montado — a categoria do link vence a do pedido', () => {
    const plano = planejarPublicacao(
      comFilhos({
        ehAtualizacao: true,
        link: LINK,
        linkDocId: 'link-1',
        categoryId: CATEGORIA_FOLHA,
      }),
      fotos(),
    );

    expect(plano.item.criar.category_id).toBe(CATEGORIA_DO_CORPO);
    expect(plano.modelosEntrada.categoryId).toBe(CATEGORIA_DO_CORPO);
  });

  it('armazenados juntam o sku do FILHO — o vínculo não guarda model_sku', () => {
    const vinculo: LinkDeVariacao = {
      produtoId: FILHO_A,
      linkDocId: 'v-1',
      raw: {},
      modelId: 2000458802,
      tierIndex: [0],
      modelStatus: null,
      modeloAusenteEm: null,
    };
    const plano = planejarPublicacao(comFilhos({ linksDeVariacao: [vinculo] }), fotos());

    expect(plano.modelosEntrada.armazenados).toEqual([
      {
        produtoId: FILHO_A,
        linkDocId: 'v-1',
        modelId: 2000458802,
        modelSku: 'SKU-v-azul',
        tierIndex: [0],
      },
    ]);
  });

  it('⚠️ NEAR-MISS: um vínculo de um produto que NÃO está entre os filhos fica com sku null', () => {
    const vinculo: LinkDeVariacao = {
      produtoId: 'prod-filho-que-saiu',
      linkDocId: 'v-9',
      raw: {},
      modelId: 2000458809,
      tierIndex: [4],
      modelStatus: null,
      modeloAusenteEm: null,
    };
    const plano = planejarPublicacao(comFilhos({ linksDeVariacao: [vinculo] }), fotos());

    expect(plano.modelosEntrada.armazenados[0]?.modelSku).toBeNull();
  });

  it('um model_id armazenado inutilizável chega como 0 — o sentinela que ninguém vincula', () => {
    const vinculo: LinkDeVariacao = {
      produtoId: FILHO_A,
      linkDocId: 'v-1',
      raw: {},
      modelId: null,
      tierIndex: [],
      modelStatus: null,
      modeloAusenteEm: null,
    };
    const plano = planejarPublicacao(comFilhos({ linksDeVariacao: [vinculo] }), fotos());

    expect(plano.modelosEntrada.armazenados[0]?.modelId).toBe(0);
  });

  it('a banda de estoque vem de limites.limites.stockLimit', () => {
    const plano = planejarPublicacao(
      comFilhos({ limites: limites({ stockLimit: { min: 3, max: 900 } }) }),
      fotos(),
    );

    expect(plano.modelosEntrada.bandaDeEstoque).toEqual({ min: 3, max: 900 });
  });

  it('as faixas de NOME vêm de tierVariationNameLengthLimit / tierVariationOptionLengthLimit (#1911 batch-A)', () => {
    const plano = planejarPublicacao(
      comFilhos({
        limites: limites({
          tierVariationNameLengthLimit: { min: 1, max: 14 },
          tierVariationOptionLengthLimit: { min: 2, max: 20 },
        }),
      }),
      fotos(),
    );

    expect(plano.modelosEntrada.bandaNomeDoTier).toEqual({ min: 1, max: 14 });
    expect(plano.modelosEntrada.bandaNomeDaOpcao).toEqual({ min: 2, max: 20 });
    // ⛔ near-miss: the fixture's absent bands stay ABSENT (null), never `{}`.
    const semFaixa = planejarPublicacao(comFilhos(), fotos());
    expect(semFaixa.modelosEntrada.bandaNomeDoTier).toBeNull();
    expect(semFaixa.modelosEntrada.bandaNomeDaOpcao).toBeNull();
  });

  it('as imagens de opção atravessam a entrada sem serem reprojetadas', () => {
    const mapa = new Map([[varianteFakePath(GRUPO, 'v-azul'), 'img-op-1']]);
    const plano = planejarPublicacao(comFilhos(), fotos({ imagensDeOpcao: mapa }));

    expect(plano.modelosEntrada.imagensDeOpcao).toBe(mapa);
  });
});

/* -------------------------------------------------------------------------- */
/*                     (6) o resto do plano, campo por campo                   */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — os campos derivados', () => {
  it('taxInfoOmitido é o motivo do LEITOR quando ele recusou', () => {
    const plano = planejarPublicacao(
      contexto({ imposto: { imposto: null, motivo: MOTIVO_TAX_INFO_OMITIDO.semOperacao } }),
      fotos(),
    );

    expect(plano.taxInfoOmitido).toBe(MOTIVO_TAX_INFO_OMITIDO.semOperacao);
  });

  it('⚠️ NEAR-MISS: sem motivo do leitor, é o do MAPEADOR que fica', () => {
    const plano = planejarPublicacao(
      contexto({ imposto: { imposto: null, motivo: null } }),
      fotos(),
    );

    expect(plano.taxInfoOmitido).toBe(MOTIVO_TAX_INFO_OMITIDO.semImposto);
    expect('tax_info' in plano.item.criar).toBe(false);
  });

  it('o passo de fotos conta do RESUMO do publish, não da passagem do item', () => {
    const plano = planejarPublicacao(
      contexto(),
      fotos({
        resumo: { ...RESUMO, enviadas: 5, reutilizadas: 4 },
      }),
    );

    expect(plano.passos[0]).toEqual({ tipo: 'fotos', enviadas: 5, reutilizadas: 4 });
  });

  it('as falhas de foto vêm da passagem do ITEM e nunca bloqueiam o plano', () => {
    const falha = { arquivoId: 'arq-1', motivo: 'http' as const, mensagem: 'HTTP 502' };
    const plano = planejarPublicacao(
      contexto(),
      fotos({ item: { ...PASSAGEM_DO_ITEM, falhas: [falha] } }),
    );

    expect(plano.falhasDeFoto).toEqual([falha]);
    expect(plano.problemas).toEqual([]);
  });

  it('as imagens do item vão para o corpo na ORDEM em que chegaram', () => {
    const plano = planejarPublicacao(
      contexto(),
      fotos({ item: { ...PASSAGEM_DO_ITEM, imageIds: ['b', 'a', 'c'] } }),
    );

    expect(plano.item.criar.image).toEqual({ image_id_list: ['b', 'a', 'c'] });
  });

  it('nenhuma foto resolvida é um BLOQUEIO por sem-fotos, nunca uma exceção', () => {
    const plano = planejarPublicacao(
      contexto(),
      fotos({ item: { ...PASSAGEM_DO_ITEM, imageIds: [] } }),
    );

    expect(plano.problemas.map((p) => p.motivo)).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.semFotos);
  });

  it('um item_id armazenado não positivo vira null', () => {
    const plano = planejarPublicacao(contexto({ link: { ...LINK, item_id: 0 } }), fotos());
    expect(plano.itemId).toBeNull();
  });

  it('o plano NUNCA toca o resolvedor de imagens — ele é do aplicador', () => {
    expect(() => planejarPublicacao(comFilhos(), fotos())).not.toThrow();
  });

  it('o plano é a mesma resposta para a mesma entrada — nada de relógio nem de rede', () => {
    const ctx = comFilhos();
    const a = planejarPublicacao(ctx, fotos());
    const b = planejarPublicacao(ctx, fotos());

    expect(tipos(a.passos)).toEqual(tipos(b.passos));
    expect(a.item.criar).toEqual(b.item.criar);
    expect(a.modelos).toEqual(b.modelos);
  });
});

/* -------------------------------------------------------------------------- */
/*                         (7) primeiroFilhoDoItem                            */
/* -------------------------------------------------------------------------- */

describe('primeiroFilhoDoItem — de quem sai o preço/estoque descartável', () => {
  it('a menor ordem vence, qualquer que seja a posição na lista', () => {
    const escolhido = primeiroFilhoDoItem([
      filho(FILHO_B, 'v-preto', { ordem: 7, preco: 10 }),
      filho(FILHO_A, 'v-azul', { ordem: 2, preco: 20 }),
    ]);

    expect(escolhido?.produtoId).toBe(FILHO_A);
  });

  it('⚠️ PAR/NEAR-MISS: empate na ordem desempata pelo id, e a ordem da lista não muda nada', () => {
    const a = filho('prod-a', 'v-azul', { ordem: 3 });
    const b = filho('prod-b', 'v-preto', { ordem: 3 });

    expect(primeiroFilhoDoItem([a, b])?.produtoId).toBe('prod-a');
    expect(primeiroFilhoDoItem([b, a])?.produtoId).toBe('prod-a');
  });

  it('uma lista vazia responde null', () => {
    expect(primeiroFilhoDoItem([])).toBeNull();
  });

  it('o preço e o estoque descartáveis do item saem desse filho', () => {
    const plano = planejarPublicacao(
      comFilhos({
        filhos: [
          filho(FILHO_B, 'v-preto', { ordem: 2, preco: 99.5, estoque: 11 }),
          filho(FILHO_A, 'v-azul', { ordem: 1, preco: 44.5, estoque: 4 }),
        ],
      }),
      fotos(),
    );

    expect(plano.item.criar.original_price).toBe(44.5);
    expect(plano.item.criar.seller_stock).toEqual([{ stock: 4 }]);
  });
});

/* -------------------------------------------------------------------------- */
/*                       (8) o narrowing dos problemas                         */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — o vocabulário de bloqueio', () => {
  it('todo problema do plano é um membro do vocabulário bloqueado, sem aviso nenhum', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const conhecidos = new Set<string>(Object.values(MOTIVO_PUBLICACAO_BLOQUEADA));

    const plano = planejarPublicacao(
      contexto({ produto: { ...PRODUTO, nome: '', precos: null } }),
      fotos(),
    );

    expect(plano.problemas.length).toBeGreaterThan(0);
    for (const problema of plano.problemas) expect(conhecidos.has(problema.motivo)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

/* -------------------------------------------------------------------------- */
/*        (8b) #2015 — a logística armazenada só vale se ESTE app a gravou     */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — a confiança na logística armazenada (#2015)', () => {
  const CANAL_IRMAO = 90005;
  const CANAL_OBRIGATORIO = 90007;

  /** A republish of LINK carrying a stored is_free:true on CANAL alone. */
  function republicacao(link: Partial<LinkListagemLido>): ContextoPublicacao {
    return contexto({
      ehAtualizacao: true,
      link: { ...LINK, logistic_info: [{ logistic_id: CANAL, is_free: true }], ...link },
      canais: [canal(), canal({ logistics_channel_id: CANAL_IRMAO })],
    });
  }

  /** A shop whose COMPULSORY channel needs a size, and a link that stored one. */
  function comCanalObrigatorio(
    link: Partial<LinkListagemLido>,
    parcial: Partial<ContextoPublicacao> = {},
  ): ContextoPublicacao {
    return contexto({
      ehAtualizacao: true,
      link: {
        ...LINK,
        logistic_info: [{ logistic_id: CANAL_OBRIGATORIO, size_id: '7' }],
        ...link,
      },
      canais: [
        canal({
          logistics_channel_id: CANAL_OBRIGATORIO,
          fee_type: SHOPEE_LOGISTICS_FEE_TYPE.sizeSelection,
          compulsory_channel: true,
        }),
        canal({ logistics_channel_id: CANAL_IRMAO }),
      ],
      ...parcial,
    });
  }

  it('⚠️ PAR: um vínculo CONFIÁVEL mantém o is_free:true armazenado, num canal só', () => {
    const plano = planejarPublicacao(republicacao({ logisticaConfiavel: true }), fotos());
    expect(plano.logistica.logistic_info).toEqual([
      { logistic_id: CANAL, enabled: true, is_free: true },
    ]);
    expect(plano.item.atualizar?.logistic_info).toEqual(plano.logistica.logistic_info);
  });

  it('⛔ QUASE-PAR: a MESMA lista num vínculo NÃO confiável toma a passagem completa — is_free do produto, todo canal que cabe', () => {
    const plano = planejarPublicacao(republicacao({ logisticaConfiavel: false }), fotos());
    expect(plano.logistica.logistic_info).toEqual([
      { logistic_id: CANAL, enabled: true, is_free: false },
      { logistic_id: CANAL_IRMAO, enabled: true, is_free: false },
    ]);
    expect(plano.problemas).toEqual([]);
  });

  it('a recusa nova nomeia o item_id do VÍNCULO — e é bloqueio do plano', () => {
    const plano = planejarPublicacao(comCanalObrigatorio({ logisticaConfiavel: false }), fotos());
    const naoConfirmada = plano.problemas.filter(
      (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada,
    );
    expect(naoConfirmada).toHaveLength(1);
    expect(naoConfirmada[0]?.campo).toBe('logistic_info');
    expect(naoConfirmada[0]?.mensagem).toContain(`Importe o anúncio ${String(ITEM_ID)} `);
    expect(naoConfirmada[0]?.mensagem).toContain('precisa de um tamanho');
    expect(tipos(plano.passos)).toEqual(['fotos']);
  });

  it('⛔ QUASE-PAR: o mesmo vínculo CONFIÁVEL envia o canal obrigatório com o tamanho, sem recusa', () => {
    const plano = planejarPublicacao(comCanalObrigatorio({ logisticaConfiavel: true }), fotos());
    expect(plano.logistica.logistic_info).toEqual([
      { logistic_id: CANAL_OBRIGATORIO, enabled: true, is_free: false, size_id: 7 },
    ]);
    expect(plano.problemas).toEqual([]);
  });

  it('⛔ QUASE-PAR: um RASCUNHO (sem item_id) nunca recebe a recusa nova — a frase (1) de logistica-sem-canal', () => {
    const plano = planejarPublicacao(
      comCanalObrigatorio(
        { item_id: null, ehRascunho: true, logisticaConfiavel: false },
        { ehAtualizacao: false },
      ),
      fotos(),
    );
    const motivos = plano.problemas.map((p) => p.motivo);
    expect(motivos).not.toContain(MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada);
    expect(plano.problemas[0]).toMatchObject({
      campo: 'logistic_info',
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemCanal,
    });
    expect(plano.problemas[0]?.mensagem).toContain(
      `O canal obrigatório ${String(CANAL_OBRIGATORIO)} não pôde ser habilitado`,
    );
  });

  it('⛔ QUASE-PAR: um vínculo REMOVIDO não tem anúncio a importar — a frase (1), nunca a recusa nova', () => {
    const plano = planejarPublicacao(
      comCanalObrigatorio({
        logisticaConfiavel: false,
        estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido,
      }),
      fotos(),
    );
    const motivos = plano.problemas.map((p) => p.motivo);
    expect(motivos).not.toContain(MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada);
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemCanal);
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.listagemRemovida);
  });

  it('uma primeira publicação (sem vínculo) é a passagem completa, sem lista a confiar', () => {
    const plano = planejarPublicacao(
      contexto({ canais: [canal(), canal({ logistics_channel_id: CANAL_IRMAO })] }),
      fotos(),
    );
    expect(plano.logistica.logistic_info.map((e) => e.logistic_id)).toEqual([CANAL, CANAL_IRMAO]);
  });
});

/*
 * #1911 P15 + E-4 (wiring): the item arm reaches the "a trusted off" rule
 * through the ONE builder, `construirLogistica` — no rule of its own. The
 * rule's pairs and near-misses live in `logisticaPublicacao.test.ts`. On an
 * UPDATE the trusted off is SENT as `{ logistic_id, enabled: false }`; on a
 * create it never is.
 */
describe('planejarPublicacao — #1911 P15/E-4: um vínculo CARIMBADO desliga um canal, e só uma ATUALIZAÇÃO manda o enabled: false', () => {
  const CANAL_IRMAO = 90005;
  const LISTA = [
    { logistic_id: CANAL, enabled: true },
    { logistic_id: CANAL_IRMAO, enabled: false },
  ];

  function republicacao(logisticaConfiavel: boolean, ehAtualizacao = true): ContextoPublicacao {
    return contexto({
      ehAtualizacao,
      link: { ...LINK, logistic_info: LISTA, logisticaConfiavel },
      canais: [canal(), canal({ logistics_channel_id: CANAL_IRMAO })],
    });
  }

  it('E-4: o vínculo carimbado [{CANAL, on}, {IRMAO, enabled: false}] numa atualização ⇒ o corpo manda CANAL ligado e IRMAO enabled: false', () => {
    const plano = planejarPublicacao(republicacao(true), fotos());
    const esperado = [
      { logistic_id: CANAL, enabled: true, is_free: false },
      { logistic_id: CANAL_IRMAO, enabled: false },
    ];
    expect(plano.logistica.logistic_info).toEqual(esperado);
    expect(plano.item.atualizar?.logistic_info).toEqual(esperado);
    expect(plano.problemas).toEqual([]);
  });

  it('⛔ QUASE-PAR: a MESMA lista carimbada numa CRIAÇÃO (ehAtualizacao false) ⇒ nenhum enabled: false no corpo', () => {
    const plano = planejarPublicacao(republicacao(true, false), fotos());
    expect(plano.logistica.logistic_info.some((e) => e.enabled === false)).toBe(false);
    expect(plano.logistica.logistic_info.map((e) => e.logistic_id)).toEqual([CANAL]);
  });

  it('⛔ QUASE-PAR: a MESMA lista num vínculo NÃO confiável — o off nunca é honrado, a passagem completa manda IRMAO ligado', () => {
    const legado = planejarPublicacao(republicacao(false), fotos());
    expect(legado.logistica.logistic_info.map((e) => e.logistic_id)).toEqual([CANAL, CANAL_IRMAO]);
    expect(legado.logistica.logistic_info.some((e) => e.enabled === false)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*              (9) a tabela de medidas — passo 18 (#1526), A.1                */
/* -------------------------------------------------------------------------- */

describe('planejarPublicacao — size_chart_info (passo 18)', () => {
  /** Shopee's own doc-sample template id — never a real shop's. */
  const MODELO = 700_024_641;
  const FOTO: Foto = fotoSchema.parse({ arquivoOuterRef: 'documents/arquivos/arq-tabela-1' });
  const URL_SENTINELA = 'https://sentinela.invalido/tabela.jpg';

  function lida(
    entradas: readonly unknown[],
    primeiraFoto: Foto | null = FOTO,
  ): ContextoPublicacao['tabelaDeMedidas'] {
    return {
      tipo: 'lida',
      tabMediId: 'tab-1',
      leitura: lerEntradasShopeeDaConta({ [INTEGRACAO]: entradas }, INTEGRACAO),
      primeiraFoto,
    };
  }

  const MANDATORIA = limites({
    sizeChartLimit: {
      sizeChartMandatory: true,
      supportImageSizeChart: true,
      supportTemplateSizeChart: true,
    },
  });

  it('S9/M74: obrigatória e nada a enviar ⇒ avisoObrigatoria, e o plano NÃO bloqueia', () => {
    const plano = planejarPublicacao(
      contexto({ limites: MANDATORIA, tabelaDeMedidas: lida([], null) }),
      fotos(),
    );

    expect(plano.problemas).toEqual([]);
    expect(plano.recusaTabelaDeMedidas).toBeNull();
    expect(tipos(plano.passos)).toEqual(['fotos', 'add_item', 'leitura-de-volta']);
    expect(plano.item.tabelaDeMedidas.avisoObrigatoria).toBe(true);
  });

  it('o modelo que casa vai no add_item, e o plano é PURO — o resolvedor nunca é chamado', () => {
    const plano = planejarPublicacao(
      contexto({
        tabelaDeMedidas: lida([{ categoryId: CATEGORIA_FOLHA, size_chart_id: MODELO, name: 'X' }]),
      }),
      fotos(),
    );
    expect(plano.item.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(plano.recusaTabelaDeMedidas).toBeNull();
  });

  it('A.1.4: a foto foi a fonte e SUBIU ⇒ o corpo leva { size_chart } e o plano segue', () => {
    const plano = planejarPublicacao(
      contexto({ tabelaDeMedidas: lida([]) }),
      fotos({ tabelaDeMedidas: { imageId: 'img-tabela-1', falha: null } }),
    );
    expect(plano.item.criar.size_chart_info).toEqual({ size_chart: 'img-tabela-1' });
    expect(plano.recusaTabelaDeMedidas).toBeNull();
    expect(tipos(plano.passos)).toEqual(['fotos', 'add_item', 'leitura-de-volta']);
  });

  it('⛔ M-A7: a foto da tabela NÃO subiu ⇒ RECUSA em size_chart_info (nunca em image), e o plano para nas fotos', () => {
    const plano = planejarPublicacao(
      contexto({ tabelaDeMedidas: lida([]) }),
      fotos({
        tabelaDeMedidas: {
          imageId: null,
          falha: {
            arquivoId: 'arq-tabela-1',
            motivo: MOTIVO_FOTO_PUBLICACAO.uploadRecusado,
            mensagem: `upload recusado para ${URL_SENTINELA}`,
          },
        },
      }),
    );

    expect(plano.recusaTabelaDeMedidas).toMatchObject({
      campo: 'size_chart_info',
      motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
    });
    // O motivo FECHADO da falha, nunca a sua prosa (que pode levar uma URL).
    expect(plano.recusaTabelaDeMedidas?.mensagem).toContain(MOTIVO_FOTO_PUBLICACAO.uploadRecusado);
    expect(plano.recusaTabelaDeMedidas?.mensagem).not.toContain(URL_SENTINELA);
    expect(plano.recusaTabelaDeMedidas?.mensagem).toContain('/medidas');
    // A SHOPEE recusou o upload ⇒ a frase da recusa dela (a do validador).
    expect(plano.recusaTabelaDeMedidas?.mensagem).toBe(
      `${MENSAGEM_TABELA_MEDIDAS_FOTO_RECUSADA} (envio da foto: upload-recusado, tabela tab-1)`,
    );
    // Não é um bloqueio: o vocabulário pré-escrita não tem esse motivo.
    expect(plano.problemas).toEqual([]);
    expect(tipos(plano.passos)).toEqual(['fotos']);
    expect('size_chart_info' in plano.item.criar).toBe(false);
    // As fotos do ITEM continuam limpas: a falha é da tabela.
    expect(plano.falhasDeFoto).toEqual([]);
  });

  it('⛔ falha FECHADA: a foto era a fonte e a passada nem rodou ⇒ recusa também', () => {
    const plano = planejarPublicacao(contexto({ tabelaDeMedidas: lida([]) }), fotos());
    expect(plano.recusaTabelaDeMedidas?.motivo).toBe(
      MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
    );
    expect(tipos(plano.passos)).toEqual(['fotos']);
    // Ninguém viu foto nenhuma ⇒ nunca "recusada pela Shopee".
    expect(plano.recusaTabelaDeMedidas?.mensagem).toBe(
      `${MENSAGEM_TABELA_MEDIDAS_FOTO_NAO_ENVIADA} (envio da foto: nenhum image_id voltou, tabela tab-1)`,
    );
  });

  it('⛔ QUASE-PAR da recusa: uma foto que a Shopee NUNCA viu (rede, download, arquivo) ⇒ "não foi possível enviar — tente de novo", nunca "recusada pela Shopee"', () => {
    const naoDaShopee = Object.values(MOTIVO_FOTO_PUBLICACAO).filter(
      (m) => m !== MOTIVO_FOTO_PUBLICACAO.uploadRecusado,
    );
    // Todos os motivos do resolvedor menos UM — um motivo novo cai aqui sozinho.
    expect(naoDaShopee.length).toBeGreaterThan(0);
    for (const motivo of naoDaShopee) {
      const plano = planejarPublicacao(
        contexto({ tabelaDeMedidas: lida([]) }),
        fotos({
          tabelaDeMedidas: {
            imageId: null,
            falha: { arquivoId: 'arq-tabela-1', motivo, mensagem: 'mecanismo' },
          },
        }),
      );
      // A RECUSA continua (Q1c, A.1.4): só a frase muda.
      expect(plano.recusaTabelaDeMedidas, motivo).toMatchObject({
        campo: 'size_chart_info',
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
      });
      expect(plano.recusaTabelaDeMedidas?.mensagem, motivo).toBe(
        `${MENSAGEM_TABELA_MEDIDAS_FOTO_NAO_ENVIADA} (envio da foto: ${motivo}, tabela tab-1)`,
      );
      expect(plano.recusaTabelaDeMedidas?.mensagem, motivo).not.toContain('Shopee');
      expect(tipos(plano.passos), motivo).toEqual(['fotos']);
    }
  });

  it('fotoDaTabelaRecusadaPelaShopee — SÓ upload-recusado é veredito da Shopee', () => {
    for (const motivo of Object.values(MOTIVO_FOTO_PUBLICACAO)) {
      expect(
        fotoDaTabelaRecusadaPelaShopee({
          imageId: null,
          falha: { arquivoId: 'arq-tabela-1', motivo, mensagem: 'mecanismo' },
        }),
        motivo,
      ).toBe(motivo === MOTIVO_FOTO_PUBLICACAO.uploadRecusado);
    }
    expect(fotoDaTabelaRecusadaPelaShopee({ imageId: null, falha: null })).toBe(false);
    expect(fotoDaTabelaRecusadaPelaShopee(null)).toBe(false);
  });

  it('⚠️ NEAR-MISS: o modelo casou ⇒ um image_id nulo da passada não recusa nada', () => {
    const plano = planejarPublicacao(
      contexto({
        tabelaDeMedidas: lida([{ categoryId: CATEGORIA_FOLHA, size_chart_id: MODELO, name: 'X' }]),
      }),
      fotos({ tabelaDeMedidas: { imageId: null, falha: null } }),
    );
    expect(plano.recusaTabelaDeMedidas).toBeNull();
    expect(plano.item.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
  });

  it('⚠️ NEAR-MISS: a categoria recusa foto (suportaFoto false) ⇒ nada enviado e nada recusado', () => {
    const plano = planejarPublicacao(
      contexto({
        tabelaDeMedidas: lida([]),
        limites: limites({
          sizeChartLimit: {
            sizeChartMandatory: null,
            supportImageSizeChart: false,
            supportTemplateSizeChart: null,
          },
        }),
      }),
      fotos(),
    );
    expect(plano.recusaTabelaDeMedidas).toBeNull();
    expect(plano.item.tabelaDeMedidas.fotoOmitida).toBe('categoria-sem-foto');
    expect('size_chart_info' in plano.item.criar).toBe(false);
  });
});
