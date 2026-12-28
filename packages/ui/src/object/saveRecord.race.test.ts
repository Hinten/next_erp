/**
 * #824 / ADR 0011 tier 3 — `saveRecord` is the ERP's UNIVERSAL save (every
 * `ObjectView` screen: clientes, produtos, filiais, operação, depósito, listas
 * de preço, tabelas de medidas…), and its transaction used to contain ZERO
 * `tx.get` calls.
 *
 * A client-SDK transaction with an empty read set has no version to compare at
 * commit, so it can never abort — it was a `WriteBatch` with extra latency.
 * Every value written was computed outside it: the dirty patch, the ref, the
 * siblings, the stamps.
 *
 * The concrete loss the guard has to catch is a MAP field, because `pickDirty`
 * copies the whole top-level value when react-hook-form marks any descendant
 * dirty. `produtoSchema.precos` is one key holding a map keyed by lista id, so
 * two operators editing two different price lists collide on it:
 *
 *   T0  A and B both open produto P — precos { varejo: 100, atacado: 80 }
 *   T1  A edits `varejo`  → commits { varejo: 120, atacado: 80 }
 *   T2  B edits `atacado` → commits { varejo: 100, atacado: 90 }
 *   ⇒   A's 120 is silently reverted; no error, no toast, and A's onSnapshot
 *       repaints 100.
 *
 * And the second writer is not only human: `onProdutoChanged` propagates a
 * parent's `precos` onto every variation child, its own comment conceding that
 * a child edit racing it loses.
 *
 * The FakeDb is a browser-SDK adapter (`runTransaction(db, cb)`,
 * `snap.exists()` as a METHOD) over the shared `OccEngine`
 * (`@delfrance/data/testing`) — the same engine the Mercado Livre and WhatsApp
 * fakes use, so the OCC semantics cannot drift between them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OccEngine, type OccTransaction } from '@delfrance/data/testing';
import type { CollectionHandle } from '@delfrance/data';

const DOC_PATH = 'produtos/P1';

type Doc = Record<string, unknown>;

class FakeDb {
  private readonly docs = new Map<string, Doc>();

  readonly occ = new OccEngine({
    applyWrite: (kind, path, data) => {
      const prev = this.docs.get(path) ?? {};
      this.docs.set(path, kind === 'update' ? { ...prev, ...data } : { ...data });
    },
    applyDelete: (path) => void this.docs.delete(path),
  });

  seed(path: string, doc: Doc): void {
    this.docs.set(path, doc);
  }
  read(path: string): Doc | undefined {
    return this.docs.get(path);
  }

  docRef(path: string) {
    return {
      path,
      id: path.slice(path.lastIndexOf('/') + 1),
      get: async () => {
        const data = this.docs.get(path);
        return {
          exists: () => data !== undefined,
          data: () => data,
          get: (field: string) => data?.[field],
        };
      },
    };
  }
}

const h = vi.hoisted(() => ({
  runTransaction: vi.fn(),
  doc: vi.fn(),
  collection: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  runTransaction: (_db: unknown, fn: (tx: OccTransaction) => Promise<unknown>) =>
    h.runTransaction(fn),
  doc: (...a: unknown[]) => h.doc(...a),
  collection: (...a: unknown[]) => h.collection(...a),
}));

const { RecordConflictError, saveRecord } = await import('./saveRecord');

const _schema = z.object({
  nome: z.string().nullable().optional(),
  precos: z.record(z.string(), z.number()).nullable().optional(),
  ultimaModificacao: z.number().nullable().optional(),
});

let db: FakeDb;

function fakeCollection(): CollectionHandle<typeof _schema> {
  return {
    resolvePath: () => 'produtos',
    ref: () => 'COLLECTION_REF' as never,
    docRef: () => db.docRef(DOC_PATH) as never,
    converter: {} as never,
    merge: () => Promise.resolve(),
  };
}

function save(over: Record<string, unknown> = {}) {
  return saveRecord({
    db: {} as never,
    collection: fakeCollection(),
    pathContext: {},
    recordId: 'P1',
    values: { nome: 'P', precos: { varejo: 100, atacado: 90 } },
    dirtyFields: { precos: true },
    currentUserUid: 'u1',
    modifiedAtField: false,
    createdAtField: false,
    ...over,
  } as never);
}

const BASELINE = { nome: 'P', precos: { varejo: 100, atacado: 80 } };

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeDb();
  db.seed(DOC_PATH, { ...BASELINE });
  h.runTransaction.mockImplementation((fn: (tx: OccTransaction) => Promise<unknown>) =>
    db.occ.runTransaction(fn),
  );
});

describe('saveRecord — tier 3 concurrency guard (#824)', () => {
  it('re-derives history on OCC retry and reports only the winning patch', async () => {
    db.seed(DOC_PATH, { ...BASELINE, historico: ['primeiro'] });
    let fired = false;
    db.occ.beforeCommit = async () => {
      if (fired) return;
      fired = true;
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(DOC_PATH) as never, { historico: ['primeiro', 'concorrente'] });
      });
    };
    const derive = vi.fn((current: Readonly<Record<string, unknown>> | null) => ({
      historico: [...(current?.historico as string[]), 'nosso'],
    }));
    const result = await save({ baseline: BASELINE, deriveTransactionPatch: derive });
    expect(derive).toHaveBeenCalledTimes(2);
    expect(result.patch).toMatchObject({ historico: ['primeiro', 'concorrente', 'nosso'] });
    expect(db.read(DOC_PATH)).toMatchObject(result.patch);
    // `before` is the WINNING attempt's read — the version the commit was
    // checked against — never the losing first one.
    expect(result.before).toMatchObject({ historico: ['primeiro', 'concorrente'] });
  });

  it('refuses a user-field conflict before calling the derivation', async () => {
    db.seed(DOC_PATH, { nome: 'P', precos: { varejo: 120, atacado: 80 } });
    const derive = vi.fn(() => ({ historico: [] }));
    await expect(
      save({ baseline: BASELINE, deriveTransactionPatch: derive }),
    ).rejects.toBeInstanceOf(RecordConflictError);
    expect(derive).not.toHaveBeenCalled();
  });
  it('refuses when another writer changed a field this save writes', async () => {
    // A got there first: `varejo` is now 120.
    db.seed(DOC_PATH, { nome: 'P', precos: { varejo: 120, atacado: 80 } });

    await expect(save({ baseline: BASELINE })).rejects.toBeInstanceOf(RecordConflictError);
    // Nothing was written — A's 120 survives.
    expect(db.read(DOC_PATH)).toEqual({ nome: 'P', precos: { varejo: 120, atacado: 80 } });
  });

  it('carries the remote doc and the colliding field names', async () => {
    db.seed(DOC_PATH, { nome: 'P', precos: { varejo: 120, atacado: 80 } });

    const err = (await save({ baseline: BASELINE }).catch((e: unknown) => e)) as InstanceType<
      typeof RecordConflictError
    >;

    expect(err.fields).toEqual(['precos']);
    expect(err.current).toMatchObject({ precos: { varejo: 120, atacado: 80 } });
    expect(err.missing).toBe(false);
  });

  it('WITHOUT a baseline the same sequence silently reverts the other writer', async () => {
    // The negative control — the pre-#824 behaviour, and the reason the
    // argument is load-bearing rather than decorative.
    db.seed(DOC_PATH, { nome: 'P', precos: { varejo: 120, atacado: 80 } });

    await save();

    expect(db.read(DOC_PATH)).toMatchObject({ precos: { varejo: 100, atacado: 90 } });
  });

  it('commits normally when nobody raced it', async () => {
    await save({ baseline: BASELINE });
    expect(db.read(DOC_PATH)).toMatchObject({ precos: { varejo: 100, atacado: 90 } });
  });

  it('ignores a remote change to a field this save does not write', async () => {
    // Disjointness: `nome` moved, but this patch only carries `precos`.
    db.seed(DOC_PATH, { nome: 'RENOMEADO', precos: { varejo: 100, atacado: 80 } });

    await save({ baseline: BASELINE });

    expect(db.read(DOC_PATH)).toMatchObject({ nome: 'RENOMEADO' });
  });

  it('ignores the stamp fields — the operator never types those', async () => {
    db.seed(DOC_PATH, { ...BASELINE, ultimaModificacao: 999, timestamp: 999 });

    await expect(
      save({ baseline: { ...BASELINE, ultimaModificacao: 1, timestamp: 1 } }),
    ).resolves.toMatchObject({ id: 'P1' });
  });

  it('honours a caller-supplied ignore set (a trigger write-back)', async () => {
    db.seed(DOC_PATH, { nome: 'P', precos: { varejo: 120, atacado: 80 } });

    await expect(
      save({ baseline: BASELINE, ignoreFields: new Set(['precos']) }),
    ).resolves.toMatchObject({ id: 'P1' });
  });

  it('reports a deleted record as missing rather than recreating it', async () => {
    db.seed(DOC_PATH, { ...BASELINE });
    const dbAny = db as unknown as { docs: Map<string, Doc> };
    dbAny.docs.delete(DOC_PATH);

    const err = (await save({ baseline: BASELINE }).catch((e: unknown) => e)) as InstanceType<
      typeof RecordConflictError
    >;

    expect(err).toBeInstanceOf(RecordConflictError);
    expect(err.missing).toBe(true);
    // ⚠️ A `set` would have RESURRECTED it (ADR 0011 trap 6).
    expect(db.read(DOC_PATH)).toBeUndefined();
  });

  it('gives the transaction a real read set — a concurrent commit forces a retry', async () => {
    // The quieter half of the fix. With zero reads the transaction could never
    // abort; now a doc this attempt read, committed by someone else before our
    // commit, makes the engine re-run the callback.
    //
    // ⚠️ The competitor commits THROUGH the engine. A direct `db.seed` would
    // change the stored data without bumping the version the engine checks, so
    // the attempt would sail through and this test would assert nothing.
    let fired = false;
    db.occ.beforeCommit = async () => {
      if (fired) return;
      fired = true;
      db.occ.beforeCommit = null; // …or the competitor re-enters this hook.
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(DOC_PATH) as never, { outro: 1 });
      });
    };

    await save({ baseline: BASELINE });

    expect(db.occ.txLog.some((e) => e.phase === 'abort')).toBe(true);
    expect(db.read(DOC_PATH)).toMatchObject({ precos: { varejo: 100, atacado: 90 } });
  });

  it('preserves the creation date written by a concurrent save on retry', async () => {
    db.seed(DOC_PATH, { ...BASELINE, timestamp: null });
    const winningDate = 1_710_000_000_000;
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(DOC_PATH), { timestamp: winningDate });
      });
    };

    // Even an edit with no form baseline needs a read to guard the repair.
    const result = await save({ createdAtField: 'timestamp', stampUnit: 'ms' });

    expect(db.occ.txLog.some((e) => e.phase === 'abort')).toBe(true);
    expect(result.before).toMatchObject({ timestamp: winningDate });
    expect(result.patch).toEqual({ precos: { varejo: 100, atacado: 90 } });
    expect(db.read(DOC_PATH)).toMatchObject({
      timestamp: winningDate,
      precos: { varejo: 100, atacado: 90 },
    });
  });
});

const EXTRA_PATH = DOC_PATH + '/extraData/singleton';
const TAX_PATH = DOC_PATH + '/imposto/venda';
function sibling(
  baseline: Doc | null | undefined,
  data: Doc = { descricao: 'local' },
  type: 'set' | 'update' | 'delete' = 'set',
  path = EXTRA_PATH,
) {
  const guard = {
    baseline,
    label: 'Descrição',
    formField: 'extraData',
    toFormValue: (current: Doc | null) => current,
  };
  const ref = db.docRef(path) as never;
  return type === 'delete' ? { type, ref, guard } : { type, ref, guard, data };
}

describe('saveRecord — guarded transaction documents', () => {
  it('re-derives the parent and returns committed sibling baselines after an OCC retry', async () => {
    db.seed(DOC_PATH, { ...BASELINE, historico: ['first'] });
    db.seed(EXTRA_PATH, { descricao: 'loaded', timestamp: 1 });
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(DOC_PATH) as never, { historico: ['first', 'other'] });
        tx.update(db.docRef(EXTRA_PATH) as never, { timestamp: 2 });
      });
    };
    const derive = vi.fn((current: Readonly<Record<string, unknown>> | null) => ({
      historico: [...(current?.historico as string[]), 'ours'],
    }));
    const result = await save({
      baseline: BASELINE,
      deriveTransactionPatch: derive,
      siblingWrites: () => [sibling({ descricao: 'loaded', timestamp: 1 })],
    });
    expect(derive).toHaveBeenCalledTimes(2);
    expect(result.patch).toMatchObject({ historico: ['first', 'other', 'ours'] });
    expect(db.read(DOC_PATH)).toMatchObject(result.patch);
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'local', timestamp: 2 });
    expect(result.documents[0]?.data).toEqual(db.read(EXTRA_PATH));
  });

  it('a sibling conflict on retry aborts the derived parent history too', async () => {
    db.seed(DOC_PATH, { ...BASELINE, historico: ['first'] });
    db.seed(EXTRA_PATH, { descricao: 'loaded' });
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(EXTRA_PATH) as never, { descricao: 'other' });
      });
    };
    const derive = vi.fn((current: Readonly<Record<string, unknown>> | null) => ({
      historico: [...(current?.historico as string[]), 'ours'],
    }));
    await expect(
      save({
        baseline: BASELINE,
        deriveTransactionPatch: derive,
        siblingWrites: () => [sibling({ descricao: 'loaded' })],
      }),
    ).rejects.toMatchObject({ documents: [{ fields: ['descricao'] }] });
    expect(derive).toHaveBeenCalledTimes(1);
    expect(db.read(DOC_PATH)).toEqual({ ...BASELINE, historico: ['first'] });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'other' });
  });
  it('refuses an unknown baseline before opening a transaction', async () => {
    await expect(save({ siblingWrites: () => [sibling(undefined)] })).rejects.toMatchObject({
      name: 'MissingTransactionBaselineError',
    });
    expect(h.runTransaction).not.toHaveBeenCalled();
  });

  it('detects recreation after a restore checked that the target was absent', async () => {
    db.seed(EXTRA_PATH, { descricao: 'other operator' });
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling(null)] }),
    ).rejects.toMatchObject({
      documents: [
        { path: EXTRA_PATH, fields: ['@exists'], current: { descricao: 'other operator' } },
      ],
    });
    expect(db.read(DOC_PATH)).toEqual(BASELINE);
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'other operator' });
  });

  it('detects deletion instead of silently resurrecting a loaded document', async () => {
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling({ descricao: 'loaded' })] }),
    ).rejects.toMatchObject({
      documents: [{ current: null, fields: ['@exists'] }],
    });
    expect(db.read(EXTRA_PATH)).toBeUndefined();
  });

  it('compares the entire replacement, including a remotely added field', async () => {
    db.seed(EXTRA_PATH, { descricao: 'loaded', marca: 'remote' });
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling({ descricao: 'loaded' })] }),
    ).rejects.toMatchObject({
      documents: [{ fields: ['marca'] }],
    });
  });

  it('compares fields removed remotely before deleting the document', async () => {
    db.seed(EXTRA_PATH, { descricao: 'loaded' });
    await expect(
      save({
        baseline: BASELINE,
        siblingWrites: () => [sibling({ descricao: 'loaded', marca: 'loaded' }, {}, 'delete')],
      }),
    ).rejects.toMatchObject({
      documents: [{ fields: ['marca'] }],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'loaded' });
  });

  it('allows disjoint partial updates and preserves the remote fields', async () => {
    db.seed(EXTRA_PATH, { descricao: 'loaded', marca: 'remote' });
    await save({
      baseline: BASELINE,
      siblingWrites: () => [
        sibling({ descricao: 'loaded', marca: 'loaded' }, { descricao: 'local' }, 'update'),
      ],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'local', marca: 'remote' });
  });

  it('does not rewrite an unchanged sibling when saving the parent', async () => {
    db.seed(EXTRA_PATH, { descricao: 'remote' });
    const baseline = { descricao: 'loaded' };
    await save({ baseline: BASELINE, siblingWrites: () => [sibling(baseline, baseline)] });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'remote' });
    expect(db.read(DOC_PATH)).toMatchObject({ precos: { varejo: 100, atacado: 90 } });
  });

  it('treats objects with reordered keys as unchanged but preserves near-miss strings', async () => {
    db.seed(EXTRA_PATH, { descricao: 'remote' });
    await save({
      baseline: BASELINE,
      siblingWrites: () => [
        sibling({ descricao: '01', marca: 'x' }, { marca: 'x', descricao: '01' }),
      ],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'remote' });
    db.seed(EXTRA_PATH, { descricao: '01' });
    await save({
      dirtyFields: {},
      siblingWrites: () => [sibling({ descricao: '01' }, { descricao: '1' })],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: '1' });
  });

  it('preserves explicit null as a real edit', async () => {
    db.seed(EXTRA_PATH, { descricao: '' });
    await save({
      baseline: BASELINE,
      siblingWrites: () => [sibling({ descricao: '' }, { descricao: null })],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: null });
  });

  it('keeps all sibling and parent writes atomic when one tax document conflicts', async () => {
    db.seed(TAX_PATH, { cfop: 'remote' });
    await expect(
      save({
        baseline: BASELINE,
        siblingWrites: () => [
          sibling(null),
          sibling({ cfop: 'loaded' }, { cfop: 'local' }, 'set', TAX_PATH),
        ],
      }),
    ).rejects.toBeInstanceOf(RecordConflictError);
    expect(db.read(EXTRA_PATH)).toBeUndefined();
    expect(db.read(DOC_PATH)).toEqual(BASELINE);
    expect(db.read(TAX_PATH)).toEqual({ cfop: 'remote' });
  });

  it('rechecks sibling data on OCC retry and never commits the losing parent patch', async () => {
    db.seed(EXTRA_PATH, { descricao: 'loaded' });
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.set(db.docRef(EXTRA_PATH) as never, { descricao: 'remote' });
      });
    };
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling({ descricao: 'loaded' })] }),
    ).rejects.toMatchObject({ documents: [{ fields: ['descricao'] }] });
    expect(db.occ.txLog.some((event) => event.phase === 'abort')).toBe(true);
    expect(db.read(DOC_PATH)).toEqual(BASELINE);
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'remote' });
  });

  it('detects a creation between the absent-target read and commit', async () => {
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.set(db.docRef(EXTRA_PATH) as never, { descricao: 'remote' });
      });
    };
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling(null)] }),
    ).rejects.toMatchObject({ documents: [{ fields: ['@exists'] }] });
    expect(db.read(DOC_PATH)).toEqual(BASELINE);
  });

  it('preserves transaction-fresh ignored metadata on a successful retry', async () => {
    db.seed(EXTRA_PATH, { descricao: 'loaded', timestamp: 1, id: 'singleton' });
    db.occ.beforeCommit = async () => {
      db.occ.beforeCommit = null;
      await db.occ.runTransaction(async (tx) => {
        tx.update(db.docRef(EXTRA_PATH) as never, { timestamp: 2 });
      });
    };
    const result = await save({
      baseline: BASELINE,
      siblingWrites: () => [
        sibling(
          { descricao: 'loaded', timestamp: 1, id: 'singleton' },
          { descricao: 'local', timestamp: 1, id: 'singleton' },
        ),
      ],
    });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'local', timestamp: 2, id: 'singleton' });
    expect(result.documents[0]?.data).toEqual(db.read(EXTRA_PATH));
  });

  it('aborts a sibling-only save if the parent is deleted, even without a parent baseline', async () => {
    await db.occ.runTransaction(async (tx) => {
      tx.delete(db.docRef(DOC_PATH) as never);
    });
    await expect(
      save({ dirtyFields: {}, siblingWrites: () => [sibling(null)] }),
    ).rejects.toMatchObject({ missing: true });
    expect(db.read(EXTRA_PATH)).toBeUndefined();
  });

  it('an `overwrite` sibling needs no baseline and replaces whatever is stored', async () => {
    const write = (over: Record<string, unknown>) => {
      const base = sibling(null, { descricao: 'mine' });
      return { ...base, guard: { ...base.guard, baseline: undefined, ...over } };
    };
    await expect(save({ siblingWrites: () => [write({})] })).rejects.toMatchObject({
      name: 'MissingTransactionBaselineError',
    });
    db.seed(EXTRA_PATH, { descricao: 'another writer' });
    await save({ dirtyFields: {}, siblingWrites: () => [write({ overwrite: true })] });
    expect(db.read(EXTRA_PATH)).toEqual({ descricao: 'mine' });
  });

  it('an `overwrite` sibling still aborts with a conflict on the record itself', async () => {
    db.seed(DOC_PATH, { ...BASELINE, precos: { varejo: 1 } });
    const base = sibling(null, { descricao: 'mine' });
    await expect(
      save({
        baseline: BASELINE,
        siblingWrites: () => [
          { ...base, guard: { ...base.guard, baseline: undefined, overwrite: true } },
        ],
      }),
    ).rejects.toBeInstanceOf(RecordConflictError);
    expect(db.read(EXTRA_PATH)).toBeUndefined();
  });

  it('ignores a no-op deletion of a confirmed absent document', async () => {
    await expect(
      save({ dirtyFields: {}, siblingWrites: () => [sibling(null, {}, 'delete')] }),
    ).rejects.toMatchObject({ name: 'NothingChangedError' });
    expect(h.runTransaction).not.toHaveBeenCalled();
  });

  it('reports a third change after the displayed baseline was explicitly accepted', async () => {
    db.seed(EXTRA_PATH, { descricao: 'third writer' });
    await expect(
      save({ baseline: BASELINE, siblingWrites: () => [sibling({ descricao: 'reviewed' })] }),
    ).rejects.toMatchObject({ documents: [{ current: { descricao: 'third writer' } }] });
  });
});
