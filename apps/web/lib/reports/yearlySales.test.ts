import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO, type VendasPeriodo } from '@delfrance/schemas';
import { compareSales, growth, salesPresets, valueOfMetric } from './yearlySales';

const report: VendasPeriodo = {
  geradoEm: Date.parse('2026-03-01T15:00Z'),
  operacoesNaoResolvidas: 0,
  valoresInvalidos: 0,
  contas: ['a', 'b'].map((id) => ({
    id,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
    nome: 'Store',
    ativa: id === 'a',
  })),
  linhas: [
    { dia: '2025-02-28', conta: 'a', anterior: false, bruto: 12030, devolucoes: 0, pedidos: 2 },
    { dia: '2025-03-01', conta: 'b', anterior: false, bruto: 0, devolucoes: 1500, pedidos: 0 },
    { dia: '2025-03-01', conta: null, anterior: false, bruto: 500, devolucoes: 0, pedidos: 1 },
    { dia: '2024-02-29', conta: 'a', anterior: true, bruto: 8000, devolucoes: 0, pedidos: 1 },
    { dia: '2024-03-01', conta: 'b', anterior: true, bruto: 1150, devolucoes: 50, pedidos: 1 },
  ],
};
const dates = { inicio: '2025-02-28', fim: '2025-03-01' };
describe('period comparison', () => {
  it('prefers completed local days across month and year boundaries', () => {
    expect(salesPresets(Date.parse('2025-01-01T15:00Z'))['Até ontem']).toEqual({
      inicio: '2024-12-01',
      fim: '2024-12-31',
    });
    const presets = salesPresets(Date.parse('2024-03-02T02:30Z'));
    expect(presets['Até ontem']).toEqual({ inicio: '2024-02-01', fim: '2024-02-29' });
    expect(presets['Últimos 7 dias'].inicio).toBe('2024-02-23');
    expect(presets['Últimos 30 dias'].inicio).toBe('2024-01-31');
    expect(presets.Hoje.inicio).toBe('2024-03-01');
  });
  it('reconciles days, months and platforms including unknown stores, negative days and prior-only leap day', () => {
    const data = compareSales(report, dates, null, null);
    expect(data.total.current).toEqual({
      liquido: 11030,
      bruto: 12530,
      pedidos: 3,
      devolucoes: 1500,
    });
    expect(data.days.map((d) => d.current.liquido)).toEqual([12030, 0, -1000]);
    expect(data.days[1]?.hasCurrent).toBe(false);
    expect(data.months.map((d) => d.previous.liquido)).toEqual([8000, 1100]);
    for (const rows of [data.days, data.months, data.markets]) {
      for (const side of ['current', 'previous'] as const) {
        expect(rows.reduce((sum, r) => sum + r[side].liquido, 0)).toBe(data.total[side].liquido);
      }
    }
    expect(data.labels.get('a')?.name).not.toEqual(data.labels.get('b')?.name);
    expect(data.labels.get('')?.market).toBe('Sem canal identificado');
    expect(valueOfMetric(data.total.current, 'ticket')).toBeCloseTo(4177);
    expect(valueOfMetric(data.total.current, 'taxa')).toBe(1500 / 12530);
    expect(compareSales(report, dates, 'Mercado Livre', null).total.current.liquido).toBe(10530);
    expect(compareSales(report, dates, null, 'b').total.current.liquido).toBe(-1500);
    expect(growth(20, 0)).toBeNull();
    expect(growth(20, -1)).toBeNull();
    expect(growth(20, 10)).toBe(1);
  });
});
