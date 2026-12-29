/** Which orders a devolução is about — every id is a MOCK. */
import { describe, expect, it } from 'vitest';
import { mlClaimReturnSchema } from '@delfrance/integrations-mercado-livre';
import { ESCOPO_AUDITORIA_DEVOLUCAO, MOTIVO_AUDITORIA_INDISPONIVEL } from '@delfrance/schemas';

import { makeItemEnsureUniqueId } from '../pedidos/orderIds';
import { claimDeOutroPedido, escopoDaDevolucao, type PedidoMlEspelhado } from './escopoAuditoria';

const A = '2000000000000101';
const B = '2000000000000102';
const C = '2000000000000103';
const { pedidos: PEDIDOS, venda: VENDA } = ESCOPO_AUDITORIA_DEVOLUCAO;

const item = (id: string, variation_id: number | null = null) => ({ item: { id, variation_id } });
const pedido = (orderId: string, ...orderItems: unknown[]): PedidoMlEspelhado => ({
  orderId,
  orderItems,
});
const linha = (
  orderId: string,
  mktplaceId: string,
  over: Record<string, unknown> = {},
  index = 0,
) => ({
  ensureUniqueId: makeItemEnsureUniqueId(Number(orderId), mktplaceId, index),
  mktplaceId,
  produtoUid: `prod-${mktplaceId}`,
  quantidade: 1,
  ...over,
});

const TRES = [pedido(A, item('MLB1')), pedido(B, item('MLB2', 77)), pedido(C, item('MLB3'))];
const VENDIDAS = [linha(A, 'MLB1'), linha(B, '77'), linha(C, 'MLB3')];

function escopo(
  devolvidas: unknown[],
  over: {
    pedidos?: PedidoMlEspelhado[];
    vendidas?: unknown[];
    saidas?: unknown;
  } = {},
) {
  return escopoDaDevolucao(over.pedidos ?? TRES, {
    entrada: {
      saidasRelacionadas: 'saidas' in over ? over.saidas : ['venda-1'],
      itens: { x: devolvidas },
    },
    origem: { itens: { x: over.vendidas ?? VENDIDAS } },
  });
}

describe('escopoDaDevolucao', () => {
  it('narrows to the order of the returned item, by variation id when it has one', () => {
    expect(escopo([linha(A, 'MLB1')])).toEqual({ orderIds: [A], escopo: PEDIDOS });
    expect(escopo([linha(B, '77')])).toEqual({ orderIds: [B], escopo: PEDIDOS });
  });

  it('two items returned together are their two orders', () => {
    expect(escopo([linha(A, 'MLB1'), linha(C, 'MLB3')])).toEqual({
      orderIds: [A, C],
      escopo: PEDIDOS,
    });
  });

  it('ignores the lines the form kept at quantity 0', () => {
    expect(escopo([linha(A, 'MLB1'), linha(B, '77', { quantidade: 0 })])).toEqual({
      orderIds: [A],
      escopo: PEDIDOS,
    });
  });

  it('finds the second line of an order by its position', () => {
    const dois = [pedido(A, item('MLB1'), item('MLB9')), pedido(B, item('MLB2'))];
    expect(
      escopo([linha(A, 'MLB9', {}, 1)], { pedidos: dois, vendidas: [linha(A, 'MLB9', {}, 1)] }),
    ).toEqual({
      orderIds: [A],
      escopo: PEDIDOS,
    });
  });

  it('a line with no identity is placed by its listing', () => {
    const semUid = linha(B, '77', { ensureUniqueId: null });
    expect(escopo([semUid]).orderIds).toEqual([B]);
    expect(escopo([semUid], { vendidas: [semUid] }).orderIds).toEqual([B]);
  });

  it('a line sold without a produto, linked only on the devolução, keeps its order', () => {
    // Under NONE: the map key would stand in for the missing produto.
    const semProduto = [
      linha(A, 'MLB1', { produtoUid: null }),
      linha(B, '77', { produtoUid: null }),
    ];
    const devolver = (produtoUid: string, extra: unknown[] = []) =>
      escopoDaDevolucao(TRES, {
        entrada: {
          saidasRelacionadas: ['venda-1'],
          itens: { x: [linha(A, 'MLB1', { produtoUid })] },
        },
        origem: { itens: { NONE: semProduto, y: extra } },
      });
    expect(devolver('novo')).toEqual({ orderIds: [A], escopo: PEDIDOS });
    // … but not when the sale holds that produto in another order.
    expect(devolver('prod-MLB3', [linha(C, 'MLB3')]).escopo).toBe(VENDA);
  });

  it('a line added to the sale by hand does not unsettle an imported one', () => {
    const aMao = { produtoUid: 'prod-MLB1', quantidade: 1 };
    expect(escopo([linha(A, 'MLB1')], { vendidas: [...VENDIDAS, aMao] }).orderIds).toEqual([A]);
  });

  it('is the whole sale when the items span every order, or there is only one', () => {
    expect(escopo(VENDIDAS)).toEqual({ orderIds: [A, B, C], escopo: VENDA });
    expect(escopo([linha(A, 'MLB1')], { pedidos: [pedido(A, item('MLB1'))] })).toEqual({
      orderIds: [A],
      escopo: VENDA,
    });
  });

  it('is the whole sale when no devolução exists in the ERP', () => {
    const origem = { itens: { x: VENDIDAS } };
    expect(escopoDaDevolucao(TRES, { entrada: null, origem })).toEqual({
      orderIds: [A, B, C],
      escopo: VENDA,
    });
  });

  const DOIS_IGUAIS = [pedido(A, item('MLB1')), pedido(B, item('MLB1')), pedido(C, item('MLB3'))];
  it.each<[string, unknown[], Parameters<typeof escopo>[1]?]>([
    ['nothing is returned', []],
    ['an identity matches no order', [linha(A, 'MLB1', { ensureUniqueId: 'outra' })]],
    ['one of two lines cannot be placed', [linha(A, 'MLB1'), linha(B, 'SUMIU')]],
    ['a line has neither identity nor listing', [{ quantidade: 1, produtoUid: 'p' }]],
    [
      'the produto was swapped for one sold in another order',
      [linha(A, 'MLB1', { produtoUid: 'prod-77' })],
    ],
    [
      'the produto was swapped for one the sale holds only on a line added by hand',
      [linha(A, 'MLB1', { produtoUid: 'prod-avulso' })],
      { vendidas: [...VENDIDAS, { produtoUid: 'prod-avulso', quantidade: 1 }] },
    ],
    [
      'the produto was swapped for one the sale does not hold',
      [linha(A, 'MLB1', { produtoUid: 'prod-de-fora' })],
    ],
    ['the same listing is in two orders', [linha(A, 'MLB1')], { pedidos: DOIS_IGUAIS }],
    [
      'the same produto was sold by two listings, in two orders',
      [linha(A, 'MLB1', { produtoUid: 'p' })],
      { vendidas: [linha(A, 'MLB1', { produtoUid: 'p' }), linha(B, '77', { produtoUid: 'p' })] },
    ],
    [
      'the two orders of the same produto are told only by the map key',
      [linha(A, 'MLB1', { produtoUid: null })],
      {
        vendidas: [linha(A, 'MLB1', { produtoUid: null }), linha(B, '77', { produtoUid: null })],
      },
    ],
    [
      'the same produto is in an order the mirror does not hold',
      [linha(A, 'MLB1', { produtoUid: 'p' })],
      {
        vendidas: [linha(A, 'MLB1', { produtoUid: 'p' }), linha('999', 'X', { produtoUid: 'p' })],
      },
    ],
    [
      'an order has no readable items',
      [linha(A, 'MLB1')],
      { pedidos: [TRES[0]!, { orderId: B, orderItems: null }] },
    ],
    [
      'one item of an order has no id',
      [linha(A, 'MLB1')],
      { pedidos: [TRES[0]!, pedido(B, item('MLB2'), { item: null })] },
    ],
    ['the devolução covers two sales', [linha(A, 'MLB1')], { saidas: ['venda-1', 'venda-2'] }],
    ['the devolução names no sale', [linha(A, 'MLB1')], { saidas: null }],
  ])('is the whole sale when %s', (_nome, devolvidas, over) => {
    expect(escopo(devolvidas, over).escopo).toBe(VENDA);
    expect(escopo(devolvidas, over).orderIds).toEqual(
      (over?.pedidos ?? TRES).map((p) => p.orderId),
    );
  });

  it('NEAR MISS: the same produto twice in ONE order still places it', () => {
    const vendidas = [
      linha(A, 'MLB1', { produtoUid: 'p' }),
      linha(A, 'MLB9', { produtoUid: 'p' }, 1),
    ];
    const pedidos = [pedido(A, item('MLB1'), item('MLB9')), pedido(B, item('MLB2'))];
    expect(escopo([vendidas[0]], { pedidos, vendidas })).toEqual({
      orderIds: [A],
      escopo: PEDIDOS,
    });
  });
});

describe('claimDeOutroPedido', () => {
  const claim = (resource: string, id: string) => ({ resource, resource_id: Number(id) });
  const cobre = (...ids: Array<string | null>) => ({
    ok: true as const,
    valor: mlClaimReturnSchema.parse({
      id: 1,
      orders: ids.map((id) => ({ order_id: id === null ? null : Number(id) })),
    }),
  });
  const semDevolucao = { ok: true as const, valor: null };
  const falhou = { ok: false as const, motivo: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal };
  const args = (achadaNoEscopo = false) => ({
    noEscopo: new Set([A]),
    daVenda: new Set([A, B, C]),
    achadaNoEscopo,
  });

  it.each([
    ['its return covers only other orders of the sale', claim('order', B), cobre(B, C)],
    ['… even when the claim itself is on the pack', claim('pack', '500'), cobre(B)],
    ['it has no return and names another order', claim('order', B), semDevolucao],
    ['its return cannot be read and it names another order', claim('order', B), falhou],
    ['its full return names an unknown order, never ours', claim('order', B), cobre(B, '999')],
  ])('drops it when %s', (_nome, c, devolucao) => {
    expect(claimDeOutroPedido(c, devolucao, args())).toBe(true);
  });

  it.each([
    ['its return also covers ours', claim('order', B), cobre(B, A)],
    ['its return names no order, though it names another one', claim('order', B), cobre()],
    ['one order of its return has no id', claim('order', B), cobre(B, null)],
    ['it is on our order', claim('order', A), semDevolucao],
    ['it is a pack claim with no return', claim('pack', '500'), semDevolucao],
    ['it is a shipment claim whose return cannot be read', claim('shipment', '9'), falhou],
    ['it names an order the sale does not know', claim('order', '999'), semDevolucao],
    ['its return names an order the sale does not know', claim('pack', '500'), cobre(B, '999')],
  ])('keeps it when %s', (_nome, c, devolucao) => {
    expect(claimDeOutroPedido(c, devolucao, args())).toBe(false);
  });

  it('keeps a claim ML itself returned for our order, unless its return says otherwise', () => {
    expect(claimDeOutroPedido(claim('order', B), semDevolucao, args(true))).toBe(false);
    expect(claimDeOutroPedido(claim('order', B), cobre(B), args(true))).toBe(true);
  });
});
