import { superUserTest } from './_helpers/super-user-test';
import { expect, test, type Page } from '@playwright/test';
import {
  cleanupAmazonFixtures,
  cleanupByNamePrefix,
  cleanupProdutoSubcollection,
  e2ePrefix,
  seedAmazonFixtures,
  seedProdutoAmazonVinculado,
  vinculoAmazonExiste,
} from './_helpers/seed-data';
import { warmRoutes } from './helpers/warmup';

/**
 * The produto editor's **Amazon** tab (step 9), in one case: a real unlink. The
 * list, the family check and every refusal are component-tested
 * (`AmazonVinculosTab.test.tsx`); only a signed-in browser against a real
 * Firestore proves that the rules let the client delete the link document.
 *
 * ⚠️ The unlink calls neither Amazon nor `apps/amazon`: every request to an
 * Amazon or AWS host, or to an `apps/amazon` route on any host, is aborted and
 * recorded, and the record is asserted EMPTY.
 */

/** Every `apps/amazon` route hangs off this path, whatever host the build points at. */
const ROTAS_AMAZON = '/api/marketplace/amazon/';

function ehDaAmazon(url: URL): boolean {
  return (
    /(^|\.)(amazon\.com(\.br)?|amazonaws\.com)$/i.test(url.hostname) ||
    url.pathname.startsWith(ROTAS_AMAZON)
  );
}

/** MUST run BEFORE `page.goto`. An aborted request still fires `request`, so it is recorded. */
async function instalarCintoAmazon(page: Page): Promise<string[]> {
  const requisicoes: string[] = [];
  page.on('request', (req) => {
    if (ehDaAmazon(new URL(req.url()))) requisicoes.push(req.url());
  });
  await page.route(ehDaAmazon, (route) => route.abort());
  return requisicoes;
}

test.describe('Vínculos Amazon e2e — aba Amazon do produto', () => {
  const prefix = e2ePrefix('amzvinc');
  // Mirrors `seedProdutoAmazonVinculado`, so the link is swept even when the
  // seed died half-way: Firestore never cascades.
  const produtoId = `${prefix}-prod`;
  // The SECOND seeded conta: inactive, and bound to no seller.
  const conta = `${prefix}-002`;
  let vinculo = { produtoId, linkId: '', sku: '' };

  test.beforeAll(async ({ browser }) => {
    // Compiling a cold route can outlast the default 60s hook budget.
    test.setTimeout(240_000);
    await Promise.all([
      seedAmazonFixtures(prefix, 2).then(async () => {
        vinculo = await seedProdutoAmazonVinculado(prefix, conta);
      }),
      warmRoutes(browser, ['/produtos/__aquecimento__/editar']),
    ]);
  });

  test.afterAll(async () => {
    await cleanupProdutoSubcollection(produtoId, 'prodAmazon');
    await cleanupByNamePrefix('produtos', prefix);
    await cleanupAmazonFixtures(prefix);
  });

  superUserTest(
    'unlinks a SKU by deleting its link document, without calling Amazon',
    async ({ page }) => {
      const requisicoes = await instalarCintoAmazon(page);
      const { linkId, sku } = vinculo;

      await page.goto(`/produtos/${produtoId}/editar`);
      await page.getByRole('tab', { name: 'Amazon', exact: true }).click({ timeout: 30_000 });
      const linha = page.getByTestId(`amazon-vinculo-${linkId}`);
      await expect(linha).toContainText(sku, { timeout: 30_000 });
      await expect(linha).toContainText(`Conta: ${conta}`, { timeout: 30_000 });
      await expect(linha).not.toContainText('não encontrada');

      await linha.getByRole('button', { name: `Desvincular o SKU ${sku}` }).click();
      const dialogo = page.getByRole('dialog', { name: 'Desvincular SKU da Amazon' });
      await expect(dialogo).toContainText('A Amazon não é chamada');
      // Opening the confirmation deletes nothing.
      expect(await vinculoAmazonExiste(produtoId, linkId)).toBe(true);

      await dialogo
        .getByRole('button', { name: 'Desvincular', exact: true })
        .click({ timeout: 30_000 });
      await expect(page.getByText('Nenhum SKU da Amazon vinculado a este produto')).toBeVisible({
        timeout: 30_000,
      });
      expect(await vinculoAmazonExiste(produtoId, linkId)).toBe(false);
      // The confirmation sits inside the produto's form: it neither saved nor left it.
      await expect(page).toHaveURL(new RegExp(`/produtos/${produtoId}/editar$`));
      expect(requisicoes).toEqual([]);
    },
  );
});
