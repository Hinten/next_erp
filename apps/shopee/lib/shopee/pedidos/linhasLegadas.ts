/**
 * Order lines the LEGACY Flutter importer wrote, and how a fresh delivery
 * recognises them.
 *
 * ⚠️⚠️ **Why this module exists.** The append-only line merge in
 * `orderPedidoTx.ts` recognises a stored line by `ensureUniqueId` alone. The
 * Flutter Shopee importer never set that field
 * (`.old/packages/canais_de_venda/shopee/lib/src/tasks.dart`, the
 * `ItemDoPedido(...)` call in its order loop — Mercado Livre's importer did,
 * which is why ML is not affected), so EVERY line of a pre-cutover Shopee pedido
 * is stored with `ensureUniqueId: null`. Without this module the first
 * post-cutover delivery — a push, the order backfill, a manual import — matched
 * nothing and APPENDED a second copy of every line: 46 legacy pedidos on
 * 2026-12-14 alone held exactly twice their lines. Worse than the doubled total,
 * `onPedidoEstoqueSync` reads a Flutter-era pedido whose lines GROW as a pack
 * merge (#795, `detectarCrescimentoLegado`) and moves stock for the "new" units.
 *
 * What the legacy line DOES carry, and what makes recognising it a read rather
 * than a guess:
 *
 * - `ordem` — the legacy loop's `index` over `get_order_detail.item_list`, the
 *   SAME index this channel hashes into `ensureUniqueId`. A line's position is
 *   already this channel's identity; adoption trusts it no more than every
 *   redelivery does.
 * - `mktplaceId` — `order_item_id?.toString()` in legacy, NOT this channel's
 *   `model_id || item_id` (`mktplaceIdDe`). It is the cross-check, and a strict
 *   one: a line at the same position whose `order_item_id` differs is a
 *   DIFFERENT line.
 *
 * The stored line is then ADOPTED, never replaced: it takes the fresh identity
 * (`ensureUniqueId`, `mktplaceId`) so every later delivery recognises it by id,
 * and from there on it is an ordinary stored line — the caller refreshes the
 * fields Shopee owns exactly as it does for a line it recognised by id.
 * `produtoUid`, `custo`, `imposto` and `timestamp` stay the legacy ones.
 */
import type { ItemDoPedido } from '@delfrance/schemas';
import type { ShopeeOrderItem } from '@delfrance/integrations-shopee';

/**
 * The `mktplaceId` the legacy importer stored for one `item_list` row —
 * `order_item_id` as a decimal string, `null` when Shopee sent none.
 */
export function mktplaceIdLegadoShopee(
  linha: Pick<ShopeeOrderItem, 'order_item_id'>,
): string | null {
  return linha.order_item_id == null ? null : String(linha.order_item_id);
}

/**
 * The stored LEGACY line the incoming one is, or `null`.
 *
 * A candidate must have NO `ensureUniqueId` (a line this channel wrote always
 * has one, and is matched by it upstream), must not have been adopted already in
 * this pass, must sit at the incoming line's `ordem`, and must carry the
 * incoming line's legacy `mktplaceId` — `order_item_id` as a string — exactly.
 *
 * ## What counts as the SAME line, and where it STOPS
 *
 * Same: equal `ordem` AND equal legacy `mktplaceId`. Two `null`s are equal —
 * a legacy line stored without an `order_item_id` because Shopee sent none,
 * read now from a payload that still sends none.
 *
 * NOT the same, and these are the near-misses `linhasLegadas.test.ts` pins:
 * a different `ordem`; a different `order_item_id` at the same `ordem`; a
 * stored `mktplaceId` of `null` against a known `order_item_id`, or the reverse;
 * a stored line that already HAS an `ensureUniqueId` (any value); a legacy line
 * another incoming line already adopted.
 *
 * ⚠️ **Why a missing id on ONE side does not fall back to the position.** Two
 * other writers leave id-less lines on a pedido: `apps/web` writes every line
 * with `ensureUniqueId: null` and no `mktplaceId`, and the migrated corpus holds
 * Flutter rows stamped `ordem: 1` whatever their position
 * (`packages/schemas/src/pedido/pureLogic/itemIdentity.ts`). A position-only
 * fallback would adopt an operator's line as Shopee's and rewrite its money.
 * Refusing costs the old behaviour — the line is appended — and the caller's
 * log line counts the legacy lines left unadopted, so that case is visible.
 */
export function linhaLegadaCorrespondente(
  armazenadas: readonly ItemDoPedido[],
  recebida: Pick<ItemDoPedido, 'ordem'>,
  mktplaceIdLegado: string | null,
  jaAdotadas: ReadonlySet<ItemDoPedido>,
): ItemDoPedido | null {
  for (const armazenada of armazenadas) {
    if (armazenada.ensureUniqueId != null) continue;
    if (jaAdotadas.has(armazenada)) continue;
    if (armazenada.ordem !== recebida.ordem) continue;
    if ((armazenada.mktplaceId ?? null) !== mktplaceIdLegado) continue;
    return armazenada;
  }
  return null;
}

/**
 * The legacy line with the fresh identity — and nothing else changed. The
 * caller refreshes the Shopee-owned fields afterwards, like any stored line.
 */
export function adotarLinhaLegada(armazenada: ItemDoPedido, recebida: ItemDoPedido): ItemDoPedido {
  return {
    ...armazenada,
    ensureUniqueId: recebida.ensureUniqueId,
    mktplaceId: recebida.mktplaceId,
  };
}
