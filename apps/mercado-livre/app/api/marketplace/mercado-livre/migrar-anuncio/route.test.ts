import { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPERUSER_MASK } from '@delfrance/schemas';
import { UPTIN_CONFIRMATION } from '@delfrance/schemas/mercado-livre';
import { uptinPermissions } from '@/lib/marketplace/importacao/mcpUptin';

const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  readLink: vi.fn(),
  loadContext: vi.fn(),
  start: vi.fn(),
  reconcile: vi.fn(),
  enqueue: vi.fn(),
  persist: vi.fn(),
  verifyIdToken: vi.fn(),
  getUser: vi.fn(),
  getAll: vi.fn(),
}));

vi.mock('@/lib/auth/verifyCaller', async (load) => ({
  ...(await load<typeof import('@/lib/auth/verifyCaller')>()),
  verifyCaller: h.verifyCaller,
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminFirestore: () => ({ collection: () => ({ doc: () => ({}) }), getAll: h.getAll }),
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken, getUser: h.getUser }),
}));
vi.mock('@delfrance/data/admin/collections', async (load) => ({
  ...(await load<typeof import('@delfrance/data/admin/collections')>()),
  produtoMercadoLivreLinkCollection: { docRef: () => ({ get: h.readLink }) },
}));
vi.mock('@/lib/marketplace/core/mercadoLivre', async (load) => ({
  ...(await load<typeof import('@/lib/marketplace/core/mercadoLivre')>()),
  loadMercadoLivreContext: h.loadContext,
}));
vi.mock('@/lib/marketplace/importacao/importMigration', async (load) => ({
  ...(await load<typeof import('@/lib/marketplace/importacao/importMigration')>()),
  startUptinMigration: h.start,
  handleUptinMigration: h.reconcile,
}));
vi.mock('@/lib/marketplace/notificacoes/mlTasks', async (load) => ({
  ...(await load<typeof import('@/lib/marketplace/notificacoes/mlTasks')>()),
  createMlTaskScheduler: () => ({ enqueue: h.enqueue }),
}));
vi.mock('@/lib/marketplace/notificacoes/notificacao', () => ({
  persistNotificationFailure: h.persist,
}));

import { PERM } from '@/lib/auth/verifyCaller';
import { MlTasksDisabledError } from '@/lib/marketplace/notificacoes/mlTasks';
import { POST } from './route';

function request(acao = 'iniciar', mcp?: unknown) {
  return new Request('http://localhost/api/marketplace/mercado-livre/migrar-anuncio', {
    method: 'POST',
    headers: { authorization: 'Bearer test-token' },
    body: JSON.stringify({ integracaoId: 'int', produtoId: 'prod', linkDocId: 'link', acao, mcp }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  h.verifyCaller.mockResolvedValue({ uid: 'operator' });
  h.readLink.mockResolvedValue({ data: () => ({ id: 'MLB111', contaOuterRef: 'integracao/int' }) });
  h.loadContext.mockResolvedValue({
    conta: { user_id: 42 },
    resolveChannelContext: async () => ({ getAccessToken: async () => 'fake' }),
  });
  h.start.mockImplementation(
    async (_deps, _item, _target, arm: (attempt: string) => Promise<void>) => {
      await arm('test-attempt');
      return 'iniciada';
    },
  );
});

describe('POST /migrar-anuncio', () => {
  it('checks integration write permission before reading the listing', async () => {
    h.verifyCaller.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
    const req = request();
    expect((await POST(req)).status).toBe(403);
    expect(h.verifyCaller).toHaveBeenCalledExactlyOnceWith(req, PERM.integracao.write);
    expect(h.readLink).not.toHaveBeenCalled();
  });

  it('rejects a listing from another integration before loading credentials', async () => {
    h.readLink.mockResolvedValue({
      data: () => ({ id: 'MLB111', contaOuterRef: 'integracao/other' }),
    });
    expect((await POST(request())).status).toBe(404);
    expect(h.loadContext).not.toHaveBeenCalled();
  });

  it('arms the existing queue and uses the failure sweep when it is disabled', async () => {
    h.enqueue.mockRejectedValue(new MlTasksDisabledError());
    const response = await POST(request());
    expect(response.status).toBe(202);
    const payload = expect.objectContaining({
      id: 'test-attempt',
      topic: 'uptin-check',
      resource: '/items/MLB111',
      user_id: 42,
    });
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(payload, { scheduleDelaySeconds: 300 });
    expect(h.persist).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      payload,
      expect.any(String),
    );
  });

  it('reconciles a manual check without submitting or arming a new task', async () => {
    h.reconcile.mockResolvedValue('pendente');
    expect(await (await POST(request('reverificar'))).json()).toEqual({ estado: 'pendente' });
    expect(h.reconcile).toHaveBeenCalledWith(
      expect.anything(),
      'MLB111',
      expect.objectContaining({ linkDocId: 'link' }),
    );
    expect(h.start).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });
});

describe('MCP human send authorization', () => {
  const mcp = { id: '135e0ecf-aa71-435e-b53d-4f391ac2a037', revision: 3 };
  const uid = 'operator';
  const permissions = String(SUPERUSER_MASK);
  const token = vi.fn(async () => 'fake');
  const mockFetch = vi.fn(async () => Response.json({ id: 42 }));
  beforeEach(() => {
    vi.stubEnv('ERP_MCP_ENABLED', '1');
    vi.stubGlobal('fetch', mockFetch);
    h.verifyCaller.mockResolvedValue({ caller: { uid, permissions } });
    h.verifyIdToken.mockResolvedValue({
      uid,
      auth_time: Math.floor(Date.now() / 1000),
      permissions,
    });
    h.getUser.mockResolvedValue({ disabled: false, customClaims: { permissions } });
    h.loadContext.mockResolvedValue({
      conta: { ativo: true, user_id: 42 },
      resolveChannelContext: async () => ({ getAccessToken: token }),
    });
    const uptin = {
      integracaoId: 'int',
      produtoId: 'prod',
      linkDocId: 'link',
      itemId: 'MLB111',
      sellerId: 42,
      estado: 'elegivel',
      status: 'active',
      variacoes: [{ id: '11', produtoId: 'child', linkDocId: 'l', sku: 'ABC' }],
      bloqueios: [],
      versao: 'a'.repeat(64),
    };
    const json = JSON.stringify({
      ...mcp,
      updatedAt: Date.now(),
      status: 'sending',
      tool: 'preparar_migracao_uptin',
      preview: { uptin },
      send: { uptin, attempt: mcp.id },
      confirmations: [UPTIN_CONFIRMATION],
      blocked: [],
    });
    h.getAll.mockResolvedValue([{ data: () => ({ uid, json }) }, { data: () => undefined }]);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it.each([
    'disabled',
    'not a superuser login',
    'superuser removed since the login',
    'claims',
    'revoked',
    'login',
    'uid',
    'reverify',
    'stale',
    'seller',
  ])('refuses a failed %s check before starting', async (mode) => {
    if (mode === 'disabled') vi.stubEnv('ERP_MCP_ENABLED', '0');
    // Both may migrate listings, which is not enough to use the MCP.
    if (mode === 'not a superuser login')
      h.verifyIdToken.mockResolvedValue({
        uid,
        auth_time: Math.floor(Date.now() / 1000),
        permissions: String(uptinPermissions),
      });
    if (mode === 'superuser removed since the login')
      h.getUser.mockResolvedValue({
        disabled: false,
        customClaims: { permissions: String(uptinPermissions) },
      });
    if (mode === 'claims')
      h.verifyCaller.mockResolvedValue({
        caller: { uid, permissions: String(PERM.integracao.write) },
      });
    if (mode === 'revoked')
      h.getUser.mockResolvedValue({ disabled: false, customClaims: { permissions: '0' } });
    if (mode === 'login') h.verifyIdToken.mockResolvedValue({ uid, auth_time: 1 });
    if (mode === 'uid')
      // The token is the operator's; only the binding to the caller can refuse.
      h.verifyCaller.mockResolvedValue({ caller: { uid: 'another', permissions } });
    if (mode === 'stale')
      h.readLink.mockResolvedValue({
        data: () => ({ id: 'MLB222', contaOuterRef: 'integracao/int' }),
      });
    if (mode === 'seller') mockFetch.mockResolvedValueOnce(Response.json({ id: 41 }));
    const response = await POST(request(mode === 'reverify' ? 'reverificar' : 'iniciar', mcp));
    expect(response.status).toBe(
      mode === 'reverify' ? 400 : ['stale', 'seller'].includes(mode) ? 409 : 403,
    );
    expect(h.start).not.toHaveBeenCalled();
    expect(h.reconcile).not.toHaveBeenCalled();
    if (mode !== 'seller') expect(mockFetch).not.toHaveBeenCalled();
  });
  it('checks revocation and /users/me, freezes the bearer and forwards only the server-verified actor', async () => {
    h.start.mockImplementationOnce(async (deps) => {
      expect(deps.approval).toMatchObject({ ...mcp, uid });
      await deps.api.getMe();
      return 'iniciada';
    });
    expect((await POST(request('iniciar', mcp))).status).toBe(202);
    expect(h.verifyIdToken).toHaveBeenCalledExactlyOnceWith('test-token', true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(token).toHaveBeenCalledTimes(1);
  });
});
