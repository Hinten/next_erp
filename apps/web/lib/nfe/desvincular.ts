/**
 * "Desvincular NF-e" — the pure half of the web flow: which note of a pedido
 * the action targets, and what the operator is told before confirming.
 *
 * The move itself is `POST /api/nfe/desvincular` (apps/nfe): ONE transaction
 * that creates a `cancelado` copy pedido and moves the note and its CC-e
 * records under it. Whether a note can move at all is
 * `motivoNaoDesvincularNfe` in `@delfrance/schemas`, the same predicate the
 * route runs first; the server adds the checks only it can make (a blocking
 * cStat, a pending EPEC, a CC-e in flight).
 */
import { ESTADO_NFE, type NotaFiscalEletronica } from '@delfrance/schemas';

/** A note as the web reads it: its slot id plus the parsed doc. */
export interface NotaDoPedido {
  readonly id: string;
  readonly data: NotaFiscalEletronica;
}

/**
 * The note the action acts on: `nfeId` when the caller names one (the NF-e
 * screen's per-note button, the post-cancel prompt), else the most recently
 * modified — the same note the NF column and the pedido form's lock read
 * (`orderBy('ultima_modificacao', 'desc').limit(1)`). A doc with no
 * `ultima_modificacao` (imported legacy) sorts last; a tie keeps read order.
 */
export function escolherNotaParaDesvincular(
  notas: readonly NotaDoPedido[],
  nfeId?: string,
): NotaDoPedido | null {
  if (nfeId !== undefined) return notas.find((n) => n.id === nfeId) ?? null;
  let escolhida: NotaDoPedido | null = null;
  for (const nota of notas) {
    if (escolhida === null) {
      escolhida = nota;
      continue;
    }
    const atual = nota.data.ultima_modificacao ?? Number.NEGATIVE_INFINITY;
    const melhor = escolhida.data.ultima_modificacao ?? Number.NEGATIVE_INFINITY;
    if (atual > melhor) escolhida = nota;
  }
  return escolhida;
}

/** How long after authorization an `aprovada` note is still worth cancelling first. */
export const JANELA_CANCELAMENTO_RECOMENDADO_MS = 24 * 60 * 60 * 1000;

export interface ConfirmacaoDesvinculo {
  readonly title: string;
  readonly paragrafos: readonly string[];
  /**
   * An `aprovada` note stays valid at SEFAZ after the move, so the operator
   * must tick "Estou ciente do risco" — the others only confirm.
   */
  readonly ciencia: boolean;
}

export interface ConfirmacaoDesvinculoEntrada {
  readonly nota: Pick<NotaFiscalEletronica, 'estado' | 'numeracao' | 'serie' | 'data_autorizacao'>;
  /** The pedido's own estado is `cancelado`: it must be reopened before emitting. */
  readonly pedidoCancelado: boolean;
  readonly agoraMs: number;
}

/**
 * The state-specific confirmation. Every message names the note, says where
 * it goes and what this pedido can do afterwards; the middle paragraph is the
 * part that differs per estado. Called only for a note
 * `motivoNaoDesvincularNfe` accepts.
 */
export function confirmacaoDesvinculo({
  nota,
  pedidoCancelado,
  agoraMs,
}: ConfirmacaoDesvinculoEntrada): ConfirmacaoDesvinculo {
  const n = nota.numeracao;
  const abertura =
    `A NF-e nº ${n} (série ${nota.serie}) sai deste pedido e passa para um novo pedido ` +
    'cópia, com número próprio, no estado Cancelado — sem estoque, pagamentos, frete ' +
    'nem marketplace.';
  const fechamento =
    'Este pedido fica sem NF-e e pode emitir uma nova, com o próximo número da série.' +
    (pedidoCancelado ? ' Ele está cancelado: reabra-o antes de emitir.' : '');

  const meio: string[] = [];
  const ciencia = nota.estado === ESTADO_NFE.aprovada;
  if (nota.estado === ESTADO_NFE.aprovada) {
    meio.push('Esta NF-e está AUTORIZADA e continua válida na SEFAZ — desvincular não a cancela.');
    const autorizadaHa = nota.data_autorizacao == null ? null : agoraMs - nota.data_autorizacao;
    if (autorizadaHa !== null && autorizadaHa < JANELA_CANCELAMENTO_RECOMENDADO_MS) {
      meio.push(
        'Ela foi autorizada há menos de 24 horas e pode estar no prazo de cancelamento: ' +
          'se a venda não aconteceu, prefira "Cancelar NF-e" na tela de NF-e do pedido antes.',
      );
    }
    meio.push(
      'Depois, pelo pedido cópia, cancele a NF-e (se ainda estiver no prazo) ou faça a ' +
        'devolução integral.',
    );
  } else if (nota.estado === ESTADO_NFE.cancelada) {
    meio.push('A NF-e cancelada fica arquivada no pedido cópia, onde a DANFE continua disponível.');
  } else if (nota.estado === ESTADO_NFE.numeracaoInutilizada) {
    meio.push(
      `A numeração inutilizada fica registrada no pedido cópia; o número ${n} não volta a ser usado.`,
    );
  } else if (nota.estado === ESTADO_NFE.error) {
    meio.push(
      `O número ${n} não será reaproveitado por este pedido.`,
      'Se a SEFAZ chegou a receber esta nota, ela pode estar registrada lá: use ' +
        '"Verificar novamente" antes de desvincular.',
    );
  } else {
    // rejeitada — the one remaining estado `motivoNaoDesvincularNfe` accepts.
    meio.push(`O número ${n} da NF-e rejeitada não será reaproveitado por este pedido.`);
  }

  return { title: 'Desvincular NF-e?', paragrafos: [abertura, ...meio, fechamento], ciencia };
}
