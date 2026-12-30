import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { ZodError } from 'zod';

import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  ORIGEM_TAREFA_PRECO_LI,
  TIPO_TAREFA_PRECO_LI,
  DESFECHO_ENVIO_ATUALIZACAO_LI,
  type DesfechoEnvioAtualizacaoLi,
  type TarefaPrecoLi,
  tarefaPrecoLiSchema,
} from '@delfrance/schemas';

import { FILA_PRECO_LI, idDaTarefaPrecoLi } from '../../lib/lojaIntegrada/preco/agendadorPreco';
import {
  contarEnvioDaAtualizacaoPrecoLi,
  desfechoDoEnvioPrecoLi,
} from '../../lib/lojaIntegrada/preco/andamentoPrecoLi';
import type { PrecosComparadosLi } from '../../lib/lojaIntegrada/preco/planoPrecoLi';
import {
  type ResultadoPrecoLi,
  processarTarefaPrecoLi,
} from '../../lib/lojaIntegrada/preco/processarPreco';
import { salvarResultadoPrecoLi } from '../../lib/lojaIntegrada/preco/resultadosPrecoLi';
import {
  type TextoResultadoPrecoLi,
  textoDaFalhaPrecoLi,
  textoDoResultadoPrecoLi,
} from '../../lib/lojaIntegrada/preco/textoResultadoPrecoLi';
import { depsDePrecoLi } from './depsEscrita';
import { getDb } from './lib/admin';
import { tasksInvokerOptions } from './tasksInvoker';

/**
 * The `detail` of a task whose `tipo` this queue does not serve: dropped, with its one log line as
 * its only trace (nothing could ever process it, so it must not spend retries).
 */
export const DETALHE_TIPO_DESCONHECIDO_PRECO_LI = 'tipo-desconhecido';

/** The queue's ONE line per dispatch (header of {@link filaPrecoLojaIntegrada}). */
const LINHA_DA_TAREFA = '[loja-integrada] tarefa da fila de preço';

/** The WARNING of a result that could not be saved: the send itself is over, and stands. */
export const LINHA_RESULTADO_NAO_SALVO = '[loja-integrada] resultado do envio de preço não salvo';

/** The saved result's code of an attempt that THREW: it has no outcome kind of its own. */
export const CODIGO_TENTATIVA_FALHOU_PRECO_LI = 'tentativa-falhou';

/** A record's own property, or `undefined` — never a cast, never a parse. */
function campo(dados: unknown, chave: string): unknown {
  if (typeof dados !== 'object' || dados === null || !Object.hasOwn(dados, chave)) {
    return undefined;
  }
  return Reflect.get(dados, chave);
}

/** One raw value off a task's data, for the log: a short string, else `null` (never an object). */
function campoBruto(dados: unknown, chave: string): string | null {
  const valor = campo(dados, chave);
  return typeof valor === 'string' && valor.length <= 128 ? valor : null;
}

/** The run's generation off the RAW data, for the log: `0` or `1`, else `null`. */
function geracaoBruta(dados: unknown): number | null {
  const valor = campo(dados, 'geracao');
  return valor === 0 || valor === 1 ? valor : null;
}

/** Whether the task may lower a price, off the RAW data, for the log: a boolean, else `null`. */
function baixarBruto(dados: unknown): boolean | null {
  const valor = campo(dados, 'baixar');
  return typeof valor === 'boolean' ? valor : null;
}

/**
 * The outcome's one detail for the line: the motivo, the follow-up, the status or the leaves a
 * refused lowering would have moved, else `null`. A kind added to the run stops this from
 * compiling until it is mapped.
 */
function detalheDoResultado(r: ResultadoPrecoLi): string | number | null {
  switch (r.kind) {
    case 'pulado':
    case 'descartado':
    case 'nao-enviado':
      return r.motivo;
    case 'escrito':
      return r.seguimento;
    case 'recusado':
      return r.status;
    case 'nao-baixado':
      return r.folhas.join(',');
    case 'variacao-suspeita':
      return `${r.folhas.join(',')}:${r.pct === null ? 'sem-base' : r.pct}`;
    case 'payload-invalido':
    case 'desligado':
    case 'forma-invalida':
    case 'variacao-invalida':
    case 'refletido':
    case 'escrito-lote':
      return null;
  }
}

/** The task whose result a screen shows — an operator's push, or a send of "Atualizar preços" —
 * else `null`. */
function tarefaComResultado(dados: unknown): TarefaPrecoLi | null {
  const lida = tarefaPrecoLiSchema.safeParse(dados);
  if (!lida.success) return null;
  const { origem } = lida.data;
  return origem === ORIGEM_TAREFA_PRECO_LI.manual || origem === ORIGEM_TAREFA_PRECO_LI.atualizacao
    ? lida.data
    : null;
}

/**
 * Save one attempt's result under the task's own id, recomputed from the payload (the id the push
 * answered). ⚠️ A failure here is contained, one WARNING: the send already happened or already
 * failed, and rethrowing would run it again (or hide its own error) over a row on a screen.
 *
 * A send of "Atualizar preços" is COUNTED with its result, in one batch (`preco/andamentoPrecoLi.ts`),
 * and only at its end: `desfecho` is `null` for an attempt the queue will repeat, which saves nothing.
 */
async function guardarResultado(
  tarefa: TarefaPrecoLi,
  tentativa: number,
  resultado: {
    readonly texto: TextoResultadoPrecoLi;
    readonly codigo: string;
    readonly motivo: string | null;
    readonly precos: PrecosComparadosLi | null;
    readonly desfecho: DesfechoEnvioAtualizacaoLi | null;
  },
): Promise<void> {
  const { texto, codigo, motivo, precos, desfecho } = resultado;
  const daAtualizacao = tarefa.origem === ORIGEM_TAREFA_PRECO_LI.atualizacao;
  if (daAtualizacao && desfecho === null) return;
  const campos = {
    ...texto,
    codigo,
    motivo,
    antes: precos?.antes ?? null,
    alvo: precos?.alvo ?? null,
    tentativa,
  };
  try {
    if (daAtualizacao && desfecho !== null) {
      await contarEnvioDaAtualizacaoPrecoLi(getDb(), tarefa, campos, desfecho, {
        agoraMs: Date.now(),
        increment: (by) => FieldValue.increment(by),
      });
      return;
    }
    await salvarResultadoPrecoLi(
      getDb(),
      idDaTarefaPrecoLi(tarefa),
      { contaId: tarefa.contaId, produtoId: tarefa.produtoId, ...campos },
      Date.now(),
    );
  } catch (err) {
    if (!isGrpcStatusError(err) && !(err instanceof ZodError)) throw err;
    logger.warn(LINHA_RESULTADO_NAO_SALVO, {
      contaId: tarefa.contaId,
      produtoId: tarefa.produtoId,
      tentativa,
      erro: err instanceof ZodError ? 'ZodError' : err.code,
    });
  }
}

/**
 * One dispatch, by `tipo`. `inicioDaTarefaMs` is the dispatch's own start, stamped before anything
 * else. The ids on the line are read off the RAW data, one by one, as short strings, numbers,
 * booleans or `null` — so they survive a payload the run refused — never a spread of the data. A
 * run that THROWS writes no line here: the queue retries it, and the platform logs the failure.
 * An operator's push also has its result saved, whichever way the run ended, and a send of "Atualizar
 * preços" is counted at its end.
 */
async function despachar(
  dados: unknown,
  tentativa: number,
  idTarefa: string | null,
  inicioDaTarefaMs: number,
): Promise<void> {
  const comum = {
    fila: FILA_PRECO_LI,
    tipo: campoBruto(dados, 'tipo'),
    contaId: campoBruto(dados, 'contaId'),
    produtoId: campoBruto(dados, 'produtoId'),
    origem: campoBruto(dados, 'origem'),
    geracao: geracaoBruta(dados),
    baixar: baixarBruto(dados),
    tentativa,
  };

  if (campo(dados, 'tipo') === TIPO_TAREFA_PRECO_LI) {
    const comResultado = tarefaComResultado(dados);
    const comparados: { precos: PrecosComparadosLi | null } = { precos: null };
    let r: ResultadoPrecoLi;
    try {
      r = await processarTarefaPrecoLi(getDb(), dados, {
        ...depsDePrecoLi({ tentativa, idTarefa }, inicioDaTarefaMs),
        aoCompararPrecos: (precos) => {
          comparados.precos = precos;
        },
      });
    } catch (err) {
      if (comResultado !== null) {
        await guardarResultado(comResultado, tentativa, {
          texto: textoDaFalhaPrecoLi(tentativa),
          codigo: CODIGO_TENTATIVA_FALHOU_PRECO_LI,
          motivo: null,
          ...comparados,
          // Every earlier attempt is repeated by the queue: only the last one is the send's end.
          desfecho:
            tentativa >= TASK_MAX_ATTEMPTS - 1 ? DESFECHO_ENVIO_ATUALIZACAO_LI.falhas : null,
        });
      }
      throw err;
    }
    const detail = detalheDoResultado(r);
    logger.info(LINHA_DA_TAREFA, { ...comum, kind: r.kind, detail });
    if (comResultado !== null) {
      await guardarResultado(comResultado, tentativa, {
        texto: textoDoResultadoPrecoLi(r, comparados.precos, tentativa),
        codigo: r.kind,
        motivo: detail === null ? null : String(detail),
        ...comparados,
        desfecho: desfechoDoEnvioPrecoLi(r),
      });
    }
    return;
  }

  logger.info(LINHA_DA_TAREFA, {
    ...comum,
    kind: 'dropped',
    detail: DETALHE_TIPO_DESCONHECIDO_PRECO_LI,
  });
}

/**
 * The Loja Integrada PRICE queue (master plan step 13, PR 13-d): ONE function — and so ONE Cloud
 * Tasks queue, auto-provisioned and named after it — for the price send runs, dispatching on the
 * task's `tipo`:
 *
 *  - `preco`: ONE send run of one linked produto of one conta
 *    (`lib/lojaIntegrada/preco/processarPreco.ts`): the payload is ids only, parsed strict by the
 *    run, and the price is derived when the task RUNS — from the ERP at that moment and from a
 *    fresh deciding read of the store — never carried.
 *  - anything else: dropped, with one line.
 *
 * Why a queue of its own, and neither the writes queue (`./filaEscrita`) nor the stock queue
 * (`./filaEstoque`): a whole-catalogue reprice enqueues one task per produto, which on the writes
 * queue would hold the status write-back behind it for about a day, and on the stock queue would
 * hold every stock send — the one that keeps the store from selling what is gone — behind it just
 * as long. Each of the three write queues is single-file on its own; together they make at most
 * three writes in flight per store, each paced by the engine (the worst per store rises to 180
 * calls a minute, `core/ritmo.ts`).
 *
 * Its enqueuers — every one an operator's click or its follow-up, since the automatic price trigger
 * (`onPrecoLojaIntegrada`, PR 13-e) was REMOVED: the send run ITSELF — its one `deriva` follow-up
 * after a read-back saw a drift — and the reconcile's price queue phase (PR 13-f3: one named
 * `atualizacao` send per candidate of the conta an "Atualizar preços" request names, at its reserved
 * `slot-preco` instant; the route, PR 13-g, only starts one such full reconcile run), all through
 * `./agendadorPreco`, under the functions runtime SA; and the manual price push `POST
 * …/enviar-precos` (PR 13-g: one named `manual` send per linked child, unslotted) under the App
 * Hosting runtime SA — an identity the one codebase-wide `TASKS_INVOKER_SA` list must name.
 *
 * ⚠️ The export name IS the deployed function AND queue name, and it must equal `FILA_PRECO_LI` —
 * the producer targets that string. `index.ts` asserts the pair at module load; rename both
 * together, or every enqueue targets a queue that does not exist (a silent drop).
 *
 * Options — IDENTICAL to the stock queue's, for the same reasons (`index.test.ts` pins every one
 * AND their equality with `filaEstoqueLojaIntegrada`'s; no emulator honours them):
 *
 * - `rateLimits { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 }`: one send run at a time.
 * - `concurrency: 1`, `maxInstances: 1`: one instance serving one request. The queue limit counts
 *   DISPATCHES — an abandoned dispatch frees the slot while its handler may still run — and the
 *   instance limits NARROW that window; they do not close it. Two residuals remain: an abandoned
 *   dispatch still running when the next starts, and a rare duplicate delivery. Both write an
 *   ABSOLUTE price decided by their own fresh read of the ERP and of the store.
 * - `cpu: 'gcf_gen1'`: 1/6 vCPU at the 256-MiB default, as the stock queue — a send run waits on
 *   the pacer and the store, and fractional CPU requires the `concurrency: 1` above. Measurements:
 *   `functions/DEPLOY.md`, "Fractional CPU".
 * - `retryConfig`: `maxAttempts` IS `TASK_MAX_ATTEMPTS` (the run concludes a refused write on the
 *   attempt that constant calls last). A FLAT 300 s backoff: no write starts later than 260 s
 *   after a dispatch began, and a write is cut at 20 s, so a RETRY of the same task can only start
 *   after its abandoned attempt can no longer write.
 * - `timeoutSeconds: 300`: the worst run (`PIOR_EXECUCAO_PRECO_LI_MS`, 68 s, measured by the run's
 *   tests) fits with room to spare, and the write deadline (260 s) plus one write deadline (20 s)
 *   ends before the platform cuts the attempt.
 * - NO `secrets:`. The token lives per conta in Firestore.
 * - `...tasksInvokerOptions()`: `roles/run.invoker` on this service and `roles/cloudtasks.enqueuer`
 *   on its queue, applied at deploy time from `TASKS_INVOKER_SA` (#1133). Absent when unset.
 *
 * The send run writes nothing to Firestore on success, and there is no failure store: a run that
 * cannot finish either THROWS (the queue retries, every attempt re-deriving from a fresh read) or
 * DROPS with a line. This handler then saves the RESULT of an operator's push (`origem: manual`),
 * one document per send, for the /produtos dialog (`preco/resultadosPrecoLi.ts`): one write per
 * attempt. It counts a send of "Atualizar preços" (`origem: atualizacao`) once, at its end, with its
 * result, for the progress card (`preco/andamentoPrecoLi.ts`): two writes per send. None for any
 * other origem, and never a reason to run the send again. Until the window a
 * run makes NO Loja Integrada call: the price valve is unset (`off`: the run returns `desligado`
 * before any read), and at `dry-run` or `on` the read switch — also unset — stops the run at its
 * write context, before any client exists (no call to the store before the cutover).
 */
// ⚠️ No type argument on the call: `tasks-invoker-inventory.test.js` discovers
// task functions by the call text. `req.data` is narrowed to `unknown` instead.
export const filaPrecoLojaIntegrada = onTaskDispatched(
  {
    ...tasksInvokerOptions(),
    timeoutSeconds: 300,
    concurrency: 1,
    maxInstances: 1,
    cpu: 'gcf_gen1',
    retryConfig: {
      maxAttempts: TASK_MAX_ATTEMPTS,
      minBackoffSeconds: 300,
      maxBackoffSeconds: 300,
      maxDoublings: 0,
    },
    rateLimits: { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 },
  },
  async (req) => {
    // FIRST: the write deadline is measured from here.
    const inicioDaTarefaMs = Date.now();
    const dados: unknown = req.data;
    await despachar(dados, req.retryCount ?? 0, req.id ?? null, inicioDaTarefaMs);
  },
);
