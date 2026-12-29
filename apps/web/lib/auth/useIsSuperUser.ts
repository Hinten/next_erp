'use client';

import { useMemo } from 'react';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { isActiveSuperUser, isSuperUserBits, usuarioAccessSchema } from '@delfrance/schemas';
import { usuarioCollection } from '../data/usuarioCollection';
import { getFirebaseFirestore } from '../firebase/client';
import { useAuth } from './useAuth';
import { useTenant } from './useTenant';

/**
 * `loading` means the answer is not known, which includes a profile the server has
 * not confirmed (offline, or a write still pending). `allowed` is only ever a
 * confirmed yes.
 */
export function useSuperUserAccess(): { allowed: boolean; loading: boolean } {
  const { user } = useAuth();
  const { claims, loading: claimsLoading } = useTenant();
  const uid = user?.uid;
  const permissions = claims?.uid === uid ? claims?.permissions : null;
  const hasFullMask =
    permissions != null && /^\d+$/.test(permissions) && isSuperUserBits(BigInt(permissions));
  const ref = useMemo(
    () => (uid && hasFullMask ? usuarioCollection.docRef(getFirebaseFirestore(), {}, uid) : null),
    [uid, hasFullMask],
  );
  const snapshot = useDocSnapshot(ref);
  // Claims of another uid are the previous login's: this one's are on the way.
  if (!ref) {
    return { allowed: false, loading: claimsLoading || (claims != null && claims.uid !== uid) };
  }
  if (snapshot.error) return { allowed: false, loading: false };
  if (
    snapshot.documentPath !== ref.path ||
    snapshot.fromCache !== false ||
    snapshot.hasPendingWrites
  ) {
    return { allowed: false, loading: true };
  }
  const profile = usuarioAccessSchema.safeParse(snapshot.data?.data);
  return { allowed: profile.success && isActiveSuperUser(profile.data), loading: false };
}

export function useIsSuperUser(): boolean {
  return useSuperUserAccess().allowed;
}
