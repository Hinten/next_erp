import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { isActiveSuperUser, usuarioAccessSchema } from '@delfrance/schemas';
import { createReadCache, READ_CACHE_TTL } from '../cache';
import { usuarioCollection } from '../collections';

/**
 * Whether `usuarios/{uid}` is an active superuser right now. A malformed document
 * is refused, never read tolerantly. This is half of the rule: the login must also
 * carry the full mask (`isSuperUserBits`), which only the caller can see.
 *
 * Pass `tx` wherever the answer authorizes a write, so losing the access and the
 * write cannot both win.
 */
export async function readActiveSuperUser(
  db: Firestore,
  uid: string,
  tx?: Transaction,
): Promise<boolean> {
  const ref = usuarioCollection.docRef(db, {}, uid);
  const doc = tx ? await tx.get(ref) : await ref.get();
  const user = usuarioAccessSchema.safeParse(doc.data());
  return user.success && isActiveSuperUser(user.data);
}

// Only "yes" is kept: a refusal is read again, so granting the option works at once.
const cache = createReadCache<string, boolean>({
  name: 'access:active-super-user',
  ttlMs: READ_CACHE_TTL.volatile,
  maxEntries: 100,
  isNegative: (active) => !active,
  negativeTtlMs: 0,
});

/**
 * The same answer, up to 60 seconds old. Only for opening a request or for a
 * read-only lookup. Anything that writes calls `readActiveSuperUser` in its
 * transaction instead.
 */
export function cachedActiveSuperUser(db: Firestore, uid: string): Promise<boolean> {
  return cache.get(uid, () => readActiveSuperUser(db, uid));
}
