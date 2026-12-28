/**
 * What Melhor Envio says about a label, reduced to the one question the re-buy
 * asks: may a NEW label be paid for in its place?
 *
 * Pure and total. Shared by the buy pipeline (which decides) and the browser
 * client (which only shows it), so the two cannot disagree.
 *
 * ⚠️ Fails CLOSED: only {@link SITUACOES_SUBSTITUIVEIS} may be replaced, and
 * anything contradictory or unknown is `indefinida`, which may not.
 *
 * ⚠️ `expired_at` alone does NOT mean "expired". Melhor Envio documents neither
 * the field nor an `order.expired` event (checked 2026-12-22), so a filled value
 * may be a future deadline of a label that is still good. Only the exact status
 * `expired` counts; for anything else its docs say to CANCEL the expired
 * shipment, which then reads as `cancelada`.
 */
import type { Order } from './types';

export const SITUACOES_ETIQUETA = [
  /** `canceled_at`, or the status `canceled` / `cancelled`. */
  'cancelada',
  /** The exact status `expired`. */
  'expirada',
  /** Posted, received or delivered: the package is on its way with this label. */
  'postada',
  /** Suspended or paused; Melhor Envio does not say whether that is reversible. */
  'suspensa',
  /** In the cart, never paid: buying resumes THIS label. */
  'nao-paga',
  /** Paid, not generated yet: buying resumes it without paying again. */
  'nao-gerada',
  /** Paid and generated: a good label. */
  'ativa',
  /** The answer does not say, or is about another label. */
  'indefinida',
] as const;
export type SituacaoEtiqueta = (typeof SITUACOES_ETIQUETA)[number];

/** The only situations a new label may be bought over. */
export const SITUACOES_SUBSTITUIVEIS: ReadonlySet<SituacaoEtiqueta> = new Set<SituacaoEtiqueta>([
  'cancelada',
  'expirada',
]);

/** The situations an ordinary buy resumes, on the same label. */
export const SITUACOES_RETOMAVEIS: ReadonlySet<SituacaoEtiqueta> = new Set<SituacaoEtiqueta>([
  'nao-paga',
  'nao-gerada',
]);

/** Statuses are compared EXACTLY: `Expired` or `expired ` is not a known one. */
const POSTADA: ReadonlySet<string> = new Set(['posted', 'received', 'delivered', 'undelivered']);
const CANCELADA: ReadonlySet<string> = new Set(['canceled', 'cancelled']);
const SUSPENSA: ReadonlySet<string> = new Set(['suspended', 'paused']);

/**
 * Whether Melhor Envio reports the label as cancelled, whatever else it says.
 * What an ordinary resume must never pay for.
 */
export function ehEtiquetaCancelada(order: Order): boolean {
  return !!order.canceled_at || CANCELADA.has(order.status ?? '');
}

/**
 * The situation of `order`, asked for as `labelId`. Posting is tested FIRST: a
 * label that both was posted and carries a cancellation is contradictory, and
 * the safe reading is that a package is travelling with it.
 */
export function situacaoDaEtiqueta(order: Order, labelId: string): SituacaoEtiqueta {
  if (order.id !== labelId) return 'indefinida';
  const status = order.status ?? '';
  if (order.posted_at || order.delivered_at || POSTADA.has(status)) return 'postada';
  if (ehEtiquetaCancelada(order)) return 'cancelada';
  if (status === 'expired') return 'expirada';
  if (order.suspended_at || SUSPENSA.has(status)) return 'suspensa';
  if (order.generated_at) return 'ativa';
  if (order.paid_at) return 'nao-gerada';
  if (status === 'pending') return 'nao-paga';
  return 'indefinida';
}
