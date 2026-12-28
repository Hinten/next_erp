'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { lerDevolucoesDaVenda } from '@delfrance/data/pedido';
import type { AuditoriaDevolucao } from '@delfrance/schemas';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';

/** What one audit's amounts may repeat on. */
export interface DevolucoesAuditadas {
  devolucoes: number;
  auditorias: readonly AuditoriaDevolucao[];
}

/**
 * What the "do not add these amounts up" notice of each audit of a sale compares
 * against, by the audit's `entradaId`. A cancelled devolução stays linked to its sale and
 * its audit stays stored, and only the devolução itself says it was cancelled: a live
 * one's notice leaves it out. The cancelled one's own panel still shows amounts, so it
 * compares against every other audit.
 *
 * It reads (by id) only when a notice could show at all. Until it answers, or when it
 * cannot, everything `listadas` counts: a notice too many beats amounts added twice.
 */
export function useDevolucoesDaVenda(
  pedidoId: string,
  listadas: number,
  auditorias: readonly AuditoriaDevolucao[],
): (entradaId: string) => DevolucoesAuditadas {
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
  return (entradaId) => {
    if (data === undefined) return { devolucoes: listadas, auditorias };
    if (data.canceladas.has(entradaId)) return { devolucoes: data.quantas + 1, auditorias };
    return {
      devolucoes: data.quantas,
      auditorias: auditorias.filter((a) => !data.canceladas.has(a.entradaId)),
    };
  };
}
