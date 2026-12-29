import { describe, expect, it } from 'vitest';
import {
  FIN_NFE_OPERACAO_LABELS,
  IND_INTERMED_OPERACAO_LABELS,
  IND_PRES_OPERACAO_LABELS,
  TIPO_NFE,
  TIPO_NFE_LABELS,
  TP_NF_DEBITO,
  TP_NF_DEBITO_LABELS,
  operacaoMeta,
  operacaoSchema,
  tpNFDebitoSchema,
} from './operacao';

const MINIMAL = {
  nome: 'Venda em SP',
  naturezaDaOperacao: 'Venda de mercadoria',
  tipo: TIPO_NFE.saida,
  ehServico: false,
  ehExterior: false,
  ehConsumidorFinal: true,
  cfop: '5102',
  cfopInterestadual: null,
  NCM: '12345678',
  CEST: null,
  unidade: 'UN',
  infCpl: null,
};

describe('operacaoSchema', () => {
  it('accepts a minimal valid operacao and applies defaults', () => {
    const out = operacaoSchema.parse(MINIMAL);
    expect(out).toMatchObject({
      nome: 'Venda em SP',
      tipo: 1,
      padrao: false,
      ativo: true,
      movimentaEstoque: true,
      movimentaIndisponivelEstoque: true,
      ehFiscal: true,
      auditarDevolucaoMarketplace: false,
      indPres: '2',
      indIntermed: '1',
    });
  });

  it('reads a legacy operação without the audit key as opt-out, and keeps an explicit opt-in', () => {
    // Every operação stored before the switch existed has no key at all.
    expect(operacaoSchema.parse(MINIMAL).auditarDevolucaoMarketplace).toBe(false);
    expect(
      operacaoSchema.parse({ ...MINIMAL, auditarDevolucaoMarketplace: true })
        .auditarDevolucaoMarketplace,
    ).toBe(true);
    expect(
      operacaoSchema.safeParse({ ...MINIMAL, auditarDevolucaoMarketplace: 'sim' }).success,
    ).toBe(false);
  });

  it('rejects empty nome', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, nome: '' }).success).toBe(false);
  });

  it('rejects naturezaDaOperacao > 60 chars', () => {
    expect(
      operacaoSchema.safeParse({
        ...MINIMAL,
        naturezaDaOperacao: 'x'.repeat(61),
      }).success,
    ).toBe(false);
  });

  it('rejects NCM > 8 chars', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, NCM: '123456789' }).success).toBe(false);
  });

  it('rejects CEST > 7 chars', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, CEST: '12345678' }).success).toBe(false);
  });

  it('rejects unidade > 6 chars', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, unidade: 'ABCDEFG' }).success).toBe(false);
  });

  it('rejects infCpl > 5000 chars', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, infCpl: 'x'.repeat(5001) }).success).toBe(false);
  });

  it('rejects tipo not in {0,1}', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, tipo: 2 }).success).toBe(false);
  });

  it('rejects unknown indPres value', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, indPres: '7' }).success).toBe(false);
  });

  it('accepts known UFs in estados and estadosDestino', () => {
    const out = operacaoSchema.parse({
      ...MINIMAL,
      estados: ['SP', 'RJ'],
      estadosDestino: ['MG'],
    });
    expect(out.estados).toEqual(['SP', 'RJ']);
  });

  it('rejects invalid UF', () => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, estados: ['ZZ'] }).success).toBe(false);
  });

  // A legacy operação never re-saved after a field joined the Flutter model has
  // NO key for it — `infCpl` missing failed every NF-e emitted under one
  // (2026-12-15). Each key must come out `null`, never `undefined`: Firebase JS
  // SDK v12 rejects `undefined` in addDoc/setDoc.
  it('reads a legacy operação with the nullable strings absent as null', () => {
    const { cfop, cfopInterestadual, NCM, CEST, unidade, infCpl, ...legado } = MINIMAL;
    void [cfop, cfopInterestadual, NCM, CEST, unidade, infCpl];
    const out = operacaoSchema.parse(legado);
    expect(out).toMatchObject({
      cfop: null,
      cfopInterestadual: null,
      NCM: null,
      CEST: null,
      unidade: null,
      infCpl: null,
    });
  });

  it('reads an explicitly undefined infCpl as null (the production error shape)', () => {
    expect(operacaoSchema.parse({ ...MINIMAL, infCpl: undefined }).infCpl).toBeNull();
  });

  it('keeps a stored infCpl and cfop as they are', () => {
    const out = operacaoSchema.parse({ ...MINIMAL, infCpl: 'Devolução ref. NF 123' });
    expect(out.infCpl).toBe('Devolução ref. NF 123');
    expect(out.cfop).toBe('5102');
  });

  // Near-miss: the tolerance is for an ABSENT key only, never a wrong type.
  it.each([
    ['infCpl', 123],
    ['cfop', 5102],
    ['NCM', false],
  ])('still rejects a non-string %s (%j)', (campo, valor) => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, [campo]: valor }).success).toBe(false);
  });
});

describe('operacaoSchema — shared merchandise origin', () => {
  it.each(['0', '1', '2', '3', '4', '5', '6', '7', '8'])(
    'round-trips origin %s without changing its wire value',
    (origem) => {
      expect(operacaoSchema.parse({ ...MINIMAL, origem }).origem).toBe(origem);
    },
  );

  it('preserves an explicitly null origin', () => {
    expect(operacaoSchema.parse({ ...MINIMAL, origem: null }).origem).toBeNull();
  });

  it('keeps an omitted origin absent instead of materializing a default', () => {
    expect(operacaoSchema.parse(MINIMAL)).not.toHaveProperty('origem');
  });

  it('continues to accept an explicitly undefined origin', () => {
    expect(operacaoSchema.parse({ ...MINIMAL, origem: undefined }).origem).toBeUndefined();
  });

  it.each(['9', '00', '', 0, 1, 2, 3, 4, 5, 6, 7, 8])('rejects invalid origin %j', (origem) => {
    expect(operacaoSchema.safeParse({ ...MINIMAL, origem }).success).toBe(false);
  });
});

describe('Operacao enums and labels', () => {
  it('TIPO_NFE_LABELS covers every tipo', () => {
    expect(TIPO_NFE_LABELS[0]).toBeDefined();
    expect(TIPO_NFE_LABELS[1]).toBeDefined();
  });

  it('FIN_NFE_OPERACAO_LABELS covers every value', () => {
    for (const v of [1, 2, 3, 4] as const) {
      expect(FIN_NFE_OPERACAO_LABELS[v]).toBeDefined();
    }
  });

  it('TP_NF_DEBITO names and labels every tipo de débito, up to 09', () => {
    expect(Object.values(TP_NF_DEBITO)).toEqual([...tpNFDebitoSchema.options]);
    expect(Object.keys(TP_NF_DEBITO_LABELS).sort()).toEqual([...tpNFDebitoSchema.options]);
    expect(tpNFDebitoSchema.safeParse('09').success).toBe(true);
    // Near-miss: the next value the NT has not created.
    expect(tpNFDebitoSchema.safeParse('10').success).toBe(false);
  });

  it('IND_PRES_OPERACAO_LABELS covers every value', () => {
    for (const v of ['0', '1', '2', '3', '4', '5', '9'] as const) {
      expect(IND_PRES_OPERACAO_LABELS[v]).toBeDefined();
    }
  });

  it('IND_INTERMED_OPERACAO_LABELS covers every value', () => {
    expect(IND_INTERMED_OPERACAO_LABELS['0']).toBeDefined();
    expect(IND_INTERMED_OPERACAO_LABELS['1']).toBeDefined();
  });
});

describe('operacaoMeta', () => {
  it('targets the operacao collection (singular, Flutter wire name)', () => {
    expect(operacaoMeta.collectionPath).toBe('operacao');
  });

  it('uses the new fiscal BigInt permission bits (byte 9)', () => {
    expect(operacaoMeta.permissions.read).toBe(1n << 72n);
    expect(operacaoMeta.permissions.write).toBe(1n << 73n);
    expect(operacaoMeta.permissions.delete).toBe(1n << 74n);
  });
});
