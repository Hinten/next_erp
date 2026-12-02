import {
  FieldPath,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  emPiscinaOrdenada,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  isNotFound,
  logRowsInInputOrder,
  PLAN_FIELDS,
  planUltimaModificacao,
  WRITE_VERDICT,
  type PendingWrite,
  type WriteVerdict,
} from './transform';

/**
 * Backfill: give every `produtos/{id}` an `ultimaModificacao` key, so none is
 * hidden by the `/produtos` default sort. Idempotent, dry-run by default.
 * Runbook: `tools/migrations/produto-ultima-modificacao.README.md`.
 *
 * The same walk serves `clientes` (#2265) through
 * {@link runUltimaModificacao}: the thin entrypoint
 * `src/2026-12-cliente-ultima-modificacao/migrate.ts` runs it there, runbook
 * `tools/migrations/cliente-ultima-modificacao.README.md`. Everything below that
 * says "produto" holds for a cliente too — the plan reads the same two keys,
 * both in ms, and the write is the same guarded single-key update.
 *
 *   pnpm --filter @delfrance/migrations migrate:produto-ultima-modificacao \
 *     --project <id>                    # dry-run: count + log what would change
 *   pnpm --filter @delfrance/migrations migrate:produto-ultima-modificacao \
 *     --project <id> --apply            # write
 *
 * ⚠️ This is a FULL collection walk, not a query. Firestore cannot express
 * "field is missing" as a filter — an absent key is simply not in any index —
 * so every produto has to be read and inspected. On Enterprise that is billed
 * by data scanned, which is precisely why this is a one-shot manual run inside
 * the cutover window rather than anything scheduled. See root `CLAUDE.md`
 * rule 8 / ADR 0013.
 *
 * ---- Reads: projected to {@link PLAN_FIELDS}. The walk inspects two scalars
 * per produto, so it fetches only those (plus the name and `updateTime` every
 * snapshot carries) instead of whole produtos with their media, `precos` and
 * integration maps. Same key index, same page count — what shrinks is the
 * transfer, decode and memory per page, which is freeze time.
 *
 * ---- Writes: root `CLAUDE.md` rule 7 **tier 1**. The patch is DERIVED from a
 * read ("the key is absent"), so each write carries `lastUpdateTime` = the
 * snapshot's `updateTime`: a produto stamped by another writer after the walk
 * read it fails the precondition instead of being overwritten with its older
 * creation `timestamp`. That loser is logged as a `skip`
 * (`changed-since-read`), and so is a produto deleted in between (`deleted`)
 * — neither aborts the pass. It replaced a blind 400-op `WriteBatch`, which
 * overwrote such a stamp, failed all 400 ops on one deleted produto, and had
 * already logged a `change` for each of them before the commit.
 *
 * Each page's writes run through a bounded pool ({@link WRITE_CONCURRENCY} in
 * flight); the log rows are written in INPUT order after the pool settles, and
 * only a write that landed gets a `change` row. Dry-run issues no RPC and logs
 * every planned write as a `change`.
 */

const PAGE_SIZE = 300;

/**
 * Guarded writes in flight per page. Modest on purpose: this runs on a freshly
 * imported database, walking keys in order, so adjacent writes land on one
 * tablet until Firestore splits it (its 500/50/5 ramp guidance).
 */
const WRITE_CONCURRENCY = 16;

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(
  coll: CollectionReference | Query,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = coll.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/**
 * The root collections whose list sorts by `ultimaModificacao desc` and whose
 * legacy rows arrive without the key: `produtos` (#1213) and `clientes`
 * (#2265 — the Flutter `Cliente` model never had the field). Each has its
 * `__name__ ASC` key index, listed in `key-walks.json`.
 */
export const COLECOES_ULTIMA_MODIFICACAO = ['produtos', 'clientes'] as const;

export type ColecaoUltimaModificacao = (typeof COLECOES_ULTIMA_MODIFICACAO)[number];

/**
 * The migration body for one collection. Exported for `migrate.test.ts` and the
 * cliente entrypoint; the entrypoint guard below keeps imports inert.
 */
export function runUltimaModificacao(
  colecao: ColecaoUltimaModificacao,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return (ctx) => walk(ctx, colecao);
}

/** The produto body — the historical export, kept for its test and entrypoint. */
export const run = runUltimaModificacao('produtos');

async function walk(
  ctx: MigrationContext,
  colecao: ColecaoUltimaModificacao,
): Promise<MigrationSummary> {
  const tag = `[${colecao === 'produtos' ? 'produto' : 'cliente'}-ultima-modificacao]`;
  // One clock for the whole run, so docs that fall back to it stay mutually
  // ordered by their `timestamp` tiebreak rather than by scan order. For
  // clientes this was a review decision (#2265): the run clock, as produtos,
  // rather than a fixed old epoch — the rows are rare (the Flutter constructor
  // defaults `timestamp` to now), and an epoch would render as a 1970 date.
  const fallbackMs = Date.now();
  log(`${tag} full walk of ${colecao}; fallback stamp ${fallbackMs}`);

  let docsScanned = 0;
  let docsChanged = 0;
  let alreadyPresent = 0;
  let lostToOtherWriter = 0;

  // The top-level collection only. Variation CHILDREN live in `produtos` too
  // (they carry `paiId != null`), so they are covered by the same walk — and
  // they need it: `VariationManager` is one of the writers that dropped the key.
  // `clientes` keeps its `enderecos` in a subcollection, which no list sorts by
  // this key, so the root walk is the whole job there too.
  //
  // ⚠️ The projection IS the transform's input: `PLAN_FIELDS` lives next to
  // `planUltimaModificacao` and its test fails if the plan reads anything else.
  // An omitted `ultimaModificacao` would read as absent and WRITE over a stamp.
  for await (const docs of pagesByDocId(ctx.db.collection(colecao).select(...PLAN_FIELDS))) {
    const pending: Array<PendingWrite & { doc: QueryDocumentSnapshot }> = [];
    for (const doc of docs) {
      docsScanned += 1;
      const plan = planUltimaModificacao(doc.data() as Record<string, unknown>, fallbackMs);
      if (plan.action === 'skip') {
        // The overwhelming majority once this has run once — logging each would
        // bury the rows that actually changed. The summary still counts them.
        alreadyPresent += 1;
        continue;
      }
      pending.push({ doc, path: doc.ref.path, to: plan.to });
    }
    if (pending.length === 0) continue;

    const { resultados, primeiraFalha } = await emPiscinaOrdenada(
      pending,
      WRITE_CONCURRENCY,
      (item): Promise<WriteVerdict> =>
        ctx.writer
          .updateGuarded(item.doc.ref, { ultimaModificacao: item.to }, item.doc.updateTime)
          .then(
            (landed) => (landed ? WRITE_VERDICT.landed : WRITE_VERDICT.changedSinceRead),
            (err: unknown) => {
              // Rule 6: a numeric gRPC code check, everything else rethrown.
              if (isNotFound(err)) return WRITE_VERDICT.deleted;
              throw err;
            },
          ),
    );

    // Log in INPUT order once every started write has settled, THEN rethrow —
    // so the JSONL holds exactly the writes that landed before the fault.
    for (const row of logRowsInInputOrder(pending, resultados)) {
      if (row.kind === 'change') {
        ctx.sink.change(row.path, 'ultimaModificacao', row.from, row.to);
        docsChanged += 1;
      } else {
        ctx.sink.skip(row.path, 'ultimaModificacao', row.value, row.reason);
        lostToOtherWriter += 1;
      }
    }
    if (primeiraFalha !== undefined) throw primeiraFalha.reason;
  }

  log(
    `${tag} ${docsChanged} missing the key, ` +
      `${alreadyPresent} already had it (skipped), ` +
      `${lostToOtherWriter} changed or deleted since read (skipped, logged)`,
  );
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('produto-ultima-modificacao', run).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
