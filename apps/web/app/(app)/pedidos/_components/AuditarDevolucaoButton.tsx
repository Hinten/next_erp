'use client';

import { useState } from 'react';
import { Button } from '@mantine/core';
import { IconReportSearch } from '@tabler/icons-react';

import { ROTULO_AUDITAR_DEVOLUCAO, useAuditarDevolucao } from './useAuditarDevolucaoAction';

/**
 * "Auditar devolução" in the Incidentes tab of a sale with linked devoluções, or with
 * a return or claim its channel imported. A devolução's result card appears in the tab
 * by itself: the tab listens to the incidentes, and the channel backend writes the
 * audit there. Without a devolução nothing is stored, so only the window shows it.
 */
export function AuditarDevolucaoButton({ pedidoId }: { pedidoId: string }) {
  const { permitido, auditar, element } = useAuditarDevolucao();
  const [ocupado, setOcupado] = useState(false);
  if (!permitido) return null;
  return (
    <>
      <Button
        type="button"
        variant="default"
        leftSection={<IconReportSearch size={16} />}
        loading={ocupado}
        onClick={() => {
          setOcupado(true);
          void auditar(pedidoId).finally(() => setOcupado(false));
        }}
      >
        {ROTULO_AUDITAR_DEVOLUCAO}
      </Button>
      {element}
    </>
  );
}
