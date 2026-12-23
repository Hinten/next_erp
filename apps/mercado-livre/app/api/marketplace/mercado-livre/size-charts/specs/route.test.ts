import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  loadCtx: vi.fn(),
  resolveChannelContext: vi.fn(),
  getDomainTechnicalSpecs: vi.fn(),
  getGridTechnicalSpecs: vi.fn(),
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

vi.mock('@delfrance/integrations-mercado-livre', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/integrations-mercado-livre')>();
  return {
    ...actual,
    createMercadoLivreApi: () => ({
      getDomainTechnicalSpecs: h.getDomainTechnicalSpecs,
      getGridTechnicalSpecs: h.getGridTechnicalSpecs,
    }),
  };
});

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request('http://localhost:3006/api/marketplace/mercado-livre/size-charts/specs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ uid: 'u1' });
  h.resolveChannelContext.mockResolvedValue({
    integracaoId: 'i',
    accessToken: 'AT',
    getAccessToken: async () => 'AT',
    invalidateAccessToken: vi.fn(),
    account: {},
  });
  h.loadCtx.mockResolvedValue({ resolveChannelContext: h.resolveChannelContext });
  h.getDomainTechnicalSpecs.mockResolvedValue({ groups: [{ section: 'GRIDS' }] });
  h.getGridTechnicalSpecs.mockResolvedValue({ groups: [{ section: 'GRIDS', concrete: true }] });
});

describe('POST /api/marketplace/mercado-livre/size-charts/specs', () => {
  it('without attributes → full domain spec', async () => {
    const res = await POST(req({ integracaoId: 'int-1', domainId: 'MLB-PANTS' }));
    expect(res.status).toBe(200);
    expect(h.getDomainTechnicalSpecs).toHaveBeenCalledWith('MLB-PANTS');
    expect(h.getGridTechnicalSpecs).not.toHaveBeenCalled();
  });

  it('with attributes → the ?section=grids variant (old-app body shape)', async () => {
    const attributes = [{ id: 'GENDER', value_id: '339665' }];
    const res = await POST(req({ integracaoId: 'int-1', domainId: 'MLB-PANTS', attributes }));
    expect(res.status).toBe(200);
    expect(h.getGridTechnicalSpecs).toHaveBeenCalledWith('MLB-PANTS', attributes);
  });

  it.each([
    ['pontos e fragmento', '../users/me#'],
    ['query', 'a?b='],
    ['barra', 'a/b'],
    ['pontos codificados', '%2e%2e'],
    ['barra invertida', '..\\x'],
    ['espaço', 'MLB PANTS'],
    ['ponto', 'MLB.PANTS'],
    ['longo demais', 'A'.repeat(101)],
    ['não-texto', 42],
  ])(
    '400s on a domainId that is not an identifier (%s), before the account is loaded',
    async (_rotulo, domainId) => {
      const res = await POST(req({ integracaoId: 'int-1', domainId }));
      expect(res.status).toBe(400);
      expect(h.loadCtx).not.toHaveBeenCalled();
      expect(h.getDomainTechnicalSpecs).not.toHaveBeenCalled();
      expect(h.getGridTechnicalSpecs).not.toHaveBeenCalled();
    },
  );

  // The near-miss half: every shape the browser really sends still goes through,
  // and reaches ML unchanged.
  it.each(['MLB-PANTS', 'PANTS', 'MLB-T_SHIRTS', 'T_SHIRTS', 'A'.repeat(100)])(
    'accepts the domain %s, with or without its site prefix',
    async (domainId) => {
      const res = await POST(req({ integracaoId: 'int-1', domainId }));
      expect(res.status).toBe(200);
      expect(h.getDomainTechnicalSpecs).toHaveBeenCalledWith(domainId);
    },
  );

  it('400s on an integracaoId that is not a document id; accepts one that is', async () => {
    expect((await POST(req({ integracaoId: 'a/b', domainId: 'MLB-PANTS' }))).status).toBe(400);
    expect((await POST(req({ integracaoId: 42, domainId: 'MLB-PANTS' }))).status).toBe(400);
    expect(h.loadCtx).not.toHaveBeenCalled();
    // Legacy auto-ids are 20 mixed-case alphanumerics.
    const res = await POST(req({ integracaoId: 'aB3dE5fG7hI9jK1lM3nO', domainId: 'MLB-PANTS' }));
    expect(res.status).toBe(200);
    expect(h.loadCtx).toHaveBeenCalledWith(expect.anything(), 'aB3dE5fG7hI9jK1lM3nO');
  });

  it('400s on attributes that are not a list of objects; null means "no attributes"', async () => {
    const base = { integracaoId: 'int-1', domainId: 'MLB-PANTS' };
    expect((await POST(req({ ...base, attributes: 'GENDER' }))).status).toBe(400);
    expect((await POST(req({ ...base, attributes: ['GENDER'] }))).status).toBe(400);
    expect(h.getGridTechnicalSpecs).not.toHaveBeenCalled();

    expect((await POST(req({ ...base, attributes: null }))).status).toBe(200);
    expect(h.getDomainTechnicalSpecs).toHaveBeenCalledWith('MLB-PANTS');
    // An EMPTY list is still the grid variant, as before.
    expect((await POST(req({ ...base, attributes: [] }))).status).toBe(200);
    expect(h.getGridTechnicalSpecs).toHaveBeenCalledWith('MLB-PANTS', []);
  });

  it('400s on missing fields and non-object bodies', async () => {
    expect((await POST(req({ domainId: 'MLB-PANTS' }))).status).toBe(400);
    expect((await POST(req({ integracaoId: 'int-1' }))).status).toBe(400);
    // Legal JSON that isn't an object must 400, not crash to a 500.
    expect((await POST(req(null))).status).toBe(400);
    expect((await POST(req([1]))).status).toBe(400);
  });
});
