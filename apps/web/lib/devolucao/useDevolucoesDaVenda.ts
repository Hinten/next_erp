'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { lerDevolucoesDaVenda } from '@delfrance/data/pedido';
import type { AuditoriaDevolucao } from '@delfrance/schemas';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';

export interface DevolucoesAuditadas {
  /** How many devoluções of the sale returned something. */
  devolucoes: number;
  /** The audits, without the ones of a cancelled devolução. */
  auditorias: readonly AuditoriaDevolucao[];
}

/**
 * What the "do not add these amounts up" notices of a sale's audits compare against. A
 * cancelled devolução stays linked to its sale and its audit stays stored, so both have
 * to be left out, and only the devolução itself says it was cancelled.
 *
 * It reads (by id) only when a notice could show at all. Until it answers, or when it
 * cannot, everything `listadas` counts: a notice too many beats amounts added twice.
 */
export function useDevolucoesDaVenda(
  pedidoId: string,
  listadas: number,
  auditorias: readonly AuditoriaDevolucao[],
): DevolucoesAuditadas {
  const auditadas = useMemo(
    () => [...new Set(auditorias.map((a) => a.entradaId))].sort(),
    [auditorias],
  );
  const { data } = useQuery({
    queryKey: ['devolucoes-da-venda', pedidoId, listadas, auditadas],
    enabled: auditadas.length > 0 && (listadas > 1 || auditadas.length > 1),
    // A devolução is cancelled on its own page, often in another tab.
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: () =>
      lerDevolucoesDaVenda(createClientPedidoPort(getFirebaseFirestore()), pedidoId, auditadas),
  });
  return useMemo(
    () =>
      data === undefined
        ? { devolucoes: listadas, auditorias }
        : {
            devolucoes: data.quantas,
            auditorias: auditorias.filter((a) => !data.canceladas.has(a.entradaId)),
          },
    [data, listadas, auditorias],
  );
}
