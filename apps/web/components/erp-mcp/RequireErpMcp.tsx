'use client';

import type { ReactNode } from 'react';
import { Alert, Loader } from '@mantine/core';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { useErpMcp } from '@/lib/erp-mcp/useErpMcp';

/** Page gate for the MCP screens. `disabled` is what a build without the MCP says. */
export function RequireErpMcp({ disabled, children }: { disabled: string; children: ReactNode }) {
  const { allowed, loading } = useErpMcp();
  if (!ERP_MCP_ENABLED) return <Alert color="gray">{disabled}</Alert>;
  if (loading) return <Loader />;
  if (!allowed)
    return (
      <Alert color="gray" title="Acesso restrito">
        Só super usuários ativos podem usar o MCP. Se você recebeu esse acesso agora, saia do ERP e
        entre novamente.
      </Alert>
    );
  return children;
}
