import { logger } from 'firebase-functions';
import { onRequest, type Request as FunctionsRequest } from 'firebase-functions/v2/https';

import { createMpTaskScheduler } from '../../lib/payments/mpTasks';
import { receberWebhookMercadoPago } from '../../lib/payments/receptorWebhook';
import { getDb } from './lib/admin';

/**
 * The Secret Manager secret this function binds, under exactly this UPPER_SNAKE
 * name: a functions secret binds the secret of the same name as its env var, so
 * the App Hosting backend's `mercado-pago-webhook-secret` does NOT count. Same
 * value, two secrets — a reset in the Mercado Pago panel updates both.
 */
export const SEGREDO_WEBHOOK = 'MERCADO_PAGO_WEBHOOK_SECRET';

/** Base for the request URL; only its path and query are ever read. */
const BASE_URL = 'https://receive-mercado-pago-webhook.invalid';

/**
 * Rebuild the web `Request` the shared receiver reads from the Express request
 * the Functions runtime hands us: every header as delivered (repeated ones
 * appended, not collapsed), the original path + query (MP puts `data.id` in the
 * query, and it is part of the signed manifest), and the RAW body bytes — never
 * the runtime's parsed `req.body`, so nothing re-serialised reaches the receiver.
 */
export function paraRequestWeb(
  req: Pick<FunctionsRequest, 'method' | 'originalUrl' | 'url' | 'headers' | 'rawBody'>,
): Request {
  const headers = new Headers();
  for (const [nome, valor] of Object.entries(req.headers)) {
    if (valor === undefined) continue;
    for (const v of Array.isArray(valor) ? valor : [valor]) headers.append(nome, v);
  }
  // The runtime leaves `rawBody` unset on a body-less request, whatever its type says.
  const corpo: Buffer | undefined = req.rawBody;
  const temCorpo =
    req.method !== 'GET' && req.method !== 'HEAD' && corpo !== undefined && corpo.length > 0;
  return new Request(new URL(req.originalUrl || req.url, BASE_URL), {
    method: req.method,
    headers,
    body: temCorpo ? new Uint8Array(corpo) : undefined,
  });
}

/**
 * `receiveMercadoPagoWebhook` — the Mercado Pago payment-notification receiver
 * as a PUBLIC gen2 HTTP function, i.e. plain Cloud Run.
 *
 * Why it exists beside the App Hosting route: App Hosting's edge strips every
 * inbound header whose name starts with `x-request-id`, and that is the header
 * MP signs (`id:<data.id>;request-id:<x-request-id>;ts:<ts>;`). The backend's own
 * Cloud Run URL kept it in the same probe (2026-12-16), so here the signature
 * can actually verify. The logic is the route's, shared through
 * `receberWebhookMercadoPago` — verdict, parse, enqueue onto
 * `processMercadoPagoNotification`, the persist-for-the-sweep fallback.
 *
 * ⚠️ Report-only until `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1` lands in this
 * codebase's `.env.deploy.<projectId>` — do that only after real traffic here
 * logs `signature ok`. A transient failure of the fallback persist throws, and
 * the runtime answers 500 so MP redelivers.
 *
 * `invoker: 'public'`: MP cannot present a Google identity token. That makes
 * the whole surface unauthenticated, which is exactly what the route already is
 * — the anchor stays the task's payment refetch with our own token.
 */
export const receiveMercadoPagoWebhook = onRequest(
  {
    invoker: 'public',
    secrets: [SEGREDO_WEBHOOK],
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
);
