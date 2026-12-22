import { expect, test } from '@playwright/test';

test('opens home from the header by mouse and keyboard', async ({ page }) => {
  await page.goto('/produtos');
  const home = page.getByRole('banner').getByRole('link', { name: 'Delfrance', exact: true });
  await home.click();
  await expect(page).toHaveURL(/\/inicio$/);

  await page.goto('/produtos');
  await page.getByRole('button', { name: 'Alternar menu', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(home).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/inicio$/);
});
