/**
 * Amazon's BARE survivor read for `produtos.integracoesComProduto`: does this produto hold a
 * `prodAmazon` link that COUNTS for this conta? It is the closure the core's guarded writes
 * (`integracoesComProduto.ts`) evaluate inside their own read set.
 *
 * ## Why this channel's survivor read lives here
 *
 * It moved here, verbatim, from the Amazon anchor binding
 * (`apps/amazon/lib/amazon/ancora/integracoesComProdutoAmazon.ts`, which re-exports it and wraps it
 * in its remove-only prefix) for the reason `sobreviventesLi.ts` gives for its own move: the
 * Amazon anchor census in `tools/migrations` adds a missing conta through the core's read-derived
 * add and cannot import an app. That add converges only while its survivor folds exactly as the
 * trigger's remove does, so there is one copy. The family-wide read stays in the binding: the
 * census binds each add to the one partition that held the link it saw.
 *
 * ## The read is UNFILTERED
 *
 * `firestore.indexes.json` declares no COLLECTION-scope `prodAmazon` index on the conta, so a
 * `where` here would be an undeclared predicate: on Enterprise a silent scan, billed by data
 * scanned (root `CLAUDE.md` rule 1). It would also miss the ref forms `contaDoLinkAmazon` folds. A
 * produto carries a handful of links, so its partition is listed whole, projected to
 * `CAMPOS_VINCULO_ANCORA_AMAZON`, and filtered with the plan's two readers.
 *
 * The verdict comes from the `tx.get` result and from nothing captured before the guarded write
 * opened (root `CLAUDE.md` rule 7). Only Firestore TYPES are imported from `firebase-admin`
 * (`adminBundleSafety.test.ts`). Pinned by `sobreviventesAmazon.test.ts`.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  CAMPOS_VINCULO_ANCORA_AMAZON,
  contaDoLinkAmazon,
  vinculoAmazonConta,
} from '@delfrance/schemas';

import { produtoAmazonLinkCollection } from '../collections';

/**
 * Does `produtos/<produtoId>` hold a `prodAmazon` link that counts for `contaId`? Its partition
 * listed whole (no filter, no order, no limit), projected to `CAMPOS_VINCULO_ANCORA_AMAZON`,
 * filtered with the plan's two readers.
 *
 * Returns the closure a guarded write runs; it reads only through its `tx`, and never a produto
 * or a conta by id, so an add may receive it.
 */
export function sobrevivemVinculosDoProdutoAmazon(
  db: Firestore,
  produtoId: string,
  contaId: string,
): (tx: Transaction) => Promise<boolean> {
  return async (tx) => {
    const snap = await tx.get(
      produtoAmazonLinkCollection.ref(db, { produtoId }).select(...CAMPOS_VINCULO_ANCORA_AMAZON),
    );
    return snap.docs.some((d) => {
      const dados = (d.data() ?? {}) as Record<string, unknown>;
      return contaDoLinkAmazon(dados) === contaId && vinculoAmazonConta(dados);
    });
  };
}
