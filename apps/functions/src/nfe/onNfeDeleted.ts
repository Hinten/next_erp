import { logger } from 'firebase-functions';
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { deleteDocumentSubtree } from '@delfrance/data/admin';
import { nfev4Collection } from '@delfrance/data/admin/collections';
import { nfeMeta } from '@delfrance/schemas';

import { getDb } from '../lib/admin';

/**
 * On a DIRECT `pedidos/{pedidoId}/nfev4/{nfeId}` delete, sweep that NF-e's
 * `cartacorrecao` subcollection (Firestore never cascades subcollections) with a
 * `deleteDocumentSubtree` over the NF-e doc ref. The walk reaches the descendant
 * subtree regardless of whether the (already-gone) parent doc still exists, so it
 * reclaims the CC-e records the delete would otherwise orphan.
 *
 * ⚠️ NOT `db.recursiveDelete` (#728): that issues a kindless all-descendants
 * query billed at ~6,184 documents scanned per call on Firestore Enterprise,
 * whether or not the NF-e has a single CC-e. `deleteDocumentSubtree` asks
 * `listCollections()` (~5 read units) and then runs one kinded, key-bounded
 * query per subcollection that actually exists.
 *
 * Covers the STANDALONE case — a single NF-e document deleted server-side
 * (Admin SDK / orchestrator; nfev4 is client-read-only, so client deletes can't
 * reach here). The parent-`pedidos` subtree walk already reclaims the same
 * subtree when a whole pedido is deleted, so a re-fire from THAT path finds the
 * NF-e gone — deleting an absent doc is a no-op, so there is no double-delete
 * conflict.
 *
 * ⚠️ **The path can hold a NEW NF-e by the time this runs.** "Desvincular NF-e"
 * (`apps/nfe/lib/nfe/orchestrator/desvincular.ts`) deletes `nfev4/s{tpEmis}` to
 * move the note onto a copy pedido, and the operator's next step is re-emitting
 * into that same, now empty, slot. Trigger delivery is asynchronous and can lag,
 * so a plain subtree delete here would erase the replacement note — its
 * `xml_nfe_proc`, its recovery anchor and its CC-e records (#2511). Two guards:
 *  - a document present at the path is a new one (the deleted one cannot
 *    exist): its subtree is live, so nothing is touched at all;
 *  - otherwise only what lies BELOW the path is swept (`keepRoot`) — the root
 *    is already gone, so deleting it again could only ever hit a newer note.
 * What is left is a window of milliseconds between the read and the sweep, in
 * which a note would have to be created, authorized by SEFAZ and corrected by a
 * CC-e — an exchange that takes seconds. A moved note leaves nothing to sweep:
 * the move deletes its CC-e records in its own transaction.
 *
 * Mirrors the `onEstoqueDeleted` precedent (single-doc subtree reclaim). Targets
 * the repo's NAMED `default` Firestore database (gotcha #8); a trigger that omits
 * `database` binds to `(default)` and never fires.
 */
export async function cascadeNfeDeletion(
  db: Firestore,
  pedidoId: string,
  nfeId: string,
): Promise<'varrida' | 'recriada'> {
  const ref = nfev4Collection.docRef(db, { pedidoId }, nfeId);
  if ((await ref.get()).exists) return 'recriada';
  await deleteDocumentSubtree(db, ref, { keepRoot: true });
  return 'varrida';
}

export const onNfeDeleted = onDocumentDeleted(
  {
    document: `${nfeMeta.collectionPath}/{nfeId}`,
    database: process.env.FIREBASE_DATABASE_ID ?? 'default',
  },
  async (event) => {
    // The middle `{pedidoId}` wildcard sits inside the meta-derived path prefix,
    // so its type isn't inferred into `event.params` (only the trailing
    // `{nfeId}` is) — both are present at runtime.
    const { pedidoId, nfeId } = event.params as { pedidoId: string; nfeId: string };
    const resultado = await cascadeNfeDeletion(getDb(), pedidoId, nfeId);
    logger.info(
      resultado === 'recriada'
        ? `onNfeDeleted: ${pedidoId}/${nfeId} → a new NF-e already holds the path; nothing deleted`
        : `onNfeDeleted: ${pedidoId}/${nfeId} → cartacorrecao deleted`,
    );
  },
);
