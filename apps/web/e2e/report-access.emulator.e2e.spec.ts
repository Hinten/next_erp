import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { PERM, rulesClaimsFromBits } from '@delfrance/auth';
import { getApp } from '@delfrance/test-fixtures';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import { captureAuthenticatedState } from './global-setup';

test('keeps report routes out of packing work and honors a checkout report grant', async ({
  browser,
  baseURL,
}) => {
  // Local runs compile each report on first access before the second login.
  test.setTimeout(180_000);
  readEmulatorAccessConfig();
  if (!baseURL) throw new Error('Report permission tests require a Playwright baseURL.');
  const url = baseURL;

  const auth = getAuth(getApp());
  const email = 'e2e-user-report-access-' + randomUUID() + '@example.com';
  const password = randomUUID();
  const { uid } = await auth.createUser({ email, password, emailVerified: true });
  const packer = PERM.pedido.read | PERM.pedido.write | PERM.produto.read | PERM.estoque.read;

  async function openWithPermissions(permissions: bigint) {
    await auth.setCustomUserClaims(uid, {
      permissions: permissions.toString(),
      ...rulesClaimsFromBits(permissions),
    });
    const storageState = await captureAuthenticatedState(browser, url, email, password);
    return browser.newContext({ baseURL: url, storageState });
  }

  try {
    const packing = await openWithPermissions(packer);
    try {
      const page = await packing.newPage();
      await page.goto('/pedidos');
      await expect(page.getByRole('heading', { name: 'Pedidos', exact: true })).toBeVisible();
      await page.goto('/despacho/checkout');
      await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible();

      const search = page.getByPlaceholder('Pesquisar', { exact: true });
      await search.fill('Relatórios');
      await expect(page.getByText('Nenhum item encontrado', { exact: true })).toBeVisible();
      for (const path of [
        '/relatorios',
        '/relatorios/checkouts',
        '/relatorios/localizacao-produtos',
        '/relatorios/produtos',
        '/relatorios/vendas',
        '/relatorios/mais-vendidos',
        '/relatorios/vendas-estampas',
      ]) {
        await page.goto(path);
        await expect(page).toHaveURL('/inicio');
      }
    } finally {
      await packing.close();
    }

    const supervisor = await openWithPermissions(packer | PERM.relatoriosCheckouts.read);
    try {
      const page = await supervisor.newPage();
      await page.goto('/relatorios');
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { name: 'Relatórios', exact: true })).toBeVisible();
      await expect(main.getByRole('link')).toHaveCount(1);
      await expect(main.getByText('Receita', { exact: true })).toHaveCount(0);
      await main.getByRole('link', { name: '→ Checkouts', exact: true }).click();
      await expect(page).toHaveURL('/relatorios/checkouts');
      await expect(main.getByRole('button', { name: 'Exportar CSV' })).toBeVisible();
      await page.goto('/relatorios/vendas');
      await expect(page).toHaveURL('/inicio');
    } finally {
      await supervisor.close();
    }
    const manager = await openWithPermissions(PERM.pedido.read | PERM.relatoriosVendas.read);
    try {
      const page = await manager.newPage();
      await page.goto('/relatorios');
      await page.getByRole('main').getByRole('link', { name: '→ Vendas por período' }).click();
      await expect(page).toHaveURL('/relatorios/vendas');
      await expect(page.getByRole('tab', { name: 'Comparativo anual' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await page.getByLabel('Data inicial', { exact: true }).fill('2025-06-12');
      await page.getByLabel('Data final', { exact: true }).fill('2025-06-12');
      await page.getByRole('button', { name: 'Consultar', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Atualizar', exact: true })).toBeVisible({
        timeout: 20000,
      });
    } finally {
      await manager.close();
    }
  } finally {
    await auth.deleteUser(uid);
  }
});
