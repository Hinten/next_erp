'use client';

import { useEffect, useState } from 'react';
import type { SnapshotState } from '@delfrance/data/hooks';

/**
 * How long an editor waits for the server before saying that it did not answer.
 * The same 10 s the Firestore SDK gives a connection before calling itself offline.
 */
export const SERVER_ANSWER_TIMEOUT_MS = 10_000;

/**
 * What an editor may say about the document it opened:
 *
 * - `loading` — no usable answer yet. Includes an EMPTY snapshot from the local cache.
 * - `unanswered` — still no usable answer after {@link SERVER_ANSWER_TIMEOUT_MS}.
 *   The listener stays open, so this moves on by itself when the server answers.
 * - `missing` — the server answered, and there is no such document.
 * - `resolved` — there is a document, or an error, to show.
 */
export type RecordPresence = 'loading' | 'unanswered' | 'missing' | 'resolved';

/**
 * Read a single-document snapshot without trusting the cache about ABSENCE.
 *
 * With the persistent cache, `useDocSnapshot` emits `data: null` for a document
 * that merely is not cached (offline, or a target with stored results), so `null`
 * alone would tell the operator that a live record was deleted, and invite them to
 * create it again. Absence counts only when the emission is not `fromCache: true`;
 * `undefined` is a non-Firestore source, which is always authoritative.
 *
 * `recordId` restarts the wait when the same mount moves to another record. Pass
 * `undefined` when no existing document is being opened: nothing is waited for.
 */
export function useRecordPresence(
  snap: Pick<SnapshotState<unknown>, 'data' | 'loading' | 'error' | 'fromCache'>,
  recordId: string | undefined,
): RecordPresence {
  // `undefined` data without an error is a listener that has not started yet.
  const noAnswer = snap.data === undefined || (snap.data === null && snap.fromCache === true);
  const waiting = recordId !== undefined && (snap.loading || (!snap.error && noAnswer));
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setExpired(true), SERVER_ANSWER_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      setExpired(false);
    };
  }, [waiting, recordId]);

  if (waiting) return expired ? 'unanswered' : 'loading';
  return snap.data || snap.error ? 'resolved' : 'missing';
}
