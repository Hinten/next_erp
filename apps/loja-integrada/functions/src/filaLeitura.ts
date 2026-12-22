import { logger } from 'firebase-functions/v2';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';

import {
  TIPO_TAREFA_IMPORTACAO_LI,
  TIPO_TAREFA_LI,
  TIPO_TAREFA_PEDIDO_MANUAL_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
} from '@delfrance/schemas';

import {
  camposDoRegistroDoReconcileLi,
  despacharReconcileEstoqueLi,
} from '../../lib/lojaIntegrada/estoque/reconcile/despachoReconcile';
import {
  camposDoRegistroDaImportacaoLi,
  despacharImportacaoLi,
} from '../../lib/lojaIntegrada/importacao/despacho';
import {
  FILA_LEITURA_LI,
  type ResultadoTarefaLi,
  TASK_MAX_ATTEMPTS,
  camposDoRegistroDaTarefaLi,
  tratarTarefaLeituraLi,
} from '../../lib/lojaIntegrada/notificacoes/notificacao';
import { despacharPedidoManualLi } from '../../lib/lojaIntegrada/pedidos/despacharPedidoManualLi';
import { depsDeImportacaoLi } from './depsImportacao';
import { depsDeLeituraLi } from './depsLeitura';
import { depsDeReconcileEstoqueLi } from './depsReconcileEstoque';
import { getDb } from './lib/admin';
import { tasksInvokerOptions } from './tasksInvoker';

/**
 * The `detail` of a task whose `tipo` this queue does not serve: dropped, with
 * this log line as its only trace (nothing could ever process it, so it must not
 * spend retries or park a row nobody will read).
 */
export const DETALHE_TIPO_DESCONHECIDO_LI = 'tipo-desconhecido';

/**
 * The task's `tipo`, read off the RAW data: an own property, or `undefined`.
 * Never a cast and never a parse — the pipeline parses a `pedido` task itself,
 * and drops one that does not parse.
 */
function tipoDaTarefa(dados: unknown): unknown {
  if (typeof dados !== 'object' || dados === null || !Object.hasOwn(dados, 'tipo')) {
    return undefined;
  }
  return Reflect.get(dados, 'tipo');
}

/** The fields of a dispatch's ONE log line. */
type CamposDoRegistroLi = Readonly<Record<string, string | number | null>>;

/** One `pedido` or unknown-`tipo` dispatch, as its log line's fields. */
async function despacharNotificacao(
  dados: unknown,
  retryCount: number,
  idTarefa: string | null,
): Promise<CamposDoRegistroLi> {
  const r: ResultadoTarefaLi =
    tipoDaTarefa(dados) === TIPO_TAREFA_LI.pedido
      ? await tratarTarefaLeituraLi(
          getDb(),
          dados,
          retryCount,
          depsDeLeituraLi({ fluxo: 'intake', tentativa: retryCount, idTarefa }),
        )
      : { outcome: 'dropped', kind: null, detail: DETALHE_TIPO_DESCONHECIDO_LI };
  return camposDoRegistroDaTarefaLi(r, dados);
}

/**
 * One dispatch, by the RAW `tipo`. `pedido` runs one notification through the
 * channel's pipeline (context, importer seam, disposition); `importacao` runs one
 * slice of a product import (master plan step 9, `importacao/despacho.ts`), and
 * `estoque-reconcile` one slice of the daily stock reconcile (step 12, PR 12-g,
 * `estoque/reconcile/despachoReconcile.ts`) — both budgeted from `inicioMs`, and
 * neither ever a member of the persisted notification `tipo`. `pedido-manual`
 * runs the order pipeline and records the result on the operator's request. Any other `tipo` —
 * a payload with none, or one a later step will add — is dropped.
 */
async function despachar(
  dados: unknown,
  retryCount: number,
  idTarefa: string | null,
  inicioMs: number,
): Promise<CamposDoRegistroLi> {
  if (tipoDaTarefa(dados) === TIPO_TAREFA_PEDIDO_MANUAL_LI) {
    const resultado = await despacharPedidoManualLi(
      getDb(),
      dados,
      retryCount,
      depsDeLeituraLi({ fluxo: 'pedido-manual', tentativa: retryCount, idTarefa }),
    );
    return { tipo: TIPO_TAREFA_PEDIDO_MANUAL_LI, ...resultado };
  }
  if (tipoDaTarefa(dados) === TIPO_TAREFA_IMPORTACAO_LI) {
    const r = await despacharImportacaoLi(
      getDb(),
      dados,
      depsDeImportacaoLi({ tentativa: retryCount, idTarefa, inicioMs }),
    );
    return camposDoRegistroDaImportacaoLi(r, dados);
  }
  if (tipoDaTarefa(dados) === TIPO_TAREFA_RECONCILE_ESTOQUE_LI) {
    const r = await despacharReconcileEstoqueLi(
      getDb(),
      dados,
      depsDeReconcileEstoqueLi({ tentativa: retryCount, idTarefa, inicioMs }),
    );
    return camposDoRegistroDoReconcileLi(r, dados);
  }
  return despacharNotificacao(dados, retryCount, idTarefa);
}

/**
 * The Loja Integrada READS queue (master plan step 3): ONE function — and so
 * ONE Cloud Tasks queue, auto-provisioned and named after it — for every read
 * task, dispatching on the task's `tipo`: order intake (`pedido`) and, since
 * master plan step 9, the product import (`importacao`, one time-boxed slice of
 * a job per task) and, since step 12 (PR 12-g), the daily stock reconcile
 * (`estoque-reconcile`, one time-boxed slice of the ONE chain that walks every
 * conta). The order poller enqueues onto it now, the import's job-creation
 * trigger and each import slice's named continuation too, and the reconcile's
 * first slices — the nightly schedule, the conta trigger's depósito-change and
 * (PR 13-f4) tabela arms, a release's depósito or tabela re-run and, from the
 * App Hosting backend (`lib/firebase/filasLi.ts`), the operator's reconcile
 * route (PR 12-h) and "Atualizar preços" (PR 13-g, its first slice carrying the
 * request) — and each of its slices' named continuation; the inbound webhook
 * will from step 4.
 *
 * ⚠️ The export name IS the deployed function AND queue name, and it must equal
 * `FILA_LEITURA_LI` — the producer targets that string. `index.ts` asserts the
 * pair at module load; rename both together, or every enqueue targets a queue
 * that does not exist (a silent drop).
 *
 * Options, each one deliberate:
 *
 * - `rateLimits { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 }`:
 *   concurrency 1 is a CORRECTNESS property, not a knob. The pacer sleeps
 *   2 000 ms before every Loja Integrada call made through a context, so under
 *   concurrency 1 the queue makes at most 30 calls a minute across task
 *   boundaries with no shared state. A second concurrent dispatch would halve
 *   that guarantee.
 * - `retryConfig`: `maxAttempts` IS `TASK_MAX_ATTEMPTS` — the pipeline persists
 *   instead of throwing on the attempt that constant calls last, so a queue that
 *   gave up earlier would drop the notification with no failure document, and
 *   one that gave up later would re-deliver a payload already recorded. Backoff
 *   60 s → 300 s with one doubling: the platform's throttle window is
 *   undocumented, and at 60 s each retry lands in a fresh minute where 10 s
 *   would land all three inside one.
 * - `timeoutSeconds: 300`: one order import re-fetches through the paced
 *   client. The whole ladder — 3 × 300 s plus 2 backoffs of ≤ 300 s, 1 500 s —
 *   closes well inside the hot reprocess sweep's one-hour window
 *   (`index.test.ts` pins the arithmetic) — and still within half of it when
 *   every attempt first waits behind one import slice (100 s at most: its 70 s
 *   budget plus its 30 s tail, `importacao/orcamento.ts`). With K contas
 *   importing at once an attempt may wait K slices: 3 × (300 + K × 100) +
 *   600, inside half the hour for K = 1 only and the whole hour up to K = 7.
 *   The stock reconcile is ONE co-tenant whatever the number of contas (one
 *   chain, its slices held to the same 100 s): alone it is K = 1, beside one
 *   import K = 2.
 * - `memory: '512MiB'`: its own floor, whatever the codebase's default
 *   (`options.ts`) becomes: 256 MiB is too small for the nightly reconcile at
 *   the production catalogue. With the price arm alone its first
 *   slice already peaked at 271-272 MiB, and Cloud Run killed the instance
 *   right after the slice answered, on 2026-12-15 and 2026-12-16. The stock arm adds the store's whole stock list, the snapshot
 *   and the kits map to the same slices; a kill BEFORE the answer fails the
 *   attempt, and three of them release the run with rows unpushed
 *   (`tentativas-esgotadas`). The order intake and the import slices share
 *   this function, so they get the same room.
 * - NO fractional `cpu`, unlike the stock, price and writes queues: the
 *   nightly reconcile's slices parse the store's whole stock list, the snapshot
 *   and the kits map (the reason for the 512 MiB above), and this function's
 *   p99 reached 37 % of one vCPU on 2026-12-14/17. At 1/3 vCPU that CPU-bound
 *   work runs 3× slower and puts the slices' 100 s budget at risk, to save a
 *   few hundred vCPU-seconds a day. `index.test.ts` pins the absence.
 * - NO `secrets:`. The Loja Integrada token lives per conta in Firestore, and a
 *   declared secret missing from Secret Manager fails the whole deploy.
 * - `...tasksInvokerOptions()`: `roles/run.invoker` on this service and
 *   `roles/cloudtasks.enqueuer` on its queue, applied at deploy time from
 *   `TASKS_INVOKER_SA` (#1133). Absent when unset.
 *
 * Until the window a `pedido` run makes NO Loja Integrada call: the read switch
 * stays unset, so the context refuses before any Firestore read and the run
 * DEFERS (`adiado/chamadas-desligadas`). The importer seam is filled since step
 * 5, so the switch is the only gate: once the window sets it, a run imports.
 * (An empty seam parks as `importador-ausente`; the table is no longer empty.)
 * An `importacao` slice stops at the same switch, first: the job ends
 * `falhou/chamadas-desligadas` with zero calls, and an operator restarts it once
 * the window has set the switch.
 */
// ⚠️ No type argument on the call: `tasks-invoker-inventory.test.js` discovers
// task functions by the literal call text, which a `<T>` between the name and
// the parenthesis hides. `req.data` is narrowed to `unknown` in the body instead.
export const filaLeituraLojaIntegrada = onTaskDispatched(
  {
    ...tasksInvokerOptions(),
    timeoutSeconds: 300,
    memory: '512MiB',
    retryConfig: {
      maxAttempts: TASK_MAX_ATTEMPTS,
      minBackoffSeconds: 60,
      maxBackoffSeconds: 300,
      maxDoublings: 1,
    },
    rateLimits: { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 },
  },
  async (req) => {
    // FIRST: the dispatch's start, which an import slice's time budget is measured from.
    const inicioMs = Date.now();
    const dados: unknown = req.data;
    const tentativa = req.retryCount ?? 0;
    // ONE line per dispatch (a transient failure that rethrows for the queue's
    // retry writes none: the runtime logs the throw). The ids are read off the
    // RAW data one by one, as short strings or `null` — never a spread of the
    // data, which no reviewer has vetted for what it may carry. For a `pedido`,
    // `detail` is set only on the arms that leave no document (`done`,
    // `dropped`); a park, a defer or a failure writes its reason on the row. For
    // an `importacao`, `kind` is how the slice ended and `detail` its `falhou`
    // motivo; the job document carries the rest.
    const campos = await despachar(dados, tentativa, req.id ?? null, inicioMs);
    logger.info('[loja-integrada] tarefa da fila de leitura', {
      fila: FILA_LEITURA_LI,
      ...campos,
      tentativa,
    });
  },
);
