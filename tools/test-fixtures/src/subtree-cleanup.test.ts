import { describe, expect, it } from 'vitest';
import type { DeleteSubtreeReport } from '@delfrance/data/admin';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { deleteSubtreesOrThrow, resumirFalhas } from './subtree-cleanup';

/**
 * A BulkWriter fake with the one property that matters: a queued delete settles
 * only when the writer FLUSHES (here: on `close()`), exactly like the SDK's
 * partial batch. A cleanup that reads `failedDeletes` before `close()` sees 0
 * against this fake — which is the bug the helper exists to prevent.
 */
function fakeDb(failingPaths: ReadonlySet<string>) {
  const pending: { path: string; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const order: string[] = [];
  const writer = {
    delete(ref: { path: string }) {
      order.push(`delete:${ref.path}`);
      return new Promise<void>((resolve, reject) => {
        pending.push({ path: ref.path, resolve, reject });
      });
    },
    async close() {
      order.push('close');
      for (const op of pending.splice(0)) {
        if (failingPaths.has(op.path)) op.reject(new Error(`PERMISSION_DENIED ${op.path}`));
        else op.resolve();
      }
      // Let the per-op `.catch` handlers attached by deleteDocumentSubtree run.
      await Promise.resolve();
    },
  };
  const db = { bulkWriter: () => writer } as unknown as Firestore;
  const ref = (path: string) =>
    ({ path, listCollections: () => Promise.resolve([]) }) as unknown as DocumentReference;
  return { db, ref, order };
}

const report = (over: Partial<DeleteSubtreeReport>): DeleteSubtreeReport => ({
  documentsDeleted: 1,
  collectionsVisited: 1,
  queriesIssued: 0,
  truncated: false,
  failedDeletes: 0,
  ...over,
});

describe('deleteSubtreesOrThrow', () => {
  it('resolves with one report per ref when every delete succeeds', async () => {
    const { db, ref, order } = fakeDb(new Set());
    const reports = await deleteSubtreesOrThrow(db, [ref('pedidos/a'), ref('clientes/c')], 't');
    expect(reports).toHaveLength(2);
    expect(order).toEqual(['delete:pedidos/a', 'delete:clientes/c', 'close']);
  });

  it('throws when a delete fails only at flush time (failure surfaces after close)', async () => {
    const { db, ref } = fakeDb(new Set(['pedidos/b']));
    await expect(
      deleteSubtreesOrThrow(db, [ref('pedidos/a'), ref('pedidos/b')], 'seed-x'),
    ).rejects.toThrow(
      /\[seed-x\] 1 delete\(s\) failed; first: Error: PERMISSION_DENIED pedidos\/b/,
    );
  });
});

describe('resumirFalhas', () => {
  it('sums failures across reports and keeps the first error in walk order', () => {
    const e1 = new Error('one');
    const e2 = new Error('two');
    expect(
      resumirFalhas([
        report({}),
        report({ failedDeletes: 2, firstError: e1 }),
        report({ failedDeletes: 1, firstError: e2 }),
      ]),
    ).toEqual({ failed: 3, firstError: e1, truncated: false });
  });

  it('near-miss: documents deleted with no failure is NOT a failure', () => {
    expect(resumirFalhas([report({ documentsDeleted: 40 })])).toEqual({
      failed: 0,
      firstError: undefined,
      truncated: false,
    });
  });

  it('a truncated walk is reported even with zero failed deletes', () => {
    expect(resumirFalhas([report({}), report({ truncated: true })]).truncated).toBe(true);
  });
});
