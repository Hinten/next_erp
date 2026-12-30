import { expect, test, type Page } from '@playwright/test';
import { ESTADO_FRETE, ORIGEM_INCIDENTE, STATUS_CLAIM, TIPO_INCIDENTE } from '@delfrance/schemas';
import { db } from '@delfrance/test-fixtures';
import {
  cleanupPedidoFiltroFixtures,
  e2ePrefix,
  seedPedidoFiltroFixtures,
} from './_helpers/seed-data';
import {
  activeFilterChip,
  applySegmentedFilter,
  applySelectFilter,
  applyTextFilter,
  closeColumnFilter,
  deselectRowByText,
  expectRowHidden,
  expectRowVisible,
  selectRowByText,
} from './helpers/table-view';
import { warmRoutes } from './helpers/warmup';

/**
 * The two `/pedidos` list filters that narrow by WHO and by WHERE FROM:
 * **Canal** (`integracaoPedidoOuterRef`) and **Cliente → Anônimo**
 * (`clientePedidoOuterRef == null`).
 *
 * ⚠️ The reload cases are the reason this file exists, not a nicety. A column
 * filter round-trips through the query string, and the null filter's first
 * encoding — `String(null)` — hydrated back as the four-character STRING
 * `'null'`. That filter applied correctly on click and, after a reload or from
 * a shared link, silently matched nothing while the chip still read as active.
 * `packages/ui/src/table/isNullFilter.test.ts` pins the encoding; these prove
 * it end to end, through the real URL and a real Firestore.
 *
 * Runs serially: the tests share one seeded fixture set and each starts from a
 * clean `/pedidos`.
 *
 * ⚠️ Staging is shared, so every assertion is scoped by the run prefix first —
 * the Número filter narrows the list to this run's three pedidos before any
 * other filter is touched.
 */
test.describe.serial('Pedidos e2e — filtros da lista (Canal + Cliente anônimo)', () => {
  const prefix = e2ePrefix('filtro');
  let fixtures: Awaited<ReturnType<typeof seedPedidoFiltroFixtures>>;

  test.beforeAll(async ({ browser }) => {
    // First-load route compilation can outlast the default 60s hook budget.
    test.setTimeout(240_000);
    fixtures = await seedPedidoFiltroFixtures(prefix);
    await warmRoutes(browser, ['/pedidos', '/pedidos/entradas', '/clientes']);
  });

  test.afterAll(async () => {
    await cleanupPedidoFiltroFixtures(prefix);
  });

  /** Open `/pedidos` narrowed to this run's pedidos. */
  async function openList(page: Page) {
    await page.goto('/pedidos');
    await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
    await applyTextFilter(page, 'Número', prefix);
    await expectRowVisible(page, fixtures.comClienteCanalA);
  }

  test('Vendedor filters both directions and survives reload', async ({ page }) => {
    const seller = db().collection('usuarios').doc(`${prefix}-seller`);
    const formerAdmin = db().collection('usuarios').doc(`${prefix}-former-admin`);
    const pedidos = db().collection('pedidos');
    const a = pedidos.doc(fixtures.comClienteCanalA);
    const b = pedidos.doc(fixtures.comClienteCanalB);
    const entrada = pedidos.doc(fixtures.entradaComCliente);
    const extra = Array.from({ length: 49 }, (_, i) => pedidos.doc(prefix + '-page-' + i));
    test.setTimeout(150000);
    try {
      const batch = db().batch();
      const base = (await a.get()).data()!;
      for (const [i, ref] of extra.entries())
        batch.create(ref, {
          ...base,
          numero: ref.id,
          timestamp: base.timestamp - i - 1000,
          vendedorPedidoOuterRef: 'documents/' + seller.path,
        });
      batch.create(seller, { nome: seller.id, jaFoiColaborador: true, ativo: false });
      batch.create(formerAdmin, {
        nome: formerAdmin.id,
        colaborador: false,
        jaFoiColaborador: false,
        isSuperUser: false,
        jaFoiSuperUser: true,
      });
      batch.update(a, { vendedorPedidoOuterRef: `documents/${seller.path}` });
      batch.update(b, { vendedorPedidoOuterRef: seller.path });
      batch.update(entrada, { vendedorPedidoOuterRef: formerAdmin.path });
      await batch.commit();
      for (const path of ['/pedidos', '/pedidos/entradas']) {
        const sellerId = path === '/pedidos' ? seller.id : formerAdmin.id;
        await page.goto(path);
        await applyTextFilter(page, 'Número', prefix);
        await page.getByRole('button', { name: 'Vendedor', exact: true }).click();
        await page.getByPlaceholder('Buscar vendedor...').fill(sellerId);
        await page.getByRole('option', { name: sellerId }).click({ timeout: 20000 });
        const chip = activeFilterChip(page, `Vendedor: ${sellerId}`);
        await expect(chip).toBeVisible();
        await expect(page).toHaveURL(/vendedor=/);
        await page.reload();
        await expect(chip).toBeVisible({ timeout: 15000 });
        if (path === '/pedidos') {
          const rows = page.getByRole('row', { name: new RegExp(prefix) });
          await expect(rows).toHaveCount(50, { timeout: 15000 });
          await page.getByRole('button', { name: 'Carregar mais' }).click();
          await expect(rows).toHaveCount(51, { timeout: 15000 });
          await expectRowVisible(page, a.id);
          await expectRowVisible(page, b.id);
          await expectRowHidden(page, fixtures.anonimoCanalA);
          await expectRowHidden(page, entrada.id);
        } else {
          await expectRowVisible(page, entrada.id);
          await expectRowHidden(page, a.id);
        }
        await page.getByRole('button', { name: 'Limpar filtros', exact: true }).click();
        await expect(chip).toHaveCount(0);
      }
    } finally {
      const cleanup = db().batch();
      for (const ref of [a, b, entrada]) cleanup.update(ref, { vendedorPedidoOuterRef: null });
      cleanup.delete(seller);
      cleanup.delete(formerAdmin);
      for (const ref of extra) cleanup.delete(ref);
      await cleanup.commit();
    }
  });

  for (const numero of ['2000018144679512', 'NUL-000002', '52345']) {
    test(`smart search follows order ${numero} across updates and reloads`, async ({ page }) => {
      const ref = db().collection('pedidos').doc(fixtures.comClienteCanalA);
      await page.goto('/pedidos');
      await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
      await applyTextFilter(page, 'Número', numero.toLowerCase());
      const exact = activeFilterChip(page, `Número igual a "${numero}"`);
      await expect(exact).toBeVisible();
      await expect(page.locator('[data-list-mode="live"]')).toBeVisible();
      await expectRowHidden(page, fixtures.comClienteCanalA);
      try {
        await ref.update({ numero });
        await expectRowVisible(page, numero);
        await page.reload();
        await expect(exact).toBeVisible();
        await expectRowVisible(page, numero);
      } finally {
        await ref.update({ numero: fixtures.comClienteCanalA });
      }
      await expectRowHidden(page, numero);
    });
  }

  test('finds exact shipments and tracking codes, then broadens an empty lookup', async ({
    page,
  }) => {
    const pedidos = db().collection('pedidos');
    const a = pedidos.doc(fixtures.comClienteCanalA);
    const b = pedidos.doc(fixtures.comClienteCanalB);
    const envio = '41602594503';
    const codigo = 'AB123456789BR';
    try {
      await a.update({
        freteInicial: { externalOptionIntegracao: 'mercadoLivre', externalId: envio },
      });
      await b.update({
        freteInicial: {
          externalOptionIntegracao: 'lojaIntegrada',
          externalId: envio,
          codRastreio: codigo,
        },
      });
      await page.goto('/pedidos');
      await applyTextFilter(page, 'Número', envio);
      await expectRowVisible(page, a.id);
      await expectRowHidden(page, b.id);
      await applyTextFilter(page, 'Número', codigo.toLowerCase());
      await expectRowVisible(page, b.id);
      await expectRowHidden(page, a.id);
      await page.reload();
      await expectRowVisible(page, b.id);
      await a.update({ freteInicial: null, numero: envio + '-fallback' });
      await applyTextFilter(page, 'Número', envio);
      await expectRowVisible(page, envio + '-fallback');
      await expectRowHidden(page, b.id);
      // A fallback, not a union: the numero prefix stage wins, and the tracking
      // code is searched only when no numero starts with the term (an OR of the
      // two full-scans the ehSaida slice on Enterprise).
      await a.update({ numero: a.id, freteInicial: { codRastreio: a.id } });
      await b.update({ 'freteInicial.codRastreio': a.id });
      await applyTextFilter(page, 'Número', a.id);
      await expectRowVisible(page, a.id);
      await expectRowHidden(page, b.id);
      await expectRowHidden(page, fixtures.anonimoCanalA);
      // No numero starts with this code, so the Rastreio stage finds b.
      const soRastreio = `${a.id}-rastreio-xyz`;
      await b.update({ 'freteInicial.codRastreio': soRastreio });
      await applyTextFilter(page, 'Número', soRastreio);
      await expectRowVisible(page, b.id);
      await expectRowHidden(page, a.id);
    } finally {
      await a.update({ numero: a.id, freteInicial: null });
      await b.update({ freteInicial: null });
    }
  });

  test('finds a sale and a return by their tracking codes in the search bar', async ({ page }) => {
    const pedidos = db().collection('pedidos');
    const a = pedidos.doc(fixtures.comClienteCanalA);
    const entrada = pedidos.doc(fixtures.entradaComCliente);
    const pacote = `${a.id}-pacote`;
    const retorno = `${a.id}-retorno`;
    try {
      // Only the package list has the code, as on a Shopee order with two packages.
      await a.update({
        freteInicial: {
          estado: ESTADO_FRETE.iniciado,
          rastreiosPacotes: [`${a.id}-outro`, pacote],
        },
      });
      await entrada.update({
        freteInicial: { estado: ESTADO_FRETE.iniciado, codRastreio: retorno },
      });

      await page.goto('/pedidos');
      const busca = page.getByRole('search', { name: 'Buscar pedidos' });
      const campo = busca.getByRole('textbox', { name: 'Buscar pedidos' });
      await campo.fill(pacote);
      await campo.press('Enter');
      await expectRowVisible(page, a.id);
      await expectRowHidden(page, fixtures.comClienteCanalB);
      await page.reload();
      await expect(campo).toHaveValue(pacote);
      await expectRowVisible(page, a.id);
      // The code of a return is not a sale.
      await campo.fill(retorno);
      await campo.press('Enter');
      await expect(page.getByText(/Nenhuma saída encontrada/)).toBeVisible();
      await busca.getByRole('button', { name: 'Limpar busca' }).click();
      await expect.poll(() => new URL(page.url()).searchParams.has('q')).toBe(false);

      await page.goto('/pedidos/entradas');
      const devolucao = page.getByRole('search', { name: 'Buscar entradas' });
      const codigo = devolucao.getByRole('textbox', { name: 'Buscar entradas' });
      await codigo.fill(retorno);
      await codigo.press('Enter');
      await expectRowVisible(page, entrada.id);
    } finally {
      await a.update({ freteInicial: null });
      await entrada.update({ freteInicial: null });
    }
  });

  test('finds the sale and its return by the code on a marketplace return label', async ({
    page,
  }) => {
    const pedidos = db().collection('pedidos');
    const venda = pedidos.doc(fixtures.comClienteCanalA);
    const entrada = pedidos.doc(fixtures.entradaComCliente);
    const incidente = venda.collection('incidentes').doc(`${venda.id}-devolucao`);
    const origens = (await entrada.get()).get('saidasRelacionadas') ?? [];
    const codigo = '4' + String(Date.now()).slice(-10);
    try {
      await incidente.set({
        origem: ORIGEM_INCIDENTE.pedidoMercadoLivre,
        tipo: TIPO_INCIDENTE.devolucao,
        // Closed, so it does not mark the shared sale as having an open return.
        claimStatus: STATUS_CLAIM.fechada,
        codigosDevolucao: [`${codigo}-outro`, codigo],
      });
      await entrada.update({ saidasRelacionadas: [venda.id] });

      await page.goto('/pedidos');
      const saidas = page.getByRole('textbox', { name: 'Buscar pedidos' });
      await saidas.fill(codigo);
      await saidas.press('Enter');
      await expectRowVisible(page, venda.id);
      await expectRowHidden(page, fixtures.comClienteCanalB);
      await expectRowHidden(page, entrada.id);

      await page.goto('/pedidos/entradas');
      const entradas = page.getByRole('textbox', { name: 'Buscar entradas' });
      await entradas.fill(codigo);
      await entradas.press('Enter');
      await expectRowVisible(page, entrada.id);
    } finally {
      await incidente.delete();
      await entrada.update({ saidasRelacionadas: origens });
    }
  });

  test('labels exact collisions and searches number prefixes within each direction', async ({
    page,
  }) => {
    const pedidos = db().collection('pedidos');
    const a = pedidos.doc(fixtures.comClienteCanalA);
    const b = pedidos.doc(fixtures.comClienteCanalB);
    const entrada = pedidos.doc(fixtures.entradaComCliente);
    const numero = '2000' + String(Date.now()).slice(-12);
    const origens = (await entrada.get()).get('saidasRelacionadas') ?? [];
    try {
      const batch = db().batch();
      batch.update(a, { numero });
      batch.update(b, { freteInicial: { estado: ESTADO_FRETE.iniciado, externalId: numero } });
      batch.update(entrada, {
        freteInicial: { estado: ESTADO_FRETE.iniciado, externalId: numero },
        saidasRelacionadas: [a.id],
      });
      await batch.commit();

      await page.goto('/pedidos');
      const saidas = page.getByRole('textbox', { name: 'Buscar pedidos' });
      await saidas.fill(numero);
      await saidas.press('Enter');
      const pedido = page.getByRole('row').filter({
        has: page.getByText(numero, { exact: true }),
      });
      const envio = page.getByRole('row').filter({
        has: page.getByText(b.id, { exact: true }),
      });
      await expect(pedido.getByText('Número do pedido', { exact: true })).toBeVisible();
      await expect(envio.getByText('ID do envio', { exact: true })).toBeVisible();
      await expectRowHidden(page, entrada.id);
      await saidas.fill(numero.slice(0, -3));
      await saidas.press('Enter');
      await expect(pedido).toBeVisible();
      await expectRowHidden(page, b.id);

      await page.goto('/pedidos/entradas');
      const entradas = page.getByRole('textbox', { name: 'Buscar entradas' });
      await entradas.fill(numero.slice(0, -3));
      await entradas.press('Enter');
      await expectRowVisible(page, entrada.id);
      await expect(pedido).toHaveCount(0);
      await entradas.fill(entrada.id.slice(0, -1));
      await entradas.press('Enter');
      await expect
        .poll(() => new URL(page.url()).searchParams.get('q'))
        .toBe('busca:' + entrada.id.slice(0, -1));
      await expectRowVisible(page, entrada.id);
    } finally {
      const batch = db().batch();
      batch.update(a, { numero: a.id });
      batch.update(b, { freteInicial: null });
      batch.update(entrada, { freteInicial: null, saidasRelacionadas: origens });
      await batch.commit();
    }
  });

  test('switches between a live exact number and a partial search', async ({ page }) => {
    await openList(page);
    await applyTextFilter(page, 'Número', fixtures.comClienteCanalA, 'Igual a');
    await expect(page.locator('[data-list-mode="live"]')).toBeVisible();
    await expectRowVisible(page, fixtures.comClienteCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalB);
    await applyTextFilter(page, 'Número', prefix, 'Contém');
    await expectRowVisible(page, fixtures.comClienteCanalB);
    await expect(page.locator('[data-list-mode="static"]')).toBeVisible();
  });

  test('the Canal column names the pedido channel', async ({ page }) => {
    await openList(page);
    await expect(
      page
        .getByRole('row', { name: new RegExp(fixtures.comClienteCanalB) })
        .getByText(fixtures.canalBNome, { exact: true }),
    ).toBeVisible();
  });

  test('filtering by Canal keeps only that channel, and says so in a chip', async ({ page }) => {
    await openList(page);
    await applySelectFilter(page, 'Canal', `${fixtures.canalANome} (Balcão)`);
    await closeColumnFilter(page);

    await expectRowVisible(page, fixtures.comClienteCanalA);
    await expectRowVisible(page, fixtures.anonimoCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalB);
    // The chip names the CHANNEL, not the stored `documents/integracao/<id>`.
    await expect(activeFilterChip(page, `Canal: ${fixtures.canalANome}`)).toBeVisible();
  });

  test('the Canal filter survives a reload', async ({ page }) => {
    await openList(page);
    await applySelectFilter(page, 'Canal', `${fixtures.canalANome} (Balcão)`);
    await closeColumnFilter(page);
    await expectRowHidden(page, fixtures.comClienteCanalB);

    await page.reload();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
    await expectRowVisible(page, fixtures.comClienteCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalB);
    await expect(activeFilterChip(page, `Canal: ${fixtures.canalANome}`)).toBeVisible();
  });

  test('Cliente → Anônimo keeps only the pedidos with no cliente ref', async ({ page }) => {
    await openList(page);
    await applySegmentedFilter(page, 'Cliente', 'Anônimo');
    await closeColumnFilter(page);

    await expectRowVisible(page, fixtures.anonimoCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalB);
    // The chip uses the same word the cell does for a null ref.
    await expect(activeFilterChip(page, 'Cliente: Anônimo')).toBeVisible();
  });

  test('the Anônimo filter survives a reload', async ({ page }) => {
    // ⚠️ THE regression test. Before the `isNull` op, the reload dropped the
    // constraint and showed every pedido back, with nothing on screen saying
    // why — the silent-widening class, from a link anyone could share.
    await openList(page);
    await applySegmentedFilter(page, 'Cliente', 'Anônimo');
    await closeColumnFilter(page);
    await expectRowHidden(page, fixtures.comClienteCanalA);

    await page.reload();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
    await expectRowVisible(page, fixtures.anonimoCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalA);
    await expect(activeFilterChip(page, 'Cliente: Anônimo')).toBeVisible();
  });

  test('switching back to Cliente with nothing picked clears the filter', async ({ page }) => {
    await openList(page);
    await applySegmentedFilter(page, 'Cliente', 'Anônimo');
    await closeColumnFilter(page);
    await expectRowHidden(page, fixtures.comClienteCanalA);

    await applySegmentedFilter(page, 'Cliente', 'Cliente');
    await closeColumnFilter(page);
    await expectRowVisible(page, fixtures.comClienteCanalA);
    await expect(activeFilterChip(page, 'Cliente: Anônimo')).toHaveCount(0);
  });

  test('Canal and Anônimo narrow together', async ({ page }) => {
    await openList(page);
    await applySelectFilter(page, 'Canal', `${fixtures.canalANome} (Balcão)`);
    await closeColumnFilter(page);
    await applySegmentedFilter(page, 'Cliente', 'Anônimo');
    await closeColumnFilter(page);

    await expectRowVisible(page, fixtures.anonimoCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalA);
    await expectRowHidden(page, fixtures.comClienteCanalB);
  });

  test('customer actions open the matching orders and inbound records in new tabs', async ({
    page,
    context,
  }) => {
    const other = await seedPedidoFiltroFixtures(`${prefix}-outro`);
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowVisible(page, fixtures.clienteId);
    const customerActions = [
      {
        label: 'Ver pedidos do cliente',
        path: '/pedidos',
        visible: [fixtures.comClienteCanalA, fixtures.comClienteCanalB],
        hidden: [fixtures.anonimoCanalA, other.comClienteCanalA, fixtures.entradaComCliente],
      },
      {
        label: 'Ver devoluções do cliente',
        path: '/pedidos/entradas',
        visible: [fixtures.entradaComCliente],
        hidden: [other.entradaComCliente, fixtures.comClienteCanalA, fixtures.comClienteCanalB],
      },
    ];
    for (const { label, path, visible, hidden } of customerActions) {
      const action = page.getByRole('button', { name: label });
      await expect(action).toBeDisabled();
      await selectRowByText(page, fixtures.clienteId);
      await expect(action).toBeEnabled();
      await selectRowByText(page, other.clienteId);
      await expect(action).toBeDisabled();
      await deselectRowByText(page, other.clienteId);

      const originalUrl = page.url();
      const newTab = context.waitForEvent('page');
      await action.click();
      const list = await newTab;
      const checkList = async () => {
        await expect(list).toHaveURL((url) => url.pathname === path);
        await expect(activeFilterChip(list, `Cliente: ${fixtures.clienteId}`)).toBeVisible();
        for (const id of visible) await expectRowVisible(list, id);
        for (const id of hidden) await expectRowHidden(list, id);
      };
      await checkList();
      await list.reload();
      await checkList();
      await list.close();

      await expect(page).toHaveURL(originalUrl);
      await expect(
        page.getByRole('row', { name: new RegExp(fixtures.clienteId) }).getByRole('checkbox'),
      ).toBeChecked();
      await deselectRowByText(page, fixtures.clienteId);
    }
  });

  test("the cliente card opens that cliente's orders in a new tab", async ({ page, context }) => {
    const other = await seedPedidoFiltroFixtures(`${prefix}-card`);
    await openList(page);
    const originalUrl = page.url();
    const nome = page
      .getByRole('row', { name: new RegExp(fixtures.comClienteCanalA) })
      .getByRole('link', { name: fixtures.clienteId, exact: true });
    const verPedidos = page.getByRole('link', { name: 'Ver pedidos do cliente' });
    // Re-hover on every attempt: a list refresh can close the card.
    await expect(async () => {
      await page.mouse.move(0, 0);
      await nome.hover();
      await expect(verPedidos).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByRole('link', { name: 'Editar cliente' })).toHaveAttribute(
      'href',
      `/clientes/${fixtures.clienteId}`,
    );

    const newTab = context.waitForEvent('page');
    await verPedidos.click();
    const list = await newTab;
    await expect(list).toHaveURL((url) => url.pathname === '/pedidos');
    await expect(activeFilterChip(list, `Cliente: ${fixtures.clienteId}`)).toBeVisible();
    await expectRowVisible(list, fixtures.comClienteCanalA);
    await expectRowVisible(list, fixtures.comClienteCanalB);
    for (const id of [fixtures.anonimoCanalA, other.comClienteCanalA, fixtures.entradaComCliente]) {
      await expectRowHidden(list, id);
    }
    await list.close();
    await expect(page).toHaveURL(originalUrl);
  });
});
