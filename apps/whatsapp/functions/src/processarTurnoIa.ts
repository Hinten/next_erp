import { logger } from 'firebase-functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { tarefaTurnoIaSchema } from '../../lib/ia/fila';
import { LEASE_TURNO_MS, processarTurnoIa as processar } from '../../lib/ia/processarTurno';
import { getDb } from './lib/admin';
import { tasksInvokerOptions } from './tasksInvoker';

/**
 * One turn of the AI attendant (ADR 0017): asked for by each customer message, and by the
 * turn before it when more arrived meanwhile.
 *
 * ⚠️ The export name is the queue: it must equal `TURNO_IA_QUEUE`, checked in `index.ts`.
 *
 * ⚠️ `timeoutSeconds` may not pass the lease, or two turns of one conversa could run at
 * once. The one retry is for a crash, and waits for the lease of the dead turn to end;
 * what the provider refuses is retried by the turn itself.
 */
export const processarTurnoIa = onTaskDispatched(
  {
    ...tasksInvokerOptions(),
    timeoutSeconds: LEASE_TURNO_MS / 1_000,
    // An audio of 4 MB, its base64 and the request around it.
    memory: '512MiB',
    retryConfig: { maxAttempts: 2, minBackoffSeconds: LEASE_TURNO_MS / 1_000 + 10 },
    rateLimits: { maxConcurrentDispatches: 10, maxDispatchesPerSecond: 10 },
  },
  async (req) => {
    const tarefa = tarefaTurnoIaSchema.safeParse(req.data);
    if (!tarefa.success) {
      logger.error('[whatsapp] tarefa de turno da IA inválida');
      return;
    }
    const desfecho = await processar(getDb(), tarefa.data);
    // Ids and codes only: never what the customer or the AI wrote.
    logger.info('[whatsapp] turno da IA', { ...tarefa.data, ...desfecho });
  },
);
