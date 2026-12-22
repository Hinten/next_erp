import { randomUUID } from 'node:crypto';
import { test } from '@playwright/test';
import { cleanupAccessTestActor, createAccessTestActor } from '@delfrance/test-fixtures';
import { getRunId, workerIndex } from './run-id';

/** Opt in only for scenarios that exercise controls for deleting saved data. */
export const superUserTest = test.extend({
  storageState: { cookies: [], origins: [] },
  page: async ({ page }, runTest) => {
    const suffix = randomUUID();
    const password = `E2e!${suffix}`;
    const actor = await createAccessTestActor(
      `e2e-user-${getRunId()}-delete-w${workerIndex()}-${suffix}@example.com`,
      password,
    );
    try {
      await page.goto('/login');
      await page.getByLabel('E-mail').fill(actor.email);
      await page.getByLabel('Senha').fill(password);
      await page.getByRole('button', { name: 'Entrar' }).click();
      await page.waitForURL('**/inicio');
      await runTest(page);
    } finally {
      await cleanupAccessTestActor(actor);
    }
  },
});
