import {
  aplicarPlanoDeCopiaAoPatch,
  buildPedidoPatch,
  type PedidoEnderecoCopyPlan,
} from '@delfrance/data/pedido';
import type { Pedido } from '@delfrance/schemas';
import { marcarInteracaoDoUsuario } from '@/lib/pedidos/interacaoDoUsuario';

type Doc = Record<string, unknown>;

const enderecoDeEntrega = (freteInicial: unknown): unknown =>
  (freteInicial as Pedido['freteInicial'])?.enderecoFreteOuterReference ?? null;

/**
 * The patch and the concurrency baseline of a pedido edit.
 *
 * The pagamento auto-reconcile advances `estado` / `freteInicial` in Firestore
 * while the editor is open. For a field the operator is NOT saving, the baseline
 * is refreshed to the live snapshot so that auto-change doesn't read as a
 * conflict, while a concurrent edit to a field they ARE saving still trips the
 * guard.
 *
 * ⚠️ A field with a refreshed baseline must never ride the patch from the form:
 * the guard no longer sees the difference, so the form's older copy would
 * silently overwrite the live one. An address-copy plan rewrites one ref INSIDE
 * `freteInicial`, so with an untouched block the patch omits it and `savePedido`
 * rewrites the ref on the block it reads in the transaction.
 *
 * When the stored delivery address is no longer the one the operator confirmed
 * copying, the block stays in the patch and its baseline stays as loaded: a
 * conflict for the operator to review.
 */
export function montarEdicaoDoPedido(args: {
  values: Pedido;
  dirtyFields: Readonly<Record<string, unknown>>;
  /** The pedido as loaded into the editor. */
  loaded: Doc;
  /** The latest snapshot of the same pedido. */
  live: Doc;
  plan: PedidoEnderecoCopyPlan | null;
}): { patch: Doc; baseline: Doc } {
  const { values, dirtyFields, loaded, live, plan } = args;
  const patch: Doc = {
    ...marcarInteracaoDoUsuario(
      aplicarPlanoDeCopiaAoPatch(buildPedidoPatch(values, dirtyFields), values, plan),
    ),
  };
  const baseline: Doc = { ...loaded };
  if (!dirtyFields.estado) baseline.estado = live.estado;
  if (!dirtyFields.freteInicial) {
    const outroEndereco =
      'freteInicial' in patch &&
      enderecoDeEntrega(live.freteInicial) !== enderecoDeEntrega(values.freteInicial);
    if (!outroEndereco) {
      delete patch.freteInicial;
      baseline.freteInicial = live.freteInicial;
    }
  }
  return { patch, baseline };
}
