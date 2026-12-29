import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { arquivoCollection } from '@delfrance/data/admin/collections';
import { fotoReferenciaMeta, nowMicros, parseProductMediaDir } from '@delfrance/schemas';

import { getDb } from '../lib/admin';

/**
 * Marks the arquivo of a deleted `fotosReferencia` doc (whose id IS the arquivo
 * id) so the next sweep frees the file, instead of waiting for the round-robin
 * backstop to reach it.
 *
 * The mark is only a signal: the sweep re-reads the gallery and the references
 * in one transaction, so a photo that was restored to the gallery is kept.
 */
export async function markDeletedFotoReferencia(
  db: Firestore,
  produtoId: string,
  arquivoId: string,
): Promise<boolean> {
  const ref = arquivoCollection.docRef(db, {}, arquivoId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const data = snap.data() ?? {};
  // Never mark another produto's file, nor one the sweep could not verify.
  if (parseProductMediaDir(data.filepath as string | null | undefined)?.produtoId !== produtoId)
    return false;
  if (data.markedForDeletionAt != null) return false; // do not reset the grace clock
  await ref.update({ markedForDeletionAt: nowMicros() });
  logger.info(`markDeletedFotoReferencia: ${arquivoId} marked`);
  return true;
}

export const onFotoReferenciaDeleted = onDocumentDeleted(
  {
    document: `${fotoReferenciaMeta.collectionPath}/{arquivoId}`,
    database: process.env.FIREBASE_DATABASE_ID ?? 'default',
  },
  async (event) => {
    // `{produtoId}` sits inside the meta-derived prefix, so only its type is
    // missing from `event.params`; both are present at runtime.
    const { produtoId, arquivoId } = event.params as { produtoId: string; arquivoId: string };
    await markDeletedFotoReferencia(getDb(), produtoId, arquivoId);
  },
);
