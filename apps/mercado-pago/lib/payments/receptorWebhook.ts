/**
 * The Mercado Pago payment-notification receiver, shared by its TWO surfaces:
 *
 * - the App Hosting route `POST /api/webhooks/mercado-pago` (#531), and
 * - the public Cloud Function `receiveMercadoPagoWebhook`
 *   (`functions/src/receiveWebhook.ts`).
 *
 * Why two: MP signs `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, and
 * Firebase App Hosting's edge removes every inbound header whose name STARTS
 * WITH `x-request-id` before the container sees it. The backend's own Cloud Run
 * URL keeps the header (both proven against production on 2026-12-16), so a
 * signature can verify on plain Cloud Run and never on App Hosting. The function
 * exists so the check can be real; the route stays as the fallback MP can be
 * pointed back at. One implementation, so the two cannot drift.
 *
 * Security: the real anchor is that the task handler RE-FETCHES the payment from
 * the MP API with the account's own token before mutating anything — the body is
 * never trusted (lib/payments/notificacao.ts). The `x-signature` verdict is logged
 * whenever `MERCADO_PAGO_WEBHOOK_SECRET` is set, and rejects (401) only under
 * `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1`.
 *
 * Flow: verify → parse → ENQUEUE the lean payload onto the
 * `processMercadoPagoNotification` queue → ack 200 fast. The happy path writes NO
 * Firestore document. An enqueue failure falls back to persisting the
 * notification as `failed` for the reprocess sweep (never a 5xx: MP may disable
 * the webhook); only a transient failure of THAT persist throws, so the surface
 * answers 5xx and MP redelivers.
 *
 * Transport-free on purpose: it takes a web `Request` and returns the status and
 * body; each surface owns its own response object, Firestore handle, scheduler
 * and logger.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ZodError } from 'zod';

import { checkMpSignature, isMpSignatureEnforced } from '../signatures/hmac';
import type { MpTaskScheduler } from './mpTasks';
import { parseNotificationBody, persistNotificationFailure } from './notificacao';

/** The two calls the receiver makes — `console` and firebase-functions' `logger` both fit. */
export interface WebhookLogger {
  info(message: string, data: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
}

export interface ReceptorWebhookDeps {
  /** Firestore handle — touched ONLY on the enqueue-failure fallback. */
  db: () => Firestore;
  /** Built per notification, inside the enqueue's failure handling. */
  criarScheduler: () => MpTaskScheduler;
  log: WebhookLogger;
}

/** What the surface answers MP: `200 { received: true }` or `401 { error }`. */
export type RespostaWebhook =
  | { status: 200; body: { received: true } }
  | { status: 401; body: { error: string } };

const RECEBIDO: RespostaWebhook = { status: 200, body: { received: true } };

/**
 * Handle one MP notification. Throws ONLY when the enqueue failed AND persisting
 * it for the sweep failed with a transient (non-`ZodError`) error.
 */
export async function receberWebhookMercadoPago(
  req: Request,
  deps: ReceptorWebhookDeps,
): Promise<RespostaWebhook> {
  const raw = await req.text();

  // Signature: checked whenever a webhook secret is configured, but it GATES only
  // when MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1. The logged verdict is the
  // evidence for flipping the flag on.
  const assinatura = checkMpSignature(req);
  if (assinatura.verdict !== 'skip') {
    const enforced = isMpSignatureEnforced();
    const passed = assinatura.verdict === 'ok';
    const detalhe = {
      verdict: assinatura.verdict,
      enforced,
      hasRequestId: assinatura.hasRequestId,
      // Header NAMES only (never values): shows what the platform delivered.
      ...(passed ? {} : { headerNames: [...req.headers.keys()].sort() }),
    };
    if (passed) {
      deps.log.info('[mercado-pago/webhook] signature ok', detalhe);
    } else if (enforced) {
      deps.log.warn(`[mercado-pago/webhook] signature ${assinatura.verdict} — rejected`, detalhe);
      return { status: 401, body: { error: 'assinatura inválida' } };
    } else {
      deps.log.warn(
        `[mercado-pago/webhook] signature ${assinatura.verdict} — accepted (not enforced)`,
        detalhe,
      );
    }
  }

  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof SyntaxError) {
      // Ack 200 (not 4xx) so MP stops retrying — a malformed body won't parse on
      // a retry either. Logged for observability.
      deps.log.warn('[mercado-pago/webhook] ignoring unparseable body');
      return RECEBIDO;
    }
    throw err;
  }

  // Noise (missing payment id / topic) → ack without enqueuing. The semantic
  // drops (sandbox / merchant_order / unknown collector) are decided in the
  // handler, keyed off the enqueued payload.
  const payload = parseNotificationBody(body, new URL(req.url).searchParams);
  if (!payload) return RECEBIDO;

  // Enqueue the lean payload; the queue processes it out-of-band at a bounded
  // rate. No Firestore write on this path.
  try {
    await deps.criarScheduler().enqueue(payload);
    // eslint-disable-next-line delfrance/no-error-as-sole-instanceof -- any enqueue failure is persisted for the sweep; a 5xx makes MP disable the webhook
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    // The enqueue path failed (IAM not granted / transport / disabled). Persist
    // as `failed` so the reprocess sweep drains it — never 5xx here (MP would
    // disable the webhook).
    deps.log.warn('[mercado-pago/webhook] enqueue failed — persisting for the sweep', {
      message: err.message,
    });
    try {
      await persistNotificationFailure(deps.db(), payload, `enqueue falhou: ${err.message}`);
    } catch (persistErr) {
      // A validation error is DETERMINISTIC — a 5xx would make MP redeliver the
      // identical body forever and eventually disable the webhook. Ack 200 and
      // drop it. A transient Firestore error is genuinely retryable → throw, the
      // surface answers 5xx and MP redelivers (which may succeed once Firestore
      // recovers).
      if (persistErr instanceof ZodError) {
        deps.log.warn('[mercado-pago/webhook] dropping unpersistable notification', {
          message: persistErr.message,
        });
        return RECEBIDO;
      }
      throw persistErr;
    }
  }

  return RECEBIDO;
}
