import { expect, test, type Page } from '@playwright/test';
import { CODIGO_ERRO_AMAZON } from '@delfrance/schemas';
import {
  cleanupPedidoEtiquetaAmazonFixtures,
  e2ePrefix,
  seedPedidoEtiquetaAmazonFixtures,
} from './_helpers/seed-data';
import { warmRoutes } from './helpers/warmup';

/**
 * End-to-end coverage for "Reenviar NF-e à Amazon" on the pedido edit screen
 * (step 21). The gate, the holds, the outcome classes and the copy are
 * unit-tested (`lib/amazon/reenvioNfe.test.ts`, `lib/amazon/client.nfe.test.ts`,
 * `lib/amazon/erros.test.ts`, `ReenviarNfeAmazonAction.test.tsx`); this proves
 * what only the real page in a real browser shows:
 *
 *   - REACHABILITY — a saída on Amazon's freight block awaiting its NF-e
 *     offers the button in the header, and with no NF-e under the pedido the
 *     latest-NF-e snapshot lands empty, so the button enables;
 *   - the wire — ONE request whose body is exactly `{ pedidoId }` (the pedido
 *     DOCUMENT id), behind the confirm modal;
 *   - the click hold lives in the BROWSER: after a 202 the button stays
 *     disabled across a full page reload;
 *   - a read-switch refusal enqueued nothing, so it shows its copy and leaves
 *     the button enabled.
 *
 * Network is stubbed (below): the `apps/amazon` re-drive route, matched on its
 * PATHNAME whatever host the build points the client at. ⚠️ No case may ever
 * reach Amazon: every request to an Amazon or AWS host is aborted and
 * recorded, and the record is asserted EMPTY after each case.
 */

/** The re-drive route's path (`apps/amazon`), under the backend's CORS matcher. */
const ENVIAR_NFE_PATH = '/api/marketplace/amazon/enviar-nfe';

const ROTULO = 'Reenviar NF-e à Amazon';

interface RouteStubs {
  /** every re-drive request BODY, parsed, in call order. */
  corpos: Array<Record<string, unknown>>;
  /** every request that tried to reach an Amazon or AWS host (each one aborted). */
  amazon: string[];
}

interface RespostaStub {
  readonly status: number;
  readonly corpo: unknown;
}

/** Is this URL on an Amazon or AWS host (any subdomain)? */
function ehHostAmazon(url: string): boolean {
  return /(^|\.)(amazon\.com(\.br)?|amazonaws\.com)$/i.test(new URL(url).hostname);
}

/** A request body, parsed — or a marker the body assertion will print. */
function corpoDaChamada(corpo: string | null): Record<string, unknown> {
  try {
    return JSON.parse(corpo ?? '{}') as Record<string, unknown>;
  } catch (err) {
    if (err instanceof SyntaxError) return { corpoNaoJson: corpo };
    throw err;
  }
}

/**
 * Register the network stubs. MUST run BEFORE `page.goto`. The route answers
 * the FIRST call with `resposta`; a second call is refused (409), so a button
 * that sent twice shows up in the body assertion rather than as a stub that
 * quietly answered twice.
 */
async function installRouteStubs(page: Page, resposta: RespostaStub): Promise<RouteStubs> {
  const stubs: RouteStubs = { corpos: [], amazon: [] };

  // The belt: no case may reach Amazon or AWS, from the page or from anything
  // it loads. An aborted request still fires `request`, so it is recorded.
  page.on('request', (req) => {
    if (ehHostAmazon(req.url())) stubs.amazon.push(req.url());
  });
  await page.route(
    (url) => ehHostAmazon(url.href),
    (route) => route.abort(),
  );

  // The re-drive route (a cross-origin POST). Playwright answers the CORS
  // preflight itself before any handler runs, so only the POSTs land here.
  await page.route(
    (url) => url.pathname === ENVIAR_NFE_PATH,
    async (route) => {
      stubs.corpos.push(corpoDaChamada(route.request().postData()));
      if (stubs.corpos.length > 1) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Chamada inesperada à rota de reenvio de NF-e (stub do e2e).',
            code: 'E2E_INESPERADA',
          }),
        });
      }
      return route.fulfill({
        status: resposta.status,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(resposta.corpo),
      });
    },
  );

  return stubs;
}

/** Open the pedido's edit screen and wait for the re-drive button to enable. */
async function abrirPedido(page: Page, pedidoId: string): Promise<void> {
  await page.goto(`/pedidos/${pedidoId}/editar`);
  // The button appears once the claims and the pedido load, and enables once
  // the (empty) latest-NF-e snapshot lands.
  await expect(page.getByRole('button', { name: ROTULO, exact: true })).toBeEnabled({
    timeout: 30_000,
  });
}

/** Open the confirm modal and confirm the re-drive. */
async function reenviar(page: Page): Promise<void> {
  await page.getByRole('button', { name: ROTULO, exact: true }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo).toContainText('automaticamente');
  await dialogo.getByRole('button', { name: 'Reenviar', exact: true }).click();
}

test.describe.serial('Pedidos — reenvio da NF-e à Amazon (edit screen)', () => {
  const prefix = e2ePrefix('rnfe');
  let fixtures: Awaited<ReturnType<typeof seedPedidoEtiquetaAmazonFixtures>>;
  let stubs: RouteStubs | null = null;

  test.beforeAll(async ({ browser }) => {
    // First-load route compilation can outlast the default 60s hook budget.
    test.setTimeout(240_000);
    fixtures = await seedPedidoEtiquetaAmazonFixtures(prefix);
    await warmRoutes(browser, [`/pedidos/${fixtures.aguardandoNfe}/editar`]);
  });

  test.afterEach(() => {
    expect(stubs?.amazon ?? []).toEqual([]);
    stubs = null;
  });

  test.afterAll(async () => {
    await cleanupPedidoEtiquetaAmazonFixtures(prefix);
  });

  test('re-drives once with exactly the pedido id, says it was queued, and holds the button across a reload', async ({
    page,
  }) => {
    const pedidoId = fixtures.aguardandoNfe;
    const s = await installRouteStubs(page, {
      status: 202,
      corpo: { enfileirado: true, pedidoId, nfeId: 's1' },
    });
    stubs = s;

    await abrirPedido(page, pedidoId);
    await reenviar(page);

    await expect(
      page.getByRole('alert').filter({ hasText: 'Reenvio enfileirado' }).first(),
    ).toBeVisible({ timeout: 30_000 });
    const botao = page.getByRole('button', { name: ROTULO, exact: true });
    await expect(botao).toBeDisabled();

    // The hold is this browser's: a full reload still finds it. ⚠️ `toBeDisabled`
    // alone would pass vacuously (the button is also held while the NF-e
    // snapshot loads), so the tooltip must name the CLICK hold. It is hovered
    // on the wrapper: Mantine turns pointer events off on a disabled button.
    await page.reload();
    const recarregado = page.getByRole('button', { name: ROTULO, exact: true });
    await expect(recarregado).toBeDisabled({ timeout: 30_000 });
    await recarregado.locator('xpath=..').hover();
    await expect(page.getByText(/^Reenvio pedido em .* O botão volta em /)).toBeVisible({
      timeout: 30_000,
    });

    // ONE call, carrying exactly the pedido document id.
    expect(s.corpos).toEqual([{ pedidoId }]);
  });

  test('a read-switch refusal shows its copy and leaves the button enabled', async ({ page }) => {
    // A fresh browser context: case 1's hold lives in its own storage.
    const pedidoId = fixtures.aguardandoNfe;
    const s = await installRouteStubs(page, {
      status: 503,
      corpo: {
        error: 'As chamadas à Amazon estão desligadas neste ambiente.',
        code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
      },
    });
    stubs = s;

    await abrirPedido(page, pedidoId);
    await reenviar(page);

    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Enquanto isso, a NF-e pode ser enviada pela Seller Central.' })
        .first(),
    ).toBeVisible({ timeout: 30_000 });
    // A refusal enqueued nothing: the hold is released.
    await expect(page.getByRole('button', { name: ROTULO, exact: true })).toBeEnabled();

    expect(s.corpos).toEqual([{ pedidoId }]);
  });
});
