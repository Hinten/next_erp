import { expect, test } from '@playwright/test';
import { formatCPF } from '@delfrance/core/documents';
import {
  CHAT_ETIQUETA_RED,
  cleanupByNamePrefix,
  cleanupConversas,
  e2ePrefix,
  seedClientes,
  seedConversas,
  seedSearchMessages,
  validTestCpf,
  type SeededChat,
  type SeededSearchMessages,
} from './_helpers/seed-data';
import { warmRoutes } from './helpers/warmup';

/**
 * End-to-end coverage for the unified chat inbox list pane (PR-C2): tabs +
 * badge, the last-message preview on a tile, the etiqueta filter, opening a
 * conversa into the existing thread, and the `/whatsapp` → `/chat` redirect.
 *
 * Degraded-tolerant: the staging `chat` collection is shared, so assertions key
 * on the run-scoped conversa names (unique per run) and never on absolute
 * counts. The seeded conversas carry the freshest `ultima_modificacao`, so they
 * sit at the top of the "Todas" (ultima desc) list within its 200-doc window.
 */
test.describe.serial('Chat inbox — list pane', () => {
  const prefix = e2ePrefix('chat');
  const clientePrefix = `${prefix}-sem-conversas`;
  const clienteNome = `${clientePrefix}-001`;
  const clienteBuscaNome = `${clientePrefix} Açucena-002`;
  let seeded: SeededChat;
  let searchSeed: SeededSearchMessages;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    seeded = await seedConversas(prefix);
    // userCliente is null; no conversa references this run/worker-scoped cliente.
    await seedClientes(clientePrefix, 2, (i) =>
      i === 2 ? { nome: clienteBuscaNome, telefone: '5511987689123' } : {},
    );
    // Two token-bearing messages (old in BLUE, recent in RED) for global search.
    searchSeed = await seedSearchMessages(prefix, seeded);
    await warmRoutes(browser, ['/chat', '/chat/__aquecimento__', '/whatsapp']);
  });

  test.afterAll(async () => {
    await cleanupConversas(prefix);
    await cleanupByNamePrefix('clientes', clientePrefix);
  });

  test('renders the three tabs and lists seeded conversas on Todas', async ({ page }) => {
    await page.goto('/chat?tab=todas');

    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Atendimento/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Pendentes/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Todas/ })).toBeVisible();

    await expect(page.getByText(seeded.vermelha.nome)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(seeded.azul.nome)).toBeVisible();
  });

  test('a tile shows the seeded last-message preview', async ({ page }) => {
    await page.goto('/chat?tab=todas');
    await expect(page.getByText(seeded.vermelha.nome)).toBeVisible({ timeout: 20_000 });
    // The preview is fetched one-shot per tile (orderBy timestamp desc, limit 1).
    await expect(page.getByText(seeded.vermelha.previewText)).toBeVisible({ timeout: 20_000 });
  });

  test('finds a client by a name fragment, phone fragment, suffix and formatted CPF', async ({
    page,
  }) => {
    await page.goto('/chat?tab=todas');
    await page.getByRole('button', { name: 'Filtrar por cliente', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Filtrar por cliente' });
    const input = picker.getByRole('textbox', { name: 'Termo da busca', exact: true });
    const hit = picker.getByRole('button', { name: new RegExp(clienteBuscaNome) });
    await input.fill('cucena-002');
    await expect(hit).toBeVisible();
    await input.fill('876-89');
    await expect(hit).toBeVisible();
    await picker.getByRole('combobox', { name: 'Buscar por', exact: true }).click();
    await page.getByRole('option', { name: 'Telefone termina com', exact: true }).click();
    await input.fill('689-123');
    await expect(hit).toBeVisible();
    await picker.getByRole('combobox', { name: 'Buscar por', exact: true }).click();
    await page.getByRole('option', { name: 'CPF', exact: true }).click();
    const cpf = validTestCpf(2);
    await input.fill(formatCPF(cpf));
    await hit.click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('cliente') === `documents/clientes/${clientePrefix}-002`,
    );
    await expect(page).not.toHaveURL(new RegExp(cpf));
  });

  test('selecting a cliente without conversations clears the inbox and finishes loading', async ({
    page,
  }) => {
    await page.goto('/chat?tab=todas');
    for (const conversa of [seeded.vermelha, seeded.azul, seeded.pendente]) {
      await expect(page.getByText(conversa.nome)).toBeVisible({ timeout: 20_000 });
    }

    await page.getByRole('button', { name: 'Filtrar por cliente', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Filtrar por cliente' });
    await picker.getByPlaceholder('Nome ou telefone…').fill(clienteNome);
    await picker.getByRole('button', { name: `${clienteNome} sem telefone` }).click();
    await expect(picker).toHaveCount(0);
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('tab') === 'todas' &&
        url.searchParams.get('cliente') === `documents/clientes/${clienteNome}`,
    );

    // This message is only rendered after loading is false and every row is gone.
    await expect(page.getByText('Nenhuma conversa.', { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    for (const conversa of [seeded.vermelha, seeded.azul, seeded.pendente]) {
      await expect(page.getByText(conversa.nome)).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: 'Carregar mais' })).toHaveCount(0);
    // Next's screen-reader route announcer also has role="alert", outside main.
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);

    await page.getByRole('button', { name: 'Remover filtro de cliente' }).click();
    await expect(page).toHaveURL((url) => !url.searchParams.has('cliente'));
    await expect(page.getByText(seeded.vermelha.nome)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Nenhuma conversa.', { exact: true })).toHaveCount(0);
  });

  test('the Pendentes tab surfaces a badge and the pendente conversa', async ({ page }) => {
    await page.goto('/chat?tab=pendentes');
    await expect(page.getByText(seeded.pendente.nome)).toBeVisible({ timeout: 20_000 });
    // The seeded pendente makes the estadoConversa==0 count ≥ 1; the badge text
    // is a digit or "9+". Soft so a global-count edge never fails the suite.
    const pendentesTab = page.getByRole('tab', { name: /Pendentes/ });
    await expect.soft(pendentesTab.locator('text=/\\d|9\\+/')).toBeVisible({ timeout: 15_000 });
  });

  test('the etiqueta filter narrows the list to the tagged conversa', async ({ page }) => {
    await page.goto(`/chat?tab=todas&etiqueta=${CHAT_ETIQUETA_RED}`);
    await expect(page.getByText(seeded.vermelha.nome)).toBeVisible({ timeout: 20_000 });
    // The BLUE + untagged conversas must drop out of the filtered list.
    await expect(page.getByText(seeded.azul.nome)).toHaveCount(0);
    await expect(page.getByText(seeded.pendente.nome)).toHaveCount(0);
  });

  test('opening a conversa renders the existing thread', async ({ page }) => {
    await page.goto('/chat?tab=todas');
    await page.getByText(seeded.vermelha.nome).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${seeded.vermelha.id}`), { timeout: 15_000 });
    // The MensagemThread (unchanged in this PR) shows the seeded message.
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });
  });

  test('remembers inbox filters from the sidebar and through mobile thread navigation', async ({
    page,
  }) => {
    await page.goto('/chat?tab=todas');
    const red = page.getByRole('button', { name: `Etiqueta ${CHAT_ETIQUETA_RED}` });
    await red.click();
    await expect(red).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Buscar em todas as conversas' }).click();
    await expect(page.getByRole('textbox', { name: 'Buscar em todas as conversas' })).toBeVisible();

    const menu = page.getByRole('button', { name: 'Alternar menu', exact: true });
    await menu.click();
    await page.getByRole('link', { name: 'Início', exact: true }).click();
    await expect(page).toHaveURL(/\/inicio$/);
    await page.getByRole('link', { name: 'Atendimento', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Todas' })).toHaveAttribute('aria-selected', 'true');
    await expect(red).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('textbox', { name: 'Buscar em todas as conversas' })).toHaveCount(
      0,
    );

    await menu.click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText(seeded.vermelha.nome, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${seeded.vermelha.id}\\?.*etiqueta=`));
    await page.getByRole('link', { name: 'Voltar às conversas' }).click();
    await expect(page).toHaveURL(/\/chat\?tab=todas&etiqueta=/);
    await expect(red).toHaveAttribute('aria-pressed', 'true');
  });

  test('/whatsapp redirects into the unified inbox', async ({ page }) => {
    await page.goto('/whatsapp');
    await expect(page).toHaveURL(/\/chat(\?|$)/, { timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  });

  test('opening a conversa renders the thread messages', async ({ page }) => {
    await page.goto(`/chat/${seeded.vermelha.id}`);
    // The thread (PR-C3) renders the seeded inbound message as a bubble.
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });
  });

  test('entering the conversa reveals the composer and a typed reply renders optimistically', async ({
    page,
  }) => {
    await page.goto(`/chat/${seeded.vermelha.id}`);
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });

    // The seeded conversa has `usuarios: null` → the gate shows "Entrar na
    // conversa" on the first run, and joining reveals the full composer (the e2e
    // user holds all perms). This test runs in a `describe.serial` block, so on a
    // retry the operator may ALREADY have joined a prior attempt — then the button
    // is absent and the composer is shown directly. `count()` is a non-throwing
    // deterministic probe (unlike `isVisible()`, which needs the element to
    // exist): click the join button only when it is actually present.
    const entrar = page.getByRole('button', { name: 'Entrar na conversa' });
    if ((await entrar.count()) > 0) {
      await entrar.click();
    }

    const composer = page.getByPlaceholder(/Digite uma mensagem/);
    await expect(composer).toBeVisible({ timeout: 15_000 });

    const replyText = `${prefix}-reply-e2e`;
    await composer.fill(replyText);
    await page.getByLabel('Enviar', { exact: true }).click();

    // The optimistic bubble shows the reply immediately (client-side), before
    // any server round-trip; a delivery-status icon confirms it's an outbound.
    await expect(page.getByText(replyText).last()).toBeVisible({ timeout: 15_000 });
    // Degraded-tolerant: any of the outbound status icons may show depending on
    // whether the #529 sender trigger is deployed to staging (salva / enviando /
    // erro), so this is a soft check.
    await expect
      .soft(
        page
          .getByLabel('Salva')
          .or(page.getByLabel('Enviando'))
          .or(page.getByLabel('Erro no envio'))
          .first(),
      )
      .toBeVisible({ timeout: 15_000 });
  });

  test('search mode highlights matches and shows a counter', async ({ page }) => {
    await page.goto(`/chat/${seeded.vermelha.id}`);
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });

    // Toggle the in-thread search and query a substring of the seeded message.
    await page.getByLabel('Buscar na conversa').click();
    const searchInput = page.getByLabel('Buscar mensagens');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('ultima');

    // The matched substring is wrapped in a <mark>, and the counter shows ≥ 1/N.
    await expect(page.locator('mark').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/\d+\/\d+/).first()).toBeVisible();
  });

  test('the conversa actions menu opens with its gated items (PR-C4)', async ({ page }) => {
    await page.goto(`/chat/${seeded.vermelha.id}`);
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: 'Ações da conversa' }).click();
    await expect(page.getByRole('menuitem', { name: 'Renomear' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('menuitem', { name: 'Definir etiqueta' })).toBeVisible();
  });

  test('previews and submits an approved WhatsApp template from the header', async ({ page }) => {
    const modelo = {
      id: '1',
      nome: 'retomar',
      idioma: 'pt_BR',
      conteudo: 'Podemos continuar?',
      versao: 'v1',
    };
    let enviado: unknown;
    await page.route('**/api/whatsapp/templates?*', (route) =>
      route.fulfill({ json: { modelos: [modelo] } }),
    );
    await page.route('**/api/whatsapp/template-message', async (route) => {
      enviado = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true, enviado: true, messageId: 'mock-id' } });
    });
    await page.goto('/chat/' + seeded.vermelha.id);
    await page.getByRole('button', { name: 'Enviar modelo' }).click();
    await page.getByPlaceholder('Buscar por nome ou idioma').click();
    await page.getByText('retomar · pt_BR').click();
    const dialog = page.getByRole('dialog', { name: 'Enviar modelo' });
    await expect(dialog.getByText(modelo.conteudo)).toBeVisible();
    expect(enviado).toBeUndefined();
    await dialog.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(enviado).toMatchObject({
      conversaId: seeded.vermelha.id,
      modelo: { id: '1', nome: 'retomar', versao: 'v1' },
    });
  });

  // Cross-conversation search (PR-C5): the token hits BOTH seeded conversas;
  // clicking the OLD match opens the thread in target-window mode; "Voltar ao
  // presente" restores the live window. Runs BEFORE renomear (which mutates the
  // RED conversa's name — this test keys on message snippets, not names).
  test('global search finds the token across conversas and jumps into target mode', async ({
    page,
  }) => {
    await page.goto('/chat');

    // Enter global search mode from the list-pane header, then query the token.
    await page.getByRole('button', { name: 'Buscar em todas as conversas' }).click();
    const input = page.getByRole('textbox', { name: 'Buscar em todas as conversas' });
    await expect(input).toBeVisible({ timeout: 15_000 });
    await input.fill(searchSeed.token);

    // Both conversas surface as grouped results (recent RED first, old BLUE next).
    await expect(page.getByText(/mensagem recente com/).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/mensagem antiga com/).first()).toBeVisible({ timeout: 20_000 });

    // Click the OLD match → the BLUE thread opens in TARGET mode (?msg=&ts=).
    await page
      .getByText(/mensagem antiga com/)
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/chat/${searchSeed.oldConversaId}\\?.*msg=`), {
      timeout: 15_000,
    });

    // The target message is visible and "Voltar ao presente" is offered.
    await expect(page.getByText(/mensagem antiga com/).last()).toBeVisible({ timeout: 20_000 });
    const voltar = page.getByRole('button', { name: 'Voltar ao presente' });
    await expect(voltar).toBeVisible({ timeout: 15_000 });

    // Returning to the present clears the target and hides the button.
    await voltar.click();
    await expect(voltar).toHaveCount(0, { timeout: 10_000 });
    await expect(page).not.toHaveURL(/msg=/);
  });

  // Runs LAST (serial): it renames the RED conversa, so later name-keyed
  // assertions must not follow. The new name keeps the run prefix, so
  // `cleanupConversas` (which sweeps by the `nome` prefix range) still reaps it.
  // The target name folds in `testInfo.retry` so a retry picks a name the
  // conversa doesn't already carry — otherwise the "Renomear" submit stays
  // disabled (new === current) and the retry can't proceed.
  test('renomear round-trip updates the conversa header (PR-C4)', async ({ page }, testInfo) => {
    const novoNome = `${prefix}-renomeada-r${testInfo.retry}`;
    await page.goto(`/chat/${seeded.vermelha.id}`);
    await expect(page.getByText(seeded.vermelha.previewText).last()).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: 'Ações da conversa' }).click();
    await page.getByRole('menuitem', { name: 'Renomear' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await dialog.getByLabel('Novo nome').fill(novoNome);
    await dialog.getByRole('button', { name: 'Renomear' }).click();

    // The live doc snapshot re-renders the new name — in BOTH the thread
    // header <Title> and the side panel (PR-C4), so the role query matches two
    // headings; assert on the first (strict mode would reject the bare query).
    await expect(page.getByRole('heading', { name: novoNome }).first()).toBeVisible({
      timeout: 20_000,
    });
  });
});
