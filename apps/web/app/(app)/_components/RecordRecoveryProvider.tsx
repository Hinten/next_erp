'use client';

import type { ReactNode } from 'react';
import { Text } from '@mantine/core';
import { RecordRecoveryContext } from '@delfrance/ui';
import { RecoveryLink } from '../../_recovery/RecoveryLink';

const recovery = (
  <Text size="sm" component="div">
    Se a conexão estiver funcionando e este aviso continuar: <RecoveryLink />
  </Text>
);

/** Gives every record editor the ERP's own way out of a broken local cache. */
export function RecordRecoveryProvider({ children }: { children: ReactNode }) {
  return (
    <RecordRecoveryContext.Provider value={recovery}>{children}</RecordRecoveryContext.Provider>
  );
}
