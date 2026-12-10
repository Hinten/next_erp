import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM, PERMISSOES_IMPORTAR_TIKTOK } from '@delfrance/auth';
import { SHOPEE_PEDIDO_NAO_ENCONTRADO, STATUS_IMPORTACAO_PEDIDO_SHOPEE } from '@delfrance/schemas';

import type {
  importarPedidoShopee,
  ResultadoImportacaoPedidoShopee,
} from '@/lib/shopee/pedidos/importarPedido';

const h = vi.hoisted(() => ({
  db: {},
  verifyIdToken: vi.fn(),
  loadContext: vi.fn(),
  createShopClient: vi.fn(),
  importarPedido: vi.fn<typeof importarPedidoShopee>(),
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
}));
vi.mock('@/lib/shopee/core/shopee', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shopee/core/shopee')>()),
  loadShopeeContext: h.loadContext,
}));
vi.mock('@/lib/shopee/pedidos/importarPedido', () => ({ importarPedidoShopee: h.importarPedido }));

const { POST } = await import('./route');

const CONTA = 'conta-a';
const SHOP_ID = 321;
const ORDER_SN = '260910KjBHUJDM';
const PEDIDO_ID = 'pedido-a';

const criado: ResultadoImportacaoPedidoShopee = {
  kind: 'pedido',
  acao: 'criado',
  orderSn: ORDER_SN,
  pedidoId: PEDIDO_ID,
  orderStatus: 'READY_TO_SHIP',
  itensSemProduto: 0,
  acaoPagamentos: null,
  pagamentosGravados: 0,
  acaoFrete: null,
  pacotesGravados: 0,
  detail: 'criado',
};

function request(body: string, token = true) {
  return new Request('http://localhost:3009/api/marketplace/shopee/importar-pedido', {
    method: 'POST',
    headers: token ? { Authorization: 'Bearer token' } : {},
    body,
  });
}

function importar(body = { integracaoId: CONTA, orderSn: ORDER_SN }) {
  return POST(request(JSON.stringify(body)));
}

beforeEach(() => {
  vi.resetAllMocks();
  h.verifyIdToken.mockResolvedValue({
    uid: 'operador',
    permissions: PERMISSOES_IMPORTAR_TIKTOK.toString(),
  });
  h.loadContext.mockResolvedValue({
    integracaoId: CONTA,
    conta: { shop_id: SHOP_ID },
    createShopClient: h.createShopClient,
  });
  h.createShopClient.mockReturnValue({ shop: SHOP_ID });
  h.importarPedido.mockResolvedValue(criado);
});

describe('POST /api/marketplace/shopee/importar-pedido', () => {
  it('requires a token and the full marketplace order import mask', async () => {
    expect((await POST(request('{}', false))).status).toBe(401);
    h.verifyIdToken.mockResolvedValue({
      uid: 'operador',
      permissions: PERM.pedido.write.toString(),
    });
    expect((await importar()).status).toBe(403);
    expect(h.loadContext).not.toHaveBeenCalled();
    expect(h.importarPedido).not.toHaveBeenCalled();
  });

  it.each([
    '{',
    'null',
    JSON.stringify({ integracaoId: CONTA, orderSn: '  ' }),
    JSON.stringify({ integracaoId: CONTA, orderSn: 'A,B' }),
    JSON.stringify({ integracaoId: CONTA, orderSn: 'A B' }),
    JSON.stringify({ integracaoId: CONTA, orderSn: 123 }),
    JSON.stringify({ integracaoId: ['a', 'b'], orderSn: ORDER_SN }),
    JSON.stringify({ integracaoId: 'a/b', orderSn: ORDER_SN }),
  ])('rejects invalid input before resolving the shop (%s)', async (body) => {
    expect((await POST(request(body))).status).toBe(400);
    expect(h.loadContext).not.toHaveBeenCalled();
  });

  it('resolves the selected shop on the server and preserves the order number case', async () => {
    const response = await POST(
      request(JSON.stringify({ integracaoId: CONTA, orderSn: ` ${ORDER_SN} `, shopId: 999 })),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      pedidoId: PEDIDO_ID,
      status: STATUS_IMPORTACAO_PEDIDO_SHOPEE.criado,
    });
    expect(h.loadContext).toHaveBeenCalledExactlyOnceWith(h.db, CONTA);
    expect(h.importarPedido).toHaveBeenCalledExactlyOnceWith(
      h.db,
      { integracaoId: CONTA, shopId: SHOP_ID, orderSn: ORDER_SN, nowMs: expect.any(Number) },
      { clientFor: expect.any(Function) },
    );
    const [db, , deps] = h.importarPedido.mock.calls[0]!;
    await expect(deps!.clientFor!(db, CONTA)).resolves.toEqual({ shop: SHOP_ID });
  });

  it('reports a missing shop configuration with the existing Shopee error', async () => {
    h.loadContext.mockResolvedValue({ integracaoId: CONTA, conta: { shop_id: null } });
    const response = await importar();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'SHOPEE_CONTA_SEM_SHOP_ID' });
    expect(h.importarPedido).not.toHaveBeenCalled();
  });

  it('returns a distinct 404 when Shopee has no matching order for this shop', async () => {
    h.importarPedido.mockResolvedValue({
      ...criado,
      acao: 'ignorado-inexistente',
      orderStatus: null,
      pedidoId: null,
    });
    const response = await importar();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      code: SHOPEE_PEDIDO_NAO_ENCONTRADO,
      error: 'Pedido não encontrado na loja Shopee selecionada.',
    });
  });

  it.each([
    [{ acao: 'atualizado' }, STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado],
    [
      { acao: 'ignorado-sem-mudanca', pagamentosGravados: 1 },
      STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado,
    ],
    [
      { acao: 'ignorado-sem-mudanca', acaoFrete: 'atualizado' },
      STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado,
    ],
    [{ acao: 'ignorado-sem-mudanca' }, STATUS_IMPORTACAO_PEDIDO_SHOPEE.semAlteracoes],
    [{ acao: 'ignorado-obsoleto' }, STATUS_IMPORTACAO_PEDIDO_SHOPEE.semAlteracoes],
  ] as const)('reports the result of %j as %s', async (patch, status) => {
    h.importarPedido.mockResolvedValue({ ...criado, ...patch });
    const response = await importar();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pedidoId: PEDIDO_ID, status });
  });
});
