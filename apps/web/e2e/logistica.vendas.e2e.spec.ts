import { superUserTest } from './_helpers/super-user-test';
import { expect, test } from '@playwright/test';
import {
  cleanupIntFreteFixtures,
  docExistsByName,
  e2ePrefix,
  getIntFreteByName,
  intFreteFaixaCount,
  seedIntFreteFixtures,
} from './_helpers/seed-data';
import { applyTextFilter, expectRowHidden, expectRowVisible } from './helpers/table-view';
import {
  clickSave,
  confirmDelete,
  fillField,
  selectField,
  selectFieldWithSearch,
} from './helpers/object-view';
import { warmRoutes } from './helpers/warmup';

/**
 * End-to-end coverage for the `/logistica/*` slices of the `int_frete`
 * collection (tipo-discriminated, same pattern as `/canais/balcao`). The
 * motoboy slice gets the full CRUD pass — it exercises the FaixaCepEditor's
 * staged deletion — and the retirada slice gets a slice-isolation check.
 *
 * Wire-compat assertions ride along: a UI-created doc must carry the Flutter
 * shapes F1 pinned (`documents/filiais/<id>` STRING ref, ms-epoch
 * `dataCadastro`).
 */
test.describe.serial('Logística e2e — int_frete TableView / ObjectView', () => {
  const prefix = e2ePrefix('log');
  const row = (n: number) => `${prefix}-${String(n).padStart(3, '0')}`;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    await Promise.all([
      seedIntFreteFixtures(prefix, 4),
      warmRoutes(browser, [
        '/logistica/motoboy',
        '/logistica/motoboy/novo',
        '/logistica/motoboy/__aquecimento__',
        '/logistica/retirada',
        '/logistica/melhor-envios/__aquecimento__',
      ]),
    ]);
  });

  test.afterAll(async () => {
    await cleanupIntFreteFixtures(prefix);
  });

  test('motoboy list shows only motoboy rows', async ({ page }) => {
    await page.goto('/logistica/motoboy');
    await expect(page.getByRole('heading', { name: 'Motoboy' })).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Erro ao carregar')).toHaveCount(0);
    // Narrow to this run before asserting. The list is `orderBy nome asc` with
    // `limit: 50`, so without a filter these assertions depend on the run's rows
    // making page 1 — which orphaned fixtures from older runs quietly break
    // (#712). It also makes `expectRowHidden` mean something: an unfiltered row
    // pushed past 50 reads as "hidden" too.
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowVisible(page, row(1));
    await expectRowVisible(page, row(4));
    // The retirada fixture lives in the same collection but another slice.
    await expectRowHidden(page, `${prefix}-ret-001`);
  });

  test('retirada list shows only retirada rows', async ({ page }) => {
    await page.goto('/logistica/retirada');
    await expect(page.getByRole('heading', { name: 'Retirada na loja' })).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowVisible(page, `${prefix}-ret-001`);
    await expectRowHidden(page, row(1));
  });

  test('creates a motoboy writing Flutter wire shapes', async ({ page }) => {
    const nome = `${prefix}-novo`;
    await page.goto('/logistica/motoboy/novo');
    await fillField(page, 'Nome', nome);
    await selectFieldWithSearch(page, 'Filial', `${prefix}-ref-filial`);
    await clickSave(page, 'Criar');

    await page.waitForURL(
      (url) =>
        /^\/logistica\/motoboy\/[^/]+$/.test(url.pathname) &&
        url.pathname !== '/logistica/motoboy/novo',
      { timeout: 15_000 },
    );
    await expect.poll(() => docExistsByName('int_frete', nome), { timeout: 15_000 }).toBe(true);

    // Byte-compat checks: tipo pinned, ms-epoch dataCadastro, STRING doc-path
    // filial ref in the Flutter-ODM format.
    const data = await getIntFreteByName(nome);
    expect(data?.tipo).toBe('motoboy');
    expect(typeof data?.dataCadastro).toBe('number');
    expect(data?.filialIntegracaoFreteOuterRef).toBe(`documents/filiais/${prefix}-ref-filial`);
    expect(data?.prazoExtra).toBe(0);

    await page.goto('/logistica/motoboy');
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowVisible(page, nome);
  });

  test('opens an existing motoboy from the list', async ({ page }) => {
    await page.goto('/logistica/motoboy');
    await applyTextFilter(page, 'Nome', prefix);
    await page.getByRole('row', { name: new RegExp(row(2)) }).click();
    await page.waitForURL(/\/logistica\/motoboy\/[^/]+$/, { timeout: 10_000 });
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue(row(2));
    // The faixaCep editor lives on its own tab; the seeded rows render there.
    await page.getByRole('tab', { name: 'Faixas de CEP' }).click();
    await expect(page.getByLabel('CEP Inicial 1')).toHaveValue('01000000');
    await expect(page.getByLabel('CEP Inicial 2')).toHaveValue('02000000');
  });

  test('adds a faixa de CEP and saves', async ({ page }) => {
    await page.goto(`/logistica/motoboy/${row(3)}`);
    await page.getByRole('tab', { name: 'Faixas de CEP' }).click();
    await expect(page.getByLabel('CEP Inicial 1')).toHaveValue('01000000');
    await page.getByRole('button', { name: 'Adicionar faixa' }).click();
    await fillField(page, 'CEP Inicial 3', '03000000');
    await fillField(page, 'CEP Final 3', '03999999');
    await fillField(page, 'Custo 3', '0');
    await fillField(page, 'Preço 3', '30');
    await fillField(page, 'Prazo 3', '3');
    await clickSave(page, 'Salvar alterações');
    await page.waitForURL(/\/logistica\/motoboy$/, { timeout: 15_000 });

    await expect.poll(() => intFreteFaixaCount(row(3)), { timeout: 15_000 }).toBe(3);
  });

  superUserTest(
    'staged deletion: a marked (even invalid) faixa does not block the save, then is dropped',
    async ({ page }) => {
      await page.goto(`/logistica/motoboy/${row(4)}`);
      await page.getByRole('tab', { name: 'Faixas de CEP' }).click();
      await expect(page.getByLabel('CEP Inicial 1')).toHaveValue('01000000');

      // Corrupt the row FIRST (schema-invalid CEP), then mark it for deletion —
      // validation must ignore rows that will be stripped on save. The trash
      // click is deliberately immediate: rendering the inline error must not
      // move the action out from under the pointer.
      await page.getByLabel('CEP Inicial 1').fill('1');
      await page.getByRole('button', { name: 'Excluir faixa 1' }).click();
      await expect(page.getByText('Será excluída')).toBeVisible();
      // Nothing committed yet — the doc still has both rows.
      expect(await intFreteFaixaCount(row(4))).toBe(2);

      await clickSave(page, 'Salvar alterações');
      await page.waitForURL(/\/logistica\/motoboy$/, { timeout: 15_000 });
      await expect.poll(() => intFreteFaixaCount(row(4)), { timeout: 15_000 }).toBe(1);
    },
  );

  test('invalid create from a non-first tab toasts and jumps back to Dados gerais', async ({
    page,
  }) => {
    await page.goto('/logistica/motoboy/novo');
    // Move away from the tab that holds the empty required fields.
    await page.getByRole('tab', { name: 'Horários de corte' }).click();
    await expect(page.getByRole('tab', { name: 'Horários de corte' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await clickSave(page, 'Criar');

    // Red toast names the erroring tab, the form jumps to it, and the
    // inline required-field error is visible there.
    await expect(page.getByText(/Corrija os campos inválidos na aba "Dados gerais"/)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole('tab', { name: /Dados gerais/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(/\/logistica\/motoboy\/novo$/);
  });

  test('duplicate weekday in horários de corte blocks the save with a visible message', async ({
    page,
  }) => {
    await page.goto(`/logistica/motoboy/${row(2)}`);
    await page.getByRole('tab', { name: 'Horários de corte' }).click();
    // The seeded schedule already has a segunda-feira row; the new row
    // defaults to segunda-feira → duplicate.
    await page.getByRole('button', { name: 'Adicionar horário' }).click();
    await clickSave(page, 'Salvar alterações');

    await expect(page.getByText('Dia da semana duplicado')).toBeVisible({ timeout: 10_000 });
    const horariosTab = page.getByRole('tab', { name: /Horários de corte/ });
    await expect(horariosTab.getByRole('img', { name: 'contém campos inválidos' })).toBeVisible();
    // Save blocked — still on the edit page.
    await expect(page).toHaveURL(new RegExp(`/logistica/motoboy/${row(2)}$`));

    await selectField(page, 'Dia da semana 2', 'Terça-feira');
    await expect(page.getByText('Dia da semana duplicado')).toBeHidden();
    await expect(horariosTab.getByRole('img', { name: 'contém campos inválidos' })).toHaveCount(0);
  });

  test('origin address: toggle on, CEP leads the form, fill and persist', async ({ page }) => {
    await page.goto(`/logistica/motoboy/${row(3)}`);
    await page.getByRole('tab', { name: 'Endereço de origem' }).click();

    // Off by default (origin = filial sede): the Switch is unchecked and the
    // address sub-fields are hidden. Mantine's Switch is a `role="switch"`
    // control whose <span> label isn't wired as an ARIA accessible name, so
    // scope to the active tab panel and grab its single switch by role.
    const toggle = page.getByRole('tabpanel').getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await expect(page.getByLabel('CEP', { exact: true })).toHaveCount(0);

    await toggle.click();

    // CEP is the first address field (schema order), ahead of Logradouro, and
    // Estado was seeded to SP by the field's defaultValue.
    const cep = page.getByLabel('CEP', { exact: true });
    const logradouro = page.getByLabel('Logradouro', { exact: true });
    await expect(cep).toBeVisible();
    await expect(logradouro).toBeVisible();
    const cepTop = await cep.boundingBox();
    const logrTop = await logradouro.boundingBox();
    expect(cepTop!.y).toBeLessThan(logrTop!.y);
    await expect(page.getByRole('combobox', { name: 'Estado (UF)', exact: true })).toHaveValue(
      'SP',
    );

    // Fill the required location fields (no ViaCEP lookup — keep it offline).
    await fillField(page, 'CEP', '01310100');
    await fillField(page, 'Logradouro', 'Av. Paulista');
    await fillField(page, 'Número', '1000');
    await fillField(page, 'Bairro', 'Bela Vista');
    await fillField(page, 'Cidade', 'São Paulo');

    await toggle.click();
    const discardDialog = page.getByRole('dialog', {
      name: 'Descartar dados de “Informar endereço de origem”?',
    });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(toggle).toBeChecked();
    await expect(cep).toHaveValue('01310-100');

    await clickSave(page, 'Salvar alterações');
    await page.waitForURL(/\/logistica\/motoboy$/, { timeout: 15_000 });

    const origem = async () =>
      (await getIntFreteByName(row(3)))?.enderecoDeOrigem as Record<string, unknown> | null;
    await expect.poll(async () => (await origem())?.cep, { timeout: 15_000 }).toBe('01310100');
    const data = await origem();
    expect(data?.logradouro).toBe('Av. Paulista');
    // Brazil seeded on toggle-on (hidden NFe country fields).
    expect(data?.cPais).toBe('1058');
    expect(data?.pais).toBe('Brasil');
  });

  test('saves the default drop-off agency of a carrier on a Melhor Envio account', async ({
    page,
  }) => {
    await page.route('**/api/freight/melhor-envio/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/servicos')) {
        return route.fulfill({
          json: { servicos: [{ id: 3, name: '.Package', company: { id: 2, name: 'Jadlog' } }] },
        });
      }
      if (pathname.endsWith('/agencias')) {
        return route.fulfill({
          json: {
            agencies: [
              { id: 11, name: 'Agência A' },
              { id: 12, name: 'Agência B', address: { address: 'Rua B', number: '2' } },
            ],
          },
        });
      }
      return route.fulfill({ json: { connected: false, me: null, balance: null } });
    });
    const nome = `${prefix}-me-001`;
    await page.goto(`/logistica/melhor-envios/${nome}`);
    await page.getByRole('tab', { name: 'Agências de postagem' }).click();
    await page.getByRole('button', { name: 'Adicionar agência' }).click();
    await expect(page.getByRole('textbox', { name: 'Cidade 1' })).toHaveValue('São Paulo');
    await selectField(page, 'Transportadora 1', 'Jadlog');
    await selectField(page, 'Agência 1', 'Agência B — Rua B, 2');
    await clickSave(page, 'Salvar alterações');
    await page.waitForURL(/\/logistica\/melhor-envios$/, { timeout: 15_000 });

    await expect
      .poll(async () => (await getIntFreteByName(nome))?.agenciasPadrao, { timeout: 15_000 })
      .toEqual([
        {
          companyId: 2,
          companyNome: 'Jadlog',
          agenciaId: 12,
          agenciaNome: 'Agência B — Rua B, 2',
          uf: 'SP',
          cidade: 'São Paulo',
        },
      ]);
  });

  superUserTest('deletes a motoboy through the typed-confirm modal', async ({ page }) => {
    await page.goto(`/logistica/motoboy/${row(1)}`);
    await confirmDelete(page);
    await page.waitForURL(/\/logistica\/motoboy$/, { timeout: 15_000 });
    await applyTextFilter(page, 'Nome', prefix);
    await expectRowHidden(page, row(1));
  });
});
