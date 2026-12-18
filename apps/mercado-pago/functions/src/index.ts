// Import side-effect first: registers global function options (region) before
// any trigger is defined. See options.ts.
import './options';

import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions/v2';

import {
  MERCADO_PAGO_NOTIFICATION_QUEUE,
  reprocessDeferredNotifications,
  reprocessNotifications,
} from '../../lib/payments/notificacao';
import { readCacheDelta, readCacheMark } from '@delfrance/data/admin/cache';
import { getDb } from './lib/admin';
import * as notificationHandlers from './processNotification';
import { SEGREDOS_MERCADO_PAGO, vincularSegredos } from './secrets';

/**
 * Mercado Pago Cloud Functions (gen2), codebase `mercado-pago`. Deployed as a
 * deploy-artifact sub-build of `@delfrance/mercado-pago-app` (see
 * scripts/prepare-deploy.mjs + firebase.mercado-pago.deploy.json).
 *
 * #531 wires the resilient notification pipeline as a **Cloud Tasks queue**
 * (`processMercadoPagoNotification`, ./processNotification) + an `onSchedule`
 * reprocess sweep. Mirrors apps/mercado-livre/functions, adapted marketplace →
 * payments.
 */

// Rename-safety: the DEPLOYED function name is the export KEY of the handler
// below, and the receiver enqueues against `MERCADO_PAGO_NOTIFICATION_QUEUE`.
// ESM export names must be static literals (you can't compute an `export const`
// name), so instead of deriving one from the other we assert — at module load,
// i.e. during Firebase's deploy codebase-analysis — that they never drifted. A
// rename that updates only one side fails the deploy loudly here instead of
// silently enqueuing onto a queue that doesn't exist.
if (!(MERCADO_PAGO_NOTIFICATION_QUEUE in notificationHandlers)) {
  throw new Error(
    `[mercado-pago] function-name drift: functions/src/processNotification.ts must export a ` +
      `handler named '${MERCADO_PAGO_NOTIFICATION_QUEUE}' (the enqueue target). ` +
      `Rename the export and the MERCADO_PAGO_NOTIFICATION_QUEUE constant together.`,
  );
}

/** The queue-based notification processor (rate-limited, retry-with-backoff). */
export { processMercadoPagoNotification } from './processNotification';

/**
 * The public receiver MP posts to (plain Cloud Run, so the signed `x-request-id`
 * survives — App Hosting strips it). Shares the App Hosting route's logic and
 * enqueues onto the queue above. See ./receiveWebhook.
 */
export { receiveMercadoPagoWebhook } from './receiveWebhook';

/**
 * Reprocess backstop: re-drives persisted `failed` notifications older than 1h
 * (the queued task exhausted its retries, or a `failed`/unresolved account or
 * pedido has since resolved). Runs each inline, per-doc isolated, deduped by
 * `paymentId`, bounded — success deletes the doc, a persistent failure parks it
 * at the cap. Then the DEFERRED lane: payments waiting on a human (reconnect the
 * conta, restore the app credentials), re-driven once a day for a week. Mirrors
 * apps/mercado-livre's `reprocessMercadoLivreNotifications`.
 *
 * Every ten minutes is a COST choice: a 30-minute tick finds no warm instance and
 * pays a whole cold start (~16 vCPU-s each, measured on production 2026-12-18),
 * while a 10-minute one mostly lands on a warm one. The per-row cadence does not
 * change — a `failed` row is re-driven only once its `processedAt` is an hour
 * old, a `deferred` one once a day — and ten minutes is above the timeout, so two
 * ticks never overlap (the shared sweep has no claim step).
 */
export const reprocessMercadoPagoNotifications = vincularSegredos(
  // Each re-drive refetches the payment like the task does — see ./secrets.
  onSchedule(
    {
      schedule: 'every 10 minutes',
      timeZone: 'America/Sao_Paulo',
    },
    async () => {
      const cacheMark = readCacheMark();
      const result = await reprocessNotifications(getDb());
      logger.info('[mercado-pago] reprocess sweep', {
        processed: result.processed,

        outcomes: result.outcomes,

        errorCount: result.errors.length,
        // Read-cache hits/misses accrued by THIS tick. Reports the SWEEP process's
        // caches, not the task consumer's — they are separate deployments.
        readCache: readCacheDelta(cacheMark),
      });
      if (result.errors.length > 0) {
        logger.warn('[mercado-pago] reprocess sweep had per-doc failures', {
          errors: result.errors.slice(0, 10),
        });
      }

      // The deferred lane (payments waiting on a reconnect or a credential fix)
      // is logged on its own line, never summed into the counts above: "is
      // processing healthy" and "how many payments still wait on a human" are
      // different questions, and a sum would hide a growing backlog inside a
      // healthy `processed`. Mirrors the Mercado Livre sweep.
      const deferred = await reprocessDeferredNotifications(getDb());
      logger.info('[mercado-pago] deferred lane sweep', {
        processed: deferred.processed,
        outcomes: deferred.outcomes,
        errorCount: deferred.errors.length,
      });
      if (deferred.errors.length > 0) {
        logger.warn('[mercado-pago] deferred lane sweep had per-doc failures', {
          errors: deferred.errors.slice(0, 10),
        });
      }
    },
  ),
  SEGREDOS_MERCADO_PAGO,
);
