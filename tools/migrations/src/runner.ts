import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  DocumentReference,
  FieldPath,
  Firestore,
  Timestamp,
  WriteBatch,
} from 'firebase-admin/firestore';
import { migrationDb } from './admin';

/* -------------------------------------------------------------------------- */
/*                              Entrypoint guard                              */
/* -------------------------------------------------------------------------- */

/**
 * True when this module is the process entrypoint (`tsx src/…/migrate.ts`),
 * false when a test imports it. Every script in this package ends with
 * `if (isMainModule(import.meta.url)) …`, and a new one must too — it is the
 * only guard shape here, deliberately, so there is nothing to choose between.
 *
 * ⚠️ **Use this, never a `` `file://${process.argv[1]}` `` template.** On Windows
 * `import.meta.url` is `file:///C:/…` — three slashes, because the drive letter
 * follows an empty authority — while that template produces `file://C:/…`. The
 * comparison then silently fails, `runMigration` is never called, and the script
 * **exits 0 having done nothing**.
 *
 * A migration that reports success without touching a document is the worst
 * failure this package can have, and it reproduces only off Linux: CI is green,
 * the maintainer's own machine is a no-op. `pathToFileURL` builds the URL the
 * same way the loader does, on every platform.
 *
 * ⚠️ Nor a `process.argv[1].endsWith('migrate.ts')` test. It is Windows-safe but
 * identity-blind: **every** module in this package is named `migrate.ts`, so it
 * answers "is the entrypoint called migrate.ts", not "is the entrypoint me".
 * Nothing imports one migration from another today — that is the only reason it
 * worked, and it is not a property anyone would think to preserve.
 *
 * Both banned shapes, and a `runMigration(` caller without this guard, fail the
 * source scan in `runner.test.ts` ("entrypoint guard"): nothing else would.
 */
export function isMainModule(importMetaUrl: string): boolean {
  const entry = process.argv[1];
  if (entry == null || entry === '') return false;
  return importMetaUrl === pathToFileURL(entry).href;
}

/* -------------------------------------------------------------------------- */
/*                              CLI argument parsing                          */
/* -------------------------------------------------------------------------- */

export interface MigrationArgs {
  /** Target Firebase project — REQUIRED, never inferred. */
  projectId: string;
  /** Write changes. Default false (dry-run). */
  apply: boolean;
  /**
   * Classify and COUNT what is stored, without writing and without listing
   * per-document changes. The pre-flight pass you read before trusting a
   * dry-run: it answers "what shapes are actually in this corpus?" — which is
   * the question a change log cannot, because it only shows what the transform
   * already knows how to handle.
   *
   * Per-script OPT-IN: `runMigration` refuses the flag unless the script passes
   * `{ reportOnly: true }` (see {@link MigrationOptions}).
   */
  reportOnly: boolean;
  /** Optional explicit service-account file (else env). */
  serviceAccountPath?: string;
  /**
   * Comma-separated selector for migrations that can touch more than one
   * collection/field and want them enabled one group at a time. Empty when the
   * flag was not passed; a migration that does not use it ignores this.
   *
   * Parsed here rather than per-migration so `parseArgs` can keep REJECTING
   * genuinely unknown flags — that guard is what stops `--project --apply` from
   * silently running against a project literally named "--apply".
   */
  targets: string[];
  /**
   * `--escritas <n>`: writes in flight across a whole key walk
   * (`caminharEscrevendo`, `src/caminhada.ts`). `undefined` when the flag was not
   * passed — read it through {@link escritasDe}, which applies
   * {@link ESCRITAS_PADRAO}. Per-script OPT-IN like `--report-only`:
   * `runMigration` refuses the flag unless the script passes `{ escritas: true }`,
   * so a script whose width is fixed can never silently ignore it.
   */
  escritas?: number;
}

/**
 * Writes in flight across a key walk when `--escritas` is not passed.
 *
 * Throughput ≈ escritas ÷ write round trip (Little's law). From a laptop the
 * round trip measured ≈0.21–0.30 s on the production copy (2026-12-03), so 96
 * gives ≈320–460 writes/s: under Firestore's 500 ops/s starting rate for a key
 * range not yet split for load (its 500/50/5 ramp guidance), which is what a
 * key-ordered walk of a freshly imported collection writes into. From a machine
 * CLOSER to the region the same 96 is a higher rate — watch the progress line's
 * writes/s. `README.md` § Concurrency.
 */
export const ESCRITAS_PADRAO = 96;

/** A ceiling, so a typo (`--escritas 960`) cannot stampede one key range. */
export const ESCRITAS_MAXIMA = 256;

/** The walk width a body should use: `--escritas`, else {@link ESCRITAS_PADRAO}. */
export function escritasDe(ctx: { args: Pick<MigrationArgs, 'escritas'> }): number {
  return ctx.args.escritas ?? ESCRITAS_PADRAO;
}

export class MigrationArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationArgError';
  }
}

/**
 * Read the value token after a `--flag <value>` argument, rejecting a missing
 * value or another flag — so `--project --apply` errors out instead of treating
 * `--apply` as the project id and running against an invalid target.
 */
function requireValue(next: string | undefined, flag: string): string {
  if (next === undefined || next.startsWith('--')) {
    throw new MigrationArgError(`${flag} requires a value.`);
  }
  return next;
}

/** `--escritas` value: an integer in 1..{@link ESCRITAS_MAXIMA}, nothing else. */
function lerEscritas(bruto: string | undefined): number {
  const valor = requireValue(bruto, '--escritas');
  const n = /^\d+$/.test(valor) ? Number(valor) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > ESCRITAS_MAXIMA) {
    throw new MigrationArgError(
      `--escritas must be an integer between 1 and ${ESCRITAS_MAXIMA}, got "${valor}".`,
    );
  }
  return n;
}

/**
 * Parse the migration CLI contract (see `tools/migrations/README.md`):
 *   --project <id>   REQUIRED — never defaults, so prod is never touched by accident
 *   --apply          write changes (omit for a dry-run that only logs)
 *   --report-only    classify + count stored shapes, write nothing
 *   --service-account <path>   optional credential override
 *   --target <a,b>   optional migration-specific selector (see MigrationArgs)
 *   --escritas <n>   writes in flight across a key walk, 1..256 (see MigrationArgs)
 * Throws `MigrationArgError` on a missing/unknown flag.
 */
export function parseArgs(argv: readonly string[]): MigrationArgs {
  let projectId: string | undefined;
  let apply = false;
  let reportOnly = false;
  let serviceAccountPath: string | undefined;
  let targetsRaw: string | undefined;
  let escritas: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--report-only') {
      reportOnly = true;
    } else if (arg === '--project') {
      projectId = requireValue(argv[i + 1], '--project');
      i += 1;
    } else if (arg.startsWith('--project=')) {
      projectId = arg.slice('--project='.length);
    } else if (arg === '--service-account') {
      serviceAccountPath = requireValue(argv[i + 1], '--service-account');
      i += 1;
    } else if (arg.startsWith('--service-account=')) {
      serviceAccountPath = arg.slice('--service-account='.length);
    } else if (arg === '--target') {
      targetsRaw = requireValue(argv[i + 1], '--target');
      i += 1;
    } else if (arg.startsWith('--target=')) {
      targetsRaw = arg.slice('--target='.length);
    } else if (arg === '--escritas') {
      escritas = lerEscritas(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--escritas=')) {
      escritas = lerEscritas(arg.slice('--escritas='.length));
    } else {
      throw new MigrationArgError(`Unknown argument: ${arg}`);
    }
  }

  if (!projectId || projectId.trim().length === 0) {
    throw new MigrationArgError(
      '--project <id> is required. The migration refuses to guess the target project.',
    );
  }
  if (apply && reportOnly) {
    throw new MigrationArgError('--report-only cannot be combined with --apply.');
  }
  const targets = (targetsRaw ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '');

  return {
    projectId: projectId.trim(),
    apply,
    reportOnly,
    serviceAccountPath,
    targets,
    ...(escritas === undefined ? {} : { escritas }),
  };
}

/* -------------------------------------------------------------------------- */
/*                          Change log + batched writes                       */
/* -------------------------------------------------------------------------- */

/** Records every intended field change / skip to a timestamped `out/` log. */
export class ChangeSink {
  changes = 0;
  skips = 0;

  constructor(private readonly stream: WriteStream) {}

  change(path: string, field: string, from: unknown, to: unknown): void {
    this.changes += 1;
    this.stream.write(`${JSON.stringify({ kind: 'change', path, field, from, to })}\n`);
  }

  skip(path: string, field: string, value: unknown, reason: string): void {
    this.skips += 1;
    this.stream.write(`${JSON.stringify({ kind: 'skip', path, field, value, reason })}\n`);
  }
}

/** gRPC FAILED_PRECONDITION (code 9) — a `lastUpdateTime` guard that did not hold. */
function isFailedPrecondition(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 9;
}

/* -------------------------------------------------------------------------- */
/*                              Bounded concurrency                           */
/* -------------------------------------------------------------------------- */

/**
 * What {@link emPiscinaOrdenada} hands back. `resultados[i]` belongs to
 * `items[i]` — INPUT order, whatever order the work finished in — and is
 * `undefined` for an item that never started because an earlier one had
 * already failed. `primeiraFalha` is the first rejection to SETTLE (completion
 * order, not input order), or `undefined` when every started item fulfilled.
 */
export interface ResultadoPiscina<R> {
  resultados: Array<PromiseSettledResult<R> | undefined>;
  primeiraFalha: { reason: unknown } | undefined;
}

/**
 * Run `fn` over `items` with at most `limite` in flight, and report every
 * outcome in INPUT order.
 *
 * The contract a migration's audit trail rests on:
 *  - after the first rejection, no NEW item starts (its slot stays `undefined`);
 *  - every item that DID start is waited for, so a write already on the wire
 *    has settled — and can be logged — before the caller gives up;
 *  - it never rejects because an item did. The caller logs `resultados` in
 *    input order, THEN rethrows `primeiraFalha.reason`. Nothing is swallowed:
 *    the rejection handler below only records, and handing the reason back is
 *    the whole point (root `CLAUDE.md` rule 6 — there is no `catch` here).
 *
 * Its only own rejection is a programming error: a `limite` that is not an
 * integer ≥ 1, refused before anything starts.
 *
 * ⚠️ Concurrency is a property of the CALLER's write set, not of this helper:
 * it is safe only when the items touch disjoint documents, or each write is
 * self-guarded (tier 1 `lastUpdateTime`, tier 0 increments). Size `limite` for
 * the RATE it produces — rate ≈ limite ÷ round-trip latency — and keep that
 * rate under ≈500 writes/s on a freshly imported database whose key-ordered
 * ranges have not been split yet (Firestore's 500/50/5 ramp guidance). See
 * `README.md` § Concurrency for the measured latency.
 *
 * A walk that pools each PAGE separately drains this pool at every page
 * boundary; `caminharComEscritas` (`caminhada.ts`) shares one pool across pages.
 */
export async function emPiscinaOrdenada<T, R>(
  items: readonly T[],
  limite: number,
  fn: (item: T, indice: number) => Promise<R>,
): Promise<ResultadoPiscina<R>> {
  if (!Number.isInteger(limite) || limite < 1) {
    throw new RangeError(`emPiscinaOrdenada: limite must be an integer >= 1, got ${limite}.`);
  }
  const resultados: Array<PromiseSettledResult<R> | undefined> = Array.from(
    { length: items.length },
    () => undefined,
  );
  let primeiraFalha: { reason: unknown } | undefined;
  let proximo = 0;

  async function trabalhador(): Promise<void> {
    while (primeiraFalha === undefined && proximo < items.length) {
      const indice = proximo;
      proximo += 1;
      const item = items[indice] as T;
      // `Promise.resolve().then(...)` turns a SYNCHRONOUS throw from `fn` into a
      // rejection too, so it is recorded like any other instead of escaping.
      resultados[indice] = await Promise.resolve()
        .then(() => fn(item, indice))
        .then(
          (value): PromiseSettledResult<R> => ({ status: 'fulfilled', value }),
          (reason: unknown): PromiseSettledResult<R> => {
            // Record, never swallow: the caller rethrows `primeiraFalha.reason`.
            primeiraFalha ??= { reason };
            return { status: 'rejected', reason };
          },
        );
    }
  }

  // The workers cannot reject (both settlement paths above fulfil), so this
  // waits for every started item and nothing else.
  await Promise.all(Array.from({ length: Math.min(limite, items.length) }, () => trabalhador()));
  return { resultados, primeiraFalha };
}

/** One item for {@link BatchWriter.updateGuardedMany}. */
export interface UpdateGuardado {
  ref: DocumentReference;
  data: Record<string, unknown>;
  lastUpdateTime: Timestamp;
}

/** `commitAtomic`'s builder reported an op count no single `WriteBatch` can carry. */
export class AtomicBatchSizeError extends Error {
  constructor(readonly ops: number) {
    super(
      `commitAtomic: the builder reported ${ops} op(s); one atomic batch carries 0..500 ` +
        '(Firestore caps a WriteBatch at 500). Split the unit, or it was never atomic.',
    );
    this.name = 'AtomicBatchSizeError';
  }
}

/** Firestore's hard cap on writes in one `WriteBatch`. */
const MAX_OPS_POR_LOTE = 500;

/**
 * Accumulates `update()`s and commits them in batches of `maxOps` (Firestore
 * caps a batch at 500). A no-op in dry-run mode. Call `flush()` at the end.
 *
 * {@link BatchWriter.updateGuarded} is the tier-1 alternative for a patch
 * derived from a document you read.
 */
export class BatchWriter {
  private batch: WriteBatch | null = null;
  private ops = 0;
  committed = 0;

  constructor(
    private readonly db: Firestore,
    private readonly apply: boolean,
    private readonly maxOps = 400,
  ) {}

  async update(ref: DocumentReference, data: Record<string, unknown>): Promise<void> {
    if (!this.apply) return;
    this.batch ??= this.db.batch();
    this.batch.update(ref, data);
    this.ops += 1;
    if (this.ops >= this.maxOps) await this.flush();
  }

  /**
   * Write a whole document — `create` if it does not exist, full overwrite if it
   * does. The first migration to need it MINTS documents rather than patching
   * fields (#1398's conversion of a legacy Produto Simples into a family of one);
   * every script before it was an in-place field update.
   *
   * ⚠️ **`set` OVERWRITES, and no precondition protects it.** That is safe only
   * where the caller has already established that the document should not exist
   * — for a mint, that means the id is deterministic AND the caller checked. It
   * is deliberately NOT `create()`: a partially-applied previous run must be
   * re-runnable, and `create()` would fail the whole batch on the first document
   * that already carries exactly the content this run would write. Idempotence
   * belongs in the caller's plan (recompute the target, never re-apply a delta),
   * which is where it can be unit-tested.
   *
   * ⛔ There is still no `delete`, and that absence is deliberate. A produto or
   * estoque delete cascades through `onProdutoDeleted` / `onEstoqueDeleted`, and
   * a migration run INSIDE the cutover window fires triggers (only the import
   * fires none — ADR 0013). Zero a row with `FieldValue.increment(-n)`; do not
   * remove it.
   *
   * ⚠️ `{ merge: true }` is what makes a `FieldValue.increment` usable on a
   * document that may not exist yet: the increment treats a missing base as 0 and
   * the document is created. A plain `set` carrying an increment would still
   * work, but it would also blow away every sibling field the row already had —
   * so a merge-set is the shape for "add to this row, creating it if needed".
   */
  async set(
    ref: DocumentReference,
    data: Record<string, unknown>,
    options?: { merge?: boolean },
  ): Promise<void> {
    if (!this.apply) return;
    this.batch ??= this.db.batch();
    if (options?.merge) this.batch.set(ref, data, { merge: true });
    else this.batch.set(ref, data);
    this.ops += 1;
    if (this.ops >= this.maxOps) await this.flush();
  }

  /**
   * A LOST-UPDATE-GUARDED single-document update —
   * `ref.update(patch, { lastUpdateTime })`, root `CLAUDE.md` rule 7 **tier 1**.
   * Resolves `false` when the document changed since the snapshot the patch was
   * derived from, so the caller can report it instead of clobbering.
   *
   * ⚠️ Deliberately NOT batched, and that is the whole point. A `WriteBatch`
   * commits ATOMICALLY, so a single stale document would fail the other 399
   * with it and the pass could never make progress past one conflict. One RPC
   * per document is the price of a per-document verdict.
   *
   * Use it whenever the patch is DERIVED from a document you read — a blind
   * `update()` there silently overwrites whatever landed in between, which for
   * a backfill racing a live writer is exactly the failure mode the migration
   * exists to avoid.
   */
  async updateGuarded(
    ref: DocumentReference,
    data: Record<string, unknown>,
    lastUpdateTime: Timestamp,
  ): Promise<boolean> {
    if (!this.apply) return true;
    try {
      await ref.update(data, { lastUpdateTime });
      this.committed += 1;
      return true;
    } catch (err) {
      if (isFailedPrecondition(err)) return false;
      throw err;
    }
  }

  /**
   * {@link BatchWriter.updateGuarded} over many documents, at most `limite` RPCs
   * in flight, verdicts in INPUT order (via {@link emPiscinaOrdenada}).
   *
   * Rule 7 is unchanged: still **tier 1 per document** — each item carries its
   * own `lastUpdateTime`, a lost race is a `fulfilled` `false`, and a fault is a
   * `rejected` entry plus `primeiraFalha`. The concurrency is only ACROSS
   * distinct documents; two items for the same `ref` would race each other,
   * and the second precondition would fail by construction — do not do that.
   *
   * After a real fault no further item starts, every started one settles, and
   * the caller logs `resultados` in input order BEFORE rethrowing
   * `primeiraFalha.reason` — so the JSONL records exactly what landed.
   *
   * Size `limite` for the rate. These run on a freshly IMPORTED database,
   * walking keys in order: lexicographically adjacent writes land on one tablet
   * until Firestore splits it (its 500/50/5 ramp guidance: ≤500 writes/s to
   * start). The rate is `limite` ÷ the round trip — and the round trip is not
   * ≈30 ms: from a laptop, `pedido-itens-chaves` measured ≈0.2–0.3 s per
   * guarded write (2026-12-03), and 16 in flight averaged 51 writes/s over the
   * run — a tenth of the guidance. See `README.md` § Concurrency.
   *
   * Dry-run: every item is `fulfilled` `true` with zero RPCs, as
   * `updateGuarded` alone already is.
   */
  async updateGuardedMany(
    itens: readonly UpdateGuardado[],
    limite = 16,
  ): Promise<ResultadoPiscina<boolean>> {
    return emPiscinaOrdenada(itens, limite, (item) =>
      this.updateGuarded(item.ref, item.data, item.lastUpdateTime),
    );
  }

  /**
   * Commit ONE unit's writes atomically in a batch of its own, apart from the
   * shared buffered batch. For per-unit atomic writes run under concurrency
   * (e.g. one produto's parent decrement + child increment), where the shared
   * batch would interleave units and one unit's flush would commit another's
   * half-built move.
   *
   * `build` adds the ops to the fresh batch and returns HOW MANY it added. That
   * count is validated (0..500 — more would not be one atomic batch; Firestore
   * rejects >500) BEFORE the commit and throws {@link AtomicBatchSizeError}
   * otherwise, so an oversized unit fails loudly instead of silently splitting.
   * The batch is committed even when the count is 0, so a builder that
   * under-reports can never drop writes; it only skews `committed`.
   *
   * ⚠️ Never mix it with the shared batch ({@link BatchWriter.update} / `set` /
   * `updateFields`) for the SAME documents: the two commit independently, in no
   * particular order relative to each other.
   *
   * Dry-run: a no-op that returns 0 WITHOUT calling `build` — the caller logs
   * its intent to the sink itself, exactly as with the other methods.
   */
  async commitAtomic(build: (batch: WriteBatch) => number): Promise<number> {
    if (!this.apply) return 0;
    const batch = this.db.batch();
    const ops = build(batch);
    if (!Number.isInteger(ops) || ops < 0 || ops > MAX_OPS_POR_LOTE) {
      throw new AtomicBatchSizeError(ops);
    }
    await batch.commit();
    this.committed += ops;
    return ops;
  }

  /**
   * `update()` addressed by explicit {@link FieldPath}s instead of an object of
   * dotted string keys — the ONLY way to touch a field whose name contains a
   * character the dotted-string form forbids.
   *
   * The Admin SDK runs `validateFieldPath` over every string key of the object
   * form and rejects any matching `/[*~/[\]]/` outright ("Paths can't be empty
   * and must not contain \"*~/[]\""). It never reaches the splitter, so a key
   * like `precos.listaDePrecos/L1` throws rather than addressing the map entry
   * `listaDePrecos/L1`. A `FieldPath` carries its segments already separated,
   * so the SDK skips that validation and backtick-quotes each segment when it
   * serializes — `new FieldPath('precos', 'listaDePrecos/L1')` becomes
   * ``precos.`listaDePrecos/L1` ``. Segments containing `.` are fine too, for
   * the same reason: nothing is ever split.
   *
   * Takes the same alternating `field, value, field, value…` varargs the SDK
   * does, and counts as ONE op regardless of how many fields it carries.
   */
  async updateFields(
    ref: DocumentReference,
    field: FieldPath,
    value: unknown,
    ...more: unknown[]
  ): Promise<void> {
    if (!this.apply) return;
    this.batch ??= this.db.batch();
    this.batch.update(ref, field, value, ...more);
    this.ops += 1;
    if (this.ops >= this.maxOps) await this.flush();
  }

  /**
   * Count documents a script wrote OUTSIDE this writer — its own transaction, a
   * raw `db.batch()`, a shared core helper — so the runner's `done` line and the
   * `aborted` record report what actually landed. Without it a script that writes
   * only through its own transactions aborts with `committedWrites: 0` after
   * thousands of writes, and the operator in the freeze window reads the marker
   * as "nothing landed". Call it only AFTER the external write committed.
   */
  registrarCommitExterno(documentos = 1): void {
    if (!Number.isInteger(documentos) || documentos < 0) {
      throw new RangeError(`registrarCommitExterno: ${documentos} is not a document count`);
    }
    this.committed += documentos;
  }

  async flush(): Promise<void> {
    if (!this.batch || this.ops === 0) return;
    await this.batch.commit();
    this.committed += this.ops;
    this.batch = null;
    this.ops = 0;
  }
}

export interface MigrationContext {
  db: Firestore;
  apply: boolean;
  /** See {@link MigrationArgs.reportOnly}. Never true together with `apply`. */
  reportOnly: boolean;
  sink: ChangeSink;
  writer: BatchWriter;
  /** The parsed CLI arguments, so a migration body can read `--target`. */
  args: MigrationArgs;
}

export interface MigrationSummary {
  docsScanned: number;
  docsChanged: number;
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** Per-script options for {@link runMigration}. */
export interface MigrationOptions {
  /**
   * The body implements `--report-only` — it branches on `ctx.reportOnly` to
   * produce a census instead of a change log — or it is a read-only audit,
   * for which the label is honest by construction. Without this the runner
   * REFUSES the flag rather than run an ordinary dry-run under a
   * `mode=REPORT-ONLY` label.
   */
  reportOnly?: boolean;
  /**
   * The body reads `--escritas` (through {@link escritasDe}) — its writes go
   * through `caminharEscrevendo`. Without this the runner REFUSES the flag
   * rather than accept a width the script would ignore.
   */
  escritas?: boolean;
}

/**
 * Set up the admin connection + a timestamped `out/` log, run the migration
 * body, flush pending writes, and print a summary. Dry-run unless `--apply`.
 * The body receives a `MigrationContext` and returns how many docs it scanned
 * / changed.
 *
 * `argv` defaults to the process's own arguments. A script with flags of its
 * own strips them first and passes the rest here, so the shared contract
 * (`--project` required, unknown flags rejected) still parses what remains and
 * the `out/` naming stays the same for every script.
 *
 * `--report-only` is a per-script OPT-IN (`opcoes.reportOnly`): a body that
 * does not declare it gets a `MigrationArgError` before any credential is read
 * or any handle built.
 *
 * If the body or the final flush throws, the JSONL ends with an
 * `{"kind":"aborted",…}` record carrying how many document writes had
 * committed, an ABORTED line is printed, the stream is always closed, and the
 * ORIGINAL error propagates unchanged (a `finally`, no `catch` — rule 6). The
 * pending buffered batch is deliberately NOT flushed on error. The `done` line
 * prints only on success.
 */
export async function runMigration(
  name: string,
  body: (ctx: MigrationContext) => Promise<MigrationSummary>,
  argv: readonly string[] = process.argv.slice(2),
  opcoes: MigrationOptions = {},
): Promise<void> {
  const args = parseArgs(argv);
  if (args.reportOnly && opcoes.reportOnly !== true) {
    throw new MigrationArgError(`${name} does not implement --report-only; run a dry-run instead`);
  }
  if (args.escritas !== undefined && opcoes.escritas !== true) {
    throw new MigrationArgError(`${name} does not take --escritas; its write width is fixed`);
  }
  const db = migrationDb(args.projectId, args.serviceAccountPath);

  const outDir = resolve(process.cwd(), 'out');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = resolve(outDir, `${stamp}-${name}${args.apply ? '' : '-dryrun'}.jsonl`);
  const stream = createWriteStream(logPath, { flags: 'a' });

  const sink = new ChangeSink(stream);
  const writer = new BatchWriter(db, args.apply);

  const mode = args.apply ? 'APPLY' : args.reportOnly ? 'REPORT-ONLY' : 'DRY-RUN';
  log(`[${name}] project=${args.projectId} mode=${mode} → ${logPath}`);

  let concluida = false;
  let summary: MigrationSummary;
  try {
    summary = await body({
      db,
      apply: args.apply,
      reportOnly: args.reportOnly,
      sink,
      writer,
      args,
    });
    await writer.flush();
    concluida = true;
  } finally {
    if (!concluida) {
      // `committedWrites` counts DOCUMENT writes that landed; `loggedChanges`
      // counts FIELD changes the sink recorded as intended. Different units —
      // never subtract one from the other.
      stream.write(
        `${JSON.stringify({
          kind: 'aborted',
          committedWrites: writer.committed,
          loggedChanges: sink.changes,
          loggedSkips: sink.skips,
        })}\n`,
      );
      log(
        `[${name}] ABORTED: ${writer.committed} document writes committed before the error. ` +
          `The out/ log has ${sink.changes} field changes and ${sink.skips} skips; a script that ` +
          'logs at queue time may list changes past that point that were never applied. The ' +
          'run is idempotent: re-run it.',
      );
    }
    await new Promise<void>((res) => stream.end(res));
  }

  log(
    `[${name}] done: scanned ${summary.docsScanned} docs, ${summary.docsChanged} with changes ` +
      `(${sink.changes} field changes, ${sink.skips} skipped, ${writer.committed} writes). ` +
      `${args.apply ? 'APPLIED.' : 'DRY-RUN — no writes performed.'}`,
  );
}
