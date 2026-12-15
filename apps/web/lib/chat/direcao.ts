/**
 * Message alignment and delivery indicators for the thread and sidebar.
 * A delivery indicator can also appear on a teammate's left-aligned bubble.
 *
 * It lives in one place because it used to live in three, each keying on a
 * different field: the bubble on `user_id === myUid`, the tile on `estadoEnvio`,
 * the preview on `user_id` again. They disagreed about the same message.
 */
import {
  ESTADO_ENVIO,
  ORIGEM_CONVERSA,
  ORIGEM_RULES,
  TIPO_MENSAGEM,
  ehEstadoDeSaida,
} from '@delfrance/schemas';
import type { Mensagem, OrigemConversa } from '@delfrance/schemas';

/** The fields the rule reads — a full `Mensagem` satisfies it structurally. */
export type DirecaoMensagem = Pick<Mensagem, 'user_id'> & {
  readonly estadoEnvio?: Mensagem['estadoEnvio'];
  readonly clienteMensagemOuterRef?: Mensagem['clienteMensagemOuterRef'];
};

export interface DirecaoContexto {
  /** The logged-in operator's uid. */
  readonly myUid?: string | null;
  /** The conversa's origem. Absent ⇒ fall back to the send state. */
  readonly origem?: OrigemConversa | null;
}

/**
 * Customer references win over legacy usuario fields. Otherwise an explicit
 * operator uid decides alignment, and authorless messages use the channel rule.
 * WhatsApp authorless automatic replies remain ours after `read`: that receipt
 * also writes estadoEnvio=recebido, so state alone cannot identify the sender.
 */
export function mensagemEhNossa(m: DirecaoMensagem, ctx: DirecaoContexto = {}): boolean {
  // Client authorship survives read receipts and the removal of synthetic users.
  if (m.clienteMensagemOuterRef) return false;
  const autor = m.user_id;
  if (autor != null && autor !== '') {
    return ctx.myUid != null && autor === ctx.myUid;
  }
  const regra = ctx.origem == null ? null : ORIGEM_RULES[ctx.origem];
  if (regra != null && !regra.entradaSemAutor) return true;
  return ehEstadoDeSaida(m.estadoEnvio);
}

/** A teammate's bubble stays on the left, but its delivery progress is shared. */
export function apresentacaoMensagem(
  m: Mensagem,
  ctx: DirecaoContexto & { customerUid: string | null },
) {
  const customer =
    !!m.clienteMensagemOuterRef || (!!ctx.customerUid && m.user_id === ctx.customerUid);
  const mine = !customer && mensagemEhNossa(m, ctx);
  // WhatsApp changes an outbound message to recebido when the contact reads it.
  const readReceipt = ctx.origem === ORIGEM_CONVERSA.whatsapp && m.visualizado != null;
  const isOtherAgent =
    !mine && !!m.user_id && !customer && (m.estadoEnvio !== ESTADO_ENVIO.recebido || readReceipt);
  const showStatus =
    m.tipo !== TIPO_MENSAGEM.evento && m.tipo !== TIPO_MENSAGEM.erro && (mine || isOtherAgent);
  return { mine, isOtherAgent, showStatus };
}
