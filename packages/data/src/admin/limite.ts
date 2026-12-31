import type { DocumentReference, Firestore, Timestamp } from 'firebase-admin/firestore';

/**
 * Spends `custo` from the counter in `ref`, or answers false and spends nothing
 * when that would pass `maximo`. The count lives in Firestore, so adding instances
 * does not multiply the allowance.
 *
 * The caller puts the window in the document id: a new window is a new document,
 * and `expiraEm` (a TTL field) removes the old one.
 */
export async function consumirLimite(
  db: Firestore,
  ref: DocumentReference,
  { custo, maximo, expiraEm }: { custo: number; maximo: number; expiraEm: Timestamp },
): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const usado = Number((await tx.get(ref)).get('used') ?? 0);
    if (usado + custo > maximo) return false;
    tx.set(ref, { used: usado + custo, expiraEm });
    return true;
  });
}
