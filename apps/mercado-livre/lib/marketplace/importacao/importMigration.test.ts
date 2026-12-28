import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  UPTIN_DESTINATION_TAG,
  UPTIN_PENDING_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { INTEGRACAO_TIPO, toOuterRef } from '@delfrance/schemas';
import { UPTIN_CONFIRMATION } from '@delfrance/schemas/mercado-livre';
import { readMlPreflight } from '../anuncios/mcpPreflight';
import { chartHarness } from '../size-charts/testing/chartHarness';
import { expectedUptin, UptinApprovalError } from './mcpUptin';
import {
  handleUptinMigration,
  readUptinPreview,
  startUptinMigration,
  type UptinMigrationDeps,
  UPTIN_CHECK_DELAY_SECONDS,
} from './importMigration';

type Data = Record<string, unknown>;

/** What production ML answers for a listing it has not migrated (measured 2026-12-21). */
const notMigrated = () =>
  new MercadoLivreHttpError('Mercado Livre 400', 400, {
    cause: [],
    message: 'The item variations are not migrated yet.',
    error: 'bad_request',
    status: 400,
  });

class Db {
  docs = new Map<string, Data>();
  failCommit = false;
  private queue: Promise<unknown> = Promise.resolve();

  collection(path: string) {
    return {
      doc: (id: string) => this.ref(`${path}/${id}`),
      ...this.query(path),
    };
  }

  getAll(...refs: Array<{ get: () => Promise<unknown> }>) {
    return Promise.all(refs.map((ref) => ref.get()));
  }

  ref(path: string) {
    const parts = path.split('/');
    const id = parts.at(-1)!;
    const ref = {
      path,
      id,
      parent: { parent: { id: parts.at(-3) } },
      get: async () => {
        const value = this.docs.get(path);
        return {
          id,
          ref,
          exists: value != null,
          data: () => value,
          get: (field: string) => value?.[field],
        };
      },
    };
    return ref;
  }

  collectionGroup(group: string) {
    return this.query(group);
  }

  private query(group: string) {
    return {
      where: (field: string, op: string, value: unknown) => ({
        limit() {
          return this;
        },
        select() {
          return this;
        },
        get: async () => {
          const paths = [...this.docs].filter(
            ([path, data]) =>
              path.split('/').at(-2) === group &&
              (op === 'in' && Array.isArray(value)
                ? value.includes(data[field])
                : data[field] === value),
          );
          return {
            docs: await Promise.all(paths.map(([path]) => this.ref(path).get())),
            size: paths.length,
          };
        },
      }),
    };
  }

  runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const writes: Array<() => void> = [];
      const set = (ref: { path: string }, data: Data) =>
        writes.push(() => {
          this.docs.set(ref.path, data);
        });
      const get = (ref: { get: () => Promise<unknown> }) => ref.get();
      const result = await fn({
        get,
        getAll: (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(get)),
        set,
        create: set,
        update: (ref: { path: string }, data: Data) =>
          set(ref, { ...this.docs.get(ref.path), ...data }),
        delete: (ref: { path: string }) =>
          writes.push(() => {
            this.docs.delete(ref.path);
          }),
      });
      if (this.failCommit && writes.length > 0) {
        this.failCommit = false;
        throw new Error('commit failed');
      }
      for (const write of writes) write();
      return result;
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
}

const itemId = 'MLB100';
const target = { produtoId: 'base', linkDocId: 'old' };
const parent = 'produtos/base/produtoMercadoLivre/old';
const left = 'produtos/left/variacaoMercadoLivre/old-left';
const right = 'produtos/right/variacaoMercadoLivre/old-right';
const variations = [{ id: 111 }, { id: 222 }];
const active = { id: itemId, seller_id: 42, status: 'active', variations };
const closed = { ...active, status: 'closed', tags: [UPTIN_SOURCE_TAG] };
const completed = {
  item_id: itemId,
  activation_completed: '2026-10-01T12:00:00Z',
  new_items: [
    { variation_id: 111, new_item_id: 'MLB201' },
    { variation_id: '222', new_item_id: 'MLB202' },
  ],
};

function fixture() {
  const store = new Db();
  store.docs.set('produtos/base', { nome: 'Base' });
  store.docs.set('produtos/left', { paiId: 'base', sku: 'mesmo-sku', precos: { tabela: 12 } });
  store.docs.set('produtos/right', { paiId: 'base', sku: 'mesmo-sku' });
  store.docs.set(parent, {
    id: itemId,
    title: 'Original',
    contaOuterRef: 'integracao/conta',
    estado: 'p',
    descricao: 'Texto do operador',
    crossdocking: 2,
  });
  store.docs.set(left, {
    id: 111,
    produtoMercadoLivreOuterRef: parent,
    produtoVariacaoOuterRef: 'produtos/left',
  });
  store.docs.set(right, {
    id: 222,
    produtoMercadoLivreOuterRef: toOuterRef(parent),
    produtoVariacaoOuterRef: 'produtos/right',
  });
  const api = {
    getItem: vi.fn(async (): Promise<MlItem> => active),
    validateUptin: vi.fn(async () => ({ is_valid: true, cause: [] as Array<{ message: string }> })),
    startUptin: vi.fn(async () => {}),
    getLastModeration: vi.fn(async () => []),
    getMigrationLiveListing: vi.fn(async () => completed),
    getItemsByIds: vi.fn(async () =>
      ['MLB202', 'MLB201'].map((id) => ({
        code: 200,
        body: {
          id,
          seller_id: 42,
          family_id: '18446744000000000615',
          family_name: 'Família nova',
          user_product_id: `UP-${id}`,
          status: id === 'MLB201' ? 'paused' : 'active',
          tags: [UPTIN_DESTINATION_TAG],
        },
      })),
    ),
  };
  const deps: UptinMigrationDeps = {
    db: store as unknown as Firestore,
    api,
    sellerUserId: 42,
    integracaoId: 'conta',
  };
  const arm = vi.fn(async () => {});
  return { store, api, deps, arm };
}

function destination(store: Db, produtoId: string) {
  return [...store.docs].find(([path]) =>
    path.startsWith(`produtos/${produtoId}/variacaoMercadoLivre/`),
  )?.[1];
}

const approvalId = 'bb225e6b-8cf8-4d31-a9df-d94489b453be';
const approvalPath = 'mcpProposals/' + approvalId;
async function reviewedFixture() {
  const f = fixture();
  const { store, deps } = f;
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  const approval = {
    id: approvalId,
    revision: 3,
    uid: 'owner',
    authTime: Math.floor(Date.now() / 1000),
  };
  store.docs.set('usuarios/owner', { ativo: true, isSuperUser: true });
  store.docs.set('integracao/conta', {
    ativo: true,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
    user_id: 42,
  });
  const read = () => readUptinPreview({ ...deps, sellerUserId: 42 }, itemId, target);
  const uptin = await read();
  const proposal = {
    id: approvalId,
    revision: 3,
    status: 'sending',
    tool: 'preparar_migracao_uptin',
    preview: { uptin, motivo: 'Migração aprovada' },
    send: { uptin, attempt: approvalId },
    updatedAt: Date.now(),
    confirmations: [UPTIN_CONFIRMATION],
    blocked: [],
    other: 'preserved',
  };
  const write = (patch: Data = {}, uid = 'owner') =>
    store.docs.set(approvalPath, {
      uid,
      updatedAt: proposal.updatedAt,
      json: JSON.stringify({ ...proposal, ...patch }),
    });
  write();
  const saved = () => JSON.parse(String(store.docs.get(approvalPath)?.json)) as Data;
  deps.approval = approval;
  return { ...f, uptin, approval, proposal, write, saved, read };
}

describe('MCP UPtin', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('reuses the audited item when requested and grants no access to provider write methods', async () => {
    const { deps, store, uptin } = await reviewedFixture();
    const h = chartHarness();
    h.intercept = async (_method, path) => {
      if (path === '/users/me') return Response.json({ id: 42 });
      // Both the preflight's trimmed read (`attributes=`) and the full read
      // (`include_attributes=all`) land on the item path since ML retired the
      // `/items?ids=` Multiget.
      if (path === '/items/' + itemId) return Response.json(active);
      if (path === '/items/' + itemId + '/user_product_listings/validate')
        return Response.json({ is_valid: true });
      return null;
    };
    const input = { uid: 'owner', integracaoId: 'conta' };
    const audit = { tipo: 'anuncios' as const, ...target, categoria: null };
    const before = structuredClone(store.docs);
    const normal = await readMlPreflight(deps.db, h.api, { ...input, consulta: audit });
    expect(normal.anuncios?.[0]).not.toHaveProperty('uptin');
    const checked = await readMlPreflight(deps.db, h.api, {
      ...input,
      consulta: { ...audit, checarUptin: true },
    });
    expect(checked.anuncios?.[0]?.uptin).toEqual(uptin);
    const direct = await readMlPreflight(deps.db, h.api, {
      ...input,
      consulta: { tipo: 'uptin', ...target },
    });
    expect(direct.uptin).toEqual(uptin);
    // The FULL read happens once and is reused; the trimmed preflight reads
    // share the path, so tell them apart by their query.
    const leiturasCompletas = h.fetch.mock.calls
      .map(([u]) => new URL(String(u)))
      .filter(
        (u) =>
          u.pathname === '/items/' + itemId && u.searchParams.get('include_attributes') === 'all',
      );
    expect(leiturasCompletas).toHaveLength(1);
    expect(h.calls.filter((c) => c.path.endsWith('/validate'))).toHaveLength(2);
    expect(h.calls.every((c) => c.method === 'GET')).toBe(true);
    expect(store.docs).toEqual(before);
  });
  it('previews only the exact children, handles common SKUs and reordered provider IDs, never writes or reconciles', async () => {
    const { api, read, uptin, store } = await reviewedFixture();
    const before = structuredClone(store.docs);
    expect(uptin).toMatchObject({
      sellerId: 42,
      itemId,
      status: 'active',
      estado: 'elegivel',
      bloqueios: [],
      variacoes: [
        { id: '111', produtoId: 'left', sku: 'mesmo-sku' },
        { id: '222', produtoId: 'right', sku: 'mesmo-sku' },
      ],
    });
    api.getItem.mockResolvedValueOnce({ ...active, variations: [{ id: '222' }, { id: '111' }] });
    expect(await read()).toEqual(uptin);
    api.getItem.mockResolvedValueOnce({ ...active, seller_id: 43 });
    expect(await read()).toMatchObject({ estado: 'bloqueado', status: null, variacoes: [] });
    api.getItem.mockResolvedValueOnce(closed);
    expect(await read()).toMatchObject({ estado: 'pendente', status: 'closed' });
    api.validateUptin.mockResolvedValueOnce({
      is_valid: false,
      cause: [{ message: 'Atributo ausente' }],
    });
    expect((await read()).bloqueios.join(' ')).toContain('Atributo ausente');
    expect(store.docs).toEqual(before);
    expect(api.startUptin).not.toHaveBeenCalled();
    expect(api.getMigrationLiveListing).not.toHaveBeenCalled();
  });
  it('refuses missing and extra local links without a partial recommendation', async () => {
    const { store, read } = await reviewedFixture();
    store.docs.set('produtos/x/variacaoMercadoLivre/other', { ...store.docs.get(left), id: 999 });
    expect(await read()).toMatchObject({ estado: 'bloqueado', variacoes: [] });
    store.docs.delete(left);
    expect((await read()).bloqueios.join()).toContain('111');
  });
  it('consumes one approved revision atomically, stores the matching receipt and never replays', async () => {
    const { api, arm, deps, store, approval, saved, read, uptin } = await reviewedFixture();
    const link = { ...target, integracaoId: 'conta', itemId };
    expect(await expectedUptin(deps.db, approval, link)).toEqual(uptin);
    await expect(expectedUptin(deps.db, approval, { ...link, itemId: 'MLB101' })).rejects.toThrow(
      UptinApprovalError,
    );
    const result = await Promise.allSettled([
      startUptinMigration(deps, itemId, target, arm),
      startUptinMigration(deps, itemId, target, arm),
    ]);
    expect(result.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
    expect(saved()).toMatchObject({
      revision: 3,
      other: 'preserved',
      send: { consumed: true, attempt: approvalId },
    });
    expect(arm).toHaveBeenCalledExactlyOnceWith(approvalId);
    expect(api.startUptin).toHaveBeenCalledExactlyOnceWith(itemId);
    expect(await read()).toMatchObject({ estado: 'pendente' });
    await expect(expectedUptin(deps.db, approval, link)).rejects.toThrow(UptinApprovalError);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect([...store.docs.values()].find((d) => d.attempt === approvalId)).toMatchObject({
      completed: true,
      destinos: [
        { id: '111', itemId: 'MLB201' },
        { id: '222', itemId: 'MLB202' },
      ],
    });
    api.getItem.mockResolvedValueOnce(closed);
    expect(await read()).toMatchObject({ estado: 'concluida' });
  });
  it.each([
    { revision: 4 },
    { status: 'review' },
    { tool: 'propor_anuncio' },
    { confirmations: [] },
    { blocked: ['verifique'] },
    { updatedAt: 1 },
    { send: {} },
  ])('refuses a stale or unrelated grant %o', async (patch) => {
    const { api, arm, deps, store, write } = await reviewedFixture();
    write(patch);
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      UptinApprovalError,
    );
    expect(store.docs.get(parent)?.estado).toBe('p');
    expect(api.startUptin).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalled();
  });
  it.each([
    'uid',
    'disabled',
    'control',
    'user',
    'inactive user',
    'missing user',
    'timeout',
    'seller',
    'version',
    'tags',
    'map',
  ])('refuses changed %s before locking', async (change) => {
    const { api, arm, deps, store, write, approval } = await reviewedFixture();
    if (change === 'uid') write({}, 'other');
    if (change === 'disabled') vi.stubEnv('ERP_MCP_ENABLED', '0');
    if (change === 'control') store.docs.set('mcpControl/settings', { enabled: false });
    if (change === 'user') store.docs.set('usuarios/owner', { ativo: true, isSuperUser: false });
    if (change === 'inactive user')
      store.docs.set('usuarios/owner', { ativo: false, isSuperUser: true });
    if (change === 'missing user') store.docs.delete('usuarios/owner');
    if (change === 'timeout') approval.authTime -= 610;
    if (change === 'seller') store.docs.get('integracao/conta')!.user_id = 99;
    if (change === 'version') api.getItem.mockResolvedValueOnce({ ...active, price: 19 });
    if (change === 'tags') api.getItem.mockResolvedValueOnce(closed);
    if (change === 'map') {
      store.docs.get(left)!.id = 222;
      store.docs.get(right)!.id = 111;
    }
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      UptinApprovalError,
    );
    expect(store.docs.get(parent)?.estado).toBe('p');
    expect(api.getMigrationLiveListing).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalled();
    expect(api.startUptin).not.toHaveBeenCalled();
  });
  it.each(['map', 'approval', 'seller', 'sku'])(
    'stops a changed %s between arming and dispatch',
    async (change) => {
      const { api, arm, deps, store, saved } = await reviewedFixture();
      arm.mockImplementationOnce(async () => {
        if (change === 'map') store.docs.delete(left);
        if (change === 'approval') store.docs.set('mcpControl/settings', { enabled: false });
        if (change === 'seller') api.getItem.mockResolvedValueOnce({ ...active, seller_id: 8 });
        if (change === 'sku') store.docs.get('produtos/left')!.sku = 'novo';
      });
      await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow();
      expect(store.docs.get(parent)?.estado).toBe('p');
      expect(saved()).toMatchObject({ send: { consumed: true, erro: expect.any(String) } });
      expect(api.startUptin).not.toHaveBeenCalled();
    },
  );
  it('rolls back a failed claim atomically and records definitive rejection without allowing replay', async () => {
    const { api, arm, deps, store, saved } = await reviewedFixture();
    store.failCommit = true;
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow('commit failed');
    expect(saved().send).not.toHaveProperty('consumed');
    expect(arm).not.toHaveBeenCalled();
    api.startUptin.mockRejectedValueOnce(new MercadoLivreHttpError('refusado', 422, {}));
    api.getMigrationLiveListing.mockRejectedValueOnce(
      new MercadoLivreHttpError('sem migração', 404, {}),
    );
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow('refusado');
    expect(saved()).toMatchObject({ send: { consumed: true, erro: expect.any(String) } });
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      UptinApprovalError,
    );
    expect(api.startUptin).toHaveBeenCalledTimes(1);
  });
  it('retains the reservation and consumed authorization on ambiguous network failures', async () => {
    const { api, arm, deps, store, saved } = await reviewedFixture();
    api.startUptin.mockRejectedValueOnce(new MercadoLivreNetworkError('lost', null));
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('incerta');
    expect(saved().send).not.toHaveProperty('erro');
    expect(store.docs.get(parent)?.estado).toBe('am');
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      UptinApprovalError,
    );
    expect(api.startUptin).toHaveBeenCalledTimes(1);
  });
});

describe('startUptinMigration', () => {
  it('arms recovery before dispatch and coalesces concurrent starts', async () => {
    const { deps, store, arm, api } = fixture();
    const results = await Promise.all([
      startUptinMigration(deps, itemId, target, arm),
      startUptinMigration(deps, itemId, target, arm),
    ]);
    expect(results).toEqual(expect.arrayContaining(['iniciada', 'pendente']));
    expect(arm).toHaveBeenCalledBefore(api.startUptin);
    expect(api.startUptin).toHaveBeenCalledExactlyOnceWith(itemId);
    expect(store.docs.get(parent)?.estado).toBe('am');
  });

  it('accepts the wider target the migrar-anuncio route passes and stores only the receipt fields', async () => {
    // Production 2026-12-21: the route's target also carries integracaoId +
    // itemId, and spreading it into the receipt failed the write parse (500).
    const { deps, store, arm, api } = fixture();
    const routeTarget = { integracaoId: 'conta', ...target, itemId };
    expect(await startUptinMigration(deps, itemId, routeTarget, arm)).toBe('iniciada');
    expect(api.startUptin).toHaveBeenCalledExactlyOnceWith(itemId);
    const receipt = [...store.docs.values()].find((d) => typeof d.attempt === 'string');
    expect(receipt).toMatchObject({ produtoId: 'base', linkDocId: 'old', completed: false });
    expect(receipt).not.toHaveProperty('integracaoId');
    expect(receipt).not.toHaveProperty('itemId');
  });

  it('reports eligibility causes and never claims a missing ERP variation', async () => {
    const { deps, store, arm, api } = fixture();
    api.validateUptin.mockResolvedValueOnce({
      is_valid: false,
      cause: [{ message: 'Categoria não habilitada' }],
    });
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      'Categoria não habilitada',
    );
    store.docs.delete(right);
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow('222');
    expect(arm).not.toHaveBeenCalled();
    expect(api.startUptin).not.toHaveBeenCalled();
    expect(store.docs.get(parent)?.estado).toBe('p');
  });

  it('rejects a different seller before validating or submitting', async () => {
    const { deps, arm, api } = fixture();
    api.getItem.mockResolvedValueOnce({ ...active, seller_id: 99 });
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow('vendedor');
    expect(api.validateUptin).not.toHaveBeenCalled();
    expect(api.startUptin).not.toHaveBeenCalled();
  });

  it('keeps a lost POST response pending and recovers without resubmitting', async () => {
    const { deps, store, arm, api } = fixture();
    api.startUptin.mockRejectedValueOnce(new MercadoLivreNetworkError('socket lost', null));
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('incerta');
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('pendente');
    expect(api.startUptin).toHaveBeenCalledTimes(1);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.docs.has(parent)).toBe(false);
  });

  it.each([
    ['the 400 production answers', notMigrated],
    ['the documented 404', () => new MercadoLivreHttpError('sem migração', 404, {})],
  ])(
    'releases a definitively refused request and restores the prior state (%s)',
    async (_label, noReport) => {
      const { deps, store, arm, api } = fixture();
      api.startUptin.mockRejectedValueOnce(new MercadoLivreHttpError('refusado', 422, {}));
      api.getMigrationLiveListing.mockRejectedValueOnce(noReport());
      await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow('refusado');
      expect(store.docs.get(parent)?.estado).toBe('p');
      expect(await startUptinMigration(deps, itemId, target, arm)).toBe('iniciada');
    },
  );

  it('keeps the claim when the report read fails for a reason other than "not migrated"', async () => {
    const { deps, store, arm, api } = fixture();
    api.startUptin.mockRejectedValueOnce(new MercadoLivreHttpError('refusado', 422, {}));
    api.getMigrationLiveListing.mockRejectedValueOnce(
      new MercadoLivreHttpError('Mercado Livre 400', 400, {
        message: 'Invalid item id',
        error: 'bad_request',
      }),
    );
    await expect(startUptinMigration(deps, itemId, target, arm)).rejects.toThrow(
      'Mercado Livre 400',
    );
    expect(store.docs.get(parent)?.estado).toBe('am');
  });
});

describe('handleUptinMigration', () => {
  const noReport = notMigrated();
  const lostPost = new MercadoLivreNetworkError('socket lost', null);
  const startTime = 1_800_000_000_000;
  const grace = UPTIN_CHECK_DELAY_SECONDS * 1000;

  afterEach(() => vi.restoreAllMocks());

  it('releases an unconfirmed dispatch only after the grace period and allows a fresh start', async () => {
    const { deps, store, arm, api } = fixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startTime);
    api.startUptin.mockRejectedValueOnce(lostPost);
    api.getMigrationLiveListing.mockRejectedValue(noReport);
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('incerta');
    now.mockReturnValue(startTime + grace - 1);
    expect(await handleUptinMigration(deps, itemId, target)).toBe('incerta');
    expect(store.docs.get(parent)?.estado).toBe('am');

    now.mockReturnValue(startTime + grace);
    expect(await handleUptinMigration(deps, itemId, target)).toBe('liberada');
    expect(store.docs.get(parent)?.estado).toBe('p');
    expect(api.startUptin).toHaveBeenCalledTimes(1);
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('iniciada');
    expect(api.startUptin).toHaveBeenCalledTimes(2);
  });

  it('keeps an acknowledged POST pending even when the report is temporarily absent', async () => {
    const { deps, store, arm, api } = fixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startTime);
    api.getMigrationLiveListing.mockRejectedValue(noReport);
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('iniciada');
    now.mockReturnValue(startTime + grace);
    expect(await handleUptinMigration(deps, itemId, target)).toBe('pendente');
    expect(store.docs.get(parent)?.estado).toBe('am');
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('pendente');
    expect(api.startUptin).toHaveBeenCalledTimes(1);
  });

  it('reads a tagged source whose report is not published yet as pending, not as a failure', async () => {
    const { deps, store, api } = fixture();
    api.getMigrationLiveListing.mockRejectedValueOnce(noReport);
    const migrating = { ...active, tags: [UPTIN_SOURCE_TAG, UPTIN_PENDING_TAG] };
    expect(await handleUptinMigration(deps, itemId, target, migrating)).toBe('pendente');
    expect(store.docs.get(parent)?.estado).toBe('am');
    expect(api.startUptin).not.toHaveBeenCalled();
  });

  it('retains fresh provider evidence even if the report and original item later lag', async () => {
    const { deps, store, arm, api } = fixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startTime);
    api.startUptin.mockRejectedValueOnce(lostPost);
    api.getMigrationLiveListing.mockRejectedValue(noReport);
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('incerta');
    now.mockReturnValue(startTime + grace);

    // The queued check started with an older untagged item snapshot.
    api.getItem.mockResolvedValueOnce({ ...active, tags: [UPTIN_PENDING_TAG] });
    expect(await handleUptinMigration(deps, itemId, target, active)).toBe('pendente');
    expect(await handleUptinMigration(deps, itemId, target, active)).toBe('pendente');
    expect(store.docs.get(parent)?.estado).toBe('am');
    expect(api.startUptin).toHaveBeenCalledTimes(1);
  });

  it('keeps the claim when a concurrent check confirms the provider migration before release', async () => {
    const { deps, store, arm, api } = fixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startTime);
    api.startUptin.mockRejectedValueOnce(lostPost);
    api.getMigrationLiveListing.mockRejectedValueOnce(noReport);
    expect(await startUptinMigration(deps, itemId, target, arm)).toBe('incerta');
    now.mockReturnValue(startTime + grace);
    api.getItem.mockImplementationOnce(async () => {
      const result = await handleUptinMigration(deps, itemId, target, {
        ...active,
        tags: [UPTIN_SOURCE_TAG, UPTIN_PENDING_TAG],
      });
      expect(result).toBe('pendente');
      return active;
    });
    expect(await handleUptinMigration(deps, itemId, target, active)).toBe('pendente');
    expect(store.docs.get(parent)?.estado).toBe('am');
    expect(api.startUptin).toHaveBeenCalledTimes(1);
  });

  it('keeps provider families separate when a migration splits the listing', async () => {
    const { deps, store, api } = fixture();
    const members = await api.getItemsByIds();
    api.getItemsByIds.mockResolvedValueOnce(
      members.map((row, index) => ({
        ...row,
        body: { ...row.body, family_id: `900${index}` },
      })),
    );
    await expect(handleUptinMigration(deps, itemId, target, closed)).resolves.toBe('concluida');
    const links = [...store.docs].filter(([path]) => path.includes('/produtoMercadoLivre/'));
    expect(links.map(([, data]) => data.id)).toEqual(expect.arrayContaining(['9000', '9001']));
    expect(links.every(([, data]) => data.uptinSomenteMembros === true)).toBe(true);
    expect(destination(store, 'left')?.produtoMercadoLivreOuterRef).not.toBe(
      destination(store, 'right')?.produtoMercadoLivreOuterRef,
    );
  });

  it('links the exact children, folds actual status, preserves ERP data and makes duplicate delivery a no-op', async () => {
    const { deps, store, api } = fixture();
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(store.docs.has(parent)).toBe(false);
    expect(store.docs.has(left)).toBe(false);
    expect(store.docs.has(right)).toBe(false);
    expect(
      store.docs.get('produtos/base/produtoMercadoLivre/10000000000000000018446744000000000615'),
    ).toMatchObject({
      id: '18446744000000000615',
      isUserProductModel: true,
      status: 'active',
      descricao: 'Texto do operador',
      crossdocking: 2,
    });
    expect(destination(store, 'left')).toMatchObject({ itemId: 'MLB201', status: 'paused' });
    expect(destination(store, 'right')).toMatchObject({ itemId: 'MLB202', status: 'active' });
    expect(store.docs.get('produtos/left')?.precos).toEqual({ tabela: 12 });
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
    expect(api.getItemsByIds).toHaveBeenCalledTimes(1);
  });

  it('preserves all source links on partial results or conflicting destination links', async () => {
    const { deps, store, api } = fixture();
    api.getMigrationLiveListing.mockResolvedValueOnce({
      ...completed,
      new_items: completed.new_items.slice(0, 1),
    });
    await expect(handleUptinMigration(deps, itemId, target, closed)).rejects.toThrow();
    expect([parent, left, right].every((path) => store.docs.has(path))).toBe(true);
    store.docs.set('produtos/other/variacaoMercadoLivre/conflict', { itemId: 'MLB202' });
    await expect(handleUptinMigration(deps, itemId, target, closed)).rejects.toThrow(
      'incompatível',
    );
    expect([parent, left, right].every((path) => store.docs.has(path))).toBe(true);
  });

  it('can retry a failed atomic completion commit', async () => {
    const { deps, store } = fixture();
    store.docs.set(parent, { ...store.docs.get(parent), estado: 'am' });
    store.failCommit = true;
    await expect(handleUptinMigration(deps, itemId, target, closed)).rejects.toThrow(
      'commit failed',
    );
    expect([parent, left, right].every((path) => store.docs.has(path))).toBe(true);
    expect(await handleUptinMigration(deps, itemId, target, closed)).toBe('concluida');
  });
});
