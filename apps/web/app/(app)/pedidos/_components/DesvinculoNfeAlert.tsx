'use client';

/**
 * The two ends of a "Desvincular NF-e" move, shown atop the pedido form:
 *   - on the COPY (`nfeDesvinculadaDe` set): this pedido only holds a note
 *     moved from another one — link back to it;
 *   - on the ORIGINAL (`nfesDesvinculadas`): which notes left, when, and the
 *     copy each one is on.
 * Both fields are server-owned (apps/nfe writes them in the move's
 * transaction), so the form's own doc carries them — no extra read.
 */
import Link from 'next/link';
import { Alert, Anchor, List, Stack, Text } from '@mantine/core';
import { IconLinkOff } from '@tabler/icons-react';
import { ESTADO_NFE_LABELS, idFromRefOrNull, type Pedido } from '@delfrance/schemas';

import { formatDateTime } from '@/lib/pedido-print/format';

import { DIRECAO } from './direcao';

export type DesvinculoNfeAlertPedido = Pick<
  Pedido,
  'nfeDesvinculadaDe' | 'nfesDesvinculadas' | 'ehSaida'
>;

export function DesvinculoNfeAlert({ pedido }: { pedido?: DesvinculoNfeAlertPedido }) {
  if (!pedido) return null;
  const editarPath = DIRECAO[pedido.ehSaida === false ? 'entrada' : 'saida'].editarPath;

  const origemId = idFromRefOrNull(pedido.nfeDesvinculadaDe);
  if (origemId !== null) {
    return (
      <Alert
        color="gray"
        icon={<IconLinkOff size={16} />}
        title="Pedido cópia de NF-e desvinculada"
      >
        <Stack gap={4}>
          <Text size="sm">
            Este pedido guarda uma NF-e desvinculada de outro pedido. Ele não movimenta estoque,
            pagamentos, frete nem marketplace, e seu estado não pode ser alterado. Daqui você pode
            cancelar a NF-e ou fazer a devolução integral.
          </Text>
          <Anchor component={Link} href={editarPath(origemId)} size="sm">
            Abrir pedido de origem
          </Anchor>
        </Stack>
      </Alert>
    );
  }

  const movidas = pedido.nfesDesvinculadas ?? [];
  if (movidas.length === 0) return null;
  return (
    <Alert
      color="blue"
      icon={<IconLinkOff size={16} />}
      title={movidas.length === 1 ? 'NF-e desvinculada' : 'NF-es desvinculadas'}
    >
      <List size="sm" spacing={4}>
        {movidas.map((m) => {
          const copiaId = idFromRefOrNull(m.pedidoOuterRef);
          return (
            <List.Item key={m.chave}>
              NF-e nº {m.numeracao ?? '—'}
              {m.serie != null && ` (série ${m.serie})`}, {ESTADO_NFE_LABELS[m.estadoNfe]},
              desvinculada em {formatDateTime(m.em)}
              {copiaId !== null && (
                <>
                  {' — '}
                  <Anchor component={Link} href={editarPath(copiaId)} size="sm">
                    abrir pedido cópia
                  </Anchor>
                </>
              )}
            </List.Item>
          );
        })}
      </List>
    </Alert>
  );
}
