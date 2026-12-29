import { describe, expect, it } from 'vitest';

import { CRT } from '../imposto/tribute';
import {
  FIN_NFE_OPERACAO,
  TIPO_NFE,
  TP_NF_CREDITO,
  TP_NF_DEBITO,
  operacaoSchema,
  type FinNFeOperacao,
} from '../operacao';
import { APURACAO_ESTADO, simplesNacionalConfigSchema } from '../simplesNacionalConfig';
import { aliquotaEfetiva, sinalDe } from './aliquota';
import { C_ATIV_SN, C_ATIV_SN_LABELS, cAtivSNSchema } from './cAtivSN';
import {
  ALIQUOTA_EFETIVA_ANEXO_I,
  C_ATIV_SN_DA_FILIAL,
  MODO_IBS_CBS_SIMPLES,
  RECUSA_IBS_CBS_SIMPLES,
  RECUSA_IBS_CBS_SIMPLES_LABELS,
  RECUSA_ITEM_IBS_CBS_SIMPLES,
  RECUSA_ITEM_IBS_CBS_SIMPLES_LABELS,
  aliquotaCabeNoAnexoI,
  espelharIbsCbsSimples,
  ibsCbsSimplesDoItem,
  modoIbsCbsSimples,
  partilhaIbsCbsAnexoI,
  resolverIbsCbsSimples,
  type ConfigIbsCbsSimples,
} from './ibsCbsNaNota';

const LIGADO: ConfigIbsCbsSimples = {
  enviarIbsCbsNaNfe: true,
  cAtivSN: C_ATIV_SN.mercadoriaAnexoI,
  anexo: 'I',
  aliquotaDeclarada: 0.0845,
  rbt12: null,
};
const resolver = (over: Partial<ConfigIbsCbsSimples> = {}, ano = 2027, rtc = false) =>
  resolverIbsCbsSimples({
    config: { ...LIGADO, ...over },
    emitirReformaTributaria: rtc,
    ano,
  });

/** RBT12 R$ 1.000.000 → 8,45 % → CBS 1,2954 %, IBS 0,0144 %. */
const NOTA = { cAtivSNPadrao: C_ATIV_SN.mercadoriaAnexoI, pIBSSN: 0.0144, pCBSSN: 1.2954 } as const;
const COMPONENTES = { vProd: 100, vDesc: 0, vFrete: 0, vSeg: 0, vOutro: 0 };
const doItem = (over: Partial<Parameters<typeof ibsCbsSimplesDoItem>[0]> = {}) =>
  ibsCbsSimplesDoItem({
    nota: NOTA,
    cAtivSNOperacao: null,
    crt: CRT.simplesNacional,
    classificacao: null,
    componentes: COMPONENTES,
    ...over,
  });

describe('stored fields', () => {
  it('an old Simples document reads as switched OFF, code 01, no month', () => {
    const c = simplesNacionalConfigSchema.parse({ anexo: 'I', aliquotaDeclarada: 0.0845 });
    expect(c.enviarIbsCbsNaNfe).toBe(false);
    expect(c.cAtivSN).toBe('01');
    expect(c.competenciaAliquotaDeclarada).toBeNull();
    expect(
      resolverIbsCbsSimples({ config: c, emitirReformaTributaria: false, ano: 2027 }).tipo,
    ).toBe('desligado');
  });

  it('an old operação has no code of its own', () => {
    expect(operacaoSchema.shape.cAtivSN.parse(undefined)).toBeNull();
    expect(operacaoSchema.shape.cAtivSN.safeParse('05').success).toBe(false);
  });

  it('every code has a name and a label', () => {
    expect(Object.values(C_ATIV_SN).sort()).toEqual([...cAtivSNSchema.options].sort());
    expect(Object.keys(C_ATIV_SN_LABELS).sort()).toEqual([...cAtivSNSchema.options].sort());
  });
});

describe('partilhaIbsCbsAnexoI', () => {
  it('2027 and 2028: CBS 15,33 %, IBS 0,17 %', () => {
    expect(partilhaIbsCbsAnexoI(2027)).toEqual({ cbs: 0.1533, ibs: 0.0017 });
    expect(partilhaIbsCbsAnexoI(2028)).toEqual({ cbs: 0.1533, ibs: 0.0017 });
  });

  it('the years on either side have none — 2029 changes the IBS share', () => {
    expect(partilhaIbsCbsAnexoI(2026)).toBeNull();
    expect(partilhaIbsCbsAnexoI(2029)).toBeNull();
  });
});

describe('resolverIbsCbsSimples', () => {
  it('no document, or the switch off, is off — whatever else is wrong', () => {
    expect(
      resolverIbsCbsSimples({ config: null, emitirReformaTributaria: true, ano: 2020 }),
    ).toEqual({ tipo: 'desligado' });
    expect(
      resolver({ enviarIbsCbsNaNfe: false, aliquotaDeclarada: null, anexo: 'II' }, 2020, true),
    ).toEqual({ tipo: 'desligado' });
  });

  it('worked example: RBT12 R$ 1.000.000 → 8,45 % → CBS 1,2954 %, IBS 0,0144 %', () => {
    const r = aliquotaEfetiva('I', 1_000_000, 2027);
    if (!r.ok) throw new Error('expected a rate');
    expect(resolver({ aliquotaDeclarada: r.aliquotaEfetiva })).toEqual({
      tipo: 'ligado',
      nota: NOTA,
    });
  });

  it.each([
    ['no rate', { aliquotaDeclarada: null }, 2027, false, 'semAliquota'],
    ['Anexo II', { anexo: 'II' }, 2027, false, 'anexoNaoSuportado'],
    ['a year without a split', {}, 2029, false, 'anoSemPartilha'],
    ['the regular-regime switch on too', {}, 2027, true, 'reformaTributariaLigada'],
    ['a mistyped rate', { aliquotaDeclarada: 0.845 }, 2027, false, 'aliquotaForaDoAnexoI'],
    // The rate alone (9,45 %) also exists in band 5: only the revenue tells.
    [
      'band 6',
      { aliquotaDeclarada: 0.0945, rbt12: 4_000_000 },
      2027,
      false,
      'receitaAcimaDaFaixa5',
    ],
    ['one cent into band 6', { rbt12: 3_600_000.01 }, 2027, false, 'receitaAcimaDaFaixa5'],
    ['code 90 as the filial’s own', { cAtivSN: '90' }, 2027, false, 'atividadeDaFilialNaoEhVenda'],
    ['code 03 as the filial’s own', { cAtivSN: '03' }, 2027, false, 'atividadeDaFilialNaoEhVenda'],
  ] as const)('refuses %s', (_, over, ano, rtc, motivo) => {
    expect(resolver(over, ano, rtc)).toEqual({ tipo: 'recusado', motivos: [motivo] });
  });

  it('states the informed rate, never the one the monthly job published', () => {
    const publicada = (aliquotaDeclarada: number | null) =>
      resolverIbsCbsSimples({
        config: simplesNacionalConfigSchema.parse({
          ...LIGADO,
          aliquotaDeclarada,
          rbt12: 1_000_000,
          aliquotaEfetiva: 0.0845,
          estadoApuracao: APURACAO_ESTADO.vigente,
        }),
        emitirReformaTributaria: false,
        ano: 2027,
      });
    expect(publicada(0.04)).toMatchObject({ tipo: 'ligado', nota: { pCBSSN: 0.6132 } });
    expect(publicada(null)).toEqual({ tipo: 'recusado', motivos: ['semAliquota'] });
  });

  it('the top of band 5, or no revenue computed yet, is not band 6', () => {
    expect(resolver({ rbt12: 3_600_000 }).tipo).toBe('ligado');
    expect(resolver({ rbt12: null }).tipo).toBe('ligado');
  });

  it('01 and 02 are the codes a filial may have', () => {
    expect(C_ATIV_SN_DA_FILIAL).toEqual(['01', '02']);
    expect(resolver({ cAtivSN: C_ATIV_SN.demaisBensSemIcmsAnexoI }).tipo).toBe('ligado');
  });

  it('reports every reason at once', () => {
    expect(resolver({ aliquotaDeclarada: null, anexo: 'II' }, 2029, true)).toEqual({
      tipo: 'recusado',
      motivos: [
        RECUSA_IBS_CBS_SIMPLES.reformaTributariaLigada,
        RECUSA_IBS_CBS_SIMPLES.anexoNaoSuportado,
        RECUSA_IBS_CBS_SIMPLES.anoSemPartilha,
        RECUSA_IBS_CBS_SIMPLES.semAliquota,
      ],
    });
  });

  it('a rate of zero is a mistyped rate, not a missing one', () => {
    expect(resolver({ aliquotaDeclarada: 0 })).toEqual({
      tipo: 'recusado',
      motivos: [RECUSA_IBS_CBS_SIMPLES.aliquotaForaDoAnexoI],
    });
  });
});

describe('aliquotaCabeNoAnexoI — both edges, from both sides', () => {
  it('is band 1 to the top of band 5', () => {
    expect(ALIQUOTA_EFETIVA_ANEXO_I.min).toBe(0.04);
    expect(ALIQUOTA_EFETIVA_ANEXO_I.max).toBeCloseTo(0.11875, 12);
    const topo = aliquotaEfetiva('I', 3_600_000, 2027);
    expect(topo.ok && aliquotaCabeNoAnexoI(topo.aliquotaEfetiva)).toBe(true);
  });

  it.each([
    [0.04, true],
    [0.039999, false],
    [0.11875, true],
    [0.118751, false],
  ])('%d → %s', (aliquota, cabe) => {
    expect(aliquotaCabeNoAnexoI(aliquota)).toBe(cabe);
  });
});

describe('modoIbsCbsSimples', () => {
  const modo = (
    finNFe: FinNFeOperacao,
    over: Partial<Parameters<typeof modoIbsCbsSimples>[0]> = {},
  ) =>
    modoIbsCbsSimples({
      tpNF: TIPO_NFE.saida,
      finNFe,
      tpNFCredito: null,
      tpNFDebito: null,
      ...over,
    });
  const ENTRADA = { tpNF: TIPO_NFE.entrada };

  it('a sale and a complementar are calculated', () => {
    expect(modo(FIN_NFE_OPERACAO.normal)).toBe(MODO_IBS_CBS_SIMPLES.calculado);
    expect(modo(FIN_NFE_OPERACAO.complementar)).toBe(MODO_IBS_CBS_SIMPLES.calculado);
  });

  it('the same finalidades as an entrada are no sale: only code 90 may state them', () => {
    for (const finNFe of [FIN_NFE_OPERACAO.normal, FIN_NFE_OPERACAO.complementar]) {
      expect(modo(finNFe, ENTRADA)).toBe(MODO_IBS_CBS_SIMPLES.soComCodigo90);
      // The revenue rule agrees: the Simples counts nothing of it.
      expect(sinalDe(TIPO_NFE.entrada, finNFe)).toBe(0);
    }
  });

  it('a return and a refused delivery (crédito 03/06) copy the sale', () => {
    const { retornoRecusaTotal, retornoRecusaParcial } = TP_NF_CREDITO;
    for (const direcao of [ENTRADA, {}]) {
      expect(modo(FIN_NFE_OPERACAO.devolucao, direcao)).toBe(MODO_IBS_CBS_SIMPLES.espelho);
    }
    for (const tpNFCredito of [retornoRecusaTotal, retornoRecusaParcial]) {
      expect(modo(FIN_NFE_OPERACAO.credito, { ...ENTRADA, tpNFCredito })).toBe('espelho');
    }
  });

  it('so does the refusal this filial issues as the buyer (débito 09)', () => {
    const tpNFDebito = TP_NF_DEBITO.retornoRecusaParcial;
    expect(modo(FIN_NFE_OPERACAO.debito, { tpNFDebito })).toBe(MODO_IBS_CBS_SIMPLES.espelho);
  });

  it('near-miss: another crédito, or a débito, is not a copy', () => {
    const tpNFCredito = TP_NF_CREDITO.reducaoValores;
    expect(modo(FIN_NFE_OPERACAO.credito, { tpNFCredito })).toBe('naoSuportado');
    expect(modo(FIN_NFE_OPERACAO.credito)).toBe('naoSuportado');
    const tpNFDebito = TP_NF_DEBITO.perdaEstoque;
    expect(modo(FIN_NFE_OPERACAO.debito, { tpNFDebito })).toBe('naoSuportado');
    expect(modo(FIN_NFE_OPERACAO.debito)).toBe('naoSuportado');
  });

  it('an ajuste carries no IBSCBS (cStat 1307)', () => {
    expect(modo(FIN_NFE_OPERACAO.ajuste)).toBe(MODO_IBS_CBS_SIMPLES.ausente);
  });
});

describe('ibsCbsSimplesDoItem', () => {
  it('worked example: a R$ 100,00 item shows R$ 1,30 of CBS and R$ 0,01 of IBS', () => {
    expect(doItem()).toEqual({
      ok: true,
      item: {
        cAtivSN: '01',
        CST: '000',
        cClassTrib: '000001',
        gTribSN: { pIBSSN: 0.0144, vIBSSN: 0.01, pCBSSN: 1.2954, vCBSSN: 1.3 },
      },
    });
  });

  it('the base is price − discount + freight, insurance and other charges', () => {
    const r = doItem({
      componentes: { vProd: 1000, vDesc: 100, vFrete: 30, vSeg: 5, vOutro: 65 },
    });
    // 1000,00 of base: 12,954 → 12,95 and 0,144 → 0,14.
    expect(r.ok && r.item.gTribSN).toMatchObject({ vCBSSN: 12.95, vIBSSN: 0.14 });
  });

  it('the value comes from the 4-decimal percent the XML shows', () => {
    // 8,45 % × 15,33 % is 1,295385 %; on R$ 100.000 the unrounded rate would give 1295,39.
    const r = doItem({ componentes: { ...COMPONENTES, vProd: 100_000 } });
    expect(r.ok && r.item.gTribSN?.vCBSSN).toBe(1295.4);
  });

  it('the operação’s code wins over the filial’s, and 90 states no tax', () => {
    expect(doItem({ cAtivSNOperacao: C_ATIV_SN.naoTributavel })).toEqual({
      ok: true,
      item: { cAtivSN: '90', CST: '410', cClassTrib: '410999', gTribSN: null },
    });
    expect(doItem({ cAtivSNOperacao: C_ATIV_SN.demaisBensSemIcmsAnexoI })).toMatchObject({
      item: { cAtivSN: '02', CST: '000' },
    });
  });

  it('a saved classification wins over the default', () => {
    expect(doItem({ classificacao: { CST: '200', cClassTrib: '200028' } })).toMatchObject({
      item: { CST: '200', cClassTrib: '200028', gTribSN: { vCBSSN: 1.3 } },
    });
    expect(
      doItem({
        cAtivSNOperacao: C_ATIV_SN.naoTributavel,
        classificacao: { CST: '410', cClassTrib: '410002' },
      }),
    ).toMatchObject({ item: { cAtivSN: '90', cClassTrib: '410002', gTribSN: null } });
  });

  it('a non-taxed CST under a sales code keeps the code and sends no tax', () => {
    expect(doItem({ classificacao: { CST: '410', cClassTrib: '410004' } })).toEqual({
      ok: true,
      item: { cAtivSN: '01', CST: '410', cClassTrib: '410004', gTribSN: null },
    });
  });

  it('an empty saved classification is the same as none', () => {
    expect(doItem({ classificacao: { CST: '', cClassTrib: null } })).toEqual(doItem());
  });

  it.each([
    ['half a classification', { classificacao: { CST: '000' } }, 'classificacaoIncompleta'],
    [
      'a CST and cClassTrib that disagree',
      { classificacao: { CST: '000', cClassTrib: '410999' } },
      'classificacaoIncompleta',
    ],
    [
      'a suspended operation (550), which the CST table cannot tell from a sale',
      { classificacao: { CST: '550', cClassTrib: '550001' } },
      'cstNaoSuportado',
    ],
    [
      'monofásica (620)',
      { classificacao: { CST: '620', cClassTrib: '620001' } },
      'cstNaoSuportado',
    ],
    [
      'code 90 with a taxed CST',
      {
        cAtivSNOperacao: C_ATIV_SN.naoTributavel,
        classificacao: { CST: '000', cClassTrib: '000001' },
      },
      'naoTributavelComCstTributado',
    ],
    ['code 03', { cAtivSNOperacao: '03' }, 'atividadeNaoSuportada'],
    ['code 04', { cAtivSNOperacao: '04' }, 'atividadeNaoSuportada'],
    ['CRT 2', { crt: CRT.simplesNacionalExcessoSublimite }, 'crtNaoSuportado'],
    ['CRT 3', { crt: CRT.regimeNormal }, 'crtNaoSuportado'],
    ['no ICMS config', { crt: null }, 'crtNaoSuportado'],
  ] as const)('refuses %s', (_, over, motivo) => {
    expect(doItem(over)).toEqual({ ok: false, motivo });
  });
});

it('every refusal has a sentence for the operator', () => {
  expect(Object.keys(RECUSA_IBS_CBS_SIMPLES_LABELS).sort()).toEqual(
    Object.values(RECUSA_IBS_CBS_SIMPLES).sort(),
  );
  expect(Object.keys(RECUSA_ITEM_IBS_CBS_SIMPLES_LABELS).sort()).toEqual(
    Object.values(RECUSA_ITEM_IBS_CBS_SIMPLES).sort(),
  );
});

describe('espelharIbsCbsSimples', () => {
  const ORIGEM = {
    cAtivSN: C_ATIV_SN.mercadoriaAnexoI,
    CST: '000',
    cClassTrib: '000001',
    gTribSN: { pIBSSN: 0.0144, vIBSSN: 0.04, pCBSSN: 1.2954, vCBSSN: 3.89 },
  };

  it('a full return is the sale item itself', () => {
    expect(espelharIbsCbsSimples(ORIGEM, 3, 3)).toEqual(ORIGEM);
  });

  it('a partial one keeps codes and rates, and takes its share of the values', () => {
    expect(espelharIbsCbsSimples(ORIGEM, 3, 1)).toEqual({
      ...ORIGEM,
      gTribSN: { pIBSSN: 0.0144, vIBSSN: 0.01, pCBSSN: 1.2954, vCBSSN: 1.3 },
    });
  });

  it('an item that is not taxed stays so', () => {
    const isento = { ...ORIGEM, cAtivSN: C_ATIV_SN.naoTributavel, CST: '410', gTribSN: null };
    expect(espelharIbsCbsSimples(isento, 3, 1)).toEqual(isento);
  });

  it('refuses a quantity that is not part of what was sold', () => {
    expect(espelharIbsCbsSimples(ORIGEM, 3, 3.0001)).toBeNull();
    expect(espelharIbsCbsSimples(ORIGEM, 3, 0)).toBeNull();
    expect(espelharIbsCbsSimples(ORIGEM, 3, Number.NaN)).toBeNull();
  });
});
