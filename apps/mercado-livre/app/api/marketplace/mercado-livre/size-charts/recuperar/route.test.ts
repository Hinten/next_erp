import { beforeEach, describe, expect, it, vi } from 'vitest';

// verifyCaller / context loader / the recovery op are mocked; the route's own
// logic (request parsing, wiring, error mapping) runs real — including the real
// `chartRecoveryRequestSchema`, which is what this file is about.
const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  loadCtx: vi.fn(),
  resolveChannelContext: vi.fn(),
  recoverSizeChart: vi.fn(),
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminFirestore: () => ({}),
}));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/verifyCaller')>();
  return { ...actual, verifyCaller: h.verifyCaller };
});

vi.mock('@/lib/marketplace/core/mercadoLivre', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/marketplace/core/mercadoLivre')>();
  return { ...actual, loadMercadoLivreContext: h.loadCtx };
});

vi.mock('@/lib/marketplace/size-charts/sizeChartRecovery', async (importActual) => {
  const actual =
    await importActual<typeof import('@/lib/marketplace/size-charts/sizeChartRecovery')>();
  return { ...actual, recoverSizeChart: h.recoverSizeChart };
});

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request('http://localhost:3006/api/marketplace/mercado-livre/size-charts/recuperar', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const VALID = {
  integracaoId: 'int-1',
  tabMediId: 'tm-1',
  operationId: '5f0c1b9e-7a44-4a0b-9c1d-2e3f4a5b6c7d',
  recoveryChartId: '1594439',
};

beforeEach(() => {
  vi.clearAllMocks();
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
  h.recoverSizeChart.mockResolvedValue({ chart: null, tabelas: [] });
});

describe('POST /api/marketplace/mercado-livre/size-charts/recuperar', () => {
  it('hands the parsed request to the recovery', async () => {
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    const [deps, tabMediId, body] = h.recoverSizeChart.mock.calls[0]!;
    expect(deps).toMatchObject({ integracaoId: 'int-1' });
    expect(tabMediId).toBe('tm-1');
    expect(body).toMatchObject({ operationId: VALID.operationId, recoveryChartId: '1594439' });
  });

  it.each([
    ['pontos e fragmento', '../users/me#'],
    ['query', '1594439?x='],
    ['barra', '1594439/rows'],
    ['pontos codificados', '%2e%2e'],
    ['barra invertida', '..\\x'],
    ['id de linha', '1594439:1'],
    ['letras', 'MLB1594439'],
    ['vazio', ''],
    ['longo demais', '1'.repeat(25)],
    ['número', 1594439],
  ])(
    '400s on a recoveryChartId that is not an ML chart id (%s), before anything is read',
    async (_rotulo, recoveryChartId) => {
      const res = await POST(req({ ...VALID, recoveryChartId }));
      expect(res.status).toBe(400);
      expect(h.loadCtx).not.toHaveBeenCalled();
      expect(h.recoverSizeChart).not.toHaveBeenCalled();
    },
  );

  it('400s on a tabMediId or integracaoId that is not a document id', async () => {
    expect((await POST(req({ ...VALID, tabMediId: 'tm/1' }))).status).toBe(400);
    expect((await POST(req({ ...VALID, integracaoId: 'int/1' }))).status).toBe(400);
    expect((await POST(req({ ...VALID, tabMediId: '' }))).status).toBe(400);
    expect(h.loadCtx).not.toHaveBeenCalled();
    expect(h.recoverSizeChart).not.toHaveBeenCalled();
  });

  // The near-miss half: the shapes that really occur still reach the recovery.
  it.each([
    ['sem recoveryChartId', { recoveryChartId: undefined }],
    ['recoveryChartId null', { recoveryChartId: null }],
    ['um dígito', { recoveryChartId: '1' }],
    ['24 dígitos', { recoveryChartId: '1'.repeat(24) }],
    ['auto-id legado', { tabMediId: 'aB3dE5fG7hI9jK1lM3nO', integracaoId: 'Zx9yW8vU7tS6rQ5pO4nM' }],
  ])('accepts %s', async (_rotulo, over) => {
    const body = { ...VALID, ...over };
    expect((await POST(req(body))).status).toBe(200);
    const [deps, tabMediId, parsed] = h.recoverSizeChart.mock.calls[0]!;
    expect(deps).toMatchObject({ integracaoId: body.integracaoId });
    expect(tabMediId).toBe(body.tabMediId);
    expect(parsed).toMatchObject({ recoveryChartId: body.recoveryChartId ?? null });
  });

  it('400s on invalid JSON and non-object bodies', async () => {
    expect((await POST(req('{nope'))).status).toBe(400);
    expect((await POST(req('null'))).status).toBe(400);
    expect((await POST(req('[1,2]'))).status).toBe(400);
    expect(h.recoverSizeChart).not.toHaveBeenCalled();
  });

  it('propagates the auth failure from verifyCaller', async () => {
    const denied = { error: new (await import('next/server')).NextResponse(null, { status: 403 }) };
    h.verifyCaller.mockResolvedValue(denied);
    expect((await POST(req(VALID))).status).toBe(403);
  });
});
