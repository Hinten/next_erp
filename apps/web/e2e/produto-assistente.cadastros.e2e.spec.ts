import { expect, test, type Page } from '@playwright/test';
import {
  PRODUTO_ASSISTENTE_CALLABLE,
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoExtraDataSchema,
  type ProdutoAssistenteSugestao,
} from '@delfrance/schemas';
import { db } from '@delfrance/test-fixtures';
import {
  cleanupByNamePrefix,
  cleanupProdutoSubcollection,
  docExistsByName,
  e2ePrefix,
  getProdutoExtraData,
  getProdutoPaiIdByNome,
  seedProdutoComFilho,
} from './_helpers/seed-data';
import { clickSave } from './helpers/object-view';
import { warmRoutes } from './helpers/warmup';

const INITIAL_DESCRIPTION = 'Camiseta básica de algodão na cor azul.';
const PROPOSED_DESCRIPTION = 'Camiseta básica azul, confeccionada em algodão.';
const PHOTO_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X0W04AAAAASUVORK5CYII=';
/**
 * The review callable (#2264), by its LAST path segment: the SDK calls
 * `<emulator>/<project>/<region>/<name>` in this lane and
 * `https://<region>-<project>.cloudfunctions.net/<name>` against a deployed
 * project, and the suffix matches both. Mocked, because the real one calls Vertex.
 */
const SUGERIR = PRODUTO_ASSISTENTE_CALLABLE.sugerir;
const ehSugerir = (url: string) => new URL(url).pathname.endsWith(`/${SUGERIR}`);

/**
 * A callable answers on the callable wire: `{ result }` for the value the
 * function returned (the request was `{ data }`). The page is on another origin
 * than the Functions endpoint, so the POST carries CORS headers; its preflight
 * never reaches this handler — Playwright's Chromium driver answers every
 * intercepted preflight itself (204, origin and headers reflected) while any
 * route is set. The real allow-list is pinned by `apps/functions`' unit tests.
 */
async function mockAssistant(page: Page, sugestoes: ProdutoAssistenteSugestao[]) {
  await page.route(`**/${SUGERIR}`, async (route) => {
    const request = route.request();
    await route.fulfill({
      headers: {
        'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
        vary: 'Origin',
      },
      json: { result: { resposta: 'Revisei o cadastro.', pendencias: [], sugestoes } },
    });
  });
}

test.describe('Assistente de cadastro de produtos', () => {
  const prefix = e2ePrefix('prod-assistente');
  const nomeCriacao = `${prefix}-camiseta`;
  let parentId = '';
  let childId = '';

  const extraRef = () => db().doc(`produtos/${parentId}/extraData/${PRODUTO_EXTRA_DATA_DOC_ID}`);

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    ({ parentId, childId } = await seedProdutoComFilho(prefix));
    await extraRef().set(produtoExtraDataSchema.parse({ descricao: INITIAL_DESCRIPTION }));
    await warmRoutes(browser, [`/produtos/${parentId}/editar`, '/produtos/novo']);
  });

  test.afterAll(async () => {
    const criado = await getProdutoPaiIdByNome(nomeCriacao);
    if (criado) {
      await cleanupProdutoSubcollection(criado, 'extraData');
      await cleanupProdutoSubcollection(criado, 'historicoDeModificacoes');
    }
    if (parentId) {
      await cleanupProdutoSubcollection(parentId, 'extraData');
      await cleanupProdutoSubcollection(parentId, 'historicoDeModificacoes');
    }
    if (childId) await cleanupProdutoSubcollection(childId, 'historicoDeModificacoes');
    await cleanupByNamePrefix('produtos', prefix);
  });

  test('reviews photos, marks and undoes a draft on an unopened tab, and waits for manual save', async ({
    page,
  }) => {
    const storageWrites: string[] = [];
    await page.route(/\/v0\/b\/[^/]+\/o(?:[/?]|$)/, async (route) => {
      const request = route.request();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        storageWrites.push(request.method());
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await mockAssistant(page, [
      {
        campo: 'descricao',
        valor: PROPOSED_DESCRIPTION,
        motivo: 'Apresenta tipo, cor e material de forma direta.',
        evidencias: [{ fonte: 'Cadastro', trecho: INITIAL_DESCRIPTION }],
      },
    ]);

    await page.goto(`/produtos/${parentId}/editar`);
    const assistantButton = page.getByRole('button', {
      name: 'Assistente de cadastro',
      exact: true,
    });
    const drawer = page.getByRole('dialog', { name: 'Assistente de cadastro' });
    const tab = page.getByRole('tab', { name: /^Descrição/ });
    const descricao = page.getByRole('textbox', { name: /^Descrição\b/ });
    const campoMarcado = page.locator('[data-assistant-field="extraData"]');
    await expect(tab).toHaveAttribute('aria-selected', 'false');
    await expect(descricao).toBeHidden();

    const produto = db().doc(`produtos/${parentId}`);
    const [produtoInicial, extraInicial] = await Promise.all([produto.get(), extraRef().get()]);
    async function expectDraftOnly() {
      const [registro, extra] = await Promise.all([produto.get(), extraRef().get()]);
      expect(registro.updateTime).toEqual(produtoInicial.updateTime);
      expect(extra.updateTime).toEqual(extraInicial.updateTime);
      expect(extra.data()?.descricao).toBe(INITIAL_DESCRIPTION);
      expect(storageWrites).toEqual([]);
    }

    await assistantButton.click();
    await drawer
      .getByRole('textbox', { name: 'O que você quer fazer?' })
      .fill('Melhore a descrição.');
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      drawer.getByLabel('Fotos para análise').click(),
    ]);
    await chooser.setFiles({
      name: 'foto-evidencia.png',
      mimeType: 'image/png',
      buffer: Buffer.from(PHOTO_BASE64, 'base64'),
    });

    const [request] = await Promise.all([
      page.waitForRequest((req) => req.method() === 'POST' && ehSugerir(req.url())),
      drawer.getByRole('button', { name: 'Pedir revisão' }).click(),
    ]);
    expect(request.postDataJSON()).toMatchObject({
      data: {
        pedido: 'Melhore a descrição.',
        cadastro: { descricao: INITIAL_DESCRIPTION },
        fotos: [{ mimeType: 'image/png', base64: PHOTO_BASE64 }],
      },
    });
    await expect(drawer.getByText(`Proposta: ${PROPOSED_DESCRIPTION}`)).toBeVisible();
    await expectDraftOnly();

    const escolherDescricao = drawer.getByRole('checkbox', { name: 'Descrição', exact: true });
    const aplicar = drawer.getByRole('button', { name: 'Aplicar ao rascunho' });
    await expect(escolherDescricao).not.toBeChecked();
    await escolherDescricao.check();
    await aplicar.click();
    await drawer.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toHaveAttribute('data-assistant-section', 'true');
    await expect(descricao).toHaveValue(PROPOSED_DESCRIPTION);
    await expect(campoMarcado).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^Descrição .+ pela IA$/ })).toBeVisible();
    await expectDraftOnly();

    await assistantButton.click();
    await drawer.getByRole('button', { name: 'Desfazer última aplicação' }).click();
    await drawer.press('Escape');
    await expect(descricao).toHaveValue(INITIAL_DESCRIPTION);
    await expect(tab).not.toHaveAttribute('data-assistant-section');
    await expect(campoMarcado).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Descrição', exact: true })).toBeVisible();
    await expectDraftOnly();

    await assistantButton.click();
    await drawer.getByRole('button', { name: 'Pedir revisão' }).click();
    await escolherDescricao.check();
    await aplicar.click();
    await drawer.press('Escape');
    await expect(descricao).toHaveValue(PROPOSED_DESCRIPTION);
    await expectDraftOnly();

    await clickSave(page, 'Salvar alterações');
    await expect
      .poll(async () => (await extraRef().get()).data()?.descricao)
      .toBe(PROPOSED_DESCRIPTION);
    expect(storageWrites).toEqual([]);
  });

  test('fills a new product in memory and opens its editor after Create', async ({ page }) => {
    const motivo = 'Reescreve os dados fornecidos para o cadastro.';
    const evidencias = [{ fonte: 'Pedido', trecho: INITIAL_DESCRIPTION }];
    await mockAssistant(page, [
      { campo: 'nome', valor: nomeCriacao, motivo, evidencias },
      { campo: 'descricao', valor: PROPOSED_DESCRIPTION, motivo, evidencias },
    ]);

    await page.goto('/produtos/novo');
    await page.getByRole('button', { name: 'Assistente de cadastro', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Assistente de cadastro' });
    await drawer
      .getByRole('textbox', { name: 'O que você quer fazer?' })
      .fill(`Cadastre o item ${nomeCriacao}. ${INITIAL_DESCRIPTION}`);
    await drawer.getByRole('button', { name: 'Pedir revisão' }).click();
    const nome = drawer.getByRole('checkbox', { name: 'Nome', exact: true });
    const descricao = drawer.getByRole('checkbox', { name: 'Descrição', exact: true });
    await expect(nome).toBeChecked();
    await expect(descricao).toBeChecked();
    expect(await docExistsByName('produtos', nomeCriacao)).toBe(false);

    await drawer.getByRole('button', { name: 'Aplicar ao rascunho' }).click();
    await drawer.press('Escape');
    await expect(page.getByRole('textbox', { name: /^Descrição\b/ })).toHaveValue(
      PROPOSED_DESCRIPTION,
    );
    const dadosGerais = page.getByRole('tab', { name: /^Dados gerais/ });
    await expect(dadosGerais).toHaveAttribute('data-assistant-section', 'true');
    await dadosGerais.click();
    await expect(page.getByRole('textbox', { name: /^Nome\b/ })).toHaveValue(nomeCriacao);
    expect(await docExistsByName('produtos', nomeCriacao)).toBe(false);

    await clickSave(page, 'Criar');
    await page.waitForURL((url) => /^\/produtos\/[^/]+\/editar$/.test(url.pathname));
    const criadoId = await getProdutoPaiIdByNome(nomeCriacao);
    expect(criadoId).not.toBeNull();
    if (criadoId === null) return;
    expect(new URL(page.url()).pathname).toBe(`/produtos/${criadoId}/editar`);
    expect((await getProdutoExtraData(criadoId))?.descricao).toBe(PROPOSED_DESCRIPTION);
  });
});
