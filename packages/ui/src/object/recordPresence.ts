'use client';

import { useEffect, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import type { DocumentReference } from 'firebase/firestore';
import type { SnapshotState } from '@delfrance/data/hooks';
import { existsOnServer } from './existsOnServer';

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
 *   The wait goes on, so this moves on by itself when the server answers.
 * - `missing` — the server was asked directly, and there is no such document.
 * - `outdated` — the listener reported absence, but the server HAS the document:
 *   this browser's cache is damaged and will not show it until it is cleared.
 * - `resolved` — there is a document, or an error, to show.
 */
export type RecordPresence = 'loading' | 'unanswered' | 'missing' | 'outdated' | 'resolved';

/**
 * Read a single-document snapshot without trusting the listener about ABSENCE.
 *
 * With the persistent cache, `useDocSnapshot` emits `data: null` for a live document
 * in two cases, and either would tell the operator that a record was deleted and
 * invite them to create it again:
 *
 * - `fromCache: true` — it merely is not cached (offline, or a target with stored
 *   results). Not an answer; keep waiting.
 * - `fromCache: false` — normally the server's answer, but a damaged cache produces
 *   it too. So {@link existsOnServer} is asked once, which costs one document read
 *   and only when a record looks missing. A failed check is tried again every
 *   {@link SERVER_ANSWER_TIMEOUT_MS}.
 *
 * `undefined` is a non-Firestore source, which is always authoritative.
 *
 * `ref` must be the reference `snap` listens to. Pass `null` when no
 * existing document is being opened: nothing is waited for or checked.
 */
export function useRecordPresence(
  snap: Pick<SnapshotState<unknown>, 'data' | 'loading' | 'error' | 'fromCache' | 'documentPath'>,
  ref: DocumentReference<unknown> | null,
): RecordPresence {
  // For one render after `ref` changes, `snap` still describes the previous document.
  const path = ref?.path;
  const previous = snap.documentPath !== undefined && snap.documentPath !== path;
  // `undefined` data without an error is a listener that has not started yet.
  const noAnswer =
    snap.data === undefined || (snap.data === null && (snap.fromCache === true || previous));
  const listening = ref !== null && (snap.loading || (!snap.error && noAnswer));
  const reportedMissing =
    ref !== null && !listening && !snap.error && snap.data === null && snap.fromCache === false;

  const [exists, setExists] = useState<boolean>();
  useEffect(() => {
    if (!reportedMissing || !ref) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const answer = await existsOnServer(ref);
        if (active) setExists(answer);
      } catch (err) {
        if (!(err instanceof FirebaseError)) throw err;
        if (active) retry = setTimeout(() => void check(), SERVER_ANSWER_TIMEOUT_MS);
      }
    };
    void check();
    return () => {
      active = false;
      clearTimeout(retry);
      setExists(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the path, not on the reference object: a caller that builds a new one each render would otherwise repeat a billed read for ever
  }, [reportedMissing, path]);

  const waiting = listening || (reportedMissing && exists === undefined);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setExpired(true), SERVER_ANSWER_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      setExpired(false);
    };
  }, [waiting, path]);

  if (waiting) return expired ? 'unanswered' : 'loading';
  if (snap.data || snap.error) return 'resolved';
  return reportedMissing && exists ? 'outdated' : 'missing';
}
