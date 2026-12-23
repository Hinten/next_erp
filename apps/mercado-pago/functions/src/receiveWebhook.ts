import { logger } from 'firebase-functions';
import { onRequest } from 'firebase-functions/v2/https';

import { createMpTaskScheduler } from '../../lib/payments/mpTasks';
import { receberWebhookMercadoPago } from '../../lib/payments/receptorWebhook';
import { paraRequestWeb } from './http';
import { getDb } from './lib/admin';
import { SEGREDOS_WEBHOOK, vincularSegredos } from './secrets';

/**
 * `receiveMercadoPagoWebhook` — the Mercado Pago payment-notification receiver
 * as a PUBLIC gen2 HTTP function, i.e. plain Cloud Run.
 *
 * The channel's ONLY webhook receiver (the Mercado Pago panel points here).
 * Why a function and not an App Hosting route: App Hosting's edge strips every
 * inbound header whose name starts with `x-request-id`, and that is the header
 * MP signs (`id:<data.id>;request-id:<x-request-id>;ts:<ts>;`). A plain Cloud
 * Run URL kept it in the same probe (2026-12-16), so here the signature can
 * actually verify. The logic lives in `receberWebhookMercadoPago` — verdict,
 * parse, enqueue onto `processMercadoPagoNotification`, the
 * persist-for-the-sweep fallback.
 *
 * ⚠️ Enforcement is the `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1` line in this
 * codebase's `.env.deploy.<projectId>` (live in production since 2026-12-17);
 * without it the verdict is report-only. A transient failure of the fallback
 * persist throws, and the runtime answers 500 so MP redelivers.
 *
 * `invoker: 'public'`: MP cannot present a Google identity token. That makes
 * the whole surface unauthenticated, as any provider webhook is — the anchor
 * stays the signature check plus the task's payment refetch with our own token.
 */
export const receiveMercadoPagoWebhook = vincularSegredos(
  onRequest(
    {
      invoker: 'public',
    },
    async (req, res) => {
      if (req.method !== 'POST') {
        res.set('Allow', 'POST').status(405).end();
        return;
      }
      const resposta = await receberWebhookMercadoPago(paraRequestWeb(req), {
        db: getDb,
        criarScheduler: createMpTaskScheduler,
        log: logger,
      });
      res.status(resposta.status).json(resposta.body);
    },
  ),
  SEGREDOS_WEBHOOK,
);
