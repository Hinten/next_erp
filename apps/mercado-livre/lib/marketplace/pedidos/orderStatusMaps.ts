/**
 * Mercado Livre → ERP status maps for the order-import pipeline. Ports three
 * legacy switches onto our schema's enum values:
 *  - `STATUS_ORDER_ML.estadoPedido` (order → pedido state)
 *    `.old/packages/canais_de_venda/mercado_livre/lib/src/models.dart:2403-2436`
 *  - `MERCADOLIVREPAYMENT_STATUS.toStatusPagamento` (payment → pagamento status)
 *    `.old/packages/canais_de_venda/mercado_livre/lib/src/models.dart:4226-4247`
 *  - `STATUS_SHIPPMENT_MERCADO_LIVRE.toEstadoFrete` +
 *    `MercadoLivreShipping.toEstadoFrete` (shipment → frete state, substatus-aware)
 *    `.old/packages/canais_de_venda/mercado_livre/lib/src/models.dart:5095-5116,
 *    5340-5362`
 *
 * All three are pure switches over raw strings — no IO. Each one is
 * deliberately MORE tolerant of an unrecognized value than its legacy
 * counterpart (documented per-function below) EXCEPT the payment-status map,
 * which is deliberately STRICTER (throws) — money correctness outranks
 * import availability there.
 */
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  STATUS_PAGAMENTO,
  type EstadoFrete,
  type EstadoPedido,
  type StatusPagamento,
} from '@delfrance/schemas';

/**
 * ML order `status` → `EstadoPedido`. Mirrors `STATUS_ORDER_ML.estadoPedido`
 * (models.dart:2403-2436).
 *
 * Deviation from legacy: legacy's own `STATUS_ORDER_ML.fromValue` THROWS on an
 * unrecognized raw status before this switch ever runs — in Dart the switch's
 * `default` branch (→ `iniciado`) is effectively dead code, since `this` is
 * already a validated enum member by the time `estadoPedido` runs. This port
 * is deliberately tolerant instead: a status ML adds in the future (or a
 * malformed webhook payload) degrades to `'iniciado'` rather than aborting the
 * whole order import.
 */
export function estadoPedidoFromOrderStatus(status: string): EstadoPedido {
  switch (status) {
    case 'confirmed':
      return ESTADO_PEDIDO.carrinho;
    case 'payment_required':
      return ESTADO_PEDIDO.escolhendoFormaDePagamento;
    case 'payment_in_process':
    case 'partially_paid':
      return ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento;
    case 'paid':
      return ESTADO_PEDIDO.emProcessamento;
    case 'partially_refunded':
      return ESTADO_PEDIDO.estornadoParcialmente;
    case 'pending_cancel':
      return ESTADO_PEDIDO.estornadoIntegralmente;
    case 'cancelled':
      return ESTADO_PEDIDO.cancelado;
    case 'invalid':
      return ESTADO_PEDIDO.fraude;
    default:
      return ESTADO_PEDIDO.iniciado;
  }
}

/**
 * Thrown by `statusPagamentoFromMlPaymentStatus` for a raw ML payment `status`
 * outside the known set.
 *
 * Deliberate divergence from legacy here (the ONE map in this file that gets
 * STRICTER, not more tolerant): `MERCADOLIVREPAYMENT_STATUS.fromString`
 * (models.dart:4217-4219) silently DEFAULTS an unrecognized value to `pending`
 * (`orElse: () => MERCADOLIVREPAYMENT_STATUS.pending`) — it never throws. This
 * port refuses to guess instead: an unrecognized payment status fails the
 * import loudly (retriable/investigable) rather than silently recording a real
 * payment as `pendente`, which could understate what the customer actually
 * paid if the true status were e.g. `approved` under a name ML hasn't
 * documented yet.
 */
export class MlStatusDesconhecidoError extends Error {
  constructor(readonly status: string) {
    super(`Status de pagamento Mercado Livre desconhecido: "${status}"`);
    this.name = 'MlStatusDesconhecidoError';
  }
}

/**
 * ML payment `status` → `StatusPagamento`. Mirrors
 * `MERCADOLIVREPAYMENT_STATUS.toStatusPagamento` (models.dart:4226-4247). See
 * `MlStatusDesconhecidoError`'s docstring for the one deliberate behavioral
 * deviation (throw instead of legacy's silent `pending` default).
 */
export function statusPagamentoFromMlPaymentStatus(status: string): StatusPagamento {
  switch (status) {
    case 'pending':
      return STATUS_PAGAMENTO.pendente;
    case 'approved':
      return STATUS_PAGAMENTO.aprovado;
    case 'authorized':
      return STATUS_PAGAMENTO.em_processo_aprovacao;
    case 'in_process':
      return STATUS_PAGAMENTO.em_revisao;
    case 'in_mediation':
      return STATUS_PAGAMENTO.em_disputa;
    case 'rejected':
      return STATUS_PAGAMENTO.recusado;
    case 'cancelled':
      return STATUS_PAGAMENTO.cancelado;
    case 'refunded':
      return STATUS_PAGAMENTO.estornado;
    case 'charged_back':
      return STATUS_PAGAMENTO.devolvido;
    default:
      throw new MlStatusDesconhecidoError(status);
  }
}

/**
 * Base ML shipment `status` → `EstadoFrete`, ignoring substatus. Mirrors
 * `STATUS_SHIPPMENT_MERCADO_LIVRE.toEstadoFrete` (models.dart:5095-5116).
 * Unknown status → `'iniciado'` (legacy throws here, but this port is
 * tolerant — see `estadoFreteFromShipment`'s docstring).
 */
function estadoFreteFromBaseStatus(status: string): EstadoFrete {
  switch (status) {
    case 'handling':
      return ESTADO_FRETE.empacotado;
    case 'invoice_pending':
      return ESTADO_FRETE.aguardandoAutorizacao;
    case 'ready_to_ship':
      return ESTADO_FRETE.despachoAutorizado;
    case 'shipped':
      return ESTADO_FRETE.postado;
    case 'delivered':
      return ESTADO_FRETE.entregue;
    case 'not_delivered':
      return ESTADO_FRETE.falhaNaEntrega;
    case 'cancelled':
      return ESTADO_FRETE.cancelado;
    case 'pending':
      return ESTADO_FRETE.iniciado;
    default:
      return ESTADO_FRETE.iniciado;
  }
}

/**
 * ML shipment `status` (+ optional `substatus`) → `EstadoFrete`. Mirrors
 * `MercadoLivreShipping.toEstadoFrete` (models.dart:5340-5362): substatus is
 * honored ONLY when `status === 'ready_to_ship'` AND a substatus is present;
 * every other combination falls back to the base status map
 * ({@link estadoFreteFromBaseStatus}) — matching legacy's own fallthrough
 * (`return status.toEstadoFrete();`) exactly.
 *
 * Approved deviation: legacy actually had TWO inconsistent variants — the
 * order-import path (`OrderML.freteFromMercadoLivre`) called the
 * substatus-aware `shippingInstance.toEstadoFrete()`, while the standalone
 * `MercadoLivreShipping.toFrete` path read `status.toEstadoFrete()` directly,
 * ignoring substatus even when present. This port uses ONE substatus-honoring
 * function everywhere (this one, called from `orderShipmentMapping.ts`).
 *
 * ⚠️ **Under `ready_to_ship`, a substatus means "posted" only when it is on the
 * {@link SUBSTATUS_ENTREGUE_A_TRANSPORTADORA} list. Anything else, including a
 * substatus this switch has never seen, means `aguardandoPostagem`.** The default
 * used to be `postado`, and that erased checkouts in production: printing the
 * label at checkout moves the shipment to a substatus seconds later, the
 * `shipments` task mapped it to `postado`, and `mergeEstadoFretePreservando`
 * keeps `checkFinalizado` only against a PRE-checkout estado. So an order the
 * operator had just checked out became `postado` before it left the shelf, and
 * dropped out of the `/inicio` dispatch card, which counts neither. (12-17, ML
 * order 2000020277696764: `checkFinalizado` 08:35:16 → `postado` 08:35:33.)
 * The account ships by Coleta, Agência and Flex, each with its own pre-handoff
 * substatuses, and none of them is stored or logged, so an allow-list of
 * "not posted" values would fail again on the next one we have not met.
 *
 * The two mistakes are not symmetric. Saying `postado` too early is permanent:
 * the checkout is overwritten and no later ML event restores it. Saying
 * `aguardandoPostagem` too long heals itself: a handed-over package reaches
 * `status: shipped` (→ `postado`) within hours, and `aguardandoPostagem` is
 * already the estado a label bought before checkout sits in.
 *
 * `waiting_for_carrier_authorization` maps to `aguardandoValidacaoTransporadora`
 * — reproducing the legacy enum member name CHARACTER-FOR-CHARACTER, typo
 * included (`Transporadora`, missing the second `t`); our `estadoFreteSchema`
 * (`packages/schemas/src/shared/frete.ts:73`) carries that exact same
 * spelling, so this is a byte-exact match to an existing schema value, not a
 * bug being introduced here.
 *
 * Unrecognized base statuses fall back to `iniciado`. Unrecognized
 * `ready_to_ship` substatuses fall back to `aguardandoPostagem` (see above).
 */
export function estadoFreteFromShipment(status: string, substatus?: string | null): EstadoFrete {
  if (status === 'ready_to_ship' && substatus != null) {
    if (SUBSTATUS_ENTREGUE_A_TRANSPORTADORA.has(substatus)) return ESTADO_FRETE.postado;
    switch (substatus) {
      case 'invoice_pending':
        return ESTADO_FRETE.aguardandoNFe;
      case 'waiting_for_carrier_authorization':
        return ESTADO_FRETE.aguardandoValidacaoTransporadora;
      case 'ready_to_print':
        return ESTADO_FRETE.despachoAutorizado;
      default:
        // `printed`, `ready_for_pickup` and every substatus not listed anywhere.
        return ESTADO_FRETE.aguardandoPostagem;
    }
  }
  return estadoFreteFromBaseStatus(status);
}

/**
 * The `ready_to_ship` substatuses that say the carrier already HAS the package —
 * the only ones {@link estadoFreteFromShipment} maps to `postado`. The legacy
 * capture at `.old/packages/canais_de_venda/mercado_livre/lib/src/models.dart:3121-3126`
 * shows `ready_to_print → picked_up → in_hub → in_packing_list`, all still under
 * `ready_to_ship`; `dropped_off` is the agência drop-off counterpart of
 * `picked_up`. Add a value here only on evidence that the package left our hands.
 */
const SUBSTATUS_ENTREGUE_A_TRANSPORTADORA: ReadonlySet<string> = new Set([
  'picked_up',
  'dropped_off',
  'in_hub',
  'in_packing_list',
]);
