import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthErrorCode, FirebaseAuthError } from 'firebase-admin/auth';
import { PERM } from '@delfrance/auth';
import { SUPERUSER_MASK } from '@delfrance/schemas';
import { MercadoLivreReauthRequiredError } from '@delfrance/integrations-mercado-livre';

import { TabelaDeMedidasNotFoundError } from '@/lib/marketplace/size-charts/sizeChartSync';

// verifyCaller / context loader / sync are mocked; the route's own logic
// (body validation, wiring, error mapping) runs real.
const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  verifyIdToken: vi.fn(),
  loadCtx: vi.fn(),
  resolveChannelContext: vi.fn(),
  syncSizeCharts: vi.fn(),
  currentOperation: vi.fn(),
}));

vi.mock('@/lib/marketplace/size-charts/sizeChartOperation', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/size-charts/sizeChartOperation')>()),
  currentOperation: h.currentOperation,
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminFirestore: () => ({}),
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
}));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/verifyCaller')>();
  return { ...actual, verifyCaller: h.verifyCaller };
});

vi.mock('@/lib/marketplace/core/mercadoLivre', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/marketplace/core/mercadoLivre')>();
  return { ...actual, loadMercadoLivreContext: h.loadCtx };
});

vi.mock('@/lib/marketplace/size-charts/sizeChartSync', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/marketplace/size-charts/sizeChartSync')>();
  return { ...actual, syncSizeCharts: h.syncSizeCharts };
});

const { POST, GET } = await import('./route');

function req(body: unknown): Request {
  return new Request('http://localhost:3006/api/marketplace/mercado-livre/size-charts/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const VALID = {
  integracaoId: 'int-1',
  tabMediId: 'tm-1',
  operationId: '11111111-1111-4111-8111-111111111111',
  chartIndex: 0,
  chart: { nome: 'Chart', domain_id: 'MLB-PANTS' },
};

const mockFetch = vi.fn();

function reviewerLogin({ uid = 'reviewer', ageSeconds = 0, bits = SUPERUSER_MASK } = {}) {
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'reviewer' } });
  h.verifyIdToken.mockResolvedValue({
    uid,
    auth_time: Math.floor(Date.now() / 1000) - ageSeconds,
    permissions: String(bits),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyIdToken.mockReset();
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  vi.stubGlobal('fetch', mockFetch);
  h.verifyCaller.mockResolvedValue({ uid: 'u1' });
  h.resolveChannelContext.mockResolvedValue({
    integracaoId: 'int-1',
    accessToken: 'AT',
    getAccessToken: async () => 'AT',
    invalidateAccessToken: vi.fn(),
    account: {},
  });
  h.loadCtx.mockResolvedValue({
    integracaoId: 'int-1',
    resolveChannelContext: h.resolveChannelContext,
  });
  h.syncSizeCharts.mockResolvedValue({ tabelas: [], validationErrors: [], updated: false });
  h.currentOperation.mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/marketplace/mercado-livre/size-charts/sync', () => {
  it('returns only recovery fields through the permission-gated status endpoint', async () => {
    h.currentOperation.mockResolvedValue({
      kind: 'sync',
      id: VALID.operationId,
      chartIndex: 0,
      desired: VALID.chart,
      projected: { ...VALID.chart, id: '501' },
      status: 'unconfirmed',
      baseline: { privateReceipt: 'hidden' },
      owner: 'hidden',
    });
    const response = await GET(
      new Request('http://localhost/api/size-charts/sync?integracaoId=int-1&tabMediId=tm-1'),
    );
    expect(await response.json()).toEqual({
      operation: {
        operationId: VALID.operationId,
        chartIndex: 0,
        chart: VALID.chart,
        projected: { ...VALID.chart, id: '501' },
        status: 'unconfirmed',
        kind: 'sync',
      },
    });
    expect((await GET(new Request('http://localhost/api/size-charts/sync'))).status).toBe(400);
  });
  it('runs the sync and returns its result (validation errors are DATA, 200)', async () => {
    h.syncSizeCharts.mockResolvedValue({
      tabelas: [{ id: '1', nome: 'x', domain_id: 'MLB-PANTS' }],
      validationErrors: [{ chartIndex: 0, code: 'chart_name_unavailable', message: 'in use' }],
      updated: true,
    });
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(true);
    expect(body.validationErrors).toHaveLength(1);

    const [deps, tabMediId, tabelas] = h.syncSizeCharts.mock.calls[0]!;
    expect(deps).toMatchObject({ integracaoId: 'int-1' });
    expect(deps).not.toHaveProperty('reviewerUid');
    expect(tabMediId).toBe('tm-1');
    expect(tabelas).toEqual({ operationId: VALID.operationId, chartIndex: 0, chart: VALID.chart });
  });

  it('passes the verified caller and the approved seller only on the reviewed path', async () => {
    reviewerLogin();
    const result = await POST(req({ ...VALID, reviewedSellerId: 7, reviewerUid: 'forged' }));
    expect(result.status).toBe(200);
    const [deps, , request] = h.syncSizeCharts.mock.calls[0]!;
    expect(deps.reviewerUid).toBe('reviewer');
    expect(request.reviewedSellerId).toBe(7);
    expect(request).not.toHaveProperty('reviewerUid');
    expect(h.verifyIdToken).toHaveBeenCalledExactlyOnceWith('test-token', true);
    expect((await POST(req({ ...VALID, reviewedSellerId: 0 }))).status).toBe(400);
  });

  it.each([
    ['old login', () => reviewerLogin({ ageSeconds: 601 })],
    ['login dated in the future', () => reviewerLogin({ ageSeconds: -60 })],
    ['login without auth_time', () => h.verifyIdToken.mockResolvedValue({ uid: 'reviewer' })],
    [
      'token of the operator but another caller',
      () => h.verifyCaller.mockResolvedValue({ caller: { uid: 'another' } }),
    ],
    [
      'revoked token',
      () =>
        h.verifyIdToken.mockRejectedValue(
          new FirebaseAuthError({ code: AuthErrorCode.ID_TOKEN_REVOKED, message: 'revoked' }),
        ),
    ],
    [
      'login that may send guides but is not a superuser',
      () => reviewerLogin({ bits: PERM.produto.write | PERM.integracao.write }),
    ],
    ['MCP that is switched off', () => vi.stubEnv('ERP_MCP_ENABLED', '0')],
  ])('refuses a reviewed send with a %s before resolving the account', async (_name, arrange) => {
    reviewerLogin();
    arrange();
    const response = await POST(req({ ...VALID, reviewedSellerId: 7 }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: expect.stringContaining('entre novamente'),
      code: 'ML_LOGIN_RECENTE_NECESSARIO',
    });
    // The context is where an ML token could already be refreshed.
    expect(h.loadCtx).not.toHaveBeenCalled();
    expect(h.syncSizeCharts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('accepts a reviewed send just inside the 10-minute limit', async () => {
    reviewerLogin({ ageSeconds: 590 });
    expect((await POST(req({ ...VALID, reviewedSellerId: 7 }))).status).toBe(200);
    expect(h.syncSizeCharts).toHaveBeenCalledOnce();
  });

  it.each([{}, { reviewedSellerId: null }])(
    'never checks the login age on an ordinary /medidas send (%j)',
    async (extra) => {
      reviewerLogin({ ageSeconds: 30 * 24 * 3600 });
      expect((await POST(req({ ...VALID, ...extra }))).status).toBe(200);
      expect(h.verifyIdToken).not.toHaveBeenCalled();
      expect(h.syncSizeCharts.mock.calls[0]![0]).not.toHaveProperty('reviewerUid');
    },
  );

  it('rethrows an unexpected failure of the login check without sending', async () => {
    reviewerLogin();
    h.verifyIdToken.mockRejectedValue(new TypeError('bug'));
    await expect(POST(req({ ...VALID, reviewedSellerId: 7 }))).rejects.toThrow('bug');
    expect(h.loadCtx).not.toHaveBeenCalled();
  });

  it('400s on missing fields, invalid JSON and non-object bodies', async () => {
    expect((await POST(req({ integracaoId: 'int-1' }))).status).toBe(400);
    expect((await POST(req({ ...VALID, chart: 'not-a-chart' }))).status).toBe(400);
    expect((await POST(req('{nope'))).status).toBe(400);
    // Legal JSON that isn't an object must 400, not crash to a 500.
    expect((await POST(req('null'))).status).toBe(400);
    expect((await POST(req('[1,2]'))).status).toBe(400);
    expect(h.syncSizeCharts).not.toHaveBeenCalled();
  });

  it('404s when the tabMedi doc does not exist', async () => {
    h.syncSizeCharts.mockRejectedValue(new TabelaDeMedidasNotFoundError('tm-1'));
    expect((await POST(req(VALID))).status).toBe(404);
  });

  it('maps a dead credential to 409 via the shared error mapper', async () => {
    h.resolveChannelContext.mockRejectedValue(
      new MercadoLivreReauthRequiredError('no_token', 'não conectada'),
    );
    expect((await POST(req(VALID))).status).toBe(409);
  });

  it('propagates the auth failure from verifyCaller', async () => {
    const denied = { error: new (await import('next/server')).NextResponse(null, { status: 403 }) };
    h.verifyCaller.mockResolvedValue(denied);
    expect((await POST(req(VALID))).status).toBe(403);
  });
});
