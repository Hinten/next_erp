'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { ObjectViewDeletionContext } from '@delfrance/ui';
import { SavedDeletionContext } from './savedDeletion';
import { useIsSuperUser } from './useIsSuperUser';

export function SavedDeletionProvider({ children }: { children: ReactNode }) {
  const allowed = useIsSuperUser();
  const current = useRef(false);
  useLayoutEffect(() => {
    current.current = allowed;
    return () => {
      current.current = false;
    };
  }, [allowed]);
  const canDeleteNow = useCallback(() => current.current, []);
  const value = useMemo(() => ({ allowed, canDeleteNow }), [allowed, canDeleteNow]);
  return (
    <SavedDeletionContext.Provider value={value}>
      <ObjectViewDeletionContext.Provider value={canDeleteNow}>
        {children}
      </ObjectViewDeletionContext.Provider>
    </SavedDeletionContext.Provider>
  );
}
