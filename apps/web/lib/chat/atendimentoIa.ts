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
  if (atendimentoIa?.status === STATUS_SESSAO_IA.ativa) return 'sugestão pronta';
  return atendimentoIa?.motivo ? rotuloDoMotivo(atendimentoIa.motivo) : 'precisa de uma pessoa';
}
