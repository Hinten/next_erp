import { z } from 'zod';
import { estadoTurnoIaSchema, turnoIaSchema } from './turnoIa';

/**
 * `GET /api/whatsapp/ia/revisao`: what the AI wrote beside what a person answered, newest
 * first. For a person to decide whether the AI is good enough for the next mode.
 */
export const itemRevisaoIaSchema = turnoIaSchema
  .pick({
    entrada: true,
    resposta: true,
    motivo: true,
    ferramentas: true,
    versaoPrompt: true,
    modelo: true,
  })
  .extend({
    turnoId: z.string().min(1),
    conversaId: z.string().min(1),
    /** Null when the conversa was deleted a moment ago. */
    nome: z.string().nullable(),
    estado: estadoTurnoIaSchema,
    criadoEm: z.number(),
    /** Null for a model whose price is not known. */
    custoUsd: z.number().nullable(),
    /** What a person on our side wrote next, one text per message. */
    respostaDaPessoa: z.array(z.string()),
  });
export type ItemRevisaoIa = z.infer<typeof itemRevisaoIaSchema>;

export const revisaoIaRespostaSchema = z.object({
  itens: z.array(itemRevisaoIaSchema),
  /** Send it back as `cursor` for older ones; null when there are none. */
  proximo: z.string().nullable(),
});
export type RevisaoIaResposta = z.infer<typeof revisaoIaRespostaSchema>;
