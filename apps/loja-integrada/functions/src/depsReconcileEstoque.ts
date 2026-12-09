import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';

import type { DepsReconcileEstoqueLi } from '../../lib/lojaIntegrada/estoque/reconcile/despachoReconcile';
import { criarAgendadorReconcileEstoqueLiDoAmbiente } from './agendador';
import { criarAgendadorEstoqueLiDoAmbiente } from './agendadorEstoque';
import { criarAgendadorPrecoLiDoAmbiente } from './agendadorPreco';

/**
 * The dependencies of one daily stock reconcile SLICE (master plan step 12, PR 12-g) — a
 * reads-queue task of `tipo: 'estoque-reconcile'` — bound to the runtime. The ONE place in this
 * codebase that binds them, so every slice of every run agrees about the environment, the clock
 * and the producer.
 *
 * - `ambiente`: the process environment, passed whole and LIVE: the stock valve, the cap, the store
 *   list's page size, the price valve and the clear's forma (PR 13-f1, `armasReconcile.ts`) and — by
 *   the store phase's context loader, as its first act — the read switch are read from it. `lib/` never names the process environment (`estrutura.test.ts`).
 * - `agoraMs`: the one clock, in ms — the slice's budget (measured from `inicioMs`), the lease and
 *   every stamp of the run.
 * - `inicioMs`: when THIS slice began, stamped by the queue's handler as its FIRST statement.
 * - `esperar`: the pacer's sleep (2 000 ms before every Loja Integrada call of the store phase).
 * - `increment`: a tier-0 `FieldValue`, for the park's reconexão aviso (a 401/403 of the store
 *   phase parks the conta like every reader).
 * - `agendador`: the reads-queue producer ROOT (the chain's hand-offs, and the one re-run after a
 *   release: a `redeposito`, else a `retabela`), built only when an enqueue is due (the sweep-only
 *   valve is read when it is built), never at module load.
 * - `agendadorEstoque`: the STOCK-queue producer ROOT (`./agendadorEstoque`, the same root every
 *   stock producer of this codebase uses) — the queue phase's `estoque` send tasks — built the same
 *   way.
 * - `logger`: the slice's one sink (`firebase-functions/v2`), ids and counts only.
 * - `tentativa`, `idTarefa`: the Cloud Tasks attempt (0-based) and the task id, for the last-attempt
 *   rule and the store calls' lines.
 * - `lerPrecosPorIdLi`: the by-id price read of the nightly's `li-preco` (step 13, PR 13-f2) — the
 *   package's own function; the store is reached only through the client the context loader
 *   builds. Absent, the slice would read no price from the store (ONE WARNING per run), so
 *   `depsReconcileEstoque.test.ts` pins it by identity.
 * - `agendadorPreco`: the PRICE-queue producer ROOT (`./agendadorPreco`, the same root the price
 *   trigger uses) — the nightly's price queue phase `fila-preco` (step 13, PR 13-f3) enqueues its
 *   `preco` send tasks through it — built only when a send is due. Absent, every price batch would
 *   fail as a coding bug (contained per conta, ONE ERROR) and the nightly would send no price, so
 *   `depsReconcileEstoque.test.ts` pins it by identity too.
 *
 * No `fetch` seam: the package's client uses the runtime's own.
 */
export function depsDeReconcileEstoqueLi(registro: {
  readonly tentativa: number;
  readonly idTarefa: string | null;
  readonly inicioMs: number;
}): DepsReconcileEstoqueLi {
  return {
    ambiente: process.env,
    agoraMs: () => Date.now(),
    inicioMs: registro.inicioMs,
    tentativa: registro.tentativa,
    idTarefa: registro.idTarefa,
    esperar: (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }),
    increment: (by: number) => FieldValue.increment(by),
    agendador: criarAgendadorReconcileEstoqueLiDoAmbiente,
    agendadorEstoque: criarAgendadorEstoqueLiDoAmbiente,
    logger,
    lerPrecosPorIdLi,
    agendadorPreco: criarAgendadorPrecoLiDoAmbiente,
  };
}
