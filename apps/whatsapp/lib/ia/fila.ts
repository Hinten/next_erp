import { getFunctions } from 'firebase-admin/functions';
import { z } from 'zod';
import { getAdminApp } from '@/lib/firebase/admin';
import { whatsappTasksRegion } from '@/lib/whatsapp/waTasks';

/**
 * The queue of the attendant's turns. ⚠️ Equal to the name of the function that serves it
 * (`functions/src/processarTurnoIa.ts`); `functions/src/index.ts` checks that at deploy.
 *
 * Apart from `processWhatsappNotification`, which runs three at a time: a slow model must
 * not hold back the messages of other customers.
 */
export const TURNO_IA_QUEUE = 'processarTurnoIa';

export const tarefaTurnoIaSchema = z.object({
  conversaId: z.string().min(1),
  sessaoId: z.string().min(1),
  /** The message count when it was asked for. A later message brings a task of its own. */
  seq: z.number().int().nonnegative(),
  /** Do not wait for the customer to finish typing: it already waited once. */
  imediata: z.boolean().default(false),
  /** How many times the provider failed on this turn. */
  falhas: z.number().int().nonnegative().default(0),
});
export type TarefaTurnoIa = z.output<typeof tarefaTurnoIaSchema>;

/** People write in pieces. The turn starts this long after the last one. */
export const ATRASO_TURNO_S = 8;

export type AgendarTurnoIa = (tarefa: TarefaTurnoIa, atrasoSegundos?: number) => Promise<void>;

export const agendarTurnoIa: AgendarTurnoIa = async (tarefa, atrasoSegundos = ATRASO_TURNO_S) => {
  // The sweep calls a person for the turn that never came.
  if (process.env.WHATSAPP_TASKS_DISABLED === '1') return;
  await getFunctions(getAdminApp())
    .taskQueue<TarefaTurnoIa>(`locations/${whatsappTasksRegion()}/functions/${TURNO_IA_QUEUE}`)
    .enqueue(tarefa, { scheduleDelaySeconds: atrasoSegundos });
};
