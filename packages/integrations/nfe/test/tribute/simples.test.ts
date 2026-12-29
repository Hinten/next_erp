/**
 * The IBS/CBS a Simples Nacional filial states (NT 2026.005) — the item group,
 * `vItem` and the totals. The XSD half is `test/xsd/simples-ibs-cbs.test.ts`;
 * the rule that decides rates and codes is tested in `@delfrance/schemas`.
 */
import { describe, expect, it } from 'vitest';
import { C_ATIV_SN, GRUPO_AJUSTE_RTC, MODO_GRUPOS_IMPOSTO } from '@delfrance/schemas';

import {
  NFeTributeError,
  aggregateTotals,
  buildImpostoXml,
  buildTotalXml,
  type IbsCbsSimplesImposto,
  type Imposto,
} from '../../src/tribute';
import {
  impostoCsosn102,
  impostoCsosn102ComRtc,
  simplesDaLinha,
} from '../helpers/homologacao-fixture';

const TRIBUTADO: IbsCbsSimplesImposto = simplesDaLinha(100);
const NAO_TRIBUTAVEL: IbsCbsSimplesImposto = simplesDaLinha(100, C_ATIV_SN.naoTributavel);
const ITEM = { vProd: 100, qTrib: 1 };

/** CSOSN 202 with R$ 18 of ICMS-ST and R$ 2 of FCP-ST, plus R$ 5 of IPI. */
const COM_ST_E_IPI: Imposto = {
  ...impostoCsosn102(),
  configuracaoICMS: {
    crt: '1',
    csosn: '202',
    csosn202ou203: {
      modBCST: '4',
      vBCST: 150,
      pICMSST: 18,
      vICMSST: 18,
      vBCFCPST: 150,
      pFCPST: 2,
      vFCPST: 2,
    },
  },
  configuracaoIPI: { CST: '50', cEnq: '999', vBC: 100, pIPI: 5, vIPI: 5 },
};

describe('buildImpostoXml — opts.simples', () => {
  it('puts CST, cClassTrib and gTribSN (4-decimal rates) after PIS/COFINS', () => {
    const xml = buildImpostoXml(impostoCsosn102(), ITEM, { simples: TRIBUTADO });
    expect(xml).toContain(
      '<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gTribSN>' +
        '<gIBSSN><pIBSSN>0.0144</pIBSSN><vIBSSN>0.01</vIBSSN></gIBSSN>' +
        '<gCBSSN><pCBSSN>1.2954</pCBSSN><vCBSSN>1.30</vCBSSN></gCBSSN>' +
        '</gTribSN></IBSCBS></imposto>',
    );
    expect(xml).not.toContain('gIBSCBS');
  });

  it('changes nothing else: without the group the XML is today’s', () => {
    const hoje = buildImpostoXml(impostoCsosn102(), ITEM);
    const xml = buildImpostoXml(impostoCsosn102(), ITEM, { simples: TRIBUTADO });
    expect(xml.replace(/<IBSCBS>.*<\/IBSCBS>/, '')).toBe(hoje);
  });

  it('code 90: the classification goes alone', () => {
    expect(buildImpostoXml(impostoCsosn102(), ITEM, { simples: NAO_TRIBUTAVEL })).toContain(
      '<IBSCBS><CST>410</CST><cClassTrib>410999</cClassTrib></IBSCBS>',
    );
  });

  it('a nota de crédito carries it alone, without the Reforma Tributária switch', () => {
    const xml = buildImpostoXml(impostoCsosn102(), ITEM, {
      grupos: MODO_GRUPOS_IMPOSTO.somenteIbsCbs,
      simples: TRIBUTADO,
    });
    expect(xml).toMatch(/^<imposto><IBSCBS>.*<\/IBSCBS><\/imposto>$/);
  });

  it('is never mixed with the regular regime — nor silently wins over it', () => {
    const imposto = impostoCsosn102ComRtc();
    expect(() => buildImpostoXml(imposto, ITEM, { emitRtc: true, simples: TRIBUTADO })).toThrow(
      NFeTributeError,
    );
    expect(() =>
      aggregateTotals([{ item: ITEM, imposto, simples: TRIBUTADO }], {}, { emitRtc: true }),
    ).toThrow(NFeTributeError);
  });

  it('nor with an adjustment item: the totals refuse it as the item builder does', () => {
    const ajuste = {
      cClassTrib: '811003',
      grupo: GRUPO_AJUSTE_RTC.estornoCred,
      vIBS: 1,
      vCBS: 1,
      competApur: null,
    };
    for (const emitRtc of [true, false]) {
      const linha = { item: ITEM, imposto: impostoCsosn102(), ajuste, simples: TRIBUTADO };
      expect(() => aggregateTotals([linha], {}, { emitRtc })).toThrow(/never go together/);
      expect(() =>
        buildImpostoXml(linha.imposto, ITEM, { emitRtc, ajuste, simples: TRIBUTADO }),
      ).toThrow(NFeTributeError);
    }
  });

  it('does not read the item’s regular-regime config', () => {
    const xml = buildImpostoXml(impostoCsosn102ComRtc(), ITEM, { simples: TRIBUTADO });
    expect(xml).not.toContain('<gIBSCBS>');
    expect(xml).toContain('<gTribSN>');
  });
});

describe('aggregateTotals + buildTotalXml — simples', () => {
  const linha = (vProd: number, extra: object = {}) => ({
    item: { vProd, qTrib: 1 },
    imposto: impostoCsosn102(),
    simples: simplesDaLinha(vProd),
    ...extra,
  });

  it('sums the items, sends a zero base and vNFTot = vNF', () => {
    const totals = aggregateTotals([linha(100), linha(1000)]);
    expect(totals.vNF).toBe(1100);
    expect(totals.rtc).toBeUndefined();
    expect(totals.simples).toEqual({
      gTribSN: { vIBSSN: 0.15, vCBSSN: 14.25 },
      vItens: [100, 1000],
    });
    expect(buildTotalXml(totals)).toContain(
      '</ICMSTot><IBSCBSTot><vBCIBSCBS>0.00</vBCIBSCBS><gTribSN><vIBSSN>0.15</vIBSSN>' +
        '<vCBSSN>14.25</vCBSSN></gTribSN></IBSCBSTot><vNFTot>1100.00</vNFTot></total>',
    );
  });

  it('without any simples item the totals are today’s', () => {
    const totals = aggregateTotals([{ item: ITEM, imposto: impostoCsosn102() }]);
    expect(totals).not.toHaveProperty('simples');
    expect(buildTotalXml(totals)).not.toMatch(/IBSCBSTot|vNFTot/);
  });

  it('only non-taxable items: IBSCBSTot goes (1119) without gTribSN (1276)', () => {
    const totals = aggregateTotals([linha(100, { simples: NAO_TRIBUTAVEL })]);
    expect(totals.simples?.gTribSN).toBeNull();
    expect(buildTotalXml(totals)).toContain(
      '<IBSCBSTot><vBCIBSCBS>0.00</vBCIBSCBS></IBSCBSTot><vNFTot>100.00</vNFTot>',
    );
  });

  it('a mix — one item without the group — still gives every item its vItem', () => {
    const totals = aggregateTotals([linha(100), linha(50, { simples: undefined })]);
    expect(totals.simples).toEqual({
      gTribSN: { vIBSSN: 0.01, vCBSSN: 1.3 },
      vItens: [100, 50],
    });
  });

  it('vItem counts discount, freight, ST, FCP-ST and IPI, and adds up to vNF', () => {
    const totals = aggregateTotals(
      [
        linha(100, { imposto: COM_ST_E_IPI, componentes: { vDesc: 10, vFrete: 30 } }),
        linha(200, { componentes: { vDesc: 5.5 } }),
      ],
      { vDesc: 15.5, vFrete: 30 },
    );
    expect(totals.simples?.vItens).toEqual([145, 194.5]); // 100−10+30+18+2+5
    expect(totals.vNF).toBe(339.5);
  });

  it('indTot=0: neither its goods nor its discount take part', () => {
    const totals = aggregateTotals([
      linha(100),
      linha(40, { item: { vProd: 40, qTrib: 1, indTot: '0' }, componentes: { vDesc: 3 } }),
    ]);
    expect(totals.simples?.vItens).toEqual([100, 0]);
    expect(totals.vNF).toBe(100);
  });

  it('a nota de crédito ignores the ICMS-ST and IPI its items do not emit', () => {
    const totals = aggregateTotals(
      [linha(100, { imposto: COM_ST_E_IPI })],
      {},
      { grupos: MODO_GRUPOS_IMPOSTO.somenteIbsCbs },
    );
    expect(totals.simples?.vItens).toEqual([100]);
    expect(totals.vNF).toBe(100);
  });

  it('refuses components that are not the note’s (SEFAZ would answer 1094)', () => {
    expect(() => aggregateTotals([linha(100)], { vFrete: 30 })).toThrow(/vItem add up to 100/);
    // Near-miss: a one-cent difference is a difference.
    expect(() =>
      aggregateTotals([linha(100, { componentes: { vFrete: 29.99 } })], { vFrete: 30 }),
    ).toThrow(/1094/);
  });

  it('names the item whose IPI has a fraction of a cent, the other cause of 1094', () => {
    const comIpi = (vIPI: number) =>
      linha(100, {
        imposto: { ...impostoCsosn102(), configuracaoIPI: { CST: '50', cEnq: '999', vIPI } },
      });
    // Σ of the rounded items is 300,99 or 301,02; the rounded sum is another number.
    expect(() => aggregateTotals([comIpi(0.335), comIpi(0.335), comIpi(0.335)])).toThrow(
      /1094\).*item\(s\) 1, 2, 3 has a fraction of a cent/,
    );
    // Near-miss: whole cents add up, whatever the item count.
    expect(aggregateTotals([comIpi(0.34), comIpi(0.33), comIpi(0.34)]).vNF).toBe(301.01);
    // The other cause does not blame the IPI.
    expect(() => aggregateTotals([linha(100)], { vFrete: 30 })).not.toThrow(/fraction/);
  });
});
