import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROTA_LINK_PAGAMENTO } from '@delfrance/schemas';

/**
 * The App Hosting routes are one-line adapters over the framework-free handlers in
 * `lib/http/` (whose own tests carry the behaviour). This pins the adapter half:
 * each route lives at the URL `apps/web` calls, exports exactly its verb, stays
 * dynamic on the node runtime, and hands the SAME request to its handler and the
 * handler's response back untouched.
 */
const h = vi.hoisted(() => ({
  getConta: vi.fn(),
  getOauthStart: vi.fn(),
  postLinksCriar: vi.fn(),
  postLinksCancelar: vi.fn(),
  postLinksSincronizar: vi.fn(),
  getOauthCallback: vi.fn(),
}));

vi.mock('@/lib/http/conta', () => ({ getConta: h.getConta }));
vi.mock('@/lib/http/oauthStart', () => ({ getOauthStart: h.getOauthStart }));
vi.mock('@/lib/http/linksCriar', () => ({ postLinksCriar: h.postLinksCriar }));
vi.mock('@/lib/http/linksCancelar', () => ({ postLinksCancelar: h.postLinksCancelar }));
vi.mock('@/lib/http/linksSincronizar', () => ({ postLinksSincronizar: h.postLinksSincronizar }));
vi.mock('@/lib/http/oauthCallback', () => ({ getOauthCallback: h.getOauthCallback }));

const APP = fileURLToPath(new URL('../..', import.meta.url)).replaceAll('\\', '/');

const ROTAS = [
  {
    url: '/api/payments/mercado-pago/conta',
    verbo: 'GET',
    handler: h.getConta,
    carregar: () => import('./payments/mercado-pago/conta/route'),
  },
  {
    url: '/api/payments/mercado-pago/oauth/start',
    verbo: 'GET',
    handler: h.getOauthStart,
    carregar: () => import('./payments/mercado-pago/oauth/start/route'),
  },
  {
    url: ROTA_LINK_PAGAMENTO.criar,
    verbo: 'POST',
    handler: h.postLinksCriar,
    carregar: () => import('./payments/mercado-pago/links/criar/route'),
  },
  {
    url: ROTA_LINK_PAGAMENTO.cancelar,
    verbo: 'POST',
    handler: h.postLinksCancelar,
    carregar: () => import('./payments/mercado-pago/links/cancelar/route'),
  },
  {
    url: ROTA_LINK_PAGAMENTO.sincronizar,
    verbo: 'POST',
    handler: h.postLinksSincronizar,
    carregar: () => import('./payments/mercado-pago/links/sincronizar/route'),
  },
  {
    url: '/api/oauth/mercado-pago/callback',
    verbo: 'GET',
    handler: h.getOauthCallback,
    carregar: () => import('./oauth/mercado-pago/callback/route'),
  },
] as const;

const VERBOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(ROTAS)('$verbo $url (App Hosting adapter)', ({ url, verbo, handler, carregar }) => {
  it('lives at the URL apps/web calls', () => {
    expect(existsSync(`${APP}app${url}/route.ts`)).toBe(true);
  });

  it('exports only its verb, dynamic and on the node runtime', async () => {
    const rota: Record<string, unknown> = await carregar();
    expect(VERBOS.filter((v) => v in rota)).toEqual([verbo]);
    expect(rota.dynamic).toBe('force-dynamic');
    expect(rota.runtime).toBe('nodejs');
  });

  it('hands the same request to its handler and returns its response untouched', async () => {
    const rota: Record<string, unknown> = await carregar();
    const resposta = Response.json({ ok: true }, { status: 418 });
    handler.mockResolvedValue(resposta);
    const req = new Request(`http://localhost:3007${url}`, { method: verbo });

    const fn = rota[verbo] as (r: Request) => Promise<Response>;
    await expect(fn(req)).resolves.toBe(resposta);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(req);
  });
});
