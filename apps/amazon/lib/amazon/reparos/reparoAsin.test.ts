/**
 * The pure half of the ASIN repair: the decision per link doc (only the
 * gate's `asin-divergente` repairs, and only to ONE BR ASIN), the
 * per-listing-setting guard, and the command line.
 */
import { describe, expect, it } from 'vitest';
import { type ListingAmazon, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';

import { TIPO_RELACAO_LISTING_AMAZON } from '../listings/gateListing';
import {
  ArgumentoReparoAsinInvalidoError,
  MOTIVO_MANTER_ASIN_AMAZON,
  asinsBrDoListingAmazon,
  decidirReparoAsinAmazon,
  lerArgumentosReparoAsinAmazon,
  statusNoAsinAntigo,
} from './reparoAsin';

const ANTIGO = 'ASIN-ANTIGO';
const NOVO = 'ASIN-NOVO';
const OUTRO_MARKETPLACE = 'ATVPDKIKX0DER';
const CONTA = 'conta-reparo';

/** A simple BR listing whose one BR summary carries `asin`. */
function listing(asin: string | null, over: Partial<ListingAmazon> = {}): ListingAmazon {
  return {
    sku: 'SKU-1',
    summaries: [
      {
        marketplaceId: MARKETPLACE_ID_BR,
        ...(asin === null ? {} : { asin }),
        productType: 'SHIRT',
        status: ['BUYABLE'],
      },
    ],
    relationships: [{ marketplaceId: MARKETPLACE_ID_BR, relationships: [] }],
    ...over,
  };
}

const decidir = (leitura: ListingAmazon | 'nao-listado', asinGuardado = ANTIGO) =>
  decidirReparoAsinAmazon({ asinGuardado, leitura });

describe('decidirReparoAsinAmazon', () => {
  it('★ Amazon shows ONE other BR ASIN ⇒ reparar, to that ASIN', () => {
    expect(decidir(listing(NOVO))).toEqual({ tipo: 'reparar', asinNovo: NOVO });
  });

  it('NEAR-MISS: the same ASIN ⇒ confere (nothing to repair)', () => {
    expect(decidir(listing(ANTIGO))).toEqual({
      tipo: 'manter',
      motivo: MOTIVO_MANTER_ASIN_AMAZON.confere,
    });
  });

  it('NEAR-MISS: another marketplace’s summary with another ASIN is not read ⇒ confere', () => {
    const l = listing(ANTIGO, {
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: ANTIGO },
        { marketplaceId: OUTRO_MARKETPLACE, asin: NOVO },
      ],
    });
    expect(decidir(l)).toEqual({ tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.confere });
  });

  it('a BR summary with no ASIN ⇒ confere (the gate passes it: nothing to compare)', () => {
    expect(decidir(listing(null))).toEqual({
      tipo: 'manter',
      motivo: MOTIVO_MANTER_ASIN_AMAZON.confere,
    });
  });

  it('★ two distinct BR ASINs, one of them the stored one ⇒ asins-multiplos, never a pick', () => {
    const l = listing(ANTIGO, {
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: ANTIGO },
        { marketplaceId: MARKETPLACE_ID_BR, asin: NOVO },
      ],
    });
    expect(decidir(l)).toEqual({
      tipo: 'manter',
      motivo: MOTIVO_MANTER_ASIN_AMAZON.asinsMultiplos,
    });
  });

  it('the same BR ASIN twice is ONE ASIN ⇒ reparar', () => {
    const l = listing(NOVO, {
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: NOVO },
        { marketplaceId: MARKETPLACE_ID_BR, asin: NOVO },
      ],
    });
    expect(decidir(l)).toEqual({ tipo: 'reparar', asinNovo: NOVO });
  });

  it('Amazon has no listing ⇒ nao-listado', () => {
    expect(decidir('nao-listado')).toEqual({
      tipo: 'manter',
      motivo: MOTIVO_MANTER_ASIN_AMAZON.naoListado,
    });
  });

  it('★ a BR variation parent with another ASIN ⇒ pai, never reparar (the gate’s order)', () => {
    const l = listing(NOVO, {
      relationships: [
        {
          marketplaceId: MARKETPLACE_ID_BR,
          relationships: [{ type: TIPO_RELACAO_LISTING_AMAZON.variacao, childSkus: ['FILHO'] }],
        },
      ],
    });
    expect(decidir(l)).toEqual({ tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.pai });
  });

  it('an empty stored ASIN is a wiring bug ⇒ RangeError', () => {
    expect(() => decidir(listing(NOVO), '')).toThrow(RangeError);
  });

  it('asinsBrDoListingAmazon: BR only, distinct, sorted, empty strings dropped', () => {
    const l = listing(null, {
      summaries: [
        { marketplaceId: MARKETPLACE_ID_BR, asin: 'B' },
        { marketplaceId: MARKETPLACE_ID_BR, asin: '' },
        { marketplaceId: MARKETPLACE_ID_BR, asin: 'A' },
        { marketplaceId: MARKETPLACE_ID_BR, asin: 'B' },
        { marketplaceId: OUTRO_MARKETPLACE, asin: 'C' },
      ],
    });
    expect(asinsBrDoListingAmazon(l)).toEqual(['A', 'B']);
  });
});

describe('statusNoAsinAntigo', () => {
  it('★ ANY entry under <conta>_<old ASIN> keeps the doc, whatever it says', () => {
    expect(
      statusNoAsinAntigo({ [`${CONTA}_${ANTIGO}`]: { enviarEstoque: true } }, CONTA, ANTIGO),
    ).toBe(true);
    expect(statusNoAsinAntigo({ [`${CONTA}_${ANTIGO}`]: null }, CONTA, ANTIGO)).toBe(true);
  });

  it('NEAR-MISS: another conta’s key, a longer ASIN, or no map ⇒ nothing in the way', () => {
    expect(statusNoAsinAntigo({ [`outra_${ANTIGO}`]: {} }, CONTA, ANTIGO)).toBe(false);
    expect(statusNoAsinAntigo({ [`${CONTA}_${ANTIGO}X`]: {} }, CONTA, ANTIGO)).toBe(false);
    expect(statusNoAsinAntigo(undefined, CONTA, ANTIGO)).toBe(false);
    expect(statusNoAsinAntigo(null, CONTA, ANTIGO)).toBe(false);
    expect(statusNoAsinAntigo([`${CONTA}_${ANTIGO}`], CONTA, ANTIGO)).toBe(false);
  });

  it('an inherited key is not an entry', () => {
    const herdado = Object.create({ [`${CONTA}_${ANTIGO}`]: {} }) as object;
    expect(statusNoAsinAntigo(herdado, CONTA, ANTIGO)).toBe(false);
  });
});

describe('lerArgumentosReparoAsinAmazon', () => {
  const base = ['--project', 'p', '--conta', CONTA];

  it('the minimum: a dry run over every SKU', () => {
    expect(lerArgumentosReparoAsinAmazon(base)).toEqual({
      ajuda: false,
      projeto: 'p',
      integracaoId: CONTA,
      skus: null,
      apply: false,
    });
  });

  it('--sku repeats (deduplicated, sorted), --apply and the = form', () => {
    expect(
      lerArgumentosReparoAsinAmazon([
        '--project=p',
        '--conta',
        CONTA,
        '--sku',
        'B',
        '--sku=A',
        '--sku',
        'B',
        '--apply',
      ]),
    ).toEqual({ ajuda: false, projeto: 'p', integracaoId: CONTA, skus: ['A', 'B'], apply: true });
  });

  it('--help anywhere wins', () => {
    expect(lerArgumentosReparoAsinAmazon(['--desconhecido', '-h'])).toEqual({ ajuda: true });
  });

  it.each([
    [['--conta', CONTA], /--project/],
    [['--project', 'p'], /--conta/],
    [[...base, '--project', 'q'], /mais de uma vez/],
    [[...base, '--apply', '--apply'], /mais de uma vez/],
    [[...base, '--apply=sim'], /não recebe valor/],
    [[...base, '--sku'], /exige um valor/],
    [[...base, '--sku', '--apply'], /exige um valor/],
    [[...base, '--sku='], /exige um valor/],
    [[...base, '--outro', 'x'], /desconhecido/],
    [[...base, 'solto'], /posicional/],
    [['--project', 'p', '--conta', 'conta com espaço'], /gramática/],
  ])('refuses %j', (argv, mensagem) => {
    expect(() => lerArgumentosReparoAsinAmazon(argv)).toThrow(ArgumentoReparoAsinInvalidoError);
    expect(() => lerArgumentosReparoAsinAmazon(argv)).toThrow(mensagem);
  });
});
