import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { SHOPEE_ITEM_IMAGE_MAX, SHOPEE_ITEM_STATUS_WRITABLE } from '@delfrance/integrations-shopee';
import {
  atributosParaGravarShopee,
  atributosParaRequisicaoShopee,
  ESTADO_ANUNCIO_SHOPEE,
  fotoSchema,
  lerAtributosArmazenadosShopee,
  lerEntradasShopeeDaConta,
  timestampDeDataShopee,
  TIPO_PROBLEMA_ATRIBUTO_SHOPEE,
  validarAtributosShopee,
  type Foto,
} from '@delfrance/schemas';

import type {
  AtributoDto,
  AtributoInfoDto,
  AtributoValorDto,
  AtributosProjetados,
} from '../taxonomia/dto';
import type { LimitesDeItemDto, LimitesDeItemLidos } from '../taxonomia/limites';
import { FakeDb, asDb } from '../testing/fakeDb';
import { MOTIVO_PUBLICACAO_BLOQUEADA, type ProblemaPublicacao } from './errosPublicacao';
import {
  type LeituraTabelaDeMedidasShopee,
  lerTabelaMedidasDoProduto,
} from './lerTabelaMedidasDoProduto';
import {
  type ArgsMontarAnuncio,
  type LinkListagemLido,
  type LogisticaParaMontar,
  type ProdutoParaPublicar,
  atributosParaPublicar,
  categoriaDoAnuncio,
  condicaoDoProduto,
  dimensaoParaPublicar,
  kitNativoDoAnuncio,
  montarAnuncio,
  pesoParaPublicar,
  preOrderParaPublicar,
  quantidadeParaPublicarShopee,
  sizeChartInfoParaPublicar,
  vinculoDecideKitNativo,
} from './montagemAnuncio';
import { MOTIVO_TABELA_MEDIDAS_OMITIDA } from './tabelaMedidasPublicacao';

/* -------------------------------------------------------------------------- */
/*                                  fixtures                                  */
/* -------------------------------------------------------------------------- */

const ITEM_ID = 2500139861;
const CATEGORIA_FOLHA = 100017;
const TABELA_NORMAL = 'tab-normal';
const CANAL_NORMAL = 90003;
/** `announcement 1094` — the one channel that refuses `pre_order`. */
const CANAL_SEM_PRE_ORDER_ID = 90021;

const BANDAS: LimitesDeItemDto = {
  priceLimit: { min: 1, max: 1000 },
  wholesalePriceThresholdPercentage: null,
  /** The sandbox shop's measured minimum on 2026-09-17. */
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

function limites(
  bandas: Partial<LimitesDeItemDto> = {},
  extra: Partial<Omit<LimitesDeItemLidos, 'limites'>> = {},
): LimitesDeItemLidos {
  return {
    limites: { ...BANDAS, ...bandas },
    gtinLimit: { gtinValidationRule: 'Optional' },
    supportsPreOrder: true,
    ...extra,
  };
}

const PRODUTO: ProdutoParaPublicar = {
  id: 'prod-1',
  nome: 'Camiseta básica branca P',
  sku: 'CAM-BR-P',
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

function produto(over: Partial<ProdutoParaPublicar> = {}): ProdutoParaPublicar {
  return { ...PRODUTO, ...over };
}

const LINK: LinkListagemLido = {
  item_id: ITEM_ID,
  item_name: null,
  description: null,
  category_id: CATEGORIA_FOLHA,
  brand_id: null,
  attributes: null,
  logistic_info: null,
  estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
  /** An ordinary listing — what every link in this catalogue reads back as. */
  kitNativo: false,
  /** A listing, never a draft: the brand question (#1911, D10) does not arise. */
  marcaNaoEscolhida: false,
  /** Not read by the montagem (#2015): the plan hands it to the channel builder. */
  logisticaConfiavel: false,
};

function link(over: Partial<LinkListagemLido> = {}): LinkListagemLido {
  return { ...LINK, ...over };
}

const LOGISTICA: LogisticaParaMontar = {
  logistic_info: [{ logistic_id: CANAL_NORMAL, enabled: true, is_free: false }],
  canaisHabilitados: [CANAL_NORMAL],
  problemas: [],
};

const SEM_ATRIBUTOS: AtributosProjetados = { atributos: [], truncated: false };

function atributoObrigatorio(attributeId: number, name: string): AtributoDto {
  return { attributeId, mandatory: true, name, attributeInfo: null, attributeValueList: [] };
}

const DESCRICAO = 'Camiseta de algodão penteado, gola redonda, unissex.';

function args(over: Partial<ArgsMontarAnuncio> = {}): ArgsMontarAnuncio {
  return {
    produto: PRODUTO,
    descricao: DESCRICAO,
    link: null,
    limites: limites(),
    atributos: SEM_ATRIBUTOS,
    veredictoFolha: 'folha',
    categoryId: CATEGORIA_FOLHA,
    marca: { brandId: 1234, nome: 'Delfrance' },
    logistica: LOGISTICA,
    taxInfo: { taxInfo: null, omitido: 'sem-imposto' },
    imagens: ['img-1', 'img-2'],
    ehAtualizacao: false,
    statusPedido: SHOPEE_ITEM_STATUS_WRITABLE.unlist,
    temFilhos: false,
    tabelaNormalId: TABELA_NORMAL,
    precoDoPrimeiroFilho: null,
    precoDoPrimeiroFilhoVemDoPai: false,
    estoqueDoPrimeiroFilho: null,
    ownDisponivel: 7,
    disponivelByProdutoId: {},
    // Step 18: no tabela by default, so every step-11 case keeps its body.
    tabelaDeMedidas: { tipo: 'produto-sem-tabela' },
    imagemTabelaDeMedidas: null,
    ...over,
  };
}

function motivos(problemas: readonly ProblemaPublicacao[]): readonly string[] {
  return problemas.map((p) => p.motivo);
}

/* -------------------------------------------------------------------------- */
/*                    (1) o corpo de CREATE, chave por chave                   */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — o corpo de add_item', () => {
  it('um produto completo sai como um add_item exato, na grafia do wire', () => {
    const montado = montarAnuncio(args());

    expect(montado.problemas).toEqual([]);
    expect(montado.criar).toEqual({
      item_name: 'Camiseta básica branca P',
      description: DESCRICAO,
      description_type: 'normal',
      original_price: 49.9,
      weight: 0.32,
      category_id: CATEGORIA_FOLHA,
      image: { image_id_list: ['img-1', 'img-2'] },
      logistic_info: [{ logistic_id: CANAL_NORMAL, enabled: true, is_free: false }],
      item_status: 'UNLIST',
      condition: 'NEW',
      dimension: { package_height: 3, package_width: 22, package_length: 30 },
      brand: { brand_id: 1234, original_brand_name: 'Delfrance' },
      item_sku: 'CAM-BR-P',
      gtin_code: '07891234567895',
      seller_stock: [{ stock: 7 }],
      pre_order: { is_pre_order: false },
    });
  });

  it('o seller_stock do item nunca carrega location_id — a estrutura é imutável por item', () => {
    const montado = montarAnuncio(args());
    expect(montado.criar.seller_stock).toEqual([{ stock: 7 }]);
    expect('location_id' in (montado.criar.seller_stock?.[0] ?? {})).toBe(false);
  });

  it('nenhum dos campos que a publicação nunca envia aparece no corpo', () => {
    const montado = montarAnuncio(args());
    // ⚠️ `size_chart_info` SAIU desta lista no passo 18 (ele é enviado quando
    // casa — ver o bloco do passo 18 abaixo). `size_chart` ENTROU: a imagem da
    // tabela vai DENTRO de `size_chart_info`, nunca como chave de topo — no topo
    // ela é o lado de LEITURA (uma URL) e um round trip a enviaria de volta.
    const proibidos = [
      'wholesale',
      'size_chart',
      'scheduled_publish_time',
      'video_upload_id',
      'promotion_images',
      'complaint_policy',
      'item_dangerous',
      'description_info',
      'authorised_brand_id',
      'certification_info',
      'purchase_limit_info',
    ] as const;
    for (const chave of proibidos) {
      expect(chave in montado.criar).toBe(false);
    }
  });

  it('condition sai USED quando ehUsado e NEW quando não — em create E em update', () => {
    const usado = montarAnuncio(
      args({ produto: produto({ ehUsado: true }), link: link(), ehAtualizacao: true }),
    );
    expect(usado.criar.condition).toBe('USED');
    expect(usado.atualizar?.condition).toBe('USED');

    const novo = montarAnuncio(args({ link: link(), ehAtualizacao: true }));
    expect(novo.criar.condition).toBe('NEW');
    expect(novo.atualizar?.condition).toBe('NEW');
    expect(condicaoDoProduto(produto({ ehUsado: true }))).toBe('USED');
  });

  it('description_type é sempre normal — extended é whitelist e não é enviado', () => {
    const montado = montarAnuncio(args({ link: link(), ehAtualizacao: true }));
    expect(montado.criar.description_type).toBe('normal');
    expect(montado.atualizar?.description_type).toBe('normal');
  });
});

/* -------------------------------------------------------------------------- */
/*                       (2) o corpo de UPDATE — M-62                          */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — o corpo de update_item', () => {
  it('update nunca carrega item_status, original_price nem seller_stock', () => {
    const montado = montarAnuncio(args({ link: link(), ehAtualizacao: true }));
    const corpo = montado.atualizar;
    expect(corpo).not.toBeNull();
    expect('item_status' in (corpo ?? {})).toBe(false);
    expect('original_price' in (corpo ?? {})).toBe(false);
    expect('seller_stock' in (corpo ?? {})).toBe(false);
    // `pre_order` não existe na página do update — um republish não o move.
    expect('pre_order' in (corpo ?? {})).toBe(false);
  });

  it('o update carrega as TRÊS listas inteiras — attribute_list, image e logistic_info', () => {
    const montado = montarAnuncio(
      args({
        link: link({
          attributes: [{ attribute_id: 100, attribute_value_list: [{ value_id: 55 }] }],
        }),
        ehAtualizacao: true,
      }),
    );
    expect(montado.atualizar?.attribute_list).toEqual([
      { attribute_id: 100, attribute_value_list: [{ value_id: 55 }] },
    ]);
    expect(montado.atualizar?.image).toEqual({ image_id_list: ['img-1', 'img-2'] });
    expect(montado.atualizar?.logistic_info).toEqual(LOGISTICA.logistic_info);
  });

  it('atualizar é null quando nenhum item_id positivo é conhecido — nunca um item_id 0', () => {
    expect(montarAnuncio(args({ link: link({ item_id: null }) })).atualizar).toBeNull();
    expect(montarAnuncio(args({ link: link({ item_id: 0 }) })).atualizar).toBeNull();
    expect(montarAnuncio(args({ link: null })).atualizar).toBeNull();
    expect(montarAnuncio(args({ link: link() })).atualizar?.item_id).toBe(ITEM_ID);
  });
});

/* -------------------------------------------------------------------------- */
/*              (3) o vocabulário: um fixture por membro produzido             */
/* -------------------------------------------------------------------------- */

interface CasoDeRecusa {
  readonly motivo: string;
  readonly rotulo: string;
  readonly args: ArgsMontarAnuncio;
}

const RECUSAS: readonly CasoDeRecusa[] = [
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semNome,
    rotulo: 'nome em branco',
    args: args({ produto: produto({ nome: '   ' }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.nomeForaDaFaixa,
    rotulo: 'nome abaixo do mínimo da categoria',
    args: args({ produto: produto({ nome: 'Curto' }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semDescricao,
    rotulo: 'descrição ausente',
    args: args({ descricao: null }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.descricaoForaDaFaixa,
    rotulo: 'descrição abaixo do mínimo da categoria',
    args: args({ descricao: 'Curta demais' }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semPreco,
    rotulo: 'sem preço na tabela normal',
    args: args({ produto: produto({ precos: null }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
    rotulo: 'com filhos e o primeiro filho sem preço',
    args: args({ temFilhos: true, precoDoPrimeiroFilho: null }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.precoForaDaFaixa,
    rotulo: 'preço acima do máximo da categoria',
    args: args({ produto: produto({ precos: { [TABELA_NORMAL]: { valor: 5000 } } }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semPeso,
    rotulo: 'sem peso bruto nem líquido',
    args: args({ produto: produto({ pesoBrutoKg: null, pesoLiquidoKg: null }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semDimensoes,
    rotulo: 'um eixo do pacote ausente',
    args: args({ produto: produto({ alturaCm: null }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semFotos,
    rotulo: 'nenhuma imagem resolvida',
    args: args({ imagens: [] }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.semGtin,
    rotulo: 'categoria com gtin_validation_rule Mandatory e produto sem GTIN',
    args: args({
      produto: produto({ gtin: null }),
      limites: limites({}, { gtinLimit: { gtinValidationRule: 'Mandatory' } }),
    }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.categoriaInvalida,
    rotulo: 'categoria que não é folha',
    args: args({ veredictoFolha: 'nao-folha' }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.atributoObrigatorio,
    rotulo: 'atributo obrigatório da categoria sem valor armazenado',
    args: args({
      atributos: { atributos: [atributoObrigatorio(100, 'Material')], truncated: false },
    }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.marcaSemNome,
    rotulo: 'brand_id não-zero sem nome resolvido, no CREATE',
    args: args({ marca: { brandId: 1234, nome: null } }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida,
    rotulo: 'um RASCUNHO cuja marca nunca foi escolhida (#1911, D10)',
    args: args({
      link: link({
        item_id: null,
        estadoAnuncio: null,
        kitNativo: null,
        brand_id: null,
        ehRascunho: true,
        marcaNaoEscolhida: true,
      }),
      // What the cascade answers for that draft: `link.brand_id ?? 0`.
      marca: { brandId: 0, nome: null },
    }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.estoqueAbaixoDoMinimo,
    rotulo: 'estoque disponível abaixo do min_limit da loja',
    args: args({ ownDisponivel: 1 }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.listagemRemovida,
    rotulo: 'estadoAnuncio armazenado é removido',
    args: args({ link: link({ estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.produtoEFilho,
    rotulo: 'o produto tem pai',
    args: args({ produto: produto({ paiId: 'pai-1' }) }),
  },
  {
    motivo: MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit,
    rotulo: 'o vínculo diz que a Shopee monta o anúncio como kit NATIVO',
    args: args({ produto: produto({ ehKit: true }), link: link({ kitNativo: true }) }),
  },
];

describe('montarAnuncio — o vocabulário de recusa', () => {
  it('o fixture completo não produz problema nenhum (sem isso, cada caso abaixo é vácuo)', () => {
    expect(montarAnuncio(args()).problemas).toEqual([]);
  });

  it.each(RECUSAS)('$motivo — $rotulo', ({ motivo, args: caso }) => {
    const montado = montarAnuncio(caso);
    expect(motivos(montado.problemas)).toContain(motivo);
  });

  it('percorre EXATAMENTE os dezenove membros que este módulo produz', () => {
    const cobertos = new Set(RECUSAS.map((c) => c.motivo));
    expect(cobertos.size).toBe(19);
    // The native-kit arm (step 19) produces its own members under `kits/`, always through
    // the constant — never a quoted slug. Read that from the source, so this pin stays
    // EXACT for step 11's vocabulary while the kit PRs add members.
    const pastaKits = fileURLToPath(new URL('../kits/', import.meta.url));
    const doKit = new Set<string>();
    for (const nome of readdirSync(pastaKits)) {
      if (!nome.endsWith('.ts') || nome.endsWith('.test.ts')) continue;
      const fonte = readFileSync(join(pastaKits, nome), { encoding: 'utf8' });
      for (const [, chave] of fonte.matchAll(/MOTIVO_PUBLICACAO_BLOQUEADA\.(\w+)/g)) {
        const membro = (MOTIVO_PUBLICACAO_BLOQUEADA as Record<string, string>)[chave ?? ''];
        if (membro !== undefined) doKit.add(membro);
      }
    }
    expect(doKit.size).toBeGreaterThan(0);
    // #1911 (P5): the uncertain create's ENSURE produces its four members in
    // `criacaoIncerta.ts` — and (P5b) the first create's same-SKU look-up its three,
    // and (batch-B review round 4) the reservation's `criacao-incerta-encerrada` is
    // built there too — read like `kits/`, through the constant, and pinned EXACTLY
    // so a member that drifts to (or from) that file reds here.
    const fonteCriacaoIncerta = readFileSync(
      fileURLToPath(new URL('./criacaoIncerta.ts', import.meta.url)),
      { encoding: 'utf8' },
    );
    const daCriacaoIncerta = new Set<string>();
    for (const [, chave] of fonteCriacaoIncerta.matchAll(/MOTIVO_PUBLICACAO_BLOQUEADA\.(\w+)/g)) {
      const membro = (MOTIVO_PUBLICACAO_BLOQUEADA as Record<string, string>)[chave ?? ''];
      if (membro !== undefined) daCriacaoIncerta.add(membro);
    }
    expect([...daCriacaoIncerta].sort()).toEqual([
      'anuncio-existente-de-outro-produto',
      'anuncio-existente-sem-vinculo',
      'busca-de-anuncio-existente-incompleta',
      'busca-de-anuncio-incompleta',
      'criacao-incerta-ambigua',
      'criacao-incerta-encerrada',
      'criacao-incerta-ja-vinculada',
      'criacao-incerta-sem-sku',
    ]);
    const outros = Object.values(MOTIVO_PUBLICACAO_BLOQUEADA).filter((m) => !cobertos.has(m));
    // The four step-11 members other step-11 files produce, plus #2015's second
    // logistics refusal and #1911 P14b's (CPY-4) third (the docblock test below names them all) —
    // the kit arm reuses some of them, so they are NOT subtracted as "kit" here.
    const doPasso11Fora = [
      'combinacao-duplicada',
      'logistica-nao-confirmada',
      'logistica-sem-canal',
      'logistica-sem-valor-gravado',
      'opcoes-demais',
      'variacao-sem-vinculo',
    ];
    expect(outros).toEqual(expect.arrayContaining(doPasso11Fora));
    // Every OTHER member this module does not produce must come from the kit arm or from
    // the uncertain create.
    expect(
      outros.filter((m) => !doPasso11Fora.includes(m) && !doKit.has(m) && !daCriacaoIncerta.has(m)),
    ).toEqual([]);
  });

  it('o docblock nomeia os catorze membros que este módulo NÃO produz, com o arquivo produtor', () => {
    const fonte = readFileSync(fileURLToPath(new URL('./montagemAnuncio.ts', import.meta.url)), {
      encoding: 'utf8',
    });
    for (const membro of [
      'variacao-sem-vinculo',
      'combinacao-duplicada',
      'opcoes-demais',
      'logistica-sem-canal',
      'logistica-nao-confirmada',
      'logistica-sem-valor-gravado',
      'criacao-incerta-ambigua',
      'busca-de-anuncio-incompleta',
      'criacao-incerta-sem-sku',
      'criacao-incerta-ja-vinculada',
      'criacao-incerta-encerrada',
      'anuncio-existente-sem-vinculo',
      'anuncio-existente-de-outro-produto',
      'busca-de-anuncio-existente-incompleta',
    ]) {
      expect(fonte).toContain(membro);
    }
    expect(fonte).toContain('anuncios/tiersPublicacao.ts');
    expect(fonte).toContain('anuncios/logisticaPublicacao.ts');
    expect(fonte).toContain('anuncios/problemasPublicacao.ts');
    expect(fonte).toContain('anuncios/criacaoIncerta.ts');
    expect(fonte).toContain('(nineteen of thirty-three)');
  });

  it('problemas é a UNIÃO de todas as recusas, nunca a primeira', () => {
    const montado = montarAnuncio(
      args({
        produto: produto({ nome: '  ', pesoBrutoKg: null, pesoLiquidoKg: null, alturaCm: null }),
        imagens: [],
      }),
    );
    expect(motivos(montado.problemas)).toEqual(
      expect.arrayContaining(['sem-nome', 'sem-peso', 'sem-dimensoes', 'sem-fotos']),
    );
  });

  it('os problemas da logística são RELAIADOS, não re-decididos', () => {
    const vindo: ProblemaPublicacao = {
      campo: 'logistic_info',
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemCanal,
      mensagem: 'nenhum canal habilitado cabe no item',
    };
    const montado = montarAnuncio(
      args({ logistica: { ...LOGISTICA, logistic_info: [], problemas: [vindo] } }),
    );
    expect(montado.problemas).toContainEqual(vindo);
  });

  it('#2015: logistica-nao-confirmada também é RELAIADA, verbatim — e logisticaConfiavel não muda a montagem', () => {
    const vindo: ProblemaPublicacao = {
      campo: 'logistic_info',
      motivo: MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada,
      mensagem: 'o canal obrigatório 90007 precisa de um tamanho',
    };
    const montado = montarAnuncio(
      args({ logistica: { ...LOGISTICA, problemas: [vindo] }, link: link() }),
    );
    expect(montado.problemas.filter((p) => p.campo === 'logistic_info')).toEqual([vindo]);
    // ⛔ QUASE-PAR: the flag is the CHANNEL BUILDER's input, already decided by
    // the time the montagem runs — flipping it here changes nothing.
    const confiavel = montarAnuncio(args({ link: link({ logisticaConfiavel: true }) }));
    const naoConfiavel = montarAnuncio(args({ link: link({ logisticaConfiavel: false }) }));
    expect(confiavel).toEqual(naoConfiavel);
  });

  it('nenhuma mensagem de problema passa de 500 caracteres', () => {
    for (const caso of RECUSAS) {
      for (const p of montarAnuncio(caso.args).problemas) {
        expect(p.mensagem.length).toBeLessThanOrEqual(500);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                        (4) peso, dimensão, sku, gtin                        */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — peso e dimensão', () => {
  it('weight ausente vira problema sem-peso e nunca o 1 do legado', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ pesoBrutoKg: null, pesoLiquidoKg: null }) }),
    );
    expect(motivos(montado.problemas)).toContain('sem-peso');
    expect(montado.criar.weight).not.toBe(1);
    expect(pesoParaPublicar(produto({ pesoBrutoKg: null, pesoLiquidoKg: null }))).toBeNull();
  });

  it('o peso bruto vence, mas um bruto ZERO cai no líquido utilizável', () => {
    expect(pesoParaPublicar(produto({ pesoBrutoKg: 0.9, pesoLiquidoKg: 0.2 }))).toBe(0.9);
    expect(pesoParaPublicar(produto({ pesoBrutoKg: 0, pesoLiquidoKg: 0.2 }))).toBe(0.2);
    expect(pesoParaPublicar(produto({ pesoBrutoKg: -1, pesoLiquidoKg: 0.2 }))).toBe(0.2);
  });

  it('dimensão usa EIXOS_PACOTE_SHOPEE_INVERSO e arredonda para CIMA', () => {
    const d = dimensaoParaPublicar(
      produto({ alturaCm: 10.2, larguraCm: 20.1, profundidadeCm: 30.9 }),
    );
    expect(d).toEqual({ package_height: 11, package_width: 21, package_length: 31 });
  });

  it('dimensão com um eixo nulo vira problema sem-dimensoes e nunca o 10 do legado', () => {
    expect(dimensaoParaPublicar(produto({ larguraCm: null }))).toBeNull();
    const montado = montarAnuncio(args({ produto: produto({ larguraCm: null }) }));
    expect(motivos(montado.problemas)).toContain('sem-dimensoes');
    expect('dimension' in montado.criar).toBe(false);
  });

  it('item_sku nulo é OMITIDO — nunca a string vazia, que DELETA no update', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ sku: null }), link: link(), ehAtualizacao: true }),
    );
    expect('item_sku' in montado.criar).toBe(false);
    expect('item_sku' in (montado.atualizar ?? {})).toBe(false);

    const branco = montarAnuncio(args({ produto: produto({ sku: '   ' }) }));
    expect('item_sku' in branco.criar).toBe(false);
  });

  it('gtin_code só é enviado quando o produto tem um — nunca um placeholder no update', () => {
    const comGtin = montarAnuncio(args({ link: link(), ehAtualizacao: true }));
    expect(comGtin.criar.gtin_code).toBe('07891234567895');
    expect(comGtin.atualizar?.gtin_code).toBe('07891234567895');

    const sem = montarAnuncio(
      args({ produto: produto({ gtin: null }), link: link(), ehAtualizacao: true }),
    );
    expect('gtin_code' in sem.criar).toBe(false);
    expect('gtin_code' in (sem.atualizar ?? {})).toBe(false);
  });

  it('gtin ausente com regra Optional NÃO vira sem-gtin; com Mandatory vira', () => {
    const opcional = montarAnuncio(args({ produto: produto({ gtin: null }) }));
    expect(motivos(opcional.problemas)).not.toContain('sem-gtin');

    const ausente = montarAnuncio(
      args({ produto: produto({ gtin: null }), limites: limites({}, { gtinLimit: null }) }),
    );
    expect(motivos(ausente.problemas)).not.toContain('sem-gtin');

    const obrigatorio = montarAnuncio(
      args({
        produto: produto({ gtin: null }),
        limites: limites({}, { gtinLimit: { gtinValidationRule: 'Mandatory' } }),
      }),
    );
    expect(motivos(obrigatorio.problemas)).toContain('sem-gtin');
  });
});

/* -------------------------------------------------------------------------- */
/*                      (5) a banda de estoque — O3                            */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — a banda de estoque da loja', () => {
  it('um estoque de min - 1 vira estoque-abaixo-do-minimo e a mensagem nomeia a banda', () => {
    const montado = montarAnuncio(args({ ownDisponivel: 1 }));
    const achado = montado.problemas.find((p) => p.motivo === 'estoque-abaixo-do-minimo');
    expect(achado?.campo).toBe('seller_stock');
    expect(achado?.mensagem).toContain('2..1000000');
  });

  it('⚠️ NEAR-MISS: um estoque de min - 1 NUNCA é arredondado para o mínimo da banda', () => {
    const montado = montarAnuncio(args({ ownDisponivel: 1 }));
    expect(montado.criar.seller_stock).toEqual([{ stock: 1 }]);
    expect(
      quantidadeParaPublicarShopee({
        ehKit: false,
        ehKitVirtual: false,
        componentesKit: null,
        ownDisponivel: 1,
        disponivelByProdutoId: {},
        banda: { min: 2, max: 1_000_000 },
      }),
    ).toBe(1);
  });

  it('um estoque acima do máximo é limitado PARA BAIXO, sem problema nenhum', () => {
    const montado = montarAnuncio(
      args({ ownDisponivel: 1_000_001, limites: limites({ stockLimit: { min: 2, max: 10 } }) }),
    );
    expect(montado.criar.seller_stock).toEqual([{ stock: 10 }]);
    expect(motivos(montado.problemas)).not.toContain('estoque-abaixo-do-minimo');
  });

  it('o estoque descartável de um create COM filhos é no mínimo o min_limit da loja', () => {
    const zerado = montarAnuncio(
      args({ temFilhos: true, precoDoPrimeiroFilho: 19.9, estoqueDoPrimeiroFilho: 0 }),
    );
    expect(zerado.criar.seller_stock).toEqual([{ stock: 2 }]);
    expect(motivos(zerado.problemas)).not.toContain('estoque-abaixo-do-minimo');

    const cheio = montarAnuncio(
      args({ temFilhos: true, precoDoPrimeiroFilho: 19.9, estoqueDoPrimeiroFilho: 44 }),
    );
    expect(cheio.criar.seller_stock).toEqual([{ stock: 44 }]);
  });

  it('o preço do item de um create COM filhos é o do PRIMEIRO filho, descartável', () => {
    const montado = montarAnuncio(
      args({
        temFilhos: true,
        precoDoPrimeiroFilho: 19.9,
        estoqueDoPrimeiroFilho: 5,
        produto: produto({ precos: { [TABELA_NORMAL]: { valor: 999 } } }),
      }),
    );
    expect(montado.criar.original_price).toBe(19.9);
  });

  it('um republish não envia estoque, então não pode recusar por estoque', () => {
    const montado = montarAnuncio(args({ ownDisponivel: 0, link: link(), ehAtualizacao: true }));
    expect(motivos(montado.problemas)).not.toContain('estoque-abaixo-do-minimo');
  });

  it('uma banda sem stockLimit não tem mínimo — zero publica', () => {
    const montado = montarAnuncio(
      args({ ownDisponivel: 0, limites: limites({ stockLimit: null }) }),
    );
    expect(montado.criar.seller_stock).toEqual([{ stock: 0 }]);
    expect(motivos(montado.problemas)).not.toContain('estoque-abaixo-do-minimo');
  });
});

/* -------------------------------------------------------------------------- */
/*              (5b) as três recusas de preço são CREATE-only                  */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — o preço não recusa um update', () => {
  // ⚠️ `update_item` não carrega `original_price` (ponto 1 do docblock do módulo,
  // e `atualizar` não tem a chave), então recusar um update por preço tornava um
  // produto sem entrada na tabela normal da conta — um import do passo 9, um
  // `tabelaNormalOuterRef` em branco, um preço que mora em outra lista —
  // impossível de ATUALIZAR: nem descrição, nem fotos, nem o leg de tiers.
  it('PAR: um update sem preço nenhum não produz problema e não manda original_price', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ precos: null }), link: link(), ehAtualizacao: true }),
    );
    expect(motivos(montado.problemas)).not.toContain('sem-preco');
    expect(montado.problemas).toEqual([]);
    expect(Object.keys(montado.atualizar ?? {})).not.toContain('original_price');
  });

  it('⚠️ NEAR-MISS: o MESMO produto sem preço ainda recusa um CREATE', () => {
    const montado = montarAnuncio(args({ produto: produto({ precos: null }) }));
    expect(motivos(montado.problemas)).toContain('sem-preco');
  });

  it('PAR: um update com preço fora da faixa da categoria não produz problema', () => {
    const montado = montarAnuncio(
      args({
        produto: produto({ precos: { [TABELA_NORMAL]: { valor: 5000 } } }),
        link: link(),
        ehAtualizacao: true,
      }),
    );
    expect(motivos(montado.problemas)).not.toContain('preco-fora-da-faixa');
    expect(Object.keys(montado.atualizar ?? {})).not.toContain('original_price');
  });

  it('⚠️ NEAR-MISS: o MESMO preço fora da faixa ainda recusa um CREATE', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ precos: { [TABELA_NORMAL]: { valor: 5000 } } }) }),
    );
    expect(motivos(montado.problemas)).toContain('preco-fora-da-faixa');
  });

  it('PAR: filho-sem-preco também é create-only', () => {
    const atualizar = montarAnuncio(
      args({ temFilhos: true, precoDoPrimeiroFilho: null, link: link(), ehAtualizacao: true }),
    );
    expect(motivos(atualizar.problemas)).not.toContain('filho-sem-preco');

    // ⚠️ NEAR-MISS: o descartável do primeiro filho só existe no create, e lá ele
    // continua sendo obrigatório.
    const criar = montarAnuncio(args({ temFilhos: true, precoDoPrimeiroFilho: null }));
    expect(motivos(criar.problemas)).toContain('filho-sem-preco');
  });
});

/* -------------------------------------------------------------------------- */
/*   (5c) D-9 — o texto do filho-sem-preco do CREATE segue a FONTE do preço    */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — D-9: o texto do `filho-sem-preco` do create nomeia quem tem o preço', () => {
  const TEXTO_PAI =
    'o produto pai propaga o preço para as variações e não tem preço na tabela normal — ' +
    'defina o preço do pai ou desligue a propagação';
  const TEXTO_FILHO =
    'o primeiro filho não tem preço na tabela normal — é dele que sai o preço descartável do item';

  function recusaDePreco(vemDoPai: boolean): readonly ProblemaPublicacao[] {
    return montarAnuncio(
      args({ temFilhos: true, precoDoPrimeiroFilho: null, precoDoPrimeiroFilhoVemDoPai: vemDoPai }),
    ).problemas.filter((p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco);
  }

  it('⚠️ PAR — o preço do primeiro filho vem do PAI (o pai propaga) ⇒ o texto nomeia o PAI e o remédio; o motivo continua `filho-sem-preco`', () => {
    expect(recusaDePreco(true)).toEqual([
      {
        campo: 'original_price',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
        mensagem: TEXTO_PAI,
      },
    ]);
  });

  it('⚠️ QUASE-IGUAL — o MESMO primeiro filho sem preço, com o preço PRÓPRIO (o pai não propaga) ⇒ o texto de sempre, que nomeia o filho', () => {
    expect(recusaDePreco(false)).toEqual([
      {
        campo: 'original_price',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
        mensagem: TEXTO_FILHO,
      },
    ]);
  });

  it('a fonte não muda o que é recusado: um primeiro filho COM preço não recusa, venha do pai ou não; um UPDATE não recusa preço', () => {
    for (const vemDoPai of [true, false]) {
      const comPreco = montarAnuncio(
        args({
          temFilhos: true,
          precoDoPrimeiroFilho: 19.9,
          precoDoPrimeiroFilhoVemDoPai: vemDoPai,
        }),
      );
      expect(motivos(comPreco.problemas)).not.toContain('filho-sem-preco');
      const atualizar = montarAnuncio(
        args({
          temFilhos: true,
          precoDoPrimeiroFilho: null,
          precoDoPrimeiroFilhoVemDoPai: vemDoPai,
          link: link(),
          ehAtualizacao: true,
        }),
      );
      expect(motivos(atualizar.problemas)).not.toContain('filho-sem-preco');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                   (6) a quantidade ciente de kit — P2 §3.3                  */
/* -------------------------------------------------------------------------- */

describe('quantidadeParaPublicarShopee', () => {
  const componentes = {
    'comp-a': { quantidade: 2, limitarEstoque: true },
    'comp-b': { quantidade: 1, limitarEstoque: true },
  } as unknown as ProdutoParaPublicar['componentesKit'];

  it('um kit usa o mínimo dos componentes e NÃO soma o estoque próprio', () => {
    expect(
      quantidadeParaPublicarShopee({
        ehKit: true,
        ehKitVirtual: false,
        componentesKit: componentes,
        ownDisponivel: 100,
        disponivelByProdutoId: { 'comp-a': 9, 'comp-b': 5 },
        banda: null,
      }),
    ).toBe(4);
  });

  it('um kit VIRTUAL toma o MESMO ramo — nunca null e nunca o estoque próprio', () => {
    expect(
      quantidadeParaPublicarShopee({
        ehKit: false,
        ehKitVirtual: true,
        componentesKit: componentes,
        ownDisponivel: 100,
        disponivelByProdutoId: { 'comp-a': 9, 'comp-b': 5 },
        banda: null,
      }),
    ).toBe(4);
  });

  it('um kit sem componente que limite cai no estoque próprio', () => {
    expect(
      quantidadeParaPublicarShopee({
        ehKit: true,
        ehKitVirtual: false,
        componentesKit: null,
        ownDisponivel: 6,
        disponivelByProdutoId: {},
        banda: null,
      }),
    ).toBe(6);
  });

  it('um componente sem estoque resolvível conta ZERO (#238), não é ignorado', () => {
    expect(
      quantidadeParaPublicarShopee({
        ehKit: true,
        ehKitVirtual: false,
        componentesKit: componentes,
        ownDisponivel: 100,
        disponivelByProdutoId: { 'comp-a': 9 },
        banda: null,
      }),
    ).toBe(0);
  });

  it('o resultado é inteiro e nunca negativo', () => {
    expect(
      quantidadeParaPublicarShopee({
        ehKit: false,
        ehKitVirtual: false,
        componentesKit: null,
        ownDisponivel: -4,
        disponivelByProdutoId: {},
        banda: null,
      }),
    ).toBe(0);
    expect(
      quantidadeParaPublicarShopee({
        ehKit: true,
        ehKitVirtual: false,
        componentesKit: componentes,
        ownDisponivel: 0,
        disponivelByProdutoId: { 'comp-a': 9, 'comp-b': 9 },
        banda: null,
      }),
    ).toBe(4);
  });
});

/* -------------------------------------------------------------------------- */
/*        (6b) o kit NATIVO — a recusa que o passo 12 estreitou (#1520)        */
/* -------------------------------------------------------------------------- */

const COMPONENTES = {
  'comp-a': { quantidade: 2, limitarEstoque: true },
  'comp-b': { quantidade: 1, limitarEstoque: true },
} as unknown as ProdutoParaPublicar['componentesKit'];

/** min(floor(9/2), floor(5/1)) = 4 — o estoque derivado dos componentes. */
const DISPONIVEL_DOS_COMPONENTES = { 'comp-a': 9, 'comp-b': 5 };
const ESTOQUE_DERIVADO = 4;

/** Um kit do ERP: montado a partir de componentes, anúncio COMUM na Shopee. */
function kitDoErp(over: Partial<ProdutoParaPublicar> = {}): ProdutoParaPublicar {
  return produto({ ehKit: true, componentesKit: COMPONENTES, ...over });
}

/** Um vínculo gravado ANTES do passo 12: a chave `kitNativo` simplesmente não existe. */
const LINK_SEM_O_CAMPO: LinkListagemLido = {
  item_id: ITEM_ID,
  item_name: null,
  description: null,
  category_id: CATEGORIA_FOLHA,
  brand_id: null,
  attributes: null,
  logistic_info: null,
  estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
  marcaNaoEscolhida: false,
  logisticaConfiavel: false,
};

describe('kitNativoDoAnuncio', () => {
  it('⚠️ PAR: com vínculo, kitNativo true recusa e kitNativo false NÃO recusa', () => {
    expect(kitNativoDoAnuncio({ kitNativo: true }, { ehKitVirtual: false })).toBe(true);
    expect(kitNativoDoAnuncio({ kitNativo: false }, { ehKitVirtual: false })).toBe(false);
  });

  it('⚠️ NEAR-MISS: "true", 1, null e a chave AUSENTE não recusam — a comparação é === true', () => {
    expect(kitNativoDoAnuncio({ kitNativo: 'true' }, { ehKitVirtual: false })).toBe(false);
    expect(kitNativoDoAnuncio({ kitNativo: 1 }, { ehKitVirtual: false })).toBe(false);
    expect(kitNativoDoAnuncio({ kitNativo: null }, { ehKitVirtual: false })).toBe(false);
    expect(kitNativoDoAnuncio({}, { ehKitVirtual: false })).toBe(false);
  });

  it('com vínculo, o vínculo é a AUTORIDADE — ehKitVirtual do produto não é fallback', () => {
    expect(kitNativoDoAnuncio({ kitNativo: false }, { ehKitVirtual: true })).toBe(false);
    expect(kitNativoDoAnuncio({ kitNativo: null }, { ehKitVirtual: true })).toBe(false);
  });

  it('⚠️ PAR: sem vínculo, ehKitVirtual recusa; sem ele, a primeira publicação segue', () => {
    expect(kitNativoDoAnuncio(null, { ehKitVirtual: true })).toBe(true);
    expect(kitNativoDoAnuncio(null, { ehKitVirtual: false })).toBe(false);
    expect(kitNativoDoAnuncio(null, {})).toBe(false);
  });

  // #1911 (P1, D3): um RASCUNHO é uma primeira publicação — a Shopee nunca
  // respondeu por ele, então quem decide a pergunta do kit é o PRODUTO.
  it('⚠️ PAR (#1911): um vínculo RASCUNHO cai no produto — ehKitVirtual recusa, sem ele segue', () => {
    expect(kitNativoDoAnuncio({ ehRascunho: true, kitNativo: null }, { ehKitVirtual: true })).toBe(
      true,
    );
    expect(kitNativoDoAnuncio({ ehRascunho: true }, { ehKitVirtual: true })).toBe(true);
    expect(kitNativoDoAnuncio({ ehRascunho: true, kitNativo: false }, { ehKitVirtual: true })).toBe(
      true,
    );
    expect(kitNativoDoAnuncio({ ehRascunho: true, kitNativo: null }, { ehKitVirtual: false })).toBe(
      false,
    );
    expect(kitNativoDoAnuncio({ ehRascunho: true }, {})).toBe(false);
  });

  it('⛔ QUASE-PAR (#1911): ehRascunho false, AUSENTE ou só parecido ("true", 1) — o vínculo segue a autoridade', () => {
    for (const vinculo of [
      { ehRascunho: false, kitNativo: null },
      { kitNativo: null },
      { ehRascunho: 'true', kitNativo: null },
      { ehRascunho: 1, kitNativo: false },
    ]) {
      expect(kitNativoDoAnuncio(vinculo, { ehKitVirtual: true }), JSON.stringify(vinculo)).toBe(
        false,
      );
    }
    // E um vínculo VIVO que é kit nativo continua recusando, num produto comum.
    expect(
      kitNativoDoAnuncio({ ehRascunho: false, kitNativo: true }, { ehKitVirtual: false }),
    ).toBe(true);
  });
});

describe('vinculoDecideKitNativo (#1911)', () => {
  it('⚠️ PAR: um vínculo que não é rascunho decide; um rascunho e a AUSÊNCIA de vínculo não', () => {
    expect(vinculoDecideKitNativo({ ehRascunho: false })).toBe(true);
    expect(vinculoDecideKitNativo({ ehRascunho: true })).toBe(false);
    expect(vinculoDecideKitNativo(null)).toBe(false);
  });

  it('⛔ QUASE-PAR: a chave ausente (projeção anterior ao #1911) e um "true" de texto deixam o vínculo decidir', () => {
    expect(vinculoDecideKitNativo({})).toBe(true);
    expect(vinculoDecideKitNativo({ ehRascunho: 'true' })).toBe(true);
    expect(vinculoDecideKitNativo({ ehRascunho: null })).toBe(true);
  });
});

describe('montarAnuncio — o apagão do catálogo legado de kits', () => {
  it('⚠️ PAR: um produto ehKit com vínculo ORDINÁRIO publica, com o estoque dos componentes', () => {
    const montado = montarAnuncio(
      args({
        produto: kitDoErp(),
        link: link({ kitNativo: false }),
        ownDisponivel: 100,
        disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
      }),
    );

    expect(montado.problemas).toEqual([]);
    expect(montado.criar.seller_stock).toEqual([{ stock: ESTOQUE_DERIVADO }]);
  });

  it('um vínculo sem o campo, ou com ele em null, também publica — é o corpo legado inteiro', () => {
    for (const vinculo of [LINK_SEM_O_CAMPO, link({ kitNativo: null })]) {
      const montado = montarAnuncio(
        args({
          produto: kitDoErp(),
          link: vinculo,
          ownDisponivel: 100,
          disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
        }),
      );
      expect(motivos(montado.problemas)).not.toContain('produto-e-kit');
      expect(montado.criar.seller_stock).toEqual([{ stock: ESTOQUE_DERIVADO }]);
    }
  });

  it('sem vínculo, um kit COMUM do ERP publica — ehKit sozinho NUNCA recusa', () => {
    const montado = montarAnuncio(
      args({
        produto: kitDoErp(),
        link: null,
        ownDisponivel: 100,
        disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
      }),
    );

    expect(montado.problemas).toEqual([]);
    expect(montado.criar.seller_stock).toEqual([{ stock: ESTOQUE_DERIVADO }]);
  });

  it('⚠️ NEAR-MISS: sem vínculo, um ehKitVirtual É recusado — é o kit que a Shopee monta', () => {
    const montado = montarAnuncio(
      args({
        produto: kitDoErp({ ehKitVirtual: true }),
        link: null,
        ownDisponivel: 100,
        disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
      }),
    );

    expect(motivos(montado.problemas)).toContain('produto-e-kit');
  });

  it('⚠️ (passo 19, PR 7) produto-e-kit é ASSERÇÃO defensiva: a frase diz que chegar aqui é defeito do ERP e aponta o caminho de kit — nunca "outro passo"', () => {
    // O despachante manda todo vínculo `kitNativo` (e todo `ehKitVirtual` sem
    // vínculo vivo) para os braços de kit ANTES deste montador; a recusa só
    // existe para um kit que escapou dele, e a frase tem de dizer isso.
    for (const caso of [
      { produto: kitDoErp(), link: link({ kitNativo: true }) },
      { produto: kitDoErp({ ehKitVirtual: true }), link: null },
    ]) {
      const montado = montarAnuncio(
        args({ ...caso, ownDisponivel: 100, disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES }),
      );
      const recusa = montado.problemas.find(
        (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit,
      );
      expect(recusa?.mensagem).toContain('defeito do ERP');
      expect(recusa?.mensagem).toContain('add_kit_item');
      expect(recusa?.mensagem).not.toContain('outro passo');
    }
    // ⛔ QUASE-PAR: o kit COMUM do ERP (vínculo ordinário) não recebe frase nenhuma.
    const comum = montarAnuncio(
      args({
        produto: kitDoErp({ ehKitVirtual: true }),
        link: link({ kitNativo: false }),
        ownDisponivel: 100,
        disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
      }),
    );
    expect(motivos(comum.problemas)).not.toContain('produto-e-kit');
  });

  /** Um RASCUNHO (#1911) como `linkListagemLido` o projeta: sem item_id, sem leitura da Shopee. */
  const RASCUNHO = link({ item_id: null, estadoAnuncio: null, kitNativo: null, ehRascunho: true });

  it('⚠️ PAR (#1911, defesa em profundidade): um RASCUNHO num produto kit-virtual É recusado como produto-e-kit, com a frase do defeito do ERP', () => {
    // O despacho recusa esse par antes (`rascunho-em-kit-virtual`); um chamador
    // que o contornou não pode mandar o kit como anúncio COMUM por `add_item`.
    const montado = montarAnuncio(
      args({
        produto: kitDoErp({ ehKitVirtual: true }),
        link: RASCUNHO,
        ownDisponivel: 100,
        disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
      }),
    );

    const recusa = montado.problemas.find(
      (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit,
    );
    expect(recusa?.mensagem).toContain('defeito do ERP');
  });

  it('⛔ QUASE-PAR (#1911): o MESMO rascunho num produto COMUM (ehKitVirtual false) publica sem produto-e-kit', () => {
    for (const p of [kitDoErp(), produto()]) {
      const montado = montarAnuncio(
        args({
          produto: p,
          link: RASCUNHO,
          ownDisponivel: 100,
          disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
        }),
      );
      expect(motivos(montado.problemas)).not.toContain('produto-e-kit');
    }
  });

  it('⛔ QUASE-PAR (#1911): sem item_id mas SEM ehRascunho (um vínculo CORROMPIDO — o item_id 0 dobrado para null) num kit-virtual NÃO recusa — quem decide é o sinal do documento cru, nunca o item_id projetado', () => {
    for (const corrompido of [
      link({ item_id: null, kitNativo: false, ehRascunho: false }),
      link({ item_id: null, kitNativo: false }),
    ]) {
      const montado = montarAnuncio(
        args({
          produto: kitDoErp({ ehKitVirtual: true }),
          link: corrompido,
          ownDisponivel: 100,
          disponivelByProdutoId: DISPONIVEL_DOS_COMPONENTES,
        }),
      );
      expect(motivos(montado.problemas)).not.toContain('produto-e-kit');
    }
  });

  it('⚠️ os DOIS produtores de produto-e-kit chamam O MESMO predicado (M-30)', () => {
    const pasta = fileURLToPath(new URL('.', import.meta.url));
    const mapeador = readFileSync(`${pasta}montagemAnuncio.ts`, { encoding: 'utf8' });
    const publicador = readFileSync(`${pasta}publicarAnuncio.ts`, { encoding: 'utf8' });

    // UMA declaração, aqui; o outro produtor importa e chama.
    expect(mapeador.match(/export function kitNativoDoAnuncio\(/g)).toHaveLength(1);
    expect(publicador).not.toContain('function kitNativoDoAnuncio');
    expect(publicador).toContain('kitNativoDoAnuncio,');
    expect(publicador).toContain('kitNativoDoAnuncio(link, produto)');

    // #1911: o RÓTULO do `campo` segue o MESMO braço que o predicado tomou —
    // uma chamada ao helper exportado, nunca uma segunda grafia do ramo.
    expect(mapeador.match(/export function vinculoDecideKitNativo\(/g)).toHaveLength(1);
    expect(publicador).not.toContain('function vinculoDecideKitNativo');
    expect(publicador).toContain(
      "campo: vinculoDecideKitNativo(link) ? 'kitNativo' : 'ehKitVirtual'",
    );
    expect(publicador).not.toContain("link !== null ? 'kitNativo'");

    // E nenhum dos dois volta a decidir a recusa pelo flag do ERP.
    for (const fonte of [mapeador, publicador]) {
      expect(fonte).not.toContain('if (produto.ehKit)');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                             (7) pre_order                                   */
/* -------------------------------------------------------------------------- */

describe('preOrderParaPublicar', () => {
  it('pre_order só é true acima de non_pre_order_days_to_ship', () => {
    expect(preOrderParaPublicar(3, limites(), [CANAL_NORMAL])).toEqual({ is_pre_order: false });
    expect(preOrderParaPublicar(7, limites(), [CANAL_NORMAL])).toEqual({
      is_pre_order: true,
      days_to_ship: 7,
    });
  });

  it('⚠️ PAR: pre_order é false quando um canal habilitado é 90021 (announcement 1094)', () => {
    expect(preOrderParaPublicar(7, limites(), [CANAL_NORMAL, CANAL_SEM_PRE_ORDER_ID])).toEqual({
      is_pre_order: false,
    });
  });

  it('⚠️ NEAR-MISS: pre_order permanece true quando o canal habilitado é 90003 e não 90021', () => {
    expect(preOrderParaPublicar(7, limites(), [CANAL_NORMAL])).toEqual({
      is_pre_order: true,
      days_to_ship: 7,
    });
  });

  it('supportsPreOrder false e um crossdocking fora da faixa recusam a pré-venda', () => {
    expect(preOrderParaPublicar(7, limites({}, { supportsPreOrder: false }), [])).toEqual({
      is_pre_order: false,
    });
    expect(preOrderParaPublicar(90, limites(), [])).toEqual({ is_pre_order: false });
    expect(preOrderParaPublicar(null, limites(), [])).toEqual({ is_pre_order: false });
  });

  it('days_to_ship é OMITIDO quando is_pre_order é false', () => {
    const resultado = preOrderParaPublicar(null, limites(), []);
    expect('days_to_ship' in resultado).toBe(false);
  });

  it('o canal 90021 derruba a PRÉ-VENDA, nunca o canal', () => {
    const montado = montarAnuncio(
      args({
        produto: produto({ crossdocking: 7 }),
        logistica: {
          logistic_info: [{ logistic_id: CANAL_SEM_PRE_ORDER_ID, enabled: true, is_free: false }],
          canaisHabilitados: [CANAL_SEM_PRE_ORDER_ID],
          problemas: [],
        },
      }),
    );
    expect(montado.criar.pre_order).toEqual({ is_pre_order: false });
    expect(montado.criar.logistic_info).toEqual([
      { logistic_id: CANAL_SEM_PRE_ORDER_ID, enabled: true, is_free: false },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                              (8) atributos                                  */
/* -------------------------------------------------------------------------- */

describe('atributosParaPublicar', () => {
  it('atributo obrigatório ausente vira UM problema nomeando o atributo', () => {
    const montado = montarAnuncio(
      args({
        atributos: {
          atributos: [atributoObrigatorio(100, 'Material'), atributoObrigatorio(101, 'Gênero')],
          truncated: false,
        },
      }),
    );
    const achados = montado.problemas.filter((p) => p.motivo === 'atributo-obrigatorio');
    expect(achados).toHaveLength(1);
    expect(achados[0]?.mensagem).toContain('Material');
    expect(achados[0]?.mensagem).toContain('Gênero');
    expect(achados[0]?.campo).toBe('attribute_list');
  });

  it('valor customizado sai com value_id 0 e original_value_name', () => {
    const { lista } = atributosParaPublicar(
      [
        {
          attribute_id: 100,
          attribute_value_list: [{ value_id: 0, original_value_name: 'Algodão', value_unit: 'g' }],
        },
      ],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([
      {
        attribute_id: 100,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Algodão', value_unit: 'g' }],
      },
    ]);
  });

  it('um value_id não-zero não leva original_value_name', () => {
    const { lista } = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [{ value_id: 55, original_value_name: 'X' }] }],
      SEM_ATRIBUTOS,
    );
    expect(lista[0]?.attribute_value_list).toEqual([{ value_id: 55 }]);
  });

  it('um value_id 0 sem nome é DESCARTADO, e o atributo vazio não é enviado', () => {
    const { lista } = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [{ value_id: 0 }] }],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([]);
  });

  it('um atributo com attribute_value_list vazia não é enviado — vazio DELETA na Shopee', () => {
    const { lista } = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [] }, { attribute_id: 101 }, 'lixo', null],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([]);
  });

  it('⚠️ PAR: duas entradas com o MESMO attribute_id colapsam — a primeira vence', () => {
    const { lista } = atributosParaPublicar(
      [
        { attribute_id: 100, attribute_value_list: [{ value_id: 1 }] },
        { attribute_id: 100, attribute_value_list: [{ value_id: 2 }] },
      ],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([{ attribute_id: 100, attribute_value_list: [{ value_id: 1 }] }]);
  });

  it('⚠️ NEAR-MISS: 1 e 10 NÃO colapsam, e um attribute_id "100" em string é RECUSADO', () => {
    const { lista } = atributosParaPublicar(
      [
        { attribute_id: 1, attribute_value_list: [{ value_id: 1 }] },
        { attribute_id: 10, attribute_value_list: [{ value_id: 2 }] },
        { attribute_id: '100', attribute_value_list: [{ value_id: 3 }] },
      ],
      SEM_ATRIBUTOS,
    );
    expect(lista.map((a) => a.attribute_id)).toEqual([1, 10]);
  });

  it('um obrigatório sem nome é reportado pelo id, nunca em branco', () => {
    const { faltando } = atributosParaPublicar(null, {
      atributos: [
        {
          attributeId: 77,
          mandatory: true,
          name: null,
          attributeInfo: null,
          attributeValueList: [],
        },
      ],
      truncated: false,
    });
    expect(faltando).toEqual(['#77']);
  });
});

/* -------------------------------------------------------------------------- */
/*     (8b) atributos — o decodificador e o validador COMPARTILHADOS (#1911)   */
/* -------------------------------------------------------------------------- */

describe('atributosParaPublicar — o módulo compartilhado de @delfrance/schemas (#1911, D9, P6)', () => {
  function infoAtributo(over: Partial<AtributoInfoDto> = {}): AtributoInfoDto {
    return {
      inputType: 2,
      inputValidationType: 2,
      formatType: 1,
      dateFormatType: null,
      attributeUnitList: null,
      maxValueCount: null,
      introduction: null,
      isOem: false,
      supportSearchValue: false,
      ...over,
    };
  }

  function noDaArvore(
    attributeId: number,
    name: string,
    over: Partial<AtributoDto> = {},
  ): AtributoDto {
    return {
      attributeId,
      mandatory: false,
      name,
      attributeInfo: infoAtributo(),
      attributeValueList: [],
      ...over,
    };
  }

  function valorDaArvore(
    valueId: number,
    name: string,
    filhos: AtributoDto[] = [],
  ): AtributoValorDto {
    return { valueId, name, valueUnit: null, childAttributeList: filhos };
  }

  /** guide 209 §2.5's own shape: a VALUE of the parent carries the child it unlocks. */
  const FILHO_HALTER = noDaArvore(200, 'Tipo de halter', { mandatory: true });
  const FILHO_BARRA = noDaArvore(300, 'Tipo de barra', { mandatory: true });
  const TIPO_DE_PESO = noDaArvore(100, 'Tipo de peso', {
    mandatory: true,
    attributeInfo: infoAtributo({ inputType: 1 }),
    attributeValueList: [
      valorDaArvore(1, 'Halteres', [FILHO_HALTER]),
      valorDaArvore(2, 'Barras', [FILHO_BARRA]),
    ],
  });
  const GENERO = noDaArvore(101, 'Gênero', { mandatory: true });
  const ARVORE_PESO: AtributosProjetados = { atributos: [TIPO_DE_PESO, GENERO], truncated: false };
  const MENSAGEM = 'atributos obrigatórios da categoria sem valor: ';

  function recusasDeAtributo(montado: { readonly problemas: readonly ProblemaPublicacao[] }) {
    return montado.problemas.filter(
      (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.atributoObrigatorio,
    );
  }

  /* ------------------------- Q1: the legacy value ------------------------- */

  it('⚠️ Q1 (Lucas, Round 3) PAR: o valor legado SEM value_id é ENVIADO como personalizado {value_id: 0, …}', () => {
    const { lista } = atributosParaPublicar(
      [
        { attribute_id: 100, attribute_value_list: [{ original_value_name: 'Algodão' }] },
        {
          attribute_id: 101,
          attribute_value_list: [
            { value_id: null, original_value_name: ' Linho ', value_unit: 'g' },
          ],
        },
      ],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([
      {
        attribute_id: 100,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Algodão' }],
      },
      {
        attribute_id: 101,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Linho', value_unit: 'g' }],
      },
    ]);
  });

  it('⚠️ Q1 NEAR-MISS: o legado com nome em branco, vazio, nulo ou ausente é DESCARTADO — não há o que enviar', () => {
    const { lista } = atributosParaPublicar(
      [
        { attribute_id: 100, attribute_value_list: [{ original_value_name: '  ' }] },
        { attribute_id: 101, attribute_value_list: [{ original_value_name: '' }] },
        {
          attribute_id: 102,
          attribute_value_list: [{ value_id: null, original_value_name: null }],
        },
        { attribute_id: 103, attribute_value_list: [{ value_unit: 'g' }] },
      ],
      SEM_ATRIBUTOS,
    );
    expect(lista).toEqual([]);
  });

  it('⚠️ Q1 nos DOIS corpos: o valor legado satisfaz o obrigatório e sai em add_item E update_item', () => {
    const material: AtributosProjetados = {
      atributos: [atributoObrigatorio(100, 'Material')],
      truncated: false,
    };
    const legado = [
      { attribute_id: 100, attribute_value_list: [{ original_value_name: 'Algodão' }] },
    ];
    const montado = montarAnuncio(
      args({ link: link({ attributes: legado }), atributos: material, ehAtualizacao: true }),
    );
    const esperado = [
      {
        attribute_id: 100,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Algodão' }],
      },
    ];
    expect(recusasDeAtributo(montado)).toEqual([]);
    expect(montado.criar.attribute_list).toEqual(esperado);
    expect(montado.atualizar?.attribute_list).toEqual(esperado);
  });

  it('⚠️ Q1 NEAR-MISS nos corpos: o legado com nome em branco NÃO sai e o obrigatório volta a faltar', () => {
    const material: AtributosProjetados = {
      atributos: [atributoObrigatorio(100, 'Material')],
      truncated: false,
    };
    const montado = montarAnuncio(
      args({
        link: link({
          attributes: [{ attribute_id: 100, attribute_value_list: [{ original_value_name: ' ' }] }],
        }),
        atributos: material,
        ehAtualizacao: true,
      }),
    );
    expect(recusasDeAtributo(montado).map((p) => p.mensagem)).toEqual([`${MENSAGEM}Material`]);
    expect('attribute_list' in montado.criar).toBe(false);
    expect('attribute_list' in (montado.atualizar ?? {})).toBe(false);
  });

  /* --------------------- B1: the mandatory CHILD ------------------------- */

  it('⚠️ B1 PAR: um filho obrigatório sob o valor ESCOLHIDO falta — nomeado "<filho> (em <pai>: <valor>)", na ordem da árvore', () => {
    const { faltando } = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [{ value_id: 1 }] }],
      ARVORE_PESO,
    );
    expect(faltando).toEqual(['Tipo de halter (em Tipo de peso: Halteres)', 'Gênero']);
  });

  it('⚠️ B1 NEAR-MISS: o filho de um valor NÃO escolhido é invisível — nunca falta', () => {
    const { faltando } = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [{ value_id: 2 }] }],
      ARVORE_PESO,
    );
    // Barras is chosen, so ITS child is the one missing — and Halteres' never is.
    expect(faltando).toEqual(['Tipo de barra (em Tipo de peso: Barras)', 'Gênero']);
    expect(faltando.join(' ')).not.toContain('Tipo de halter');
  });

  it('B1 NEAR-MISS: com o pai SEM valor só as raízes faltam — exatamente o que faltava antes do #1911', () => {
    expect(atributosParaPublicar(null, ARVORE_PESO).faltando).toEqual(['Tipo de peso', 'Gênero']);
    // A custom value (value_id 0) on the parent unlocks nothing: the children stay invisible.
    expect(
      atributosParaPublicar(
        [{ attribute_id: 100, attribute_value_list: [{ value_id: 0, original_value_name: 'X' }] }],
        ARVORE_PESO,
      ).faltando,
    ).toEqual(['Gênero']);
  });

  it('B1 PAR: o filho preenchido sob o valor escolhido não falta — e nada recusa', () => {
    const { faltando } = atributosParaPublicar(
      [
        { attribute_id: 100, attribute_value_list: [{ value_id: 1 }] },
        {
          attribute_id: 200,
          attribute_value_list: [{ value_id: 0, original_value_name: 'Sextavado' }],
        },
        {
          attribute_id: 101,
          attribute_value_list: [{ value_id: 0, original_value_name: 'Unissex' }],
        },
      ],
      ARVORE_PESO,
    );
    expect(faltando).toEqual([]);
  });

  it('B1 em montarAnuncio: UM problema em attribute_list, a mensagem nomeia o filho e o pai', () => {
    const montado = montarAnuncio(
      args({
        link: link({
          attributes: [{ attribute_id: 100, attribute_value_list: [{ value_id: 1 }] }],
        }),
        atributos: ARVORE_PESO,
      }),
    );
    expect(recusasDeAtributo(montado)).toEqual([
      {
        campo: 'attribute_list',
        motivo: MOTIVO_PUBLICACAO_BLOQUEADA.atributoObrigatorio,
        mensagem: `${MENSAGEM}Tipo de halter (em Tipo de peso: Halteres), Gênero`,
      },
    ]);
  });

  it('NEAR-MISS: um obrigatório cuja entrada guardada não tem NENHUM valor utilizável continua faltando', () => {
    const material: AtributosProjetados = {
      atributos: [atributoObrigatorio(100, 'Material')],
      truncated: false,
    };
    const semValor = atributosParaPublicar(
      [
        {
          attribute_id: 100,
          attribute_value_list: [
            { value_id: 0, original_value_name: '  ' },
            { value_id: '55' },
            null,
          ],
        },
      ],
      material,
    );
    expect(semValor).toEqual({ lista: [], faltando: ['Material'] });
    // PAR: one usable value in the same entry and it is present.
    const comValor = atributosParaPublicar(
      [{ attribute_id: 100, attribute_value_list: [{ value_id: '55' }, { value_id: 55 }] }],
      material,
    );
    expect(comValor).toEqual({
      lista: [{ attribute_id: 100, attribute_value_list: [{ value_id: 55 }] }],
      faltando: [],
    });
  });

  /* ------------- the publisher acts on obrigatorio-ausente ONLY ----------- */

  it('⚠️ os OUTROS tipos do validador (editor) NÃO recusam a publicação — chegam à Shopee, que os nomeia', () => {
    const arvore: AtributosProjetados = {
      atributos: [
        TIPO_DE_PESO,
        noDaArvore(500, 'Cor', {
          attributeInfo: infoAtributo({ inputType: 1 }),
          attributeValueList: [valorDaArvore(51, 'Azul')],
        }),
        noDaArvore(501, 'Estampa', {
          attributeInfo: infoAtributo({ inputType: 1 }),
          attributeValueList: [valorDaArvore(61, 'Lisa')],
        }),
        noDaArvore(502, 'Gola', {
          attributeInfo: infoAtributo({ inputType: 1 }),
          attributeValueList: [valorDaArvore(71, 'Redonda'), valorDaArvore(72, 'V')],
        }),
        noDaArvore(503, 'Comprimento', {
          attributeInfo: infoAtributo({ inputType: 3, formatType: 2, attributeUnitList: ['cm'] }),
        }),
        noDaArvore(504, 'Quantidade', {
          attributeInfo: infoAtributo({ inputType: 3, inputValidationType: 1 }),
        }),
        noDaArvore(505, 'Fabricação', {
          attributeInfo: infoAtributo({ inputType: 3, inputValidationType: 4, dateFormatType: 1 }),
        }),
      ],
      truncated: false,
    };
    const guardado = [
      { attribute_id: 100, attribute_value_list: [{ value_id: 1 }] },
      {
        attribute_id: 200,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Sextavado' }],
      },
      // filho-sem-pai: the child of the UNCHOSEN value (Barras).
      {
        attribute_id: 300,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Olímpica' }],
      },
      // personalizado-nao-permitido: a custom value on a list-only attribute.
      {
        attribute_id: 500,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Turquesa' }],
      },
      // valor-fora-da-lista
      { attribute_id: 501, attribute_value_list: [{ value_id: 999 }] },
      // valores-demais: two values on a single-select.
      { attribute_id: 502, attribute_value_list: [{ value_id: 71 }, { value_id: 72 }] },
      // unidade-invalida: EXACT match, 'CM' ≠ 'cm'.
      {
        attribute_id: 503,
        attribute_value_list: [{ value_id: 0, original_value_name: '30', value_unit: 'CM' }],
      },
      // tipo-de-valor: not an integer.
      { attribute_id: 504, attribute_value_list: [{ value_id: 0, original_value_name: 'abc' }] },
      // data-em-formato-de-leitura — refused by nobody; SENT converted (the date block below).
      {
        attribute_id: 505,
        attribute_value_list: [{ value_id: 0, original_value_name: '06/2021' }],
      },
      // fora-da-categoria
      { attribute_id: 9999, attribute_value_list: [{ value_id: 7 }] },
    ];
    // Not vacuous: the SAME validator does find every editor-only kind here.
    const achados = validarAtributosShopee(
      arvore,
      lerAtributosArmazenadosShopee(guardado).atributos,
    );
    expect(new Set(achados.map((p) => p.tipo))).toEqual(
      new Set([
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.filhoSemPai,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.personalizadoNaoPermitido,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.valorForaDaLista,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.valoresDemais,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.unidadeInvalida,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.tipoDeValor,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.dataEmFormatoDeLeitura,
        TIPO_PROBLEMA_ATRIBUTO_SHOPEE.foraDaCategoria,
      ]),
    );
    const { lista, faltando } = atributosParaPublicar(guardado, arvore);
    expect(faltando).toEqual([]);
    // Everything stored is SENT, in stored order — the orphan and the other category's included.
    expect(lista.map((a) => a.attribute_id)).toEqual([
      100, 200, 300, 500, 501, 502, 503, 504, 505, 9999,
    ]);
    const montado = montarAnuncio(
      args({ link: link({ attributes: guardado }), atributos: arvore }),
    );
    expect(montado.problemas).toEqual([]);
  });

  it('⚠️ obrigatorio-requer-busca é uma linha A MAIS: o atributo falta UMA vez, nunca duas', () => {
    const arvore: AtributosProjetados = {
      atributos: [
        noDaArvore(600, 'Marca registrada', {
          mandatory: true,
          attributeInfo: infoAtributo({ inputType: 1, supportSearchValue: true }),
        }),
      ],
      truncated: false,
    };
    // Not vacuous: the validator answers BOTH rows for it.
    expect(validarAtributosShopee(arvore, []).map((p) => p.tipo)).toEqual([
      TIPO_PROBLEMA_ATRIBUTO_SHOPEE.obrigatorioAusente,
      TIPO_PROBLEMA_ATRIBUTO_SHOPEE.obrigatorioRequerBusca,
    ]);
    expect(atributosParaPublicar(null, arvore).faltando).toEqual(['Marca registrada']);
    const montado = montarAnuncio(args({ atributos: arvore }));
    expect(recusasDeAtributo(montado).map((p) => p.mensagem)).toEqual([
      `${MENSAGEM}Marca registrada`,
    ]);
  });

  /* ------------------------------ what is SENT ---------------------------- */

  it('⚠️ PAR/NEAR-MISS: o publicador envia o que está GUARDADO — só `atributosParaGravarShopee` (o salvar do EDITOR, P13, antes de postar) descarta o órfão; a rota do rascunho grava o que recebe', () => {
    const arvore: AtributosProjetados = { atributos: [TIPO_DE_PESO], truncated: false };
    const guardado = [
      { attribute_id: 100, attribute_value_list: [{ value_id: 1 }] },
      {
        attribute_id: 300,
        attribute_value_list: [{ value_id: 0, original_value_name: 'Olímpica' }],
      },
      { attribute_id: 9999, attribute_value_list: [{ value_id: 7 }] },
    ];
    expect(atributosParaPublicar(guardado, arvore).lista.map((a) => a.attribute_id)).toEqual([
      100, 300, 9999,
    ]);
    expect(
      atributosParaGravarShopee(arvore, lerAtributosArmazenadosShopee(guardado).atributos).map(
        (a) => a.attribute_id,
      ),
    ).toEqual([100]);
  });

  describe('⚠️ uma DATA na forma de LEITURA sai na forma de ESCRITA (guide 209 §2.3; a hora do dia espera as capturas, Q-DB2)', () => {
    const ARVORE_DATAS: AtributosProjetados = {
      atributos: [
        noDaArvore(505, 'Fabricação', {
          attributeInfo: infoAtributo({ inputType: 3, inputValidationType: 4, dateFormatType: 1 }),
        }),
        noDaArvore(506, 'Validade', {
          attributeInfo: infoAtributo({ inputType: 3, inputValidationType: 4, dateFormatType: 0 }),
        }),
        // The default info: inputValidationType 2 — NOT a date.
        noDaArvore(507, 'Coleção'),
      ],
      truncated: false,
    };

    function personalizado(attributeId: number, nome: string) {
      return {
        attribute_id: attributeId,
        attribute_value_list: [{ value_id: 0, original_value_name: nome }],
      };
    }

    it('PAR: "06/2021" (só mês) e "30/06/2021" saem como o timestamp da convenção ÚNICA de @delfrance/schemas — em add_item E update_item', () => {
      const guardado = [personalizado(505, '06/2021'), personalizado(506, '30/06/2021')];
      const { lista, faltando } = atributosParaPublicar(guardado, ARVORE_DATAS);
      const esperado = [
        personalizado(505, timestampDeDataShopee({ ano: 2021, mes: 6, dia: null }) ?? 'x'),
        personalizado(506, timestampDeDataShopee({ ano: 2021, mes: 6, dia: 30 }) ?? 'x'),
      ];
      expect(lista).toEqual(esperado);
      expect(lista[0]?.attribute_value_list?.[0]?.original_value_name).toBe('1622548800');
      expect(faltando).toEqual([]);

      const montado = montarAnuncio(
        args({
          link: link({ attributes: guardado }),
          atributos: ARVORE_DATAS,
          ehAtualizacao: true,
        }),
      );
      expect(montado.problemas).toEqual([]);
      expect(montado.criar.attribute_list).toEqual(esperado);
      expect(montado.atualizar?.attribute_list).toEqual(esperado);
    });

    it('⛔ QUASE-PAR: o MESMO "06/2021" num atributo que NÃO é data (inputValidationType 2) ou que a árvore não tem sai como guardado', () => {
      const guardado = [personalizado(507, '06/2021'), personalizado(9999, '06/2021')];
      expect(atributosParaPublicar(guardado, ARVORE_DATAS).lista).toEqual(guardado);
    });

    it('⛔ QUASE-PAR: um TIMESTAMP guardado nunca é re-codificado — nem o que não cai às 12:00 UTC', () => {
      // 00:00 UTC of 2021-06-01 (day node) and 12:00 UTC of 2021-06-17 (month-only node):
      // re-encoding either answers 1622548800, so keeping them is a decision a mutant breaks.
      const guardado = [personalizado(506, '1622505600'), personalizado(505, '1623931200')];
      expect(atributosParaPublicar(guardado, ARVORE_DATAS).lista).toEqual(guardado);
    });

    it('⛔ QUASE-PAR: "31/06/2021" (não é data real) sai como guardado — o editor o nomeia tipo-de-valor, a Shopee o recusa pelo nome', () => {
      const guardado = [personalizado(506, '31/06/2021')];
      expect(atributosParaPublicar(guardado, ARVORE_DATAS).lista).toEqual(guardado);
    });
  });

  it('a forma de LEITURA (importação, verbatim) sai no corpo na forma de REQUISIÇÃO', () => {
    const lidoDaImportacao = [
      {
        attribute_id: 100,
        original_attribute_name: 'Material',
        is_mandatory: true,
        attribute_value_list: [
          { value_id: 55, original_value_name: 'Algodão', value_unit: null },
          { value_id: 0, original_value_name: ' Linho ', value_unit: null },
        ],
      },
    ];
    const montado = montarAnuncio(args({ link: link({ attributes: lidoDaImportacao }) }));
    expect(montado.criar.attribute_list).toEqual([
      {
        attribute_id: 100,
        attribute_value_list: [{ value_id: 55 }, { value_id: 0, original_value_name: 'Linho' }],
      },
    ]);
  });

  it('a lista É a do decodificador compartilhado — byte a byte, na ORDEM guardada, sobre um corpus hostil', () => {
    // Stored order is deliberately NOT ascending by id: the list keeps it, never sorts.
    const corpus: unknown[] = [
      { attribute_id: 6, attribute_value_list: [{ value_id: 9, original_value_name: 'Lido' }] },
      { attribute_id: 1, attribute_value_list: [{ value_id: 5, value_unit: ' kg ' }] },
      { attribute_id: 1, attribute_value_list: [{ value_id: 6 }] },
      { attribute_id: 2, attribute_value_list: [] },
      { attribute_id: 2, attribute_value_list: [{ value_id: 0, original_value_name: 'B' }] },
      { attribute_id: '3', attribute_value_list: [{ value_id: 1 }] },
      { attribute_id: 4, attribute_value_list: [{ value_id: -1 }, { value_id: 1.5 }, 'x'] },
      { attribute_id: 5, attribute_value_list: [{ original_value_name: 'Legado' }] },
      'lixo',
      null,
      [],
    ];
    expect(atributosParaPublicar(corpus, SEM_ATRIBUTOS).lista).toEqual(
      atributosParaRequisicaoShopee(lerAtributosArmazenadosShopee(corpus).atributos),
    );
    expect(atributosParaPublicar(corpus, SEM_ATRIBUTOS).lista).toEqual([
      { attribute_id: 6, attribute_value_list: [{ value_id: 9 }] },
      { attribute_id: 1, attribute_value_list: [{ value_id: 5, value_unit: 'kg' }] },
      // An element with no usable value never claims its id: the LATER one for 2 is sent.
      { attribute_id: 2, attribute_value_list: [{ value_id: 0, original_value_name: 'B' }] },
      { attribute_id: 5, attribute_value_list: [{ value_id: 0, original_value_name: 'Legado' }] },
    ]);
  });

  it('#1369: montagemAnuncio.ts não decodifica, não valida nem converte atributo por conta própria — compõe o módulo compartilhado', () => {
    const fonte = readFileSync(fileURLToPath(new URL('./montagemAnuncio.ts', import.meta.url)), {
      encoding: 'utf8',
    });
    expect(fonte).toContain('lerAtributosArmazenadosShopee(');
    expect(fonte).toContain('atributosParaEnvioShopee(');
    expect(fonte).toContain('validarAtributosShopee(');
    // The date's write form is the shared module's ONE convention, never re-derived here.
    expect(fonte).not.toMatch(/timestampDeDataShopee\(|lerDataDeAtributoShopee\(|Date\.UTC\(/);
    expect(fonte).not.toMatch(/function lerValorArmazenado\b/);
    // Reading a stored VALUE's keys here is a second decoder in the making.
    expect(fonte).not.toMatch(/\.(value_id|original_value_name|value_unit)\b/);
    // Q1 is answered SEND: a publish-time filter of the legacy row would have to name its origem.
    expect(fonte).not.toMatch(/ORIGEM_VALOR_ATRIBUTO_SHOPEE|legado-sem-value-id/);
  });
});

/* -------------------------------------------------------------------------- */
/*                                (9) brand                                    */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — brand', () => {
  it('brand_id 0 sai como No Brand, sem leitura nenhuma e sem problema', () => {
    const montado = montarAnuncio(args({ marca: { brandId: 0, nome: null } }));
    expect(montado.criar.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
    expect(motivos(montado.problemas)).not.toContain('marca-sem-nome');
  });

  it('brand_id não-zero sem nome: problema no CREATE, brand OMITIDO no UPDATE', () => {
    const criar = montarAnuncio(args({ marca: { brandId: 1234, nome: null } }));
    expect(motivos(criar.problemas)).toContain('marca-sem-nome');
    expect('brand' in criar.criar).toBe(false);

    const atualizar = montarAnuncio(
      args({ marca: { brandId: 1234, nome: null }, link: link(), ehAtualizacao: true }),
    );
    expect(motivos(atualizar.problemas)).not.toContain('marca-sem-nome');
    expect('brand' in (atualizar.atualizar ?? {})).toBe(false);
  });

  it('o brand_id armazenado no link vence o resolvido pela cascata', () => {
    const montado = montarAnuncio(
      args({ link: link({ brand_id: 0 }), marca: { brandId: 1234, nome: 'Delfrance' } }),
    );
    expect(montado.criar.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
  });
});

/* -------------------------------------------------------------------------- */
/*                 (9b) marca-nao-escolhida (#1911, P3, D10)                   */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — marca-nao-escolhida: a marca do RASCUNHO é uma escolha', () => {
  /** Um RASCUNHO como `linkListagemLido` o projeta, marca NUNCA escolhida. */
  const RASCUNHO_SEM_MARCA = link({
    item_id: null,
    estadoAnuncio: null,
    kitNativo: null,
    brand_id: null,
    ehRascunho: true,
    marcaNaoEscolhida: true,
  });
  /** O que a cascata de `publicarAnuncio.ts` responde para ele: `link.brand_id ?? 0`. */
  const MARCA_DA_CASCATA_SEM_ESCOLHA = { brandId: 0, nome: null } as const;

  it('⚠️ PAR: rascunho sem marca escolhida ⇒ recusa no campo brand, SEM bloco brand e sem marca-sem-nome', () => {
    const montado = montarAnuncio(
      args({ link: RASCUNHO_SEM_MARCA, marca: MARCA_DA_CASCATA_SEM_ESCOLHA }),
    );
    const recusas = montado.problemas.filter(
      (p) => p.motivo === MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida,
    );
    expect(recusas).toHaveLength(1);
    expect(recusas[0]?.campo).toBe('brand');
    expect(recusas[0]?.mensagem).toContain('Sem marca');
    // ⚠️ Nunca o `{0, 'No Brand'}` que a cascata daria: "não escolhida" NÃO é
    // "Sem marca" — o ERP não escolhe pela operadora.
    expect('brand' in montado.criar).toBe(false);
    expect(motivos(montado.problemas)).not.toContain('marca-sem-nome');
    // Um rascunho não tem item_id: só existe o corpo de criação.
    expect(montado.atualizar).toBeNull();
  });

  it('⚠️ PAR: a recusa vale mesmo se a cascata tiver resolvido um id e um nome — quem decide é o sinal', () => {
    const montado = montarAnuncio(
      args({ link: RASCUNHO_SEM_MARCA, marca: { brandId: 1234, nome: 'Delfrance' } }),
    );
    expect(motivos(montado.problemas)).toContain('marca-nao-escolhida');
    expect('brand' in montado.criar).toBe(false);
  });

  it('o sinal SOZINHO decide — não é uma recusa só-de-create (um rascunho nunca chega ao update)', () => {
    // O docblock do módulo diz por que ela não entra nas cinco só-de-create:
    // sem `item_id` não há corpo de update. Se um chamador marcasse
    // `ehAtualizacao` num rascunho, a recusa continua — nunca "No Brand".
    const montado = montarAnuncio(
      args({ link: RASCUNHO_SEM_MARCA, marca: MARCA_DA_CASCATA_SEM_ESCOLHA, ehAtualizacao: true }),
    );
    expect(motivos(montado.problemas)).toContain('marca-nao-escolhida');
  });

  it('⛔ QUASE-PAR: rascunho com «Sem marca» ESCOLHIDA (brand_id 0) ⇒ {0, No Brand}, sem recusa', () => {
    const montado = montarAnuncio(
      args({
        link: link({ ...RASCUNHO_SEM_MARCA, brand_id: 0, marcaNaoEscolhida: false }),
        marca: { brandId: 0, nome: null },
      }),
    );
    expect(montado.criar.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
    expect(motivos(montado.problemas)).not.toContain('marca-nao-escolhida');
    expect(montado.problemas).toEqual([]);
  });

  it('⛔ QUASE-PAR: rascunho com uma marca ESCOLHIDA (o par id + nome) ⇒ essa marca, sem recusa', () => {
    const montado = montarAnuncio(
      args({
        link: link({ ...RASCUNHO_SEM_MARCA, brand_id: 77, marcaNaoEscolhida: false }),
        marca: { brandId: 77, nome: 'Marca A' },
      }),
    );
    expect(montado.criar.brand).toEqual({ brand_id: 77, original_brand_name: 'Marca A' });
    expect(motivos(montado.problemas)).not.toContain('marca-nao-escolhida');
  });

  it('⛔ QUASE-PAR: um vínculo IMPORTADO com brand_id null (update) NÃO recusa — D10 não toca anúncio vivo', () => {
    const montado = montarAnuncio(
      args({
        link: link({ brand_id: null }),
        marca: MARCA_DA_CASCATA_SEM_ESCOLHA,
        ehAtualizacao: true,
      }),
    );
    expect(motivos(montado.problemas)).not.toContain('marca-nao-escolhida');
    expect(montado.problemas).toEqual([]);
    expect(montado.atualizar?.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
  });

  it('⛔ QUASE-PAR: um vínculo CORROMPIDO (item_id 0 dobrado para null, brand_id null) num CREATE NÃO recusa — o sinal vem do documento cru, nunca do item_id projetado', () => {
    const montado = montarAnuncio(
      args({
        link: link({ item_id: null, brand_id: null, ehRascunho: false, marcaNaoEscolhida: false }),
        marca: MARCA_DA_CASCATA_SEM_ESCOLHA,
      }),
    );
    expect(motivos(montado.problemas)).not.toContain('marca-nao-escolhida');
    expect(montado.criar.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
  });

  it('⛔ QUASE-PAR: SEM vínculo (a primeira publicação do CLI) ⇒ {0, No Brand}, o `?? 0` de hoje', () => {
    const montado = montarAnuncio(args({ link: null, marca: MARCA_DA_CASCATA_SEM_ESCOLHA }));
    expect(montado.criar.brand).toEqual({ brand_id: 0, original_brand_name: 'No Brand' });
    expect(motivos(montado.problemas)).not.toContain('marca-nao-escolhida');
  });

  it('⚠️ o SINAL decide, nunca a projeção: marcaNaoEscolhida true recusa mesmo com um brand_id projetado', () => {
    // Inalcançável pelo construtor (o predicado só diz "não escolhida" com o
    // `brand_id` cru null/ausente), e é por isso que pina o contrato: a montagem
    // não re-deriva a decisão de `ehRascunho` + `brand_id` — que já vêm DOBRADOS.
    const montado = montarAnuncio(
      args({
        link: link({ ...RASCUNHO_SEM_MARCA, brand_id: 77 }),
        marca: { brandId: 77, nome: 'Marca A' },
      }),
    );
    expect(motivos(montado.problemas)).toContain('marca-nao-escolhida');
    expect('brand' in montado.criar).toBe(false);
  });

  it('⚠️ a montagem LÊ o sinal da projeção e nunca chama o predicado do documento cru (#1369)', () => {
    const pasta = fileURLToPath(new URL('.', import.meta.url));
    const mapeador = readFileSync(`${pasta}montagemAnuncio.ts`, { encoding: 'utf8' });
    // Ela não tem o documento cru: o `item_id` e o `brand_id` dela são dobrados.
    expect(mapeador).toContain('link?.marcaNaoEscolhida === true');
    expect(mapeador).not.toContain('rascunhoSemMarcaShopee(');
    expect(mapeador).not.toContain('ehRascunhoShopee(');
    expect(mapeador).not.toMatch(/ehRascunho === true && link\.brand_id/);
  });

  it('⚠️ o ÚNICO construtor da projeção preenche o sinal com rascunhoSemMarcaShopee — nunca uma segunda grafia (#1369)', () => {
    const pasta = fileURLToPath(new URL('.', import.meta.url));
    const publicador = readFileSync(`${pasta}publicarAnuncio.ts`, { encoding: 'utf8' });
    // O predicado compartilhado de `@delfrance/schemas`, o mesmo que a
    // pendência da web chama.
    expect(publicador).toContain('marcaNaoEscolhida');
    expect(publicador).toContain('rascunhoSemMarcaShopee(');
    expect(publicador).not.toContain('function rascunhoSemMarcaShopee');
  });
});

/* -------------------------------------------------------------------------- */
/*                             (10) tax_info                                   */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — tax_info', () => {
  it('tax_info omitido não apaga o bloco no update: a CHAVE está ausente, nunca null', () => {
    const montado = montarAnuncio(
      args({
        taxInfo: { taxInfo: null, omitido: 'sem-imposto' },
        link: link(),
        ehAtualizacao: true,
      }),
    );
    expect('tax_info' in montado.criar).toBe(false);
    expect('tax_info' in (montado.atualizar ?? {})).toBe(false);
  });

  it('um taxInfo ausente por completo também não põe a chave', () => {
    const montado = montarAnuncio(args({ taxInfo: null }));
    expect('tax_info' in montado.criar).toBe(false);
  });

  it('o bloco de dez membros vai INTEIRO nos dois corpos quando existe', () => {
    const bloco = {
      ncm: '61091000',
      cest: '2806400',
      origin: '0',
      csosn: '102',
      pis: '1.65',
      cofins: '7.60',
      pis_cofins_cst: '01',
      same_state_cfop: '5102',
      diff_state_cfop: '6102',
      measure_unit: 'UN',
    };
    const montado = montarAnuncio(
      args({ taxInfo: { taxInfo: bloco, omitido: null }, link: link(), ehAtualizacao: true }),
    );
    expect(montado.criar.tax_info).toEqual(bloco);
    expect(montado.atualizar?.tax_info).toEqual(bloco);
  });
});

/* -------------------------------------------------------------------------- */
/*                   (11) nome/descrição: o link vence, em branco = ausente     */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — o que o link armazenado decide', () => {
  it('item_name e description do link vencem os do produto', () => {
    const montado = montarAnuncio(
      args({
        link: link({ item_name: 'Camiseta Premium Algodão Pima', description: 'A'.repeat(40) }),
      }),
    );
    expect(montado.criar.item_name).toBe('Camiseta Premium Algodão Pima');
    expect(montado.criar.description).toBe('A'.repeat(40));
  });

  it('⚠️ PAR: um item_name em branco, só com espaços ou null COLAPSAM em ausente', () => {
    for (const armazenado of [null, '', '   ', '\t\n']) {
      const montado = montarAnuncio(args({ link: link({ item_name: armazenado }) }));
      expect(montado.criar.item_name).toBe(PRODUTO.nome);
    }
  });

  it('⚠️ NEAR-MISS: espaços em volta são aparados, mas o CASE nunca é dobrado', () => {
    const montado = montarAnuncio(args({ link: link({ item_name: '  CAMISETA BÁSICA  ' }) }));
    expect(montado.criar.item_name).toBe('CAMISETA BÁSICA');
    expect(montado.criar.item_name).not.toBe('camiseta básica');
  });

  it('item_name fora da faixa vira problema — nunca truncado', () => {
    const longo = 'x'.repeat(200);
    const montado = montarAnuncio(args({ produto: produto({ nome: longo }) }));
    expect(motivos(montado.problemas)).toContain('nome-fora-da-faixa');
    expect(montado.criar.item_name).toBe(longo);
  });

  it('o category_id do link vence o categoryId do corpo da rota', () => {
    const montado = montarAnuncio(args({ link: link({ category_id: 999 }), categoryId: 111 }));
    expect(montado.criar.category_id).toBe(999);
  });

  it('⚠️ NEAR-MISS: um outerRef inteiro como tabelaNormalId não resolve preço nenhum', () => {
    const montado = montarAnuncio(
      args({ tabelaNormalId: `documents/listaDePrecos/${TABELA_NORMAL}` }),
    );
    expect(motivos(montado.problemas)).toContain('sem-preco');
    expect(montado.criar.original_price).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/*                              (12) imagens                                   */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — image_id_list', () => {
  it('a lista é limitada pelo menor entre SHOPEE_ITEM_IMAGE_MAX e a banda da categoria', () => {
    const doze = Array.from({ length: 12 }, (_v, i) => `img-${String(i)}`);
    const pelaBanda = montarAnuncio(
      args({ imagens: doze, limites: limites({ itemImageCountLimit: { min: 1, max: 4 } }) }),
    );
    expect(pelaBanda.criar.image.image_id_list).toEqual(doze.slice(0, 4));

    const pelaConstante = montarAnuncio(
      args({ imagens: doze, limites: limites({ itemImageCountLimit: null }) }),
    );
    expect(pelaConstante.criar.image.image_id_list).toHaveLength(SHOPEE_ITEM_IMAGE_MAX);
  });

  it('a ORDEM de entrada é preservada — a Shopee renderiza posicionalmente', () => {
    const montado = montarAnuncio(args({ imagens: ['c', 'a', 'b'] }));
    expect(montado.criar.image.image_id_list).toEqual(['c', 'a', 'b']);
  });
});

/* -------------------------------------------------------------------------- */
/*    (13) o preço do item passa por precoDaTabela — passo 13 (#1521), M16     */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — o preço do item é lido por precoDaTabela', () => {
  // O leitor da tabela é UM, compartilhado com o envio de preço do passo 13 e
  // com o Mercado Livre: `roundReais` ao centavo e positividade DEPOIS do
  // arredondamento. O passo 11 mandava o valor armazenado cru.
  it('PAR: 10.567 na tabela normal sai 10.57 no original_price do add_item', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ precos: { [TABELA_NORMAL]: { valor: 10.567 } } }) }),
    );
    expect(montado.problemas).toEqual([]);
    expect(montado.criar.original_price).toBe(10.57);
  });

  it('⚠️ NEAR-MISS: 10.5 já está no centavo e sai 10.5 — intacto, nunca 10.50 virando outra coisa', () => {
    const montado = montarAnuncio(
      args({ produto: produto({ precos: { [TABELA_NORMAL]: { valor: 10.5 } } }) }),
    );
    expect(montado.criar.original_price).toBe(10.5);
  });

  it('⚠️ 0.004 agora é sem-preco — a positividade é checada DEPOIS do arredondamento (antes ia ao fio como 0.004)', () => {
    // Sem faixa de preço na categoria, nada mais recusaria: é o leitor que diz
    // "não há preço".
    const montado = montarAnuncio(
      args({
        produto: produto({ precos: { [TABELA_NORMAL]: { valor: 0.004 } } }),
        limites: limites({ priceLimit: null }),
      }),
    );
    expect(motivos(montado.problemas)).toContain('sem-preco');
    expect(montado.criar.original_price).toBe(0);
  });

  it('⚠️ NEAR-MISS: 0.005 arredonda para 0.01, que É um preço — publica sem recusa', () => {
    const montado = montarAnuncio(
      args({
        produto: produto({ precos: { [TABELA_NORMAL]: { valor: 0.005 } } }),
        limites: limites({ priceLimit: null }),
      }),
    );
    expect(motivos(montado.problemas)).not.toContain('sem-preco');
    expect(montado.criar.original_price).toBe(0.01);
  });
});

/* -------------------------------------------------------------------------- */
/*            (14) size_chart_info — passo 18 (#1526), §2.7 + A.1              */
/* -------------------------------------------------------------------------- */

describe('montarAnuncio — size_chart_info (passo 18)', () => {
  const CONTA = 'int-1';
  /** Shopee's own doc-sample template id — never a real shop's. */
  const MODELO = 700_024_641;
  const OUTRA_CATEGORIA = CATEGORIA_FOLHA + 1;
  const IMAGEM = 'img-tabela-1';
  const FOTO: Foto = fotoSchema.parse({ arquivoOuterRef: 'documents/arquivos/arq-tabela-1' });

  /**
   * The tabela as `lerTabelaMedidasDoProduto` hands it over — THIS conta's list
   * through the REAL schemas read slice (a round trip, never a hand-built
   * `linhas`), plus the first photo.
   */
  function lida(campo: unknown, primeiraFoto: Foto | null = null): LeituraTabelaDeMedidasShopee {
    return {
      tipo: 'lida',
      tabMediId: 'tab-1',
      leitura: lerEntradasShopeeDaConta(campo, CONTA),
      primeiraFoto,
    };
  }

  function entrada(categoryId: number, sizeChartId: number, name = 'Camisetas') {
    return { categoryId, size_chart_id: sizeChartId, name };
  }

  /** A republish: the stored link (category {@link CATEGORIA_FOLHA}) and an update body. */
  function republicar(over: Partial<ArgsMontarAnuncio> = {}) {
    return montarAnuncio(args({ link: link(), ehAtualizacao: true, ...over }));
  }

  it('PAR: uma entrada para a categoria ⇒ create E update levam { size_chart_id } — um NÚMERO JSON (M69)', () => {
    const montado = republicar({
      tabelaDeMedidas: lida({ [CONTA]: [entrada(CATEGORIA_FOLHA, MODELO)] }),
    });

    expect(montado.problemas).toEqual([]);
    expect(montado.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(montado.atualizar?.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(JSON.stringify(montado.atualizar)).toContain(
      `"size_chart_info":{"size_chart_id":${String(MODELO)}}`,
    );
    expect(montado.tabelaDeMedidas).toMatchObject({
      fonte: { tipo: 'modelo', sizeChartId: MODELO },
      sizeChartId: MODELO,
      motivo: null,
      tabMediId: 'tab-1',
    });
  });

  it('⚠️ NEAR-MISS: nada casa ⇒ a CHAVE fica AUSENTE nos dois corpos — nunca size_chart_id: 0 (M70)', () => {
    for (const tabela of [
      { tipo: 'produto-sem-tabela' } as const,
      { tipo: 'tabela-inexistente', tabMediId: 'tab-x' } as const,
      { tipo: 'tabela-inexistente', tabMediId: null } as const,
      lida({}),
      lida({ [CONTA]: [entrada(OUTRA_CATEGORIA, MODELO)] }),
      // id ±1 do modelo, mesma categoria errada: o seletor é por CATEGORIA.
      lida({ [CONTA]: [entrada(CATEGORIA_FOLHA - 1, MODELO + 1)] }),
    ]) {
      const montado = republicar({ tabelaDeMedidas: tabela });
      expect('size_chart_info' in montado.criar).toBe(false);
      expect('size_chart_info' in (montado.atualizar ?? {})).toBe(false);
      expect(JSON.stringify(montado.atualizar)).not.toContain('size_chart');
      expect(montado.problemas).toEqual([]);
    }
  });

  it('⚠️ NEAR-MISS: o MESMO name em outra categoria não casa — o name é o da categoria, não a identidade', () => {
    const montado = republicar({
      tabelaDeMedidas: lida({ [CONTA]: [entrada(OUTRA_CATEGORIA, MODELO, 'Camisetas')] }),
    });
    expect('size_chart_info' in montado.criar).toBe(false);
    expect(montado.tabelaDeMedidas.motivo).toBe(MOTIVO_TABELA_MEDIDAS_OMITIDA.categoriaSemEntrada);
  });

  it('⛔ NEAR-MISS (M72, M-A11): link na categoria 200 + corpo da rota 100 + entrada só para 100 ⇒ NÃO anexa', () => {
    const LINK_CAT = 200_017;
    const ROTA_CAT = 100_017;
    const naoCasa = montarAnuncio(
      args({
        link: link({ category_id: LINK_CAT }),
        categoryId: ROTA_CAT,
        ehAtualizacao: true,
        tabelaDeMedidas: lida({ [CONTA]: [entrada(ROTA_CAT, MODELO)] }),
      }),
    );
    expect(naoCasa.criar.category_id).toBe(LINK_CAT);
    expect('size_chart_info' in naoCasa.criar).toBe(false);
    expect('size_chart_info' in (naoCasa.atualizar ?? {})).toBe(false);

    // PAR: a entrada da categoria do LINK é a que vale.
    const casa = montarAnuncio(
      args({
        link: link({ category_id: LINK_CAT }),
        categoryId: ROTA_CAT,
        ehAtualizacao: true,
        tabelaDeMedidas: lida({ [CONTA]: [entrada(LINK_CAT, MODELO)] }),
      }),
    );
    expect(casa.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(casa.atualizar?.size_chart_info).toEqual({ size_chart_id: MODELO });
  });

  it('categoriaDoAnuncio — o link vence, null cai para a escolha do operador', () => {
    expect(categoriaDoAnuncio({ category_id: 200 }, 100)).toBe(200);
    expect(categoriaDoAnuncio({ category_id: null }, 100)).toBe(100);
    expect(categoriaDoAnuncio(null, 100)).toBe(100);
    expect(categoriaDoAnuncio(null, null)).toBeNull();
  });

  it('⛔ a resolução de categoria é UMA: um só `?.category_id ??` no mapeador, nenhum no publicador nem no plano (M-A11)', () => {
    const pasta = fileURLToPath(new URL('.', import.meta.url));
    const mapeador = readFileSync(`${pasta}montagemAnuncio.ts`, { encoding: 'utf8' });
    const publicador = readFileSync(`${pasta}publicarAnuncio.ts`, { encoding: 'utf8' });
    const plano = readFileSync(`${pasta}planoPublicacao.ts`, { encoding: 'utf8' });
    // A forma de CÓDIGO da cascata (com o encadeamento opcional) — um comentário
    // que a cita sem `?.` não conta.
    const cascata = /\?\.category_id \?\?/g;

    expect(mapeador.match(/export function categoriaDoAnuncio\(/g)).toHaveLength(1);
    expect(mapeador.match(cascata)).toHaveLength(1);
    expect(mapeador).toContain('categoriaDoAnuncio(link, args.categoryId)');
    // O preparar E a passada da foto da tabela chamam a MESMA função.
    expect(publicador.match(cascata)).toBeNull();
    expect(publicador).toContain('categoriaDoAnuncio(link, entrada.categoryId ?? null)');
    expect(publicador).toContain('categoriaDoAnuncio(contexto.link, contexto.categoryId)');
    expect(plano.match(cascata)).toBeNull();
  });

  it('RT8: um tabMedi CRU — outra conta com null por chave + categoria duplicada nesta conta — lido pelo LEITOR REAL ⇒ a PRIMEIRA entrada, nos dois corpos', async () => {
    // O documento como o corpus o guarda, e a leitura que a publicação faz dele
    // (`lerTabelaMedidasDoProduto` sobre o dublê de Firestore) — nunca uma
    // `LeituraTabelaDeMedidasShopee` montada à mão.
    const db = new FakeDb();
    db.seed('tabMedi/tab-1', {
      nome: 'Camisetas',
      tabelasMedidasShopee: {
        'int-2': null,
        [CONTA]: [entrada(CATEGORIA_FOLHA, MODELO), entrada(CATEGORIA_FOLHA, MODELO + 1)],
      },
      tabelasDeMedidasMercadoLivre: 'lixo-do-corpus',
      fotos: [{ arquivoOuterRef: 'documents/arquivos/arq-tabela-1' }],
    });
    const tabelaDeMedidas = await lerTabelaMedidasDoProduto(
      asDb(db),
      'documents/tabMedi/tab-1',
      CONTA,
    );
    expect(tabelaDeMedidas.tipo).toBe('lida');

    const montado = republicar({ tabelaDeMedidas, imagemTabelaDeMedidas: IMAGEM });
    expect(montado.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(montado.atualizar?.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(montado.tabelaDeMedidas).toMatchObject({ tabMediId: 'tab-1', entradasNestaConta: 2 });

    // …e um anúncio de OUTRA categoria não leva o MODELO em nenhum dos dois —
    // vai a primeira foto da tabela (o image_id já enviado), nunca um id de modelo.
    const outro = republicar({
      link: link({ category_id: OUTRA_CATEGORIA }),
      tabelaDeMedidas,
      imagemTabelaDeMedidas: IMAGEM,
    });
    expect(outro.criar.size_chart_info).toEqual({ size_chart: IMAGEM });
    expect(outro.atualizar?.size_chart_info).toEqual({ size_chart: IMAGEM });

    // QUASE-PAR: a mesma tabela lida para a OUTRA conta (a do `null`) não tem modelo.
    const daOutraConta = await lerTabelaMedidasDoProduto(
      asDb(db),
      'documents/tabMedi/tab-1',
      'int-2',
    );
    const semModelo = republicar({ tabelaDeMedidas: daOutraConta });
    expect(semModelo.tabelaDeMedidas.sizeChartId).toBeNull();
    expect(JSON.stringify(semModelo.atualizar)).not.toContain(String(MODELO));
  });

  it('M-A1: o MODELO vence a foto — com foto e image_id à mão, o corpo leva SÓ size_chart_id', () => {
    const montado = republicar({
      tabelaDeMedidas: lida({ [CONTA]: [entrada(CATEGORIA_FOLHA, MODELO)] }, FOTO),
      imagemTabelaDeMedidas: IMAGEM,
    });
    expect(montado.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(montado.atualizar?.size_chart_info).toEqual({ size_chart_id: MODELO });
    expect(JSON.stringify(montado.criar)).not.toContain(IMAGEM);
  });

  it('A.1.5: sem modelo e com a foto enviada ⇒ create E update levam { size_chart: image_id }', () => {
    const montado = republicar({
      tabelaDeMedidas: lida({ [CONTA]: [entrada(OUTRA_CATEGORIA, MODELO)] }, FOTO),
      imagemTabelaDeMedidas: IMAGEM,
    });
    expect(montado.problemas).toEqual([]);
    expect(montado.criar.size_chart_info).toEqual({ size_chart: IMAGEM });
    expect(montado.atualizar?.size_chart_info).toEqual({ size_chart: IMAGEM });
    // A imagem vai DENTRO do bloco, nunca como `size_chart` de topo (o lado de leitura).
    expect('size_chart' in montado.criar).toBe(false);
    expect('size_chart' in (montado.atualizar ?? {})).toBe(false);
    expect(montado.tabelaDeMedidas.fonte).toEqual({ tipo: 'foto', foto: FOTO });
    expect(montado.tabelaDeMedidas.motivo).toBe(MOTIVO_TABELA_MEDIDAS_OMITIDA.categoriaSemEntrada);
  });

  it('⚠️ NEAR-MISS: a foto era a fonte e NENHUM image_id chegou ⇒ chave ausente, e o mapeador NÃO recusa (é o plano)', () => {
    const montado = republicar({
      tabelaDeMedidas: lida({}, FOTO),
      imagemTabelaDeMedidas: null,
    });
    expect('size_chart_info' in montado.criar).toBe(false);
    expect('size_chart_info' in (montado.atualizar ?? {})).toBe(false);
    expect(montado.problemas).toEqual([]);
    expect(montado.tabelaDeMedidas.fonte.tipo).toBe('foto');
  });

  it('⚠️ NEAR-MISS: um image_id sem a foto ser a fonte é IGNORADO — nada casou e não há foto', () => {
    const montado = republicar({ tabelaDeMedidas: lida({}), imagemTabelaDeMedidas: IMAGEM });
    expect('size_chart_info' in montado.criar).toBe(false);
    expect(montado.tabelaDeMedidas.fotoOmitida).toBe('sem-fotos');
  });

  it('M74: obrigatória e nada a enviar ⇒ avisoObrigatoria, e NENHUM problema — nunca bloqueia', () => {
    const montado = republicar({
      limites: limites({
        sizeChartLimit: {
          sizeChartMandatory: true,
          supportImageSizeChart: true,
          supportTemplateSizeChart: true,
        },
      }),
      tabelaDeMedidas: lida({}),
    });
    expect(montado.problemas).toEqual([]);
    expect(montado.tabelaDeMedidas.avisoObrigatoria).toBe(true);
    expect('size_chart_info' in montado.criar).toBe(false);
  });

  it('L7: suportaModelo === false com uma entrada que casa AINDA anexa o modelo', () => {
    const montado = republicar({
      limites: limites({
        sizeChartLimit: {
          sizeChartMandatory: null,
          supportImageSizeChart: null,
          supportTemplateSizeChart: false,
        },
      }),
      tabelaDeMedidas: lida({ [CONTA]: [entrada(CATEGORIA_FOLHA, MODELO)] }),
    });
    expect(montado.criar.size_chart_info).toEqual({ size_chart_id: MODELO });
  });

  it('um plano BLOQUEADO (categoria-invalida) ainda relata o diagnóstico da tabela', () => {
    const montado = republicar({
      veredictoFolha: 'nao-folha',
      tabelaDeMedidas: lida({ [CONTA]: [entrada(CATEGORIA_FOLHA, MODELO)] }),
    });
    expect(motivos(montado.problemas)).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.categoriaInvalida);
    expect(montado.tabelaDeMedidas.sizeChartId).toBe(MODELO);
  });

  it('sizeChartInfoParaPublicar — exatamente UMA chave, ou nenhuma', () => {
    const base = montarAnuncio(args()).tabelaDeMedidas;
    expect(
      sizeChartInfoParaPublicar(
        { ...base, fonte: { tipo: 'modelo', sizeChartId: MODELO }, sizeChartId: MODELO },
        IMAGEM,
      ),
    ).toEqual({ size_chart_id: MODELO });
    expect(
      sizeChartInfoParaPublicar({ ...base, fonte: { tipo: 'foto', foto: FOTO } }, IMAGEM),
    ).toEqual({
      size_chart: IMAGEM,
    });
    expect(
      sizeChartInfoParaPublicar({ ...base, fonte: { tipo: 'foto', foto: FOTO } }, null),
    ).toBeNull();
    expect(sizeChartInfoParaPublicar({ ...base, fonte: { tipo: 'nenhuma' } }, IMAGEM)).toBeNull();
  });
});
