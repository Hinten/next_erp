import { type DocumentReference, runTransaction, waitForPendingWrites } from 'firebase/firestore';

/** Carries the answer out of the transaction callback. See {@link existsOnServer}. */
class ServerAnswer extends Error {
  constructor(readonly exists: boolean) {
    super('The server answered; the transaction has nothing to commit.');
    this.name = 'ServerAnswer';
  }
}

/**
 * Ask the SERVER whether a document exists, ignoring the local cache.
 *
 * ⚠️ A transaction read, and not `getDocFromServer`: that one goes through the same
 * listener as `onSnapshot`. When the persistent cache lost a document from a target
 * it had already synced, the SDK resumes the target, concludes that the document was
 * deleted and reports the absence with `fromCache: false`. Only a transaction's
 * `get` skips the listener and the cache altogether.
 *
 * Costs one document read. The callback always throws, so that the SDK does not send
 * the `commit` with which it would verify a read-only transaction; it neither retries
 * nor wraps an error that is not a `FirebaseError`.
 *
 * Waits for this browser's own writes first: a delete still on its way would
 * otherwise read as a record that exists. Offline, it does not settle while such
 * writes are pending; with none, it rejects (`unavailable`) after the SDK's retries,
 * which is what the retry in `useRecordPresence` relies on.
 *
 * @throws FirebaseError when the server cannot be asked
 */
export async function existsOnServer(ref: DocumentReference<unknown>): Promise<boolean> {
  await waitForPendingWrites(ref.firestore);
  try {
    return await runTransaction(ref.firestore, async (tx): Promise<never> => {
      throw new ServerAnswer((await tx.get(ref)).exists());
    });
  } catch (err) {
    if (err instanceof ServerAnswer) return err.exists;
    throw err;
  }
}
