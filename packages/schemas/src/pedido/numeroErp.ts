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

// The prefix is the operação name's first three characters, WHATEVER they are
// (`operacaoNumeroPrefix`: `E-commerce` mints `E-C-000042`). The sequence is
// zero-padded to PEDIDO_NUMERO_WIDTH, so past it there is no leading zero, and it
// is capped at 9 digits because the legacy app stored Magalu numbers as `LU-` and
// sixteen of them.
const NUMERO_ERP = /^.{1,3}-(?:[0-9]{6}|[1-9][0-9]{6,8})$/u;

/**
 * Whether a STORED `numero` is one the ERP minted ({@link formatPedidoNumero}).
 * No marketplace number is: Mercado Livre, Loja Integrada and TikTok are bare
 * digits, Shopee has no dash, Amazon has two and Magalu is `LU-` + 16 digits.
 *
 * ⚠️ Not the /pedidos search's `ERP` pattern (`buscaNumero.ts`), which classifies
 * text still being TYPED: there `701-1234567` may be half an Amazon number.
 */
export function ehNumeroPedidoErp(numero: unknown): boolean {
  return typeof numero === 'string' && NUMERO_ERP.test(numero);
}

/** The stored fields {@link pedidoCriadoNoErp} reads, RAW — nothing is parsed. */
export interface OrigemPedidoInput {
  numero: unknown;
  /** The order importers' watermark; an order typed here never has one. */
  lastMarketplaceUpdate: unknown;
  /** The Shopee / Amazon / TikTok importers' block; same. */
  marketplace: unknown;
}

/**
 * Whether the pedido was created in the ERP (typed, duplicated, a troca or a
 * devolução) rather than written by a marketplace importer.
 *
 * ⚠️ The pedido's integração cannot answer this: the order form REQUIRES one, so
 * a manual sale may well name a marketplace (VEN-000107, a Loja Integrada channel).
 *
 * Positive evidence only: an ERP number AND no importer mark. Anything else, a
 * missing number included, answers `false`, so a caller that protects imported
 * orders keeps protecting whatever this cannot recognise. Neither half is enough
 * alone: `lastMarketplaceUpdate` is also null on the orders the legacy app
 * imported and on every TikTok one.
 */
export function pedidoCriadoNoErp(p: OrigemPedidoInput): boolean {
  return ehNumeroPedidoErp(p.numero) && p.lastMarketplaceUpdate == null && p.marketplace == null;
}
