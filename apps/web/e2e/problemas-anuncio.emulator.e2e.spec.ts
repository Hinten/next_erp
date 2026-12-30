import { expect, test, type Page } from '@playwright/test';
import {
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  type EfeitoProblemaAnuncio,
} from '@delfrance/schemas';
import {
  cleanupAvisos,
  cleanupProblemasAnuncio,
  e2ePrefix,
  escreverAvisoDeViolacao,
  escreverAvisoReal,
  escreverProblemaAnuncioReal,
  lerProblemaAnuncio,
} from './_helpers/seed-data';

/**
 * The listing problems page end to end: what it opens on, the filters, and
 * "Ignorar" through the real callable and back.
 *
 * Emulator lane because `problemasAnuncio` is `serverOwned`: the browser can
 * only change it through `ignorarProblemasAnuncio`, so the point of the test is
 * what LANDED on the document.
 */
test.describe.serial('Problemas de anúncios', () => {
  const prefix = e2ePrefix('problemas');
  const ids = {} as Record<EfeitoProblemaAnuncio, string>;
  let avisos: string[] = [];

  const linha = (page: Page, efeito: EfeitoProblemaAnuncio) =>
    page.getByRole('row').filter({ hasText: `${prefix}-${efeito}` });

  async function filtrarEfeito(page: Page, opcao: string) {
    await page.getByRole('combobox', { name: 'Efeito' }).click();
    await page.getByRole('option', { name: opcao }).click();
  }

  test.beforeAll(async () => {
    const { parado, penalizado, removido } = EFEITO_PROBLEMA_ANUNCIO;
    for (const [i, efeito] of [parado, penalizado, removido].entries()) {
      ids[efeito] = await escreverProblemaAnuncioReal(prefix, {
        anuncioId: String(9000 + i),
        sku: `${prefix}-${efeito}`,
        efeito,
        codigo: `cod-${efeito}`,
      });
    }
    avisos = [
      await escreverAvisoReal(prefix, `${prefix}-loja`),
      await escreverAvisoDeViolacao(prefix, `${prefix}-anuncio`),
    ];
  });

  test.afterAll(async () => {
    await cleanupProblemasAnuncio(Object.values(ids));
    await cleanupAvisos(avisos);
  });

  test('abre no que dá para corrigir, e o filtro de efeito mostra o resto', async ({ page }) => {
    await page.goto('/produtos/problemas');
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toBeVisible();
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toContainText('Motivo cod-parado');
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.penalizado)).toBeVisible();
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.removido)).toHaveCount(0);
    await expect(page.getByTestId('contagem-problemas-anuncio').first()).toBeVisible();

    await filtrarEfeito(page, 'Removido pelo marketplace');
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.removido)).toBeVisible();
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toHaveCount(0);
  });

  test('ignorar pede um motivo e tira da lista; reabrir devolve', async ({ page }) => {
    await page.goto('/produtos/problemas');
    await linha(page, EFEITO_PROBLEMA_ANUNCIO.parado).getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Ignorar' }).click();
    const dialogo = page.getByRole('dialog', { name: 'Ignorar problemas' });
    await dialogo.getByLabel('Motivo').fill('fora de linha');
    await dialogo.getByRole('button', { name: 'Ignorar' }).click();

    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toHaveCount(0);
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.penalizado)).toBeVisible();
    expect(await lerProblemaAnuncio(ids.parado)).toMatchObject({
      situacao: SITUACAO_PROBLEMA_ANUNCIO.ignorado,
      ignorado: { motivo: 'fora de linha' },
    });

    await page.getByText('Ignorados', { exact: true }).click();
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toContainText(
      'Ignorado: fora de linha',
    );
    await linha(page, EFEITO_PROBLEMA_ANUNCIO.parado).getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Reabrir' }).click();
    await expect(linha(page, EFEITO_PROBLEMA_ANUNCIO.parado)).toHaveCount(0);
    expect(await lerProblemaAnuncio(ids.parado)).toMatchObject({
      situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
      ignorado: null,
    });
  });

  test('a caixa de avisos não mostra anúncio com violação', async ({ page }) => {
    await page.goto('/inicio');
    await expect(page.getByTestId('aviso-row').filter({ hasText: `${prefix}-loja` })).toBeVisible();
    await expect(
      page.getByTestId('aviso-row').filter({ hasText: `${prefix}-anuncio` }),
    ).toHaveCount(0);
  });
});
