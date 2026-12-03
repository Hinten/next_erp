import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { run } from './migrate';
import { CAMPOS_PLANO } from './transform';

/**
 * The walk, driven against a fake Firestore whose `select()` really projects
 * and whose `update(data, { lastUpdateTime })` can lose the precondition.
 *
 * `transform.test.ts` covers the decision; this pins HOW the walk gets there:
 * the projection, the key order, the guarded whole-field write, and that a lost
 * precondition or a dry-run writes nothing.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface Doc {
  id: string;
  data: Record<string, unknown>;
}

const UPDATE_TIME = { marker: 'snapshot-update-time' };

function fakeDb(corpus: Doc[], opts: { perdeCorrida?: ReadonlySet<string> } = {}) {
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const colecoes: string[] = [];
  const updates: Array<{ path: string; data: unknown; options: unknown }> = [];

  interface State {
    fields: readonly string[] | null;
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    select: (...f: string[]) => {
      selects.push(f);
      return query({ ...st, fields: f });
    },
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { id: string }) => query({ ...st, after: snap.id }),
    get: async () => {
      const docs = corpus
        .filter((d) => st.after === null || d.id > st.after)
        .slice(0, st.limit)
        .map((d) => {
          const projected: Record<string, unknown> = {};
          if (st.fields === null) Object.assign(projected, d.data);
          else for (const f of st.fields) if (f in d.data) projected[f] = d.data[f];
          const path = `pedidos/${d.id}`;
          return {
            id: d.id,
            data: () => projected,
            updateTime: UPDATE_TIME,
            ref: {
              path,
              update: async (data: unknown, options: unknown) => {
                if (opts.perdeCorrida?.has(d.id)) {
                  throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
                }
                updates.push({ path, data, options });
              },
            },
          };
        });
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db = {
    collection: (name: string) => {
      colecoes.push(name);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
    batch: () => {
      throw new Error('this pass never batches — every write is guarded');
    },
  };
  return { db: db as never, selects, orderBys, colecoes, updates };
}

function ctxFor(db: never, modo: { apply: boolean; reportOnly?: boolean }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply,
    reportOnly: modo.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const legado = { ordem: 1, precoDeVenda: 10, quantidade: 1 };
const corpus: Doc[] = [
  {
    id: 'a',
    data: { estado: 'pago', fotos: ['x'], itens: { 'produtos/P1': [legado] }, itensIds: ['P1'] },
  },
  { id: 'b', data: { itens: { P2: [{ ...legado, produtoUid: 'P2' }] }, itensIds: ['P2'] } },
  { id: 'c', data: { itens: { 'clientes/Z': [legado] } } },
];

describe('pedido-itens-chaves run()', () => {
  it('walks pedidos PROJECTED to exactly CAMPOS_PLANO, ordered by document id', async () => {
    const f = fakeDb(corpus);
    await run(ctxFor(f.db, { apply: false }).ctx);
    expect(f.colecoes).toEqual(['pedidos']);
    expect(f.selects).toEqual([[...CAMPOS_PLANO]]);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('writes the whole itens field once per changed pedido, guarded by the snapshot', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: true });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });

    expect(f.updates).toEqual([
      {
        path: 'pedidos/a',
        data: { itens: { P1: [{ ...legado, produtoUid: 'P1' }] } },
        options: { lastUpdateTime: UPDATE_TIME },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'pedidos/a',
        field: 'itens',
        from: { 'produtos/P1': [legado] },
        to: { P1: [{ ...legado, produtoUid: 'P1' }] },
      },
      expect.objectContaining({ kind: 'skip', path: 'pedidos/c', field: 'itens.clientes/Z' }),
    ]);
  });

  it('dry-run logs the same intent and sends no write', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    await run(ctx);
    expect(f.updates).toEqual([]);
    expect(lines.filter((l) => l.kind === 'change').map((l) => l.path)).toEqual(['pedidos/a']);
  });

  it('a lost precondition is reported, never retried blind and never counted as a change', async () => {
    const f = fakeDb(corpus, { perdeCorrida: new Set(['a']) });
    const { ctx, lines } = ctxFor(f.db, { apply: true });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines.filter((l) => l.kind === 'change')).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({ kind: 'skip', path: 'pedidos/a', field: 'itens' }),
    );
  });

  it('--report-only counts without writing or logging', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: false, reportOnly: true });
    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('a second pass over the written result plans nothing', async () => {
    const f = fakeDb(corpus);
    const { ctx } = ctxFor(f.db, { apply: true });
    await run(ctx);

    const depois = corpus.map((d) => {
      const u = f.updates.find((x) => x.path === `pedidos/${d.id}`);
      return u ? { id: d.id, data: { ...d.data, ...(u.data as object) } } : d;
    });
    const g = fakeDb(depois);
    const segunda = ctxFor(g.db, { apply: true });
    await expect(run(segunda.ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(g.updates).toEqual([]);
  });
});
