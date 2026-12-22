import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';

/* --------------------------------- mocks ---------------------------------- */
// Builders return tagged literals, so an assertion on what reached `execute` /
// `getDocsFromServer` IS an assertion on the source, condition and limit.

const mocks = vi.hoisted(() => ({
  pipelineSupported: true,
  execute: vi.fn(),
  getDocsFromServer: vi.fn(),
  /** The cache-capable read — never used: an empty answer must be the server's. */
  getDocs: vi.fn(),
}));

vi.mock('@delfrance/data', () => ({
  isPipelineSupported: () => mocks.pipelineSupported,
  groupQuery: (_db: unknown, group: string) => ({
    withConverter: (converter: unknown) => ({ group, converter }),
  }),
}));
vi.mock('firebase/firestore/pipelines', () => ({
  equal: (field: string, value: unknown) => ({ kind: 'equal', field, value }),
  equalAny: (field: string, values: unknown[]) => ({ kind: 'equalAny', field, values }),
  arrayContainsAny: (field: string, values: unknown[]) => ({
    kind: 'arrayContainsAny',
    field,
    values,
  }),
  execute: mocks.execute,
}));
vi.mock('firebase/firestore', () => ({
  where: (field: string, op: string, value: unknown) => ({ where: [field, op, value] }),
  limit: (n: number) => ({ limit: n }),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  getDocsFromServer: mocks.getDocsFromServer,
  getDocs: mocks.getDocs,
}));

import { lookupByValue, type LookupSource } from './lookupByValue';

/** A collection handle whose classic ref records the converter it is read through. */
function handle(path: string) {
  return {
    resolvePath: () => path,
    ref: () => ({ withConverter: (converter: unknown) => ({ collection: path, converter }) }),
    converter: { typed: true },
  } as unknown as Extract<LookupSource, { collection: unknown }>['collection'];
}
const clientes: LookupSource = { collection: handle('clientes') };
const variacoes: LookupSource = { group: 'variacaoMercadoLivre', handle: handle('x') };
const pmls: LookupSource = { group: 'produtoMercadoLivre', handle: handle('x') };

/** A pipeline chain that records every stage in order. */
function fakeDb() {
  const stages: unknown[] = [];
  const chain = {
    where: (expr: unknown) => (stages.push({ where: expr }), chain),
    limit: (n: number) => (stages.push({ limit: n }), chain),
    stages,
  };
  const db = {
    pipeline: () => ({
      collection: (path: string) => (stages.push({ collection: path }), chain),
      collectionGroup: (group: string) => (stages.push({ group }), chain),
    }),
  };
  return { db: db as unknown as Firestore, stages };
}

const ref = (path: string) => ({ id: path.split('/').at(-1)!, path });
const result = (path: string | null, data: Record<string, unknown> = {}) => ({
  ref: path === null ? undefined : ref(path),
  data: () => data,
});

beforeEach(() => {
  mocks.pipelineSupported = true;
  mocks.execute.mockReset();
  mocks.getDocsFromServer.mockReset();
  mocks.getDocs.mockReset();
});

describe('lookupByValue — pipeline executor', () => {
  it('runs `in` as equalAny with the limit and NO sort stage', async () => {
    const { db, stages } = fakeDb();
    mocks.execute.mockResolvedValue({ results: [result('clientes/c1', { nome: 'Ana' })] });

    const rows = await lookupByValue(db, {
      source: clientes,
      where: { field: 'cpf_cnpj', op: 'in', value: ['52998224725', '529.982.247-25'] },
      limit: 15,
    });

    // The whole point: `sort(__name__)` would rebuild the full scan.
    expect(stages).toEqual([
      { collection: 'clientes' },
      {
        where: {
          kind: 'equalAny',
          field: 'cpf_cnpj',
          values: ['52998224725', '529.982.247-25'],
        },
      },
      { limit: 15 },
    ]);
    expect(rows).toEqual([{ id: 'c1', ref: ref('clientes/c1'), data: { nome: 'Ana' } }]);
    expect(mocks.getDocsFromServer).not.toHaveBeenCalled();
  });

  it('sources a collection group and maps `==` / array-contains-any', async () => {
    const group = fakeDb();
    mocks.execute.mockResolvedValue({ results: [] });
    await lookupByValue(group.db, {
      source: variacoes,
      where: { field: 'itemId', op: '==', value: 'MLB1' },
      limit: 3,
    });
    expect(group.stages.slice(0, 2)).toEqual([
      { group: 'variacaoMercadoLivre' },
      { where: { kind: 'equal', field: 'itemId', value: 'MLB1' } },
    ]);

    const phones = fakeDb();
    await lookupByValue(phones.db, {
      source: clientes,
      where: { field: 'telefonesAdicionais', op: 'array-contains-any', value: ['5511'] },
    });
    // No `limit` asked for, so none is added.
    expect(phones.stages).toEqual([
      { collection: 'clientes' },
      { where: { kind: 'arrayContainsAny', field: 'telefonesAdicionais', values: ['5511'] } },
    ]);
  });

  it('sorts rows by path, since an unsorted pipeline returns index order', async () => {
    const { db } = fakeDb();
    mocks.execute.mockResolvedValue({
      results: [
        result('produtos/p2/produtoMercadoLivre/l'),
        result('produtos/p1/produtoMercadoLivre/l'),
        result(null), // a non-document result carries no ref and is skipped
      ],
    });
    const rows = await lookupByValue(db, {
      source: pmls,
      where: { field: 'id', op: 'in', value: ['MLB1'] },
    });
    expect(rows.map((r) => r.ref.path)).toEqual([
      'produtos/p1/produtoMercadoLivre/l',
      'produtos/p2/produtoMercadoLivre/l',
    ]);
  });

  it('propagates an execute failure instead of answering "no rows"', async () => {
    const { db } = fakeDb();
    mocks.execute.mockRejectedValue(new Error('permission-denied'));
    await expect(
      lookupByValue(db, { source: clientes, where: { field: 'email', op: '==', value: 'a' } }),
    ).rejects.toThrow('permission-denied');
    expect(mocks.getDocsFromServer).not.toHaveBeenCalled();
  });
});

describe('lookupByValue — empty candidate list', () => {
  it.each(['in', 'array-contains-any'] as const)(
    'answers [] for an empty %s list without querying',
    async (op) => {
      const { db, stages } = fakeDb();
      await expect(
        lookupByValue(db, { source: clientes, where: { field: 'telefone', op, value: [] } }),
      ).resolves.toEqual([]);
      expect(stages).toEqual([]);
      expect(mocks.execute).not.toHaveBeenCalled();
      expect(mocks.getDocsFromServer).not.toHaveBeenCalled();
    },
  );

  it('still queries `==` against an empty string — it is a value, not a list', async () => {
    const { db } = fakeDb();
    mocks.execute.mockResolvedValue({ results: [] });
    await lookupByValue(db, { source: clientes, where: { field: 'email', op: '==', value: '' } });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });
});

describe('lookupByValue — classic executor (SDK without pipelines)', () => {
  it('runs the SAME condition and limit as a classic query', async () => {
    mocks.pipelineSupported = false;
    const docRef = ref('clientes/c1');
    mocks.getDocsFromServer.mockResolvedValue({
      docs: [{ id: 'c1', ref: docRef, data: () => ({ x: 1 }) }],
    });

    const rows = await lookupByValue({} as Firestore, {
      source: clientes,
      where: { field: 'userCliente', op: 'in', value: ['usuarios/U1', 'user/U1'] },
      limit: 1,
    });

    // `converter: null` — raw rows, the same shape the pipeline executor returns.
    expect(mocks.getDocsFromServer).toHaveBeenCalledWith({
      base: { collection: 'clientes', converter: null },
      constraints: [{ where: ['userCliente', 'in', ['usuarios/U1', 'user/U1']] }, { limit: 1 }],
    });
    expect(rows).toEqual([{ id: 'c1', ref: docRef, data: { x: 1 } }]);
    expect(mocks.execute).not.toHaveBeenCalled();
    // Never the cache: a cached miss would read as "no such cliente".
    expect(mocks.getDocs).not.toHaveBeenCalled();
  });

  it('sources a collection group and omits an absent limit', async () => {
    mocks.pipelineSupported = false;
    mocks.getDocsFromServer.mockResolvedValue({ docs: [] });
    await lookupByValue({} as Firestore, {
      source: variacoes,
      where: { field: 'itemId', op: 'in', value: ['MLB1'] },
    });
    expect(mocks.getDocsFromServer).toHaveBeenCalledWith({
      base: { group: 'variacaoMercadoLivre', converter: null },
      constraints: [{ where: ['itemId', 'in', ['MLB1']] }],
    });
  });
});
