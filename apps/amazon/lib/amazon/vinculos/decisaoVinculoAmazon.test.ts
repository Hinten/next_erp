/**
 * The link decisions (master plan step 9), each guard with its near-miss: the SKU's existing
 * links, refusal 4, the exact search hit, the gate and the container rule, and the link doc. The
 * holder (the kit-member hop) and the unit rule moved to `packages/schemas` with their cases
 * (`produto/pureLogic/unidadeVinculoAmazon.test.ts`); this suite pins that the names this app
 * keeps are those very functions.
 */
import { describe, expect, it } from 'vitest';
import {
  type ListingAmazon,
  MARKETPLACE_ID_BR,
  listingAmazonSchema,
} from '@delfrance/integrations-amazon-sp-api';
import {
  CAMPOS_UNIDADE_DO_DONO_AMAZON as CAMPOS_UNIDADE_DO_DONO_COMPARTILHADOS,
  LIMITE_FILHOS_UNIDADE_AMAZON,
  detentorDoMembroDeKitVinculoAmazon as detentorDoMembroDeKitCompartilhado,
  passoDoDetentorVinculoAmazon as passoDoDetentorCompartilhado,
  produtoAmazonLinkSchema,
  unidadeComVariacoesAmazon,
  unidadeDoDonoAmazon as unidadeDoDonoCompartilhada,
} from '@delfrance/schemas';

import { unidadeComVariacoesEstoqueAmazon } from '../estoque/vinculoEstoque';
import {
  CAMPOS_UNIDADE_VINCULO_LISTING_AMAZON,
  LIMITE_FILHOS_UNIDADE_LISTING_AMAZON,
  unidadeComVariacoesListingAmazon,
} from '../listings/vinculoListing';
import type {
  DocVinculoAmazon,
  DonoLidoAmazon,
  LeituraVinculosDoSkuAmazon,
} from '../pedidos/vinculoProdutoAmazon';
import {
  CAMPOS_UNIDADE_DO_DONO_AMAZON,
  unidadeDoDonoAmazon,
} from '../pedidos/vinculoProdutoAmazon';
import {
  decisaoDoListingVinculoAmazon,
  decisaoDoPacoteVinculoAmazon,
  desfechoDosDonosVinculoAmazon,
  detentorDoMembroDeKitVinculoAmazon,
  docVinculoAmazon,
  itemDaBuscaVinculoAmazon,
  passoDoDetentorVinculoAmazon,
  recusaDeVariacoesVinculoAmazon,
} from './decisaoVinculoAmazon';

const CONTA = 'conta-amz-vinculo';
const SKU = 'SKU-1';
const ASIN = 'ASIN-UM';
const OUTRO_MARKETPLACE = 'ATVPDKIKX0DER';

/** A simple BR listing: one BR summary, a BR block with no relationship, DEFAULT 3. */
function listing(over: Partial<ListingAmazon> = {}): ListingAmazon {
  return {
    sku: SKU,
    summaries: [{ marketplaceId: MARKETPLACE_ID_BR, asin: ASIN, productType: 'PRODUCT' }],
    relationships: [{ marketplaceId: MARKETPLACE_ID_BR, relationships: [] }],
    fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 3 }],
    ...over,
  };
}

function relacao(type: string): Partial<ListingAmazon> {
  return {
    relationships: [
      { marketplaceId: MARKETPLACE_ID_BR, relationships: [{ type, childSkus: ['SKU-1-A'] }] },
    ],
  };
}

function doc(donoId: string, linkId = 'l1', dados: Record<string, unknown> = {}): DocVinculoAmazon {
  return { linkId, donoId, dados };
}

function dono(id: string, raw: Record<string, unknown> = {}): DonoLidoAmazon {
  return { id, raw, unidadeId: unidadeDoDonoAmazon(id, raw) };
}

const docs = (...lista: DocVinculoAmazon[]): LeituraVinculosDoSkuAmazon => ({
  tipo: 'docs',
  docs: lista,
});

/** A pick whose plain unit is the holder itself (every pick but a kit's sole member). */
const escolha = (detentorId: string) => ({ detentorId, unidadeId: detentorId });

/** A kit K and its sole member KM: the pick KM resolves to the holder K, its plain unit is KM. */
const KIT = dono('K', { ehKit: true, paiId: null, filhoUnicoId: 'KM' });
const MEMBRO_DO_KIT = dono('KM', { ehKit: true, paiId: 'K' });
const ESCOLHA_DO_MEMBRO = { detentorId: 'K', unidadeId: 'KM' } as const;

describe('the fixtures', () => {
  it('are what the package’s tolerant schema reads', () => {
    expect(listingAmazonSchema.safeParse(listing()).success).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                        the holder and the unit rule                        */
/* -------------------------------------------------------------------------- */

describe('★ the holder and the unit rule are the schemas package’s, re-exported, never copied', () => {
  it('the holder’s two steps, from this module', () => {
    expect(passoDoDetentorVinculoAmazon).toBe(passoDoDetentorCompartilhado);
    expect(detentorDoMembroDeKitVinculoAmazon).toBe(detentorDoMembroDeKitCompartilhado);
  });

  it('the unit a dono stands for and its fields, from the order binding', () => {
    expect(unidadeDoDonoAmazon).toBe(unidadeDoDonoCompartilhada);
    expect(CAMPOS_UNIDADE_DO_DONO_AMAZON).toBe(CAMPOS_UNIDADE_DO_DONO_COMPARTILHADOS);
  });

  it('refusal 4, its seek limit and its fields, from the listings verdict', () => {
    expect(unidadeComVariacoesListingAmazon).toBe(unidadeComVariacoesAmazon);
    expect(LIMITE_FILHOS_UNIDADE_LISTING_AMAZON).toBe(LIMITE_FILHOS_UNIDADE_AMAZON);
    expect(CAMPOS_UNIDADE_VINCULO_LISTING_AMAZON).toBe(CAMPOS_UNIDADE_DO_DONO_COMPARTILHADOS);
  });

  it('the alias chain holds: the stock binding’s refusal 4 is the same object too; the route’s wrapper answers the route’s motivo exactly where the shared rule refuses', () => {
    expect(unidadeComVariacoesEstoqueAmazon).toBe(unidadeComVariacoesAmazon);
    const kit = { ehKit: true, paiId: null, filhoUnicoId: 'KM' };
    const casos: [string, Record<string, unknown>, string[]][] = [
      ['P', {}, ['F']],
      ['P', {}, []],
      ['K', kit, ['KM']],
      ['K', kit, ['KM', 'X']],
      ['K', { ...kit, paiId: 'R' }, ['KM']],
    ];
    const recusas = casos.map(([id, raw, filhosIds]) =>
      unidadeComVariacoesAmazon(id, { raw, filhosIds }),
    );
    // Both answers occur, so the comparison below can fail either way.
    expect(recusas).toEqual([true, false, false, true, true]);
    for (const [i, [id, raw, filhosIds]] of casos.entries()) {
      expect(recusaDeVariacoesVinculoAmazon(id, raw, filhosIds), id).toBe(
        recusas[i] === true ? 'unidade-com-variacoes' : null,
      );
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                           the SKU's existing links                         */
/* -------------------------------------------------------------------------- */

describe('★ the SKU’s existing links', () => {
  it('no link doc ⇒ create', () => {
    expect(desfechoDosDonosVinculoAmazon(docs(), [], escolha('P'))).toEqual({ tipo: 'criar' });
  });

  it('one dono on the holder ⇒ existente, with its unit and its docs', () => {
    expect(desfechoDosDonosVinculoAmazon(docs(doc('P', 'l9')), [dono('P')], escolha('P'))).toEqual({
      tipo: 'existente',
      produtoId: 'P',
      docs: [doc('P', 'l9')],
    });
  });

  it('★ NEAR-MISS: the dono is the family-of-one ROOT and the pick its member (one unit) ⇒ existente', () => {
    const raiz = dono('R', { paiId: null, filhoUnicoId: 'M' });
    expect(raiz.unidadeId).toBe('M');
    expect(desfechoDosDonosVinculoAmazon(docs(doc('R')), [raiz], escolha('M'))).toEqual({
      tipo: 'existente',
      produtoId: 'M',
      docs: [doc('R')],
    });
  });

  it('★ a link under a kit’s SOLE MEMBER: the member picked (holder K, plain unit KM) ⇒ existente naming KM; NEAR-MISS the kit root picked ⇒ ja-vinculado naming KM', () => {
    const leitura = docs(doc('KM'));
    expect(desfechoDosDonosVinculoAmazon(leitura, [MEMBRO_DO_KIT, KIT], ESCOLHA_DO_MEMBRO)).toEqual(
      { tipo: 'existente', produtoId: 'KM', docs: [doc('KM')] },
    );
    expect(desfechoDosDonosVinculoAmazon(leitura, [MEMBRO_DO_KIT, KIT], escolha('K'))).toEqual({
      tipo: 'recusado',
      motivo: 'ja-vinculado',
      produtoId: 'KM',
    });
  });

  it('a kit’s sole member picked: a link on the kit root ⇒ existente naming the ROOT; a third unit ⇒ ja-vinculado; links under both ⇒ vinculo-ambiguo', () => {
    expect(
      desfechoDosDonosVinculoAmazon(docs(doc('K')), [KIT, MEMBRO_DO_KIT], ESCOLHA_DO_MEMBRO),
    ).toEqual({ tipo: 'existente', produtoId: 'K', docs: [doc('K')] });
    expect(
      desfechoDosDonosVinculoAmazon(docs(doc('X')), [dono('X'), MEMBRO_DO_KIT], ESCOLHA_DO_MEMBRO),
    ).toEqual({ tipo: 'recusado', motivo: 'ja-vinculado', produtoId: 'X' });
    expect(
      desfechoDosDonosVinculoAmazon(
        docs(doc('K'), doc('KM')),
        [KIT, MEMBRO_DO_KIT],
        ESCOLHA_DO_MEMBRO,
      ),
    ).toEqual({ tipo: 'recusado', motivo: 'vinculo-ambiguo' });
  });

  it('one dono on another unit ⇒ ja-vinculado naming THAT unit (not the dono id)', () => {
    const raiz = dono('R', { paiId: null, filhoUnicoId: 'M' });
    expect(desfechoDosDonosVinculoAmazon(docs(doc('R')), [raiz], escolha('P'))).toEqual({
      tipo: 'recusado',
      motivo: 'ja-vinculado',
      produtoId: 'M',
    });
  });

  it('a gone dono alone ⇒ create; beside a live one, the live one decides', () => {
    expect(desfechoDosDonosVinculoAmazon(docs(doc('X')), [null], escolha('P'))).toEqual({
      tipo: 'criar',
    });
    expect(
      desfechoDosDonosVinculoAmazon(docs(doc('X'), doc('P')), [null, dono('P')], escolha('P')),
    ).toMatchObject({ tipo: 'existente' });
  });

  it('★ a gone dono’s doc never reaches the answer’s docs, even under the SAME link id', () => {
    const vivo = doc('P', 'l1', { asin: ASIN });
    expect(
      desfechoDosDonosVinculoAmazon(
        docs(doc('X', 'l1', { asin: 'ASIN-OUTRO' }), doc('X', 'l0'), vivo),
        [null, dono('P')],
        escolha('P'),
      ),
    ).toEqual({ tipo: 'existente', produtoId: 'P', docs: [vivo] });
  });

  it('two donos ⇒ vinculo-ambiguo, even on one unit; NEAR-MISS: two docs under ONE dono ⇒ existente', () => {
    const raiz = dono('R', { paiId: null, filhoUnicoId: 'M' });
    expect(
      desfechoDosDonosVinculoAmazon(docs(doc('R'), doc('M')), [raiz, dono('M')], escolha('M')),
    ).toEqual({ tipo: 'recusado', motivo: 'vinculo-ambiguo' });
    expect(
      desfechoDosDonosVinculoAmazon(
        docs(doc('P', 'l2'), doc('P', 'l1')),
        [dono('P')],
        escolha('P'),
      ),
    ).toEqual({ tipo: 'existente', produtoId: 'P', docs: [doc('P', 'l1'), doc('P', 'l2')] });
  });

  it('the lookup’s limit reached ⇒ vinculo-ambiguo', () => {
    expect(desfechoDosDonosVinculoAmazon({ tipo: 'limite' }, [], escolha('P'))).toEqual({
      tipo: 'recusado',
      motivo: 'vinculo-ambiguo',
    });
  });

  it('a dono read that holds none of the docs (the picked produto) is not counted', () => {
    expect(desfechoDosDonosVinculoAmazon(docs(), [dono('P')], escolha('P'))).toEqual({
      tipo: 'criar',
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                  refusal 4                                 */
/* -------------------------------------------------------------------------- */

describe('★ refusal 4: a unit with variations', () => {
  it('a non-kit holder with one child ⇒ unidade-com-variacoes', () => {
    expect(recusaDeVariacoesVinculoAmazon('P', {}, ['F'])).toBe('unidade-com-variacoes');
  });

  it('NEAR-MISS: a kit root whose only child is its filhoUnicoId ⇒ passes', () => {
    expect(
      recusaDeVariacoesVinculoAmazon('K', { ehKit: true, paiId: null, filhoUnicoId: 'KM' }, ['KM']),
    ).toBeNull();
  });

  it('no child ⇒ passes; two children of a kit ⇒ refused', () => {
    expect(recusaDeVariacoesVinculoAmazon('P', {}, [])).toBeNull();
    expect(
      recusaDeVariacoesVinculoAmazon('K', { ehKit: true, paiId: null, filhoUnicoId: 'KM' }, [
        'KM',
        'X',
      ]),
    ).toBe('unidade-com-variacoes');
  });
});

/* -------------------------------------------------------------------------- */
/*                            Amazon's live listing                           */
/* -------------------------------------------------------------------------- */

describe('★ the search hit: exact bytes', () => {
  it('the item whose sku is EXACTLY the SKU', () => {
    const certo = listing();
    expect(itemDaBuscaVinculoAmazon([listing({ sku: 'SKU-10' }), certo], SKU)).toBe(certo);
  });

  it.each([
    ['a longer SKU with the same prefix', 'SKU-1X'],
    ['another case', 'sku-1'],
    ['a trailing space', 'SKU-1 '],
    ['a shorter SKU', 'SKU-'],
  ])('NEAR-MISS: an answer holding only %s ⇒ no hit', (_nome, outro) => {
    expect(itemDaBuscaVinculoAmazon([listing({ sku: outro })], SKU)).toBeNull();
  });

  it('an empty answer ⇒ no hit', () => {
    expect(itemDaBuscaVinculoAmazon([], SKU)).toBeNull();
  });
});

describe('★ the gate', () => {
  it('a simple BR listing ⇒ apto, no container', () => {
    const l = listing();
    expect(decisaoDoListingVinculoAmazon(l)).toEqual({ tipo: 'apto', listing: l, pacote: false });
  });

  it('no listing ⇒ nao-listado; no BR summary ⇒ nao-listado', () => {
    expect(decisaoDoListingVinculoAmazon(null)).toEqual({
      tipo: 'recusado',
      motivo: 'nao-listado',
    });
    expect(
      decisaoDoListingVinculoAmazon(
        listing({ summaries: [{ marketplaceId: OUTRO_MARKETPLACE, asin: ASIN }] }),
      ),
    ).toEqual({ tipo: 'recusado', motivo: 'nao-listado' });
  });

  it('NEAR-MISS: a BR summary with no asin ⇒ apto, and the doc stores asin null', () => {
    const l = listing({ summaries: [{ marketplaceId: MARKETPLACE_ID_BR }] });
    expect(decisaoDoListingVinculoAmazon(l)).toMatchObject({ tipo: 'apto' });
    expect(docVinculoAmazon({ contaId: CONTA, sku: SKU, listing: l }).asin).toBeNull();
  });

  it('a BR VARIATION parent ⇒ pai; NEAR-MISS: a PACKAGE_HIERARCHY container ⇒ apto, counted', () => {
    expect(decisaoDoListingVinculoAmazon(listing(relacao('VARIATION')))).toEqual({
      tipo: 'recusado',
      motivo: 'pai',
    });
    expect(decisaoDoListingVinculoAmazon(listing(relacao('PACKAGE_HIERARCHY')))).toMatchObject({
      tipo: 'apto',
      pacote: true,
    });
  });

  it('a non-DEFAULT channel ⇒ afn; NEAR-MISS: DEFAULT ⇒ apto', () => {
    expect(
      decisaoDoListingVinculoAmazon(
        listing({
          fulfillmentAvailability: [{ fulfillmentChannelCode: 'AMAZON_NA', quantity: 1 }],
        }),
      ),
    ).toEqual({ tipo: 'recusado', motivo: 'afn' });
    expect(
      decisaoDoListingVinculoAmazon(
        listing({ fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 1 }] }),
      ),
    ).toMatchObject({ tipo: 'apto' });
  });

  it('two disagreeing BR ASINs never refuse: no ASIN is stored yet', () => {
    const l = listing({
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: ASIN },
        { marketplaceId: MARKETPLACE_ID_BR, asin: 'ASIN-DOIS' },
      ],
    });
    expect(decisaoDoListingVinculoAmazon(l)).toMatchObject({ tipo: 'apto' });
    expect(docVinculoAmazon({ contaId: CONTA, sku: SKU, listing: l }).asin).toBeNull();
  });
});

describe('★ the container rule', () => {
  it('a container with a non-kit holder ⇒ confirmar-pacote', () => {
    expect(
      decisaoDoPacoteVinculoAmazon({
        pacote: true,
        confirmarPacote: undefined,
        detentorEhKit: false,
      }),
    ).toBe('confirmar-pacote');
    expect(
      decisaoDoPacoteVinculoAmazon({ pacote: true, confirmarPacote: false, detentorEhKit: false }),
    ).toBe('confirmar-pacote');
    expect(
      decisaoDoPacoteVinculoAmazon({ pacote: true, confirmarPacote: null, detentorEhKit: false }),
    ).toBe('confirmar-pacote');
  });

  it('NEAR-MISSES: on a kit holder, or with confirmarPacote true ⇒ criar', () => {
    expect(
      decisaoDoPacoteVinculoAmazon({
        pacote: true,
        confirmarPacote: undefined,
        detentorEhKit: true,
      }),
    ).toBe('criar');
    expect(
      decisaoDoPacoteVinculoAmazon({ pacote: true, confirmarPacote: true, detentorEhKit: false }),
    ).toBe('criar');
  });

  it('no container ⇒ criar, whatever the holder', () => {
    for (const detentorEhKit of [true, false]) {
      expect(
        decisaoDoPacoteVinculoAmazon({ pacote: false, confirmarPacote: undefined, detentorEhKit }),
      ).toBe('criar');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the link doc                               */
/* -------------------------------------------------------------------------- */

describe('★ the link doc', () => {
  it('the write is the 15-key parsed doc, with no parent pointer', () => {
    const l = listing({
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: ASIN, productType: 'SHIRT', itemName: 'Título' },
      ],
    });
    const d = docVinculoAmazon({ contaId: CONTA, sku: SKU, listing: l });
    expect(d).toEqual({
      contaAmazonOuterRef: `documents/integracao/${CONTA}`,
      name: 'Título',
      sku: SKU,
      asin: ASIN,
      marketplaceIds: [MARKETPLACE_ID_BR],
      productType: 'SHIRT',
      productTypeVersion: null,
      productDataJson: null,
      productDataAllFields: null,
      submitStatus: null,
      listingStatus: null,
      issues: null,
      retrySubmitDate: null,
      envioEstoqueAmazon: null,
      envioPrecoAmazon: null,
    });
    expect(Object.keys(d)).toHaveLength(15);
    expect('produtoAmazonPaiOuterRef' in d).toBe(false);
    expect(produtoAmazonLinkSchema.parse(d)).toEqual(d);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['itemName X', { itemName: 'X' }, 'X'],
    ['NEAR-MISS: an empty itemName', { itemName: '' }, SKU],
    ['NEAR-MISS: no itemName', {}, SKU],
    ['NEAR-MISS: a non-string itemName', { itemName: 7 }, SKU],
  ])('name: %s', (_nome, extra, esperado) => {
    const l = listing({ summaries: [{ marketplaceId: MARKETPLACE_ID_BR, asin: ASIN, ...extra }] });
    expect(docVinculoAmazon({ contaId: CONTA, sku: SKU, listing: l }).name).toBe(esperado);
  });

  it('another store’s summary never names, types or identifies the link', () => {
    const l = listing({
      summaries: [
        { marketplaceId: OUTRO_MARKETPLACE, asin: 'ASIN-FORA', productType: 'X', itemName: 'Fora' },
        { marketplaceId: MARKETPLACE_ID_BR },
      ],
    });
    expect(docVinculoAmazon({ contaId: CONTA, sku: SKU, listing: l })).toMatchObject({
      name: SKU,
      asin: null,
      productType: null,
    });
  });

  it('the SKU is stored as its exact bytes', () => {
    const l = listing({ sku: ' A b ' });
    expect(docVinculoAmazon({ contaId: CONTA, sku: ' A b ', listing: l }).sku).toBe(' A b ');
  });
});
