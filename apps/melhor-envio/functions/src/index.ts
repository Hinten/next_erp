import './options';

import { logger } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { readCacheDelta, readCacheMark } from '@delfrance/data/admin/cache';

import {
  MELHOR_ENVIO_NOTIFICATION_QUEUE,
  reprocessDeferredNotifications,
  reprocessNotifications,
} from '../../lib/freight/notificacao';
import { rastrearEtiquetasPendentes } from '../../lib/freight/rastreioPeriodico';
import { getDb } from './lib/admin';
import * as notificationHandlers from './processNotification';

if (!(MELHOR_ENVIO_NOTIFICATION_QUEUE in notificationHandlers)) {
  throw new Error(
    `[melhor-envio] function-name drift: functions/src/processNotification.ts must export a ` +
      `handler named '${MELHOR_ENVIO_NOTIFICATION_QUEUE}' (the enqueue target). ` +
      `Rename the export and the MELHOR_ENVIO_NOTIFICATION_QUEUE constant together.`,
  );
}

export { processMelhorEnvioNotification } from './processNotification';

/**
 * Reprocess backstop over both lanes. Every ten minutes is a COST choice: a
 * 30-minute tick finds no warm instance and pays a whole cold start (~16 vCPU-s
 * each, measured on production 2026-12-18), while a 10-minute one mostly lands
 * on a warm one. The per-row cadence does not
 * change — a `failed` row is re-driven only once its `processedAt` is an hour
 * old — and ten minutes is above the timeout, so two ticks never overlap (the
 * shared sweep has no claim step).
 */
export const reprocessMelhorEnvioNotifications = onSchedule(
  {
    schedule: 'every 10 minutes',
    timeZone: 'America/Sao_Paulo',
    secrets: ['MELHOR_ENVIO_CLIENT_ID', 'MELHOR_ENVIO_CLIENT_SECRET'],
    timeoutSeconds: 540,
  },
  async () => {
    let cacheMark = readCacheMark();
    const result = await reprocessNotifications(getDb());
    logger.info('[melhor-envio] hot reprocess sweep', {
      processed: result.processed,
      outcomes: result.outcomes,
      errorCount: result.errors.length,
      readCache: readCacheDelta(cacheMark),
    });
    if (result.errors.length > 0) {
      logger.warn('[melhor-envio] hot reprocess sweep had per-doc failures', {
        errors: result.errors.slice(0, 10),
      });
    }

    cacheMark = readCacheMark();
    const deferred = await reprocessDeferredNotifications(getDb());
    logger.info('[melhor-envio] deferred reprocess sweep', {
      processed: deferred.processed,
      outcomes: deferred.outcomes,
      errorCount: deferred.errors.length,
      readCache: readCacheDelta(cacheMark),
    });
    if (deferred.errors.length > 0) {
      logger.warn('[melhor-envio] deferred reprocess sweep had per-doc failures', {
        errors: deferred.errors.slice(0, 10),
      });
    }
  },
);

/**
 * The legacy `rastreioMelhorEnvios` poll: catches up every label whose status
 * change the webhook never delivered (see `lib/freight/rastreioPeriodico.ts`).
 * Its own function, so a slow or failing Melhor Envio tracking call never
 * starves the notification sweep above.
 */
export const rastrearEtiquetasMelhorEnvio = onSchedule(
  {
    schedule: 'every 30 minutes',
    timeZone: 'America/Sao_Paulo',
    secrets: ['MELHOR_ENVIO_CLIENT_ID', 'MELHOR_ENVIO_CLIENT_SECRET'],
    timeoutSeconds: 540,
    // Two overlapping ticks would only race each other's preconditions.
    maxInstances: 1,
  },
  async () => {
    const cacheMark = readCacheMark();
    const result = await rastrearEtiquetasPendentes(getDb());
    logger.info('[melhor-envio] tracking poll', {
      candidatos: result.candidatos,
      consultados: result.consultados,
      limiteAtingido: result.limiteAtingido,
      contagem: result.contagem,
      aplicados: result.aplicados,
      readCache: readCacheDelta(cacheMark),
    });
    if (result.falhas.length > 0 || result.limiteAtingido) {
      logger.warn('[melhor-envio] tracking poll needs attention', {
        falhas: result.falhas.slice(0, 10),
        limiteAtingido: result.limiteAtingido,
      });
    }
  },
);
