/**
 * The format of an ERP-minted pedido `numero` — `<PREFIX>-<seq>`, e.g.
 * `VEN-000042`. It lives here, not in `@delfrance/data`, because two surfaces
 * need it: the numbering transaction that MINTS it (`@delfrance/data`'s
 * `mintNumeros`, which re-exports both names) and the `/pedidos` number search
 * that has to turn what an operator types (`VEN-42`) into exactly that string
 * (`buscaNumeroPedido`). One copy, so the search cannot drift from the minter.
 */

/**
 * Fixed width of the zero-padded numeric part of a pedido `numero`
 * (e.g. `42` → `"000042"`). `numero` is stored as a string, so any sort over it
 * is lexical; the fixed width is what keeps `"VEN-000010"` above `"VEN-000002"`
 * instead of below it.
 *
 * ⚠️ `numero` is NO LONGER the `/pedidos` default sort — `pedidoMeta.defaultQuery`
 * orders by `timestamp desc` as of #159. It was dropped precisely because the
 * operação prefix leads the string: a lexical `numero desc` groups the list by
 * operação and only then orders by sequence within each prefix, which is not a
 * recency order at all. Worse, the Mercado Livre importer writes a bare numeric
 * id as `numero`, and digits sort below letters — so every marketplace order sat
 * under every UI-created pedido regardless of date.
 *
 * The width still matters: `numero` remains a sortable column (the Número header
 * sort, backed by `pedidos(ehSaida ASC, numero DESC)`), and within one operação
 * that column is expected to read in sequence order.
 */
export const PEDIDO_NUMERO_WIDTH = 6;

/**
 * Compose a pedido `numero` from its operação prefix and sequence value, as
 * `<PREFIX>-<seq>` (e.g. `VEN-000042`). The prefix leads deliberately (human
 * readability + namespacing vs. marketplace numbers), so the default
 * `numero`-desc list sort groups by operação then orders by sequence within
 * each prefix — not a single global sequence order. See `PEDIDO_NUMERO_WIDTH`.
 */
export function formatPedidoNumero(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(PEDIDO_NUMERO_WIDTH, '0')}`;
}
