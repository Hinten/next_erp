import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The price valve's gate on the manual push. Auth, the context loader and the
// push itself are mocked; the route's own ordering runs real.
const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  loadCtx: vi.fn(),
  enviarPrecoManual: vi.fn(),
}));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({}) }));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/verifyCaller')>();
  return { ...actual, verifyCaller: h.verifyCaller };
});

vi.mock('@/lib/marketplace/core/mercadoLivre', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/marketplace/core/mercadoLivre')>();
  return { ...actual, loadMercadoLivreContext: h.loadCtx };
});

vi.mock('@/lib/marketplace/preco/precoManual', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/marketplace/preco/precoManual')>();
  return { ...actual, enviarPrecoManual: h.enviarPrecoManual };
});

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request('http://localhost:3006/api/marketplace/mercado-livre/enviar-precos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const BODY = { integracaoId: 'int-1', produtoIds: ['p1'] };

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'u1', permissions: undefined } });
  h.loadCtx.mockResolvedValue({
    integracaoId: 'int-1',
    conta: { nome: 'Loja ML', tabelaNormalOuterRef: 'documents/listaDePrecos/lista-1' },
    resolveChannelContext: vi.fn(async () => ({
      getAccessToken: vi.fn(),
      invalidateAccessToken: vi.fn(),
    })),
  });
  h.enviarPrecoManual.mockResolvedValue({ canal: 'mercado-livre', listings: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/marketplace/mercado-livre/enviar-precos — the price valve', () => {
  it.each([[undefined], [''], ['off'], ['ON']])(
    'answers 503 ML_PRECO_DESLIGADO before any read while the valve is %j',
    async (valor) => {
      vi.stubEnv('MERCADO_LIVRE_MODO_PRECO', valor);

      const res = await POST(req(BODY));

      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'ML_PRECO_DESLIGADO' });
      expect(h.loadCtx).not.toHaveBeenCalled();
      expect(h.enviarPrecoManual).not.toHaveBeenCalled();
    },
  );

  it.each([['dry-run'], ['on']])('runs the push while the valve is %j', async (valor) => {
    vi.stubEnv('MERCADO_LIVRE_MODO_PRECO', valor);

    const res = await POST(req(BODY));

    expect(res.status).toBe(200);
    expect(h.enviarPrecoManual).toHaveBeenCalledTimes(1);
  });

  it('refuses an unauthenticated caller before revealing the valve state', async () => {
    vi.stubEnv('MERCADO_LIVRE_MODO_PRECO', undefined);
    const { NextResponse } = await import('next/server');
    h.verifyCaller.mockResolvedValueOnce({ error: new NextResponse(null, { status: 403 }) });

    const res = await POST(req(BODY));

    expect(res.status).toBe(403);
  });
});
