import { superUserTest } from './_helpers/super-user-test';
import { expect, test } from '@playwright/test';
import {
  cleanupByNamePrefix,
  docExistsByName,
  e2ePrefix,
  seedClientes,
} from './_helpers/seed-data';
import {
  applySelectFilter,
  applyTextFilter,
  clearColumnFilter,
  clickColumnSort,
  expectEmptyState,
  expectRowHidden,
  expectRowVisible,
  expectListMode,
  firstRowText,
  transitionListMode,
} from './helpers/table-view';
import {
  clickSave,
  clickSaveAndContinue,
  confirmDelete,
  expectErrorText,
  expectFieldAfterReload,
  expectFieldError,
  expectToast,
  fillField,
  selectField,
} from './helpers/object-view';
import { warmRoutes } from './helpers/warmup';

/**
 * End-to-end coverage for the `/clientes` TableView + ObjectView flow,
 * driven by the `clienteSchema`. Seeds 7 mock clientes (Admin SDK), then
 * exercises listing, per-column filtering, sorting, create/edit/delete,
 * schema-validation feedback, the unsaved-changes guard and URL query-param
 * persistence. Runs serially — later steps consume earlier state.
 */
test.describe.serial('Clientes e2e — TableView / ObjectView', () => {
  // Run-scoped name prefix shared by seeded + UI-created docs.
  const prefix = e2ePrefix('cli');
  const row = (n: number) => `${prefix}-${String(n).padStart(3, '0')}`;

  test.beforeAll(async ({ browser }) => {
    // Compiling 3 cold routes can outlast the default 60s hook budget.
    test.setTimeout(240_000);
    await Promise.all([
      seedClientes(prefix, 7, (i) =>
        i === 1
          ? { telefone: '5511987689123' }
          : i === 2
            ? { telefone: '5511999987689' }
            : i === 3
              ? { telefonesAdicionais: ['5511999987689'] }
              : {},
      ),
      // Pre-compile the routes this suite drives so the Next dev cold-compile
      // cost isn't charged to the first assertion (was flaking on 5s expects).
      warmRoutes(browser, ['/clientes', '/clientes/novo', '/clientes/__aquecimento__']),
    ]);
  });

  test.afterAll(async () => {
    await cleanupByNamePrefix('clientes', prefix);
  });

  test('TableView query works without a filter', async ({ page }) => {
    await page.goto('/clientes');
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();
    // The table waits for the declared-query listener's first snapshot.
    await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
    await expectListMode(page, 'live', null, 'live');
    await expect(page.getByText('Erro ao carregar')).toHaveCount(0);
  });

  test('filters rows by the Nome (text) and Tipo (enum) columns', async ({ page }) => {
    await page.goto('/clientes');
    await transitionListMode(
      page,
      { mode: 'live', policy: 'live', reason: null },
      { mode: 'static', policy: 'static', reason: 'filter' },
      () => applyTextFilter(page, 'Nome', row(3)),
    );
    await expectRowVisible(page, row(3));
    await expectRowHidden(page, row(1));
    await transitionListMode(
      page,
      { mode: 'static', policy: 'static', reason: 'filter' },
      { mode: 'live', policy: 'live', reason: null },
      () => clearColumnFilter(page, 'Nome'),
    );

    // Seeded tipo cycles ['1','2','0',...] over i=1..7 → tipo '0' at i=3,6.
    await applyTextFilter(page, 'Nome', prefix);
    await applySelectFilter(page, 'Tipo', 'Pessoa Física');
    await expectRowVisible(page, row(3));
    await expectRowHidden(page, row(1));
  });

  test('distinguishes a primary-phone fragment from a primary-phone suffix', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', prefix);
    await applyTextFilter(page, 'Telefone', '876-89', 'Contém');
    await expectRowVisible(page, row(1));
    await expectRowVisible(page, row(2));
    await expectRowHidden(page, row(3));
    await applyTextFilter(page, 'Telefone', '876-89', 'Termina com');
    await expect(page).toHaveURL((url) => url.searchParams.get('telefone') === 'endsWith:876-89');
    await page.reload();
    await expectRowVisible(page, row(2));
    await expectRowHidden(page, row(1));
    await expectRowHidden(page, row(3));
  });

  test('shows the empty state when a filter matches nothing', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', `${prefix}-sem-correspondencia`);
    await expectEmptyState(page);
  });

  test('sorts rows by clicking the Nome column header', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowVisible(page, row(1));

    // The default order is ultimaModificacao:desc, so Nome isn't the active
    // sort yet — the first header click establishes nome:asc (first row -001).
    await clickColumnSort(page, 'Nome'); // (unsorted) → asc
    await expect(page).toHaveURL(/sort=nome%3Aasc/);
    await expect.poll(() => firstRowText(page)).toContain(row(1));

    await clickColumnSort(page, 'Nome'); // asc → desc
    await expect(page).toHaveURL(/sort=nome%3Adesc/);
    await expect.poll(() => firstRowText(page)).toContain(row(7));
  });

  test('navigates to the new-cliente page', async ({ page }) => {
    await page.goto('/clientes');
    await page.getByRole('link', { name: 'Novo cliente' }).click();
    await expect(page).toHaveURL(/\/clientes\/novo$/);
    await expect(page.getByRole('heading', { name: 'Novo cliente' })).toBeVisible();
  });

  test('creates a new cliente', async ({ page }) => {
    const nome = `${prefix}-novo`;
    await page.goto('/clientes/novo');
    await fillField(page, 'Nome', nome);
    await selectField(page, 'Tipo', 'Pessoa Física');
    await fillField(page, 'CPF / CNPJ', '52998224725'); // checksum-valid CPF
    await fillField(page, 'E-mail', `${prefix}-novo@example.com`);
    await clickSave(page, 'Criar');
    // onSaved does router.replace('/clientes/<id>'). Match the detail route
    // explicitly: a plain /clientes/[^/]+$ also matches the /clientes/novo
    // we're already on, so it would resolve before the create even commits.
    await page.waitForURL(
      (url) => /^\/clientes\/[^/]+$/.test(url.pathname) && url.pathname !== '/clientes/novo',
      { timeout: 15_000 },
    );
    // Confirm the doc is actually committed (Admin SDK reads are strongly
    // consistent) before loading the list, so the list query can't race the
    // write. A failure here localises the bug to the create itself.
    await expect.poll(() => docExistsByName('clientes', nome), { timeout: 15_000 }).toBe(true);

    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', nome);
    await expectRowVisible(page, nome);
  });

  test('rejects creating a cliente with an invalid CPF/CNPJ', async ({ page }) => {
    await page.goto('/clientes/novo');
    await fillField(page, 'Nome', `${prefix}-erro`);
    // Digits with a wrong checksum — the input uppercases/strips as you
    // type, so the checksum refine is the validation users actually hit.
    await fillField(page, 'CPF / CNPJ', '12345678901');
    await clickSave(page, 'Criar');
    await expectErrorText(page, 'CPF/CNPJ inválido');
    await expect(page).toHaveURL(/\/clientes\/novo$/);
  });

  test('opens an existing cliente from the list', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', row(2));
    await page.getByRole('row', { name: new RegExp(row(2)) }).click();
    await page.waitForURL(/\/clientes\/[^/]+$/, { timeout: 10_000 });
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue(row(2));
  });

  test('opens an existing cliente from the list with the keyboard', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', row(2));
    await expectRowVisible(page, row(2));

    // The row itself is not focusable and never will be — a <tr> carrying a
    // link role would break the table's required owned structure. What makes
    // the row reachable is the anchor `rowLinkColumn` puts in the Nome cell.
    // `press` focuses before pressing, so this asserts BOTH reachability and
    // Enter-activation. A literal Tab walk is deliberately avoided: the number
    // of stops before the first row depends on the search box, the ⚙, every
    // column's filter button and the selection checkbox, so a Tab count would
    // break on unrelated toolbar changes rather than on this behaviour.
    await page.getByRole('link', { name: row(2), exact: true }).press('Enter');
    await page.waitForURL(/\/clientes\/[^/]+$/, { timeout: 10_000 });
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue(row(2));

    // One history entry, not two. The anchor's handler stops the click from
    // also reaching the row's own `router.push`; without that guard both fire
    // and a single Back lands back on the detail page.
    await page.goBack();
    await page.waitForURL(/\/clientes(\?.*)?$/, { timeout: 10_000 });
  });

  test('keeps the list filter after opening a cliente and going back', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', row(2));
    await expectRowVisible(page, row(2));
    await expectRowHidden(page, row(1));
    await expect(page.getByText(`Nome contém "${row(2)}"`)).toBeVisible();

    await page.getByRole('row', { name: new RegExp(row(2)) }).click();
    await page.waitForURL(/\/clientes\/[^/]+$/, { timeout: 10_000 });

    // "Voltar à lista" goes to the BARE list path, so the query string that
    // carried the filter is gone by the time the list remounts. The filter has
    // to come back from the per-screen memory, not from the URL.
    await page.getByRole('link', { name: 'Voltar à lista' }).click();
    await page.waitForURL(/\/clientes(\?.*)?$/, { timeout: 15_000 });

    await expectRowVisible(page, row(2));
    await expectRowHidden(page, row(1));
    await expect(page.getByText(`Nome contém "${row(2)}"`)).toBeVisible();
  });

  test('clears every filter at once from the chip row', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', row(3));
    await expectRowHidden(page, row(1));

    await page.getByRole('button', { name: 'Limpar filtros' }).click();
    await expect(page).not.toHaveURL(/nome=contains/);
    await expect(page.getByRole('button', { name: 'Limpar filtros' })).toHaveCount(0);
    await expectRowVisible(page, row(1));
  });

  test('warns about unsaved changes when leaving the edit page', async ({ page }) => {
    await page.goto(`/clientes/${row(4)}`);
    await fillField(page, 'Observações internas', 'edicao-nao-salva');

    // The unsaved-changes guard uses window.confirm; capture + dismiss.
    let dialogSeen = false;
    page.once('dialog', (d) => {
      dialogSeen = true;
      void d.dismiss();
    });
    await page.getByRole('link', { name: 'Voltar à lista' }).click();
    await expect.poll(() => dialogSeen).toBe(true);
    await expect(page).toHaveURL(/\/clientes\/[^/]+$/); // dismissed → stayed
  });

  test('edits a cliente and saves', async ({ page }) => {
    await page.goto(`/clientes/${row(5)}`);
    await fillField(page, 'Observações internas', 'editado-e2e');
    await clickSave(page, 'Salvar alterações');
    await page.waitForURL(/\/clientes$/, { timeout: 15_000 });

    await page.goto(`/clientes/${row(5)}`);
    await expectFieldAfterReload(page, 'Observações internas', 'editado-e2e');
  });

  test('edits a cliente and continues editing', async ({ page }) => {
    await page.goto(`/clientes/${row(6)}`);
    await fillField(page, 'Observações internas', 'continua-editando');
    await clickSaveAndContinue(page);
    await expectToast(page, /Salvo/);
    await expect(page).toHaveURL(/\/clientes\/[^/]+$/); // stayed on the form
  });

  test('rejects editing a cliente with an invalid e-mail', async ({ page }) => {
    await page.goto(`/clientes/${row(1)}`);
    await fillField(page, 'E-mail', 'nao-e-um-email');
    await clickSave(page, 'Salvar alterações');
    await expectFieldError(page, 'E-mail');
    await expect(page).toHaveURL(/\/clientes\/[^/]+$/);
  });

  superUserTest('deletes a cliente through the typed-confirm modal', async ({ page }) => {
    await page.goto(`/clientes/${row(7)}`);
    await confirmDelete(page);
    await page.waitForURL(/\/clientes$/, { timeout: 15_000 });
    await applyTextFilter(page, 'Nome', row(7));
    await expectEmptyState(page);
  });

  test('keeps column filters in the URL query string', async ({ page }) => {
    await page.goto('/clientes');
    await applyTextFilter(page, 'Nome', row(2));
    await expect(page).toHaveURL(/nome=contains%3A/);

    await page.reload();
    await expectRowVisible(page, row(2));
    await expectRowHidden(page, row(1));

    await clearColumnFilter(page, 'Nome');
    await expect(page).not.toHaveURL(/nome=contains/);
  });

  test('keeps the sort in the URL and persists hidden columns', async ({ page }) => {
    await page.goto('/clientes');
    await clickColumnSort(page, 'Tipo');
    await expect(page).toHaveURL(/sort=tipo%3A/);

    // Hide the E-mail column; the choice persists via localStorage.
    await page.getByRole('button', { name: 'Configurar colunas' }).click();
    await page.getByRole('checkbox', { name: 'E-mail' }).uncheck();
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.getByRole('columnheader', { name: /E-mail/ })).toHaveCount(0);
  });

  test('reorders columns and the new order persists across reload', async ({ page }) => {
    await page.goto('/clientes');
    await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
    const headersBefore = (await page.getByRole('columnheader').allInnerTexts())
      .map((t) => t.trim())
      .filter(Boolean);

    // Open the ColumnPicker, switch to reorder mode and nudge the first
    // column one slot down via its ▼ button.
    await page.getByRole('button', { name: 'Configurar colunas' }).click();
    await page.getByRole('button', { name: 'Reordenar colunas', exact: true }).click();
    await page
      .getByRole('button', { name: /^Mover .+ para baixo$/ })
      .first()
      .click();
    await page.keyboard.press('Escape');

    await page.reload();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
    const headersAfter = (await page.getByRole('columnheader').allInnerTexts())
      .map((t) => t.trim())
      .filter(Boolean);
    // The first two columns swapped, and the order survived the reload
    // (persisted in localStorage).
    expect(headersAfter[0]).toBe(headersBefore[1]);
    expect(headersAfter[1]).toBe(headersBefore[0]);
  });
});
