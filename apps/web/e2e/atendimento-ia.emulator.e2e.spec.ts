import { expect, test } from '@playwright/test';
import {
  cleanupConversas,
  e2ePrefix,
  fecharSugestaoIa,
  lerConversa,
  seedConversaLonga,
  seedConversas,
  seedSugestaoIa,
  type SeededChat,
} from './_helpers/seed-data';
import { warmRoutes } from './helpers/warmup';

/**
 * What a person does with a suggestion of the AI attendant, in a browser: the alert, the
 * queue, the edit, and entering before sending. The WhatsApp route is mocked; what it
 * writes is covered by `apps/whatsapp/lib/ia/processarTurno.firestore.test.ts`.
 */
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Authorization, Content-Type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

test.describe.serial('Atendente de IA — sugestão para uma pessoa', () => {
  const prefix = e2ePrefix('ia-sugestao');
  let chat: SeededChat;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    chat = await seedConversas(prefix);
    await warmRoutes(browser, ['/inicio', '/chat', `/chat/${chat.pendente.id}`]);
  });
  test.afterAll(async () => {
    await cleanupConversas(prefix);
  });

  test('a sugestão que chega não esconde a mensagem que ela responde', async ({ page }) => {
    const { id } = chat.vermelha;
    await seedConversaLonga(id, 'Tem no tamanho M?');
    await page.goto(`/chat/${id}`);
    const ultima = page.getByText('Tem no tamanho M?', { exact: true }).last();
    await expect(ultima).toBeInViewport();
    await seedSugestaoIa(id, 'Temos sim, no tamanho M.');
    await expect(page.getByRole('region', { name: 'Sugestão da IA' })).toBeVisible();
    await expect(ultima).toBeInViewport({ ratio: 1 });
  });

  test('avisa em qualquer página, e a pessoa edita, entra e envia', async ({ page }) => {
    const { id, nome } = chat.pendente;
    const pedidos: unknown[] = [];
    await page.route('**/api/whatsapp/ia/sugestao', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers });
        return;
      }
      pedidos.push(route.request().postDataJSON());
      await fecharSugestaoIa(id, `${id}-turno-ia`);
      await route.fulfill({ headers, contentType: 'application/json', body: '{"ok":true}' });
    });

    // On the queue first, so that its listener has its starting point before the news.
    await page.goto('/chat?tab=ia');
    await expect(page.getByRole('tab', { name: /^IA/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(nome)).toHaveCount(0);
    await expect(page.getByText('Nenhum cliente esperando uma pessoa.')).toBeVisible();

    const turnoId = await seedSugestaoIa(id, 'Temos sim, no tamanho M.');
    const alerta = page.getByRole('alert').filter({ hasText: nome });
    await expect(alerta).toContainText('Cliente esperando uma pessoa');
    await alerta.getByRole('link').click();

    const cartao = page.getByRole('region', { name: 'Sugestão da IA' });
    await expect(cartao).toContainText('Temos sim, no tamanho M.');
    await cartao.getByRole('button', { name: 'Editar' }).click();
    await cartao.getByLabel('Texto da sugestão').fill('Temos sim! Qual cor você prefere?');
    await cartao.getByRole('button', { name: 'Entrar e enviar' }).click();

    await expect(cartao).toHaveCount(0);
    expect(pedidos).toEqual([
      {
        acao: 'enviar',
        conversaId: id,
        turnoId,
        texto: 'Temos sim! Qual cor você prefere?',
        comImagem: false,
        mesmoAssim: false,
      },
    ]);
    // Entering through the rules, with the stamp that keeps the AI from answering alone.
    const conversa = await lerConversa(id);
    expect(conversa.estadoConversa).toBe(1);
    expect(conversa.iaPausadaEm).toEqual(expect.any(Number));
  });
});
