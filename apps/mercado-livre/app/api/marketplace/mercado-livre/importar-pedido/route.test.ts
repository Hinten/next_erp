import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PERM, PERMISSOES_IMPORTAR_TIKTOK } from '@delfrance/auth';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
} from '@delfrance/integrations-mercado-livre';
import { OrderItemsIncompleteError } from '@/lib/marketplace/pedidos/orderMapping';

const h = vi.hoisted(() => ({
  authorize: vi.fn(),
  db: vi.fn(),
  loadContext: vi.fn(),
  resolveChannel: vi.fn(),
  importOrder: vi.fn(),
}));

vi.mock('@/lib/auth/verifyCaller', () => ({ verifyCaller: h.authorize }));
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: h.db }));
vi.mock('@/lib/marketplace/core/mercadoLivre', async (original) => ({
  ...(await original<typeof import('@/lib/marketplace/core/mercadoLivre')>()),
  loadMercadoLivreContext: h.loadContext,
}));
vi.mock('@/lib/marketplace/pedidos/orderImport', async (original) => ({
  ...(await original<typeof import('@/lib/marketplace/pedidos/orderImport')>()),
  importPedidoMercadoLivre: h.importOrder,
}));

import { POST } from './route';

const orderId = '2000018144679512';
const input = { integracaoId: 'conta-a', orderId };
const request = (body = JSON.stringify(input)) =>
  new Request('http://localhost/api/marketplace/mercado-livre/importar-pedido', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer firebase-token' },
    body,
  });

function upstreamError(status: number, path: string) {
  return new MercadoLivreHttpError('Mercado Livre request failed', status, {}, null, {
    method: 'GET',
    url: `https://api.mercadolibre.com${path}`,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  h.authorize.mockResolvedValue({ caller: { uid: 'operator' } });
  h.db.mockReturnValue({});
  h.loadContext.mockResolvedValue({
    integracaoId: input.integracaoId,
    conta: { ativo: true },
    resolveChannelContext: h.resolveChannel,
  });
  h.resolveChannel.mockResolvedValue({ getAccessToken: async () => 'ml-token' });
});

describe('manual Mercado Livre order import route', () => {
  it.each([401, 403])(
    'propagates authorization failure %i before reading accounts',
    async (status) => {
      h.authorize.mockResolvedValue({ error: new NextResponse(null, { status }) });
      const req = request();
      expect((await POST(req)).status).toBe(status);
      expect(h.authorize).toHaveBeenCalledWith(req, PERMISSOES_IMPORTAR_TIKTOK);
      expect(PERMISSOES_IMPORTAR_TIKTOK & PERM.integracao.write).toBe(0n);
      expect(h.db).not.toHaveBeenCalled();
    },
  );

  it.each([
    '{',
    'null',
    '{}',
    JSON.stringify({ ...input, integracaoId: '  ' }),
    JSON.stringify({ ...input, integracaoId: 'integracao/conta-a' }),
    ...[0, Number(orderId), '0', '100.2', '1e3', '9007199254740992'].map((invalid) =>
      JSON.stringify({ ...input, orderId: invalid }),
    ),
  ])('rejects invalid input before Firestore: %s', async (body) => {
    expect((await POST(request(body))).status).toBe(400);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('rejects an inactive integration before resolving credentials', async () => {
    h.loadContext.mockResolvedValue({
      conta: { ativo: false },
      resolveChannelContext: h.resolveChannel,
    });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ML_CONTA_INATIVA' });
    expect(h.resolveChannel).not.toHaveBeenCalled();
  });

  it.each([true, false])('calls the shared importer and returns created=%s', async (created) => {
    h.importOrder.mockResolvedValue({
      pedidoId: 'erp-pedido',
      created,
      semEnvio: false,
      skipped: null,
    });

    const response = await POST(request(JSON.stringify({ ...input, orderId: ` ${orderId} ` })));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pedidoId: 'erp-pedido', created });
    expect(h.loadContext).toHaveBeenCalledExactlyOnceWith(h.db.mock.results[0]?.value, 'conta-a');
    expect(h.resolveChannel).toHaveBeenCalledOnce();
    expect(h.importOrder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ integracaoId: 'conta-a', api: expect.anything() }),
      Number(orderId),
    );
    const [deps] = h.importOrder.mock.calls[0]!;
    expect(deps.nowUs).toBe(deps.nowMs * 1000);
  });

  it.each([
    ['seller-mismatch', 'ML_PEDIDO_CONTA_DIVERGENTE'],
    ['no-buyer', 'ML_PEDIDO_INCOMPLETO'],
  ])('reports a skipped order with %s', async (skipped, code) => {
    h.importOrder.mockResolvedValue({ pedidoId: null, created: false, semEnvio: false, skipped });
    const response = await POST(request());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code });
  });

  it.each([
    [upstreamError(404, `/packs/${orderId}`), 404, 'ML_PEDIDO_INDISPONIVEL'],
    [upstreamError(403, `/orders/${orderId}`), 404, 'ML_PEDIDO_INDISPONIVEL'],
    [upstreamError(404, '/shipments/25'), 502, 'ML_HTTP_ERROR'],
    [upstreamError(429, `/orders/${orderId}`), 502, 'ML_HTTP_ERROR'],
    [new OrderItemsIncompleteError(Number(orderId), []), 422, 'ML_PEDIDO_INCOMPLETO'],
    [new MercadoLivreNetworkError('Network error'), 503, 'ML_NETWORK_ERROR'],
    [
      new MercadoLivreReauthRequiredError('refresh_failed', 'Expired grant'),
      409,
      'ML_REAUTH_REQUIRED',
    ],
  ])('maps %s to HTTP %i', async (error, status, code) => {
    h.importOrder.mockRejectedValue(error);
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
  });
});
