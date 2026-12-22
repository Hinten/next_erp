import { expect, test, type Page } from '@playwright/test';
import {
  arquivoIdDaRefDeMidia,
  buildFotoRefsFromArquivoId,
  FILETYPE,
  type Foto,
} from '@delfrance/schemas';
import { db } from '@delfrance/test-fixtures';
import {
  cleanupByNamePrefix,
  cleanupProdutoSubcollection,
  e2ePrefix,
  getProdutoData,
  seedProdutoComFilho,
  setProdutoFields,
} from './_helpers/seed-data';
import { clickSave } from './helpers/object-view';
import { warmRoutes } from './helpers/warmup';

/**
 * "Fotos de referência" on the produto's Fotos tab: a photo leaves the gallery
 * for the archive, comes back, and is finally deleted from the archive. Each
 * step is staged in the form and committed by the produto's own save, together
 * with the gallery, under the real generated rules.
 */
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

test.describe.serial('Produto e2e — fotos de referência', () => {
  const prefix = e2ePrefix('prod-foto-ref');
  const capa = `${prefix}_capa`;
  const antiga = `${prefix}_antiga`;
  let produtoId = '';
  let childId = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    ({ parentId: produtoId, childId } = await seedProdutoComFilho(prefix));
    await Promise.all(
      [capa, antiga].map((id) =>
        db()
          .collection('arquivos')
          .doc(id)
          .set({ url: PIXEL, filename: 'foto.gif', filetype: FILETYPE.image }),
      ),
    );
    await setProdutoFields(produtoId, {
      fotos: [capa, antiga].map((id) => buildFotoRefsFromArquivoId(id)),
    });
    await warmRoutes(browser, [`/produtos/${produtoId}/editar`]);
  });

  test.afterAll(async () => {
    await cleanupProdutoSubcollection(produtoId, 'fotosReferencia');
    await cleanupProdutoSubcollection(produtoId, 'historicoDeModificacoes');
    await cleanupProdutoSubcollection(childId, 'historicoDeModificacoes');
    await cleanupByNamePrefix('produtos', prefix);
    await Promise.all([capa, antiga].map((id) => db().collection('arquivos').doc(id).delete()));
  });

  /** The arquivo ids the stored gallery shows, in order. */
  const galeria = async () => {
    const fotos = (await getProdutoData(produtoId))?.fotos as Foto[] | null | undefined;
    return fotos?.map((f) => arquivoIdDaRefDeMidia(f.arquivoOuterRef));
  };
  const referencia = () =>
    db().collection('produtos').doc(produtoId).collection('fotosReferencia').doc(antiga).get();

  async function abrirFotos(page: Page): Promise<void> {
    await page.goto(`/produtos/${produtoId}/editar`);
    await page.getByRole('tab', { name: 'Fotos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mover para referências' }).first()).toBeVisible({
      timeout: 30_000,
    });
  }
  const abrirPainel = (page: Page) =>
    page.getByRole('button', { name: /^Fotos de referência/ }).click();

  test('moves a photo to the references when the produto is saved', async ({ page }) => {
    await abrirFotos(page);
    await page.getByRole('button', { name: 'Mover para referências' }).nth(1).click();
    await expect(page.getByText('Vai para referências')).toBeVisible();
    // Staged only: nothing is written before the save.
    expect((await referencia()).exists).toBe(false);
    expect(await galeria()).toEqual([capa, antiga]);

    await clickSave(page, 'Salvar alterações');
    await expect.poll(galeria, { timeout: 30_000 }).toEqual([capa]);
    expect((await referencia()).data()).toMatchObject({
      arquivoOuterRef: `documents/arquivos/${antiga}`,
      origem: 'operador',
      propostaId: null,
    });
  });

  test('restores it to the gallery and keeps the reference', async ({ page }) => {
    await abrirFotos(page);
    const card = page.getByRole('group', { name: 'Foto de referência 1' });
    await expect(card).toBeHidden();
    await abrirPainel(page);
    await card.getByRole('button', { name: 'Restaurar' }).click();
    await expect(card.getByText('Na galeria')).toBeVisible();

    await clickSave(page, 'Salvar alterações');
    await expect.poll(galeria, { timeout: 30_000 }).toEqual([capa, antiga]);
    expect((await referencia()).exists).toBe(true);
  });

  test('deletes the reference on save, with no other change to the produto', async ({ page }) => {
    await abrirFotos(page);
    await abrirPainel(page);
    const card = page.getByRole('group', { name: 'Foto de referência 1' });
    await card.getByRole('button', { name: 'Excluir' }).click();
    await expect(card.getByText('Será excluída')).toBeVisible();
    expect((await referencia()).exists).toBe(true);

    await clickSave(page, 'Salvar alterações');
    await expect.poll(async () => (await referencia()).exists, { timeout: 30_000 }).toBe(false);
    expect(await galeria()).toEqual([capa, antiga]);
  });
});
