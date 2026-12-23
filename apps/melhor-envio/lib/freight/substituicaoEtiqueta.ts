/**
 * When a pedido's freight may take a NEW label in place of the anchored one
 * (buying again after the old label was cancelled or expired).
 *
 * This is the PEDIDO's half of the rule, pure over the raw document. Melhor
 * Envio's half — the old label really is cancelled or expired — is
 * `situacaoDaEtiqueta` in `freight-br`, decided from a fresh `getOrder`.
 *
 * ⚠️ Evaluated twice per buy, from two different snapshots: when the claim is
 * taken (before anything is created at Melhor Envio) and again inside the swap
 * transaction (before anything is paid). One function, so the two cannot drift.
 */
import { ESTADO_PEDIDO, ESTADOS_FRETE_MERCADORIA_FORA } from '@delfrance/schemas';

import { intFreteIdFromOuterRef, readFrete } from './notificacao';

/** What the operator confirmed, bound to the account the buy runs on. */
export interface SubstituicaoEtiqueta {
  /**
   * The label the operator saw and confirmed replacing. COMPARED with the
   * stored anchor, never used as one: a tab left open on an older label must not
   * replace the label someone else bought since.
   */
  readonly anterior: string;
  readonly intFreteId: string;
}

export type MotivoRecusaSubstituicao =
  | 'etiqueta-mudou'
  | 'conta-mudou'
  | 'pedido-cancelado'
  | 'mercadoria-fora';

/** `freteInicial.printLabelId` of a raw pedido, or `null`. */
export function ancoraDe(data: unknown): string | null {
  if (data === null || typeof data !== 'object') return null;
  const frete = (data as { freteInicial?: unknown }).freteInicial;
  if (frete === null || typeof frete !== 'object') return null;
  const id = (frete as { printLabelId?: unknown }).printLabelId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** Why this pedido may not get another label at all, whichever one it holds. */
export function impedimentoDoPedido(
  data: unknown,
): Extract<MotivoRecusaSubstituicao, 'pedido-cancelado' | 'mercadoria-fora'> | null {
  if ((data as { estado?: unknown } | null)?.estado === ESTADO_PEDIDO.cancelado) {
    return 'pedido-cancelado';
  }
  const { estado } = readFrete(data);
  if ((ESTADOS_FRETE_MERCADORIA_FORA as ReadonlySet<string | null>).has(estado)) {
    return 'mercadoria-fora';
  }
  return null;
}

/** `null` when the pedido's side allows the replacement. */
export function motivoRecusaSubstituicao(
  data: unknown,
  substituicao: SubstituicaoEtiqueta,
): MotivoRecusaSubstituicao | null {
  if (ancoraDe(data) !== substituicao.anterior) return 'etiqueta-mudou';
  const conta = intFreteIdFromOuterRef(readFrete(data).integracaoFreteOuterRef);
  if (conta !== substituicao.intFreteId) return 'conta-mudou';
  return impedimentoDoPedido(data);
}

/** The operator copy. Every refusal happens before `checkout`: nothing was paid. */
export const MENSAGEM_RECUSA_SUBSTITUICAO: Readonly<Record<MotivoRecusaSubstituicao, string>> = {
  'etiqueta-mudou':
    'A etiqueta do pedido mudou depois que você abriu esta tela. Nada foi pago. Confira a etiqueta atual antes de comprar outra.',
  'conta-mudou':
    'A integração de frete do pedido mudou depois que você abriu esta tela. Nada foi pago. Recarregue a lista e tente de novo.',
  'pedido-cancelado': 'O pedido está cancelado. Nenhuma etiqueta nova foi paga.',
  'mercadoria-fora':
    'O frete do pedido indica que a mercadoria já saiu. Nenhuma etiqueta nova foi paga.',
};
