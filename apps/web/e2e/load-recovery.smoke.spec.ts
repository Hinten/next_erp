import { expect, test } from '@playwright/test';
import { recoveryHref } from '../app/_recovery/recovery-url';

test.use({ storageState: { cookies: [], origins: [] } });

test('clears ERP storage only after confirmation and reopens the requested page', async ({
  page,
}) => {
  // Simulate an unavailable application bundle. The recovery page only needs its own HTML.
  await page.route('**/_next/**', (route) => route.abort());
  const target = '/login?origem=recuperacao#entrar';
  const recovery = recoveryHref(target);
  const action = 'Limpar o cache e recarregar';
  await page.goto(recovery);
  await expect(page.getByRole('heading', { name: action })).toBeVisible();
  await page.evaluate(async () => {
    localStorage.setItem('recovery-test', 'local');
    sessionStorage.setItem('recovery-test', 'session');
    await caches.open('recovery-test');
  });

  await page.getByRole('link', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(target);
  await page.goto(recovery);
  expect(
    await page.evaluate(async () => ({
      local: localStorage.getItem('recovery-test'),
      session: sessionStorage.getItem('recovery-test'),
      cache: await caches.has('recovery-test'),
    })),
  ).toEqual({ local: 'local', session: 'session', cache: true });

  await page.getByRole('button', { name: action }).click();
  await expect(page).toHaveURL(target);
  expect(
    await page.evaluate(async () => ({
      local: localStorage.getItem('recovery-test'),
      session: sessionStorage.getItem('recovery-test'),
      cache: await caches.has('recovery-test'),
    })),
  ).toEqual({ local: null, session: null, cache: false });
});
