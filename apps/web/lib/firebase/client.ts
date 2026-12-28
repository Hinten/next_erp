import { type FirebaseApp, FirebaseError, getApps, initializeApp } from 'firebase/app';
import {
  type Auth,
  browserLocalPersistence,
  connectAuthEmulator,
  initializeAuth,
  indexedDBLocalPersistence,
} from 'firebase/auth';
import {
  type Firestore,
  clearIndexedDbPersistence,
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  waitForPendingWrites,
} from 'firebase/firestore';
import { type Functions, connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { type FirebaseStorage, getStorage } from 'firebase/storage';

const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

// Emulator wiring — build-time flag (`NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true`,
// inlined by `next build`) points Auth / Firestore / Functions at a local Firebase
// Emulator Suite. Used by the emulator-backed e2e job (`.github/workflows/e2e-emulator.yml`)
// so the `aplicarEstoque` callable runs locally instead of needing a staging deploy.
// Ports mirror `firebase.functions.json`; unset → the normal production path, so the
// staging e2e and the real app are unaffected.
const USE_FIREBASE_EMULATOR = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';

/**
 * True when this build talks to the emulator suite.
 *
 * This identifies the configured transport, not general pipeline capability.
 * Firestore emulator 1.22.0 supports some pipelines in Enterprise mode, which
 * firebase.e2e.json enables. Existing callers may still use this flag to retain
 * a fallback until their exact query shape has integration coverage; the SDK's
 * `db.pipeline()` probe alone says nothing about backend expression support.
 */
export function isUsingFirebaseEmulator(): boolean {
  return USE_FIREBASE_EMULATOR;
}
const EMULATOR_HOST = process.env.NEXT_PUBLIC_FIREBASE_EMULATOR_HOST ?? '127.0.0.1';

let app: FirebaseApp | undefined;
let auth: Auth | undefined;
let db: Firestore | undefined;
let storage: FirebaseStorage | undefined;
let functions: Functions | undefined;

export function getFirebaseApp(): FirebaseApp {
  if (app) return app;
  app = getApps()[0] ?? initializeApp(config);
  return app;
}

export function getFirebaseAuth(): Auth {
  if (auth) return auth;
  // initializeAuth (vs getAuth) lets us pick persistence explicitly.
  // indexedDB survives across tabs; falls back to localStorage in private mode.
  auth = initializeAuth(getFirebaseApp(), {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  });
  if (USE_FIREBASE_EMULATOR) {
    connectAuthEmulator(auth, `http://${EMULATOR_HOST}:9099`, { disableWarnings: true });
  }
  return auth;
}

export function getFirebaseFirestore(): Firestore {
  if (db) return db;
  const databaseId = process.env.NEXT_PUBLIC_FIREBASE_DATABASE_ID ?? 'default';
  // `initializeFirestore` (vs `getFirestore`) lets us enable the IndexedDB
  // persistent cache with multi-tab coordination: the inbox streams the same
  // conversas/messages across the app, so a warm local cache makes navigation
  // instant and cuts reads. This is the ONLY caller (the module-level `db`
  // singleton guards against a second init on the same app+database), and the
  // 3rd positional arg pins the named database (`default`, not `(default)`).
  db = initializeFirestore(
    getFirebaseApp(),
    { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) },
    databaseId,
  );
  if (USE_FIREBASE_EMULATOR) {
    connectFirestoreEmulator(db, EMULATOR_HOST, 8080);
  }
  // From here on this tab holds the shared cache, so it must hear when another
  // tab removes it — see {@link clearFirestoreLocalCache}.
  cacheChannel();
  return db;
}

/** Name of the cross-tab channel announcing that the local cache was removed. */
export const FIRESTORE_CACHE_CHANNEL = 'erp:firestore-cache';

/**
 * How long {@link clearFirestoreLocalCache} waits for the browser to delete the
 * cache database before moving on. The delete stays pending for as long as any
 * tab still holds the database open, and the SDK gives it no deadline; without
 * one, a single unresponsive tab would keep sign-out from ever finishing.
 */
export const FIRESTORE_CACHE_CLEAR_TIMEOUT_MS = 3_000;

let channel: BroadcastChannel | undefined;

/**
 * The cross-tab channel, opened once per page — or `null` where the browser has
 * none (and on the server pass).
 *
 * A message means ANOTHER tab removed the shared cache. The SDK reacts to that
 * by shutting this tab's Firestore client down for good (it has to, or the
 * delete could not proceed), and every later read or listener on it fails. A
 * full reload is the only thing that gives the tab a working client again, so
 * that is what the message does. A channel never delivers to the object that
 * posted, so the tab doing the clearing does not reload itself.
 */
function cacheChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(FIRESTORE_CACHE_CHANNEL);
    channel.onmessage = () => window.location.reload();
  }
  return channel;
}

/**
 * Remove what Firestore keeps on this machine — the IndexedDB persistent cache
 * {@link getFirebaseFirestore} enables — and drop the singleton, so the next
 * caller gets a fresh instance. Used at sign-out: the cache holds whatever the
 * signed-in user read, and it would otherwise outlive the session.
 *
 * Never throws for a Firestore refusal and never waits past
 * {@link FIRESTORE_CACHE_CLEAR_TIMEOUT_MS}: sign-out must complete either way.
 * Answers whether the cache was confirmed removed.
 *
 * ⚠️ The order is the SDK's contract, not a preference: the cache can only be
 * cleared on an instance that is terminated (or was never started).
 *
 * ⚠️ Every OTHER open tab loses its Firestore client when this runs — see
 * {@link cacheChannel}, which is how those tabs recover.
 *
 * ⚠️ Changes still waiting to be sent are deleted with the cache. Ask
 * {@link hasUnsentFirestoreWrites} first and let the operator decide.
 */
export async function clearFirestoreLocalCache(): Promise<boolean> {
  const current = getFirebaseFirestore();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      terminateAndClear(current),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), FIRESTORE_CACHE_CLEAR_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // Reset whatever happened: a terminated instance answers every call with an
    // error, so it must never be handed out again.
    if (db === current) db = undefined;
    cacheChannel()?.postMessage('cleared');
  }
}

/**
 * How long {@link hasUnsentFirestoreWrites} gives a change that is on its way
 * to arrive before calling it unsent. With a working connection a queued write
 * is acknowledged well inside this; without one it never is, so the wait needs
 * a bound, and the bound is how long the operator waits for the answer.
 */
export const FIRESTORE_UNSENT_WRITES_TIMEOUT_MS = 2_000;

/**
 * Whether Firestore still holds changes made on this machine that the server
 * has not acknowledged — in this tab or any other, since the queue is shared.
 *
 * Asked BEFORE a sign-out, for two reasons. {@link clearFirestoreLocalCache}
 * deletes that queue together with the cached documents, so a change still in
 * it is gone for good; and the SDK abandons this very question the moment the
 * signed-in user changes.
 *
 * ⚠️ "Could not tell" answers `true`. A wrong `true` costs the operator one
 * question; a wrong `false` discards their work without a word.
 */
export async function hasUnsentFirestoreWrites(): Promise<boolean> {
  const current = getFirebaseFirestore();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      waitForPendingWrites(current).then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), FIRESTORE_UNSENT_WRITES_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if (!(err instanceof FirebaseError)) throw err;
    console.warn('[firebase] unsent changes could not be checked', err.code);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/** Terminate, then clear. `false` when Firestore refuses either step. */
async function terminateAndClear(firestore: Firestore): Promise<boolean> {
  try {
    await terminate(firestore);
    await clearIndexedDbPersistence(firestore);
    return true;
  } catch (err) {
    // Every Firestore failure is a `FirestoreError`, a `FirebaseError` subclass
    // (the precondition one included). Anything else is a bug: let it surface.
    if (!(err instanceof FirebaseError)) throw err;
    console.warn('[firebase] local cache not cleared', err.code);
    return false;
  }
}

export function getFirebaseFunctions(): Functions {
  if (functions) return functions;
  // Region MUST match the Cloud Functions deploy region — which must itself match
  // the Storage bucket's, or the gen2 triggers never fire. Kept in an env var so
  // client and functions stay in sync, with NO default: a callable invoked against
  // the wrong region fails as an opaque `internal`/CORS error rather than
  // anything that names the real problem, so a missing value must stop here.
  //
  // ⚠️ Thrown from this lazy accessor, never at module scope: NEXT_PUBLIC_* is
  // inlined at build time, so a module-scope check would take the whole app down
  // at boot over a feature most screens never touch. Here it fails only when a
  // callable is actually used, and says why.
  const region = process.env.NEXT_PUBLIC_FUNCTIONS_REGION?.trim();
  if (!region) {
    throw new Error(
      'NEXT_PUBLIC_FUNCTIONS_REGION is not set, so callables have no region to ' +
        'target. It is inlined at BUILD time, so setting it now is not enough — ' +
        'set it and rebuild. It must equal the region apps/functions was deployed ' +
        'to (FUNCTIONS_REGION).',
    );
  }
  functions = getFunctions(getFirebaseApp(), region);
  if (USE_FIREBASE_EMULATOR) {
    connectFunctionsEmulator(functions, EMULATOR_HOST, 5001);
  }
  return functions;
}

export function getFirebaseStorage(): FirebaseStorage {
  if (storage) return storage;
  storage = getStorage(getFirebaseApp());
  // Bound the SDK's internal retry window so a blocked/failed upload (e.g. a
  // bucket CORS misconfiguration) surfaces a real FirebaseError in ~30s instead
  // of retrying silently for the ~120s default — which looks like a hung UI.
  storage.maxUploadRetryTime = 30_000;
  return storage;
}
