import { signOut } from 'firebase/auth';
import { clearAllDrafts } from '@/lib/chat/draft';
import { clearFirestoreLocalCache, getFirebaseAuth } from '@/lib/firebase/client';

/** Where a signed-out browser lands. */
export const SIGNED_OUT_PATH = '/login';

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
 * The page load is in a `finally`: by then the session is already over, so
 * whatever happens while tidying up, the operator must not be left on a screen
 * that still looks signed in.
 *
 * `navigate` is a parameter so the order can be asserted without a browser.
 */
export async function signOutAndClearLocalData(
  navigate: (path: string) => void = (path) => window.location.assign(path),
): Promise<void> {
  await signOut(getFirebaseAuth());
  try {
    await clearFirestoreLocalCache();
    clearAllDrafts();
  } finally {
    navigate(SIGNED_OUT_PATH);
  }
}
