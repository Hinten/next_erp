import { expect, test, type Page } from '@playwright/test';
import { PERM } from '@delfrance/auth';
import {
  ACCESS_ACTION,
  ACCESS_CALLABLE,
  TIPO_COMANDO_ACESSO,
  cargoSchema,
  usuarioSchema,
} from '@delfrance/schemas';
import {
  createAccessTestActor,
  cleanupAccessTestActor,
  db,
  type AccessTestActor,
} from '@delfrance/test-fixtures';
import { submitAccessOperation } from './_helpers/access-operations';
import {
  deleteAuthUserByEmail,
  deleteCargoById,
  deleteUsuarioDoc,
  getUserPermissionsClaim,
} from './_helpers/admin-cleanup';
import { getRunId, workerIndex } from './_helpers/run-id';
import { e2ePrefix } from './_helpers/seed-data';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';
import {
  activeFilterChip,
  applySelectFilter,
  applyTextFilter,
  clearColumnFilter,
  expectRowHidden,
  expectRowVisible,
} from './helpers/table-view';

const LIST_PAGE_SIZE = 50;
const LIST_AUDIT_DATES = {
  timestamp: Date.UTC(2025, 0, 14, 12, 34),
  ultimaModificacao: Date.UTC(2025, 0, 16, 16, 45),
};

function listNames(prefix: string): string[] {
  return Array.from(
    { length: LIST_PAGE_SIZE + 1 },
    (_, index) => `${prefix}-${String(index + 1).padStart(2, '0')}`,
  );
}

async function withListFixtures(
  fixtures: ReadonlyArray<{
    collection: 'cargos' | 'usuarios';
    data: { nome: string };
    id?: string;
  }>,
  run: () => Promise<void>,
): Promise<void> {
  const firestore = db();
  const seed = firestore.batch();
  const refs = fixtures.map(({ collection, data, id }) => {
    const ref = firestore.collection(collection).doc(id ?? data.nome);
    seed.set(ref, data);
    return ref;
  });
  try {
    await seed.commit();
    await run();
  } finally {
    const cleanup = firestore.batch();
    refs.forEach((ref) => cleanup.delete(ref));
    await cleanup.commit();
  }
}

async function filterAndLoadSecondPage(page: Page, prefix: string, first: string, last: string) {
  await applyTextFilter(page, 'Nome', prefix);
  await expect(page).toHaveURL((url) => url.searchParams.get('nome') === `contains:${prefix}`);
  await expectRowVisible(page, first);
  const rows = page.getByRole('table').locator('tbody').getByRole('row');
  await expect(rows).toHaveCount(LIST_PAGE_SIZE);
  await expectRowHidden(page, last);
  await page.getByRole('button', { name: 'Carregar mais', exact: true }).click();
  await expectRowVisible(page, last);
  await expect(rows).toHaveCount(LIST_PAGE_SIZE + 1);
}

async function expectListCell(page: Page, rowName: string, columnLabel: string, value: string) {
  const header = page.getByRole('columnheader').filter({
    has: page.getByText(columnLabel, { exact: true }),
  });
  const columnIndex = await header.evaluate((cell) => (cell as HTMLTableCellElement).cellIndex);
  const row = page.getByRole('row').filter({
    has: page.getByRole('link', { name: rowName, exact: true }),
  });
  await expect(row.getByRole('cell').nth(columnIndex)).toHaveText(value);
}

async function expectAuditDates(page: Page, dated: string, undated: string) {
  const dates = await page.evaluate(({ timestamp, ultimaModificacao }) => {
    const formatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    return { created: formatter.format(timestamp), modified: formatter.format(ultimaModificacao) };
  }, LIST_AUDIT_DATES);
  await expectListCell(page, dated, 'Data de cadastro', dates.created);
  await expectListCell(page, dated, 'Última modificação', dates.modified);
  await expectListCell(page, undated, 'Data de cadastro', '—');
  await expectListCell(page, undated, 'Última modificação', '—');
}

/**
 * Budget for a gate that waits on a `lerAcesso` read after a navigation (the
 * editor's form mounts only once that read resolves), instead of the 5 s expect
 * default. The Functions emulator hands each worker ONE request at a time, so a
 * read that overlaps another `lerAcesso` call cold-starts a worker that loads
 * the whole `apps/functions` bundle: ~3 s with this spec alone, past 5 s while
 * the whole emulator project shares the machine (measured locally). Reopening a
 * cargo after a save overlaps — the editor reads the cargo while the remembered
 * operation panel reads the operation. The other gates make one read but wait
 * on the same callable, so they share the budget. The pool never retires an
 * idle worker, so only a job's first overlap pays the cold start (why a retry
 * always passed). 30 s is the emulator's own worker-start ceiling. Like the
 * 120 s completion waits it is a ceiling, and the ceilings do not add up: a run
 * that slow fails on the 180 s test timeout instead. Production gen2 serves
 * concurrent requests on one instance; this is emulator timing only.
 */
const LER_ACESSO_TIMEOUT = 30_000;

/**
 * Coordinated access changes end to end on the Firebase Emulator Suite: the
 * browser calls the real `comandarAcesso` / `criarUsuarioAcesso` callables, which
 * `firebase.e2e.json` serves from THIS branch's `apps/functions` source, over the
 * Auth and Enterprise Firestore emulators. Each worker owns an ephemeral actor
 * with both source authorization and claims.
 *
 * `onAccessOperationCreated` fires here, but `enqueueAccessOperation` returns
 * early under FIRESTORE_EMULATOR_HOST, so nothing dispatches the worker. The test
 * runner delivers each accepted operation to the real worker core instead
 * (`completeAccessTestOperation`, Admin SDK on the same emulators); task
 * dispatch/retry transport is covered in the Functions suite. Only `ACCESS_BUSY`
 * is retried, and on these per-job emulators it can only mean a reservation an
 * earlier attempt leaked, so `waitForAccessTestTurn` fails at once and names it.
 * No authorization guard or production handler is bypassed.
 *
 * ⚠️ This lane does NOT test the CORS allow-list. The Functions emulator sets
 * `FIREBASE_DEBUG_FEATURES.enableCors`, under which firebase-functions turns any
 * non-empty `cors` list into "reflect every origin" (the suite passes served from
 * :3001 too). `adminOrigins()` matters here only by adding `http://localhost:3000`
 * under FUNCTIONS_EMULATOR, which keeps the list non-empty: an empty one stays
 * CORS-off even under the emulator, and every submit would die in the preflight.
 * The production allow-list is `accessApi.test.ts`'s.
 */
test.describe.serial('Configuracoes — cargo + usuario CRUD', () => {
  test.setTimeout(180_000);
  test.use({ storageState: { cookies: [], origins: [] } });

  const runId = getRunId();
  // Names carry the standard worker-scoped `e2e-<runId>-` prefix (#712). The
  // emulators live for the whole job, so a retry's cargo/usuario shares them with
  // the attempt it replaces; the prefix keeps the two apart.
  const prefix = e2ePrefix('cfg');
  const cargoNome = `${prefix}-cargo`;
  const userNome = `${prefix}-user`;
  // `e2e-user-` is what `sweepStaleE2EUsers` matches on — keep that shape.
  // ⚠️ Worker-scoped for the same reason `e2ePrefix` is: this group is
  // `describe.serial`, so a retry runs in a FRESH worker while the previous
  // one is still draining `afterAll`. Run-scoped only, the retry's create hits
  // `EMAIL_EXISTS`, or the late `deleteAuthUserByEmail` deletes the account the
  // retry is about to assert claims on. The Auth email is a separate axis that
  // does NOT go through `e2ePrefix`.
  const userEmail = `e2e-user-${runId}-w${workerIndex()}@delfrance.test`;
  const userPassword = 'E2EpasswordTest!1';
  let actor: AccessTestActor;
  test.beforeAll(async () => {
    readEmulatorAccessConfig();
    actor = await createAccessTestActor(
      `e2e-user-${runId}-access-w${workerIndex()}@delfrance.test`,
      userPassword,
    );
  });
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(actor.email);
    await page.getByLabel('Senha').fill(userPassword);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.waitForURL('**/inicio');
  });

  // bits we'll grant to the cargo: cliente.read | cliente.write
  const initialBits = PERM.cliente.read | PERM.cliente.write;
  // after edit: + cliente.delete
  const editedBits = initialBits | PERM.cliente.delete;

  let cargoId = '';
  let userUid = '';

  test.afterAll(async () => {
    if (actor) await cleanupAccessTestActor(actor);
    if (userUid) {
      await deleteUsuarioDoc(userUid).catch(() => {});
    }
    await deleteAuthUserByEmail(userEmail).catch(() => {});
    if (cargoId) {
      await deleteCargoById(cargoId).catch(() => {});
    }
  });

  test('cria cargo via /configuracoes/cargos/novo', async ({ page }) => {
    await page.goto('/configuracoes/cargos/novo');
    await expect(page.getByRole('heading', { name: 'Novo cargo' })).toBeVisible();

    await page.getByLabel('Nome').fill(cargoNome);

    // PermissionEditor renders one Card per domain. Scope by card text.
    const clientesCard = page.locator('.mantine-Card-root').filter({ hasText: 'Clientes' }).first();
    await clientesCard.getByLabel('Ler').check();
    await clientesCard.getByLabel('Editar').check();

    const receipt = await submitAccessOperation(page, actor, 'Criar', {
      callable: ACCESS_CALLABLE.comandar,
      data: { tipo: TIPO_COMANDO_ACESSO.editar, action: ACCESS_ACTION.createCargo, targetId: null },
    });
    cargoId = receipt.targetId;

    await expect(page.getByText('Atualização concluída', { exact: true })).toBeVisible({
      timeout: 120_000,
    });
    await page.getByRole('link', { name: 'Abrir registro' }).click();

    // Opens the detail page; URL ends with the new doc id. `/cargos/novo`
    // ALSO matches a naive `/cargos/[^/]+$` pattern, and waitForURL resolves
    // immediately when the current URL already matches — so exclude the create
    // route explicitly, or `cargoId` silently captures the string "novo".
    await page.waitForURL(
      (url) =>
        /^\/configuracoes\/cargos\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/novo'),
    );
    const segments = page.url().split('/');
    cargoId = segments[segments.length - 1] ?? '';
    expect(cargoId).not.toBe('');

    // The detail page carries the static entity heading (see the file header on
    // the collapsed `/editar` routes), and the persisted bits come back as
    // ticked checkboxes — which also proves the doc round-tripped Firestore.
    await expect(page.getByRole('heading', { name: 'Cargo' })).toBeVisible();
    await expect(page.getByLabel('Nome')).toHaveValue(cargoNome, { timeout: LER_ACESSO_TIMEOUT });
    await expect(clientesCard.getByLabel('Ler')).toBeChecked();
    await expect(clientesCard.getByLabel('Editar')).toBeChecked();
  });

  test('edita cargo: adiciona cliente.delete', async ({ page }) => {
    expect(cargoId).not.toBe('');
    await page.goto(`/configuracoes/cargos/${cargoId}`);
    await expect(page.getByRole('heading', { name: 'Cargo' })).toBeVisible();
    // The form only mounts once the versioned editor request resolves (a Skeleton renders
    // until then), so gate on the loaded name before touching a checkbox.
    await expect(page.getByLabel('Nome')).toHaveValue(cargoNome, { timeout: LER_ACESSO_TIMEOUT });

    // Scope to the card: an unscoped `Excluir` would also match the red delete
    // button this page renders for callers holding configuracoes.write.
    const clientesCard = page.locator('.mantine-Card-root').filter({ hasText: 'Clientes' }).first();
    await clientesCard.getByLabel('Excluir').check();

    await submitAccessOperation(page, actor, /Salvar/i, {
      callable: ACCESS_CALLABLE.comandar,
      data: {
        tipo: TIPO_COMANDO_ACESSO.editar,
        action: ACCESS_ACTION.updateCargo,
        targetId: cargoId,
      },
    });
    // Completion means the server finished applying the claims, not just accepted the command.
    await expect(page.getByText('Atualização concluída', { exact: true })).toBeVisible({
      timeout: 120_000,
    });

    // Re-open the record to assert the new bit actually persisted.
    await page.goto(`/configuracoes/cargos/${cargoId}`);
    await expect(page.getByLabel('Nome')).toHaveValue(cargoNome, { timeout: LER_ACESSO_TIMEOUT });
    await expect(clientesCard.getByLabel('Excluir')).toBeChecked();
  });

  test('cria usuario pelo callable + claim agregada', async ({ page }) => {
    expect(cargoId).not.toBe('');
    await page.goto('/configuracoes/usuarios/novo');
    await expect(page.getByRole('heading', { name: 'Novo usuário' })).toBeVisible();

    await page.getByLabel('Nome').fill(userNome);
    await page.getByLabel('E-mail').fill(userEmail);
    await page.getByLabel('Senha provisória').fill(userPassword);
    await page.getByLabel('Colaborador interno', { exact: true }).check();

    // Mantine MultiSelect: click the field, pick the option by visible text.
    // Scope to the combobox role, not a bare getByLabel — the open dropdown's
    // listbox carries the same accessible name, which trips strict mode (the
    // same trap documented in produto-variacoes.cadastros.e2e.spec.ts).
    await page.getByRole('combobox', { name: 'Cargos' }).click();
    await page.getByRole('option', { name: cargoNome }).click();
    await page.keyboard.press('Escape');

    const receipt = await submitAccessOperation(page, actor, 'Criar usuário', {
      callable: ACCESS_CALLABLE.criarUsuario,
      data: { email: userEmail },
    });
    userUid = receipt.targetId;
    expect(userUid).not.toBe('');

    await expect(page.getByText('Atualização concluída', { exact: true })).toBeVisible({
      timeout: 120_000,
    });
    await page.getByRole('link', { name: 'Abrir registro' }).click();
    await page.waitForURL(`/configuracoes/usuarios/${userUid}`);

    // Admin SDK: claim.permissions must be the aggregated bitmask.
    const perms = await getUserPermissionsClaim(userEmail);
    expect(perms).toBe(editedBits.toString());
  });

  test('editar cargo atualiza automaticamente as claims do usuário atribuído', async ({ page }) => {
    await page.goto(`/configuracoes/cargos/${cargoId}`);
    await expect(page.getByLabel('Nome')).toHaveValue(cargoNome, { timeout: LER_ACESSO_TIMEOUT });
    const card = page.locator('.mantine-Card-root').filter({ hasText: 'Clientes' }).first();
    await card.getByLabel('Editar').uncheck();
    await card.getByLabel('Excluir').uncheck();
    await submitAccessOperation(page, actor, /Salvar/i, {
      callable: ACCESS_CALLABLE.comandar,
      data: {
        tipo: TIPO_COMANDO_ACESSO.editar,
        action: ACCESS_ACTION.updateCargo,
        targetId: cargoId,
      },
    });
    await expect(page.getByText('Atualização concluída', { exact: true })).toBeVisible({
      timeout: 120_000,
    });
    expect(await getUserPermissionsClaim(userEmail)).toBe(PERM.cliente.read.toString());
  });

  test('edita usuario pelo callable e zera os bits ao remover o cargo', async ({ page }) => {
    expect(userUid).not.toBe('');
    await page.goto(`/configuracoes/usuarios/${userUid}`);
    await expect(page.getByRole('heading', { name: 'Usuário' })).toBeVisible();
    await expect(page.getByLabel('Nome')).toHaveValue(userNome, { timeout: LER_ACESSO_TIMEOUT });

    // Deselect the cargo by toggling its option back off in the dropdown —
    // Mantine's MultiSelect treats a click on an already-selected option as a
    // removal (`onOptionSubmit` filters it out of the value). The Pill's own
    // remove button is an internal detail; #20 flagged relying on its
    // aria-label as a flake risk.
    await page.getByRole('combobox', { name: 'Cargos' }).click();
    await page.getByRole('option', { name: cargoNome }).click();
    await page.keyboard.press('Escape');

    await submitAccessOperation(page, actor, /Salvar/i, {
      callable: ACCESS_CALLABLE.comandar,
      data: {
        tipo: TIPO_COMANDO_ACESSO.editar,
        action: ACCESS_ACTION.updateUser,
        targetId: userUid,
      },
    });

    // Completion means the server finished applying the claims, not just accepted the command.
    await expect(page.getByText('Atualização concluída', { exact: true })).toBeVisible({
      timeout: 120_000,
    });

    const perms = await getUserPermissionsClaim(userEmail);
    expect(perms).toBe('0');
  });

  test('filtra e carrega mais cargos, mostra as datas e abre o registro pelo nome', async ({
    page,
  }) => {
    const listPrefix = e2ePrefix('cfg-list-cargos');
    const names = listNames(listPrefix);
    const first = names[0]!;
    const last = names[LIST_PAGE_SIZE]!;
    const roles = names.map((nome, index) => ({
      collection: 'cargos' as const,
      data: cargoSchema.parse({
        nome,
        descricao: null,
        permissoes: initialBits.toString(),
        ...(index === 0 ? LIST_AUDIT_DATES : {}),
      }),
    }));

    await withListFixtures(roles, async () => {
      await page.goto('/configuracoes/cargos');
      await filterAndLoadSecondPage(page, listPrefix, first, last);
      await expectAuditDates(page, first, last);
      await expectListCell(page, first, 'Permissões', '2 permissões');
      await page.getByRole('link', { name: last, exact: true }).click();
      await expect(page).toHaveURL(`/configuracoes/cargos/${last}`);
      await expect(page.getByLabel('Nome')).toHaveValue(last, { timeout: LER_ACESSO_TIMEOUT });
    });
  });

  test('filtra usuários por cargo e histórico de colaborador, com paginação e datas', async ({
    page,
  }) => {
    const listPrefix = e2ePrefix('cfg-list-usuarios');
    const names = listNames(listPrefix);
    const current = names[0]!;
    const former = names[1]!;
    const never = names[2]!;
    const last = names[LIST_PAGE_SIZE]!;
    const roleId = `${listPrefix}-cargo-id`;
    const role = cargoSchema.parse({ nome: `${listPrefix}-cargo-nome`, descricao: null });
    const otherUser = e2ePrefix('cfg-other-usuario');
    const users = [...names, otherUser].map((nome, index) => ({
      collection: 'usuarios' as const,
      data: usuarioSchema.parse({
        nome,
        cargos: index === 0 || nome === otherUser ? [roleId] : [],
        colaborador: index === 0,
        jaFoiColaborador: index < 2,
        ...(index === 0 ? LIST_AUDIT_DATES : {}),
      }),
    }));

    await withListFixtures(
      [{ collection: 'cargos', data: role, id: roleId }, ...users],
      async () => {
        await page.goto('/configuracoes/usuarios');
        await filterAndLoadSecondPage(page, listPrefix, current, last);
        await expectAuditDates(page, current, last);
        await expectListCell(page, current, 'Colaborador', 'Sim');
        await expectListCell(page, current, 'Já foi colaborador', 'Sim');
        await expectListCell(page, former, 'Colaborador', 'Não');
        await expectListCell(page, former, 'Já foi colaborador', 'Sim');
        await expectListCell(page, never, 'Já foi colaborador', 'Não');

        await applySelectFilter(page, 'Colaborador', 'Sim');
        await expect(page).toHaveURL((url) => url.searchParams.get('colaborador') === 'eq:true');
        await expectRowVisible(page, current);
        await expectRowHidden(page, former);
        await expectRowHidden(page, never);
        await applySelectFilter(page, 'Colaborador', 'Não');
        await expect(page).toHaveURL((url) => url.searchParams.get('colaborador') === 'eq:false');
        await expectRowVisible(page, former);
        await expectRowVisible(page, never);
        await expectRowHidden(page, current);
        await clearColumnFilter(page, 'Colaborador');

        await applySelectFilter(page, 'Já foi colaborador', 'Sim');
        await expect(page).toHaveURL(
          (url) => url.searchParams.get('jaFoiColaborador') === 'eq:true',
        );
        await expectRowVisible(page, current);
        await expectRowVisible(page, former);
        await expectRowHidden(page, never);
        await applySelectFilter(page, 'Já foi colaborador', 'Não');
        await expectRowVisible(page, never);
        await expectRowHidden(page, current);
        await expectRowHidden(page, former);
        await clearColumnFilter(page, 'Já foi colaborador');

        await applySelectFilter(page, 'Cargos', role.nome);
        await expect(page).toHaveURL(
          (url) =>
            url.searchParams.get('nome') === `contains:${listPrefix}` &&
            url.searchParams.get('cargos') === `array-contains:${roleId}`,
        );
        await page.reload();
        await expect(activeFilterChip(page, `Nome contém "${listPrefix}"`)).toBeVisible();
        await expect(activeFilterChip(page, `Cargos: ${role.nome}`)).toBeVisible();
        await expectRowVisible(page, current);
        await expectRowHidden(page, former);
        await expectRowHidden(page, never);
        await expectRowHidden(page, otherUser);
        await expectListCell(page, current, 'Cargos', role.nome);
        await page.getByRole('link', { name: current, exact: true }).click();
        await expect(page).toHaveURL(`/configuracoes/usuarios/${current}`);
        await expect(page.getByLabel('Nome')).toHaveValue(current, { timeout: LER_ACESSO_TIMEOUT });
      },
    );
  });
});
