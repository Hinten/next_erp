import { describe, expect, it, vi } from 'vitest';
import type { OrderReportFilters } from './filtros';
import {
  aggregateTopProducts,
  isTopProductsReport,
  loadTopProducts,
  readInBatches,
  topProductsGroupFromResult,
  type TopProductsProduct,
  type TopProductsSaleGroup,
} from './maisVendidos';

const group = (
  produtoId: string | null,
  quantidade: number,
  invalidLines = 0,
): TopProductsSaleGroup => ({ produtoId, quantidade, invalidLines });
const products = (data: Record<string, TopProductsProduct>) => new Map(Object.entries(data));

describe('aggregate rows', () => {
  it('validates aggregate quantities and invalid-line counts at the wire boundary', () => {
    expect(
      topProductsGroupFromResult({ produtoId: 'p', quantidade: 2.5, invalidLines: 1 }),
    ).toEqual(group('p', 2.5, 1));
    expect(
      topProductsGroupFromResult({ produtoId: 'NONE', quantidade: 3, invalidLines: 0 }),
    ).toEqual(group(null, 3));
    expect(topProductsGroupFromResult({ produtoId: '', quantidade: 3, invalidLines: 0 })).toEqual(
      group(null, 3),
    );
    for (const quantidade of [-1, NaN, Infinity, '3', null]) {
      expect(() =>
        topProductsGroupFromResult({ produtoId: 'p', quantidade, invalidLines: 0 }),
      ).toThrow('inválida');
    }
    expect(() =>
      topProductsGroupFromResult({ produtoId: 'p', quantidade: 1, invalidLines: 0.5 }),
    ).toThrow('inválida');
  });
});

describe('kit expansion and parent ranking', () => {
  it('combines variations before ranking and uses IDs rather than display names for identity', () => {
    const report = aggregateTopProducts(
      [group('a', 4), group('b', 4), group('c', 7)],
      products({
        a: { paiId: 'same-parent' },
        b: { paiId: 'same-parent' },
        c: { paiId: 'other-parent' },
      }),
    );
    expect(report.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([
      ['same-parent', 8],
      ['other-parent', 7],
    ]);
    expect(report.rows[0]!.variations).toEqual([
      { produtoId: 'a', quantidade: 4 },
      { produtoId: 'b', quantidade: 4 },
    ]);
  });

  it('multiplies every kit component, merges direct sales, and treats virtual kits equally', () => {
    const report = aggregateTopProducts(
      [group('kit', 2), group('virtual', 1), group('blue', 4)],
      products({
        kit: { ehKit: true, componentesKit: { blue: { quantidade: 3, limitarEstoque: false } } },
        virtual: { ehKit: true, ehKitVirtual: true, componentesKit: { red: { quantidade: 2 } } },
        blue: { paiId: 'shirt' },
        red: { paiId: 'shirt' },
      }),
    );
    expect(report.rows).toEqual([
      {
        produtoId: 'shirt',
        quantidade: 12,
        variations: [
          { produtoId: 'blue', quantidade: 10 },
          { produtoId: 'red', quantidade: 2 },
        ],
      },
    ]);
    expect(report.diagnostics).toEqual([]);
  });

  it('keeps standalone, family-of-one, missing product and missing-parent quantities', () => {
    const report = aggregateTopProducts(
      [group('standalone', 2), group('only-child', 3), group('deleted', 4)],
      products({
        standalone: {},
        'only-child': { paiId: 'missing-parent' },
      }),
    );
    expect(report.rows.map((row) => row.produtoId)).toEqual([
      'deleted',
      'missing-parent',
      'standalone',
    ]);
    expect(report.totalQuantidade).toBe(9);
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'missing-product', produtoId: 'deleted', quantidade: 4 }),
    );
  });

  it('retains known component quantity when its catalog document was deleted', () => {
    const report = aggregateTopProducts(
      [group('kit', 2)],
      products({
        kit: { ehKit: true, componentesKit: { deleted: { quantidade: 3 } } },
      }),
    );
    expect(report.rows[0]).toEqual({
      produtoId: 'deleted',
      quantidade: 6,
      variations: [{ produtoId: 'deleted', quantidade: 6 }],
    });
    expect(report.diagnostics[0]).toMatchObject({ kind: 'missing-product', produtoId: 'deleted' });
  });

  it('diagnoses invalid recipes and nested kits without counting the kit itself or recursing', () => {
    const report = aggregateTopProducts(
      [group('empty', 2), group('bad', 1), group('outer', 3)],
      products({
        empty: { ehKit: true },
        bad: {
          ehKit: true,
          componentesKit: {
            valid: { quantidade: 2 },
            invalid: { quantidade: NaN },
            junk: null,
          },
        },
        outer: { ehKit: true, componentesKit: { inner: { quantidade: 2 } } },
        valid: {},
        inner: { ehKit: true, componentesKit: { valid: { quantidade: 100 } } },
      }),
    );
    expect(report.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([['valid', 2]]);
    expect(report.diagnostics.map((diagnostic) => diagnostic.kind)).toEqual([
      'invalid-kit',
      'invalid-kit',
      'nested-kit',
    ]);
  });

  it.each([0.5, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid kit recipe quantity %s while retaining fractional sales',
    (quantity) => {
      const report = aggregateTopProducts(
        [group('kit', 1.5)],
        products({
          kit: {
            ehKit: true,
            componentesKit: { valid: { quantidade: 2 }, invalid: { quantidade: quantity } },
          },
          valid: {},
          invalid: {},
        }),
      );
      expect(report.rows).toEqual([
        { produtoId: 'valid', quantidade: 3, variations: [{ produtoId: 'valid', quantidade: 3 }] },
      ]);
      expect(report.diagnostics).toEqual([
        expect.objectContaining({ kind: 'invalid-kit', produtoId: 'kit', quantidade: 1.5 }),
      ]);
    },
  );

  it('handles unlinked items, invalid source lines, zero units and deterministic quantity ties', () => {
    const report = aggregateTopProducts(
      [group(null, 99), group('b', 1.5), group('a', 1.5, 1), group('zero', 0)],
      products({ a: {}, b: {} }),
    );
    expect(report.rows.map((row) => row.produtoId)).toEqual(['a', 'b']);
    expect(report.totalQuantidade).toBe(3);
    expect(report.diagnostics.map((diagnostic) => diagnostic.kind)).toEqual([
      'unlinked-items',
      'invalid-quantity',
    ]);
  });
});

describe('persisted reports', () => {
  it('accepts typed report data and rejects corrupt cache payloads and unsafe photo URLs', () => {
    const report = aggregateTopProducts([group('p', 2)], products({ p: {} }));
    expect(isTopProductsReport(report)).toBe(true);
    const fractional = aggregateTopProducts(
      [group('a', 0.1), group('b', 0.2), group('c', 0.3)],
      products({
        a: { paiId: 'parent' },
        b: { paiId: 'parent' },
        c: { paiId: 'parent' },
      }),
    );
    expect(isTopProductsReport(fractional)).toBe(true);
    expect(
      isTopProductsReport({
        ...fractional,
        rows: [{ ...fractional.rows[0], quantidade: 0.6001 }],
        totalQuantidade: 0.6001,
      }),
    ).toBe(false);
    expect(isTopProductsReport({ ...report, totalQuantidade: Infinity })).toBe(false);
    expect(isTopProductsReport({ ...report, totalQuantidade: 3 })).toBe(false);
    expect(
      isTopProductsReport({
        ...report,
        rows: [...report.rows, ...report.rows],
        totalQuantidade: 4,
      }),
    ).toBe(false);
    expect(isTopProductsReport({ ...report, diagnostics: [{ kind: 'invented' }] })).toBe(false);
  });
});

describe('load steps', () => {
  const filters: OrderReportFilters = {
    startUs: 1,
    endExclusiveUs: 2,
    estados: ['pago'],
    accountIds: [],
    ehSaida: true,
  };

  it('reads each sold product once and only the components it does not have yet', async () => {
    const catalog: Record<string, TopProductsProduct> = {
      kit: { ehKit: true, componentesKit: { blue: { quantidade: 3 }, simple: { quantidade: 1 } } },
      simple: { ehKit: false },
      blue: { paiId: 'shirt' },
    };
    const readProducts = vi.fn(
      async (ids: readonly string[]) =>
        new Map(ids.flatMap((id) => (catalog[id] ? [[id, catalog[id]] as const] : []))),
    );
    const report = await loadTopProducts(
      {
        salesGroups: async () => [
          { produtoId: 'kit', quantidade: 2, invalidLines: 0 },
          { produtoId: 'simple', quantidade: 1, invalidLines: 0 },
          { produtoId: 'NONE', quantidade: 9, invalidLines: 0 },
          { produtoId: 'unsold', quantidade: 0, invalidLines: 0 },
        ],
        readProducts,
      },
      filters,
    );
    expect(readProducts.mock.calls.map(([ids]) => ids)).toEqual([['kit', 'simple'], ['blue']]);
    expect(report.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([
      ['shirt', 6],
      ['simple', 3],
    ]);
  });

  it('reads nothing for an empty list and drops unusable IDs', async () => {
    const batches: string[][] = [];
    const read = async (ids: string[]) => void batches.push(ids);
    await readInBatches([], { size: 2, concurrency: 2 }, read);
    await readInBatches(['a', 'b/c', '', 'a', 'd'], { size: 2, concurrency: 2 }, read);
    expect(batches).toEqual([['a', 'd']]);
  });
});
