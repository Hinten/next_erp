/**
 * The PURE half of the read-only "pedidos a despachar" report for Amazon
 * (`scripts/pedidos-a-despachar.ts`; its I/O half is
 * `pedidosADespacharRelatorio.ts`): which Amazon orders still have to be
 * shipped by us, and the ERP pedido each one would land on.
 *
 * ## The definition ({@link DEFINICAO_DESPACHO_AMAZON})
 *
 * An Amazon order is "a despachar" when, on the `searchOrders` row's
 * FULFILLMENT block (Orders v2026-01-01):
 *
 *  - `fulfillment.fulfillmentStatus` is EXACTLY `UNSHIPPED` or
 *    `PARTIALLY_SHIPPED` — "ready to ship, nothing (or not everything) shipped
 *    yet". `PENDING` / `PENDING_AVAILABILITY` are not paid yet; `SHIPPED`,
 *    `CANCELLED` and `UNFULFILLABLE` are done. The match is exact, no trim and
 *    no case fold: the v0 casing `Unshipped` is NOT `UNSHIPPED` (the same rule
 *    as `ehStatusConhecidoAmazon`, `estadoPedidoAmazon.ts`);
 *  - AND `fulfillment.fulfilledBy` is EXACTLY `MERCHANT`. An `AMAZON` (FBA)
 *    order is Amazon's to ship, never ours.
 *
 * The request already filters on both (the package's `buscarPedidosADespachar`),
 * and every row is re-checked here anyway: a filter Amazon ignored, or a row
 * that changed between the filter and the page, must not reach the plan.
 *
 * ## Tolerant rows
 *
 * The page schema leaves rows `unknown` (`respostaSearchOrdersSchema`), and so
 * does {@link lerLinhaADespacharAmazon}: a row without a usable `orderId`
 * (absent, not a string, or outside `PEDIDO_AMAZON_REGEX`, which the pedido id
 * needs) is COUNTED by {@link lerPaginaADespacharAmazon}, never thrown. A missing
 * or non-string status or channel is data — a `motivo` — never a throw.
 *
 * ## What leaves this module
 *
 * The order id, the deterministic pedido id (`makePedidoIdAmazon`), Amazon's
 * closed-grammar status and the ship-by instant when it has the ISO-8601 shape.
 * Never a buyer or recipient field: the request asks for none (D5), and nothing
 * here would read one.
 *
 * Pure and total: no clock, no network, no Firestore.
 */
import type { DecisaoDespacho, PedidoDoProvedor } from '@delfrance/data/admin/cli';
import { PEDIDO_AMAZON_REGEX } from '@delfrance/schemas';

import { FULFILLED_BY_AMAZON, FULFILLMENT_STATUS_AMAZON } from './estadoPedidoAmazon';
import { makePedidoIdAmazon } from './orderIds';

/** The definition the report prints in its preamble (module header). */
export const DEFINICAO_DESPACHO_AMAZON =
  'Pedido Amazon a despachar = fulfillment.fulfillmentStatus UNSHIPPED ou PARTIALLY_SHIPPED ' +
  'e fulfillment.fulfilledBy MERCHANT (o vendedor envia; FBA fica de fora), ' +
  'criado dentro da janela de --dias.';

/** The command line, with placeholders only. */
export const USAGE_DESPACHO_AMAZON = [
  'Relatório SOMENTE LEITURA dos pedidos Amazon a despachar (nada é gravado; --apply não existe).',
  '',
  'Uso:',
  '  pnpm --filter @delfrance/amazon-app pedidos:a-despachar --project <project-id> [--conta <integracaoId>]... [--dias <1-60>]',
  '',
  '  --project <project-id>    obrigatório; precisa ser o projeto da service account',
  '  --conta <integracaoId>    repetível; sem ele, todas as contas Amazon ativas',
  '  --dias <n>                janela de criação dos pedidos (padrão 15, máximo 60)',
  '  --help, -h                esta ajuda',
  '',
  'Precisa, só no shell: AMAZON_CHAMADAS=on, AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET.',
  'Leia scripts/pedidos-a-despachar.README.md antes de rodar.',
].join('\n');

/** One `searchOrders` row, reduced to what the report decides on and prints. */
export interface LinhaADespacharAmazon {
  readonly orderId: string;
  /** `fulfillment.fulfillmentStatus`; `null` when absent or not a string. */
  readonly fulfillmentStatus: string | null;
  /** `fulfillment.fulfilledBy`; `null` when absent or not a string. */
  readonly fulfilledBy: string | null;
  /** `fulfillment.shipByWindow.latestDateTime`, only when ISO-8601 shaped; else `null`. */
  readonly enviarAte: string | null;
}

/** An ISO-8601 instant with an explicit offset — the only shape the ship-by value is printed in. */
const INSTANTE_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function objeto(valor: unknown): Record<string, unknown> | null {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' ? valor : null;
}

/**
 * Read one row tolerantly (module header). `null` ⇔ the row has no usable
 * `orderId`: the caller counts it.
 */
export function lerLinhaADespacharAmazon(linha: unknown): LinhaADespacharAmazon | null {
  const pedido = objeto(linha);
  const orderId = texto(pedido?.orderId);
  if (orderId === null || !PEDIDO_AMAZON_REGEX.test(orderId)) return null;
  const fulfillment = objeto(pedido?.fulfillment);
  const enviarAte = texto(objeto(fulfillment?.shipByWindow)?.latestDateTime);
  return {
    orderId,
    fulfillmentStatus: texto(fulfillment?.fulfillmentStatus),
    fulfilledBy: texto(fulfillment?.fulfilledBy),
    enviarAte: enviarAte !== null && INSTANTE_ISO.test(enviarAte) ? enviarAte : null,
  };
}

const STATUS_A_DESPACHAR: ReadonlySet<string> = new Set<string>([
  FULFILLMENT_STATUS_AMAZON.unshipped,
  FULFILLMENT_STATUS_AMAZON.partiallyShipped,
]);

const STATUS_CONHECIDOS: ReadonlySet<string> = new Set<string>(
  Object.values(FULFILLMENT_STATUS_AMAZON),
);

/**
 * The verdict on one row (module header). The status is decided first, so an
 * order outside the to-ship statuses is counted by its status whatever its
 * channel: `status-<status in lower case>` for a known one, else
 * `status-desconhecido`. A to-ship order is then `afn` (Amazon ships it),
 * `fulfilled-by-desconhecido` (no channel, or one outside the enum), or ours.
 */
export function classificarPedidoAmazon(linha: LinhaADespacharAmazon): DecisaoDespacho {
  const status = linha.fulfillmentStatus;
  if (status === null || !STATUS_CONHECIDOS.has(status)) {
    return { despachar: false, motivo: 'status-desconhecido' };
  }
  if (!STATUS_A_DESPACHAR.has(status)) {
    return { despachar: false, motivo: `status-${status.toLowerCase()}` };
  }
  if (linha.fulfilledBy === FULFILLED_BY_AMAZON.amazon) return { despachar: false, motivo: 'afn' };
  if (linha.fulfilledBy !== FULFILLED_BY_AMAZON.merchant) {
    return { despachar: false, motivo: 'fulfilled-by-desconhecido' };
  }
  return { despachar: true };
}

/** One order as the shared planner takes it, plus what the report prints about it. */
export interface PedidoADespacharAmazon extends PedidoDoProvedor {
  readonly fulfillmentStatus: string | null;
  readonly enviarAte: string | null;
}

/**
 * One row as the planner's input. `contaId` must already be a valid conta id:
 * the I/O half checks it before any read (`makePedidoIdAmazon` throws a
 * `RangeError` otherwise — a bug, never data).
 */
export function pedidoADespacharAmazon(
  contaId: string,
  linha: LinhaADespacharAmazon,
): PedidoADespacharAmazon {
  return {
    chave: linha.orderId,
    pedidoId: makePedidoIdAmazon(contaId, linha.orderId),
    decisao: classificarPedidoAmazon(linha),
    fulfillmentStatus: linha.fulfillmentStatus,
    enviarAte: linha.enviarAte,
  };
}

/** One page, read: the orders, and how many rows had no usable `orderId`. */
export interface PaginaADespacharAmazon {
  readonly pedidos: readonly PedidoADespacharAmazon[];
  readonly linhasInvalidas: number;
}

/** Read one page's rows (module header): an unusable row is counted, never fails the page. */
export function lerPaginaADespacharAmazon(
  contaId: string,
  linhas: readonly unknown[],
): PaginaADespacharAmazon {
  const pedidos: PedidoADespacharAmazon[] = [];
  let linhasInvalidas = 0;
  for (const bruta of linhas) {
    const linha = lerLinhaADespacharAmazon(bruta);
    if (linha === null) linhasInvalidas += 1;
    else pedidos.push(pedidoADespacharAmazon(contaId, linha));
  }
  return { pedidos, linhasInvalidas };
}
