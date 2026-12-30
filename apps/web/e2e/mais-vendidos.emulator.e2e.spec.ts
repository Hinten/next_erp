import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { deleteApp, initializeApp, type FirebaseApp, type FirebaseError } from 'firebase/app';
import {
  connectAuthEmulator,
  initializeAuth,
  inMemoryPersistence,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  initializeFirestore,
  memoryLocalCache,
  terminate,
  type Firestore,
} from 'firebase/firestore';
import { documentId, execute, field } from 'firebase/firestore/pipelines';
import { getAuth } from 'firebase-admin/auth';
import { db, ensureTestUser, getApp, grantAllPerms } from '@delfrance/test-fixtures';
import { loadTopProductsReport as loadOnServer } from '@delfrance/data/admin/relatorios';
import {
  EFEITO_PROBLEMA_ANUNCIO,
  ESTADO_PEDIDO,
  FILETYPE,
  INTEGRACAO_TIPO,
  type PipelineOps,
} from '@delfrance/schemas';
import {
  buildTopProductsPipeline,
  hydrateTopProductsRows,
  loadTopProductsReport,
  topProductsDateRange,
  type TopProductsFilters,
} from '../lib/reports/topProducts';
import {
  cleanupProblemasAnuncio,
  e2ePrefix,
  escreverProblemaAnuncioReal,
} from './_helpers/seed-data';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';

// The Admin SDK's own expression functions, resolved from its manifest: this app
// declares no server Firestore dependency.
const requireAdmin = createRequire(createRequire(import.meta.url).resolve('firebase-admin/app'));
const adminOps = requireAdmin('@google-cloud/firestore/pipelines') as PipelineOps;

// The real client query and the screen consume the same isolated orders. These
// assertions cover array expansion, aggregation and document-source projections
// together; mocking a pipeline stage would not establish this query's support.
test.describe.serial('Best-selling products — complete quantities and persistent cache', () => {
  const prefix = e2ePrefix('top-products');
  const accountId = prefix + '-account';
  const accountName = prefix + '-channel';
  const parentId = prefix + '-shirt';
  const smallId = prefix + '-shirt-small';
  const largeId = prefix + '-shirt-large';
  const kitId = prefix + '-kit';
  const invalidKitId = prefix + '-invalid-kit';
  const otherId = prefix + '-other';
  const missingId = prefix + '-deleted';
  const orderId = prefix + '-order';
  const photoId = prefix + '-photo';
  const photoUrl = 'https://example.com/' + photoId + '.jpg';
  const paths: string[] = [];
  const apps: FirebaseApp[] = [];
  const clients: Firestore[] = [];
  let clientDb: Firestore;
  let anonymousDb: Firestore;
  let authUid: string | undefined;
  let filters: TopProductsFilters;

  const item = (quantidade: number) => ({ quantidade });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    // Validate every destination before the first Admin fixture can write.
    const config = readEmulatorAccessConfig();
    const range = topProductsDateRange('2026-01-10', '2026-01-11');
    if (!range) throw new RangeError('Invalid report fixture dates.');
    filters = {
      ...range,
      estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
      accountIds: [accountId],
      ehSaida: true,
    };
    const write = (collection: string, id: string, data: Record<string, unknown>) => {
      paths.push(collection + '/' + id);
      return db().collection(collection).doc(id).set(data);
    };
    await Promise.all([
      write('integracao', accountId, {
        nome: accountName,
        tipo: INTEGRACAO_TIPO.balcao,
        ativo: false,
      }),
      write('produtos', parentId, {
        nome: prefix + '-Shirt',
        sku: 'SHIRT',
        fotos: [{ arquivoOuterRef: 'documents/arquivos/' + photoId }],
        paiId: null,
        ehKit: false,
      }),
      write('produtos', smallId, {
        nome: prefix + '-Small',
        sku: 'SHIRT-S',
        paiId: parentId,
        ehKit: false,
      }),
      write('produtos', largeId, {
        nome: prefix + '-Large',
        sku: 'SHIRT-L',
        paiId: parentId,
        ehKit: false,
      }),
      write('produtos', kitId, {
        nome: prefix + '-Kit',
        paiId: null,
        ehKit: true,
        ehKitVirtual: true,
        componentesKit: {
          [smallId]: { quantidade: 3, limitarEstoque: false },
          [largeId]: { quantidade: 2 },
        },
      }),
      write('produtos', invalidKitId, {
        ehKit: true,
        componentesKit: { [otherId]: { quantidade: 1.5 } },
      }),
      write('arquivos', photoId, {
        url: photoUrl,
        filename: 'shirt.jpg',
        filetype: FILETYPE.image,
      }),
      write('produtos', otherId, {
        nome: prefix + '-Other',
        sku: 'OTHER',
        paiId: null,
        ehKit: false,
      }),
    ]);
    const order = {
      nome: prefix,
      ehSaida: true,
      estado: ESTADO_PEDIDO.pago,
      timestamp: range.startUs + 12 * 3_600_000_000,
      integracaoPedidoOuterRef: 'documents/integracao/' + accountId,
    };
    await Promise.all([
      write('pedidos', prefix + '-prior', {
        ...order,
        timestamp: new Date(2025, 0, 10, 12).getTime() * 1000,
        itens: { [smallId]: [item(6)] },
      }),
      write('pedidos', orderId, {
        ...order,
        itens: {
          [kitId]: [item(2)],
          [invalidKitId]: [item(2)],
          [smallId]: [item(1)],
          [otherId]: [item(11.5)],
          [missingId]: [item(0.5)],
        },
      }),
      write('pedidos', prefix + '-bare', {
        ...order,
        estado: ESTADO_PEDIDO.finalizado,
        timestamp: range.startUs / 1000,
        integracaoPedidoOuterRef: 'integracao/' + accountId,
        itens: { [largeId]: [item(1)] },
      }),
      write('pedidos', prefix + '-cancelled', {
        ...order,
        estado: ESTADO_PEDIDO.cancelado,
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-inbound', {
        ...order,
        ehSaida: false,
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-other-account', {
        ...order,
        integracaoPedidoOuterRef: 'documents/integracao/another-account',
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-outside', {
        ...order,
        timestamp: range.endExclusiveUs,
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-legacy-outside', {
        ...order,
        timestamp: range.endExclusiveUs / 1000,
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-before', {
        ...order,
        timestamp: range.startUs - 1,
        itens: { [otherId]: [item(100)] },
      }),
      write('pedidos', prefix + '-legacy-before', {
        ...order,
        timestamp: range.startUs / 1000 - 1,
        itens: { [otherId]: [item(100)] },
      }),
    ]);
    const email = prefix + '@example.com';
    const password = randomUUID();
    const user = await ensureTestUser(email, password);
    authUid = user.uid;
    await grantAllPerms(email);
    for (const anonymous of [false, true]) {
      const app = initializeApp(
        { projectId: config.projectId, apiKey: config.apiKey },
        prefix + (anonymous ? '-anonymous' : '-authenticated'),
      );
      apps.push(app);
      const auth = initializeAuth(app, { persistence: inMemoryPersistence });
      connectAuthEmulator(auth, 'http://' + config.authHost + ':9099', { disableWarnings: true });
      const instance = initializeFirestore(app, { localCache: memoryLocalCache() }, 'default');
      clients.push(instance);
      connectFirestoreEmulator(instance, config.firestoreHost, 8080);
      if (anonymous) anonymousDb = instance;
      else {
        clientDb = instance;
        await signInWithEmailAndPassword(auth, email, password);
      }
    }
  });

  test.afterAll(async () => {
    try {
      await Promise.all(clients.map((client) => terminate(client)));
    } finally {
      try {
        await Promise.all(apps.map((app) => deleteApp(app)));
      } finally {
        try {
          await Promise.all(paths.map((path) => db().doc(path).delete()));
        } finally {
          if (authUid) await getAuth(getApp()).deleteUser(authUid);
        }
      }
    }
  });

  test('aggregates mixed timestamp units and reference encodings before ranking component parents', async () => {
    const report = await loadTopProductsReport(clientDb, filters);
    expect(report.totalQuantidade).toBe(24);
    expect(report.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([
      [parentId, 12],
      [otherId, 11.5],
      [missingId, 0.5],
    ]);
    expect(report.rows[0]?.variations).toEqual([
      { produtoId: smallId, quantidade: 7 },
      { produtoId: largeId, quantidade: 5 },
    ]);
    expect(report.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'missing-product', produtoId: missingId }),
        expect.objectContaining({ kind: 'invalid-kit', produtoId: invalidKitId }),
      ]),
    );
    // The catalog MCP answers from this server reader: same orders, same report.
    // The rows come back in the order of the aggregate, so only that order is free.
    const server = await loadOnServer(db(), adminOps, filters);
    const byMessage = (
      a: { kind: string; message: string },
      b: { kind: string; message: string },
    ) => (a.kind + a.message).localeCompare(b.kind + b.message);
    expect({ ...server, diagnostics: [...server.diagnostics].sort(byMessage) }).toEqual({
      ...report,
      diagnostics: [...report.diagnostics].sort(byMessage),
    });
    // Hydration uses the production documents/select builder for display fields
    // and the arquivo URL, independently of the structural kit projections above.
    const hydrated = await hydrateTopProductsRows(clientDb, report.rows);
    expect(hydrated[0]).toMatchObject({
      produtoId: parentId,
      nome: prefix + '-Shirt',
      sku: 'SHIRT',
      quantidade: 12,
      photoUrl,
      variations: [
        { produtoId: smallId, nome: prefix + '-Small', sku: 'SHIRT-S', quantidade: 7 },
        { produtoId: largeId, nome: prefix + '-Large', sku: 'SHIRT-L', quantidade: 5 },
      ],
    });
  });

  test('excludes legacy millisecond timestamps below a sub-millisecond start boundary', async () => {
    const report = await loadTopProductsReport(clientDb, {
      ...filters,
      startUs: filters.startUs + 1,
    });
    expect(report.totalQuantidade).toBe(23);
    expect(report.rows.map((row) => [row.produtoId, row.quantidade])).toEqual([
      [otherId, 11.5],
      [parentId, 11],
      [missingId, 0.5],
    ]);
  });

  test('denies the identical aggregate to an unauthenticated client', async () => {
    await expect(execute(buildTopProductsPipeline(anonymousDb, filters))).rejects.toMatchObject({
      code: 'permission-denied',
    } satisfies Partial<FirebaseError>);
  });

  test('denies structural, display and photo document projections to an unauthenticated client', async () => {
    for (const [collection, id, fields] of [
      ['produtos', kitId, ['paiId', 'ehKit', 'componentesKit']],
      ['produtos', parentId, ['nome', 'sku', 'fotos', 'variacoesUid']],
      ['arquivos', photoId, ['url']],
    ] as const) {
      await expect(
        execute(
          anonymousDb
            .pipeline()
            .documents([collection + '/' + id])
            .select(documentId(field('__name__')).as('rowId'), ...fields),
        ),
      ).rejects.toMatchObject({ code: 'permission-denied' } satisfies Partial<FirebaseError>);
    }
  });

  async function selectReport(page: Page) {
    await page.getByLabel('Data inicial', { exact: true }).fill('2026-01-10');
    await page.getByLabel('Data final', { exact: true }).fill('2026-01-11');
    await page.getByRole('combobox', { name: 'Canais de venda', exact: true }).click();
    await page.getByRole('option', { name: new RegExp(accountName) }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Gerar relatório', exact: true }).click();
  }

  test('ranks catalog parents by account and compares units with last year', async ({ page }) => {
    await page.goto('/produtos');
    await page.getByRole('button', { name: 'Mais vendidos', exact: true }).click();
    await page.getByLabel('Data inicial', { exact: true }).fill('2026-01-10');
    await page.getByLabel('Data final', { exact: true }).fill('2026-01-11');
    await page.getByRole('combobox', { name: 'Contas de venda' }).click();
    await page.getByRole('option', { name: new RegExp(accountName) }).click();
    await page.keyboard.press('Escape');
    await page.getByText('Comparar anos', { exact: true }).click();
    await page.getByRole('button', { name: 'Aplicar', exact: true }).click();
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(prefix + '-Shirt');
    await expect(rows.first().getByRole('cell', { name: '12', exact: true })).toBeVisible();
    await expect(rows.first()).toContainText('+100%');
    await expect(rows.last()).toContainText('Sem base');
    await db()
      .collection('pedidos')
      .doc(prefix + '-prior')
      .update({ itens: { [smallId]: [item(3)] } });
    await page.reload();
    await expect(rows.first()).toContainText('+100%');
    await page.getByRole('button', { name: 'Atualizar vendas' }).click();
    await expect(rows.first()).toContainText('+300%');
    const search = page.getByRole('textbox', { name: 'Buscar', exact: true });
    await search.fill(prefix + '-Other');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Sem base');
    await search.clear();
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: 'Mais vendidos', exact: true }).click();
    await page.getByText('Mesmo período do ano passado', { exact: true }).click();
    await page.getByRole('button', { name: 'Aplicar', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Ano anterior' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Limpar filtros' }).click();
    await expect(page.getByRole('columnheader', { name: /Vendidos/ })).toHaveCount(0);
  });

  test('with the listing problem filter, keeps its own order and only the products in both', async ({
    page,
  }) => {
    const problems: string[] = [];
    try {
      // Oldest problem on the best seller: the problem order alone would list it last.
      for (const [i, produtoId] of [parentId, invalidKitId, otherId].entries()) {
        problems.push(
          await escreverProblemaAnuncioReal(prefix, {
            anuncioId: String(9200 + i),
            sku: produtoId,
            efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
            codigo: 'cod',
            produtoId,
          }),
        );
      }
      const sales = JSON.stringify({
        start: '2026-01-10',
        end: '2026-01-11',
        mode: 'periodo',
        accounts: [accountId],
      });
      const url = (filters: Record<string, string>) =>
        '/produtos?' + new URLSearchParams(filters).toString();
      const rows = page.locator('tbody tr').filter({ hasText: prefix });

      await page.goto(url({ maisVendidos: 'eq:' + sales, problemas: 'eq:principais' }));
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText(prefix + '-Shirt');
      await expect(rows.last()).toContainText(prefix + '-Other');
      await expect(page.getByRole('columnheader', { name: /Vendidos/ })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Problema' })).toBeVisible();

      await page.getByRole('button', { name: /Remover filtro Mais vendidos/ }).click();
      await expect(rows.first()).toContainText(prefix + '-Other');
    } finally {
      await cleanupProblemasAnuncio(problems);
    }
  });

  test('keeps quantities across reloads until explicitly refreshed', async ({ page }) => {
    await page.goto('/relatorios/mais-vendidos');
    await expect(
      page.getByRole('heading', { name: 'Produtos mais vendidos', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('table', { name: 'Produtos mais vendidos' })).toHaveCount(0);
    await selectReport(page);
    const shirt = () => page.getByTestId('top-product-' + parentId);
    await expect(shirt()).toHaveAttribute('data-quantity', '12');
    await expect(page.getByText(prefix + '-Small', { exact: true })).toBeVisible();
    await db()
      .collection('pedidos')
      .doc(orderId)
      .update({
        itens: {
          [kitId]: [item(2)],
          [invalidKitId]: [item(2)],
          [smallId]: [item(4)],
          [otherId]: [item(11.5)],
          [missingId]: [item(0.5)],
        },
      });
    // A new JS context must retrieve the persistent report, rather than merely
    // reuse an in-memory TanStack value or rerun the aggregate over new orders.
    await page.reload();
    await selectReport(page);
    await expect(shirt()).toHaveAttribute('data-quantity', '12');
    await page.getByRole('button', { name: 'Atualizar dados', exact: true }).click();
    await expect(shirt()).toHaveAttribute('data-quantity', '15');
  });
});
