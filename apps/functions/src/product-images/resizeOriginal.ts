import type { Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { arquivoCollection } from '@delfrance/data/admin/collections';
import { ownedArquivoId, parseOwnedOriginalPath } from '@delfrance/schemas';

import { processProductOriginal } from './processOriginal';
import { UndecodableImageError } from './undecodable';

type Bucket = ReturnType<Storage['bucket']>;

export type ResizeOutcome =
  | { kind: 'resized'; written: number }
  | { kind: 'undecodable'; error: UndecodableImageError };

/**
 * {@link processProductOriginal}, with an undecodable original turned into a
 * DURABLE per-doc marker instead of a throw. Shared by the `onObjectFinalized`
 * trigger and the reconcile sweep, so both paths record the same verdict.
 *
 * Why a marker and not a throw: the trigger runs with `retry: false`, so a
 * throw left the doc `resizeState: 'pending'` with no derivatives, and the
 * 48-hour sweep — which queries exactly those docs, with no `orderBy` — then
 * aborted its whole run on it. One HEIC photo stopped every pending doc behind
 * it, on every run. `'failed'` takes the doc out of the sweep's queue; setting
 * it back to `'pending'` retries it.
 *
 * Every other error propagates unchanged: gRPC-shaped Storage/Firestore
 * failures stay the caller's to isolate or retry, and anything unclassified
 * still aborts loudly.
 *
 * Rule 7 (ADR 0011), tier 0: originals are content-addressed, so the verdict is
 * a pure function of the bytes under one deployed sharp. A trigger and a sweep
 * racing on the same doc write the same value, and `'failed'` cannot race a
 * `'done'` for the same bytes.
 */
export async function resizeOriginalIsolated(
  bucket: Bucket,
  db: Firestore,
  name: string,
): Promise<ResizeOutcome> {
  try {
    return { kind: 'resized', written: await processProductOriginal(bucket, db, name) };
  } catch (err) {
    if (!(err instanceof UndecodableImageError)) throw err;
    await markFailed(db, name);
    logger.error(
      `resizeOriginalIsolated: ${name} is undecodable — marked resizeState 'failed'`,
      err,
    );
    return { kind: 'undecodable', error: err };
  }
}

/**
 * Stamp the ORIGINAL arquivo doc `resizeState: 'failed'`. UPDATE-only, exactly
 * like `markDone` in `processOriginal.ts`: a missing doc (the trigger raced the
 * client's create-first write, or an out-of-band upload) is skipped, never
 * created as a partial Arquivo.
 */
async function markFailed(db: Firestore, name: string): Promise<void> {
  const parsed = parseOwnedOriginalPath(name);
  if (!parsed) return;
  const ref = arquivoCollection.docRef(db, {}, ownedArquivoId(parsed.ownerId, parsed.hash));
  const snap = await ref.get();
  if (snap.exists) {
    await ref.update({ resizeState: 'failed' });
  }
}
