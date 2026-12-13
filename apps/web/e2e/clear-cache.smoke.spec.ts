import { expect, test } from '@playwright/test';

const target = '/inicio?origem=menu&aba=teste#secao';

test('refreshes the ERP without losing the session or local preferences', async ({ page }) => {
  await page.goto(target);
  const menu = page.getByRole('button', { name: 'Alternar menu' });
  await menu.click();
  const clear = page.getByRole('button', { name: 'Limpar cache', exact: true });
  await clear.click();
  const dialog = page.getByRole('dialog', { name: 'Limpar cache' });
  await expect(dialog).toContainText('Salve suas alterações');
  await expect(dialog).toContainText('alterações ainda não sincronizadas');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(target);
  await page.evaluate(() => {
    localStorage.setItem('recovery-test', 'local');
    sessionStorage.setItem('recovery-test', 'session');
  });
  await clear.click();
  const response = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname === '/recuperar-carregamento',
  );
  await dialog.getByRole('button', { name: 'Limpar cache e recarregar' }).click();
  expect(await (await response).headerValue('clear-site-data')).toBe('"cache"');
  await expect(page).toHaveURL(target);
  await expect(menu).toBeVisible();
  expect(
    await page.evaluate(() => [
      localStorage.getItem('recovery-test'),
      sessionStorage.getItem('recovery-test'),
    ]),
  ).toEqual(['local', 'session']);
});

test('full reset from the mobile sidebar requires login and preserves the return URL', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(target);
  await page.getByRole('button', { name: 'Alternar menu' }).click();
  const clear = page.getByRole('button', { name: 'Limpar cache', exact: true });
  await expect(clear).toBeInViewport();
  await clear.click();
  await page.getByRole('button', { name: 'Limpeza completa' }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname === '/login' && url.searchParams.get('next') === target,
  );
  await expect(page.getByLabel('E-mail')).toBeVisible();
});
