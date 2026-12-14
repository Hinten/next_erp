import { describe, expect, it } from 'vitest';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
  mlShipmentSchema,
} from '@delfrance/integrations-mercado-livre';

import {
  classificarPedidoMl,
  ehAplicacaoMlRecusada,
  envioParaClassificar,
  precisaLerEnvio,
  type PedidoMlParaClassificar,
} from './classificar';

/** A paid, not-delivered order with a shipment in `status` — synthetic. */
const pedido = (
  envio: PedidoMlParaClassificar['envio'],
  over: Partial<Omit<PedidoMlParaClassificar, 'envio'>> = {},
): PedidoMlParaClassificar => ({
  orderStatus: 'paid',
  tags: ['paid'],
  temEnvio: true,
  envio,
  ...over,
});
const envio = (status: string | null, logisticType: string | null = 'xd_drop_off') => ({
  status,
  logisticType,
});

describe('classificarPedidoMl', () => {
  it('dispatches a paid order whose shipment is ready_to_ship or handling', () => {
    expect(classificarPedidoMl(pedido(envio('ready_to_ship')))).toEqual({ despachar: true });
    expect(classificarPedidoMl(pedido(envio('handling')))).toEqual({ despachar: true });
    expect(classificarPedidoMl(pedido(envio('ready_to_ship', null)))).toEqual({
      despachar: true,
    });
  });

  it('near misses on the shipment status stay out, each with its motivo', () => {
    const motivo = (status: string | null) => {
      const d = classificarPedidoMl(pedido(envio(status)));
      return d.despachar ? 'despachar' : d.motivo;
    };
    expect(motivo('shipped')).toBe('envio-shipped');
    expect(motivo('delivered')).toBe('envio-delivered');
    expect(motivo('pending')).toBe('envio-pending');
    expect(motivo('cancelled')).toBe('envio-cancelled');
    expect(motivo('not_delivered')).toBe('envio-not_delivered');
    expect(motivo(null)).toBe('envio-sem-status');
    // Exact match: neither case nor whitespace is folded.
    expect(motivo('READY_TO_SHIP')).toBe('envio-READY_TO_SHIP');
    expect(motivo(' handling')).toBe('envio- handling');
  });

  it('leaves out a Full order even when its shipment is ready_to_ship', () => {
    expect(classificarPedidoMl(pedido(envio('ready_to_ship', 'fulfillment')))).toEqual({
      despachar: false,
      motivo: 'fulfillment',
    });
  });

  it('leaves out an order that is not paid, whatever its shipment says', () => {
    for (const status of ['confirmed', 'payment_required', 'cancelled', 'partially_paid']) {
      expect(classificarPedidoMl(pedido(envio('ready_to_ship'), { orderStatus: status }))).toEqual({
        despachar: false,
        motivo: `pedido-${status}`,
      });
    }
    expect(classificarPedidoMl(pedido(envio('handling'), { orderStatus: 'PAID' }))).toEqual({
      despachar: false,
      motivo: 'pedido-PAID',
    });
    expect(classificarPedidoMl(pedido(envio('handling'), { orderStatus: null }))).toEqual({
      despachar: false,
      motivo: 'pedido-sem-status',
    });
  });

  it('leaves out a delivered order and an order with no shipment', () => {
    expect(
      classificarPedidoMl(pedido(envio('ready_to_ship'), { tags: ['paid', 'delivered'] })),
    ).toEqual({ despachar: false, motivo: 'pedido-entregue' });
    // Near miss: `not_delivered` is not `delivered`.
    expect(
      classificarPedidoMl(pedido(envio('ready_to_ship'), { tags: ['paid', 'not_delivered'] })),
    ).toEqual({ despachar: true });
    expect(classificarPedidoMl(pedido(null, { temEnvio: false }))).toEqual({
      despachar: false,
      motivo: 'sem-envio',
    });
  });

  it('never dispatches an order whose shipment it needed but did not read', () => {
    expect(classificarPedidoMl(pedido(null))).toEqual({
      despachar: false,
      motivo: 'envio-nao-lido',
    });
  });
});

describe('precisaLerEnvio', () => {
  it('asks for the shipment only when the search row cannot decide', () => {
    expect(precisaLerEnvio({ orderStatus: 'paid', tags: [], temEnvio: true })).toBe(true);
    expect(precisaLerEnvio({ orderStatus: 'cancelled', tags: [], temEnvio: true })).toBe(false);
    expect(precisaLerEnvio({ orderStatus: 'paid', tags: ['delivered'], temEnvio: true })).toBe(
      false,
    );
    expect(precisaLerEnvio({ orderStatus: 'paid', tags: [], temEnvio: false })).toBe(false);
  });

  it('agrees with the classifier: an order it skips can never be dispatched', () => {
    const linhas: Omit<PedidoMlParaClassificar, 'envio'>[] = [
      { orderStatus: 'cancelled', tags: [], temEnvio: true },
      { orderStatus: 'paid', tags: ['delivered'], temEnvio: true },
      { orderStatus: 'paid', tags: [], temEnvio: false },
    ];
    for (const l of linhas) {
      expect(precisaLerEnvio(l)).toBe(false);
      // Whatever shipment would have come back, the answer is the same.
      expect(classificarPedidoMl({ ...l, envio: envio('ready_to_ship') }).despachar).toBe(false);
    }
  });
});

describe('ehAplicacaoMlRecusada', () => {
  it('recognises invalid_client on a token refresh (HTTP error) and on a reauth error', () => {
    expect(
      ehAplicacaoMlRecusada(
        new MercadoLivreHttpError('ML /oauth/token: 400', 400, {
          error: 'invalid_client',
          message: 'invalid client_id or client_secret',
        }),
      ),
    ).toBe(true);
    expect(
      ehAplicacaoMlRecusada(
        new MercadoLivreReauthRequiredError('refresh_failed', 'x', 400, {
          error: 'invalid_client',
        }),
      ),
    ).toBe(true);
    expect(
      ehAplicacaoMlRecusada(
        new MercadoLivreHttpError('ML /oauth/token: 400', 400, 'invalid_client'),
      ),
    ).toBe(true);
  });

  it('near misses: a dead seller grant or a rejected token is per conta, not the app', () => {
    expect(
      ehAplicacaoMlRecusada(
        new MercadoLivreReauthRequiredError('refresh_failed', 'x', 400, { error: 'invalid_grant' }),
      ),
    ).toBe(false);
    expect(
      ehAplicacaoMlRecusada(
        new MercadoLivreHttpError('ML /orders/search: 401', 401, { error: 'invalid_token' }),
      ),
    ).toBe(false);
    expect(ehAplicacaoMlRecusada(new MercadoLivreNetworkError('ECONNRESET'))).toBe(false);
    // Only ML's own error classes are read: a plain Error saying the words is not evidence.
    expect(ehAplicacaoMlRecusada(new Error('invalid_client'))).toBe(false);
  });
});

describe('envioParaClassificar', () => {
  it('reads the logistics type in the current format', () => {
    const shipment = mlShipmentSchema.parse({
      id: 1,
      status: 'ready_to_ship',
      logistic: { mode: 'me2', type: 'fulfillment' },
    });
    expect(envioParaClassificar(shipment)).toEqual({
      status: 'ready_to_ship',
      logisticType: 'fulfillment',
    });
  });

  it('reads a LEGACY top-level logistic_type, so a legacy Full order is not dispatched', () => {
    const shipment = mlShipmentSchema.parse({
      id: 1,
      status: 'ready_to_ship',
      logistic_type: 'fulfillment',
    });
    const envio = envioParaClassificar(shipment);
    expect(envio.logisticType).toBe('fulfillment');
    expect(classificarPedidoMl(pedido(envio))).toEqual({ despachar: false, motivo: 'fulfillment' });
  });

  it('near miss: a legacy non-Full shipment still dispatches', () => {
    const shipment = mlShipmentSchema.parse({
      id: 1,
      status: 'handling',
      logistic_type: 'xd_drop_off',
    });
    expect(classificarPedidoMl(pedido(envioParaClassificar(shipment)))).toEqual({
      despachar: true,
    });
  });
});
