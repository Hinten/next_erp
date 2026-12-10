import { expect, test, type Page } from '@playwright/test';

/**
 * The public Governança pages (`app/(legal)/`, folded in from `apps/legal` by
 * #2264) are readable by anyone without signing in, and the Privacy Policy they
 * serve says (section 7) that they have no analytics tools and do not
 * initialize the ERP's authentication service. This spec checks that promise in
 * the browser: an anonymous reader stays on the page, sees the document, talks
 * to no other origin, loads none of the ERP's stylesheets, and leaves without
 * anything stored.
 *
 * `packages/config-eslint/rules/legal-pages-isolated.test.js` is the static half:
 * it walks the imports so an auth module cannot reach these pages transitively.
 * This half catches what an import walk cannot see, such as a provider mounted
 * by a layout above the group, a raw `<script src>` or a CSS chunk the bundler
 * shares with the ERP.
 *
 * ⚠️ The controller identity (`LEGAL_CONTROLLER_*`, `LEGAL_PRIVACY_EMAIL`) is
 * deliberately not asserted: it is read from the build environment, and CI
 * builds without it.
 */

// Anonymous on purpose: the promise is about a reader who never signed in, and
// the default storageState would hand every page an authenticated session.
test.use({ storageState: { cookies: [], origins: [] } });

const PAGES = [
  { path: '/governanca', heading: 'Governança' },
  { path: '/termos-de-uso', heading: 'Termos de Uso' },
  { path: '/politica-privacidade', heading: 'Política de Privacidade' },
] as const;

/** Addresses the retired `apps/legal` answered, which old links still carry. */
const LEGACY_REDIRECTS = [
  { from: '/termosdeuso', to: '/termos-de-uso' },
  { from: '/termo-de-uso', to: '/termos-de-uso' },
  { from: '/politicadeprivacidade', to: '/politica-privacidade' },
] as const;

const NOTHING_STORED = {
  indexedDb: [],
  localStorage: [],
  sessionStorage: [],
  cacheStorage: [],
  serviceWorkers: [],
  cookies: [],
};

/**
 * Everything this origin keeps in the browser, store by store, by name. Firebase
 * Auth persists to the `firebaseLocalStorageDb` IndexedDB database and the
 * Firestore cache to a `firestore/…` one; Firestore's multi-tab manager and
 * Auth's fallback write Web Storage; a tracker writes cookies.
 */
async function originStorage(page: Page) {
  const inPage = await page.evaluate(async () => {
    const keysOf = (store: Storage) =>
      Array.from({ length: store.length }, (_, i) => store.key(i) ?? '').sort();
    return {
      indexedDb: (await indexedDB.databases()).map((db) => db.name ?? '(unnamed)').sort(),
      localStorage: keysOf(localStorage),
      sessionStorage: keysOf(sessionStorage),
      cacheStorage: (await caches.keys()).sort(),
      serviceWorkers: (await navigator.serviceWorker.getRegistrations())
        .map((registration) => registration.scope)
        .sort(),
    };
  });
  const cookies = (await page.context().cookies()).map((cookie) => cookie.name).sort();
  return { ...inPage, cookies };
}

/**
 * Whether any stylesheet on the page carries Mantine rules — the ERP's global
 * CSS, which restyles `body`. Reading `cssRules` of another origin's sheet
 * throws, which fails the test loudly: a public page has no business loading one.
 */
async function mantineStylesLoaded(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    Array.from(document.styleSheets).some((sheet) =>
      Array.from(sheet.cssRules).some((rule) => rule.cssText.includes('mantine')),
    ),
  );
}

test.describe('Governança pages for an anonymous reader', () => {
  for (const { path, heading } of PAGES) {
    test(`${path} renders in place, talks only to its own origin and stores nothing`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const requested: URL[] = [];
      page.on('request', (request) => requested.push(new URL(request.url())));

      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      // No server-side hop: the document itself answered this address.
      expect(response?.request().redirectedFrom()).toBeNull();

      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(page).toHaveTitle(/ \| Delfrance$/);

      // An auth guard redirects from an effect after hydration, and an auth
      // provider opens its database the same way, so let the page settle before
      // asking where it is, what it fetched and what it stored.
      await page.waitForLoadState('networkidle');

      const origin = new URL(page.url()).origin;
      expect(new URL(page.url()).pathname).toBe(path);
      // The listener saw the document itself, so an empty list below is not
      // an empty listener.
      expect(requested.map((url) => url.pathname)).toContain(path);
      // An analytics tag, a CDN font or the Firebase SDK all call another origin.
      expect(
        requested
          .filter((url) => url.protocol === 'http:' || url.protocol === 'https:')
          .filter((url) => url.origin !== origin)
          .map((url) => url.href),
      ).toEqual([]);
      expect(await mantineStylesLoaded(page)).toBe(false);
      expect(await originStorage(page)).toEqual(NOTHING_STORED);
      expect(pageErrors).toEqual([]);
    });
  }

  test('the probes see the session database and stylesheet the login screen loads', async ({
    page,
  }) => {
    // Controls for the assertions above: an empty answer proves nothing if the
    // probe could not have seen anything. The cookie list is Playwright's own
    // and the service-worker probe has no control (registering one needs a
    // worker script this app does not ship).
    await page.goto('/login');
    await expect(page.getByLabel('E-mail')).toBeVisible();
    await expect
      .poll(async () => (await originStorage(page)).indexedDb)
      .toContain('firebaseLocalStorageDb');
    expect(await mantineStylesLoaded(page)).toBe(true);

    // Nothing the ERP writes on this screen is guaranteed to land in Web
    // Storage or Cache Storage, so seed one entry in each and read it back.
    await page.evaluate(async () => {
      localStorage.setItem('legal-publico-probe', '1');
      sessionStorage.setItem('legal-publico-probe', '1');
      await caches.open('legal-publico-probe');
    });
    expect(await originStorage(page)).toMatchObject({
      localStorage: expect.arrayContaining(['legal-publico-probe']),
      sessionStorage: expect.arrayContaining(['legal-publico-probe']),
      cacheStorage: expect.arrayContaining(['legal-publico-probe']),
    });
  });
});

test.describe('Legacy Governança addresses', () => {
  for (const { from, to } of LEGACY_REDIRECTS) {
    test(`${from} permanently redirects to ${to}`, async ({ request }) => {
      const response = await request.get(from, { maxRedirects: 0 });
      expect([301, 308]).toContain(response.status());
      const location = response.headers()['location'] ?? '';
      // Next may answer with a relative or an absolute Location; only the path matters.
      expect(new URL(location, 'http://location.invalid').pathname).toBe(to);
    });
  }
});
