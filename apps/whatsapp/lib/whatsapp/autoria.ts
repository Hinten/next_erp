import { ESTADO_ENVIO, TIPO_MENSAGEM } from '@delfrance/schemas';

/**
 * Whether a stored mensagem was written by a person on our side: the composer
 * and the template route stamp the operator's `user_id`; inbound messages and
 * auto-replies carry none. ⚠️ `estadoEnvio` cannot tell the side here — a READ
 * outbound message is stamped `recebido` (legacy wire), the inbound state. A
 * failed send reached nobody, and events/errors are not conversation.
 */
export function mensagemDoOperador(mensagem: {
  user_id?: unknown;
  tipo?: unknown;
  estadoEnvio?: unknown;
}): boolean {
  return (
    typeof mensagem.user_id === 'string' &&
    mensagem.user_id !== '' &&
    mensagem.tipo !== TIPO_MENSAGEM.evento &&
    mensagem.tipo !== TIPO_MENSAGEM.erro &&
    mensagem.estadoEnvio !== ESTADO_ENVIO.erro
  );
}
