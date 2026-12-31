import { writeBatch } from 'firebase/firestore';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { enterConversa, type ActionActor } from './conversaActions';

/**
 * Enters the conversa, with its event, in one commit. The actions menu uses the same
 * `enterConversa`, so every way in writes the same thing.
 */
export async function entrarNaConversa(actor: ActionActor, conversaId: string): Promise<void> {
  const db = getFirebaseFirestore();
  const batch = writeBatch(db);
  enterConversa({ batch, db, conversaId, actor, now: Date.now() });
  await batch.commit();
}
