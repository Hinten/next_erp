import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { getAuth } from 'firebase-admin/auth';
import { ensureTestUser, getApp, grantAllPerms } from '@delfrance/test-fixtures';
import { draftKey } from '../lib/chat/draft';
import { COLOR_SCHEME_STORAGE_KEY } from '../lib/theme/colorScheme';
import { cleanupByNamePrefix, e2ePrefix, seedDepositos } from './_helpers/seed-data';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import { expectRowVisible } from './helpers/table-view';

/**
 * Sign-out, in a real browser against the emulators.
 *
 * The unit tests pin the ORDER of the steps against a stubbed SDK. What only a
 * browser can show is what the SDK and IndexedDB actually do: that the cache
 * database is gone afterwards, and that a second open tab — whose Firestore
 * client the SDK shuts down when the cache is removed — comes back usable.
 *
 * Its own account, signed in through the form: the run-wide session has a
 * password no spec knows, and the second test has to sign in AGAIN.
 */
test.describe.serial('Sign-out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const prefix = e2ePrefix('sign-out');
  const email = `e2e-user-sign-out-${randomUUID()}@example.com`;
  const password = randomUUID();
  let uid: string | undefined;
  let seeded = false;

  test.beforeAll(async () => {
    readEmulatorAccessConfig();
    ({ uid } = await ensureTestUser(email, password));
    await grantAllPerms(email, { extraClaims: { grupoEconomico: 'seed' } });
    await seedDepositos(prefix, 1);
    seeded = true;
  });

  test.afterAll(async () => {
    // A failed emulator precondition must not let teardown reach staging.
    if (seeded) await cleanupByNamePrefix('depositos', prefix);
    if (uid) await getAuth(getApp()).deleteUser(uid);
  });

  async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.waitForURL('**/inicio');
  }

  async function signOut(page: Page): Promise<void> {
    // The account button is named after the signed-in e-mail.
    await page.getByRole('button', { name: email }).click();
    await page.getByRole('menuitem', { name: 'Sair', exact: true }).click();
  }

  /** Names of the Firestore cache databases this origin holds. */
  function firestoreCaches(page: Page): Promise<string[]> {
    return page.evaluate(async () =>
      (await indexedDB.databases())
        .map((database) => database.name ?? '')
        .filter((name) => name.startsWith('firestore/')),
    );
  }

  /** A real Firestore read: the seeded row only renders if the client works. */
  async function expectDepositoListed(page: Page): Promise<void> {
    await page.goto('/depositos');
    await expectRowVisible(page, `${prefix}-001`);
  }

  test('removes the local cache and the unsent drafts, and keeps preferences', async ({ page }) => {
    await signIn(page);
    await expectDepositoListed(page);
    // The near-miss for the last assertion: the cache exists while signed in.
    await expect.poll(() => firestoreCaches(page)).not.toEqual([]);
    await page.evaluate(
      ([draft, scheme]) => {
        localStorage.setItem(draft, 'texto ainda não enviado');
        localStorage.setItem(scheme, 'dark');
      },
      [draftKey(`${prefix}-conversa`), COLOR_SCHEME_STORAGE_KEY] as const,
    );

    await signOut(page);

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
    await expect.poll(() => firestoreCaches(page)).toEqual([]);
    const stored = await page.evaluate(
      ([draft, scheme]) => [localStorage.getItem(draft), localStorage.getItem(scheme)],
      [draftKey(`${prefix}-conversa`), COLOR_SCHEME_STORAGE_KEY] as const,
    );
    expect(stored).toEqual([null, 'dark']);
  });

  test('a second open tab reloads, and both tabs work after signing in again', async ({
    page,
    context,
  }) => {
    await signIn(page);
    const second = await context.newPage();
    await expectDepositoListed(second);
    // Lives only as long as this document does: gone means the tab RELOADED,
    // which a client-side redirect to /login would not do.
    await second.evaluate(() => {
      (window as { __openedBeforeSignOut?: boolean }).__openedBeforeSignOut = true;
    });

    await signOut(page);

    await expect(page).toHaveURL(/\/login$/);
    await second.waitForFunction(() => !('__openedBeforeSignOut' in window), undefined, {
      timeout: 15_000,
    });
    await expect(second).toHaveURL(/\/login/);

    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.waitForURL('**/inicio');

    // The second tab picks the new session up by itself and leaves /login.
    await expect(second).not.toHaveURL(/\/login/, { timeout: 15_000 });
    await expectDepositoListed(second);
    await expectDepositoListed(page);
  });
});
