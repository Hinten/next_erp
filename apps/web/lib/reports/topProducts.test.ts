import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { coerceToMicros, MICROS_LOWER_BOUND, MILLIS_UPPER_BOUND } from '@delfrance/core/datetime';
import {
  buildTopProductsPipeline,
  hydrateTopProductsRows,
  isHydratedTopProductsRow,
  loadTopProductsReport,
  readProjectedDocuments,
  type TopProductsFilters,
} from './topProducts';

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('firebase/firestore/pipelines', () => {
  const expression = (kind: string, ...args: unknown[]): Record<string, unknown> => ({
    kind,
    args,
    as: (alias: string) => ({ kind, args, alias }),
    ifAbsent: (fallback: unknown) => expression('ifAbsent', { kind, args }, fallback),
    ifNull: (fallback: unknown) => expression('ifNull', { kind, args }, fallback),
  });
  return {
    execute: mocks.execute,
    field: (name: string) => expression('field', name),
    constant: (value: unknown) => expression('constant', value),
    documentId: (...args: unknown[]) => expression('documentId', ...args),
    and: (...args: unknown[]) => expression('and', ...args),
    or: (...args: unknown[]) => expression('or', ...args),
    array: (...args: unknown[]) => expression('array', ...args),
    map: (...args: unknown[]) => expression('map', ...args),
    equal: (...args: unknown[]) => expression('equal', ...args),
    equalAny: (...args: unknown[]) => expression('equalAny', ...args),
    greaterThanOrEqual: (...args: unknown[]) => expression('gte', ...args),
    lessThan: (...args: unknown[]) => expression('lt', ...args),
    lessThanOrEqual: (...args: unknown[]) => expression('lte', ...args),
    isType: (...args: unknown[]) => expression('isType', ...args),
    conditional: (...args: unknown[]) => expression('conditional', ...args),
    mapEntries: (...args: unknown[]) => expression('mapEntries', ...args),
    sum: (...args: unknown[]) => expression('sum', ...args),
    descending: (...args: unknown[]) => expression('descending', ...args),
  };
});

interface Stage {
  kind: string;
  args: unknown[];
}
interface FakePipeline {
  stages: Stage[];
}
function database() {
  const pipelines: FakePipeline[] = [];
  const db = {
    pipeline: () => {
      const stages: Stage[] = [];
      const pipeline: FakePipeline & Record<string, unknown> = { stages };
      for (const kind of [
        'collection',
        'documents',
        'where',
        'sort',
        'select',
        'unnest',
        'aggregate',
      ]) {
        pipeline[kind] = (...args: unknown[]) => {
          stages.push({ kind, args });
          return pipeline;
        };
      }
      pipelines.push(pipeline);
      return pipeline;
    },
  } as unknown as Firestore;
  return { db, pipelines };
}
const filters: TopProductsFilters = {
  startUs: 1_000_000,
  endExclusiveUs: 2_000_000,
  estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
  accountIds: [],
  ehSaida: true,
};
const snapshot = (data: Record<string, unknown>[]) => ({
  results: data.map((row) => ({ data: () => row })),
});

beforeEach(() => {
  mocks.execute.mockReset();
});

describe('top-products query', () => {
  it('filters the complete order range, expands map buckets, and returns grouped sums without top-N truncation', () => {
    const { db, pipelines } = database();
    buildTopProductsPipeline(db, { ...filters, accountIds: ['shop'] });
    const stages = pipelines[0]!.stages;
    expect(stages.map((stage) => stage.kind)).toEqual([
      'collection',
      'where',
      'sort',
      'select',
      'unnest',
      'unnest',
      'aggregate',
    ]);
    expect(stages[0]!.args).toEqual(['pedidos']);
    // The date sort is what lets the planner pick the timestamp composite.
    expect(stages[2]!.args).toEqual([
      expect.objectContaining({
        kind: 'descending',
        args: [expect.objectContaining({ kind: 'field', args: ['timestamp'] })],
      }),
    ]);
    const predicate = JSON.stringify(stages[1]!.args);
    expect(predicate).toContain('ehSaida');
    expect(predicate).toContain('timestamp');
    expect(predicate).toContain('1000000');
    expect(predicate).toContain('2000000');
    expect(predicate).toContain('pago');
    expect(predicate).toContain('finalizado');
    expect(predicate).toContain('documents/integracao/shop');
    expect(predicate).toContain('"integracao/shop"');
    expect(JSON.stringify(stages[3]!.args)).toContain('mapEntries');
    expect(stages[4]!.args).toEqual([
      expect.objectContaining({ kind: 'field', args: ['itemGroups'] }),
    ]);
    expect(JSON.stringify(stages[5]!.args)).toContain('itemGroups.v');
    expect(stages[6]!.args).toEqual([
      {
        groups: [
          expect.objectContaining({ kind: 'field', args: ['itemGroups.k'], alias: 'produtoId' }),
        ],
        accumulators: [
          expect.objectContaining({ kind: 'sum', alias: 'quantidade' }),
          expect.objectContaining({ kind: 'sum', alias: 'invalidLines' }),
        ],
      },
    ]);
    // An infinite quantity counts as one invalid line instead of breaking the total.
    expect(JSON.stringify(stages[6]!.args)).toContain(String(Number.MAX_VALUE));
  });

  it.each([
    [1_768_003_200_000_000, 1_768_176_000_000_000],
    [1_768_003_200_000_001, 1_768_003_200_001_001],
    [MICROS_LOWER_BOUND - 1000, MICROS_LOWER_BOUND + 1000],
    [1000, 2000],
  ])('matches tolerant numeric reads for [%s, %s)', (startUs, endExclusiveUs) => {
    const { db, pipelines } = database();
    buildTopProductsPipeline(db, { ...filters, startUs, endExclusiveUs });
    const evaluate = (value: unknown, timestamp: number): unknown => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
      const expression = value as { kind: string; args: unknown[] };
      const args = expression.args.map((arg) => evaluate(arg, timestamp));
      switch (expression.kind) {
        case 'field':
          return args[0] === 'timestamp'
            ? timestamp
            : args[0] === 'ehSaida'
              ? true
              : ESTADO_PEDIDO.pago;
        case 'and':
          return args.every(Boolean);
        case 'or':
          return args.some(Boolean);
        case 'equal':
          return args[0] === args[1];
        case 'equalAny':
          return (args[1] as unknown[]).includes(args[0]);
        case 'gte':
          return (args[0] as number) >= (args[1] as number);
        case 'lt':
          return (args[0] as number) < (args[1] as number);
        default:
          throw new TypeError('Unknown predicate: ' + expression.kind);
      }
    };
    // Raw storage values from both unit domains and each boundary, plus the
    // ambiguous magnitude gap. Expected inclusion comes from the real reader.
    const timestamps = new Set([
      ...[startUs, endExclusiveUs, startUs / 1000, endExclusiveUs / 1000].flatMap((value) => [
        Math.floor(value) - 1,
        Math.floor(value),
        Math.ceil(value),
        Math.ceil(value) + 1,
      ]),
      MILLIS_UPPER_BOUND,
      MILLIS_UPPER_BOUND + 1,
      MICROS_LOWER_BOUND - 1,
      MICROS_LOWER_BOUND,
    ]);
    for (const timestamp of timestamps) {
      const normalized = coerceToMicros(timestamp);
      const expected = normalized !== null && normalized >= startUs && normalized < endExclusiveUs;
      expect(evaluate(pipelines[0]!.stages[1]!.args[0], timestamp), String(timestamp)).toBe(
        expected,
      );
    }
  });

  it('rejects an empty state selection while empty accounts include all accounts', () => {
    const { db, pipelines } = database();
    expect(() => buildTopProductsPipeline(db, { ...filters, estados: [] })).toThrow(
      'pelo menos um estado',
    );
    buildTopProductsPipeline(db, filters);
    expect(JSON.stringify(pipelines.at(-1)!.stages[1])).not.toContain('integracaoPedidoOuterRef');
  });

  it('loads only sold products and their components with structural projections', async () => {
    const { db, pipelines } = database();
    const catalog: Record<string, Record<string, unknown>> = {
      kit: { ehKit: true, componentesKit: { variant: { quantidade: 3, limitarEstoque: false } } },
      simple: { ehKit: false },
      variant: { paiId: 'parent', ehKit: false },
    };
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) => {
      const documentStage = pipeline.stages.find((stage) => stage.kind === 'documents');
      if (!documentStage)
        return snapshot([
          { produtoId: 'kit', quantidade: 2, invalidLines: 0 },
          { produtoId: 'simple', quantidade: 4, invalidLines: 0 },
        ]);
      const paths = documentStage.args[0] as string[];
      return snapshot(
        paths.flatMap((path) => {
          const id = path.split('/')[1]!;
          return catalog[id] ? [{ rowId: id, ...catalog[id] }] : [];
        }),
      );
    });
    const result = await loadTopProductsReport(db, filters);
    expect(result.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([
      ['parent', 6],
      ['simple', 4],
    ]);
    expect(result.totalQuantidade).toBe(10);
    expect(pipelines.slice(1).map((pipeline) => pipeline.stages[0]!.args)).toEqual([
      [['produtos/kit', 'produtos/simple']],
      [['produtos/variant']],
    ]);
    for (const pipeline of pipelines.slice(1)) {
      expect(pipeline.stages[1]!.args.slice(1)).toEqual(['paiId', 'ehKit', 'componentesKit']);
    }
  });

  it('makes no catalog read for an empty range and propagates query failures', async () => {
    const { db } = database();
    mocks.execute.mockResolvedValue(snapshot([]));
    expect(await loadTopProductsReport(db, filters)).toEqual({
      rows: [],
      totalQuantidade: 0,
      diagnostics: [],
    });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const error = new FirebaseError('permission-denied', 'Denied');
    mocks.execute.mockRejectedValue(error);
    await expect(loadTopProductsReport(db, filters)).rejects.toBe(error);
  });
});

describe('visible-row decoration', () => {
  const rows = [
    {
      produtoId: 'parent',
      quantidade: 3,
      variations: [{ produtoId: 'variant', quantidade: 3 }],
    },
  ];
  const foto = {
    arquivoOuterRef: 'documents/arquivos/original',
    arquivo200pxOuterRef: 'arquivos/small',
    arquivo400pxOuterRef: 'arquivos/medium',
  };
  function installReader(fileError?: FirebaseError) {
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) => {
      const paths = pipeline.stages[0]!.args[0] as string[];
      if (paths[0]!.startsWith('produtos/'))
        return snapshot([
          { rowId: 'parent', nome: 'Parent', sku: 'P', fotos: [foto] },
          { rowId: 'variant', nome: 'Blue', sku: 'P-B', fotos: [] },
        ]);
      if (fileError) throw fileError;
      return snapshot(
        paths.flatMap((path) =>
          path === 'arquivos/original'
            ? [{ rowId: 'original', url: 'https://example.test/photo.jpg' }]
            : [],
        ),
      );
    });
  }

  it('hydrates only selected IDs and shares parent fallback photos through a lazy derivative ladder', async () => {
    const { db, pipelines } = database();
    installReader();
    const hydrated = await hydrateTopProductsRows(db, rows);
    expect(hydrated[0]).toMatchObject({
      nome: 'Parent',
      sku: 'P',
      photoUrl: 'https://example.test/photo.jpg',
    });
    expect(hydrated[0]!.variations[0]).toMatchObject({
      nome: 'Blue',
      photoUrl: 'https://example.test/photo.jpg',
    });
    expect(pipelines.map((pipeline) => pipeline.stages[0]!.args[0])).toEqual([
      ['produtos/parent', 'produtos/variant'],
      ['arquivos/small'],
      ['arquivos/medium'],
      ['arquivos/original'],
    ]);
  });

  /** The `arquivos` paths read for a produto whose only foto has this original ref. */
  async function arquivosLidos(arquivoOuterRef: string) {
    const { db, pipelines } = database();
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) =>
      (pipeline.stages[0]!.args[0] as string[])[0]!.startsWith('produtos/')
        ? snapshot([{ rowId: 'parent', nome: 'Parent', fotos: [{ arquivoOuterRef }] }])
        : snapshot([]),
    );
    await hydrateTopProductsRows(db, rows);
    return pipelines.slice(1).map((pipeline) => pipeline.stages[0]!.args[0]);
  }

  it('EQUAL pair: both spellings of a foto ref read the same arquivo', async () => {
    expect(await arquivosLidos('documents/arquivos/original')).toEqual([['arquivos/original']]);
    expect(await arquivosLidos('arquivos/original')).toEqual([['arquivos/original']]);
  });

  it('⚠️ NEAR-MISS: a ref to another collection or a nested path resolves no photo', async () => {
    expect(await arquivosLidos('documents/outra/original')).toEqual([]);
    expect(await arquivosLidos('documents/arquivos/x/sub/original')).toEqual([]);
  });

  it('does not load lower derivatives once the best candidate resolves', async () => {
    const { db, pipelines } = database();
    installReader();
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) => {
      const paths = pipeline.stages[0]!.args[0] as string[];
      return paths[0]!.startsWith('produtos/')
        ? snapshot([{ rowId: 'parent', nome: 'Parent', fotos: [foto] }])
        : snapshot([{ rowId: 'small', url: 'https://example.test/small.jpg' }]);
    });
    expect((await hydrateTopProductsRows(db, rows))[0]!.photoUrl).toBe(
      'https://example.test/small.jpg',
    );
    expect(pipelines).toHaveLength(2);
  });

  it('degrades denied photo decorations to null while propagating catalog and network errors', async () => {
    const { db } = database();
    installReader(new FirebaseError('permission-denied', 'Photos denied'));
    expect((await hydrateTopProductsRows(db, rows))[0]!.photoUrl).toBeNull();
    const error = new FirebaseError('unavailable', 'Offline');
    installReader(error);
    await expect(hydrateTopProductsRows(db, rows)).rejects.toBe(error);
    mocks.execute.mockRejectedValue(new FirebaseError('permission-denied', 'Products denied'));
    await expect(hydrateTopProductsRows(db, rows)).rejects.toThrow('Products denied');
  });

  it('keeps deleted product labels usable and skips every query for an empty visible set', async () => {
    const { db } = database();
    mocks.execute.mockResolvedValue(snapshot([]));
    expect((await hydrateTopProductsRows(db, rows))[0]).toMatchObject({
      nome: 'parent',
      sku: null,
      photoUrl: null,
    });
    mocks.execute.mockClear();
    expect(await hydrateTopProductsRows(db, [])).toEqual([]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});

describe('persisted result boundaries', () => {
  it('rejects corrupt decorated rows and unsafe photo URLs', () => {
    const row = {
      produtoId: 'p',
      quantidade: 2,
      nome: 'Product',
      sku: null,
      photoUrl: null,
      variations: [{ produtoId: 'p', quantidade: 2, nome: 'Product', sku: null, photoUrl: null }],
    };
    expect(isHydratedTopProductsRow(row)).toBe(true);
    expect(isHydratedTopProductsRow({ ...row, photoUrl: 'javascript:alert(1)' })).toBe(false);
    expect(
      isHydratedTopProductsRow({
        ...row,
        variations: [row.variations[0], row.variations[0]],
      }),
    ).toBe(false);
    expect(isHydratedTopProductsRow({ ...row, quantidade: 3 })).toBe(false);
    expect(
      isHydratedTopProductsRow({
        ...row,
        variations: [{ produtoId: 'p', quantidade: 2 }],
      }),
    ).toBe(false);
  });
});

describe('projected document reads', () => {
  const paths = (pipeline: FakePipeline) => pipeline.stages[0]!.args[0] as string[];
  const ids = Array.from({ length: 200 }, (_, i) => 'p' + String(i).padStart(3, '0'));

  it('reads every id exactly once with at most six batches in flight', async () => {
    const { db, pipelines } = database();
    let inFlight = 0;
    let peak = 0;
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return snapshot(paths(pipeline).map((path) => ({ rowId: path.split('/')[1]! })));
    });
    const documents = await readProjectedDocuments(db, 'produtos', [...ids, ids[0]!], ['nome']);
    expect([...documents.keys()].sort()).toEqual(ids);
    const read = pipelines.flatMap(paths);
    expect(read).toHaveLength(ids.length);
    expect(new Set(read).size).toBe(ids.length);
    expect(pipelines.every((pipeline) => paths(pipeline).length <= 30)).toBe(true);
    // Near-miss on both sides: concurrent, but never unbounded.
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it('rejects the whole read when one batch fails and stops issuing new batches', async () => {
    const { db, pipelines } = database();
    mocks.execute.mockImplementation(async (pipeline: FakePipeline) => {
      if (paths(pipeline).includes('produtos/p000')) {
        throw new FirebaseError('unavailable', 'offline');
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      return snapshot(paths(pipeline).map((path) => ({ rowId: path.split('/')[1]! })));
    });
    await expect(readProjectedDocuments(db, 'produtos', ids, ['nome'])).rejects.toBeInstanceOf(
      FirebaseError,
    );
    // Let the five batches still in flight settle before counting.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // 7 batches exist; the six started together finish, the seventh never starts.
    expect(pipelines).toHaveLength(6);
  });
});
