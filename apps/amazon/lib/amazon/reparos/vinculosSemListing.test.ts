/**
 * The decision of `vinculos:apagar-sem-listing`: only a link of a SKU Amazon has
 * NO listing for goes, and every near-miss (a listing with no BR summary, a read
 * that never answered, a link this ERP used, a doc JSON cannot copy) stays.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import type { ListingAmazon } from '@delfrance/integrations-amazon-sp-api';

import type { LeituraSkuListingsAmazon } from '../listings/leituraLoteListings';
import {
  ArgumentoVinculosSemListingInvalidoError,
  CAMPOS_DE_USO_VINCULO_AMAZON,
  DECISAO_VINCULO_SEM_LISTING_AMAZON as D,
  type VinculoDaFamiliaAmazon,
  decidirVinculosSemListingAmazon,
  lerArgumentosVinculosSemListingAmazon,
  sobreviveAoJson,
} from './vinculosSemListing';

const lido = (leitura: ListingAmazon | 'nao-listado'): LeituraSkuListingsAmazon => ({
  tipo: 'lido',
  leitura,
  confirmadoPorGet: true,
});
const SUMIU = lido('nao-listado');
/** A listing with no BR summary: the send gate refuses it as `nao-listado`, yet it EXISTS. */
const SEM_RESUMO_BR = lido({ sku: 'x', summaries: [] });

function vinculo(sku: string, extra: Partial<VinculoDaFamiliaAmazon> = {}): VinculoDaFamiliaAmazon {
  return { produtoId: `p-${sku}`, linkId: 'l', sku, daRaiz: false, dados: { sku }, ...extra };
}

function decidir(
  familia: readonly VinculoDaFamiliaAmazon[],
  tabela: Readonly<Record<string, LeituraSkuListingsAmazon>>,
) {
  return decidirVinculosSemListingAmazon(familia, new Map(Object.entries(tabela))).map((d) => [
    d.vinculo.sku,
    d.decisao,
  ]);
}

const RAIZ = vinculo('PAI', { daRaiz: true });

describe('decidirVinculosSemListingAmazon', () => {
  it('★ a family Amazon has nothing of goes whole, root included', () => {
    expect(decidir([vinculo('A'), vinculo('B'), RAIZ], { A: SUMIU, B: SUMIU, PAI: SUMIU })).toEqual(
      [
        ['A', D.apagar],
        ['B', D.apagar],
        ['PAI', D.apagar],
      ],
    );
  });

  it('★ NEAR-MISS: a listing with no BR summary still exists, so its link stays, and so does the root', () => {
    expect(
      decidir([vinculo('A'), vinculo('B'), RAIZ], { A: SUMIU, B: SEM_RESUMO_BR, PAI: SUMIU }),
    ).toEqual([
      ['A', D.apagar],
      ['B', D.listado],
      ['PAI', D.familiaViva],
    ]);
  });

  it('a SKU Amazon was not asked about, or never answered for, stays', () => {
    expect(
      decidir([vinculo('A'), vinculo('B'), vinculo('C')], {
        A: { tipo: 'sem-caminho' },
        B: { tipo: 'nao-confirmado' },
      }),
    ).toEqual([
      ['A', D.naoLido],
      ['B', D.naoLido],
      ['C', D.naoLido],
    ]);
  });

  it.each(CAMPOS_DE_USO_VINCULO_AMAZON)(
    '★ a link holding `%s` stays; the same field null goes',
    (campo) => {
      const usado = vinculo('A', { dados: { sku: 'A', [campo]: { emMs: 1 } } });
      const vazio = vinculo('B', { dados: { sku: 'B', [campo]: null } });
      expect(decidir([usado, vazio], { A: SUMIU, B: SUMIU })).toEqual([
        ['A', D.usadoPeloErp],
        ['B', D.apagar],
      ]);
    },
  );

  it('a doc whose copy would not be exact stays', () => {
    const doc = vinculo('A', { dados: { sku: 'A', quando: Timestamp.fromMillis(1) } });
    expect(decidir([doc], { A: SUMIU })).toEqual([['A', D.copiaInexata]]);
  });

  it('the root is judged on its own SKU too', () => {
    expect(decidir([vinculo('A'), RAIZ], { A: SUMIU, PAI: SEM_RESUMO_BR })).toEqual([
      ['A', D.apagar],
      ['PAI', D.listado],
    ]);
  });
});

describe('sobreviveAoJson', () => {
  it.each([
    [{ a: ['x', 1, 1.5, true, null, { b: {} }], c: '' }, true],
    [{ a: undefined }, false],
    [{ a: Number.NaN }, false],
    [[Timestamp.fromMillis(1)], false],
    [{ a: new Date(0) }, false],
    [{ a: Buffer.from('x') }, false],
  ])('%j ⇒ %s', (valor, esperado) => {
    expect(sobreviveAoJson(valor)).toBe(esperado);
    if (esperado) expect(JSON.parse(JSON.stringify(valor))).toEqual(valor);
  });
});

describe('lerArgumentosVinculosSemListingAmazon', () => {
  const BASE = ['--project', 'p', '--conta', 'c1', '--familia', '100'];

  it('reads a dry run, repeated families once, and --apply', () => {
    expect(
      lerArgumentosVinculosSemListingAmazon([...BASE, '--familia=200', '--familia', '100']),
    ).toEqual({
      projeto: 'p',
      integracaoId: 'c1',
      familias: ['100', '200'],
      apply: false,
    });
    expect(lerArgumentosVinculosSemListingAmazon([...BASE, '--apply']).apply).toBe(true);
  });

  it.each([
    ['no --project', ['--conta', 'c1', '--familia', '100']],
    ['no --conta', ['--project', 'p', '--familia', '100']],
    ['no --familia', ['--project', 'p', '--conta', 'c1']],
    ['an empty --familia', ['--project', 'p', '--conta', 'c1', '--familia=']],
    ['two projects', [...BASE, '--project', 'q']],
    ['two contas', [...BASE, '--conta', 'c2']],
    ['a conta outside the grammar', ['--project', 'p', '--conta', 'a/b', '--familia', '100']],
    ['an unknown flag', [...BASE, '--forca']],
    ['a positional', [...BASE, '200']],
    ['a flag with no value', ['--project', 'p', '--conta', 'c1', '--familia', '--apply']],
  ])('refuses %s', (_caso, argv) => {
    expect(() => lerArgumentosVinculosSemListingAmazon(argv)).toThrow(
      ArgumentoVinculosSemListingInvalidoError,
    );
  });
});
