// Import side-effect first: registers global function options (region) before
// any trigger is defined. See options.ts.
//
// ⚠️ This bare import is load-bearing precisely because it has NO binding —
// there is nothing here to look unused, so `no-unused-vars` can never point
// anyone at deleting it. Keep it that way, and keep it FIRST: ESM evaluates
// modules in the order their import declarations appear, so a second
// `from './options'` further down would satisfy `import/no-duplicates` by
// merging INTO that one, moving the option registration after the trigger
// modules. That un-registers the global options for every trigger in this file,
// and it is invisible: the functions deploy fine, to the wrong region (#1108).
import './options';

import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { readCacheDelta, readCacheMark } from '@delfrance/data/admin/cache';

import { sweepLojaIntegradaTokenExpiry as runTokenExpirySweep } from '../../lib/lojaIntegrada/conta/expiracaoSweep';
import { FILA_ESTOQUE_LI } from '../../lib/lojaIntegrada/estoque/agendadorEstoque';
import {
  FILA_LEITURA_LI,
  type RegistroTarefaLi,
  type ReprocessResult,
  reprocessarAdiadasLi,
  reprocessarNotificacoesLi,
} from '../../lib/lojaIntegrada/notificacoes/notificacao';
import { FILA_PRECO_LI } from '../../lib/lojaIntegrada/preco/agendadorPreco';
import { FILA_ESCRITA_LI } from '../../lib/lojaIntegrada/rastreio/notificacaoEscrita';
import { depsDeLeituraLi } from './depsLeitura';
import * as filaEscrita from './filaEscrita';
import * as filaEstoque from './filaEstoque';
import * as filaLeitura from './filaLeitura';
import * as filaPreco from './filaPreco';
import { getDb } from './lib/admin';

/**
 * Loja Integrada Cloud Functions (gen2), codebase `loja-integrada`. Deployed as
 * a deploy-artifact sub-build of `@delfrance/loja-integrada-app` (see
 * scripts/prepare-deploy.mjs and `firebase.loja-integrada.deploy.json`, which
 * ships INERT — running it is a manual coordinated human step, root
 * `CLAUDE.md` rule 8).
 *
 * Master plan step 3 wires the notification pipeline: ONE reads queue
 * (`filaLeituraLojaIntegrada`, ./filaLeitura) dispatching on the task's `tipo`,
 * the 5-minute order poller that is its first producer (./pollPedidos), the
 * 30-minute reprocess sweep over both lanes, and the daily token-expiry sweep.
 *
 * Master plan step 20 adds the codebase's FIRST Firestore trigger,
 * `onIntegracaoLojaIntegradaChanged` (./onIntegracaoLojaIntegradaChanged): it
 * keeps each Loja Integrada conta's `int_frete` doc in step with the conta,
 * through the shared core, and makes no Loja Integrada call.
 *
 * Master plan step 7 adds the status write-back: the WRITES queue
 * (`filaEscritaLojaIntegrada`, ./filaEscrita) — one dispatch at a time, one
 * instance, every write of the channel but stock and price (steps 12 and 13
 * have their own queues, below) and its own sweep — its producer, the
 * freight-history trigger (`onHistoricoFreteLojaIntegrada`,
 * ./onHistoricoFreteLojaIntegrada), and the 30-minute timer that enqueues the
 * in-queue sweep (`varrerEscritasLojaIntegrada`, ./varrerEscritas). Until the
 * window the write valve is unset, so nothing is recorded or written.
 *
 * Master plan step 9 (PR 9-v) adds the anchor trigger,
 * `onProdutoLojaIntegradaLinkChanged` (./onProdutoLojaIntegradaLinkChanged): it
 * keeps each produto's `integracoesComProduto` in step with that produto's Loja
 * Integrada link documents, through the shared core, and makes no Loja
 * Integrada call.
 *
 * Master plan step 9 (PR 9-c) adds the product import: a Firestore trigger on
 * the job document's creation (`onImportacaoLojaIntegradaCriada`,
 * ./onImportacaoLojaIntegradaCriada) enqueues the job's first slice onto the
 * READS queue, which runs each slice (`tipo: importacao`) and enqueues the next
 * one by name. Until the window the read switch stops every slice at its first
 * act, so no import reads the store.
 *
 * Master plan step 12 (PR 12-e) adds the STOCK queue (`filaEstoqueLojaIntegrada`,
 * ./filaEstoque): one send run of one produto per task, options identical to the
 * writes queue's, a queue of its own so the status write-back never waits behind a
 * stock pass. Until the window the stock valve is unset, so every run returns
 * before any read.
 *
 * Master plan step 12 (PR 12-f) adds the stock TRIGGER, `onEstoqueLojaIntegrada`
 * (./onEstoqueLojaIntegrada), on every ERP stock-record write: zero reads for a
 * write that moves no available quantity or with the valve off, then the cached
 * depósito map, the produto's links and the kits header; it enqueues the send
 * runs and, for a component with more store kits than the eager ceiling, ONE
 * `estoque-kits` fan-out, which the stock queue now consumes (its only write is
 * the global stagger slot). Neither calls Loja Integrada.
 * Master plan step 12 (PR 12-g) adds the DAILY stock reconcile: a nightly
 * schedule (`reconciliarEstoqueLojaIntegrada`, ./reconciliarEstoque) that reads
 * nothing and enqueues the run's first slice onto the READS queue, which runs
 * each slice (`tipo: estoque-reconcile`) — one chain for every conta — and
 * enqueues the next one by name. With BOTH the stock and the price valve `off`
 * (since step 13 the run carries the price flow too) the schedule
 * enqueues nothing; it never reads the read switch (with it off, the run's ERP
 * phase still runs and its store phase stops at the switch). The conta trigger
 * gains its depósito-change arm (an UPDATE re-pointing a Loja Integrada conta's
 * depósito enqueues ONE full run at once, zero reads), and the run's queue phase
 * enqueues its sends onto the STOCK queue at their reserved global-slot instants.
 *
 * Master plan step 13 (PR 13-d) adds the PRICE queue (`filaPrecoLojaIntegrada`,
 * ./filaPreco): one price send run of one produto per task, options identical to
 * the stock queue's, a queue of its own so a whole-catalogue reprice never holds
 * the status write-back or a stock send behind it. Its producers today are the
 * price trigger (below), the run's own `deriva` follow-up and, since PR 13-f3,
 * the nightly reconcile's price queue phase (only under the price valve exactly
 * `on` and a canary entry), all through ./agendadorPreco, and since PR 13-g the
 * operator's manual push, from App Hosting. Until the window the price valve is
 * unset, or `dry-run` (the one value allowed before it), so no run sends anything.
 *
 * Master plan step 13 (PR 13-e) adds the price TRIGGER, `onPrecoLojaIntegrada`
 * (./onPrecoLojaIntegrada), on every ERP produto write: zero reads for a write
 * that moves no tabela entry, propagation flag or parent, or with the price valve
 * off; then the cached map of the contas' price tabelas, and at most ONE masked
 * parent read for a child or ONE family query per concerned conta for a root. It
 * enqueues named price tasks, writes nothing and makes no Loja Integrada call.
 *
 * Master plan step 13 (PR 13-f4) gives the conta trigger its tabela arm
 * (`preco/gatilhoTabelaPrecoLi.ts`): an UPDATE re-pointing an active Loja
 * Integrada conta with a depósito at other price tabelas enqueues ONE full
 * reconcile run at once, zero reads, whenever the price valve is not `off` (a
 * write that also moves the depósito is the depósito arm's alone).
 *
 * Every export below is a Cloud Function name, and the names are unique across
 * codebases (`functions-export-names.test.js`): keep the exports explicit and
 * named, never a wildcard. `index.test.ts` pins every trigger's options and
 * that its maps cover every export.
 */

// Rename-safety: the DEPLOYED function name is the export KEY of the handler
// below, and every producer enqueues against `FILA_LEITURA_LI`. ESM export
// names must be static literals (you can't compute an `export const` name), so
// instead of deriving one from the other we assert — at module load, i.e.
// during Firebase's deploy codebase analysis — that they never drifted. A rename
// that updates only one side fails the deploy loudly here instead of silently
// enqueuing onto a queue that does not exist.
if (!(FILA_LEITURA_LI in filaLeitura)) {
  throw new Error(
    '[loja-integrada] function-name drift: functions/src/filaLeitura.ts must export a ' +
      `handler named '${FILA_LEITURA_LI}' (the enqueue target). ` +
      'Rename the export and the FILA_LEITURA_LI constant together.',
  );
}

// The same assertion for the WRITES queue: the trigger and the varredura timer
// enqueue against `FILA_ESCRITA_LI`.
if (!(FILA_ESCRITA_LI in filaEscrita)) {
  throw new Error(
    '[loja-integrada] function-name drift: functions/src/filaEscrita.ts must export a ' +
      `handler named '${FILA_ESCRITA_LI}' (the enqueue target). ` +
      'Rename the export and the FILA_ESCRITA_LI constant together.',
  );
}

// And for the STOCK queue: every stock producer enqueues against `FILA_ESTOQUE_LI`.
if (!(FILA_ESTOQUE_LI in filaEstoque)) {
  throw new Error(
    '[loja-integrada] function-name drift: functions/src/filaEstoque.ts must export a ' +
      `handler named '${FILA_ESTOQUE_LI}' (the enqueue target). ` +
      'Rename the export and the FILA_ESTOQUE_LI constant together.',
  );
}

// And for the PRICE queue: every price producer enqueues against `FILA_PRECO_LI`.
if (!(FILA_PRECO_LI in filaPreco)) {
  throw new Error(
    '[loja-integrada] function-name drift: functions/src/filaPreco.ts must export a ' +
      `handler named '${FILA_PRECO_LI}' (the enqueue target). ` +
      'Rename the export and the FILA_PRECO_LI constant together.',
  );
}

/** The ONE reads queue (rate-limited to one dispatch at a time, retry with backoff). */
export { filaLeituraLojaIntegrada } from './filaLeitura';

/**
 * The writes queue (master plan step 7): one dispatch at a time on one
 * instance, every write to Loja Integrada but stock and price, and its own sweep
 * (./filaEscrita).
 */
export { filaEscritaLojaIntegrada } from './filaEscrita';

/**
 * The stock queue (master plan step 12): one send run per task, one dispatch at a
 * time on one instance, beside the writes queue (./filaEstoque).
 */
export { filaEstoqueLojaIntegrada } from './filaEstoque';

/**
 * The price queue (master plan step 13): one price send run per task, one dispatch
 * at a time on one instance, beside the stock queue (./filaPreco).
 */
export { filaPrecoLojaIntegrada } from './filaPreco';

/**
 * The status write-back trigger: a freight history row of an imported Loja
 * Integrada order ⇒ one named task on the writes queue (master plan step 7).
 */
export { onHistoricoFreteLojaIntegrada } from './onHistoricoFreteLojaIntegrada';

/** The writes queue's backstop timer: one in-queue `varredura` task per tick (master plan step 7). */
export { varrerEscritasLojaIntegrada } from './varrerEscritas';

/**
 * The daily stock reconcile's nightly start (master plan step 12, PR 12-g): one
 * named reads-queue task, no read (./reconciliarEstoque).
 */
export { reconciliarEstoqueLojaIntegrada } from './reconciliarEstoque';

/** The 5-minute order poller: the queue's first producer (./pollPedidos). */
export { pollLojaIntegradaPedidos } from './pollPedidos';

/**
 * The conta trigger: each Loja Integrada conta's `int_frete` doc follows the
 * conta (master plan step 20, ./onIntegracaoLojaIntegradaChanged).
 */
export { onIntegracaoLojaIntegradaChanged } from './onIntegracaoLojaIntegradaChanged';

/**
 * The anchor trigger: each produto's `integracoesComProduto` follows its Loja
 * Integrada link documents (master plan step 9, ./onProdutoLojaIntegradaLinkChanged).
 */
export { onProdutoLojaIntegradaLinkChanged } from './onProdutoLojaIntegradaLinkChanged';

/**
 * The product import's job-creation trigger: a job created `pendente` ⇒ ONE
 * named task (its first slice) on the reads queue (master plan step 9).
 */
export { onImportacaoLojaIntegradaCriada } from './onImportacaoLojaIntegradaCriada';

/**
 * The stock trigger: an ERP stock-record write ⇒ the named send tasks (and at
 * most one kit fan-out) it may need, on the stock queue (master plan step 12,
 * ./onEstoqueLojaIntegrada).
 */
export { onEstoqueLojaIntegrada } from './onEstoqueLojaIntegrada';

/**
 * The price trigger: an ERP produto write ⇒ the named price send tasks it may
 * need, on the price queue (master plan step 13, ./onPrecoLojaIntegrada).
 */
export { onPrecoLojaIntegrada } from './onPrecoLojaIntegrada';

/**
 * Documents examined per lane on each tick of the reprocess sweep. NOT exported:
 * every runtime export of this file is read as a Cloud Function name.
 */
const LIMITE_POR_RAIA_LI = 10;

/**
 * The `registro` of a sweep run: the same flow as the queue's, with no Cloud
 * Tasks attempt and no task id — the sweep is not a task.
 */
const REGISTRO_DA_VARREDURA: RegistroTarefaLi = {
  fluxo: 'intake',
  tentativa: null,
  idTarefa: null,
};

/**
 * One lane's log lines. `outcomes` and the counts only; per-row failures by
 * DOCUMENT ID — the row itself already holds the reason (`erro`), and an error
 * message is not something this channel's logs repeat (`apps/loja-integrada`
 * CLAUDE.md, "Logging and redaction").
 */
function registrarRaia(
  raia: 'quente' | 'adiada',
  result: ReprocessResult,
  marca: ReturnType<typeof readCacheMark>,
): void {
  logger.info(`[loja-integrada] reprocess sweep (${raia})`, {
    processed: result.processed,
    outcomes: result.outcomes,
    errorCount: result.errors.length,
    // Read-cache hits/misses accrued by THIS lane. Reports the SWEEP process's
    // caches, not the queue's — they are separate deployments.
    readCache: readCacheDelta(marca),
  });
  if (result.errors.length > 0) {
    logger.warn(`[loja-integrada] reprocess sweep (${raia}) had per-doc failures`, {
      docIds: result.errors.slice(0, 10).map((e) => e.docId),
    });
  }
}

/**
 * The backstop over BOTH lanes of `notificacoesLojaIntegrada`, on one tick:
 * first the hot lane (`failed` rows older than an hour), then the deferred lane
 * (a parked conta, an inactive conta, a missing credential, the read switch
 * off), `LIMITE_POR_RAIA_LI` rows each.
 *
 * It runs the SAME pipeline as the queue, inline — the same context, the same
 * read switch, the same importer seam (`depsDeLeituraLi`) — so a re-drive
 * answers exactly what the task would have.
 *
 * The two lanes are logged SEPARATELY, never summed: they answer different
 * questions ("is processing healthy" vs "how many contas still owe us a
 * reconnection"), and a sum would hide a growing deferred backlog inside a
 * healthy `processed`.
 *
 * 540 s: up to twenty rows processed SEQUENTIALLY once the read switch is on,
 * and each import (bound since step 5) makes ≥ 2 paced calls — the detail and
 * the history pages, plus one per line that falls back to `id_externo` — with
 * 2 000 ms before each: ≥ 80 s of pacing alone for twenty rows, which the gen2
 * 60 s default cannot absorb. A sweep the timeout cuts short loses nothing:
 * the rows it never reached stay unmarked and re-run on the next tick.
 */
export const reprocessLojaIntegradaNotifications = onSchedule(
  {
    schedule: '*/30 * * * *',
    timeZone: 'America/Sao_Paulo',
    timeoutSeconds: 540,
  },
  async () => {
    const db = getDb();
    const deps = depsDeLeituraLi(REGISTRO_DA_VARREDURA);

    const marcaQuente = readCacheMark();
    const quente = await reprocessarNotificacoesLi(db, { limit: LIMITE_POR_RAIA_LI }, deps);
    registrarRaia('quente', quente, marcaQuente);

    const marcaAdiada = readCacheMark();
    const adiada = await reprocessarAdiadasLi(db, { limit: LIMITE_POR_RAIA_LI }, deps);
    registrarRaia('adiada', adiada, marcaAdiada);
  },
);

/**
 * The DAILY token-expiry sweep. Walks every Loja Integrada conta, raises the
 * expiry and reconnection avisos at the 30-day horizon and resolves them once a
 * new date or a new credential lands, then closes the orphaned rows of contas
 * that no longer exist (`conta/expiracaoSweep.ts` owns the whole decision).
 *
 * It makes NO call to Loja Integrada: it reads only the stored credential and
 * writes only avisos, so the read switch `LOJA_INTEGRADA_CHAMADAS` does not
 * gate it.
 *
 * Daily, because the token's expiry is a calendar date the operator types in
 * and the first warning is 30 days out — a slower cadence would let the horizon
 * pass between two ticks.
 */
export const sweepLojaIntegradaTokenExpiry = onSchedule(
  {
    schedule: '30 6 * * *',
    timeZone: 'America/Sao_Paulo',
    // One Firestore round trip per conta plus up to five pages of open avisos,
    // sequentially — the gen2 60 s `onSchedule` default cannot absorb that.
    timeoutSeconds: 120,
  },
  async () => {
    const result = await runTokenExpirySweep(getDb(), {
      // Injected because `packages/data/src/admin/**` may only `import type`
      // from firebase-admin — the aviso counter is a tier-0 FieldValue, so two
      // producers landing together cannot lose each other's bump.
      increment: (by: number) => FieldValue.increment(by),
      nowMs: Date.now(),
      logger,
    });
    logger.info('[loja-integrada] token expiry sweep', {
      contas: result.contas,
      semCredencial: result.semCredencial,
      estacionadas: result.estacionadas,
      expiracao: result.expiracao,
      reconexao: result.reconexao,
      orfaos: result.orfaos,
      errorCount: result.erros.length,
    });
  },
);
