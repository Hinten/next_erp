import type { ItemDoPedido, Pedido } from '@delfrance/schemas';
import type { FlatItem } from './types';

/**
 * Whether a form row becomes an item of the saved pedido — and so a `det` of
 * its NF-e. Staged deletions and blank rows are skipped. A saved import with a
 * line identity and seller SKU still counts when its marketplace id is absent.
 * The save path and the nota's item numbering use the same filter.
 */
export function linhaViraItem(row: FlatItem): boolean {
  if (row._delete) return false;
  return Boolean(row.produtoUid || row.mktplaceId || (row.ensureUniqueId && row.sku));
}

/**
 * Re-group a flat list of items back into the
 * `Record<produtoUid, ItemDoPedido[]>` shape Pedido stores. Items
 * without a produtoUid bind to the literal key 'NONE' (matching the
 * Flutter convention).
 */
export function regroupItens(items: ItemDoPedido[]): Pedido['itens'] {
  const out: Pedido['itens'] = {};
  for (const item of items) {
    const key = item.produtoUid && item.produtoUid !== '' ? item.produtoUid : 'NONE';
    (out[key] ??= []).push(item);
  }
  return out;
}
