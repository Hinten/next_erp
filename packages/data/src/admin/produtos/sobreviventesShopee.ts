/**
 * Shopee's SURVIVOR read for `produtos.integracoesComProduto`: does this produto still hold a
 * `prodshopee` link that COUNTS for this conta? It is the closure the core's guarded writes
 * (`integracoesComProduto.ts`) evaluate inside their own read set.
 *
 * ## Why this channel's survivor read lives here
 *
 * It moved here, verbatim, from the Shopee anchor binding
 * (`apps/shopee/lib/shopee/anuncios/integracoesComProdutoShopee.ts`, which binds it to the guarded
 * remove and re-exports it) for the reason `sobreviventesLi.ts` gives for its own move: a second
 * caller needs the identical read and cannot import an app. That caller is the Shopee anchor
 * census in `tools/migrations` (#1910), which adds a missing conta through the core's read-derived
 * add (`adicionarContaSeViva`). That add converges only while its survivor folds exactly as the
 * trigger's remove does. With two copies, a later change to one would show up as an add that the
 * next remove undoes, and no test of either copy would see it. The read is still handed to the
 * core as a caller-supplied closure: the module moved, the seam did not.
 *
 * ## The read is UNFILTERED, and that is the index decision
 *
 * `firestore.indexes.json` declares a `prodshopee` COLLECTION_GROUP composite
 * `(item_id, contaProdutoShopeeOuterRef)` and NO `prodshopee` COLLECTION index on the conta ref,
 * so a `where('contaProdutoShopeeOuterRef', 'in', …)` here would be an undeclared predicate. On
 * Firestore Enterprise an undeclared predicate does not throw: it silently full-scans, billed by
 * data SCANNED (root `CLAUDE.md` rule 1). A produto carries a handful of `prodshopee` documents,
 * one per conta per listing, so reading them all and filtering in code needs NO index at all.
 *
 * ## A filter would also disagree with the plan
 *
 * The trigger decides its candidate with `contaDoLinkShopee` and `anuncioShopeeVivo`
 * (`@delfrance/schemas`). Filtering here with the SAME two readers keeps the survivor verdict
 * consistent with that decision. A query could not: `contaIdFromRef` also folds a ref stored with
 * a leading slash, which an `in` over the two canonical forms would miss, and the miss reads "no
 * survivor" for a link that counts and drops the conta, the silent-outage direction.
 *
 * ## The verdict is the guarded read's
 *
 * The verdict comes from the `tx.get` result and from nothing captured before the guarded write
 * opened: a retry re-runs this callback, but re-applies any outer closure verbatim (root
 * `CLAUDE.md` rule 7).
 *
 * Only Firestore TYPES are imported from `firebase-admin` (`adminBundleSafety.test.ts`). Pinned
 * by `sobreviventesShopee.test.ts`.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { anuncioShopeeVivo, contaDoLinkShopee } from '@delfrance/schemas';

import { produtoShopeeLinkCollection } from '../collections';

/**
 * Does `produtos/<produtoId>` still hold a `prodshopee` link that counts for `integracaoId`? A
 * link survives when {@link contaDoLinkShopee} reads it as `integracaoId` AND
 * {@link anuncioShopeeVivo} counts it: a removed listing, a draft (no `item_id`), another conta's
 * and a malformed conta ref do not.
 *
 * Returns the closure the core's guarded write runs; it reads only through its `tx`.
 */
export function sobrevivemAnunciosDoProduto(
  db: Firestore,
  produtoId: string,
  integracaoId: string,
): (tx: Transaction) => Promise<boolean> {
  return async (tx) => {
    const snap = await tx.get(produtoShopeeLinkCollection.ref(db, { produtoId }));
    return snap.docs.some((d) => {
      const data = (d.data() ?? {}) as Record<string, unknown>;
      return contaDoLinkShopee(data) === integracaoId && anuncioShopeeVivo(data);
    });
  };
}
