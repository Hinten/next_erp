'use client';

import { createContext, useContext } from 'react';
import { DRAFT_ROW, draftEditorRow, useObjectViewSections } from '@delfrance/ui';

export const SavedDeletionContext = createContext<{
  allowed: boolean;
  canDeleteNow: () => boolean;
}>({
  allowed: false,
  canDeleteNow: () => false,
});

export function useSavedDeletion() {
  return useContext(SavedDeletionContext);
}

export function useEditorDeletion(parentIsDraft = false) {
  const protectSavedItems = useObjectViewSections()?.protectSavedItems ?? false;
  const { allowed, canDeleteNow } = useSavedDeletion();
  function isDraft(row: unknown) {
    return (
      parentIsDraft ||
      !protectSavedItems ||
      (typeof row === 'object' && row !== null && DRAFT_ROW in row && row[DRAFT_ROW] === true)
    );
  }
  return {
    isDraft,
    canRemove: (row: unknown) => allowed || isDraft(row),
    mayRemove: (row: unknown) => canDeleteNow() || isDraft(row),
    newRow: <T extends object>(row: T): T => (protectSavedItems ? draftEditorRow(row) : row),
  };
}
