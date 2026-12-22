import { formatPedidoNumero } from '@delfrance/schemas';
import type { PedidoWriteOp } from './port';

// The numero FORMAT lives in `@delfrance/schemas` (`pedido/numeroErp.ts`), shared
// with the /pedidos number search; re-exported so existing importers keep working.
export { PEDIDO_NUMERO_WIDTH, formatPedidoNumero } from '@delfrance/schemas';

/**
 * Pedido `numero` allocation — the constants/format helpers (moved verbatim from
 * `apps/web/lib/pedidos/createPedido.ts` so the devolução transactional flows can
 * share them SDK-agnostically) plus {@link mintNumeros}, the multi-numero variant
 * of the counter bump `createPedidoWithNumero` runs.
 */

/** Doc id of the global pedido sequence in the `counters` collection. */
export const PEDIDO_COUNTER_DOC_ID = 'pedido';

/** Full doc path of the global pedido sequence counter. */
export const PEDIDO_COUNTER_PATH = `counters/${PEDIDO_COUNTER_DOC_ID}`;

/** Prefix used when a pedido has no operação to derive one from. */
export const PEDIDO_NUMERO_NO_OPERACAO_PREFIX = 'NUL';

/**
 * Derive the `numero` prefix from an operação name: its first 3 letters,
 * uppercased. This namespaces UI-created pedido numbers away from numbers that
 * come from other channels (marketplaces), which would otherwise collide with a
 * bare sequence. Falls back to {@link PEDIDO_NUMERO_NO_OPERACAO_PREFIX} when the
 * pedido has no operação (or an empty name).
 */
export function operacaoNumeroPrefix(nome: string | null | undefined): string {
  const cleaned = (nome ?? '').trim();
  if (!cleaned) return PEDIDO_NUMERO_NO_OPERACAO_PREFIX;
  return cleaned.slice(0, 3).toUpperCase();
}

/**
 * Mint `prefixes.length` sequential numeros from the counter doc as read INSIDE
 * the caller's transaction (`counterDoc` null when the doc doesn't exist yet —
 * the sequence starts at 1, exactly like `createPedidoWithNumero`). Pure: safe
 * to re-run on transaction contention.
 *
 * `counterOp` writes the counter the same way `createPedidoWithNumero` does
 * today (a `set` of `{ value }`), holding the value after the LAST mint, so the
 * whole batch stays gap-free and unique under concurrent creates.
 */
export function mintNumeros(
  counterDoc: Record<string, unknown> | null,
  prefixes: ReadonlyArray<string>,
): { numeros: string[]; counterOp: PedidoWriteOp } {
  const current = typeof counterDoc?.value === 'number' ? counterDoc.value : 0;
  const numeros = prefixes.map((prefix, i) => formatPedidoNumero(prefix, current + i + 1));
  return {
    numeros,
    counterOp: {
      type: 'set',
      path: PEDIDO_COUNTER_PATH,
      data: { value: current + prefixes.length },
    },
  };
}
