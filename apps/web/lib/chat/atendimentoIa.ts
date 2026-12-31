import {
  motivoTransferenciaIaSchema,
  STATUS_SESSAO_IA,
  type Conversa,
  type MotivoTransferenciaIa,
} from '@delfrance/schemas';

export const rotuloDoMotivo = (m: MotivoTransferenciaIa) =>
  (motivoTransferenciaIaSchema.meta()?.labels as Record<string, string> | undefined)?.[m] ?? m;

/** Why a chat of the AI queue waits for a person. */
export function motivoDaEspera({ atendimentoIa }: Pick<Conversa, 'atendimentoIa'>): string {
  // True with a suggestion ready and after somebody discarded it: the chat does not say which.
  if (atendimentoIa?.status === STATUS_SESSAO_IA.ativa) return 'cliente sem resposta';
  return atendimentoIa?.motivo ? rotuloDoMotivo(atendimentoIa.motivo) : 'precisa de uma pessoa';
}
