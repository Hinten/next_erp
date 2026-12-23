import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { ESTADO_FRETE, ESTADO_PEDIDO } from '@delfrance/schemas';
import { MelhorEnvioHttpError, MelhorEnvioTimeoutError } from '@delfrance/integrations-freight-br';

import { FirestoreFake } from '@/lib/freight/testing/fakeFirestore';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  loadCtx: vi.fn(),
  getOrder: vi.fn(),
  db: { atual: null as unknown },
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db.atual,
}));
vi.mock('@/lib/freight/melhorEnvio', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/freight/melhorEnvio')>()),
  loadMelhorEnvioContext: h.loadCtx,
}));

const { GET } = await import('./route');

const consultar = (query = '?pedidoId=ped-1', headers: Record<string, string> = AUTH) =>
  GET(
    new Request(`http://localhost:3005/api/freight/melhor-envio/situacao-etiqueta${query}`, {
      headers,
    }),
  );
const AUTH = { authorization: 'Bearer t' };
const FRETE = {
  printLabelId: 'old-label',
  estado: ESTADO_FRETE.cancelado,
  integracaoFreteOuterRef: 'documents/int_frete/int-1',
};

let fake: FirestoreFake;
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  fake = new FirestoreFake();
  h.db.atual = fake.comoFirestore();
  fake.semear('pedidos/ped-1', { estado: ESTADO_PEDIDO.pago, freteInicial: FRETE });
  h.verifyIdToken.mockResolvedValue({
    uid: 'u1',
    permissions: (PERM.frete.read | PERM.pedido.write).toString(),
  });
  h.getOrder.mockResolvedValue({ id: 'old-label', canceled_at: 'x', tracking: 'ME1BR' });
  h.loadCtx.mockResolvedValue({ intFreteId: 'int-1', api: { getOrder: h.getOrder } });
});

describe('GET /api/freight/melhor-envio/situacao-etiqueta', () => {
  it("asks about the pedido's OWN label and account, ignoring ids in the query", async () => {
    const res = await consultar('?pedidoId=ped-1&printLabelId=forged&intFreteId=int-9');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      printLabelId: 'old-label',
      situacao: 'cancelada',
      tracking: 'ME1BR',
      impedimento: null,
    });
    expect(h.getOrder.mock.calls).toEqual([['old-label']]);
    expect(h.loadCtx.mock.calls[0]?.[1]).toBe('int-1');
  });

  it.each([
    ['cancelled pedido', ESTADO_PEDIDO.cancelado, ESTADO_FRETE.cancelado],
    ['goods out', ESTADO_PEDIDO.pago, ESTADO_FRETE.postado],
  ])('says why a %s may not get another label', async (_r, estado, estadoFrete) => {
    fake.semear('pedidos/ped-1', { estado, freteInicial: { ...FRETE, estado: estadoFrete } });
    const corpo = (await (await consultar()).json()) as { impedimento: unknown };
    expect(corpo.impedimento).toEqual(expect.any(String));
  });

  it('a pedido with no label is answered without calling Melhor Envio', async () => {
    fake.semear('pedidos/ped-1', { freteInicial: { ...FRETE, printLabelId: null } });
    expect(await (await consultar()).json()).toMatchObject({ printLabelId: null, situacao: null });
    expect(h.loadCtx).not.toHaveBeenCalled();
  });

  it.each([
    ['404', new MelhorEnvioHttpError('x', 404, null), 502],
    ['timeout', new MelhorEnvioTimeoutError('x', { operacao: 'getOrder', timeoutMs: 1 }), 504],
  ])('⚠️ an unreadable label (%s) is an error, never a situation', async (_r, erro, status) => {
    h.getOrder.mockRejectedValue(erro);
    const res = await consultar();
    expect(res.status).toBe(status);
    expect(await res.json()).not.toHaveProperty('situacao');
  });

  it('refuses a caller who may not buy, a bad id and an unknown pedido', async () => {
    expect((await consultar('?pedidoId=ped-1', {})).status).toBe(401);
    expect((await consultar('')).status).toBe(400);
    expect((await consultar('?pedidoId=a%2Fb')).status).toBe(400);
    expect((await consultar('?pedidoId=nao-existe')).status).toBe(404);
    h.verifyIdToken.mockResolvedValue({ uid: 'u1', permissions: PERM.frete.read.toString() });
    expect((await consultar()).status).toBe(403);
    expect(h.getOrder).not.toHaveBeenCalled();
  });
});
