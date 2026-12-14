/**
 * The PURE half of `scripts/pedidos-a-despachar.ts` (Mercado Livre): which ML
 * orders still need to be dispatched, and which failure means the ML
 * APPLICATION itself was refused. The runbook is this folder's `README.md`.
 *
 * Pure and total: no clock, no network, no Firestore.
 */
import {
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  type MlShipment,
  shipmentLogisticType,
} from '@delfrance/integrations-mercado-livre';
import type { DecisaoDespacho } from '@delfrance/data/admin/cli';

/** The ML order status of a paid order — the only one listed and the only one kept. */
export const ORDER_STATUS_PAGO_ML = 'paid';

/**
 * The shipment statuses that mean "paid and not yet shipped": `handling` (the
 * buyer paid, the label is not printable yet) and `ready_to_ship` (the label
 * exists, the carrier has not taken the package). `shipped`, `delivered`,
 * `not_delivered`, `cancelled` and `pending` (not paid yet) are out.
 */
export const SHIPMENT_STATUS_A_DESPACHAR_ML: ReadonlySet<string> = new Set([
  'ready_to_ship',
  'handling',
]);

/** Mercado Envios Full: ML's own warehouse ships it, never the operator. */
export const LOGISTIC_TYPE_FULFILLMENT_ML = 'fulfillment';

/** ML's order tag for an order whose package already reached the buyer. */
export const TAG_ENTREGUE_ML = 'delivered';

/** What the classifier reads off one order (the search row) and its shipment. */
export interface PedidoMlParaClassificar {
  /** `order.status`. */
  readonly orderStatus: string | null;
  /** `order.tags`. */
  readonly tags: readonly string[];
  /** Whether the order carries a Mercado Envios shipment id at all (`order.shipping.id`). */
  readonly temEnvio: boolean;
  /**
   * The shipment, as `GET /shipments/{id}` returned it — `null` when it was not
   * read (see {@link precisaLerEnvio}) or could not be read.
   */
  readonly envio: { readonly status: string | null; readonly logisticType: string | null } | null;
}

/** What the classifier needs from one shipment. */
export type EnvioParaClassificar = NonNullable<PedidoMlParaClassificar['envio']>;

/**
 * Read a shipment for {@link classificarPedidoMl}. The logistics type goes
 * through `shipmentLogisticType`, which also reads the LEGACY top-level
 * `logistic_type`: which format the production seller receives is not
 * confirmed (`shipmentFields.ts`), and reading only `logistic.type` would turn
 * a legacy-format Full order into `null` — and dispatch it.
 */
export function envioParaClassificar(shipment: MlShipment): EnvioParaClassificar {
  return { status: shipment.status ?? null, logisticType: shipmentLogisticType(shipment) };
}

/** The decision before any shipment is read — `null` when only the shipment can decide. */
function decisaoSemEnvio(p: Omit<PedidoMlParaClassificar, 'envio'>): DecisaoDespacho | null {
  if (p.orderStatus !== ORDER_STATUS_PAGO_ML) {
    return { despachar: false, motivo: `pedido-${p.orderStatus ?? 'sem-status'}` };
  }
  if (p.tags.includes(TAG_ENTREGUE_ML)) return { despachar: false, motivo: 'pedido-entregue' };
  if (!p.temEnvio) return { despachar: false, motivo: 'sem-envio' };
  return null;
}

/**
 * Whether the order's shipment must be read to decide. A search row that
 * already says "not paid", "delivered" or "no shipment" costs no extra call —
 * on a 15-day window most paid orders are delivered, so this halves the run.
 */
export function precisaLerEnvio(p: Omit<PedidoMlParaClassificar, 'envio'>): boolean {
  return decisaoSemEnvio(p) === null;
}

/**
 * Does this order still need to be dispatched? Exact matches only: no trim,
 * no case fold — ML's statuses are lowercase literals, and a value spelled
 * differently is not one we know.
 *
 * Out, each with its own `motivo`:
 *  - an order that is not `paid` (`pedido-<status>`);
 *  - an order tagged `delivered` (`pedido-entregue`);
 *  - an order with no Mercado Envios shipment (`sem-envio`, "frete a
 *    combinar"): nothing on ML says whether it already left, so it is never
 *    listed as pending — the count is printed for a person to check;
 *  - a shipment that was not read (`envio-nao-lido`) — the script counts it
 *    as a failure, never as "nothing to do";
 *  - a Full order (`fulfillment`): ML ships it;
 *  - any other shipment status (`envio-<status>`).
 */
export function classificarPedidoMl(p: PedidoMlParaClassificar): DecisaoDespacho {
  const antes = decisaoSemEnvio(p);
  if (antes) return antes;
  if (p.envio === null) return { despachar: false, motivo: 'envio-nao-lido' };
  if (p.envio.logisticType === LOGISTIC_TYPE_FULFILLMENT_ML) {
    return { despachar: false, motivo: 'fulfillment' };
  }
  if (p.envio.status !== null && SHIPMENT_STATUS_A_DESPACHAR_ML.has(p.envio.status)) {
    return { despachar: true };
  }
  return { despachar: false, motivo: `envio-${p.envio.status ?? 'sem-status'}` };
}

/* -------------------------------------------------------------------------- */
/*                          the application was refused                       */
/* -------------------------------------------------------------------------- */

const INVALID_CLIENT = 'invalid_client';

function corpoNomeiaInvalidClient(body: unknown): boolean {
  if (typeof body === 'string') return body.includes(INVALID_CLIENT);
  if (body === null || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  return (
    b.error === INVALID_CLIENT ||
    b.message === INVALID_CLIENT ||
    (typeof b.raw === 'string' && b.raw.includes(INVALID_CLIENT))
  );
}

/**
 * `true` when ML refused the APPLICATION (OAuth `invalid_client`): the
 * DevCenter app that minted these tokens is gone or its secret is wrong. Every
 * conta shares the app, so this stops the whole run — no retry, no other conta.
 *
 * `invalid_grant` (one conta's refresh token is dead) and `invalid_token` (one
 * access token was rejected) are NOT this: they are per-conta problems.
 */
export function ehAplicacaoMlRecusada(err: unknown): boolean {
  if (!(err instanceof MercadoLivreHttpError || err instanceof MercadoLivreReauthRequiredError)) {
    return false;
  }
  return corpoNomeiaInvalidClient(err.body) || err.message.includes(INVALID_CLIENT);
}

/** Thrown to stop the run on {@link ehAplicacaoMlRecusada}. */
export class AplicacaoMercadoLivreRecusadaError extends Error {
  constructor() {
    super(
      'O Mercado Livre recusou a APLICAÇÃO (invalid_client): o app do DevCenter que emitiu ' +
        'estes tokens não é mais aceito, ou MERCADO_LIVRE_CLIENT_ID/SECRET não são os dele. ' +
        'Nada foi re-tentado e nenhuma outra conta foi tentada. Não rode de novo até o app ' +
        'novo estar configurado e as contas reconectadas.',
    );
    this.name = 'AplicacaoMercadoLivreRecusadaError';
  }
}

/* -------------------------------------------------------------------------- */
/*                                   --help                                   */
/* -------------------------------------------------------------------------- */

export const DEFINICAO_DESPACHO_ML =
  'A despachar (Mercado Livre) = pedido com status "paid" cujo envio do Mercado Envios está ' +
  'em "ready_to_ship" ou "handling". Ficam de fora: pedidos não pagos, pedidos já ' +
  'entregues, pedidos sem envio ("a combinar" — contados como sem-envio), pedidos do Full ' +
  '(o ML envia) e envios em qualquer outro status (shipped, delivered, cancelled, …).';

export const USO_PEDIDOS_A_DESPACHAR_ML = `Uso:
  pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id> [--conta <integracao-id>]... [--dias <n>] [--apply]

${DEFINICAO_DESPACHO_ML}

Lista os pedidos pagos criados nos últimos --dias (padrão 15, máximo 60) em cada conta ativa,
lê o envio de cada um e imprime, por conta, quantos achou, quantos criaria e quantos atualizaria.
Sem --apply nada é escrito. Com --apply, cada pedido a despachar passa pelo importador de
pedidos do app (o mesmo da notificação orders_v2), um por vez; rodar de novo é seguro.

  --project <id>   obrigatório; precisa ser o projeto da service account
  --conta <id>     só esta integração (pode repetir)
  --dias <n>       janela de criação dos pedidos, 1 a 60 (padrão 15)
  --apply          grava; sem ele é dry-run
  --help           esta ajuda`;
