import {
  type Browser,
  type BrowserContext,
  type FullConfig,
  type Page,
  chromium,
  request,
} from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ensureTestUser, grantAllPerms } from '@delfrance/test-fixtures';
import { e2eUserEmail } from './_helpers/run-id';
import { sweepStaleE2EUsers } from './_helpers/admin-cleanup';
import { verifyE2ENamespaceAccess } from './_helpers/verify-e2e-rules';
import {
  readEmulatorAccessConfig,
  verifyEmulatorNamespaceAccess,
} from './_helpers/verify-emulator-access';
import { warmFirestoreTriggers } from './_helpers/warm-firestore-triggers';

/**
 * Playwright globalSetup: prepares the staging backend once per test run.
 *
 * Happy path:
 *   0. In emulator mode, start every Firestore trigger's process, so no spec
 *      waits behind another one's cold start (see `warmFirestoreTriggers`).
 *   1. Sweep ephemeral e2e users leaked by crashed prior runs.
 *   2. Create an ephemeral Firebase Auth user for this run — unique email
 *      derived from the run id, random password — and grant it all permission
 *      bits + the tenant claim via setCustomUserClaims. globalTeardown
 *      deletes it. No shared persistent account: parallel-safe, no
 *      `E2E_USER_*` secrets, no password drift.
 *   3. In emulator mode, prove authorized Core/Pipeline access and anonymous
 *      denials on the named database through the real client SDK. Outside
 *      emulator mode, probe the DEPLOYED staging ruleset as that user
 *      over the real REST APIs (never the Admin SDK, which bypasses rules) —
 *      write, read and delete `e2e_probe/<runId>` and abort with a clear
 *      message if denied, instead of letting a stale/wrong rules deploy
 *      surface as a confusing per-test `PERMISSION_DENIED` deep into the
 *      suite (#160, #172).
 *   4. Drive the login form, wait for Firebase to persist the session into
 *      IndexedDB, capture `storageState`, then verify it actually restores an
 *      authenticated session in a fresh context. Retried up to 3×; if no
 *      attempt produces a working storageState we throw — far better than
 *      letting the whole suite run with broken auth and die on test #1.
 *
 * There is deliberately no tenant seed here any more. It wrote
 * `e2e_<runId>_grupoEconomico/seed`, which NOTHING ever read — the app reads the
 * real `grupoEconomico/<claim>` doc — and its run-id-in-the-collection-NAME shape
 * is what made orphaned namespaces unreclaimable without a root
 * `listCollections()`. Issue #14 (multi-tenancy rework) lists it among the call
 * sites to retire. ⚠️ The `grupoEconomico: 'seed'` CLAIM below is a different
 * thing and must stay: it is what `useTenant()` reads.
 *
 * Auth is mandatory: if the Admin SDK secrets are missing
 * (FIREBASE_PROJECT_ID, and — outside emulator mode — FIREBASE_SERVICE_ACCOUNT)
 * this throws immediately instead of degrading to an empty storageState. Every
 * e2e workflow (e2e-cadastros.yml, e2e-vendas.yml, e2e-emulator.yml) already
 * injects these via `secrets: inherit` regardless of which Playwright projects
 * it runs, so there is no CI lane that relies on the old graceful path — a
 * missing secret is a misconfiguration, not a reason to silently run fewer
 * specs.
 */
// This file lives at `apps/web/e2e/global-setup.ts`; the storageState
// path is its sibling. Resolving against the file URL is robust to
// whatever `cwd`/`rootDir` Playwright uses (tested empirically: the
// previous `config.rootDir`-based path resolved to `e2e/e2e/.auth/...`
// because rootDir was the testDir, not the project dir).
const HERE = dirname(fileURLToPath(import.meta.url));
const STORAGE_STATE_PATH = resolve(HERE, '.auth/user.json');

// How many times to (re)drive the login + capture + verify cycle before
// giving up. The capture can race Firebase's async IndexedDB write; a fresh
// attempt almost always wins it.
const AUTH_SETUP_ATTEMPTS = 3;

export default async function globalSetup(_config: FullConfig) {
  // eslint-disable-next-line no-console
  console.log('[globalSetup] starting…');
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const serviceAccount =
    process.env.FIREBASE_SERVICE_ACCOUNT ?? process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  // Emulator mode: `firebase emulators:exec` exports these hosts to the child
  // process (see .github/workflows/e2e-emulator.yml), so the Admin SDK
  // auto-targets the local emulator and NO service account is needed — the
  // seed / ephemeral-user / claim fixtures all talk to the emulator instead of
  // the staging project.
  const emulatorMode = Boolean(
    process.env.FIREBASE_AUTH_EMULATOR_HOST ?? process.env.FIRESTORE_EMULATOR_HOST,
  );
  // Validate every emulator target BEFORE Admin fixtures can make a request.
  // A partial configuration must fail rather than send one service to staging.
  if (emulatorMode) readEmulatorAccessConfig();

  const storageStatePath = STORAGE_STATE_PATH;

  // --- Auth is mandatory ---------------------------------------------------
  // In emulator mode a service account is intentionally absent (the emulator
  // ignores real credentials); only the project id is still required.
  const missing: string[] = [];
  if (!projectId) missing.push('FIREBASE_PROJECT_ID');
  if (!serviceAccount && !emulatorMode) missing.push('FIREBASE_SERVICE_ACCOUNT(_PATH)');

  if (missing.length > 0) {
    throw new Error(
      `[globalSetup] missing required env: ${missing.join(', ')}. Auth setup is ` +
        `mandatory for every e2e run — configure these as repo secrets (or run ` +
        `against the emulator, which only needs FIREBASE_PROJECT_ID).`,
    );
  }

  // --- Happy path --------------------------------------------------------
  if (emulatorMode) {
    const startedAt = Date.now();
    const warmed = await warmFirestoreTriggers();
    // eslint-disable-next-line no-console
    console.log(
      `[globalSetup] warmed ${warmed.length} Firestore trigger(s) in ${Date.now() - startedAt} ms`,
    );
  }

  await mkdir(dirname(storageStatePath), { recursive: true });
  // Ephemeral test user: a fresh account per run, deleted by globalTeardown.
  const staleSwept = await sweepStaleE2EUsers();
  if (staleSwept > 0) {
    // eslint-disable-next-line no-console
    console.log(`[globalSetup] swept ${staleSwept} leaked ephemeral e2e user(s)`);
  }
  const email = e2eUserEmail();
  const password = randomUUID();

  await ensureTestUser(email, password);
  // Grant the permission + tenant claims BEFORE the UI login below: the login
  // mints the ID token that the captured storageState carries, so the claims
  // must already be set or the app would restore a token without them.
  await grantAllPerms(email, { extraClaims: { grupoEconomico: 'seed' } });

  // Fail fast, before the browser login retry loop below burns 3 attempts,
  // if the configured ruleset doesn't enforce this run's client access. The
  // emulator also proves anonymous denials and real Pipeline execution; Admin
  // fixture success alone would bypass rules and could certify open access.
  if (emulatorMode) {
    await verifyEmulatorNamespaceAccess(email, password);
  } else {
    await verifyE2ENamespaceAccess(email, password);
  }

  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;

  // Wait for the web server to be reachable. Playwright's webServer block
  // already does this for `webServer.port`, but in CI globalSetup can race
  // ahead. A tiny ping-and-retry guards against that without bloating the
  // happy path.
  await waitForServer(baseURL);

  const browser = await chromium.launch();
  try {
    for (let attempt = 1; attempt <= AUTH_SETUP_ATTEMPTS; attempt++) {
      const verified = await captureAndVerifyAuth(
        browser,
        baseURL,
        email,
        password,
        storageStatePath,
      ).then(
        (ok) => ok,
        (err) => {
          // A thrown attempt (login timeout, navigation error, …) is just a
          // failed attempt: log it and let the loop retry. Anything that is
          // not an Error subclass shouldn't be swallowed — rethrow it.
          if (!(err instanceof Error)) throw err;
          console.warn(
            `[globalSetup] auth setup attempt ${attempt}/${AUTH_SETUP_ATTEMPTS} ` +
              `threw: ${err.message}`,
          );
          return false;
        },
      );

      if (verified) {
        // eslint-disable-next-line no-console
        console.log(
          `[globalSetup] granted perms to ${email}, ` +
            `storageState -> ${storageStatePath} ` +
            `(verified on attempt ${attempt}/${AUTH_SETUP_ATTEMPTS})`,
        );
        return;
      }

      console.warn(
        `[globalSetup] storageState from attempt ${attempt}/${AUTH_SETUP_ATTEMPTS} ` +
          `did not restore an authenticated session — ` +
          (attempt < AUTH_SETUP_ATTEMPTS ? 'retrying…' : 'giving up.'),
      );
    }

    throw new Error(
      `[globalSetup] could not produce an authenticated storageState after ` +
        `${AUTH_SETUP_ATTEMPTS} attempts: the e2e user logs in but the saved ` +
        `session does not restore. Check the E2E_USER_* secrets and the ` +
        `staging Firebase project before re-running the suite.`,
    );
  } finally {
    await browser.close();
  }
}

/**
 * One full attempt: drive the login form in a fresh context, wait for the
 * Firebase session to land in IndexedDB, persist `storageState`, then verify
 * the saved file actually authenticates. Returns whether verification passed.
 */
async function captureAndVerifyAuth(
  browser: Browser,
  baseURL: string,
  email: string,
  password: string,
  storageStatePath: string,
): Promise<boolean> {
  await captureAuthenticatedState(browser, baseURL, email, password, storageStatePath);
  return verifyStorageState(browser, baseURL, storageStatePath);
}

/**
 * Logs in through the UI and captures `storageState` (cookies + IndexedDB),
 * optionally writing it to disk for the shared global setup.
 * Crucially waits for Firebase to flush the auth user to IndexedDB *before*
 * capturing — capturing earlier yields a user.json without the
 * `firebase:authUser:*` key, i.e. a session that silently fails to restore.
 */
export async function captureAuthenticatedState(
  browser: Browser,
  baseURL: string,
  email: string,
  password: string,
  storageStatePath?: string,
): Promise<Awaited<ReturnType<BrowserContext['storageState']>>> {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    // Wait for the post-login redirect into the app shell.
    await page.waitForURL('**/inicio', { timeout: 20_000 });
    // The redirect fires as soon as onAuthStateChanged sees the user, but the
    // Firebase SDK persists that session into IndexedDB asynchronously. Wait
    // for the write to land so the storageState capture below can't race it.
    await waitForFirebaseAuthPersisted(page);
    return await context.storageState({ path: storageStatePath, indexedDB: true });
  } finally {
    await context.close();
  }
}

/**
 * Resolves once the Firebase `firebaseLocalStorageDb` IndexedDB database holds
 * a `firebase:authUser:*` key — the persisted Auth session. Throws on timeout.
 */
async function waitForFirebaseAuthPersisted(page: Page, timeoutMs = 10_000): Promise<void> {
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolveAuth) => {
        const open = indexedDB.open('firebaseLocalStorageDb');
        open.onerror = () => resolveAuth(false);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('firebaseLocalStorage')) {
            db.close();
            resolveAuth(false);
            return;
          }
          const keysReq = db
            .transaction('firebaseLocalStorage', 'readonly')
            .objectStore('firebaseLocalStorage')
            .getAllKeys();
          keysReq.onerror = () => {
            db.close();
            resolveAuth(false);
          };
          keysReq.onsuccess = () => {
            db.close();
            resolveAuth(
              keysReq.result.some(
                (key) => typeof key === 'string' && key.startsWith('firebase:authUser:'),
              ),
            );
          };
        };
      }),
    undefined,
    { timeout: timeoutMs },
  );
}

/**
 * Opens a fresh context restored from `storageStatePath`, navigates to a
 * protected route and confirms the session restored: the authenticated
 * dashboard renders and the URL did not bounce to `/login`. Mechanism-
 * agnostic — it catches any reason a saved state fails to authenticate.
 */
async function verifyStorageState(
  browser: Browser,
  baseURL: string,
  storageStatePath: string,
): Promise<boolean> {
  const context = await browser.newContext({
    baseURL,
    storageState: storageStatePath,
  });
  try {
    const page = await context.newPage();
    await page.goto('/inicio');
    // The app layout renders this heading only once useRequireAuth has a
    // non-null user; an unrestored session redirects to /login instead.
    const dashboardHeading = page.getByRole('heading', { name: 'Início' });
    const outcome = await Promise.race([
      dashboardHeading.waitFor({ state: 'visible', timeout: 20_000 }).then(
        () => 'authenticated' as const,
        () => 'inconclusive' as const,
      ),
      page
        .waitForURL((url) => url.pathname === '/login', { timeout: 20_000 })
        .then(
          () => 'login' as const,
          () => 'inconclusive' as const,
        ),
    ]);
    return outcome === 'authenticated';
  } finally {
    await context.close();
  }
}

async function waitForServer(baseURL: string, timeoutMs = 60_000) {
  const ctx = await request.newContext();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await ctx.get(baseURL, { timeout: 5_000 });
      if (res.ok() || res.status() < 500) return;
      // eslint-disable-next-line delfrance/no-error-as-sole-instanceof -- network errors are expected while the dev server boots; keep polling
    } catch (err) {
      // Network-layer failures (ECONNREFUSED, timeout) are expected while
      // the dev server is still booting — keep polling. Anything that is
      // not an Error subclass shouldn't be ignored: rethrow it.
      if (!(err instanceof Error)) throw err;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`Web server at ${baseURL} did not respond within ${timeoutMs}ms.`);
}
