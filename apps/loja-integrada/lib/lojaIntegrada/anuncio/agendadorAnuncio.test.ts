/**
 * The listing job's PRODUCER (master plan step 11): the task's name, its delay, and what an enqueue
 * rejection means, against the real Firebase error classes (`testing/falhaDeEnfileiramento.ts`).
 */
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { TIPO_TAREFA_ANUNCIO_LI, type TarefaAnuncioLi } from '@delfrance/schemas';

import {
  CORPO_DA_RESPOSTA_DO_TASKS,
  falhaDoApp,
  falhaDoFunctions,
} from '../testing/falhaDeEnfileiramento';
import {
  ATRASO_PAUSA_ANUNCIO_LI_S,
  type AgendadorAnuncioLi,
  type FilaAnuncioLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
  type OpcoesEnfileiramentoAnuncioLi,
  criarAgendadorAnuncioLi,
} from './agendadorAnuncio';

function tarefa(over: Partial<TarefaAnuncioLi> = {}): TarefaAnuncioLi {
  return {
    tipo: TIPO_TAREFA_ANUNCIO_LI,
    contaId: 'conta-1',
    produtoId: 'prod-pai',
    execucao: 'exec-1',
    seq: 0,
    ...over,
  };
}

function fila(falha: Error | null = null) {
  const chamadas: { payload: unknown; opcoes: OpcoesEnfileiramentoAnuncioLi }[] = [];
  const f: FilaAnuncioLi = {
    enqueue: (payload, opcoes) => {
      chamadas.push({ payload, opcoes });
      return falha === null ? Promise.resolve() : Promise.reject(falha);
    },
  };
  return { f, chamadas };
}

const aberto = (f: FilaAnuncioLi) => criarAgendadorAnuncioLi({ fila: () => f, desligado: false });

/** A queue that records whether anyone resolved it. */
function vigiada(desligado = false) {
  const estado = { resolvida: false };
  const agendador = criarAgendadorAnuncioLi({
    fila: () => {
      estado.resolvida = true;
      return fila().f;
    },
    desligado,
  });
  return { agendador, estado };
}

const enfileirarComAtraso = (a: AgendadorAnuncioLi, t: TarefaAnuncioLi, atrasoS: number) =>
  a.enfileirar(t, { atrasoS } as { atrasoS: 0 });

describe('the task: named after (execucao, seq), the payload alone', () => {
  it('delay 0 goes at once: the payload, its name, NO delay key', async () => {
    const { f, chamadas } = fila();
    await aberto(f).enfileirar(tarefa({ seq: 4 }), { atrasoS: 0 });
    expect(chamadas).toEqual([
      { payload: tarefa({ seq: 4 }), opcoes: { id: 'li-anuncio-exec-1-4' } },
    ]);
    expect(Object.keys(chamadas[0]?.opcoes ?? {})).toEqual(['id']);
  });

  it('a pause waits 60 s', async () => {
    const { f, chamadas } = fila();
    await aberto(f).enfileirar(tarefa({ seq: 5 }), { atrasoS: ATRASO_PAUSA_ANUNCIO_LI_S });
    expect(ATRASO_PAUSA_ANUNCIO_LI_S).toBe(60);
    expect(chamadas.map((c) => c.opcoes)).toEqual([
      { id: 'li-anuncio-exec-1-5', scheduleDelaySeconds: 60 },
    ]);
  });

  it('⚠️ NEAR-MISS: another seq or another run ⇒ another name; the same pair ⇒ the same', async () => {
    const { f, chamadas } = fila();
    await aberto(f).enfileirar(tarefa({ seq: 3 }), { atrasoS: 0 });
    await aberto(f).enfileirar(tarefa({ seq: 3 }), { atrasoS: ATRASO_PAUSA_ANUNCIO_LI_S });
    await aberto(f).enfileirar(tarefa({ seq: 4 }), { atrasoS: 0 });
    await aberto(f).enfileirar(tarefa({ seq: 3, execucao: 'exec-2' }), { atrasoS: 0 });
    const ids = chamadas.map((c) => c.opcoes.id);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
  });

  it('the payload is strict: an extra key is refused and nothing is enqueued', async () => {
    const { agendador, estado } = vigiada();
    const comExtra = { ...tarefa(), preco: 10 } as TarefaAnuncioLi;
    await expect(agendador.enfileirar(comExtra, { atrasoS: 0 })).rejects.toBeInstanceOf(ZodError);
    expect(estado.resolvida).toBe(false);
  });

  it.each([2, 1, 30, 59, 61, -1, Number.NaN])(
    'a delay of %s s is a RangeError, and the queue is never resolved',
    async (atrasoS) => {
      const { agendador, estado } = vigiada();
      await expect(enfileirarComAtraso(agendador, tarefa(), atrasoS)).rejects.toBeInstanceOf(
        RangeError,
      );
      expect(estado.resolvida).toBe(false);
    },
  );
});

describe('what an enqueue rejection means', () => {
  it('an ANSWERED already-exists is success: the step is queued', async () => {
    const { f, chamadas } = fila(falhaDoFunctions('task-already-exists', 409));
    await expect(aberto(f).enfileirar(tarefa(), { atrasoS: 0 })).resolves.toBeUndefined();
    expect(chamadas).toHaveLength(1);
  });

  it('the tasks valve closed ⇒ LiTarefasDesligadasError, and the queue is never resolved', async () => {
    const { agendador, estado } = vigiada(true);
    await expect(agendador.enfileirar(tarefa(), { atrasoS: 0 })).rejects.toBeInstanceOf(
      LiTarefasDesligadasError,
    );
    expect(estado.resolvida).toBe(false);
  });

  it.each([
    ['a 503 answered', falhaDoFunctions('unknown-error', 503)],
    ['a socket failure', falhaDoApp('network-error')],
  ])('%s ⇒ LiTarefasTransitoriasError, never quoting the response body', async (_caso, falha) => {
    const { f } = fila(falha);
    const err: unknown = await aberto(f)
      .enfileirar(tarefa(), { atrasoS: 0 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LiTarefasTransitoriasError);
    expect((err as Error).message).not.toContain(CORPO_DA_RESPOSTA_DO_TASKS);
  });

  it.each([
    ['permission denied', falhaDoFunctions('permission-denied', 403)],
    ['a coding bug', new TypeError('bug')],
  ])('%s ⇒ rethrown EXACTLY as thrown', async (_caso, falha) => {
    const { f } = fila(falha);
    await expect(aberto(f).enfileirar(tarefa(), { atrasoS: 0 })).rejects.toBe(falha);
  });
});
