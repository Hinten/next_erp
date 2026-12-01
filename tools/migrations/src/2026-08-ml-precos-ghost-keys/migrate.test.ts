import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { run } from './migrate';
import { PLAN_FIELDS } from './transform';

/**
 * The walk, driven against a fake Firestore whose `select()` really projects.
 *
 * `transform.test.ts` pins that the plan reads only {@link PLAN_FIELDS}; this
 * pins that the walk asks for exactly that projection, and that the ghosts are
 * still found and deleted through it. The write itself is unchanged by the
 * projection: one batched `updateFields` per produto.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

function fakeDb(corpus: Array<{ id: string; data: Record<string, unknown> }>) {
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const batchUpdates: unknown[][] = [];
  let commits = 0;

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
          return { id: d.id, data: () => projected, ref: { path: `produtos/${d.id}` } };
        });
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db = {
    collection: (name: string) => {
      if (name !== 'produtos') throw new Error(`unexpected collection ${name}`);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
    batch: () => ({
      update: (...args: unknown[]) => {
        batchUpdates.push(args);
      },
      commit: async () => {
        commits += 1;
      },
    }),
  };
  return { db: db as never, selects, orderBys, batchUpdates, commits: () => commits };
}

function ctxFor(db: never, apply: boolean) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const writer = new BatchWriter(db, apply);
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: false,
    sink: new ChangeSink(stream as never),
    writer,
    args: {} as never,
  };
  return { ctx, lines, writer };
}

const corpus = [
  {
    id: 'a',
    data: {
      nome: 'big',
      fotos: ['x'],
      precos: { L1: { valor: 1 }, 'listaDePrecos/L1': { valor: 2 } },
    },
  },
  { id: 'b', data: { nome: 'clean', precos: { L1: { valor: 1 } } } },
  { id: 'c', data: { nome: 'no precos' } },
];

describe('ml-precos-ghost-keys run()', () => {
  it('walks produtos PROJECTED to exactly PLAN_FIELDS, ordered by document id', async () => {
    const f = fakeDb(corpus);
    await run(ctxFor(f.db, false).ctx);

    expect(f.selects).toEqual([['precos']]);
    expect(f.selects[0]).toEqual([...PLAN_FIELDS]);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('finds the ghost through the projection and deletes it by FieldPath', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });
    await writer.flush();

    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'produtos/a',
        field: 'precos.listaDePrecos/L1',
        from: 'ghost key',
        to: null,
      },
    ]);
    expect(f.batchUpdates).toHaveLength(1);
    const [ref, field, value] = f.batchUpdates[0]!;
    expect((ref as { path: string }).path).toBe('produtos/a');
    expect((field as FieldPath).isEqual(new FieldPath('precos', 'listaDePrecos/L1'))).toBe(true);
    expect(value).toStrictEqual(FieldValue.delete());
    expect(f.commits()).toBe(1);
    expect(writer.committed).toBe(1);
  });
});
