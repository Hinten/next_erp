import { z } from 'zod';
import { contaIdLiSchema } from './notificacaoLojaIntegrada';
import { idDocumentoEstoqueLiSchema, idExecucaoEstoqueLiSchema } from './sincEstoqueLojaIntegrada';

/**
 * The Cloud Tasks payload of one step of a listing job (`anuncioLojaIntegrada.ts`, master plan step
 * 11), on the writes queue. IDS ONLY: the step and everything it sends are read when the task runs.
 * Strict: a task that does not parse is dropped, so a new field ships to the consumer first.
 *
 * Deliberately NOT a member of the persisted notification `tipo`, like the stock and price tasks.
 */

/** The job's one task `tipo`. The writes queue tells its tasks apart by it. */
export const TIPO_TAREFA_ANUNCIO_LI = 'anuncio' as const;

/** Step `seq` of run `execucao` for one conta and one ROOT produto. */
export const tarefaAnuncioLiSchema = z.strictObject({
  tipo: z.literal(TIPO_TAREFA_ANUNCIO_LI),
  contaId: contaIdLiSchema,
  produtoId: idDocumentoEstoqueLiSchema,
  execucao: idExecucaoEstoqueLiSchema,
  seq: z.number().int().nonnegative(),
});
export type TarefaAnuncioLi = z.infer<typeof tarefaAnuncioLiSchema>;

/** The task's name: one per step, so a step is never queued twice. `RangeError` on a bad part. */
export function idTarefaAnuncioLi(execucao: string, seq: number): string {
  if (
    !idExecucaoEstoqueLiSchema.safeParse(execucao).success ||
    !Number.isSafeInteger(seq) ||
    seq < 0
  ) {
    throw new RangeError('idTarefaAnuncioLi: execucao ou seq inválido');
  }
  return `li-anuncio-${execucao}-${String(seq)}`;
}
