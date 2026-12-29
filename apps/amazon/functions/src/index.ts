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
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { type CacheReport, readCacheDelta, readCacheMark } from '@delfrance/data/admin/cache';

import { FILA_AGENDAMENTO_AMAZON } from '../../lib/amazon/agendamento/tarefaAgendamento';
import {
  type ExpiracaoSweepAmazonResult,
  sweepAmazonExpiracoes,
} from '../../lib/amazon/conta/expiracaoSweep';
import {
  type CampoLogAmazon,
  LOGGER_STDOUT_AMAZON,
  camposSeguros,
  registrarEventoAmazon,
} from '../../lib/amazon/core/log';
import { FILA_ESTOQUE_AMAZON } from '../../lib/amazon/estoque/produtorEstoque';
import { FILA_LOTES_AMAZON } from '../../lib/amazon/feeds/agendadorLotes';
import {
  FILA_LEITURA_AMAZON,
  FLUXO_LEITURA_AMAZON,
  type ReprocessResult,
  reprocessarAdiadasAmazon,
  reprocessarNotificacoesAmazon,
} from '../../lib/amazon/notificacoes/notificacao';
import { FILA_NFE_AMAZON } from '../../lib/amazon/nfe/tarefaNfe';
import { SEGREDOS_DE_LEITURA_AMAZON, depsDeLeituraAmazon } from './depsLeitura';
import * as filaAgendamento from './filaAgendamento';
import * as filaEstoque from './filaEstoque';
import * as filaLeitura from './filaLeitura';
import * as filaLotes from './filaLotes';
import * as filaNfe from './filaNfe';
import { getDb } from './lib/admin';

/**
 * Amazon Cloud Functions (gen2), codebase `amazon`. Deployed as a
 * deploy-artifact sub-build of `@delfrance/amazon-app` (see
 * scripts/prepare-deploy.mjs and `firebase.amazon.deploy.json`, which ships
 * INERT — running it is a manual coordinated human step, root `CLAUDE.md`
 * rule 8, window item W9).
 *
 * Master plan step 3 (PR 3-d) wires the intake pipeline: ONE reads queue
 * (`filaLeituraAmazon`, ./filaLeitura) dispatching on the task's `tipo`, fed by
 * the App Hosting push receiver; the 30-minute reprocess sweep over both lanes;
 * and the daily expiry sweep (the step-2 body). Step 4 (PR 4-b) adds the
 * 15-minute backstop poll (`pollAmazonOrders`, ./pollPedidos), the queue's
 * second producer, through this codebase's own producer root (./agendador).
 * Step 20 adds the conta trigger (`onIntegracaoAmazonChanged`,
 * ./onIntegracaoAmazonChanged): the codebase's first Firestore trigger, which
 * keeps each Amazon conta's `int_frete` doc in step with the conta and makes no
 * Amazon call. Step 14 (PR 14-c) adds the NF-e trigger (`onNfeAprovadaAmazon`,
 * ./onNfeAprovadaAmazon), the first producer of the NF-e queue, through its
 * own composition root (./agendadorNfe) — it makes no Amazon call either — and
 * the NF-e queue itself (`processAmazonNfeUpload`, ./filaNfe), the codebase's
 * SECOND task queue and its first Amazon WRITER (behind the read switch, the
 * NF-e valve and its canary). Step 15 (PR 15-c) adds the Easy Ship scheduling
 * queue (`processAmazonEasyShipSchedule`, ./filaAgendamento), the THIRD task
 * queue — one queue per WRITE flow — fed by the NF-e task's acceptance seam, the
 * order import and its own re-enqueues, all through its own composition root
 * (./agendadorAgendamento); it books an order's pickup behind the read switch,
 * the scheduling valve and its canary. Step 12a (PR 12-c) adds the JOBS queue
 * (`processAmazonListingsJob`, ./filaLotes), the FOURTH task queue — the reads
 * queue, one per write flow, and now the jobs queue — which carries every task of the
 * `JSON_LISTINGS_FEED` core (a feed's send, its poll rungs and wake-ups, the
 * wait after a lost `createFeed` answer, the recoveries), fed by its own
 * handlers through its own composition root (./agendadorEstoque); a feed is
 * submitted only behind the read switch, the fluxo's valve and a canary list of
 * exactly `*`, and the seam that names a fluxo's provider holds the stock one
 * since PR 12-f and the price one since step 13 (PR 13-f).
 * Step 12 (PR 12-e1) adds the STOCK queue (`processAmazonStockPatch`,
 * ./filaEstoque), the FIFTH task queue: one SKU's availability PATCH per task,
 * its quantity computed when the task runs, fed by its own read-back and 429
 * pause through the same stock root (./agendadorEstoque), which now binds two
 * queues; a PATCH needs the read switch, the stock valve and a canary hit.
 * Step 12 (PR 12-e2) adds the five-minute stock TICK (`sweepAmazonStock`,
 * ./sweepEstoque), the stock queue's producer for the SKUs whose estoque rows
 * moved, through the same stock root; it makes no Amazon call and binds no
 * secret, and it reads nothing unless the read switch is on and the stock
 * valve is not off. Step 12 (PR 12-f) adds the daily stock RECONCILE
 * (`reconcileAmazonStock`, ./reconciliacaoEstoque), at 03:44: per conta the
 * stock feed's daily backstop, then the start of its reconcile run, whose pages
 * the jobs queue carries; the drift leaves as patch tasks or ONE stock feed,
 * and the tick now hands a larger window to a delta feed or to that run. Same
 * root, same gates, no Amazon call of its own and no secret. Step 9b adds the
 * anchor trigger (`onProdutoAmazonLinkChanged`, ./onProdutoAmazonLinkChanged),
 * the codebase's THIRD Firestore trigger: `produtos.integracoesComProduto`
 * follows the `prodAmazon` link docs; no Amazon call, no secret.
 *
 * ⚠️ ONE logger: every line goes through `LOGGER_STDOUT_AMAZON` /
 * `registrarEventoAmazon` (`lib/amazon/core/log.ts`). This file never imports
 * `firebase-functions`' logger and never calls `console.*`, and a per-row sweep
 * error is logged by DOCUMENT ID only — never a message (`estrutura.test.ts`).
 *
 * Every export below is a Cloud Function name, and the names are unique across
 * codebases (`functions-export-names.test.js`): keep the exports explicit and
 * named, never a wildcard, and never a helper. `index.test.ts` pins every
 * trigger's options and that its maps cover every export.
 */

// Rename-safety: the DEPLOYED function name is the export KEY of the handler
// below, and every producer enqueues against `FILA_LEITURA_AMAZON`. ESM export
// names must be static literals (you can't compute an `export const` name), so
// instead of deriving one from the other we assert — at module load, i.e.
// during Firebase's deploy codebase analysis — that they never drifted. A rename
// that updates only one side fails the deploy loudly here instead of silently
// enqueuing onto a queue that does not exist.
if (!(FILA_LEITURA_AMAZON in filaLeitura)) {
  throw new Error(
    '[amazon] function-name drift: functions/src/filaLeitura.ts must export a ' +
      `handler named '${FILA_LEITURA_AMAZON}' (the enqueue target). ` +
      'Rename the export and the FILA_LEITURA_AMAZON constant together.',
  );
}

// The same assertion for the NF-e queue (step 14, PR 14-c): every NF-e producer
// — the trigger's root, the handler's own re-enqueues, the re-drive route — targets
// `FILA_NFE_AMAZON`.
if (!(FILA_NFE_AMAZON in filaNfe)) {
  throw new Error(
    '[amazon] function-name drift: functions/src/filaNfe.ts must export a ' +
      `handler named '${FILA_NFE_AMAZON}' (the enqueue target). ` +
      'Rename the export and the FILA_NFE_AMAZON constant together.',
  );
}

// The same assertion for the Easy Ship scheduling queue (step 15, PR 15-c):
// every scheduling producer — the acceptance seam, the order import, the
// handler's own re-enqueues — targets `FILA_AGENDAMENTO_AMAZON`.
if (!(FILA_AGENDAMENTO_AMAZON in filaAgendamento)) {
  throw new Error(
    '[amazon] function-name drift: functions/src/filaAgendamento.ts must export a ' +
      `handler named '${FILA_AGENDAMENTO_AMAZON}' (the enqueue target). ` +
      'Rename the export and the FILA_AGENDAMENTO_AMAZON constant together.',
  );
}

// The same assertion for the jobs queue (step 12a, PR 12-c): every feed task's
// producer — the handlers' own enqueues, the receiver's wake-up — targets
// `FILA_LOTES_AMAZON`.
if (!(FILA_LOTES_AMAZON in filaLotes)) {
  throw new Error(
    '[amazon] function-name drift: functions/src/filaLotes.ts must export a ' +
      `handler named '${FILA_LOTES_AMAZON}' (the enqueue target). ` +
      'Rename the export and the FILA_LOTES_AMAZON constant together.',
  );
}

// The same assertion for the stock queue (step 12, PR 12-e1): every stock
// task's producer — the task's own read-back and pause, the feed providers'
// per-SKU hand-offs — targets `FILA_ESTOQUE_AMAZON`.
if (!(FILA_ESTOQUE_AMAZON in filaEstoque)) {
  throw new Error(
    '[amazon] function-name drift: functions/src/filaEstoque.ts must export a ' +
      `handler named '${FILA_ESTOQUE_AMAZON}' (the enqueue target). ` +
      'Rename the export and the FILA_ESTOQUE_AMAZON constant together.',
  );
}

/** The ONE reads queue (one dispatch at a time, retry with backoff). */
export { filaLeituraAmazon } from './filaLeitura';

/**
 * The NF-e queue (step 14, PR 14-c): the upload of an approved sale NF-e to
 * Amazon, status first, behind the read switch, the NF-e valve and its canary.
 */
export { processAmazonNfeUpload } from './filaNfe';

/**
 * The Easy Ship scheduling queue (step 15, PR 15-c): one pickup booked per
 * order once Amazon accepted its NF-e, the live order read first, behind the
 * read switch, the scheduling valve and its canary.
 */
export { processAmazonEasyShipSchedule } from './filaAgendamento';

/**
 * The jobs queue (step 12a, PR 12-c): the `JSON_LISTINGS_FEED` core's four
 * tasks and (PR 12-f) the stock reconcile's pages, one at a time, behind the
 * read switch, each fluxo's valve and its canary; the stock fluxo has its
 * provider since PR 12-f, the price one since step 13 (PR 13-f). Since step 13
 * it also carries the price task (`preco-sku`, PR 13-d) and a price run's pages
 * (`preco-pagina`, PR 13-e).
 */
export { processAmazonListingsJob } from './filaLotes';

/**
 * The stock queue (step 12, PR 12-e1): one SKU's availability PATCH per task,
 * the quantity read when the task runs, behind the read switch, the stock valve
 * and its canary; one task at a time (the ordering guard between patches).
 */
export { processAmazonStockPatch } from './filaEstoque';

/** The 15-minute backstop poll: the reads queue's second producer (./pollPedidos). */
export { pollAmazonOrders } from './pollPedidos';

/**
 * The five-minute stock tick (step 12, PR 12-e2): one named patch task per
 * moved SKU onto the stock queue, a delta feed or a reconcile request for a
 * larger window (./sweepEstoque). No Amazon call, no secret.
 */
export { sweepAmazonStock } from './sweepEstoque';

/**
 * The daily stock reconcile (step 12, PR 12-f), 03:44: per conta, the stock
 * feed's daily backstop, then the start of its reconcile run, whose pages run
 * on the jobs queue (./reconciliacaoEstoque). No Amazon call here, no secret.
 * Since step 13 (PR 13-f) it then runs the daily PRICE step whatever the stock
 * step's outcome: per conta, the price feed's daily backstop — adoption only,
 * behind the read switch and the price valve, never a run re-kick or a send.
 * Its deployed name stays.
 */
export { reconcileAmazonStock } from './reconciliacaoEstoque';

/**
 * The daily return codes: the return label's tracking code and RMA, from Amazon's returns
 * report, saved on the pedido for the Pedidos search (./sincronizacaoDevolucoes).
 */
export { syncAmazonReturnCodes } from './sincronizacaoDevolucoes';

/** The conta trigger (step 20): each Amazon conta's `int_frete` doc follows the conta. */
export { onIntegracaoAmazonChanged } from './onIntegracaoAmazonChanged';

/**
 * The NF-e trigger (step 14, PR 14-c): an approved sale `nfev4` of a proved
 * Amazon pedido is enqueued for upload (named after the CloudEvent); an approved
 * one cancelled while the order lives raises an aviso. No Amazon call (D11).
 */
export { onNfeAprovadaAmazon } from './onNfeAprovadaAmazon';

/**
 * The anchor trigger (step 9b): `produtos.integracoesComProduto` follows the
 * `prodAmazon` link docs (the holder and, for a variation child, its root),
 * through the shared core's one binding. No Amazon call (D11), no secret, so it
 * stands outside the read switch; a write-back moves no membership and costs
 * zero reads.
 */
export { onProdutoAmazonLinkChanged } from './onProdutoAmazonLinkChanged';

/**
 * Documents examined per lane on each tick of the reprocess sweep. NOT exported:
 * every runtime export of this file is read as a Cloud Function name.
 */
const LIMITE_POR_RAIA_AMAZON = 10;

/**
 * The failed rows one lane's WARNING line names: as many document ids as the
 * sink writes UNCHANGED, the rest counted in `omitidos`. The sink masks and then
 * cuts every campo at 256 bytes (`camposSeguros`), and a poll id alone runs to
 * ~170 bytes (`poll:<conta ≤128>:<order>:<µs>`), so a COUNT of ids would let it
 * cut the last one mid-string — a line naming a document that does not exist.
 * The sink's own function is the test, so masking is covered as well as length.
 */
function docIdsNaLinha(docIds: readonly string[]): { docIds: string; omitidos: number } {
  const nomeados: string[] = [];
  for (const id of docIds) {
    const candidato = [...nomeados, id].join(',');
    if (camposSeguros({ docIds: candidato }).docIds === candidato) nomeados.push(id);
  }
  return { docIds: nomeados.join(','), omitidos: docIds.length - nomeados.length };
}

/** A cache name as a log key: anything outside `[A-Za-z0-9]` becomes `_`. */
function chaveDoCache(nome: string): string {
  return nome.replace(/[^A-Za-z0-9]/g, '_');
}

/**
 * A lane's read-cache delta, FLATTENED to primitives (the logger takes nothing
 * else): `readCache_<cache>_hits` / `_misses` per cache, nothing when no cache
 * is registered.
 */
function camposDoCache(relatorio: CacheReport): Record<string, CampoLogAmazon> {
  const campos: Record<string, CampoLogAmazon> = {};
  for (const [nome, { hits, misses }] of Object.entries(relatorio ?? {})) {
    campos[`readCache_${chaveDoCache(nome)}_hits`] = hits;
    campos[`readCache_${chaveDoCache(nome)}_misses`] = misses;
  }
  return campos;
}

/** A lane's outcome counts, FLATTENED: `outcome_<label>` per label. */
function camposDosDesfechos(outcomes: Readonly<Record<string, number>>): Record<string, number> {
  const campos: Record<string, number> = {};
  for (const [rotulo, quantos] of Object.entries(outcomes)) campos[`outcome_${rotulo}`] = quantos;
  return campos;
}

/**
 * One lane's lines. The counts, the flattened outcomes and THIS lane's
 * read-cache delta; per-row failures by DOCUMENT ID only, in a second WARNING
 * line — the row itself already holds the reason (`erro`), and the shared
 * core's `errors[].message` is never logged (an error message is not something
 * this channel's logs repeat). The shared core reports no error class, so none
 * is printed.
 *
 * The counts line is a WARNING when the lane PARKED a row — at its cap or on a
 * terminal outcome, no sweep re-drives it again — and INFO otherwise: a row
 * still `failed` or `deferred` comes back on a later tick.
 */
function registrarRaia(
  lane: 'hot' | 'deferred',
  result: ReprocessResult,
  marca: ReturnType<typeof readCacheMark>,
): void {
  const envelope = { fluxo: FLUXO_LEITURA_AMAZON.reprocesso };
  registrarEventoAmazon(
    LOGGER_STDOUT_AMAZON,
    'varredura',
    (result.outcomes.parked ?? 0) > 0 ? 'WARNING' : 'INFO',
    `[amazon] varredura de reprocessamento (${lane})`,
    {
      varredura: 'reprocesso',
      lane,
      processed: result.processed,
      erros: result.errors.length,
      ...camposDosDesfechos(result.outcomes),
      // The SWEEP process's caches, not the queue's — separate deployments.
      ...camposDoCache(readCacheDelta(marca)),
    },
    envelope,
  );
  if (result.errors.length > 0) {
    const nomeados = docIdsNaLinha(result.errors.map((e) => e.docId));
    registrarEventoAmazon(
      LOGGER_STDOUT_AMAZON,
      'varredura',
      'WARNING',
      `[amazon] varredura de reprocessamento (${lane}) com falhas por documento`,
      {
        varredura: 'reprocesso',
        lane,
        erros: result.errors.length,
        docIds: nomeados.docIds,
        docIds_omitidos: nomeados.omitidos,
      },
      envelope,
    );
  }
}

/**
 * The backstop over BOTH lanes of `notificacoesAmazon`, on one tick: first the
 * hot lane (`failed` rows older than an hour), then the deferred lane (the read
 * switch off, an unknown seller, a parked or inactive conta, a missing
 * credential, the empty importer seam), `LIMITE_POR_RAIA_AMAZON` rows each.
 *
 * It runs the SAME pipeline as the queue, inline — the same context, the same
 * read switch, the same importer seam (`depsDeLeituraAmazon`) — so a re-drive
 * answers exactly what the task would have.
 *
 * The two lanes are logged SEPARATELY, never summed: they answer different
 * questions ("is processing healthy" vs "how many notifications still wait on a
 * precondition"), and a sum would hide a growing deferred backlog inside a
 * healthy `processed`.
 *
 * `1,11,…,51`: every ten minutes, on minutes no other schedule of this codebase
 * fires. Ten minutes, not thirty, is a COST choice: a 30-minute tick finds no warm
 * instance and pays a full cold start (~16 vCPU-s each, measured on production
 * 2026-12-18), while a 10-minute one mostly lands on a warm instance. The per-row
 * cadence is unchanged — the hot lane re-drives a row only once its `processedAt`
 * is an hour old, the deferred lane once a day — and ten minutes is above the
 * 540-s timeout, so two ticks never overlap. 540 s: up to twenty rows processed SEQUENTIALLY, each of which may make an LWA
 * refresh and an SP-API read once the read switch and the importer are on — the
 * gen2 60 s default cannot absorb that. The LWA client secret is bound for the
 * same reason as on the queue.
 */
export const reprocessAmazonNotifications = onSchedule(
  {
    schedule: '1,11,21,31,41,51 * * * *',
    timeZone: 'America/Sao_Paulo',
    timeoutSeconds: 540,
    secrets: [...SEGREDOS_DE_LEITURA_AMAZON],
  },
  async () => {
    const db = getDb();
    const deps = depsDeLeituraAmazon();

    const marcaQuente = readCacheMark();
    const quente = await reprocessarNotificacoesAmazon(db, { limit: LIMITE_POR_RAIA_AMAZON }, deps);
    registrarRaia('hot', quente, marcaQuente);

    const marcaAdiada = readCacheMark();
    const adiada = await reprocessarAdiadasAmazon(db, { limit: LIMITE_POR_RAIA_AMAZON }, deps);
    registrarRaia('deferred', adiada, marcaAdiada);
  },
);

/**
 * The expiry sweep's result, FLATTENED to primitives for its one line. The
 * per-entry `erros` are counted and their CLASS names joined (the body records
 * the class, never a message: `conta/expiracaoSweep.ts`); the conta and aviso
 * ids stay out of the line.
 */
function camposDaExpiracao(r: ExpiracaoSweepAmazonResult): Record<string, CampoLogAmazon> {
  const segredo = r.segredo;
  return {
    varredura: 'expiracao',
    contas: r.contas,
    inativas: r.inativas,
    semCredencial: r.semCredencial,
    estacionadas: r.estacionadas,
    reautorizacao_avisados: r.reautorizacao.avisados,
    reautorizacao_resolvidos: r.reautorizacao.resolvidos,
    reconexao_avisados: r.reconexao.avisados,
    reconexao_resolvidos: r.reconexao.resolvidos,
    orfaos_lidos: r.orfaos.lidos,
    orfaos_paginas: r.orfaos.paginas,
    orfaos_truncado: r.orfaos.truncado,
    orfaos_resolvidos: r.orfaos.resolvidos,
    segredo_acao: segredo.acao,
    segredo_dias: segredo.acao === 'avisado' || segredo.acao === 'resolvido' ? segredo.dias : null,
    erros: r.erros.length,
    erros_classes: r.erros.length === 0 ? null : [...new Set(r.erros.map((e) => e.erro))].join(','),
  };
}

/**
 * The DAILY expiry sweep (the step-2 body, `conta/expiracaoSweep.ts`): walks
 * every Amazon conta, raises the reauthorization and reconnection avisos at
 * the 30-day horizon and resolves them once a new grant lands, closes the
 * orphaned rows of contas that no longer exist, and — only while the read
 * switch is on — warns about the app's LWA client secret
 * (`AMAZON_LWA_SEGREDO_EXPIRA_EM`).
 *
 * It makes NO Amazon call: it reads only the stored credential and writes only
 * avisos, so it binds NO secret — a declared secret missing from Secret
 * Manager would fail the whole deploy for a function that never reads it.
 *
 * Daily, because the horizons are calendar days; 07:15 São Paulo, off every
 * other channel's daily sweep.
 */
export const sweepAmazonExpirations = onSchedule(
  {
    schedule: '15 7 * * *',
    timeZone: 'America/Sao_Paulo',
    // One Firestore round trip per conta plus up to five pages of open avisos,
    // sequentially — the gen2 60 s `onSchedule` default cannot absorb that.
    timeoutSeconds: 120,
  },
  async () => {
    const result = await sweepAmazonExpiracoes(getDb(), {
      // Injected because `packages/data/src/admin/**` may only `import type`
      // from firebase-admin — the aviso counter is a tier-0 FieldValue, so two
      // producers landing together cannot lose each other's bump.
      increment: (by: number) => FieldValue.increment(by),
      nowMs: Date.now(),
      ambiente: process.env,
      logger: LOGGER_STDOUT_AMAZON,
    });
    registrarEventoAmazon(
      LOGGER_STDOUT_AMAZON,
      'varredura',
      result.erros.length > 0 ? 'WARNING' : 'INFO',
      '[amazon] varredura de expiração',
      camposDaExpiracao(result),
    );
  },
);
