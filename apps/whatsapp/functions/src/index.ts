// Import side-effect first: registers global function options (region) before
// any trigger is defined. See options.ts.
import './options';

import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions/v2';

import {
  WHATSAPP_NOTIFICATION_QUEUE,
  reprocessNotifications,
} from '../../lib/whatsapp/notificacao';
import { sweepStaleOutbound } from '../../lib/whatsapp/outbound';
import { TURNO_IA_QUEUE } from '../../lib/ia/fila';
import { avisarEsperaIa } from '../../lib/ia/avisar';
import { varrerTurnosIa } from '../../lib/ia/varrer';
import { readCacheDelta, readCacheMark } from '@delfrance/data/admin/cache';
import { getDb } from './lib/admin';
import * as notificationHandlers from './processNotification';
import * as turnoIaHandlers from './processarTurnoIa';

/**
 * WhatsApp Cloud API Cloud Functions (gen2), codebase `whatsapp`. Deployed as a
 * deploy-artifact sub-build of `@delfrance/whatsapp-app` (see
 * scripts/prepare-deploy.mjs + firebase.whatsapp.deploy.json).
 *
 * #527 wires the resilient inbound notification pipeline as a **Cloud Tasks
 * queue** (`processWhatsappNotification`, ./processNotification) + an
 * `onSchedule` reprocess sweep. Mirrors apps/mercado-pago/functions, adapted
 * payments → whatsapp.
 *
 * #529 adds the OUTBOUND send path: `sendOutbound` (`./sendOutbound`, an
 * `onDocumentCreated` on `chat/{conversaId}/mensagem/{mensagemId}`) transmits
 * operator/auto-reply messages via the Cloud API, plus `reprocessStaleOutbound`
 * (`onSchedule`) as the stuck-`salva` backstop. Both delegate to the pure
 * disposition in `lib/whatsapp/outbound.ts`.
 */

// Rename-safety: the DEPLOYED function name is the export KEY of the handler
// below, and the receiver enqueues against `WHATSAPP_NOTIFICATION_QUEUE`.
// ESM export names must be static literals (you can't compute an `export const`
// name), so instead of deriving one from the other we assert — at module load,
// i.e. during Firebase's deploy codebase-analysis — that they never drifted. A
// rename that updates only one side fails the deploy loudly here instead of
// silently enqueuing onto a queue that doesn't exist.
if (!(WHATSAPP_NOTIFICATION_QUEUE in notificationHandlers)) {
  throw new Error(
    `[whatsapp] function-name drift: functions/src/processNotification.ts must export a ` +
      `handler named '${WHATSAPP_NOTIFICATION_QUEUE}' (the enqueue target). ` +
      `Rename the export and the WHATSAPP_NOTIFICATION_QUEUE constant together.`,
  );
}

if (!(TURNO_IA_QUEUE in turnoIaHandlers)) {
  throw new Error(
    `[whatsapp] function-name drift: functions/src/processarTurnoIa.ts must export a handler ` +
      `named '${TURNO_IA_QUEUE}' (the enqueue target). Rename the export and the ` +
      `TURNO_IA_QUEUE constant together.`,
  );
}

/** One turn of the AI attendant (ADR 0017). */
export { processarTurnoIa } from './processarTurnoIa';

/** The queue-based notification processor (rate-limited, retry-with-backoff). */
export { processWhatsappNotification } from './processNotification';

/**
 * The outbound send trigger (#529) — an `onDocumentCreated` bound to the
 * `chat/{conversaId}/mensagem/{mensagemId}` path. (The drift assert above guards
 * only the enqueue-target QUEUE name; this trigger is bound by Eventarc to a
 * document path, not a queue string, so it needs none.)
 */
export { sendOutbound } from './sendOutbound';

/**
 * Reprocess backstop: re-drives persisted `failed` notifications older than 1h
 * (the queued task exhausted its retries, or a not-yet-linked account has since
 * connected). Runs each inline, per-doc isolated, deduped by `messageId`,
 * bounded — success deletes the doc, a persistent failure parks it at the cap.
 * Mirrors apps/mercado-pago's `reprocessMercadoPagoNotifications`.
 *
 * Every ten minutes is a COST choice: a 30-minute tick finds no warm instance and
 * pays a whole cold start (~16 vCPU-s each, measured on production 2026-12-18),
 * while a 10-minute one mostly lands on a warm one. The per-row cadence does not
 * change — a `failed` row is re-driven only once its `processedAt` is an hour
 * old — and ten minutes is above the timeout, so two ticks never overlap (the
 * shared sweep has no claim step).
 */
export const reprocessWhatsappNotifications = onSchedule(
  { schedule: 'every 10 minutes', timeZone: 'America/Sao_Paulo' },
  async () => {
    const cacheMark = readCacheMark();
    const result = await reprocessNotifications(getDb());
    logger.info('[whatsapp] reprocess sweep', {
      processed: result.processed,
      outcomes: result.outcomes,
      errorCount: result.errors.length,
      // Read-cache hits/misses accrued by THIS tick. Reports the SWEEP process's
      // caches, not the task consumer's — they are separate deployments.
      readCache: readCacheDelta(cacheMark),
    });
    if (result.errors.length > 0) {
      logger.warn('[whatsapp] reprocess sweep had per-doc failures', {
        errors: result.errors.slice(0, 10),
      });
    }
  },
);

/**
 * Outbound send backstop (#529): re-drives outbound mensagens stuck in `salva`
 * older than 10 min — a `sendOutbound` trigger that never fired, threw before
 * patching, or lost its ack. Collection-group query over `mensagem`
 * (`estadoEnvio == salva AND timestamp < cutoff`), each re-run through the pure
 * disposition (non-WhatsApp conversas drop on the fast-path). Bounded + per-doc
 * isolated. Faster than the 15-min cadence would suggest since Eventarc's own
 * `retry: true` handles most transient failures first; this catches the rest.
 */
export const reprocessStaleOutbound = onSchedule(
  { schedule: 'every 15 minutes', timeZone: 'America/Sao_Paulo' },
  async () => {
    const cacheMark = readCacheMark();
    const result = await sweepStaleOutbound(getDb());
    logger.info('[whatsapp] reprocessStaleOutbound sweep', {
      processed: result.processed,
      outcomes: result.outcomes,
      errorCount: result.errors.length,
      // Read-cache hits/misses accrued by THIS tick. Reports the SWEEP process's
      // caches, not the task consumer's — they are separate deployments.
      readCache: readCacheDelta(cacheMark),
    });
    if (result.errors.length > 0) {
      logger.warn('[whatsapp] reprocessStaleOutbound had per-doc failures', {
        errors: result.errors.slice(0, 10),
      });
    }
  },
);

/**
 * AI attendant backstop: a customer message whose turn never finished goes to a person, and
 * a chat that waits too long for one rings the bell. With the AI off every query is empty,
 * so a tick costs a few small indexed reads.
 */
export const varrerAtendimentoIa = onSchedule(
  { schedule: 'every 5 minutes', timeZone: 'America/Sao_Paulo' },
  async () => {
    const { vistas, transferidas, erros } = await varrerTurnosIa(getDb());
    const avisos = await avisarEsperaIa(getDb());
    erros.push(...avisos.erros);
    const { criados, resolvidos } = avisos;
    if (vistas + criados + resolvidos > 0)
      logger.info('[whatsapp] varrerAtendimentoIa', { vistas, transferidas, criados, resolvidos });
    if (erros.length > 0)
      logger.warn('[whatsapp] varrerAtendimentoIa had per-doc failures', {
        erros: erros.slice(0, 10),
      });
  },
);
