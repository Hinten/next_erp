import { logger } from 'firebase-functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';

import {
  MERCADO_LIVRE_STOCK_SEND_QUEUE,
  STOCK_SEND_MAX_ATTEMPTS,
  concurrentDispatches,
  dispatchesPerSecond,
} from '../../lib/marketplace/estoque/bulkEstoquePlan';
import { processStockSendTask } from '../../lib/marketplace/estoque/estoqueSend';
import { createMlStockTaskScheduler } from '../../lib/marketplace/estoque/mlStockTasks';
import { getDb } from './lib/admin';
import { readCacheSummary } from '@delfrance/data/admin/cache';
import { TASKS_SCHEDULER_REGION } from './options';
import { tasksInvokerOptions } from './tasksInvoker';

/** The codebase's `maxInstances` (`options.ts`), restated for {@link sendStockMaxInstances}. */
const CODEBASE_MAX_INSTANCES = 10;

/**
 * The stock sender's vCPU: 1/6, the value `cpu: 'gcf_gen1'` gives at 256 MiB.
 * ⚠️ A number, not `'gcf_gen1'`: that keyword derives the CPU from the MEMORY, so
 * at the codebase's 512 MiB (`options.ts`) it would deploy 1/3 vCPU and double the
 * CPU bill of the codebase's busiest function.
 */
const STOCK_SEND_CPU = 0.1666;

/**
 * `maxInstances` for the stock sender: the codebase's 10, or the queue's
 * concurrent dispatches when those are more. At `concurrency: 1` (the
 * fractional CPU below) an instance serves one dispatch at a time, so a queue
 * allowed more dispatches than there are instances has dispatches no instance
 * can take. Cloud Run may answer them 429, and Cloud Tasks counts each one as a
 * failed attempt. `STOCK_SEND_MAX_ATTEMPTS` of them drop the task. So the
 * instances follow the deploy-time dispatch knob instead of capping it.
 */
export function sendStockMaxInstances(dispatches: number): number {
  return Math.max(CODEBASE_MAX_INSTANCES, dispatches);
}

/**
 * The queue's concurrent dispatches, read ONCE: the rate limit and the instance
 * count below must come from the same value.
 */
const DISPATCHES = concurrentDispatches();

/**
 * Cloud Tasks dispatcher for ML stock sends (Step 10 PR B). The sweeps (PR C)
 * enqueue **one task = one ML API call** onto this function's auto-provisioned
 * queue — the whole point of the rebuild: the legacy queue throttled tasks
 * while a task burst N per-variation calls, so its per-second limit never
 * limited actual ML calls (429 storms). Payloads carry the SWEEP-COMPUTED
 * quantities: attempt zero transmits them verbatim with zero produto/estoque
 * reads; a real queue retry or pause re-enqueue refreshes them through at most
 * two point-read BatchGets (#693), using the exact legacy/canonical estoque ids
 * captured by the sweep. An incomplete locator set falls back to the whole
 * original payload, never a partially refreshed bulk. `ageMs` still measures
 * the original payload and `stockRefresh` reports source and exact read counts.
 * A task landing on a
 * 429-paused conta re-enqueues itself
 * via the scheduler (delay + jitter) instead of burning queue retries; a 429
 * itself pauses the conta and RETHROWS so the retry rides the queue backoff
 * into that pause gate.
 *
 * `retryConfig.maxAttempts` is `STOCK_SEND_MAX_ATTEMPTS` and `req.retryCount` is
 * threaded into the handler: ML answers 4xx for transient reasons too, so the
 * handler rethrows a 4xx until the LAST attempt and only then asks ML for the
 * listing's real state and records it (mirrors processMassImport/processPriceSync).
 *
 * `rateLimits` is evaluated at DEPLOY time (Firebase bakes it into the queue
 * config), so the two knobs are deploy-time env reads with code defaults 1/2
 * (`MERCADO_LIVRE_STOCK_{CONCURRENT_DISPATCHES,DISPATCHES_PER_SECOND}`) — the
 * same env-with-default pattern options.ts uses for the region. Changing them
 * needs a redeploy, never a code edit. ⚠️ Concurrency 1 is what keeps two
 * sibling variations of one listing from being written while ML is still
 * processing the other — ML silently reverts the loser; see
 * `concurrentDispatches()`.
 *
 * ⚠️ The export name below IS the deployed function + queue name — it MUST equal
 * `MERCADO_LIVRE_STOCK_SEND_QUEUE` (the sweeps and the pause re-enqueue target
 * that string). Rename both together, or the enqueue targets a non-existent
 * queue (silent drop). Asserted at load time in index.ts.
 *
 * Secrets: `MERCADO_LIVRE_CLIENT_ID` / `MERCADO_LIVRE_CLIENT_SECRET` are bound
 * on THIS function (mirrors `processNotification.ts`) because the handler
 * resolves the conta's channel context, which refreshes the ML access token
 * via `mercadoLivreOAuthConfig()` (reads both env vars) whenever it's near
 * expiry.
 *
 * CPU: {@link STOCK_SEND_CPU} — 1/6 vCPU instead of the gen2 default of one.
 * A task is I/O-bound: ML round trips, Firestore point reads, and above all the
 * in-process `stockVerifyDelayMs()` wait after every real write, which Cloud Run
 * bills as CPU time. Through the 12-16/17 full resend
 * this function billed ~49k vCPU-seconds while using 3–4 % of one vCPU at p95;
 * at 1/6 the same work bills ~6× less. A cold start still runs on the
 * platform's 2-vCPU startup boost. Fractional CPU requires `concurrency: 1`, so
 * each in-flight dispatch needs an instance of its own — hence
 * {@link sendStockMaxInstances}. Measurements: `functions/DEPLOY.md`,
 * "Fractional CPU".
 */
export const sendMercadoLivreStock = onTaskDispatched(
  {
    // Cloud Tasks does not exist in us-east5 — see TASKS_SCHEDULER_REGION.
    region: TASKS_SCHEDULER_REGION,
    // roles/run.invoker on this service + roles/cloudtasks.enqueuer on its
    // queue, applied at deploy time from TASKS_INVOKER_SA. Absent when unset.
    ...tasksInvokerOptions(),
    cpu: STOCK_SEND_CPU,
    concurrency: 1,
    maxInstances: sendStockMaxInstances(DISPATCHES),
    retryConfig: {
      maxAttempts: STOCK_SEND_MAX_ATTEMPTS,
      minBackoffSeconds: 30,
      maxBackoffSeconds: 300,
      maxDoublings: 2,
    },
    rateLimits: {
      maxConcurrentDispatches: DISPATCHES,
      maxDispatchesPerSecond: dispatchesPerSecond(),
    },
    secrets: ['MERCADO_LIVRE_CLIENT_ID', 'MERCADO_LIVRE_CLIENT_SECRET'],
  },
  async (req) => {
    const result = await processStockSendTask(getDb(), req.data, {
      scheduler: createMlStockTaskScheduler(),
      nowMs: Date.now(),
      // The 4xx branch never trusts one sample: it rethrows (queue retries with
      // backoff) until this is the LAST attempt, and only then records the
      // terminal state. Mirrors processPriceSync/processMassImport.
      retryCount: req.retryCount ?? 0,
      // #693: only this deployed Cloud Tasks caller may interpret retryCount as
      // a delayed task and refresh produto/estoque. The manual sender has its
      // own inline retry ladder and pins this false.
      refreshStockOnRetry: true,
    });
    logger.info('[mercado-livre] processed stock send task', {
      queue: MERCADO_LIVRE_STOCK_SEND_QUEUE,
      outcome: result.outcome,
      // `ja-sincronizado` on a `sent` = ML already held it; no write was made.
      reason: result.reason,
      retryCount: req.retryCount ?? 0,
      // CUMULATIVE for this instance — a task has no tick to bracket. This is the
      // fan-out the sweep drives (up to `maxTasksPerSweep()` per conta), so
      // consecutive lines from one warm instance are where the win shows up.
      readCache: readCacheSummary(),
    });
  },
);
