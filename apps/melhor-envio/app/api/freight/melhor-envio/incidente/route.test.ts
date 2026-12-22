import { beforeEach, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { POST } from './route';
import { FreteIncidenteError, PrecoCarrinhoError } from '@/lib/freight/freteIncidente';

const h = vi.hoisted(() => ({ token: vi.fn(), operar: vi.fn() }));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.token }),
  getAdminFirestore: () => ({}),
}));
vi.mock('@/lib/freight/compraIncidente', () => ({ operarFreteIncidente: h.operar }));

const leitura = PERM.frete.read | PERM.pedido.read;
const compra = { pedidoId: 'p', incidenteId: 'i', acao: 'retomar', confirmacao: 'codigo' };
function enviar(mask: bigint, body: unknown = compra) {
  h.token.mockResolvedValue({ uid: 'u', permissions: mask.toString() });
  return POST(
    new Request('https://example.org/incidente', {
      method: 'POST',
      headers: { authorization: 'Bearer test' },
      body: JSON.stringify(body),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  h.operar.mockResolvedValue({ tipo: 'situacao', id: 'id', gerado: true, codigo: 'A' });
});
it.each([
  PERM.pedido.write | PERM.frete.read,
  leitura,
  leitura | PERM.frete.write,
  PERM.pedido.read | PERM.pedido.write,
])('denies missing read or edit permissions (%s)', async (mask) => {
  expect((await enviar(mask)).status).toBe(403);
  expect(h.operar).not.toHaveBeenCalled();
});
it('permits read-only status but requires edit access for payment', async () => {
  expect(
    (await enviar(leitura, { acao: 'consultar', pedidoId: 'p', incidenteId: 'i' })).status,
  ).toBe(200);
  expect((await enviar(leitura | PERM.pedido.write)).status).toBe(200);
  expect(h.operar).toHaveBeenLastCalledWith({}, compra, 'u', expect.any(Number));
});
it('rejects injected provider fields and missing confirmation before processing', async () => {
  for (const body of [
    { ...compra, cartPayload: { reverse: false } },
    { ...compra, confirmacao: null },
    { ...compra, incidenteId: 'i/x' },
  ])
    expect((await enviar(leitura | PERM.pedido.write, body)).status).toBe(400);
  expect(h.operar).not.toHaveBeenCalled();
});
it('sends the cart and quote prices with a price refusal, and nothing extra otherwise', async () => {
  const detalhes = { precoCarrinho: 23.5, precoCotado: 20, seguroCarrinho: null };
  h.operar.mockRejectedValueOnce(new PrecoCarrinhoError('caro', detalhes));
  const caro = await enviar(leitura | PERM.pedido.write);
  expect(caro.status).toBe(409);
  expect(await caro.json()).toEqual({ error: 'caro', code: 'ME_INCIDENTE', ...detalhes });
  h.operar.mockRejectedValueOnce(new FreteIncidenteError('outro'));
  const outro = await enviar(leitura | PERM.pedido.write);
  expect(await outro.json()).toEqual({ error: 'outro', code: 'ME_INCIDENTE' });
});
