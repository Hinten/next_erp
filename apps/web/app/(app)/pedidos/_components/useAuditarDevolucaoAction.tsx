'use client';

/**
 * "Auditar devolução" for a devolução that already exists — the one flow behind
 * the row action of both pedidos lists and the button in the sale's Incidentes
 * tab. (A NEW devolução is audited by its creation flow, `NovoPedidoView`.)
 *
 * It finds the (origin sale, devolução) pairs of the pedido and opens one window
 * with ALL of them, each with its items and its own check
 * (`AuditoriasDevolucaoDialog`). The channel backend re-validates everything and
 * creates the audit when there is none; one that already exists is checked again.
 *
 * A Mercado Livre or Shopee sale with NO devolução is asked about directly: a return
 * exists on the marketplace before anybody creates the devolução here. That answer is
 * only shown, never stored.
 *
 * Runs on fresh docs, never the list row: a hidden column strips fields from the
 * Pipeline-projected `row.data` (see `useDevolucaoIntegralAction`).
 */
import { useRef, type ReactNode } from 'react';
import { IconReportSearch } from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import { localizarAuditoriasDevolucao, type AuditoriasLocalizadas } from '@delfrance/data/pedido';
import type { Pedido } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { usePermission } from '@/lib/auth/usePermission';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { showErrorNotification } from '@/lib/notifications/showErrorNotification';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';

import { mensagemDaRecusa, useAuditoriasDevolucaoPrompt } from './AuditoriasDevolucaoDialog';

export const ROTULO_AUDITAR_DEVOLUCAO = 'Auditar devolução';

/**
 * Everything the flow needs: the channel route requires pedido write, and the
 * browser reads the pedidos, the origin's `integracao` and the devolução's
 * `operacao` (fiscal) under the caller's own Firestore rules. Missing any of
 * them, the button could only ever fail.
 */
const PERMISSOES = PERM.pedido.read | PERM.pedido.write | PERM.integracao.read | PERM.fiscal.read;

export interface UseAuditarDevolucaoResult {
  /** Pedido write plus the reads the flow makes — see `PERMISSOES`. */
  readonly permitido: boolean;
  /** Resolves when the operator closes the result (or there was nothing to audit). */
  readonly auditar: (pedidoId: string) => Promise<void>;
  /** Render once in the view that owns the hook. */
  readonly element: ReactNode;
}

export function useAuditarDevolucao(): UseAuditarDevolucaoResult {
  const { allowed: permitido } = usePermission(PERMISSOES);
  const { mostrarAuditorias, element } = useAuditoriasDevolucaoPrompt();
  // A second click while the first is still reading would open two checks.
  const emAndamento = useRef(false);

  async function executar(pedidoId: string) {
    let localizadas: AuditoriasLocalizadas;
    try {
      localizadas = await localizarAuditoriasDevolucao(
        createClientPedidoPort(getFirebaseFirestore()),
        pedidoId,
      );
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      showErrorNotification({ title: ROTULO_AUDITAR_DEVOLUCAO, message: err.message });
      return;
    }

    if (localizadas.candidatas.length === 0 && localizadas.consulta === null) {
      const recusas = localizadas.recusa
        ? [localizadas.recusa]
        : localizadas.recusadas.map((r) => r.recusa);
      showErrorNotification({
        title: ROTULO_AUDITAR_DEVOLUCAO,
        message: [...new Set(recusas.map(mensagemDaRecusa))].join(' '),
        color: 'yellow',
      });
      return;
    }

    await mostrarAuditorias(localizadas);
  }

  async function auditar(pedidoId: string) {
    if (emAndamento.current) return;
    emAndamento.current = true;
    try {
      await executar(pedidoId);
    } finally {
      emAndamento.current = false;
    }
  }

  return { permitido, auditar, element };
}

/** The row action; absent (not disabled) without the permissions the flow needs. */
export function useAuditarDevolucaoAction(): {
  readonly action: ActionConfig<Pedido> | null;
  readonly element: ReactNode;
} {
  const { permitido, auditar, element } = useAuditarDevolucao();
  if (!permitido) return { action: null, element };
  return {
    action: {
      id: 'auditar-devolucao',
      label: ROTULO_AUDITAR_DEVOLUCAO,
      icon: <IconReportSearch size={16} />,
      requiresSelection: true,
      maxSelection: 1,
      run: async (rows) => {
        const row = rows[0];
        if (row) await auditar(row.id);
      },
    },
    element,
  };
}
