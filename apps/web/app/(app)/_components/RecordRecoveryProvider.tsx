'use client';

import type { ReactNode } from 'react';
import { RecordRecoveryContext } from '@delfrance/ui';
import { RecoveryLink } from '../../_recovery/RecoveryLink';

const link = <RecoveryLink />;

/** Gives every record editor the ERP's own way out of a broken local cache. */
export function RecordRecoveryProvider({ children }: { children: ReactNode }) {
  return <RecordRecoveryContext.Provider value={link}>{children}</RecordRecoveryContext.Provider>;
}
