/**
 * Pure Melhor Envio label-state rules shared by purchases and notifications.
 */
import { ESTADO_FRETE, freteComCheckoutConcluido, type EstadoFrete } from '@delfrance/schemas';

/** ME order status → the legacy `EstadoFrete` mapping. */
export function meStatusToEstadoFrete(status: string | null | undefined): EstadoFrete | null {
  switch (status) {
    case 'delivered':
      return ESTADO_FRETE.entregue;
    case 'released':
      return null;
    case 'posted':
    case 'received':
      return ESTADO_FRETE.postado;
    case 'canceled':
    case 'cancelled':
      return ESTADO_FRETE.cancelado;
    case 'suspended':
    case 'paused':
      return ESTADO_FRETE.suspenso;
    case 'undelivered':
      return ESTADO_FRETE.falhaNaEntrega;
    case null:
    case undefined:
    default:
      return null;
  }
}

/**
 * Melhor Envio statuses a label holds BEFORE it leaves the sender. They map to
 * no freight state on purpose: `pending` is an unpaid cart item (the
 * `order.created` event) and `released` is a paid one, which Melhor Envio keeps
 * through `order.generated` and `order.ready-to-print`.
 *
 * They are named so that "not mapped" stays reserved for a status this code
 * has never seen. From 2026-12-14 to 2026-12-18, 10 of the 75 production
 * deliveries were reported as unmapped, and every one of them was `pending`, so
 * a genuinely new status would have been lost in that noise.
 */
export const STATUS_ME_ANTES_DA_POSTAGEM = ['pending', 'released'] as const;
export type StatusMeAntesDaPostagem = (typeof STATUS_ME_ANTES_DA_POSTAGEM)[number];

/** Exact match only: `Pending`, `released ` or `generated` are NOT known statuses. */
export function ehStatusMeAntesDaPostagem(
  status: string | null | undefined,
): status is StatusMeAntesDaPostagem {
  return (STATUS_ME_ANTES_DA_POSTAGEM as readonly unknown[]).includes(status);
}

/** Raw Firestore states are tolerant; only these two exact states are terminal. */
export function ehEstadoFreteTerminal(
  estado: unknown,
): estado is typeof ESTADO_FRETE.entregue | typeof ESTADO_FRETE.cancelado {
  return estado === ESTADO_FRETE.entregue || estado === ESTADO_FRETE.cancelado;
}

/**
 * Reset provider states belonging to an earlier shipment when installing a
 * NEW anchor. Null means the stored state does not need a reset.
 *
 * A canceled shipment has not necessarily moved stock: `iniciado` keeps that
 * effect until purchase finalization succeeds. The other provider states and their reset
 * already have the same physical-stock effect.
 */
export function estadoAoAncorarNovaEtiqueta(estadoAtual: unknown): EstadoFrete | null {
  switch (estadoAtual) {
    case ESTADO_FRETE.cancelado:
      return ESTADO_FRETE.iniciado;
    case ESTADO_FRETE.postado:
    case ESTADO_FRETE.entregue:
    case ESTADO_FRETE.suspenso:
    case ESTADO_FRETE.falhaNaEntrega:
      return ESTADO_FRETE.aguardandoPostagem;
    default:
      return null;
  }
}

/**
 * Select the purchase's final state from its transaction-fresh pedido.
 *
 * A fresh anchor resets states belonging to the previous shipment (#1801).
 * Any posted or terminal state seen here therefore belongs to the anchored
 * label, including a webhook that arrived after the final provider fetch.
 *
 * The default (`aguardandoPostagem`: bought, not posted) never replaces an
 * estado that is already past it in the warehouse: `postado`, or a saved
 * checkout (`freteComCheckoutConcluido`: `checkFinalizado`,
 * `aguardandoRetirada`). A label bought AFTER the checkout used to put the
 * pedido back to `aguardandoPostagem`, and the `/inicio` counters then showed
 * it under "Faltam" although it was checked out (Shopee and Amazon already
 * refuse that downgrade with their ladders). A real provider status still moves
 * it forward (`posted` → `postado`, `delivered` → `entregue`, …).
 */
export function resolverEstadoFinalCompraEtiqueta(
  estadoAtual: unknown,
  statusMe: string | null | undefined,
): EstadoFrete {
  if (ehEstadoFreteTerminal(estadoAtual)) return estadoAtual;
  const candidato = meStatusToEstadoFrete(statusMe) ?? ESTADO_FRETE.aguardandoPostagem;
  if (candidato === ESTADO_FRETE.aguardandoPostagem) {
    if (estadoAtual === ESTADO_FRETE.postado) return ESTADO_FRETE.postado;
    if (freteComCheckoutConcluido(estadoAtual)) return estadoAtual;
  }
  return candidato;
}
