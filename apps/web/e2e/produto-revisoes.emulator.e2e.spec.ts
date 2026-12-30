import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { cleanupAccessTestActor, createAccessTestActor } from '@delfrance/test-fixtures';
import { mlUptinPreview, UPTIN_CONFIRMATION } from '@delfrance/schemas/mercado-livre';
import type { Proposal } from '../lib/erp-mcp/console';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import { captureAuthenticatedState } from './global-setup';

// Only superusers see the review screens. Sending to Mercado Livre also requires a
// recent login, and the run-wide session may already be several minutes old.
test.use({
  storageState: async ({ browser, baseURL }, provide) => {
    readEmulatorAccessConfig();
    if (!baseURL) throw new Error('Missing Playwright baseURL');
    const email = 'e2e-user-review-' + randomUUID() + '@example.com';
    const password = randomUUID();
    const actor = await createAccessTestActor(email, password);
    try {
      await provide(await captureAuthenticatedState(browser, baseURL, email, password));
    } finally {
      await cleanupAccessTestActor(actor);
    }
  },
});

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
  // Exercise the browser-to-callable wire. The MCP functions themselves never run here.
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

test('approves every change to one product at once, after taking one part out', async ({
  page,
}) => {
  const id = randomUUID();
  const antes = { nome: 'Camisa Oxford', sku: 'OXF-01', extraData: { marca: 'Marca A' } };
  const confirmation = 'Preços: confirmo o aumento acima de 20%.';
  let row: Proposal = {
    id,
    revision: 1,
    tool: 'propor_edicao_produto',
    status: 'review',
    createdAt: 1,
    updatedAt: 2,
    input: {
      produtoId: 'oxford',
      alteracoes: { nome: 'Camisa Oxford slim' },
      videos: { remover: [0] },
      precos: [{ listaId: 'varejo', regra: {} }],
    },
    preview: {
      produtoId: 'oxford',
      antes,
      depois: { ...antes, nome: 'Camisa Oxford slim' },
      variacoes: [],
      videos: { antes: [{ nome: 'giro.mp4' }], depois: [], removidos: [0], novos: [] },
      precos: [
        {
          listaId: 'varejo',
          nomeLista: 'Varejo',
          alteracoes: [
            { produtoId: 'oxford', nome: 'Camisa Oxford', precoAtual: 50, precoNovo: 65 },
          ],
        },
      ],
    },
    warnings: [],
    blocked: [],
    confirmations: [confirmation],
    links: [],
    juncao: {
      propostas: [
        { id: randomUUID(), tool: 'propor_alteracao_produto' },
        { id: randomUUID(), tool: 'propor_precos' },
      ],
      decisoes: [],
    },
  };
  const actions: unknown[] = [];
  // Exercise the browser-to-callable wire. The MCP functions themselves never run here.
  await page.route('**/erpMcpConsole', async (route) => {
    const request = route.request();
    const { data } = request.postDataJSON() as { data: Record<string, unknown> };
    if (data.action === 'edit') {
      actions.push(data);
      const { videos: _videos, ...preview } = row.preview;
      row = { ...row, revision: 2, input: data.input as Proposal['input'], preview };
    } else if (data.action === 'review') {
      actions.push(data);
      row = { ...row, revision: 3, status: 'applied' };
    }
    await route.fulfill({
      headers: {
        'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
        vary: 'Origin',
      },
      json: { result: data.action === 'list' ? { items: [row] } : row },
    });
  });
  await page.goto('/produtos/revisoes?id=' + id);
  const parts = page.getByRole('table', { name: 'O que muda' });
  await expect(parts.getByRole('row')).toHaveCount(3, { timeout: 25_000 });
  await expect(parts.getByText('1 arquivo excluído')).toBeVisible();
  await expect(page.getByText('Propostas juntadas (2)')).toBeVisible();

  await page.getByRole('button', { name: 'Tirar da proposta: Vídeos' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Gerar nova prévia' }).click();
  await expect(parts.getByRole('row')).toHaveCount(2);

  const approve = page.getByRole('button', { name: 'Aprovar versão 2' });
  await expect(approve).toBeDisabled();
  await page.getByLabel(confirmation).check();
  await approve.click();
  await page.getByRole('button', { name: 'Confirmar aprovação' }).click();
  await expect(page.getByText(/^Versão 3 · /)).toBeVisible();
  expect(actions).toEqual([
    {
      action: 'edit',
      id,
      revision: 1,
      input: {
        produtoId: 'oxford',
        alteracoes: { nome: 'Camisa Oxford slim' },
        precos: [{ listaId: 'varejo', regra: {} }],
      },
    },
    { action: 'review', decision: 'approve', id, revision: 2, confirmations: [confirmation] },
  ]);
});

test.describe('Revisões do Mercado Livre', () => {
  // The ERP never calls the MCP tools on behalf of the reviewer. Model the result
  // of avaliar_migracao_uptin and the subsequent preparar_migracao_uptin proposal.
  function uptinProposal(bloqueios: string[] = []): Proposal {
    const id = randomUUID();
    const target = { integracaoId: 'conta-ml', produtoId: 'camisa', linkDocId: 'anuncio-legado' };
    const uptin = mlUptinPreview.parse({
      ...target,
      itemId: 'MLB900001',
      sellerId: 70001,
      estado: bloqueios.length ? 'bloqueado' : 'elegivel',
      status: 'active',
      variacoes: [
        { id: '101', produtoId: 'camisa-p', linkDocId: 'link-p', sku: 'CAM-01-P' },
        { id: '102', produtoId: 'camisa-m', linkDocId: 'link-m', sku: 'CAM-01-M' },
      ],
      bloqueios,
      versao: 'ab'.repeat(32),
    });
    const motivo = 'Separar os tamanhos da camisa em anúncios individuais.';
    return {
      id,
      revision: 1,
      tool: 'preparar_migracao_uptin',
      input: { ...target, motivo },
      preview: { uptin, conta: 'Loja de roupas', motivo },
      status: bloqueios.length ? 'draft' : 'review',
      createdAt: 1,
      updatedAt: 2,
      confirmations: bloqueios.length ? [] : [UPTIN_CONFIRMATION],
      ...(bloqueios.length ? {} : { send: { uptin, attempt: id } }),
      warnings: [],
      blocked: bloqueios,
      links: ['/produtos/camisa'],
    };
  }

  test('shows the UPtin diagnosis and blocks a listing with missing ERP variation links', async ({
    page,
  }) => {
    const reason = 'O anúncio não possui todas as variações vinculadas no ERP.';
    const row = uptinProposal([reason]);
    const writes: string[] = [];
    await page.route('**/api/marketplace/mercado-livre/**', async (route) => {
      writes.push(new URL(route.request().url()).pathname);
      await route.abort();
    });
    await page.route('**/erpMcpConsole', async (route) => {
      const request = route.request();
      const { data } = request.postDataJSON() as { data: { action: string } };
      if (data.action !== 'get' && data.action !== 'list') writes.push(data.action);
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { result: data.action === 'list' ? { items: [row] } : row },
      });
    });
    await page.goto('/produtos/revisoes?id=' + row.id);
    await expect(page.getByText('Aprovação bloqueada')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText(reason, { exact: true })).toBeVisible();
    await expect(page.getByText('Prévia · Bloqueado', { exact: true })).toBeVisible();
    await expect(page.getByLabel(UPTIN_CONFIRMATION)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Aprovar e migrar para UPtin' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Iniciar migração UPtin' })).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('starts the reviewed UPtin listing once and matches the new item IDs to the original variations after reconciliation', async ({
    page,
  }) => {
    let row = uptinProposal();
    const { id } = row;
    const { integracaoId, produtoId, linkDocId } = row.input;
    const send = { uptin: row.preview.uptin, attempt: id };
    // A report need not preserve the order in which the variations were reviewed.
    const destinos = [
      { id: '102', itemId: 'MLB900003' },
      { id: '101', itemId: 'MLB900002' },
    ];
    let completed = false;
    const approvals: unknown[] = [];
    const dispatches: unknown[] = [];
    const receipts: unknown[] = [];
    await page.route('**/erpMcpConsole', async (route) => {
      const request = route.request();
      const { data } = request.postDataJSON() as { data: Record<string, unknown> };
      if (data.action === 'review') {
        approvals.push(data);
        row = { ...row, status: 'sending', revision: 2, updatedAt: Date.now(), send };
      } else if (data.action === 'sent') {
        receipts.push(data);
        // The server reads the migration journal, also used by consultar_migracao_uptin.
        // A successful HTTP start never means the replacement links already exist.
        row = {
          ...row,
          status: completed ? 'applied' : 'unconfirmed',
          revision: row.revision + 1,
          send: { ...send, consumed: true },
          preview: {
            ...row.preview,
            situacao: completed
              ? 'Migração concluída e vínculos conferidos no ERP.'
              : 'O Mercado Livre recebeu a solicitação. Aguardando os novos anúncios.',
            destinos: completed ? destinos : [],
          },
        };
      }
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { result: data.action === 'list' ? { items: [row] } : row },
      });
    });
    await page.route('**/api/marketplace/mercado-livre/**', async (route) => {
      const request = route.request();
      dispatches.push({
        path: new URL(request.url()).pathname,
        method: request.method(),
        authenticated: Boolean(request.headers().authorization?.startsWith('Bearer ')),
        body: request.postDataJSON(),
      });
      await route.fulfill({
        status: 202,
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { estado: 'iniciada' },
      });
    });

    await page.goto('/produtos/revisoes?id=' + id);
    const approve = page.getByRole('button', { name: 'Aprovar e migrar para UPtin' });
    const start = page.getByRole('button', { name: 'Iniciar migração UPtin' });
    const refresh = page.getByRole('button', { name: 'Consultar recibo da migração' });
    await expect(approve).toBeVisible({ timeout: 25_000 });
    await expect(approve).toBeDisabled();
    await expect(start).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Anúncio MLB900001' })).toBeVisible();
    await expect(page.getByText('Prévia · Elegível', { exact: true })).toBeVisible();
    await expect(page.getByText('Loja de roupas · Vendedor 70001', { exact: true })).toBeVisible();
    const small = page.getByRole('row').filter({ hasText: 'CAM-01-P' });
    const medium = page.getByRole('row').filter({ hasText: 'CAM-01-M' });
    await expect(small).toContainText('101');
    await expect(medium).toContainText('102');
    await page.getByLabel(UPTIN_CONFIRMATION).check();
    await approve.click();
    expect(approvals).toEqual([]);
    await page.getByRole('button', { name: 'Confirmar aprovação' }).click();
    await expect(start).toBeEnabled();
    expect(approvals).toEqual([
      {
        action: 'review',
        decision: 'approve',
        id,
        revision: 1,
        confirmations: [UPTIN_CONFIRMATION],
      },
    ]);
    await start.click();
    await expect(
      page.getByRole('dialog').getByText('MLB900001 · Loja de roupas · Vendedor 70001'),
    ).toBeVisible();
    expect(dispatches).toEqual([]);
    await page.getByRole('button', { name: 'Confirmar migração' }).click();
    await expect(page.getByText(/^Versão 3 · /)).toBeVisible();
    await expect(refresh).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(page.getByText('Migração concluída', { exact: true })).toHaveCount(0);
    expect(dispatches).toEqual([
      {
        path: '/api/marketplace/mercado-livre/migrar-anuncio',
        method: 'POST',
        authenticated: true,
        body: { integracaoId, produtoId, linkDocId, acao: 'iniciar', mcp: { id, revision: 2 } },
      },
    ]);
    // A fresh page must recover the receipt without ever offering to start again.
    await page.reload();
    await expect(refresh).toBeVisible({ timeout: 15_000 });
    await expect(start).toHaveCount(0);
    completed = true;
    await refresh.click();
    await expect(page.getByText('Migração concluída', { exact: true })).toBeVisible();
    await expect(small.getByText('MLB900002', { exact: true })).toBeVisible();
    await expect(medium.getByText('MLB900003', { exact: true })).toBeVisible();
    expect(receipts).toEqual([
      expect.objectContaining({ action: 'sent', id, revision: 2, status: 'unconfirmed' }),
      expect.objectContaining({ action: 'sent', id, revision: 3, status: 'unconfirmed' }),
    ]);
    expect(dispatches).toHaveLength(1);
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
    // Reading the column names is not a write, so it stays out of `mlRequests`.
    await page.route('**/api/marketplace/mercado-livre/size-charts/specs', async (route) => {
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await route.request().headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: {},
      });
    });
    await page.goto('/produtos/revisoes?upload=1');
    const modal = page.getByRole('dialog', { name: 'Enviar fotos privadas' });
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
    // A product proposal opens in the product editor, so the SKU is an input's value.
    await expect(page.getByRole('textbox', { name: /^SKU/ })).toHaveValue('CAM-01');
    // The produto exists only after the approval, so its page is offered only then.
    const openProduct = page.getByRole('link', { name: 'Abrir produto' });
    await expect(openProduct).toHaveCount(0);
    await approve();
    await expect(openProduct.first()).toHaveAttribute('href', `/produtos/${produtoId}/editar`);
    await open('propor_tabela_medidas', tabMediId, chartPreview, [
      'Verifiquei cada medida com a fonte fornecida.',
    ]);
    await expect(page.getByRole('img', { name: 'Foto privada para conferência' })).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,' + jpeg,
    );
    await page.getByRole('button', { name: 'Ampliar foto 1' }).click();
    const viewer = page.getByTestId('foto-viewer');
    await expect(viewer.getByRole('img', { name: 'Foto 1' })).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,' + jpeg,
    );
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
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
      attributes: [{ id: 'GENDER', value_id: '1', value_name: 'Feminino' }],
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
    await page.route('**/api/marketplace/mercado-livre/size-charts/specs', async (route) => {
      const request = route.request();
      const { attributes } = request.postDataJSON() as { attributes?: unknown };
      const gender = {
        component: 'COMBO',
        attributes: [{ id: 'GENDER', name: 'Gênero', tags: ['grid_template_required'] }],
      };
      const grid = {
        component: 'GRID',
        components: [
          {
            component: 'TEXT_INPUT',
            label: 'Comprimento',
            attributes: [{ id: 'LARGO', name: 'Comprimento' }],
          },
        ],
      };
      await route.fulfill({
        headers: {
          'access-control-allow-origin': (await request.headerValue('origin')) ?? '*',
          vary: 'Origin',
        },
        json: { input: { groups: [{ components: [attributes ? grid : gender] }] } },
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
    await expect(page.getByRole('columnheader', { name: 'Comprimento' })).toBeVisible();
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
    // The refused code stays beside the column's name, so the message can be followed.
    await expect(page.getByRole('columnheader', { name: 'Comprimento LARGO' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Abrir tabela de medidas' })).toHaveAttribute(
      'href',
      '/medidas/t1',
    );
    await expect(page.getByRole('button', { name: 'Enviar guia ao Mercado Livre' })).toHaveCount(0);
    expect(requests).toEqual([send]);
    expect(actions[1]).toEqual({ action: 'sent', id, revision: 2, status: 'validation', comment });
  });
});
