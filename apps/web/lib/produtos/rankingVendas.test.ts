import { describe, expect, it } from 'vitest';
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
  it('asks for the same fiscal days whatever the zone of the computer', () => {
    // 02:59 UTC on the 16th is still the 15th in São Paulo.
    expect(lastDays(30, Date.UTC(2026, 0, 16, 2, 59))).toEqual({
      start: '2025-12-17',
      end: '2026-01-15',
    });
    expect(salesPeriods(single)!.primary).toMatchObject({
      startUs: Date.UTC(2024, 1, 29, 3) * 1000,
      endExclusiveUs: Date.UTC(2024, 2, 1, 3) * 1000,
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
