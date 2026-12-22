import { describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import type { TopProductsDiagnostic } from '@/lib/reports/topProducts';
import {
  catalogDiagnostics,
  lastDays,
  parseSalesSelection,
  salesChange,
  salesPeriods,
  type SalesSelection,
} from './rankingVendas';

const single: SalesSelection = {
  start: '2024-02-29',
  end: '2024-02-29',
  mode: 'periodo',
  accounts: ['shop-a', 'shop-B'],
};

describe('catalog sales ranges', () => {
  it.each([
    [30, '2025-12-17'],
    [60, '2025-11-17'],
    [90, '2025-10-18'],
  ] as const)('uses exactly %i local dates including today', (days, start) => {
    expect(lastDays(days, new Date(2026, 0, 15, 23, 59))).toEqual({ start, end: '2026-01-15' });
  });
  it('switches or compares calendar years and clamps February 29 to February 28', () => {
    const current = salesPeriods(single)!;
    const prior = salesPeriods({ ...single, mode: 'anterior' })!;
    expect(current.primary).toEqual({
      ehSaida: true,
      estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
      accountIds: single.accounts,
      startUs: new Date(2024, 1, 29).getTime() * 1000,
      endExclusiveUs: new Date(2024, 2, 1).getTime() * 1000,
    });
    expect(current.comparison).toBeNull();
    expect(prior.label).toBe('28/02/2023 a 28/02/2023');
    expect(prior.primary.startUs).toBe(new Date(2023, 1, 28).getTime() * 1000);
    expect(prior.comparison).toBeNull();
    expect(salesPeriods({ ...single, mode: 'comparar' })).toMatchObject({
      primary: current.primary,
      comparison: prior.primary,
    });
  });
  it('round-trips the URL value and rejects unreadable filters, invalid dates and account paths', () => {
    expect(parseSalesSelection(JSON.stringify(single))).toEqual(single);
    expect(parseSalesSelection('{')).toBeNull();
    for (const invalid of [
      { end: '2024-02-28' },
      { start: '2023-02-29' },
      { accounts: ['accounts/1'] },
      { mode: 'invalid' },
    ]) {
      expect(parseSalesSelection(JSON.stringify({ ...single, ...invalid }))).toBeNull();
    }
  });
  it('distinguishes new items from unchanged, growing and declining quantities', () => {
    expect(salesChange(7, 0)).toBe('Sem base');
    expect(salesChange(4, 4)).toBe('0%');
    expect(salesChange(4.5, 4)).toBe('+12,5%');
    expect(salesChange(3, 4)).toBe('-25%');
  });
});

describe('catalog sales diagnostics', () => {
  const item = (
    kind: TopProductsDiagnostic['kind'],
    produtoId: string | null,
  ): TopProductsDiagnostic => ({ kind, produtoId, quantidade: 1, message: kind });

  it('hides what no catalog row can show: deleted products and unlinked lines', () => {
    expect(
      catalogDiagnostics([
        item('missing-product', 'deleted'),
        item('unlinked-items', null),
        item('invalid-quantity', null),
      ]),
    ).toEqual([]);
  });

  it('keeps every diagnostic that changes a listed product, including near-misses', () => {
    const kept = [
      item('invalid-kit', 'kit'),
      item('nested-kit', 'kit'),
      item('invalid-product', 'variant'),
      // Same kind as a hidden unlinked line, but bound to a real product.
      item('invalid-quantity', 'simple'),
    ];
    expect(catalogDiagnostics([item('missing-product', 'deleted'), ...kept])).toEqual(kept);
  });
});
