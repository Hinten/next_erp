import { describe, expect, it } from 'vitest';
import { efeitoEstoquePedido, ESTADO_FRETE, ESTADO_PEDIDO } from '@delfrance/schemas';

import {
  ehEstadoFreteTerminal,
  ehStatusMeAntesDaPostagem,
  estadoAoAncorarNovaEtiqueta,
  meStatusToEstadoFrete,
  resolverEstadoFinalCompraEtiqueta,
  STATUS_ME_ANTES_DA_POSTAGEM,
} from './estadoEtiqueta';

describe('ehStatusMeAntesDaPostagem', () => {
  it.each(['pending', 'released'])('knows %s as a status before posting', (status) => {
    expect(ehStatusMeAntesDaPostagem(status)).toBe(true);
  });

  it.each([
    'Pending',
    'RELEASED',
    'pending ',
    ' released',
    'generated',
    'created',
    'posted',
    'expired',
    '',
    null,
    undefined,
  ])('does not know %j (exact match only)', (status) => {
    expect(ehStatusMeAntesDaPostagem(status)).toBe(false);
  });

  // A known pre-posting status must never also move the freight state, or the
  // early no-op in the webhook path would hide a real transition.
  it('is disjoint from the freight-state map', () => {
    for (const status of STATUS_ME_ANTES_DA_POSTAGEM) {
      expect(meStatusToEstadoFrete(status)).toBeNull();
    }
  });
});

describe('meStatusToEstadoFrete', () => {
  it('preserves the complete legacy status map', () => {
    expect(meStatusToEstadoFrete('delivered')).toBe('entregue');
    expect(meStatusToEstadoFrete('posted')).toBe('postado');
    expect(meStatusToEstadoFrete('received')).toBe('postado');
    expect(meStatusToEstadoFrete('released')).toBeNull();
    expect(meStatusToEstadoFrete('canceled')).toBe('cancelado');
    expect(meStatusToEstadoFrete('cancelled')).toBe('cancelado');
    expect(meStatusToEstadoFrete('suspended')).toBe('suspenso');
    expect(meStatusToEstadoFrete('paused')).toBe('suspenso');
    expect(meStatusToEstadoFrete('undelivered')).toBe('falhaNaEntrega');
    expect(meStatusToEstadoFrete('created')).toBeNull();
    expect(meStatusToEstadoFrete(null)).toBeNull();
  });
});

describe('ehEstadoFreteTerminal', () => {
  it.each(Object.values(ESTADO_FRETE))('classifies the exact state %s', (estado) => {
    expect(ehEstadoFreteTerminal(estado)).toBe(
      estado === ESTADO_FRETE.entregue || estado === ESTADO_FRETE.cancelado,
    );
  });

  it.each([[null], [undefined], [''], ['delivered'], ['cancelled'], [{}], [[]]])(
    'does not interpret malformed or provider values as terminal: %j',
    (estado) => {
      expect(ehEstadoFreteTerminal(estado)).toBe(false);
    },
  );
});

describe('resolverEstadoFinalCompraEtiqueta', () => {
  it.each([ESTADO_FRETE.entregue, ESTADO_FRETE.cancelado])(
    'preserves terminal %s against every provider status',
    (estado) => {
      for (const status of [
        'posted',
        'received',
        'delivered',
        'canceled',
        'suspended',
        'undelivered',
        'released',
        'unknown',
        null,
        undefined,
      ]) {
        expect(resolverEstadoFinalCompraEtiqueta(estado, status)).toBe(estado);
      }
    },
  );

  it.each(['released', 'created', 'unknown', null, undefined])(
    'never moves postado backwards for provider status %s',
    (status) => {
      expect(resolverEstadoFinalCompraEtiqueta(ESTADO_FRETE.postado, status)).toBe(
        ESTADO_FRETE.postado,
      );
    },
  );

  it.each([
    ['posted', ESTADO_FRETE.postado],
    ['received', ESTADO_FRETE.postado],
    ['delivered', ESTADO_FRETE.entregue],
    ['canceled', ESTADO_FRETE.cancelado],
    ['cancelled', ESTADO_FRETE.cancelado],
    ['suspended', ESTADO_FRETE.suspenso],
    ['paused', ESTADO_FRETE.suspenso],
    ['undelivered', ESTADO_FRETE.falhaNaEntrega],
  ])('still applies the provider transition %s', (status, esperado) => {
    expect(resolverEstadoFinalCompraEtiqueta(ESTADO_FRETE.postado, status)).toBe(esperado);
    expect(resolverEstadoFinalCompraEtiqueta(ESTADO_FRETE.aguardandoPostagem, status)).toBe(
      esperado,
    );
  });

  describe('a label bought AFTER the checkout keeps the pedido checked out', () => {
    const ESTADOS_DO_CHECKOUT = [ESTADO_FRETE.checkFinalizado, ESTADO_FRETE.aguardandoRetirada];

    it.each(ESTADOS_DO_CHECKOUT)(
      'keeps %s when Melhor Envio has not posted yet (no downgrade to aguardandoPostagem)',
      (estado) => {
        for (const status of ['released', 'created', 'unknown', null, undefined]) {
          expect(resolverEstadoFinalCompraEtiqueta(estado, status), String(status)).toBe(estado);
        }
      },
    );

    it.each([
      ['posted', ESTADO_FRETE.postado],
      ['received', ESTADO_FRETE.postado],
      ['delivered', ESTADO_FRETE.entregue],
      ['canceled', ESTADO_FRETE.cancelado],
      ['suspended', ESTADO_FRETE.suspenso],
      ['undelivered', ESTADO_FRETE.falhaNaEntrega],
    ])('⚠️ NEAR-MISS: a real provider status %s still moves it forward', (status, esperado) => {
      for (const estado of ESTADOS_DO_CHECKOUT) {
        expect(resolverEstadoFinalCompraEtiqueta(estado, status), estado).toBe(esperado);
      }
    });

    it.each([
      ESTADO_FRETE.iniciado,
      ESTADO_FRETE.aguardandoNFe,
      ESTADO_FRETE.despachoAutorizado,
      ESTADO_FRETE.emSeparacao,
      ESTADO_FRETE.empacotado,
      ESTADO_FRETE.aguardandoPostagem,
    ])(
      '⚠️ NEAR-MISS: before the checkout, %s still goes to aguardandoPostagem (label first)',
      (estado) => {
        expect(resolverEstadoFinalCompraEtiqueta(estado, 'released')).toBe(
          ESTADO_FRETE.aguardandoPostagem,
        );
        expect(resolverEstadoFinalCompraEtiqueta(estado, null)).toBe(
          ESTADO_FRETE.aguardandoPostagem,
        );
      },
    );

    it.each(['CheckFinalizado', ' checkFinalizado', 'checkFinalizado ', 'aguardandoretirada'])(
      '⚠️ NEAR-MISS: a stored value that only resembles a checkout estado (%j) is not one',
      (estado) => {
        expect(resolverEstadoFinalCompraEtiqueta(estado, 'released')).toBe(
          ESTADO_FRETE.aguardandoPostagem,
        );
      },
    );
  });

  it.each([[null], [undefined], [{}], [[]], [42], ['legacy-unknown']])(
    'tolerates malformed stored state %j',
    (estado) => {
      expect(resolverEstadoFinalCompraEtiqueta(estado, 'released')).toBe(
        ESTADO_FRETE.aguardandoPostagem,
      );
      expect(resolverEstadoFinalCompraEtiqueta(estado, 'posted')).toBe(ESTADO_FRETE.postado);
    },
  );

  it('does not normalize provider status casing or whitespace', () => {
    expect(meStatusToEstadoFrete('POSTED')).toBeNull();
    expect(meStatusToEstadoFrete(' posted ')).toBeNull();
    expect(meStatusToEstadoFrete(undefined)).toBeNull();
  });
});

describe('estadoAoAncorarNovaEtiqueta', () => {
  it.each([
    [ESTADO_FRETE.postado, ESTADO_FRETE.aguardandoPostagem],
    [ESTADO_FRETE.entregue, ESTADO_FRETE.aguardandoPostagem],
    [ESTADO_FRETE.cancelado, ESTADO_FRETE.iniciado],
    [ESTADO_FRETE.suspenso, ESTADO_FRETE.aguardandoPostagem],
    [ESTADO_FRETE.falhaNaEntrega, ESTADO_FRETE.aguardandoPostagem],
  ])('resets previous-shipment %s to %s', (estado, esperado) => {
    expect(estadoAoAncorarNovaEtiqueta(estado)).toBe(esperado);
  });

  it.each([
    [ESTADO_FRETE.empacotado],
    [ESTADO_FRETE.emSeparacao],
    [ESTADO_FRETE.iniciado],
    [null],
    [undefined],
    ['legacy-unknown'],
    [{}],
    [[]],
  ])('preserves other or unreadable state %j', (estado) => {
    expect(estadoAoAncorarNovaEtiqueta(estado)).toBeNull();
  });

  it.each([
    ESTADO_FRETE.postado,
    ESTADO_FRETE.entregue,
    ESTADO_FRETE.cancelado,
    ESTADO_FRETE.suspenso,
    ESTADO_FRETE.falhaNaEntrega,
  ])('keeps the stock effect while anchoring over %s, even before checkout', (estado) => {
    const reset = estadoAoAncorarNovaEtiqueta(estado);
    for (const jaMovimentado of [false, true]) {
      const input = {
        estado: ESTADO_PEDIDO.pago,
        ehSaida: true,
        movimentaEstoque: true,
        movimentaIndisponivelEstoque: true,
        jaMovimentado,
      };
      expect(efeitoEstoquePedido({ ...input, estadoFrete: reset })).toEqual(
        efeitoEstoquePedido({ ...input, estadoFrete: estado }),
      );
    }
  });
});

describe('fresh-anchor normalization and stock', () => {
  it.each([false, true])(
    'has the same stock effect before and after normalization (already moved: %s)',
    (jaMovimentado) => {
      const input = {
        estado: ESTADO_PEDIDO.pago,
        ehSaida: true,
        movimentaEstoque: true,
        movimentaIndisponivelEstoque: true,
        jaMovimentado,
      };
      expect(
        efeitoEstoquePedido({ ...input, estadoFrete: ESTADO_FRETE.aguardandoPostagem }),
      ).toEqual(efeitoEstoquePedido({ ...input, estadoFrete: ESTADO_FRETE.postado }));
    },
  );
});
