'use client';

/**
 * "Desvincular NF-e" row action for both `/pedidos` lists: with exactly one
 * pedido selected, move its latest NF-e onto a `cancelado` copy pedido so this
 * one can emit a new NF-e. The flow — fresh reads, the state-specific
 * confirmation, the call and its notifications — is `useDesvincularNfe`.
 *
 * Absent (not disabled) without fiscal write AND pedido write: the route
 * refuses the call without both, so the button would only ever fail.
 */
import type { ReactNode } from 'react';
import { IconLinkOff } from '@tabler/icons-react';
import type { Pedido } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { useDesvincularNfe } from './useDesvincularNfe';

export function useDesvincularNfeAction(): {
  readonly action: ActionConfig<Pedido> | null;
  readonly element: ReactNode;
} {
  const { permitido, desvincular, element } = useDesvincularNfe();
  if (!permitido) return { action: null, element };
  return {
    action: {
      id: 'desvincular-nfe',
      label: 'Desvincular NF-e',
      color: 'orange',
      icon: <IconLinkOff size={16} />,
      requiresSelection: true,
      maxSelection: 1,
      refreshOnComplete: true,
      run: async (rows) => {
        const row = rows[0];
        if (!row) return;
        await desvincular(row.id);
      },
    },
    element,
  };
}
