import { signOut } from 'firebase/auth';
import { clearAllDrafts } from '@/lib/chat/draft';
import {
  clearFirestoreLocalCache,
  getFirebaseAuth,
  hasUnsentFirestoreWrites,
} from '@/lib/firebase/client';

/** Where a signed-out browser lands. */
export const SIGNED_OUT_PATH = '/login';

/**
 * What a sign-out attempt came to. `unsent-changes` means NOTHING was done: the
 * session is intact, and the caller has to ask the operator before trying again
 * with `discardUnsentChanges`.
 */
export type SignOutOutcome = 'signed-out' | 'unsent-changes';

export interface SignOutOptions {
  /**
   * Sign out even though changes made on this machine have not reached the
   * server. Only ever set after the operator said so — those changes are lost.
   */
  discardUnsentChanges?: boolean;
  /** How to load the login page. A parameter so the order can be asserted without a browser. */
  navigate?: (path: string) => void;
}

/**
 * End the session and remove what it left on this machine, then load the login
 * page from scratch.
 *
 * Three things outlive a bare `signOut()`: the Firestore persistent cache (every
 * document the operator read), the unsent chat drafts in `localStorage`, and
 * every module-level cache in the running bundle. The first two are removed
 * here; the third is why this ends in a full page load rather than a client
 * navigation — a reload is the only reset that needs no list of what to reset.
 *
 * Removing the cache also removes whatever Firestore had queued but not yet
 * delivered (a save made while the connection was down). So the first step is
 * to ask whether there is any, and to stop — before the session is touched — if
 * there is and the operator has not agreed to lose it.
 *
 * The page load is in a `finally`: by then the session is already over, so
 * whatever happens while tidying up, the operator must not be left on a screen
 * that still looks signed in.
 */
export async function signOutAndClearLocalData({
  discardUnsentChanges = false,
  navigate = (path) => window.location.assign(path),
}: SignOutOptions = {}): Promise<SignOutOutcome> {
  if (!discardUnsentChanges && (await hasUnsentFirestoreWrites())) return 'unsent-changes';
  await signOut(getFirebaseAuth());
  try {
    await clearFirestoreLocalCache();
    clearAllDrafts();
  } finally {
    navigate(SIGNED_OUT_PATH);
  }
  return 'signed-out';
}
