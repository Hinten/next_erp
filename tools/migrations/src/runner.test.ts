import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrationDb } from './admin';
import {
  AtomicBatchSizeError,
  BatchWriter,
  ESCRITAS_MAXIMA,
  ESCRITAS_PADRAO,
  MigrationArgError,
  type MigrationContext,
  emPiscinaOrdenada,
  escritasDe,
  isMainModule,
  parseArgs,
  runMigration,
} from './runner';

// `runMigration` builds its Firestore handle through `migrationDb`; no test here
// may ever reach a real credential or project.
vi.mock('./admin', () => ({ migrationDb: vi.fn() }));
const migrationDbMock = vi.mocked(migrationDb);

describe('isMainModule', () => {
  const argvOriginal = process.argv[1];
  afterEach(() => {
    process.argv[1] = argvOriginal as string;
  });

  it('matches when the module IS the process entrypoint', () => {
    const entry =
      process.platform === 'win32'
        ? 'C:\\repo\\tools\\migrations\\src\\x\\audit.ts'
        : '/repo/tools/migrations/src/x/audit.ts';
    process.argv[1] = entry;
    expect(isMainModule(pathToFileURL(entry).href)).toBe(true);
  });

  it('⚠️ rejects the two-slash `file://C:/…` shape the old guard produced', () => {
    // The old guard was `import.meta.url === `file://${argv[1].replace(/\\/g,'/')}``.
    // On a Windows drive path that yields `file://C:/…` while the loader gives
    // `file:///C:/…` — three slashes, drive letter after an empty authority. It
    // therefore NEVER matched: `runMigration` was never called and the script
    // exited 0 having done nothing. Green on Linux CI, silent no-op on Windows.
    //
    // Asserted against the literal bad URL rather than by re-deriving it, so the
    // expectation holds on both platforms (on Linux the old template happened to
    // be correct, which is exactly why this shipped).
    process.argv[1] = 'C:\\repo\\tools\\migrations\\src\\x\\audit.ts';
    expect(isMainModule('file://C:/repo/tools/migrations/src/x/audit.ts')).toBe(false);
  });

  it('does not match when the module was merely imported', () => {
    const entry =
      process.platform === 'win32'
        ? 'C:\\repo\\node_modules\\vitest\\x.js'
        : '/repo/nm/vitest/x.js';
    process.argv[1] = entry;
    const outro = process.platform === 'win32' ? 'C:\\repo\\src\\audit.ts' : '/repo/src/audit.ts';
    expect(isMainModule(pathToFileURL(outro).href)).toBe(false);
  });

  it('returns false when there is no entrypoint at all', () => {
    process.argv[1] = undefined as unknown as string;
    expect(isMainModule('file:///whatever.ts')).toBe(false);
    process.argv[1] = '';
    expect(isMainModule('file:///whatever.ts')).toBe(false);
  });
});

describe('parseArgs', () => {
  it('requires --project', () => {
    expect(() => parseArgs([])).toThrow(MigrationArgError);
    expect(() => parseArgs(['--apply'])).toThrow(/--project/);
  });

  it('defaults to a dry-run', () => {
    expect(parseArgs(['--project', 'staging-x'])).toEqual({
      projectId: 'staging-x',
      apply: false,
      reportOnly: false,
      serviceAccountPath: undefined,
      targets: [],
    });
  });

  it('enables writes with --apply', () => {
    expect(parseArgs(['--project', 'staging-x', '--apply']).apply).toBe(true);
  });

  it('accepts the --flag=value form and a service-account override', () => {
    expect(parseArgs(['--project=staging-x', '--service-account=/tmp/sa.json'])).toEqual({
      projectId: 'staging-x',
      apply: false,
      reportOnly: false,
      serviceAccountPath: '/tmp/sa.json',
      targets: [],
    });
  });

  it('parses --target as a trimmed, blank-free list', () => {
    expect(parseArgs(['--project', 'x', '--target', 'clientes, cheque']).targets).toEqual([
      'clientes',
      'cheque',
    ]);
    expect(parseArgs(['--project=x', '--target=clientes']).targets).toEqual(['clientes']);
    expect(parseArgs(['--project=x', '--target=,,']).targets).toEqual([]);
  });

  it('enables the pre-flight shape report with --report-only', () => {
    expect(parseArgs(['--project', 'staging-x', '--report-only']).reportOnly).toBe(true);
  });

  it('refuses --report-only together with --apply', () => {
    // The report writes nothing by definition; combining them would silently
    // pick one, and the operator would not know which.
    expect(() => parseArgs(['--project', 'x', '--report-only', '--apply'])).toThrow(
      /cannot be combined/,
    );
  });

  it('rejects an unknown flag', () => {
    expect(() => parseArgs(['--project', 'x', '--force'])).toThrow(/Unknown argument/);
  });

  it('rejects a flag where a value is expected (does not consume the next flag)', () => {
    expect(() => parseArgs(['--project', '--apply'])).toThrow(/--project requires a value/);
    expect(() => parseArgs(['--project', 'x', '--service-account', '--apply'])).toThrow(
      /--service-account requires a value/,
    );
    expect(() => parseArgs(['--project', 'x', '--target', '--apply'])).toThrow(
      /--target requires a value/,
    );
  });

  it('rejects a trailing flag with no value', () => {
    expect(() => parseArgs(['--project'])).toThrow(MigrationArgError);
  });
});

describe('parseArgs — --escritas, the walk width parsed once for every pass', () => {
  it('is absent unless passed, and escritasDe then applies ESCRITAS_PADRAO (96)', () => {
    const args = parseArgs(['--project', 'p', '--apply']);
    expect('escritas' in args).toBe(false);
    expect(ESCRITAS_PADRAO).toBe(96);
    expect(escritasDe({ args })).toBe(ESCRITAS_PADRAO);
    // A hand-built test ctx (`args: {}`) gets the default too.
    expect(escritasDe({ args: {} })).toBe(ESCRITAS_PADRAO);
  });

  it('reads both spellings, and escritasDe hands the value back', () => {
    expect(parseArgs(['--escritas', '128', '--project', 'p']).escritas).toBe(128);
    const args = parseArgs(['--project', 'p', '--escritas=32']);
    expect(args.escritas).toBe(32);
    expect(escritasDe({ args })).toBe(32);
    expect(parseArgs(['--project', 'p', '--escritas', '1']).escritas).toBe(1);
    expect(parseArgs(['--project', 'p', '--escritas', String(ESCRITAS_MAXIMA)]).escritas).toBe(
      ESCRITAS_MAXIMA,
    );
  });

  it.each([['0'], ['257'], ['abc'], ['1.5'], ['-4'], [''], ['1e2'], [' 8']])(
    'refuses %j in both spellings',
    (v) => {
      expect(() => parseArgs(['--project', 'p', '--escritas', v])).toThrow(MigrationArgError);
      expect(() => parseArgs(['--project', 'p', `--escritas=${v}`])).toThrow(MigrationArgError);
    },
  );

  it('refuses a missing value instead of eating the next flag', () => {
    expect(() => parseArgs(['--project', 'p', '--escritas'])).toThrow(
      /--escritas requires a value/,
    );
    expect(() => parseArgs(['--project', 'p', '--escritas', '--apply'])).toThrow(
      /--escritas requires a value/,
    );
  });
});

describe('runMigration — the argv a script hands it', () => {
  it('parses the argv it is GIVEN, not the process’s, before any credential is read', async () => {
    // The process argv here is vitest's own; a runner that still read it would refuse an
    // unknown vitest flag instead. The body is never reached: the refusal comes first.
    const body = () => Promise.reject(new Error('the body must not run'));
    await expect(runMigration('x', body, [])).rejects.toThrow(/--project <id> is required/);
    await expect(runMigration('x', body, ['--project', 'x', '--dias', '3'])).rejects.toThrow(
      /Unknown argument: --dias/,
    );
  });
});

describe('BatchWriter.updateGuarded — rule 7 tier 1', () => {
  // The patch a migration writes is DERIVED from a snapshot it read, so a blind
  // `update()` holds its decision only at READ time. This asserts the precondition
  // actually reaches Firestore and that a miss is reported rather than thrown.

  type Call = { data: unknown; precondition: unknown };

  function fakeRef(onUpdate?: () => never) {
    const calls: Call[] = [];
    const ref = {
      calls,
      update: async (data: unknown, precondition: unknown) => {
        calls.push({ data, precondition });
        if (onUpdate) onUpdate();
      },
    };
    return ref as unknown as Parameters<BatchWriter['updateGuarded']>[0] & { calls: Call[] };
  }

  const TS = { seconds: 1, nanoseconds: 2 } as unknown as Parameters<
    BatchWriter['updateGuarded']
  >[2];
  const db = {} as never;

  it('sends the lastUpdateTime precondition and counts the write', async () => {
    const w = new BatchWriter(db, true);
    const ref = fakeRef();

    await expect(w.updateGuarded(ref, { a: 1 }, TS)).resolves.toBe(true);

    expect(ref.calls).toHaveLength(1);
    expect(ref.calls[0]!.data).toEqual({ a: 1 });
    // ⚠️ Asserted by SHAPE — a plain `update(data)` with no second argument is the
    // exact regression this guard exists to prevent, and it would still resolve.
    expect(ref.calls[0]!.precondition).toEqual({ lastUpdateTime: TS });
    expect(w.committed).toBe(1);
  });

  it('resolves FALSE on FAILED_PRECONDITION instead of throwing', async () => {
    // A conflict is this document losing a race, not the pass failing — the
    // caller records it and the other 399 documents still go through.
    const w = new BatchWriter(db, true);
    const ref = fakeRef(() => {
      throw Object.assign(new Error('failed precondition'), { code: 9 });
    });

    await expect(w.updateGuarded(ref, { a: 1 }, TS)).resolves.toBe(false);
    expect(w.committed).toBe(0);
  });

  it('RETHROWS any other error — a real fault must not read as a conflict', async () => {
    const w = new BatchWriter(db, true);
    const ref = fakeRef(() => {
      throw Object.assign(new Error('permission denied'), { code: 7 });
    });

    await expect(w.updateGuarded(ref, { a: 1 }, TS)).rejects.toThrow(/permission denied/);
  });

  it('writes NOTHING in dry-run, and still reports success', async () => {
    // Dry-run must reach the same verdicts as `--apply` without touching
    // Firestore, or the rehearsal stops predicting the real run.
    const w = new BatchWriter(db, false);
    const ref = fakeRef();

    await expect(w.updateGuarded(ref, { a: 1 }, TS)).resolves.toBe(true);
    expect(ref.calls).toHaveLength(0);
    expect(w.committed).toBe(0);
  });
});

/**
 * `BatchWriter.set` — the first primitive in this package that MINTS documents
 * (#1398's conversion), where every script before it patched fields.
 *
 * ⚠️ The two properties below are the ones a caller's correctness rests on, and
 * neither is visible from the call site: whether the merge flag actually reaches
 * Firestore, and whether dry-run really writes nothing. A `set` that silently
 * dropped `{ merge: true }` would overwrite the row it was asked to add to —
 * destroying, in the conversion's case, every unit a previous run had moved.
 */
describe('BatchWriter.set — minting documents', () => {
  type SetCall = { data: unknown; options: unknown };

  function fakeBatch() {
    const sets: SetCall[] = [];
    let commits = 0;
    return {
      sets,
      commits: () => commits,
      db: {
        batch: () => ({
          set: (_ref: unknown, data: unknown, options?: unknown) => sets.push({ data, options }),
          update: () => undefined,
          commit: async () => {
            commits += 1;
          },
        }),
      } as never,
    };
  }

  const ref = {} as never;

  it('passes { merge: true } through, so an increment can create its own row', async () => {
    // ⚠️ Asserted by SHAPE. A plain `set(ref, data)` also "works" and also
    // resolves — it just blows away every sibling field the row already had.
    const b = fakeBatch();
    const w = new BatchWriter(b.db, true);

    await w.set(ref, { a: 1 }, { merge: true });
    await w.flush();

    expect(b.sets).toEqual([{ data: { a: 1 }, options: { merge: true } }]);
  });

  it('sends NO options when merge is not asked for', async () => {
    const b = fakeBatch();
    const w = new BatchWriter(b.db, true);

    await w.set(ref, { a: 1 });
    await w.flush();

    // `undefined`, not `{ merge: false }` — the SDK treats a present options
    // object differently from an absent one on some paths.
    expect(b.sets).toEqual([{ data: { a: 1 }, options: undefined }]);
  });

  it('writes NOTHING in dry-run', async () => {
    const b = fakeBatch();
    const w = new BatchWriter(b.db, false);

    await w.set(ref, { a: 1 }, { merge: true });
    await w.flush();

    expect(b.sets).toEqual([]);
    expect(w.committed).toBe(0);
  });

  it('counts toward committed only once flushed', async () => {
    const b = fakeBatch();
    const w = new BatchWriter(b.db, true);

    await w.set(ref, { a: 1 });
    expect(w.committed).toBe(0); // still buffered — a crash here writes nothing
    await w.flush();
    expect(w.committed).toBe(1);
    expect(b.commits()).toBe(1);
  });

  // ⚠️ The conversion flushes per PRODUTO so its parent-decrement and
  // child-increment land together. A second flush with nothing buffered must be
  // free, or that per-unit discipline would cost an empty commit per produto.
  it('is a no-op when flushed twice', async () => {
    const b = fakeBatch();
    const w = new BatchWriter(b.db, true);

    await w.set(ref, { a: 1 });
    await w.flush();
    await w.flush();

    expect(b.commits()).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/*                              Bounded concurrency                           */
/* -------------------------------------------------------------------------- */

function adiado<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let every queued microtask and one macrotask run. */
const drenar = () => new Promise<void>((res) => setTimeout(res, 0));

describe('emPiscinaOrdenada — bounded, input-ordered, never fail-fast', () => {
  it('reports results in INPUT order when completion order is shuffled', async () => {
    const itens = [0, 1, 2, 3, 4];
    const gates = itens.map(() => adiado<string>());
    const p = emPiscinaOrdenada(itens, itens.length, (_item, i) => gates[i]!.promise);

    await drenar();
    // Finish in the order 3, 0, 4, 1, 2 — nothing like the input order.
    for (const i of [3, 0, 4, 1, 2]) {
      gates[i]!.resolve(`v${i}`);
      await drenar();
    }
    const { resultados, primeiraFalha } = await p;

    expect(resultados).toEqual(itens.map((i) => ({ status: 'fulfilled', value: `v${i}` })));
    expect(primeiraFalha).toBeUndefined();
  });

  it('never has more than `limite` items in flight — and does reach it', async () => {
    let emVoo = 0;
    let pico = 0;
    const itens = Array.from({ length: 20 }, (_, i) => i);
    const { resultados } = await emPiscinaOrdenada(itens, 3, async (i) => {
      emVoo += 1;
      pico = Math.max(pico, emVoo);
      await new Promise((res) => setTimeout(res, (i * 7) % 5));
      emVoo -= 1;
      return i;
    });

    // `toBe(3)`, not `<= 3`: a pool that ran everything serially would pass the bound
    // and still be the sequential loop this helper exists to replace.
    expect(pico).toBe(3);
    expect(resultados.map((r) => r?.status)).toEqual(itens.map(() => 'fulfilled'));
  });

  it('starts NO new item after a rejection, yet waits for the ones already started', async () => {
    const erro = new Error('UNAVAILABLE');
    const iniciados: number[] = [];
    const lento = adiado<string>();
    const p = emPiscinaOrdenada([0, 1, 2, 3, 4], 2, (i) => {
      iniciados.push(i);
      if (i === 0) return lento.promise;
      if (i === 1) return Promise.reject(erro);
      return Promise.resolve(`v${i}`);
    });

    let assentou = false;
    void p.then(() => {
      assentou = true;
    });
    await drenar();
    // Item 0 is still on the wire: the pool must NOT have returned yet.
    expect(assentou).toBe(false);
    expect(iniciados).toEqual([0, 1]);

    lento.resolve('v0');
    const { resultados, primeiraFalha } = await p;

    // The worker that carried item 0 saw the failure and took nothing new.
    expect(iniciados).toEqual([0, 1]);
    expect(resultados).toEqual([
      { status: 'fulfilled', value: 'v0' },
      { status: 'rejected', reason: erro },
      undefined,
      undefined,
      undefined,
    ]);
    expect(primeiraFalha).toEqual({ reason: erro });
  });

  it('records a SYNCHRONOUS throw from fn as a rejection instead of escaping', async () => {
    const erro = new Error('sync');
    const { resultados, primeiraFalha } = await emPiscinaOrdenada([0], 1, () => {
      throw erro;
    });
    expect(resultados).toEqual([{ status: 'rejected', reason: erro }]);
    expect(primeiraFalha?.reason).toBe(erro);
  });

  it('refuses a limite that is not an integer >= 1, before anything starts', async () => {
    const fn = vi.fn(async () => 1);
    for (const limite of [0, -1, 1.5, Number.NaN]) {
      await expect(emPiscinaOrdenada([1, 2], limite, fn)).rejects.toThrow(RangeError);
    }
    expect(fn).not.toHaveBeenCalled();
    // The boundary itself is valid.
    await expect(emPiscinaOrdenada([1, 2], 1, fn)).resolves.toMatchObject({
      primeiraFalha: undefined,
    });
  });

  it('handles an empty input', async () => {
    await expect(emPiscinaOrdenada([], 4, async () => 1)).resolves.toEqual({
      resultados: [],
      primeiraFalha: undefined,
    });
  });
});

describe('BatchWriter.updateGuardedMany — tier 1 per document, concurrent across documents', () => {
  type Call = { data: unknown; precondition: unknown };
  const TS1 = { seconds: 1 } as unknown as Parameters<BatchWriter['updateGuarded']>[2];
  const TS2 = { seconds: 2 } as unknown as Parameters<BatchWriter['updateGuarded']>[2];

  function ref(erro?: unknown) {
    const calls: Call[] = [];
    return {
      calls,
      update: async (data: unknown, precondition: unknown) => {
        calls.push({ data, precondition });
        if (erro !== undefined) throw erro;
      },
    } as unknown as Parameters<BatchWriter['updateGuarded']>[0] & { calls: Call[] };
  }

  it('dry-run: every verdict is true and NO RPC is issued', async () => {
    const w = new BatchWriter({} as never, false);
    const refs = [ref(), ref()];
    const { resultados, primeiraFalha } = await w.updateGuardedMany(
      refs.map((r) => ({ ref: r, data: { a: 1 }, lastUpdateTime: TS1 })),
    );
    expect(resultados).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'fulfilled', value: true },
    ]);
    expect(primeiraFalha).toBeUndefined();
    expect(refs.flatMap((r) => r.calls)).toEqual([]);
    expect(w.committed).toBe(0);
  });

  it('sends EACH item its own precondition; a code-9 loss is `false` and aborts nothing', async () => {
    const w = new BatchWriter({} as never, true);
    const perdeu = Object.assign(new Error('failed precondition'), { code: 9 });
    const refs = [ref(), ref(perdeu), ref()];
    const { resultados, primeiraFalha } = await w.updateGuardedMany([
      { ref: refs[0]!, data: { a: 0 }, lastUpdateTime: TS1 },
      { ref: refs[1]!, data: { a: 1 }, lastUpdateTime: TS2 },
      { ref: refs[2]!, data: { a: 2 }, lastUpdateTime: TS1 },
    ]);

    expect(resultados.map((r) => (r?.status === 'fulfilled' ? r.value : r))).toEqual([
      true,
      false,
      true,
    ]);
    expect(primeiraFalha).toBeUndefined();
    expect(refs[1]!.calls).toEqual([{ data: { a: 1 }, precondition: { lastUpdateTime: TS2 } }]);
    expect(refs[2]!.calls).toHaveLength(1); // the loss did not stop the pool
    expect(w.committed).toBe(2);
  });

  it('surfaces a non-9 fault in primeiraFalha and starts nothing after it', async () => {
    const w = new BatchWriter({} as never, true);
    const falha = Object.assign(new Error('permission denied'), { code: 7 });
    const refs = [ref(), ref(falha), ref()];
    const { resultados, primeiraFalha } = await w.updateGuardedMany(
      refs.map((r) => ({ ref: r, data: { a: 1 }, lastUpdateTime: TS1 })),
      1,
    );

    expect(primeiraFalha?.reason).toBe(falha);
    expect(resultados[0]).toEqual({ status: 'fulfilled', value: true });
    expect(resultados[1]).toEqual({ status: 'rejected', reason: falha });
    expect(resultados[2]).toBeUndefined();
    expect(refs[2]!.calls).toEqual([]);
  });
});

describe('BatchWriter.registrarCommitExterno — writes made outside the shared writer', () => {
  it('adds to committed, defaults to one document, and rejects a non-count', () => {
    const writer = new BatchWriter({} as never, true);
    writer.registrarCommitExterno();
    writer.registrarCommitExterno(299);
    writer.registrarCommitExterno(0);
    expect(writer.committed).toBe(300);
    expect(() => writer.registrarCommitExterno(-1)).toThrow(RangeError);
    expect(() => writer.registrarCommitExterno(1.5)).toThrow(RangeError);
    expect(writer.committed).toBe(300);
  });
});

describe('BatchWriter.commitAtomic — one unit, one batch of its own', () => {
  function fakeDb() {
    const lotes: Array<{ ops: unknown[]; commits: number }> = [];
    const batch = vi.fn(() => {
      const lote = { ops: [] as unknown[], commits: 0 };
      lotes.push(lote);
      return {
        update: (...a: unknown[]) => lote.ops.push(['update', ...a]),
        set: (...a: unknown[]) => lote.ops.push(['set', ...a]),
        commit: async () => {
          lote.commits += 1;
        },
      };
    });
    return { db: { batch } as never, batchSpy: batch, lotes };
  }

  it('dry-run: returns 0 without calling build or opening a batch', async () => {
    const f = fakeDb();
    const w = new BatchWriter(f.db, false);
    const build = vi.fn(() => 2);
    await expect(w.commitAtomic(build)).resolves.toBe(0);
    expect(build).not.toHaveBeenCalled();
    expect(f.batchSpy).not.toHaveBeenCalled();
    expect(w.committed).toBe(0);
  });

  it('commits a FRESH batch, apart from the shared buffered one, and counts it', async () => {
    const f = fakeDb();
    const w = new BatchWriter(f.db, true);
    await w.update({} as never, { compartilhado: true }); // buffered in the shared batch

    const n = await w.commitAtomic((b) => {
      b.update({} as never, { pai: -1 });
      b.set({} as never, { filho: 1 }, { merge: true });
      return 2;
    });

    expect(n).toBe(2);
    expect(w.committed).toBe(2);
    expect(f.lotes).toHaveLength(2);
    // The shared batch is still uncommitted; only the unit's own batch landed.
    expect(f.lotes[0]!.commits).toBe(0);
    expect(f.lotes[1]!.commits).toBe(1);
    expect(f.lotes[1]!.ops).toHaveLength(2);

    await w.flush();
    expect(w.committed).toBe(3);
  });

  it('accepts exactly 500 ops and refuses 501 or a negative count, without committing', async () => {
    const f = fakeDb();
    const w = new BatchWriter(f.db, true);
    await expect(w.commitAtomic(() => 500)).resolves.toBe(500);

    await expect(w.commitAtomic(() => 501)).rejects.toThrow(AtomicBatchSizeError);
    await expect(w.commitAtomic(() => -1)).rejects.toThrow(AtomicBatchSizeError);
    expect(f.lotes.map((l) => l.commits)).toEqual([1, 0, 0]);
    expect(w.committed).toBe(500);
  });
});

/* -------------------------------------------------------------------------- */
/*                    runMigration — report-only opt-in, abort                */
/* -------------------------------------------------------------------------- */

describe('runMigration — --report-only is a per-script opt-in, and an abort is recorded', () => {
  let dir: string;
  let logs: string[];

  function fakeDb(commit: () => Promise<void> = async () => undefined) {
    const commits = vi.fn(commit);
    const db = {
      batch: () => ({ update: () => undefined, set: () => undefined, commit: commits }),
    };
    migrationDbMock.mockReturnValue(db as never);
    return { commits };
  }

  function linhasDoJsonl(): Array<Record<string, unknown>> {
    const arquivos = readdirSync(join(dir, 'out'));
    expect(arquivos).toHaveLength(1);
    return readFileSync(join(dir, 'out', arquivos[0]!), 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'runner-test-'));
    logs = [];
    migrationDbMock.mockReset();
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      logs.push(String(m));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('REFUSES --report-only for a body that did not opt in, before any handle is built', async () => {
    const body = vi.fn(async () => ({ docsScanned: 0, docsChanged: 0 }));
    const p = runMigration('x', body, ['--project', 'p', '--report-only']);
    await expect(p).rejects.toThrow(MigrationArgError);
    await expect(p).rejects.toThrow('x does not implement --report-only; run a dry-run instead');
    expect(migrationDbMock).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });

  it('REFUSES --escritas for a body that did not opt in, before any handle is built', async () => {
    const body = vi.fn(async () => ({ docsScanned: 0, docsChanged: 0 }));
    const p = runMigration('x', body, ['--project', 'p', '--escritas', '64'], {
      reportOnly: true,
    });
    await expect(p).rejects.toThrow(MigrationArgError);
    await expect(p).rejects.toThrow('x does not take --escritas; its write width is fixed');
    expect(migrationDbMock).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });

  it('hands --escritas to a body that opted in', async () => {
    fakeDb();
    let largura: number | undefined;
    await runMigration(
      'x',
      async (ctx) => {
        largura = escritasDe(ctx);
        return { docsScanned: 0, docsChanged: 0 };
      },
      ['--project', 'p', '--escritas', '64'],
      { escritas: true },
    );
    expect(largura).toBe(64);
  });

  it('passes reportOnly=true to a body that opted in', async () => {
    fakeDb();
    let visto: Pick<MigrationContext, 'apply' | 'reportOnly'> | undefined;
    await runMigration(
      'x',
      async (ctx) => {
        visto = { apply: ctx.apply, reportOnly: ctx.reportOnly };
        return { docsScanned: 3, docsChanged: 0 };
      },
      ['--project', 'p', '--report-only'],
      { reportOnly: true },
    );
    expect(visto).toEqual({ apply: false, reportOnly: true });
    expect(logs.some((l) => l.includes('mode=REPORT-ONLY'))).toBe(true);
  });

  it('leaves a plain dry-run of a non-opted body unchanged', async () => {
    fakeDb();
    let visto: Pick<MigrationContext, 'apply' | 'reportOnly'> | undefined;
    await runMigration(
      'x',
      async (ctx) => {
        visto = { apply: ctx.apply, reportOnly: ctx.reportOnly };
        ctx.sink.change('a/1', 'f', 1, 2);
        return { docsScanned: 1, docsChanged: 1 };
      },
      ['--project', 'p'],
    );
    expect(visto).toEqual({ apply: false, reportOnly: false });
    expect(linhasDoJsonl()).toEqual([{ kind: 'change', path: 'a/1', field: 'f', from: 1, to: 2 }]);
    expect(logs.some((l) => l.includes('] done:'))).toBe(true);
  });

  it('on a body error: no flush, an `aborted` record, the stream closed, the SAME error out', async () => {
    const { commits } = fakeDb();
    const erro = new Error('the body failed');
    const p = runMigration(
      'x',
      async (ctx) => {
        ctx.sink.change('a/1', 'f', 1, 2);
        await ctx.writer.update({} as never, { f: 2 });
        ctx.sink.change('a/2', 'f', 1, 2);
        await ctx.writer.update({} as never, { f: 2 });
        throw erro;
      },
      ['--project', 'p', '--apply'],
    );

    await expect(p).rejects.toBe(erro);
    // The two buffered updates were deliberately NOT committed.
    expect(commits).not.toHaveBeenCalled();
    const linhas = linhasDoJsonl();
    expect(linhas).toHaveLength(3); // both intent lines survive, then the marker
    expect(linhas.at(-1)).toEqual({
      kind: 'aborted',
      committedWrites: 0,
      loggedChanges: 2,
      loggedSkips: 0,
    });
    expect(logs.some((l) => l.includes('] ABORTED:'))).toBe(true);
    expect(logs.some((l) => l.includes('] done:'))).toBe(false);
  });

  it('counts the writes that DID commit before the abort', async () => {
    fakeDb();
    const erro = new Error('after one batch');
    await expect(
      runMigration(
        'x',
        async (ctx) => {
          // 400 = the runner's batch size: the 400th update flushes one full batch.
          for (let i = 0; i < 400; i += 1) await ctx.writer.update({} as never, { i });
          await ctx.writer.update({} as never, { i: 400 }); // buffered, never sent
          throw erro;
        },
        ['--project', 'p', '--apply'],
      ),
    ).rejects.toBe(erro);
    expect(linhasDoJsonl().at(-1)).toMatchObject({ kind: 'aborted', committedWrites: 400 });
  });

  it('records the abort when the FINAL flush is what fails', async () => {
    const erro = Object.assign(new Error('deadline'), { code: 4 });
    fakeDb(() => Promise.reject(erro));
    await expect(
      runMigration(
        'x',
        async (ctx) => {
          await ctx.writer.update({} as never, { f: 1 });
          return { docsScanned: 1, docsChanged: 1 };
        },
        ['--project', 'p', '--apply'],
      ),
    ).rejects.toBe(erro);
    expect(linhasDoJsonl().at(-1)).toMatchObject({ kind: 'aborted', committedWrites: 0 });
    expect(logs.some((l) => l.includes('] done:'))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                Entrypoint guard — a source scan of this package            */
/* -------------------------------------------------------------------------- */

/** The non-comment lines of a TS source: line comments and JSDoc/block lines dropped. */
function linhasDeCodigo(texto: string): string[] {
  return texto.split('\n').filter((linha) => {
    const t = linha.trim();
    return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
  });
}

/** The identity-blind / Windows-broken entrypoint guards `isMainModule` replaced. */
const FORMAS_PROIBIDAS = [
  'argv[1]?.endsWith(',
  'argv[1].endsWith(',
  '`file://' + '${process.argv[1]}',
];

function formasProibidasEm(texto: string): string[] {
  const codigo = linhasDeCodigo(texto).join('\n');
  return FORMAS_PROIBIDAS.filter((forma) => codigo.includes(forma));
}

const GUARDA = 'isMainModule(import.meta.url)';

describe('entrypoint guard — the scanner itself', () => {
  it('flags a banned shape in CODE but not one a comment warns about', () => {
    expect(formasProibidasEm("const ok = process.argv[1]?.endsWith('migrate.ts');")).toEqual([
      'argv[1]?.endsWith(',
    ]);
    const template = 'if (import.meta.url === `file://' + '${process.argv[1]}`) run();';
    expect(formasProibidasEm(template)).toEqual([FORMAS_PROIBIDAS[2]]);
    // Near-miss: the SAME shapes inside the comments that explain why they are banned.
    expect(
      formasProibidasEm(
        "// never an `argv[1].endsWith('migrate.ts')` test\n" +
          '/**\n * never a `file://' +
          '${process.argv[1]}` template\n */\nconst x = 1;',
      ),
    ).toEqual([]);
  });

  it('does not count a commented-out guard as the guard', () => {
    expect(linhasDeCodigo(`// if (${GUARDA}) {}`).join('\n')).not.toContain(GUARDA);
    expect(linhasDeCodigo(`if (${GUARDA}) {}`).join('\n')).toContain(GUARDA);
  });
});

describe('entrypoint guard — every script in this package', () => {
  const srcDir = fileURLToPath(new URL('.', import.meta.url));
  const pacote = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const fontes = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({
      rel: f.split(sep).join('/'),
      codigo: linhasDeCodigo(readFileSync(join(srcDir, f), 'utf8')).join('\n'),
    }));
  /** `src/`-relative paths a package.json script runs with `tsx` — the entrypoints. */
  const entrypoints = new Set(
    Object.values(pacote.scripts).flatMap((s) =>
      [...s.matchAll(/tsx src\/(\S+\.ts)/g)].map((m) => m[1]!),
    ),
  );

  it('finds the sources it scans (a scan of nothing passes everything)', () => {
    expect(fontes.length).toBeGreaterThan(20);
    expect(entrypoints.size).toBeGreaterThan(20);
    expect(fontes.some((f) => f.rel === 'runner.ts')).toBe(true);
  });

  it('carries none of the banned guard shapes', () => {
    const achados = fontes
      .map((f) => ({ arquivo: f.rel, formas: formasProibidasEm(f.codigo) }))
      .filter((a) => a.formas.length > 0);
    expect(achados).toEqual([]);
  });

  it('guards every runMigration( caller with isMainModule, unless it is imported-only', () => {
    const semGuarda = fontes
      .filter((f) => f.rel !== 'runner.ts' && /\brunMigration\(/.test(f.codigo))
      .filter((f) => !f.codigo.includes(GUARDA))
      // Imported-only: no package.json script runs it, so it is never an entrypoint.
      .filter((f) => entrypoints.has(f.rel))
      .map((f) => f.rel);
    expect(semGuarda).toEqual([]);
  });

  it('every package.json entrypoint exists and carries the guard', () => {
    const porCaminho = new Map(fontes.map((f) => [f.rel, f.codigo]));
    const problemas = [...entrypoints]
      .filter((e) => !(porCaminho.get(e) ?? '').includes(GUARDA))
      .sort();
    expect(problemas).toEqual([]);
  });
});
