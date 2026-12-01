/**
 * Which documents of a `pagamento` / `pagamentos` collection-group walk belong
 * to this backfill. Pure — no Firestore — so the scope is unit-tested.
 *
 * The walk used to read `pedidos/{id}/pagamento` and `pedidos/{id}/pagamentos`
 * per pedido: 2 sequential round trips per pedido over the whole corpus, with no
 * declared index behind either per-parent read (2026-11 migrations scan audit).
 * It now walks each collection GROUP by key, on its declared COLLECTION_GROUP
 * `__name__` index. A group reaches every collection with that id anywhere in
 * the database, so the per-pedido walk's scope has to be re-imposed here — and
 * exactly, because the write set must not change:
 *
 *  - only a ROOT `pedidos/{id}/<nome>/{pagId}` path (4 segments). A
 *    `pagamentos` collection under any other parent, or under a NESTED
 *    `…/pedidos/{id}`, was never reached by the per-pedido walk.
 *  - only under a pedido the pedidos walk SAW. The per-pedido walk started from
 *    an existing pedido document; the Admin SDK's delete does not cascade, so a
 *    pagamento can outlive its pedido, and the group reaches that orphan while
 *    the old walk never did. It is counted, never converted.
 */

/** Where one collection-group document sits relative to the backfill's scope. */
export type EscopoPagamento =
  /** `pedidos/{id}/<nome>/{pagId}` under a pedido the walk saw — converted. */
  | 'pedido'
  /** `pedidos/{id}/<nome>/{pagId}` whose pedido the walk did not see — counted only. */
  | 'orfao'
  /** Anywhere else in the database — not this backfill's document. */
  | 'fora';

/**
 * Classify a collection-group document by its relative path
 * (`DocumentReference.path`, e.g. `pedidos/p1/pagamentos/x`). Document ids
 * never contain `/`, so splitting on it is exact.
 */
export function classificarPagamento(
  path: string,
  nome: 'pagamento' | 'pagamentos',
  pedidosVistos: ReadonlySet<string>,
): EscopoPagamento {
  const seg = path.split('/');
  if (seg.length !== 4 || seg[0] !== 'pedidos' || seg[2] !== nome) return 'fora';
  return pedidosVistos.has(seg[1]!) ? 'pedido' : 'orfao';
}
