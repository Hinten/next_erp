/**
 * The App Hosting COMPOSITION ROOT of this backend's Cloud Tasks producers (master plan steps 11 to
 * 13): the STOCK queue (`filaEstoqueLojaIntegrada`, the manual stock push `POST
 * …/enviar-estoque`), the PRICE queue (`filaPrecoLojaIntegrada`, the manual price push `POST
 * …/enviar-precos`), the READS queue (`filaLeituraLojaIntegrada`, a reconcile run's first slice:
 * the operator's `POST …/conta/[id]/estoque/reconciliar` and "Atualizar preços", `POST
 * …/conta/[id]/preco/atualizar`, and manual order import) and the WRITES queue
 * (`filaEscritaLojaIntegrada`, a listing job's first task: `POST …/publicar` and `POST
 * …/anuncio-status`). All four are bound to Cloud Tasks through this file's ONE `getFunctions(` call
 * ({@link filaDoAppHosting}); the WRITES queue is bound for the listing payload alone
 * (`estrutura.test.ts` pins it, and the queue set of every root). Outside `lib/lojaIntegrada` on
 * purpose: it reads `process.env`, which nothing under that folder may.
 *
 * - The region of the four queues: `LOJA_INTEGRADA_TASKS_REGION`, then `FUNCTIONS_REGION`, NO default
 *   (`requireRegion` throws `MissingRegionError`; #1108), resolved PER ENQUEUE — and once more by
 *   each route before it reads anything ({@link regiaoDasFilasLiAppHosting}), so a missing region
 *   is a 500 with nothing read. Every queue lives in the functions codebase `loja-integrada`, in ONE
 *   region: the value here must EQUAL the `FUNCTIONS_REGION` that bundle was built with. Without the
 *   region-qualified path the Admin SDK targets its own default region and the task is silently
 *   dropped. Set in THIS backend's App Hosting console only, never as an `apphosting.yaml` row.
 * - The sweep-only valve, the SAME variable on both surfaces: `LOJA_INTEGRADA_TASKS_DISABLED`
 *   exactly `'1'` closes every producer here (the pure modules' one rule,
 *   `valvulaDeTarefasLiFechada`); the routes then answer 503 `LI_TAREFAS_DESLIGADAS` before any
 *   read. Anything else (`true`, ` 1`, blank) leaves it open.
 * - No `oidcToken` option: the Admin SDK stamps the ENQUEUER's own identity on the task.
 *
 * ⚠️ The enqueuing identity (this backend's runtime service account) needs
 * `roles/cloudtasks.enqueuer` on the four queues, `roles/iam.serviceAccountUser` on ITSELF, and each
 * queue function's service `roles/run.invoker` for Cloud Tasks to dispatch — the deploy grants the
 * first and the last from `TASKS_INVOKER_SA`, which must therefore name this SA too
 * (`functions/DEPLOY.md`). Never granted from here.
 */
import { requireRegion } from '@delfrance/core/region';
import { getFunctions } from 'firebase-admin/functions';

import type {
  TarefaAnuncioLi,
  TarefaFilaEstoqueLi,
  TarefaPedidoManualLi,
  TarefaPrecoLi,
  TarefaReconcileEstoqueLi,
} from '@delfrance/schemas';

import {
  type AgendadorAnuncioLi,
  criarAgendadorAnuncioLi,
} from '../lojaIntegrada/anuncio/agendadorAnuncio';
import {
  type AgendadorEstoqueLi,
  FILA_ESTOQUE_LI,
  criarAgendadorEstoqueLi,
} from '../lojaIntegrada/estoque/agendadorEstoque';
import {
  type AgendadorReconcileEstoqueLi,
  criarAgendadorReconcileEstoqueLi,
} from '../lojaIntegrada/estoque/reconcile/agendadorReconcile';
import {
  FILA_LEITURA_LI,
  enfileirarNomeandoFalhaTransitoriaLi,
  tarefaJaExisteLi,
  valvulaDeTarefasLiFechada,
} from '../lojaIntegrada/notificacoes/agendador';
import {
  type AgendadorPrecoLi,
  FILA_PRECO_LI,
  criarAgendadorPrecoLi,
} from '../lojaIntegrada/preco/agendadorPreco';
import { FILA_ESCRITA_LI } from '../lojaIntegrada/rastreio/agendadorEscrita';
import { getAdminApp } from './admin';

/** The region of the four queues, or `MissingRegionError` (names only, no default). */
export function regiaoDasFilasLiAppHosting(): string {
  return requireRegion({
    LOJA_INTEGRADA_TASKS_REGION: process.env.LOJA_INTEGRADA_TASKS_REGION,
    FUNCTIONS_REGION: process.env.FUNCTIONS_REGION,
  });
}

/** Is the sweep-only valve closed on this backend? Exactly `'1'`. */
export function tarefasLiDesligadasNoAppHosting(): boolean {
  return valvulaDeTarefasLiFechada(process.env.LOJA_INTEGRADA_TASKS_DISABLED);
}

/**
 * The Admin SDK's task queue named `fila` in the queues' region — the file's ONE `getFunctions(`
 * call, shared by every producer here.
 */
function filaDoAppHosting<T>(fila: string) {
  return getFunctions(getAdminApp()).taskQueue<T>(
    `locations/${regiaoDasFilasLiAppHosting()}/functions/${fila}`,
  );
}

/**
 * The manual stock push's producer: the valve read now, the queue — and so the region — resolved per
 * enqueue and never while the valve is closed.
 */
export function agendadorEstoqueLiDoAppHosting(): AgendadorEstoqueLi {
  return criarAgendadorEstoqueLi({
    fila: () => filaDoAppHosting<TarefaFilaEstoqueLi>(FILA_ESTOQUE_LI),
    desligado: tarefasLiDesligadasNoAppHosting(),
  });
}

/**
 * The manual price push's producer, on the PRICE queue: the valve read now, the queue resolved per
 * enqueue and never while the valve is closed.
 */
export function agendadorPrecoLiDoAppHosting(): AgendadorPrecoLi {
  return criarAgendadorPrecoLi({
    fila: () => filaDoAppHosting<TarefaPrecoLi>(FILA_PRECO_LI),
    desligado: tarefasLiDesligadasNoAppHosting(),
  });
}

/**
 * A reconcile run's producer, on the READS queue — the operator's stock reconcile and "Atualizar
 * preços", one first slice each: the valve read now, the queue resolved per enqueue and never while
 * the valve is closed.
 */
export function agendadorReconcileLiDoAppHosting(): AgendadorReconcileEstoqueLi {
  return criarAgendadorReconcileEstoqueLi({
    fila: () => filaDoAppHosting<TarefaReconcileEstoqueLi>(FILA_LEITURA_LI),
    desligado: tarefasLiDesligadasNoAppHosting(),
  });
}

/**
 * A listing job's first task, on the WRITES queue: the listing payload alone, never the status
 * write-back's nor the sweep's. The valve read now, the queue resolved per enqueue and never while
 * the valve is closed.
 */
export function agendadorAnuncioLiDoAppHosting(): AgendadorAnuncioLi {
  return criarAgendadorAnuncioLi({
    fila: () => filaDoAppHosting<TarefaAnuncioLi>(FILA_ESCRITA_LI),
    desligado: tarefasLiDesligadasNoAppHosting(),
  });
}

export async function enfileirarPedidoManualLiAppHosting(
  tarefa: TarefaPedidoManualLi,
): Promise<void> {
  try {
    await enfileirarNomeandoFalhaTransitoriaLi(() =>
      filaDoAppHosting<TarefaPedidoManualLi>(FILA_LEITURA_LI).enqueue(tarefa, {
        id: `pedido-manual-${tarefa.solicitacaoId}`,
      }),
    );
  } catch (err) {
    if (!tarefaJaExisteLi(err)) throw err;
  }
}
