import { expect, test, type Page, type Route } from '@playwright/test';
import {
  ACAO_ANUNCIO_LI,
  type CorpoDesvincularLi,
  type CorpoPublicarLi,
  ESTADO_ANUNCIO_LI,
  MODO_LI,
  type RespostaAnuncioLi,
  type RespostaDesvincularLi,
  type RespostaPublicarLi,
} from '@delfrance/schemas';
import {
  respostaAnuncioLiFalsa,
  semVinculoLi,
  vinculadoLi,
} from '../lib/testing/respostaAnuncioLiFalsa';
import {
  cleanupByNamePrefix,
  cleanupLojaIntegradaFixtures,
  e2ePrefix,
  getProdutoData,
  seedLojaIntegradaFixtures,
  seedProdutoComFilho,
} from './_helpers/seed-data';
import { expectFieldValue, fillField } from './helpers/object-view';
import { warmRoutes } from './helpers/warmup';

/**
 * The produto editor's **Loja Integrada** tab (master plan step 11), end to end on the emulators:
 * the produto, its variation, the conta and the signed-in person are real; what each answer shows
 * is component-tested (`CartaoAnuncioLi.test.tsx`).
 *
 * The `apps/loja-integrada` backend does NOT run in this suite: its routes are STUBBED with
 * `page.route`, matched on the pathname, whatever host the build points at. Any other call to it is
 * recorded and answered 409, so an unexpected request names itself.
 */

/** Every route of that backend hangs off this path. */
const ROTAS_LI = '/api/marketplace/loja-integrada/';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Authorization, Content-Type, Accept',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

/** When the stubbed store took an Enviar. */
const ENVIADO_EM = Date.UTC(2024, 2, 14, 13, 42);

interface StubAnuncio {
  /** What the card's read answers from now on, for ANY conta: other specs seed active ones too. */
  card: RespostaAnuncioLi;
  readonly envios: CorpoPublicarLi[];
  readonly desvinculos: CorpoDesvincularLi[];
  /** Anything else that reached the backend, each answered 409. */
  readonly inesperadas: string[];
}

/**
 * MUST run BEFORE `page.goto`. An Enviar leaves the card it sent, running; an unlink leaves
 * `desvinculado`.
 */
async function stubAnuncio(
  page: Page,
  produtoId: string,
  card: RespostaAnuncioLi,
  desvinculado: RespostaAnuncioLi = card,
): Promise<StubAnuncio> {
  const stub: StubAnuncio = { card, envios: [], desvinculos: [], inesperadas: [] };
  await page.route(
    (url) => url.pathname.startsWith(ROTAS_LI),
    async (route: Route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const rota = `${req.method()} ${new URL(req.url()).pathname.slice(ROTAS_LI.length)}`;
      const json = (status: number, corpo: unknown) =>
        route.fulfill({
          status,
          headers: { ...CORS, 'Cache-Control': 'no-store' },
          contentType: 'application/json',
          body: JSON.stringify(corpo),
        });
      if (/^GET conta\/[^/]+\/anuncio\//.test(rota) && rota.endsWith(`/${produtoId}`)) {
        await json(200, stub.card);
      } else if (rota === 'POST publicar') {
        const corpo = req.postDataJSON() as CorpoPublicarLi;
        stub.envios.push(corpo);
        stub.card = {
          ...stub.card,
          ficha: corpo.ficha,
          fichaEm: ENVIADO_EM,
          fichaEnviadaEm: ENVIADO_EM,
          atualizadoEm: ENVIADO_EM,
          emAndamento: true,
          estado: ESTADO_ANUNCIO_LI.executando,
          acao: ACAO_ANUNCIO_LI.enviar,
        };
        await json(202, {
          execucao: 'execucao-1',
          modo: stub.card.modo,
          fichaEm: ENVIADO_EM,
        } satisfies RespostaPublicarLi);
      } else if (rota === 'POST desvincular') {
        stub.desvinculos.push(req.postDataJSON() as CorpoDesvincularLi);
        stub.card = desvinculado;
        await json(200, { apagados: 2 } satisfies RespostaDesvincularLi);
      } else {
        stub.inesperadas.push(rota);
        await json(409, { error: 'chamada inesperada no e2e', code: 'E2E_INESPERADA' });
      }
    },
  );
  return stub;
}

test.describe('Produto e2e — aba Loja Integrada', () => {
  const prefix = e2ePrefix('prod-li');
  // The first seeded conta: the active one.
  const conta = `${prefix}-001`;
  let produto: Awaited<ReturnType<typeof seedProdutoComFilho>>;

  test.beforeAll(async ({ browser }) => {
    // Cold-compiling the editor route can outlast the budget.
    test.setTimeout(240_000);
    [produto] = await Promise.all([
      seedProdutoComFilho(prefix),
      seedLojaIntegradaFixtures(prefix, 1),
      warmRoutes(browser, ['/produtos/__aquecimento__/editar']),
    ]);
  });

  test.afterAll(async () => {
    await cleanupByNamePrefix('produtos', prefix);
    await cleanupLojaIntegradaFixtures(prefix);
  });

  const abrirEditor = async (page: Page) => {
    await page.goto(`/produtos/${produto.parentId}/editar`);
    await expect(page.locator('form[data-snapshot-source="server"]')).toBeVisible({
      timeout: 15_000,
    });
  };
  /**
   * The card of this spec's own conta. By how the tab's name begins: while something on it was not
   * sent, the name says that too.
   */
  const abrirCartao = async (page: Page) => {
    const nome = new RegExp(`^${conta}`);
    await page.getByRole('tab', { name: 'Loja Integrada', exact: true }).click();
    await page.getByRole('tab', { name: nome }).click();
    const cartao = page.getByRole('tabpanel', { name: nome });
    return { cartao, situacao: cartao.getByRole('status', { name: 'Situação do anúncio' }) };
  };

  test('with sending off the tab shows the links and keeps the buttons off', async ({ page }) => {
    const { parentId, childId, childNome, childSku } = produto;
    const stub = await stubAnuncio(
      page,
      parentId,
      respostaAnuncioLiFalsa({
        modo: MODO_LI.off,
        vinculos: [vinculadoLi(parentId, 500), vinculadoLi(childId, 501)],
      }),
    );
    await abrirEditor(page);
    const { cartao, situacao } = await abrirCartao(page);

    await expect(situacao).toContainText('Vinculado');
    await expect(
      cartao.getByText(/O envio de anúncios da Loja Integrada está desligado/),
    ).toBeVisible();
    await cartao.getByRole('button', { name: 'Ver itens' }).click();
    await expect(cartao.getByRole('row', { name: new RegExp(childSku) })).toContainText(childNome);
    for (const name of ['Enviar', 'Pausar', 'Reativar']) {
      await expect(cartao.getByRole('button', { name, exact: true })).toBeDisabled();
    }
    expect(stub.inesperadas).toEqual([]);
  });

  test('unlinking a product warns that it stays on sale and leaves the form alone', async ({
    page,
  }) => {
    const { parentId, childId, parentNome } = produto;
    const stub = await stubAnuncio(
      page,
      parentId,
      respostaAnuncioLiFalsa({
        vinculos: [vinculadoLi(parentId, 500), vinculadoLi(childId, 501)],
      }),
      respostaAnuncioLiFalsa({ vinculos: [semVinculoLi(parentId), semVinculoLi(childId)] }),
    );
    await abrirEditor(page);
    const digitado = `${parentNome} ainda não salvo`;
    await fillField(page, 'Nome', digitado);
    const { cartao, situacao } = await abrirCartao(page);

    await cartao.getByRole('button', { name: 'Desvincular produto' }).click();
    const dialogo = page.getByRole('dialog', { name: 'Desvincular da Loja Integrada?' });
    await expect(dialogo).toContainText('continua à venda');
    expect(stub.desvinculos).toEqual([]);
    await dialogo.getByRole('button', { name: 'Desvincular produto' }).click();

    await expect(cartao.getByText(/Produto desvinculado\./)).toBeVisible();
    await expect(situacao).toContainText('Sem vínculo');
    await expect(situacao).toBeFocused();
    expect(stub.desvinculos).toEqual([{ contaId: conta, produtoId: parentId, alvo: 'familia' }]);

    // The dialog sits inside the produto's form: it neither saved nor left it.
    await expect(page).toHaveURL(new RegExp(`/produtos/${parentId}/editar$`));
    await page.getByRole('tab', { name: 'Dados gerais', exact: true }).click();
    await expectFieldValue(page, 'Nome', digitado);
    expect((await getProdutoData(parentId))?.nome).toBe(parentNome);
    expect(stub.inesperadas).toEqual([]);
  });

  test('a send shows its progress and then its end, and only then a save leaves the page', async ({
    page,
  }) => {
    const { parentId, childId } = produto;
    const stub = await stubAnuncio(
      page,
      parentId,
      respostaAnuncioLiFalsa({
        vinculos: [vinculadoLi(parentId, 500), vinculadoLi(childId, 501)],
      }),
    );
    await abrirEditor(page);
    const { cartao, situacao } = await abrirCartao(page);
    const salvar = page.getByRole('button', { name: 'Salvar alterações' });
    const descricao = cartao.getByLabel('Descrição só para esta loja', { exact: true });

    await descricao.fill('Texto só desta loja.');
    await salvar.click();
    await expect(page.getByText(/A aba Loja Integrada tem alterações não enviadas/)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/produtos/${parentId}/editar$`));
    expect(stub.envios).toEqual([]);

    await cartao.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(situacao).toContainText('Enviando');
    await expect(situacao).toBeFocused();
    await expect(cartao.getByText('Conferindo o cadastro…')).toBeVisible();
    expect(stub.envios).toEqual([
      {
        contaId: conta,
        produtoId: parentId,
        ficha: {
          categorias: null,
          marca: null,
          destaque: null,
          usado: null,
          descricao: 'Texto só desta loja.',
        },
        fichaVistaEm: null,
        opcoes: { mostrar: true, baixarPreco: false },
        confirmouAusencia: null,
      },
    ]);

    // Asked for by hand: the card's own next read is seconds away.
    const atualizar = cartao.getByRole('button', { name: 'Atualizar', exact: true });
    stub.card = { ...stub.card, progresso: { feitos: 1, total: 2 } };
    await atualizar.click();
    await expect(
      cartao.getByText('1 de 2 itens prontos (produto principal e variações).'),
    ).toBeVisible();

    stub.card = {
      ...stub.card,
      emAndamento: false,
      estado: ESTADO_ANUNCIO_LI.concluido,
      progresso: null,
    };
    await atualizar.click();
    await expect(situacao).toContainText('Enviado');
    await expect(cartao.getByText(/itens prontos/)).toBeHidden();
    await expect(cartao.getByRole('button', { name: 'Enviar', exact: true })).toBeEnabled();
    await expect(descricao).toHaveValue('Texto só desta loja.');

    await salvar.click();
    await expect(page).toHaveURL(/\/produtos$/, { timeout: 15_000 });
    expect(stub.envios).toHaveLength(1);
    expect(stub.inesperadas).toEqual([]);
  });
});
