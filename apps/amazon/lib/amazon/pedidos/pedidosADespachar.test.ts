/**
 * The pure half of the "pedidos a despachar" report: the tolerant row reader,
 * the classifier (each near miss stays OUT) and the pedido id. Rows are
 * synthetic, built in test code — no buyer field anywhere.
 */
import { describe, expect, it } from 'vitest';
import { planejarDespachoDaConta } from '@delfrance/data/admin/cli';

import { makePedidoIdAmazon } from './orderIds';
import {
  DEFINICAO_DESPACHO_AMAZON,
  type LinhaADespacharAmazon,
  USAGE_DESPACHO_AMAZON,
  classificarPedidoAmazon,
  lerLinhaADespacharAmazon,
  lerPaginaADespacharAmazon,
  pedidoADespacharAmazon,
} from './pedidosADespachar';

const CONTA = 'conta-1';
const PEDIDO_A = '111-0000000-0000001';
const PEDIDO_B = '111-0000000-0000002';
const ENVIAR_ATE = '2027-01-17T02:59:59Z';

/**
 * A synthetic `searchOrders` row with the FULFILLMENT block only;
 * `'ausente'` leaves the block out.
 */
function linhaWire(
  orderId: unknown,
  fulfillment: Record<string, unknown> | null | 'ausente' = {
    fulfillmentStatus: 'UNSHIPPED',
    fulfilledBy: 'MERCHANT',
    shipByWindow: { earliestDateTime: '2027-01-15T03:00:00Z', latestDateTime: ENVIAR_ATE },
  },
): Record<string, unknown> {
  const linha: Record<string, unknown> = { orderId, createdTime: '2027-01-14T12:00:00Z' };
  if (fulfillment !== 'ausente') linha.fulfillment = fulfillment;
  return linha;
}

function linha(over: Partial<LinhaADespacharAmazon> = {}): LinhaADespacharAmazon {
  return {
    orderId: PEDIDO_A,
    fulfillmentStatus: 'UNSHIPPED',
    fulfilledBy: 'MERCHANT',
    enviarAte: null,
    ...over,
  };
}

describe('lerLinhaADespacharAmazon', () => {
  it('reads the order id, the status, the channel and the ship-by instant', () => {
    expect(lerLinhaADespacharAmazon(linhaWire(PEDIDO_A))).toEqual({
      orderId: PEDIDO_A,
      fulfillmentStatus: 'UNSHIPPED',
      fulfilledBy: 'MERCHANT',
      enviarAte: ENVIAR_ATE,
    });
  });

  it('a row without a usable orderId is null (the page counts it)', () => {
    for (const bruta of [
      null,
      'x',
      7,
      [],
      linhaWire(undefined),
      linhaWire(111),
      linhaWire(''),
      // Near misses of the 3-7-7 grammar the pedido id needs.
      linhaWire('111-0000000-000000'),
      linhaWire(' 111-0000000-0000001'),
      linhaWire('111-0000000-0000001/x'),
    ]) {
      expect(lerLinhaADespacharAmazon(bruta), JSON.stringify(bruta)).toBeNull();
    }
  });

  it('a missing fulfillment block, or non-string fields, read as null — never a throw', () => {
    expect(lerLinhaADespacharAmazon(linhaWire(PEDIDO_A, 'ausente'))).toEqual({
      orderId: PEDIDO_A,
      fulfillmentStatus: null,
      fulfilledBy: null,
      enviarAte: null,
    });
    expect(lerLinhaADespacharAmazon(linhaWire(PEDIDO_A, null))?.fulfillmentStatus).toBeNull();
    expect(
      lerLinhaADespacharAmazon(
        linhaWire(PEDIDO_A, { fulfillmentStatus: 1, fulfilledBy: ['MERCHANT'], shipByWindow: 'x' }),
      ),
    ).toEqual({ orderId: PEDIDO_A, fulfillmentStatus: null, fulfilledBy: null, enviarAte: null });
  });

  it('keeps the ship-by value only when it is an ISO-8601 instant with an offset', () => {
    const com = (latestDateTime: unknown) =>
      lerLinhaADespacharAmazon(
        linhaWire(PEDIDO_A, {
          fulfillmentStatus: 'UNSHIPPED',
          fulfilledBy: 'MERCHANT',
          shipByWindow: { latestDateTime },
        }),
      )?.enviarAte;
    expect(com('2027-01-17T02:59:59.123Z')).toBe('2027-01-17T02:59:59.123Z');
    expect(com('2027-01-16T23:59:59-03:00')).toBe('2027-01-16T23:59:59-03:00');
    // Near misses: no offset, a date only, free text, a number.
    expect(com('2027-01-17T02:59:59')).toBeNull();
    expect(com('2027-01-17')).toBeNull();
    expect(com('amanhã')).toBeNull();
    expect(com(1_800_000_000_000)).toBeNull();
  });
});

describe('classificarPedidoAmazon', () => {
  it('UNSHIPPED and PARTIALLY_SHIPPED, merchant-fulfilled, are to ship', () => {
    expect(classificarPedidoAmazon(linha())).toEqual({ despachar: true });
    expect(classificarPedidoAmazon(linha({ fulfillmentStatus: 'PARTIALLY_SHIPPED' }))).toEqual({
      despachar: true,
    });
  });

  it('every other known status is out, counted by its lower-cased name', () => {
    for (const [status, motivo] of [
      ['PENDING', 'status-pending'],
      ['PENDING_AVAILABILITY', 'status-pending_availability'],
      ['SHIPPED', 'status-shipped'],
      ['CANCELLED', 'status-cancelled'],
      ['UNFULFILLABLE', 'status-unfulfillable'],
    ] as const) {
      expect(classificarPedidoAmazon(linha({ fulfillmentStatus: status })), status).toEqual({
        despachar: false,
        motivo,
      });
    }
  });

  it('NEAR MISS: the v0 casing, a padded value or an absent status is status-desconhecido', () => {
    for (const status of [
      'Unshipped',
      'unshipped',
      ' UNSHIPPED',
      'UNSHIPPED ',
      'PartiallyShipped',
      'INVOICE_UNCONFIRMED',
      '',
      null,
    ]) {
      expect(classificarPedidoAmazon(linha({ fulfillmentStatus: status })), String(status)).toEqual(
        {
          despachar: false,
          motivo: 'status-desconhecido',
        },
      );
    }
  });

  it('the status is decided first: a shipped FBA order counts as shipped, not as afn', () => {
    expect(
      classificarPedidoAmazon(linha({ fulfillmentStatus: 'SHIPPED', fulfilledBy: 'AMAZON' })),
    ).toEqual({ despachar: false, motivo: 'status-shipped' });
  });

  it('an AMAZON-fulfilled order to ship is afn; a missing or unknown channel is out too', () => {
    expect(classificarPedidoAmazon(linha({ fulfilledBy: 'AMAZON' }))).toEqual({
      despachar: false,
      motivo: 'afn',
    });
    for (const fulfilledBy of [null, 'Merchant', 'MFN', 'AFN', ' MERCHANT', '']) {
      expect(classificarPedidoAmazon(linha({ fulfilledBy })), String(fulfilledBy)).toEqual({
        despachar: false,
        motivo: 'fulfilled-by-desconhecido',
      });
    }
  });
});

describe('pedidoADespacharAmazon and lerPaginaADespacharAmazon', () => {
  it('the pedido id is the importer’s deterministic digest of conta and order', () => {
    const p = pedidoADespacharAmazon(CONTA, linha({ enviarAte: ENVIAR_ATE }));
    expect(p).toEqual({
      chave: PEDIDO_A,
      pedidoId: makePedidoIdAmazon(CONTA, PEDIDO_A),
      decisao: { despachar: true },
      fulfillmentStatus: 'UNSHIPPED',
      enviarAte: ENVIAR_ATE,
    });
    expect(p.pedidoId).toMatch(/^[0-9a-f]{64}$/);
    // Another conta, the same order: another pedido.
    expect(pedidoADespacharAmazon('conta-2', linha()).pedidoId).not.toBe(p.pedidoId);
  });

  it('a page counts the unusable rows and keeps the rest, in order', () => {
    const pagina = lerPaginaADespacharAmazon(CONTA, [
      linhaWire(PEDIDO_A),
      linhaWire(undefined),
      null,
      linhaWire(PEDIDO_B, { fulfillmentStatus: 'SHIPPED', fulfilledBy: 'MERCHANT' }),
    ]);
    expect(pagina.linhasInvalidas).toBe(2);
    expect(pagina.pedidos.map((p) => [p.chave, p.decisao])).toEqual([
      [PEDIDO_A, { despachar: true }],
      [PEDIDO_B, { despachar: false, motivo: 'status-shipped' }],
    ]);
  });

  it('feeds the shared planner: create vs update by existence, the rest counted by motivo', () => {
    const { pedidos } = lerPaginaADespacharAmazon(CONTA, [
      linhaWire(PEDIDO_A),
      linhaWire(PEDIDO_B, { fulfillmentStatus: 'PARTIALLY_SHIPPED', fulfilledBy: 'MERCHANT' }),
      linhaWire('111-0000000-0000003', { fulfillmentStatus: 'UNSHIPPED', fulfilledBy: 'AMAZON' }),
      linhaWire('111-0000000-0000004', { fulfillmentStatus: 'Unshipped', fulfilledBy: 'MERCHANT' }),
    ]);
    const plano = planejarDespachoDaConta(pedidos, new Set([makePedidoIdAmazon(CONTA, PEDIDO_B)]));
    expect(plano).toMatchObject({
      encontrados: 4,
      aDespachar: 2,
      criar: 1,
      atualizar: 1,
      ignoradosPorMotivo: { afn: 1, 'status-desconhecido': 1 },
    });
  });
});

describe('the operator texts', () => {
  it('name placeholders only, never a real project or conta', () => {
    expect(USAGE_DESPACHO_AMAZON).toContain('--project <project-id>');
    expect(USAGE_DESPACHO_AMAZON).toContain('--conta <integracaoId>');
    expect(USAGE_DESPACHO_AMAZON).not.toMatch(/--apply\b(?! não)/);
    expect(DEFINICAO_DESPACHO_AMAZON).toMatch(/UNSHIPPED ou PARTIALLY_SHIPPED/);
    expect(DEFINICAO_DESPACHO_AMAZON).toMatch(/MERCHANT/);
  });
});
