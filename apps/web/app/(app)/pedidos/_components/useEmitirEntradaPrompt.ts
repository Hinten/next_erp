'use client';

/**
 * Post-save NF-e prompt for a paid entrada or a fiscal-only return. When the entrada has no NF-e yet and its operação
 * is fiscal, offer to emit the NF-e right away. Eligibility read failures skip
 * the prompt silently — the pedido is already saved, so this must never break
 * the save flow.
 */
import type { ReactNode } from 'react';
import { FirebaseError } from 'firebase/app';
import { notifications } from '@mantine/notifications';
import { ESTADO_PEDIDO, FIN_NFE_OPERACAO, idFromRef } from '@delfrance/schemas';
import type { DevolucaoOperacaoInfo } from '@delfrance/data/pedido';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { createClientPedidoPort } from '@/lib/pedidos/clientPort';
import { useNFeClient } from '@/lib/nfe/client';
import { emitirNFeComNotificacao } from './emitirNFeComNotificacao';
import { useConfirmDialog } from './ConfirmDialog';

export interface EmitirEntradaPromptArgs {
  pedidoId: string;
  /** The just-saved estado. */
  estado: unknown;
  /** Only set when creating a full return of a cancelled sale. */
  origemCancelada?: boolean;
  /** A full return without a physical debit can emit without adding stock. */
  semBaixaNaOrigem?: boolean;
  /** The just-saved `operacaoPedidoOuterRef` — the operação must be fiscal. */
  operacaoOuterRef: unknown;
  /**
   * Pre-resolved devolução operação (the #551 integral flow passes
   * the selected operação). When provided, eligibility is `operacao.fiscalCapable`
   * (a devolução entrada must be able to emit a finNFe 4 NF-e) and the
   * no-NFe probe is skipped — the entrada was created milliseconds ago.
   */
  operacao?: DevolucaoOperacaoInfo;
  /**
   * Items saved without a complete reference to their origin NF-e line
   * (`referenciasPendentes`, #1683). On a DEVOLUÇÃO (finNFe 4) any of them
   * means the emission pre-flight refuses the NF-e — SEFAZ's 321 (VC02-14) for
   * an item with no reference, this ERP's policy for one without its `nItem` —
   * so the prompt is replaced by a warning pointing at the Fiscal tab. Ignored
   * for any other finalidade.
   */
  referenciasPendentes?: number;
}

export interface UseEmitirEntradaPromptResult {
  /** Await after a successful entrada save; resolves once the flow is done. */
  promptEmitirEntrada: (args: EmitirEntradaPromptArgs) => Promise<void>;
  /** Render once in the view that owns the hook (the confirm dialog). */
  element: ReactNode;
}

/** Whether the prompt applies, and whether the entrada is a devolução (finNFe 4). */
interface Elegibilidade {
  readonly elegivel: boolean;
  readonly devolucao: boolean;
}

const NAO_ELEGIVEL: Elegibilidade = { elegivel: false, devolucao: false };

/**
 * Eligibility. With a pre-resolved `operacao` (#551 integral):
 * `operacao.fiscalCapable`, no reads — and `fiscalCapable` already means
 * finNFe 4. Otherwise (plain entrada / edit page), one-shot reads: the pedido
 * has no `nfev4` doc yet AND its operação exists and is fiscal
 * (`ehFiscal !== false`). A `FirebaseError` on either read skips the prompt
 * silently.
 */
async function elegibilidade(args: EmitirEntradaPromptArgs): Promise<Elegibilidade> {
  if (args.operacao) {
    return { elegivel: args.operacao.fiscalCapable, devolucao: args.operacao.fiscalCapable };
  }
  try {
    const port = createClientPedidoPort(getFirebaseFirestore());
    if (await port.hasNFe(args.pedidoId)) return NAO_ELEGIVEL;
    const operacaoId =
      typeof args.operacaoOuterRef === 'string' && args.operacaoOuterRef !== ''
        ? idFromRef(args.operacaoOuterRef)
        : '';
    if (operacaoId === '') return NAO_ELEGIVEL;
    const operacao = await port.getOperacao(operacaoId);
    // Laxer than the integral path's fiscalCapable: a plain compra entrada
    // doesn't require finNFe 4 — any fiscal operação may emit its NF-e.
    if (operacao === null || operacao.ehFiscal === false) return NAO_ELEGIVEL;
    return { elegivel: true, devolucao: operacao.finNFe === FIN_NFE_OPERACAO.devolucao };
  } catch (err) {
    if (err instanceof FirebaseError) return NAO_ELEGIVEL;
    throw err;
  }
}

export function useEmitirEntradaPrompt(): UseEmitirEntradaPromptResult {
  const { confirm, element } = useConfirmDialog();
  const nfeClient = useNFeClient();

  async function promptEmitirEntrada(args: EmitirEntradaPromptArgs): Promise<void> {
    const retornoFiscal =
      args.operacao?.fiscalCapable &&
      ((args.estado === ESTADO_PEDIDO.cancelado && args.origemCancelada) ||
        (args.estado === ESTADO_PEDIDO.iniciado && args.semBaixaNaOrigem));
    if (args.estado !== ESTADO_PEDIDO.pago && !retornoFiscal) return;
    const { elegivel, devolucao } = await elegibilidade(args);
    if (!elegivel) return;

    const pendentes = args.referenciasPendentes ?? 0;
    if (devolucao && pendentes > 0) {
      notifications.show({
        color: 'yellow',
        autoClose: 10_000,
        message:
          `${pendentes} ${pendentes === 1 ? 'item está' : 'itens estão'} sem a referência ao item ` +
          'da NF-e de origem — a NF-e desta devolução não seria emitida. Complete na aba Fiscal ' +
          '("Preencher a partir das NF-e de origem") e emita por lá.',
      });
      return;
    }

    const emitir = await confirm({
      title: 'Emitir NF-e',
      message: 'Deseja emitir uma NF-e para esta entrada?',
    });
    if (!emitir) return;

    await emitirNFeComNotificacao(nfeClient, args.pedidoId);
  }

  return { promptEmitirEntrada, element };
}
