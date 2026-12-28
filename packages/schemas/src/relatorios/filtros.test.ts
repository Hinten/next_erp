import { afterEach, describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO } from '../pedido/collection/pedido';
import {
  currentMonthDates,
  lastDaysDates,
  normalizeOrderReportFilters,
  reportDateRange,
  salesPeriods,
  type OrderReportFilters,
  type SalesSelection,
} from './filtros';

/** Midnight in São Paulo (UTC-3, no DST since 2019), in µs. */
const midnight = (year: number, month: number, day: number, offsetHours = 3) =>
  Date.UTC(year, month - 1, day, offsetHours) * 1000;
const filters: OrderReportFilters = {
  startUs: 1_000_000,
  endExclusiveUs: 2_000_000,
  estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
  accountIds: [],
  ehSaida: true,
};
const single: SalesSelection = {
  start: '2024-02-29',
  end: '2024-02-29',
  mode: 'periodo',
  accounts: ['shop-a', 'shop-B'],
};

describe('fiscal date range', () => {
  const ambient = process.env.TZ;
  afterEach(() => {
    if (ambient === undefined) delete process.env.TZ;
    else process.env.TZ = ambient;
  });

  it.each(['UTC', 'America/Sao_Paulo', 'Asia/Tokyo'])(
    'includes both complete fiscal days when the process runs in %s',
    (zone) => {
      process.env.TZ = zone;
      expect(reportDateRange('2026-09-01', '2026-09-30')).toEqual({
        startUs: midnight(2026, 9, 1),
        endExclusiveUs: midnight(2026, 10, 1),
      });
    },
  );

  it('starts at 01:00 on the 2018 day whose midnight the clock change skipped', () => {
    // DST began on 2018-11-04: 00:00 jumped to 01:00 (UTC-2), which is 03:00 UTC.
    const day = reportDateRange('2018-11-04', '2018-11-04')!;
    expect(day).toEqual({
      startUs: midnight(2018, 11, 4),
      endExclusiveUs: midnight(2018, 11, 5, 2),
    });
    // No gap and no overlap with the day before.
    expect(reportDateRange('2018-11-03', '2018-11-03')!.endExclusiveUs).toBe(day.startUs);
  });

  it('refuses missing, impossible and inverted dates', () => {
    expect(reportDateRange(null, '2026-03-01')).toBeNull();
    expect(reportDateRange('2026-03-01', '')).toBeNull();
    expect(reportDateRange('2026-02-30', '2026-03-01')).toBeNull();
    expect(reportDateRange('2026-02-28', '2026-02-30')).toBeNull();
    expect(reportDateRange('2026-09-02', '2026-09-01')).toBeNull();
  });

  it('takes today from the fiscal calendar, not from UTC', () => {
    // 2026-02-01 01:30 UTC is still 31 January in São Paulo.
    const now = Date.UTC(2026, 1, 1, 1, 30);
    expect(currentMonthDates(now)).toEqual({ start: '2026-01-01', end: '2026-01-31' });
    expect(lastDaysDates(1, now)).toEqual({ start: '2026-01-31', end: '2026-01-31' });
  });

  it.each([
    [30, '2025-12-17'],
    [60, '2025-11-17'],
    [90, '2025-10-18'],
  ])('uses exactly %i dates including today', (days, start) => {
    expect(lastDaysDates(days, Date.UTC(2026, 0, 16, 2, 59))).toEqual({ start, end: '2026-01-15' });
  });
});

describe('order filters', () => {
  it('canonicalizes set order while retaining different selected accounts and states', () => {
    expect(normalizeOrderReportFilters({ ...filters, accountIds: ['b', 'a', 'a'] })).toEqual({
      ...filters,
      estados: [ESTADO_PEDIDO.finalizado, ESTADO_PEDIDO.pago],
      accountIds: ['a', 'b'],
    });
    expect(normalizeOrderReportFilters({ ...filters, accountIds: ['01', '1'] }).accountIds).toEqual(
      ['01', '1'],
    );
    expect(() => normalizeOrderReportFilters({ ...filters, accountIds: ['a/b'] })).toThrow('Conta');
    expect(() =>
      normalizeOrderReportFilters({ ...filters, endExclusiveUs: filters.startUs }),
    ).toThrow('período');
  });
});

describe('sales periods', () => {
  it('counts paid and completed outgoing orders of the selected accounts', () => {
    expect(salesPeriods(single)).toMatchObject({
      primary: {
        ehSaida: true,
        estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
        accountIds: single.accounts,
        startUs: midnight(2024, 2, 29),
        endExclusiveUs: midnight(2024, 3, 1),
      },
      primaryDates: { start: '2024-02-29', end: '2024-02-29' },
      comparison: null,
      comparisonDates: null,
    });
  });

  it('switches or compares calendar years and clamps February 29 to February 28', () => {
    const current = salesPeriods(single)!;
    const prior = salesPeriods({ ...single, mode: 'anterior' })!;
    const priorDates = { start: '2023-02-28', end: '2023-02-28' };
    expect(prior.label).toBe('28/02/2023 a 28/02/2023');
    expect(prior.primary.startUs).toBe(midnight(2023, 2, 28));
    expect(prior.primaryDates).toEqual(priorDates);
    expect(prior.comparison).toBeNull();
    expect(salesPeriods({ ...single, mode: 'comparar' })).toMatchObject({
      primary: current.primary,
      comparison: prior.primary,
      comparisonDates: priorDates,
    });
  });
});
