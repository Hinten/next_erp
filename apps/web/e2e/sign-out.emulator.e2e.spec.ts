import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  type AccessTestActor,
  cleanupAccessTestActor,
  createAccessTestActor,
  db,
} from '@delfrance/test-fixtures';
import { draftKey } from '../lib/chat/draft';
import { COLOR_SCHEME_STORAGE_KEY } from '../lib/theme/colorScheme';
import { getRunId, workerIndex } from './_helpers/run-id';
import { cleanupByNamePrefix, e2ePrefix, seedDepositos } from './_helpers/seed-data';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import { confirmDelete } from './helpers/object-view';
import { expectRowVisible } from './helpers/table-view';

/**
 * Sign-out, in a real browser against the emulators.
 *
 * The unit tests pin the ORDER of the steps against a stubbed SDK. What only a
 * browser can show is what the SDK and IndexedDB actually do: that the cache
 * database is gone afterwards, and that a second open tab — whose Firestore
 * client the SDK shuts down when the cache is removed — comes back usable, and
 * that a change still queued on the machine is not thrown away without a question.
 *
 * Its own account, signed in through the form: the run-wide session has a
 * password no spec knows, and the second test has to sign in AGAIN. It is the
 * access fixture's account because the last test deletes a saved record.
 */
test.describe.serial('Sign-out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const prefix = e2ePrefix('sign-out');
  // `e2e-user-` is the shape the access fixture and the stale-user sweep require.
  const email = `e2e-user-${getRunId()}-sign-out-w${workerIndex()}-${randomUUID()}@example.com`;
  const password = `E2e!${randomUUID()}`;
  let actor: AccessTestActor | undefined;
  let seeded = false;

  test.beforeAll(async () => {
    readEmulatorAccessConfig();
    actor = await createAccessTestActor(email, password);
    await seedDepositos(prefix, 2);
    seeded = true;
  });

  test.afterAll(async () => {
    // A failed emulator precondition must not let teardown reach staging.
    if (seeded) await cleanupByNamePrefix('depositos', prefix);
    if (actor) await cleanupAccessTestActor(actor);
  });

  async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.waitForURL('**/inicio');
  }

  type Marked = { __openedBeforeSignOut?: boolean };

  /**
   * Marks the document a tab is showing. The mark lives only as long as that
   * document does: gone means the tab RELOADED, which a client-side redirect
   * to /login would not do.
   */
  async function markDocument(page: Page): Promise<void> {
    await page.evaluate(() => {
      (window as Marked).__openedBeforeSignOut = true;
    });
  }

  /**
   * Waits until the tab shows a document loaded after {@link markDocument}.
   *
   * A sign-out reaches /login TWICE: first by a client-side redirect, as soon as
   * the session ends, and then by the full page load that follows the removal of
   * the cache and the drafts. Between the two the URL and the form already look
   * final, but the document is about to be replaced: a `page.evaluate` running
   * when that happens fails with "Execution context was destroyed", and a field
   * filled in before it is empty afterwards. So nothing touches a tab after a
   * sign-out until this has returned.
   */
  async function expectReloaded(page: Page): Promise<void> {
    await page.waitForFunction(() => !('__openedBeforeSignOut' in window), undefined, {
      timeout: 15_000,
    });
  }

  async function signOut(page: Page): Promise<void> {
    await markDocument(page);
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

  /** Whether the SERVER still holds a depósito, read past the browser. */
  async function storedOnServer(id: string): Promise<boolean> {
    return (await db().collection('depositos').doc(id).get()).exists;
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

    await expectReloaded(page);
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
    await markDocument(second);

    await signOut(page);

    await expectReloaded(page);
    await expect(page).toHaveURL(/\/login$/);
    await expectReloaded(second);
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

  test('asks before discarding a change that has not reached the server, and staying keeps it', async ({
    page,
    context,
  }) => {
    const id = `${prefix}-002`;
    await signIn(page);
    await page.goto(`/depositos/${id}`);
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue(id);

    // Firestore unreachable from here on: the deletion is queued on this machine only.
    const firestore = (url: URL) => url.port === '8080';
    await context.route(firestore, (route) => route.abort());
    await confirmDelete(page);

    await signOut(page);

    const dialog = page.getByRole('dialog', { name: 'Há alterações que ainda não foram enviadas' });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(page).not.toHaveURL(/\/login/);
    expect(await storedOnServer(id)).toBe(true);

    await dialog.getByRole('button', { name: 'Continuar conectado' }).click();
    await expect(dialog).toBeHidden();
    await context.unroute(firestore);

    // Staying signed in is what lets the queued change arrive.
    await expect.poll(() => storedOnServer(id), { timeout: 30_000 }).toBe(false);

    // The near-miss: with nothing left to send, the same click asks nothing.
    await signOut(page);
    await expectReloaded(page);
    await expect(page).toHaveURL(/\/login$/);
  });
});
