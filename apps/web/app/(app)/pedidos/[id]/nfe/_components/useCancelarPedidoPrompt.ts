'use client';

/**
 * Post-cancelamento prompt: after an NF-e cancelamento is homologated, ask what
 * happens to the pedido. Three answers:
 *   - **Desvincular para emitir nova NF-e** — the usual reason to cancel: move
 *     the cancelled note onto a `cancelado` copy pedido (`useDesvincularNfe`),
 *     so this pedido can emit a new one. Offered only with fiscal + pedido
 *     write, which the route requires;
 *   - **Cancelar o pedido também** — the sale is off (#74, legacy
 *     `cancelamentoNFe.dart:229-261`);
 *   - **Nada por enquanto** — both stay possible later, from the list.
 *
 * The hook — rather than the inline form — owns the dialog **on purpose**.
 * `POST /api/nfe/cancelar` persists `estado: 'c'` before it answers, so by the
 * time `client.cancelar()` resolves the NF-e screen's `onSnapshot` is already
 * delivering `cancelada` and the `CancelarNFeForm` (rendered only while the
 * NF-e is aprovada) unmounts. A dialog owned by the form would be torn down
 * with it and its `confirm()` promise would never settle — the operator would
 * never see the prompt. Owned by the page, which stays mounted, it survives.
 *
 * Mirrors `pedidos/_components/useEmitirEntradaPrompt`, the other post-action
 * prompt in this codebase.
 */
import type { ReactNode } from 'react';
import { FirebaseError } from 'firebase/app';
import { notifications } from '@mantine/notifications';
import { cancelarPedido } from '@delfrance/data/pedido';

import { createClientPedidoPort } from '@/lib/pedidos/clientPort';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useEscolhaDialog } from '@/app/(app)/pedidos/_components/ConfirmDialog';
import type { UseDesvincularNfeResult } from '@/app/(app)/pedidos/_components/useDesvincularNfe';

export type EscolhaPosCancelamento = 'desvincular' | 'cancelar' | 'nada';

export interface UseCancelarPedidoPromptResult {
  /** Await after a homologated NF-e cancelamento; resolves once the flow is done. */
  promptCancelarPedido: (pedidoId: string, nfeId: string) => Promise<void>;
  /** Render once in the view that owns the hook (the choice dialog). */
  element: ReactNode;
}

/**
 * @param desvinculo the page's own `useDesvincularNfe()` — one instance per
 *   page, so its confirm dialog is rendered once.
 */
export function useCancelarPedidoPrompt(
  desvinculo: Pick<UseDesvincularNfeResult, 'permitido' | 'desvincular'>,
): UseCancelarPedidoPromptResult {
  const { escolher, element } = useEscolhaDialog<EscolhaPosCancelamento>();

  async function promptCancelarPedido(pedidoId: string, nfeId: string): Promise<void> {
    const escolha = await escolher(
      desvinculo.permitido
        ? {
            title: 'NF-e cancelada — e o pedido?',
            message:
              'Para emitir uma nova NF-e, desvincule a NF-e cancelada: ela passa para um ' +
              'pedido cópia (cancelado) e este pedido fica livre para uma nova NF-e, com novo ' +
              'número. Se a venda não vai acontecer, cancele o pedido.',
            opcoes: [
              { value: 'desvincular', label: 'Desvincular para emitir nova NF-e' },
              { value: 'cancelar', label: 'Cancelar o pedido também', variant: 'light' },
              { value: 'nada', label: 'Nada por enquanto', variant: 'subtle' },
            ],
          }
        : {
            title: 'Cancelar pedido?',
            message: 'Também deseja cancelar o pedido?',
            opcoes: [
              { value: 'cancelar', label: 'Cancelar o pedido também' },
              { value: 'nada', label: 'Nada por enquanto', variant: 'subtle' },
            ],
          },
    );
    if (escolha === 'nada') return;
    if (escolha === 'desvincular') {
      // The choice above already said what the move does — no second question.
      // Failures are notified inside; the cancelamento stays reported either way.
      await desvinculo.desvincular(pedidoId, { nfeId, semConfirmacao: true });
      return;
    }
    try {
      await cancelarPedido(createClientPedidoPort(getFirebaseFirestore()), { pedidoId });
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      // Do not assert the pedido stayed unchanged: the estado write may well
      // have landed, and the `onPedidoChanged` trigger appends the
      // história row from it. Just point the operator at the pedido.
      notifications.show({
        color: 'yellow',
        message: 'Não foi possível confirmar o cancelamento do pedido — verifique o pedido.',
      });
    }
  }

  return { promptCancelarPedido, element };
}
