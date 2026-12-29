/**
 * The extra check for a send approved in the ERP review. `verifyCaller` proves
 * permission only, not revocation or the login's age, so a reviewed route calls
 * this after it and before contacting Mercado Livre. It never replaces
 * `verifyCaller`: it verifies the same bearer token again, with revocation, and
 * binds it to the caller already authorized. The login must carry the superuser
 * mask. Null means refused.
 */
import { FirebaseAuthError } from 'firebase-admin/auth';
import { hasPerm } from '@delfrance/auth';
import { SUPERUSER_MASK } from '@delfrance/schemas';

import { getAdminAuth } from '@/lib/firebase/admin';
import { isRecentOwner, type RecentOwner } from './recentOwner';
import type { VerifiedCaller } from './verifyCaller';

export async function verifyRecentOwner(
  req: Request,
  caller: VerifiedCaller,
): Promise<RecentOwner | null> {
  const token = req.headers.get('authorization')?.slice('Bearer '.length);
  if (!token) return null;
  try {
    const decoded = await getAdminAuth().verifyIdToken(token, true);
    const owner = { uid: decoded.uid, authTime: decoded.auth_time };
    return owner.uid === caller.uid &&
      isRecentOwner(owner) &&
      hasPerm(typeof decoded.permissions === 'string' ? decoded.permissions : '', SUPERUSER_MASK)
      ? owner
      : null;
  } catch (err) {
    if (err instanceof FirebaseAuthError) return null;
    throw err;
  }
}
