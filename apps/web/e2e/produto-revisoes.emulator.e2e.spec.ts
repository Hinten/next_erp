import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { getAuth } from 'firebase-admin/auth';
import { ensureTestUser, getApp, grantAllPerms } from '@delfrance/test-fixtures';
import type { Proposal } from '../lib/erp-mcp/console';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import { captureAuthenticatedState } from './global-setup';

test('keeps a blocked catalog change unapplied and returns the exact revision for corrections', async ({
  page,
}) => {
  const id = '664890a7-e69d-4060-990b-0b147860b501';
  const initial = {
    id,
    revision: 3,
    tool: 'propor_produto',
    status: 'draft',
    createdAt: 1,
    updatedAt: 2,
    input: { nome: 'Camisa Oxford' },
    preview: { antes: null, depois: { nome: 'Camisa Oxford' } },
    warnings: [],
    blocked: ['Confira o SKU'],
    confirmations: [],
    links: [],
  };
  const actions: unknown[] = [];
  // Exercise the browser-to-callable wire without granting the emulator user access to MCP.
  await page.route('**/erpMcpConsole', async (route) => {
    const request = route.request();
    const { data } = request.postDataJSON() as { data: { action: string; comment?: string } };
    if (data.action === 'review') actions.push(data);
    const proposal = actions.length
      ? { ...initial, status: 'changes', revision: 4, comment: 'Verifique o SKU do fornecedor.' }
      : initial;
    await route.fulfill({
      headers: {
        'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
        vary: 'Origin',
      },
      json: { result: data.action === 'list' ? { items: [proposal] } : proposal },
    });
  });
  await page.goto('/produtos/revisoes?id=' + id);
  await expect(page.getByText('Confira o SKU', { exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('button', { name: 'Aprovar versão 3' })).toBeDisabled();
  const comment = 'Verifique o SKU do fornecedor.';
  await page.getByRole('textbox', { name: 'Comentário' }).fill(comment);
  await page.getByRole('button', { name: 'Solicitar ajustes' }).click();
  expect(actions).toEqual([]);
  await page.getByRole('button', { name: 'Enviar comentário' }).click();
  await expect(page.getByRole('button', { name: 'Aprovar versão 4' })).toBeDisabled();
  expect(actions).toEqual([
    { action: 'review', decision: 'changes', id, revision: 3, confirmations: [], comment },
  ]);
});

test.describe('Guia do Mercado Livre', () => {
  // Approval requires a recent login. The run-wide session may already be several minutes old.
  test.use({
    storageState: async ({ browser, baseURL }, provide) => {
      readEmulatorAccessConfig();
      if (!baseURL) throw new Error('Missing Playwright baseURL');
      const email = 'e2e-user-review-' + randomUUID() + '@example.com';
      const password = randomUUID();
      const { uid } = await ensureTestUser(email, password);
      try {
        await grantAllPerms(email, { extraClaims: { grupoEconomico: 'seed' } });
        await provide(await captureAuthenticatedState(browser, baseURL, email, password));
      } finally {
        await getAuth(getApp()).deleteUser(uid);
      }
    },
  });

  test('uses a supplier photo to review a product, send its size chart and check a listing draft without publishing', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // Model the proposals the connected assistant would submit as each dependency becomes available.
    // Only the ERP client runs here, with real Firebase authentication and both write boundaries intercepted.
    const uploadId = randomUUID();
    const produtoId = randomUUID();
    const tabMediId = randomUUID();
    const operationId = randomUUID();
    const integracaoId = 'conta-ml';
    const product = { nome: 'Camisa de algodão', sku: 'CAM-01' };
    const chart = {
      nome: 'Guia de camisas',
      domain_id: 'MLB-SHIRTS',
      rows: [{ varianteUid: 'P', attributes: [{ id: 'LARGO', value_name: '58 cm' }] }],
    };
    const send = {
      operationId,
      integracaoId,
      tabMediId,
      chartIndex: 0,
      chart,
      reviewedSellerId: 7,
      reviewedBaseline: null,
    };
    const chartPreview = {
      tabMediId,
      integracaoId,
      chartIndex: 0,
      antes: null,
      depois: chart,
      uploadId,
      evidencias: [{ texto: 'Comprimento P confirmado na ficha do fornecedor' }],
    };
    const approved: string[] = [];
    const sent: unknown[] = [];
    const mlRequests: unknown[] = [];
    let staged = '';
    let current: Proposal | undefined;
    await page.route('**/erpMcpConsole', async (route) => {
      const request = route.request();
      const { data } = request.postDataJSON() as { data: Record<string, unknown> };
      let result: unknown;
      if (data.action === 'upload' && typeof data.base64 === 'string') {
        staged = data.base64;
        result = { uploadId };
      } else if (data.action === 'photo' && data.uploadId === uploadId) result = { base64: staged };
      else if (data.action === 'list') result = { items: current ? [current] : [] };
      else if (current && data.id === current.id) {
        if (data.action === 'review') {
          expect(data).toEqual({
            action: 'review',
            id: current.id,
            revision: 1,
            decision: 'approve',
            confirmations: current.confirmations,
          });
          approved.push(current.tool);
          const sending = current.id === operationId;
          current = {
            ...current,
            revision: 2,
            status: sending ? 'sending' : 'applied',
            ...(sending ? { send } : {}),
          };
        } else if (data.action === 'sent') {
          sent.push(data);
          current = { ...current, revision: 3, status: 'applied' };
        }
        result = current;
      }
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { result },
      });
    });
    await page.route('**/api/marketplace/mercado-livre/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      mlRequests.push({ path, body: request.postDataJSON() });
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: {
          operationId,
          chartIndex: 0,
          status: 'completed',
          tabelas: [{ ...chart, id: 'MLB123' }],
          updated: true,
          validationErrors: [],
        },
      });
    });
    await page.goto('/produtos/revisoes?upload=1');
    const modal = page.getByRole('dialog', { name: 'Enviar foto privada' });
    await expect(modal).toBeVisible({ timeout: 25_000 });
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const pen = canvas.getContext('2d')!;
      pen.fillStyle = 'white';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.fillStyle = 'black';
      pen.font = '20px sans-serif';
      pen.fillText('Comprimento P · 58 cm', 15, 55);
      return canvas.toDataURL('image/jpeg').split(',')[1]!;
    });
    await modal.locator('input[type=file]').setInputFiles({
      name: 'medidas.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(jpeg, 'base64'),
    });
    await modal.getByRole('button', { name: 'Enviar foto' }).click();
    await expect(modal.getByText(uploadId)).toBeVisible();
    expect(staged).toBe(jpeg);

    async function open(
      tool: string,
      id: string,
      preview: Proposal['preview'],
      confirmations: string[] = [],
      warnings: string[] = [],
    ) {
      current = {
        tool,
        id,
        preview,
        confirmations,
        warnings,
        status: 'review',
        revision: 1,
        createdAt: 1,
        updatedAt: 2,
        input: {},
        blocked: [],
        links: [],
      };
      await page.goto('/produtos/revisoes?id=' + id);
      await expect(page.getByRole('button', { name: 'Aprovar versão 1' })).toBeVisible({
        timeout: 15_000,
      });
    }
    async function approve() {
      for (const confirmation of current!.confirmations)
        await page.getByLabel(confirmation).check();
      await page.getByRole('button', { name: 'Aprovar versão 1' }).click();
      await page.getByRole('button', { name: 'Confirmar aprovação' }).click();
      await expect(page.getByText(/^Versão 2 · /)).toBeVisible();
    }
    await open('propor_produto', produtoId, { produtoId, antes: null, depois: product });
    await expect(page.getByText('CAM-01', { exact: true })).toBeVisible();
    await approve();
    await open('propor_tabela_medidas', tabMediId, chartPreview, [
      'Verifiquei cada medida com a fonte fornecida.',
    ]);
    await expect(page.getByRole('img', { name: 'Foto privada para conferência' })).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,' + jpeg,
    );
    await expect(page.getByText('58 cm', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Comprimento P confirmado na ficha do fornecedor', { exact: true }),
    ).toBeVisible();
    await approve();
    await open('preparar_envio_tabela_ml', operationId, chartPreview, [
      'Revisei todas as linhas e autorizo o envio desta guia ao Mercado Livre.',
    ]);
    await approve();
    await page.getByRole('button', { name: 'Enviar guia ao Mercado Livre' }).click();
    expect(mlRequests).toEqual([]);
    await page.getByRole('button', { name: 'Enviar agora' }).click();
    await expect(page.getByText(/^Versão 3 · /)).toBeVisible();
    expect(sent).toEqual([{ action: 'sent', id: operationId, revision: 2, status: 'applied' }]);
    await open(
      'propor_vinculo_tabela',
      randomUUID(),
      { produtoId, integracaoId, tabMediId, antes: null, depois: 'documents/tabMedi/' + tabMediId },
      ['A tabela vale para todo o produto, inclusive nas outras contas e canais.'],
    );
    await approve();
    await open(
      'propor_anuncio',
      randomUUID(),
      {
        produtoId,
        integracaoId,
        antes: null,
        depois: {
          title: 'Camisa de algodão tamanho P',
          category_id: 'MLB1234',
          listing_type_id: 'gold_special',
        },
        pendencias: [],
      },
      [],
      ['A aprovação salva no ERP. A publicação permanece manual.'],
    );
    await expect(page.getByText('Sem pendências nos campos verificados')).toBeVisible();
    await expect(
      page.getByText('A aprovação salva no ERP. A publicação permanece manual.'),
    ).toBeVisible();
    await approve();
    expect(approved).toEqual([
      'propor_produto',
      'propor_tabela_medidas',
      'preparar_envio_tabela_ml',
      'propor_vinculo_tabela',
      'propor_anuncio',
    ]);
    expect(mlRequests).toEqual([
      { path: '/api/marketplace/mercado-livre/size-charts/sync', body: send },
    ]);
  });

  test('requires separate approval and send, then points out the cell refused by Mercado Livre', async ({
    page,
  }) => {
    const id = '80912b01-cd98-4966-a3c0-28cb7918df49';
    const chart = {
      nome: 'Guia de calças',
      domain_id: 'MLB-PANTS',
      rows: [{ varianteUid: 'P', attributes: [{ id: 'LARGO', value_name: '58 cm' }] }],
    };
    const send = {
      operationId: randomUUID(),
      integracaoId: 'conta',
      tabMediId: 't1',
      chartIndex: 0,
      chart,
      reviewedSellerId: 7,
      reviewedBaseline: null,
    };
    const confirmation = 'Conferi as medidas com o fornecedor.';
    const initial = {
      id,
      revision: 1,
      tool: 'preparar_envio_tabela_ml',
      status: 'review',
      createdAt: 1,
      updatedAt: 2,
      input: { tabMediId: 't1', integracaoId: 'conta' },
      preview: {
        antes: null,
        depois: chart,
        integracaoId: 'conta',
        tabMediId: 't1',
        evidencias: [{ texto: 'Ficha técnica do fabricante' }],
      },
      warnings: [],
      blocked: [],
      confirmations: [confirmation],
      links: [],
    };
    const actions: unknown[] = [];
    const requests: unknown[] = [];
    let proposal: typeof initial & { send?: typeof send; comment?: string } = initial;
    await page.route('**/erpMcpConsole', async (route) => {
      const request = route.request();
      const { data } = request.postDataJSON() as { data: { action: string; comment?: string } };
      if (data.action === 'review') {
        actions.push(data);
        proposal = { ...initial, revision: 2, status: 'sending', send };
      }
      if (data.action === 'sent') {
        actions.push(data);
        proposal = { ...proposal, revision: 3, status: 'validation', comment: data.comment ?? '' };
      }
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { result: data.action === 'list' ? { items: [proposal] } : proposal },
      });
    });
    await page.route('**/api/marketplace/mercado-livre/size-charts/sync', async (route) => {
      const request = route.request();
      requests.push(request.postDataJSON());
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: {
          operationId: send.operationId,
          chartIndex: 0,
          status: 'validation',
          tabelas: [chart],
          updated: false,
          validationErrors: [
            {
              chartIndex: 0,
              rowIndex: 0,
              rowMainValue: null,
              attributeIds: ['LARGO'],
              message: 'Medida inválida',
              code: 'bad_value',
            },
          ],
        },
      });
    });
    await page.goto('/produtos/revisoes?id=' + id);
    await expect(page.getByText('58 cm', { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText('Ficha técnica do fabricante', { exact: true })).toBeVisible();
    const approve = page.getByRole('button', { name: 'Aprovar versão 1' });
    await expect(approve).toBeDisabled();
    await page.getByLabel(confirmation).check();
    await approve.click();
    await page.getByRole('button', { name: 'Confirmar aprovação' }).click();
    await page.getByRole('button', { name: 'Enviar guia ao Mercado Livre' }).click();
    expect(actions).toEqual([
      { action: 'review', decision: 'approve', id, revision: 1, confirmations: [confirmation] },
    ]);
    expect(requests).toEqual([]);
    await page.getByRole('button', { name: 'Enviar agora' }).click();
    const comment = 'Linha 1 · LARGO · Medida inválida';
    await expect(page.getByText('Confira as células recusadas')).toBeVisible();
    await expect(page.getByText(comment, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Abrir tabela de medidas' })).toHaveAttribute(
      'href',
      '/medidas/t1',
    );
    await expect(page.getByRole('button', { name: 'Enviar guia ao Mercado Livre' })).toHaveCount(0);
    expect(requests).toEqual([send]);
    expect(actions[1]).toEqual({ action: 'sent', id, revision: 2, status: 'validation', comment });
  });
});
