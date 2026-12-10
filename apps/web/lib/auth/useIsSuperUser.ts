'use client';

import { useMemo } from 'react';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { isSuperUserBits, usuarioAccessSchema } from '@delfrance/schemas';
import { usuarioCollection } from '../data/usuarioCollection';
import { getFirebaseFirestore } from '../firebase/client';
import { useAuth } from './useAuth';
import { useTenant } from './useTenant';

export function useIsSuperUser(): boolean {
  const { user } = useAuth();
  const { claims } = useTenant();
  const uid = user?.uid;
  const permissions = claims?.uid === uid ? claims?.permissions : null;
  const hasFullMask =
    permissions != null && /^\d+$/.test(permissions) && isSuperUserBits(BigInt(permissions));
  const ref = useMemo(
    () => (uid && hasFullMask ? usuarioCollection.docRef(getFirebaseFirestore(), {}, uid) : null),
    [uid, hasFullMask],
  );
  const snapshot = useDocSnapshot(ref);
  if (
    !ref ||
    snapshot.documentPath !== ref.path ||
    snapshot.fromCache !== false ||
    snapshot.hasPendingWrites
  ) {
    return false;
  }
  const profile = usuarioAccessSchema.safeParse(snapshot.data?.data);
  return (
    profile.success &&
    profile.data.ativo &&
    profile.data.isSuperUser &&
    profile.data.externalId === null
  );
}
