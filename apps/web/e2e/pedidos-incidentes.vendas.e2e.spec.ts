import { superUserTest } from './_helpers/super-user-test';
import { expect, test } from '@playwright/test';
import { db } from '@delfrance/test-fixtures';
import { cleanupPedidoFixtures, e2ePrefix, seedPedidoFixtures } from './_helpers/seed-data';
import { warmRoutes } from './helpers/warmup';

/**
 * E2E for the Incidentes tab: adding an incidente writes a doc to the
 * `pedidos/{id}/incidentes` subcollection through the pedido footer save.
 * Seeds a minimal pedido via the Admin SDK, then drives the UI.
 */
test.describe.serial('Pedidos e2e — Incidentes', () => {
  const prefix = e2ePrefix('pedinc');
  const pedidoId = `${prefix}-001`;
  const conta = prefix + '-me';
  let fixtures: Awaited<ReturnType<typeof seedPedidoFixtures>>;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    fixtures = await seedPedidoFixtures(prefix);
    const produtoId = fixtures.produtoPath.split('/')[1]!;

    await db()
      .collection('pedidos')
      .doc(pedidoId)
      .set({
        ehSaida: true,
        estado: 'iniciado',
        numero: pedidoId,
        integracaoPedidoOuterRef: `documents/${fixtures.integracaoPath}`,
        clientePedidoOuterRef: `documents/${fixtures.clientePath}`,
        operacaoPedidoOuterRef: `documents/${fixtures.operacaoPath}`,
        itens: {
          [produtoId]: [
            {
              produtoUid: produtoId,
              ordem: 1,
              sku: fixtures.produtoSku,
              nomeDeVenda: fixtures.produtoNome,
              precoDeVenda: 10,
              descontoUnitario: 0,
              quantidade: 1,
              custo: null,
            },
          ],
        },
        itensIds: [produtoId],
        descontoTotal: 0,
        valorCobrado: 10,
        timestamp: Date.now() * 1000,
      });

    await db()
      .collection('int_frete')
      .doc(conta)
      .set({
        nome: conta,
        tipo: 'melhorEnvios',
        ativo: true,
        filialIntegracaoFreteOuterRef: 'documents/filiais/' + prefix,
        dataCadastro: Date.now(),
      });
    await warmRoutes(browser, ['/pedidos']);
  });

  // Clear the subcollection before each attempt so a retry can't see a card left
  // by a prior attempt whose write persisted (which would duplicate the motivo).
  test.beforeEach(async () => {
    const inc = await db().collection('pedidos').doc(pedidoId).collection('incidentes').get();
    await Promise.all(inc.docs.map((d) => d.ref.delete()));
  });

  test.afterAll(async () => {
    const inc = await db().collection('pedidos').doc(pedidoId).collection('incidentes').get();
    await Promise.all(inc.docs.map((d) => d.ref.delete()));
    await db().collection('int_frete').doc(conta).delete();
    await cleanupPedidoFixtures(prefix);
  });

  test('adds an incidente and persists it to the subcollection', async ({ page }) => {
    const motivo = `${prefix}-motivo`;
    await page.goto(`/pedidos/${pedidoId}/editar`);
    await expect(page.getByRole('tab', { name: 'Principal' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('tab', { name: 'Incidentes' }).click();
    await page.getByRole('button', { name: 'Novo incidente' }).click();
    // Tipo defaults to "Devolução". The persistent panel must retain the draft
    // while another pedido tab is active, then the shared footer saves it.
    await page.getByRole('textbox', { name: 'Motivo', exact: true }).fill(motivo);
    await page.getByRole('tab', { name: 'Principal' }).click();
    await page.getByRole('tab', { name: /Incidentes/ }).click();
    await expect(page.getByRole('textbox', { name: 'Motivo', exact: true })).toHaveValue(motivo);
    await page.getByRole('button', { name: 'Salvar e continuar editando' }).click();

    // The new incidente card shows the motivo. The card text is a Mantine <Text>
    // (a <p>); the editing form's Motivo <textarea> echoes the same string, so a
    // bare getByText would match both and strict-fail. A `p` tag locator targets
    // only the card text and excludes the textarea, regardless of whether the
    // save form has closed yet.
    await expect(page.locator('p').filter({ hasText: motivo })).toBeVisible({
      timeout: 15_000,
    });

    // And the subcollection has the doc with tipo 'returns' (Devolução).
    await expect
      .poll(
        async () => {
          const snap = await db()
            .collection('pedidos')
            .doc(pedidoId)
            .collection('incidentes')
            .get();
          return snap.docs.map((d) => d.data().motivoDoIncidente as string);
        },
        { timeout: 15_000 },
      )
      .toContain(motivo);
  });

  superUserTest('records a resolução (tipo + despesa) on the incidente', async ({ page }) => {
    const motivo = `${prefix}-res`;
    await page.goto(`/pedidos/${pedidoId}/editar`);
    await expect(page.getByRole('tab', { name: 'Principal' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('tab', { name: 'Incidentes' }).click();
    await page.getByRole('button', { name: 'Novo incidente' }).click();
    await page.getByRole('textbox', { name: 'Motivo', exact: true }).fill(motivo);

    // Enable the resolução section, pick a Tipo and enter a Despesa. The
    // Incidentes tabpanel has a single switch, so select it by role within the
    // panel rather than by accessible name (Mantine's label wiring is unreliable).
    await page.getByRole('tabpanel').getByRole('switch').click();
    await page.getByRole('combobox', { name: 'Tipo de resolução', exact: true }).click();
    await page
      .getByRole('option', { name: 'Pagamento devolvido integralmente', exact: true })
      .click();
    await page.getByLabel('Despesa da resolução').fill('15');

    await page.getByRole('button', { name: 'Salvar e continuar editando' }).click();

    // The card shows the green resolução badge. Scope to the tabpanel: a closed
    // Mantine Select can leave option spans in a body-level portal, and the Select
    // input still holds the same label — both would strict-fail a bare getByText.
    await expect(
      page.getByRole('tabpanel').getByText('Pagamento devolvido integralmente', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // The persisted doc carries the resolução sub-object (tipo 3, valor 15).
    await expect
      .poll(
        async () => {
          const snap = await db()
            .collection('pedidos')
            .doc(pedidoId)
            .collection('incidentes')
            .get();
          const inc = snap.docs.map((d) => d.data()).find((d) => d.motivoDoIncidente === motivo);
          const res = inc?.resolucao as { tipo?: number; valor?: number } | undefined;
          return res ? { tipo: res.tipo, valor: res.valor } : null;
        },
        { timeout: 15_000 },
      )
      .toEqual({ tipo: 3, valor: 15 });
  });

  for (const op of ['codigo', 'devolucao', 'reenvio'] as const) {
    test(
      'quotes a partial incident shipment and restores it after reload — ' + op,
      async ({ page }) => {
        const pedido = db().collection('pedidos').doc(pedidoId);
        const inc = pedido.collection('incidentes').doc('frete');
        const original = (await pedido.get()).get('freteInicial');
        const codigo = op === 'codigo';
        const reverso = op !== 'reenvio';
        const titulo = codigo
          ? 'Código de devolução'
          : reverso
            ? 'Etiqueta de devolução'
            : 'Nova etiqueta de envio';
        let compras = 0;
        await inc.set({
          tipo: reverso ? 'returns' : 't',
          timestamp: Date.now() * 1000,
          resolucao: { tipo: reverso ? 2 : 1 },
        });
        // Stub the complete ME boundary, including the backend's Firestore echo.
        // No real carrier endpoint or wallet is used in this suite.
        await page.route('**/api/freight/melhor-envio/**', async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname.endsWith('/conta'))
            return route.fulfill({
              json: { connected: true, me: null, balance: { balance: 100 } },
            });
          if (url.pathname.endsWith('/agencias')) return route.fulfill({ json: { agencies: [] } });
          if (!url.pathname.endsWith('/incidente')) return route.abort();
          const body = route.request().postDataJSON();
          const cliente = {
            nome: 'Cliente',
            endereco: 'Rua A, 1',
            cidade: 'Porto Alegre',
            uf: 'RS',
            cep: '90123456',
          };
          const loja = { ...cliente, nome: 'Loja', endereco: 'Rua B, 2' };
          if (body.acao === 'preparar')
            return route.fulfill({
              json: {
                tipo: 'preparo',
                resumo: {
                  versao: 'v1',
                  remetente: reverso ? cliente : loja,
                  destinatario: reverso ? loja : cliente,
                  email: 'a@example.org',
                  telefone: '51999998888',
                  itens: [{ nome: 'Camisa', quantidade: 2, unitario: 25 }],
                  volumes: [{ height: 10, length: 20, width: 15, weight: 1 }],
                },
              },
            });
          if (body.acao === 'cotar')
            return route.fulfill({
              json: { tipo: 'cotacao', opcoes: [{ id: 1, name: 'PAC', price: 20 }] },
            });
          expect(body).toMatchObject({
            acao: 'comprar',
            operacao: op,
            confirmacao: op,
            pedidoId,
            incidenteId: 'frete',
            dados: { itens: [{ linha: 0, quantidade: 1 }] },
          });
          compras++;
          await inc.update({
            'resolucao.frete': {
              ehReverso: reverso,
              estado: 'aguardandoPostagem',
              operacaoIncidente: op,
              printLabelId: 'teste-me',
              codigoDevolucao: codigo ? 'RET-123' : null,
              codRastreio: 'RET-123',
            },
          });
          return route.fulfill({
            json: {
              tipo: 'situacao',
              id: 'teste-me',
              gerado: true,
              codigo: codigo ? 'RET-123' : null,
            },
          });
        });
        await page.goto('/pedidos/' + pedidoId + '/editar');
        await page.getByRole('tab', { name: /Incidentes/ }).click();
        if (reverso)
          await expect(page.getByRole('button', { name: 'Nova etiqueta de envio' })).toHaveCount(0);
        await page.getByRole('button', { name: titulo, exact: true }).click();
        await page.getByRole('combobox', { name: 'Integração de frete', exact: true }).click();
        await page.getByRole('option', { name: new RegExp(conta) }).click();
        await page.getByLabel('Quantidade de Camisa').fill('1');
        if (!reverso) await page.getByLabel(/Confirmo que este envio/).check();
        await page.getByRole('button', { name: 'Cotar frete' }).click();
        await page.getByRole('combobox', { name: 'Transportadora e serviço' }).click();
        await page.getByRole('option', { name: /PAC/ }).click();
        const comprar = page.getByRole('button', { name: /Comprar .*R\$/ });
        await expect(comprar).toBeDisabled();
        await page.getByLabel(reverso ? /Confirmo que o cliente/ : /Confirmo que a loja/).check();
        await comprar.click();
        await expect(page.getByText(/RET-123/)).toBeVisible();
        await page.reload();
        await page.getByRole('tab', { name: /Incidentes/ }).click();
        await expect(page.getByText(/RET-123/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Excluir', exact: true })).toBeDisabled();
        expect(compras).toBe(1);
        expect((await pedido.get()).get('freteInicial')).toEqual(original);
      },
    );
  }
});
