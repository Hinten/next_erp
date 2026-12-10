import { expect, test } from '@playwright/test';

// Force an unauthenticated session — this suite intentionally tests the
// redirect-to-/login path, which only fires when no Firebase user is signed
// in. Without the override we'd inherit the storageState seeded by
// globalSetup and never reach the guard branch.
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Auth guard', () => {
  test('redirects unauthenticated user from /inicio to /login', async ({ page }) => {
    // Wait for the URL to change rather than asserting the response code,
    // since the initial GET is a 200 from Next that then runs client logic.
    await page.goto('/inicio');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/login' && url.searchParams.get('next') === '/inicio',
    );
    await expect(page.getByRole('heading', { name: 'Delfrance' })).toBeVisible();
    await expect(page.getByLabel('E-mail')).toBeVisible();
  });

  test('preserves the protected URL, including its query and fragment', async ({ page }) => {
    const destination = '/clientes?q=Ana%20Maria&tipo=pf#lista';
    await page.goto(destination);
    await expect(page).toHaveURL(
      (url) => url.pathname === '/login' && url.searchParams.get('next') === destination,
    );
    await expect(page.getByLabel('Senha')).toBeVisible();
  });
});
