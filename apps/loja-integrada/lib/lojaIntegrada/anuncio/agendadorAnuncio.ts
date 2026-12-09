/**
 * The producer of a listing job's steps (master plan step 11) on the writes queue: pure (the queue
 * is a parameter, bound by the functions root), the product import's shape.
 *
 * Every task is NAMED `idTarefaAnuncioLi(execucao, seq)`, so one step is never queued twice; an
 * answered already-exists is success. Two delays only: 0 (the next step) and 60 s (a soft pause, or
 * the courtesy that re-enqueues a step another dispatch named). The payload goes ALONE, strict.
 * `desligado` ⇒ `LiTarefasDesligadasError`; a transient Cloud Tasks failure ⇒
 * `LiTarefasTransitoriasError`; anything else is rethrown untouched.
 */
import { type TarefaAnuncioLi, idTarefaAnuncioLi, tarefaAnuncioLiSchema } from '@delfrance/schemas';

import {
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
  enfileirarNomeandoFalhaTransitoriaLi,
  tarefaJaExisteLi,
} from '../notificacoes/agendador';

export { LiTarefasDesligadasError, LiTarefasTransitoriasError };

/** The delay after a soft pause, and of a courtesy enqueue. */
export const ATRASO_PAUSA_ANUNCIO_LI_S = 60;

const ATRASOS_PERMITIDOS: ReadonlySet<number> = new Set([0, ATRASO_PAUSA_ANUNCIO_LI_S]);

export interface OpcoesEnfileiramentoAnuncioLi {
  readonly id: string;
  readonly scheduleDelaySeconds?: number;
}

export interface FilaAnuncioLi {
  enqueue(tarefa: TarefaAnuncioLi, opcoes: OpcoesEnfileiramentoAnuncioLi): Promise<void>;
}

export interface AgendadorAnuncioLi {
  enfileirar(
    tarefa: TarefaAnuncioLi,
    pedido: { readonly atrasoS: 0 | typeof ATRASO_PAUSA_ANUNCIO_LI_S },
  ): Promise<void>;
}

export interface OpcoesAgendadorAnuncioLi {
  readonly fila: () => FilaAnuncioLi;
  readonly desligado: boolean;
}

export function criarAgendadorAnuncioLi(opcoes: OpcoesAgendadorAnuncioLi): AgendadorAnuncioLi {
  return {
    async enfileirar(tarefa, { atrasoS }) {
      if (!ATRASOS_PERMITIDOS.has(atrasoS)) {
        throw new RangeError(`agendadorAnuncio: atraso não permitido (${String(atrasoS)} s)`);
      }
      const payload = tarefaAnuncioLiSchema.parse(tarefa);
      if (opcoes.desligado) throw new LiTarefasDesligadasError();
      const id = idTarefaAnuncioLi(payload.execucao, payload.seq);
      const envio: OpcoesEnfileiramentoAnuncioLi =
        atrasoS === 0 ? { id } : { id, scheduleDelaySeconds: atrasoS };
      await enfileirarNomeandoFalhaTransitoriaLi(async () => {
        try {
          await opcoes.fila().enqueue(payload, envio);
        } catch (err) {
          if (tarefaJaExisteLi(err)) return;
          throw err;
        }
      });
    },
  };
}
