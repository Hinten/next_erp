/**
 * Pure transform for the produto `ultimaModificacao` backfill. No Firestore
 * here — see `migrate.ts` for the IO and
 * `tools/migrations/produto-ultima-modificacao.README.md` for the runbook.
 *
 * ## Why this exists
 *
 * `/produtos` defaults to `orderBy ultimaModificacao desc` (#159), and
 * Firestore `orderBy` **silently skips documents that are MISSING the ordered
 * field**. A stored `null` is fine — the key exists, so the document is
 * indexed and sorts first in ASC / last in DESC. Only an ABSENT key hides a row.
 *
 * The key went absent because `produtoSchema.ultimaModificacao` was
 * `.nullable().optional()` with no `.default(null)`: Zod dropped it whenever a
 * writer did not supply one. #159 changed the declaration, which fixes every
 * FUTURE write; this script repairs the rows already on disk. Known producers:
 * `VariationManager`'s variation children, every e2e/fixture seeder, and every
 * Mercado Livre import before PR #861 (2026-08-06).
 *
 * ## Clientes too (#2265)
 *
 * `/clientes` sorts by the same key, and the legacy Flutter `Cliente` model
 * never had it — so EVERY cliente the legacy app wrote arrives without it, and
 * the import fires no trigger to stamp one. The plan is the same decision on
 * the same two keys: cliente `timestamp` is ms on both sides (Flutter's
 * `maybeDateTimeToJson`, and `millisSinceEpoch()` in `clienteSchema`), so it
 * backfills with no conversion. Run over `clientes` by
 * `src/2026-12-cliente-ultima-modificacao/migrate.ts`.
 */

/** Why a produto was left alone. Each non-`present` reason reaches the `out/` log. */
export const SKIP_REASON = {
  /** The key already exists (any value, `null` included). Nothing to do. */
  present: 'present',
} as const satisfies Record<string, string>;

export type SkipReason = (typeof SKIP_REASON)[keyof typeof SKIP_REASON];

export type UltimaModificacaoPlan =
  | { readonly action: 'change'; readonly from: null; readonly to: number }
  | { readonly action: 'skip'; readonly reason: SkipReason; readonly value: unknown };

/**
 * Decide what to do with one produto document.
 *
 * `fallbackMs` is the migration's own clock, passed in rather than read here so
 * the transform stays pure and every document in a run shares one stamp.
 *
 * **Idempotent by construction**: the only write branch requires the key to be
 * ABSENT, and it writes a key — so a second run sees `present` and does
 * nothing. That matters because the legacy app keeps writing the source project
 * until the cutover switches it off: an early run is a rehearsal, and the
 * authoritative run is the one inside the window.
 *
 * ⚠️ `'ultimaModificacao' in data`, never a truthiness or `!= null` test. A
 * produto whose stamp is genuinely `null` is already visible to `orderBy` and
 * must be left alone — overwriting it would move a row the operator never
 * touched to the top of the list.
 *
 * The backfilled value prefers the produto's own `timestamp` (creation), so the
 * repaired rows keep their real relative order instead of collapsing into one
 * indistinguishable block at the migration instant. `timestamp` is millis on
 * produto and cliente alike (`millisSinceEpoch`), the same unit as
 * `ultimaModificacao` — no conversion, and no cross-unit cohort split. Anything non-finite (absent,
 * null, a legacy ISO string that never got normalized on disk) falls back.
 */
export function planUltimaModificacao(
  data: Record<string, unknown>,
  fallbackMs: number,
): UltimaModificacaoPlan {
  if ('ultimaModificacao' in data) {
    return { action: 'skip', reason: SKIP_REASON.present, value: data.ultimaModificacao };
  }
  const timestamp = data.timestamp;
  const to = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : fallbackMs;
  return { action: 'change', from: null, to };
}

/**
 * The ONLY fields {@link planUltimaModificacao} reads — and therefore the walk's
 * `.select()` projection in `migrate.ts`.
 *
 * ⚠️ The list is closed and must stay in step with the transform. A field the
 * transform reads but the projection omits is silently ABSENT on the projected
 * snapshot, and here absence is the write trigger: dropping `ultimaModificacao`
 * from this list would turn every `present` skip into a WRITE that overwrites a
 * real stamp. `transform.test.ts` records every key the plan touches (a `Proxy`
 * over `get` and `has`) and fails if one falls outside this list.
 *
 * Why a projection at all: the walk reads every produto to inspect two scalars,
 * and a produto carries media, `precos`, kit and integration maps. A projected
 * snapshot keeps an absent key absent and a stored `null` present, and still
 * returns a doc that has neither field — so the plan decides exactly as on the
 * full document. It also still carries `updateTime` (the Document proto always
 * has one), which is what the tier-1 precondition in `migrate.ts` needs.
 */
export const PLAN_FIELDS = ['ultimaModificacao', 'timestamp'] as const;

/** What became of one guarded backfill write. Every value reaches the `out/` log. */
export const WRITE_VERDICT = {
  /** The write landed (or, in dry-run, would land). Logged as a `change`. */
  landed: 'landed',
  /**
   * The `lastUpdateTime` precondition did not hold (gRPC FAILED_PRECONDITION):
   * the produto was written — or deleted — after the walk read it. The other
   * writer wins; the next run re-reads it, and if that writer stamped the key
   * the plan says `present`.
   */
  changedSinceRead: 'changed-since-read',
  /** The produto no longer exists (gRPC NOT_FOUND). Nothing to backfill. */
  deleted: 'deleted',
} as const satisfies Record<string, string>;

export type WriteVerdict = (typeof WRITE_VERDICT)[keyof typeof WRITE_VERDICT];

/** gRPC status NOT_FOUND. */
export const GRPC_NOT_FOUND = 5;

/**
 * True for a gRPC NOT_FOUND — the one fault `migrate.ts` turns into a logged
 * skip instead of an abort. A NUMERIC code check (root `CLAUDE.md` rule 6):
 * every other error, a string `'5'` included, is rethrown by the caller.
 */
export function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { code?: unknown }).code === GRPC_NOT_FOUND
  );
}

/** One backfill write the walk decided on, in the order the walk read it. */
export interface PendingWrite {
  readonly path: string;
  readonly to: number;
}

/** One `out/` log record, ready for `ChangeSink.change` / `ChangeSink.skip`. */
export type LogRow =
  | { readonly kind: 'change'; readonly path: string; readonly from: null; readonly to: number }
  | {
      readonly kind: 'skip';
      readonly path: string;
      /** The value the run did NOT write. */
      readonly value: number;
      readonly reason: Exclude<WriteVerdict, 'landed'>;
    };

/**
 * Turn a page's guarded-write outcomes into log rows, in INPUT order.
 *
 * The log claims only what happened: a `change` row exists only for a write
 * that landed, a lost precondition or a deleted produto is a `skip` with its
 * reason, and an item that FAILED (rejected) or never STARTED (`undefined`,
 * because an earlier item had already failed) gets no row at all — the caller
 * rethrows the fault and the runner's `aborted` record covers the rest. The run
 * is idempotent, so a re-run picks those produtos up again.
 */
export function logRowsInInputOrder(
  pending: readonly PendingWrite[],
  resultados: ReadonlyArray<PromiseSettledResult<WriteVerdict> | undefined>,
): LogRow[] {
  const rows: LogRow[] = [];
  pending.forEach((write, i) => {
    const r = resultados[i];
    if (r === undefined || r.status === 'rejected') return;
    if (r.value === WRITE_VERDICT.landed) {
      rows.push({ kind: 'change', path: write.path, from: null, to: write.to });
    } else {
      rows.push({ kind: 'skip', path: write.path, value: write.to, reason: r.value });
    }
  });
  return rows;
}
