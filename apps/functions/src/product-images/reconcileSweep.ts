import type { Firestore } from 'firebase-admin/firestore';
import { getStorage, type Storage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { arquivoCollection } from '@delfrance/data/admin/collections';

import { getAdminApp, getDb } from '../lib/admin';
import { isGrpcLikeError } from '../lib/grpcErrors';
import { resizeOriginalIsolated } from './resizeOriginal';

type Bucket = ReturnType<Storage['bucket']>;

/**
 * Scheduled backfill for product originals whose derivatives never got created
 * — the resize function was down/failed, and because uploads are
 * content-addressed and deduped, a re-upload won't re-fire it (issue #189).
 *
 * Filtered, NOT a full catalog scan: originals are stamped
 * `resizeState: 'pending'` on upload and flipped to `'done'` once resized, so
 * this queries ONLY the stragglers (`where resizeState == 'pending'`) and
 * reconciles each through {@link resizeOriginalIsolated}, which wraps the
 * shared, idempotent `processProductOriginal`.
 *
 * ⚠️ "Filtered" holds only because `arquivos(resizeState)` is DECLARED in
 * `firestore.indexes.json`. Enterprise creates no single-field index, and
 * without that entry this equality silently table-scanned every arquivo on each
 * run — `limit` bounds the results, not the scan. Pinned by
 * `reconcileSweep.indexes.test.ts`; proven live by
 * `scripts/check-sweep-indexes.mjs` (section 6).
 */
// Bound each run so a large backlog (resize down for a while) can't blow the
// function's time/memory budget — the every-other-night schedule drains it over several runs.
export const BATCH_LIMIT = 100;

export interface ReconcileSummary {
  processed: number;
  written: number;
  /** gRPC-shaped failures (e.g. the object is gone): left `'pending'`, retried next run. */
  failed: number;
  /** sharp could not decode the original: stamped `'failed'`, out of the queue for good. */
  undecodable: number;
  skipped: number;
}

/**
 * One sweep run, exported so the emulator suite can drive it directly. The
 * `onSchedule` wrapper below only supplies the default bucket.
 *
 * ⚠️ No doc may abort the run for the docs behind it. The query has no
 * `orderBy`, so a doc that throws on every run is met again on every run. An
 * undecodable original (a HEIC photo the prebuilt sharp cannot read) used to do
 * exactly that: sharp's plain `Error` is not gRPC-shaped, so it escaped this
 * loop, and every pending doc behind it was never resized. Such an original now
 * leaves the queue as `'failed'` inside `resizeOriginalIsolated`.
 */
export async function reconcilePendingOriginals(
  db: Firestore,
  bucket: Bucket,
): Promise<ReconcileSummary> {
  const pending = await arquivoCollection
    .ref(db, {})
    .where('resizeState', '==', 'pending')
    .limit(BATCH_LIMIT)
    .get();

  const summary: ReconcileSummary = {
    processed: 0,
    written: 0,
    failed: 0,
    undecodable: 0,
    skipped: 0,
  };
  for (const doc of pending.docs) {
    const data = doc.data();
    const filepath = data.filepath as string | null | undefined;
    const filename = data.filename as string | undefined;
    if (!filepath || !filename) {
      // A 'pending' marker is only ever written by an upload helper —
      // `uploadProductImage` or `uploadTabMediImage` — and both always set
      // filepath + filename, so an unresolvable path means an out-of-band /
      // malformed doc, not something a real upload path can produce. Warn
      // instead of skipping silently; it stays 'pending' but can't stall the
      // sweep at scale because no real path makes one.
      summary.skipped += 1;
      logger.warn(
        `reconcileProductImages: ${doc.id} is 'pending' but has no resolvable path ` +
          `(filepath=${filepath ?? 'null'}, filename=${filename ?? 'null'}) — skipping`,
      );
      continue;
    }
    const name = `${filepath}/${filename}`;
    try {
      const outcome = await resizeOriginalIsolated(bucket, db, name);
      if (outcome.kind === 'undecodable') {
        summary.undecodable += 1;
        continue;
      }
      summary.written += outcome.written;
      summary.processed += 1;
    } catch (err) {
      // Only gRPC-shaped Admin-SDK errors (e.g. the Storage object was
      // deleted/unreadable) are isolated here; the doc stays `pending` and is
      // retried next run. A sharp decode failure never reaches this catch —
      // `resizeOriginalIsolated` already turned it into the `'failed'` marker —
      // so anything else that arrives is unclassified and still aborts the run,
      // loudly, rather than being retried per-doc forever.
      if (!isGrpcLikeError(err)) throw err;
      summary.failed += 1;
      logger.error(`reconcileProductImages: ${name} (${doc.id}) failed`, err);
    }
  }
  return summary;
}

// ⚠️ A cron time, never `every 48 hours`: each deploy restarts that count (see
// `reconcileArquivoOrphans`).
export const reconcileProductImages = onSchedule(
  { schedule: '20 3 */2 * *', timeZone: 'America/Sao_Paulo', memory: '512MiB' },
  async () => {
    const bucket = getStorage(getAdminApp()).bucket(); // default bucket — the sweep has no event
    const s = await reconcilePendingOriginals(getDb(), bucket);
    logger.info(
      `reconcileProductImages: ${s.processed} processed, ${s.written} written, ` +
        `${s.failed} failed, ${s.undecodable} undecodable, ${s.skipped} skipped (limit ${BATCH_LIMIT})`,
    );
  },
);
