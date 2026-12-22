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
 * Unsigned feed (2026-12-17): since enforcement went on, MP's own sender
 * (`go-loco/restful`) also posts `{ resource, topic }` bodies with no
 * `x-signature` and no `x-request-id` — the legacy feed shape, whose source the
 * panel does not show. `formatoNotificacao` classifies the body BEFORE the
 * signature verdict, and a `feed` body is acked 200 and NEVER enqueued (enforced
 * or not): a 401 loop risks MP disabling the webhook, and the ack grants nothing.
 * One `[mercado-pago/webhook] feed` line identifies it — the topic whitelisted and
 * the resource reduced to its path shape, never an id.
 *
 * Flow: classify → verify → parse → ENQUEUE the lean payload onto the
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
 * The body's shape, decided from the body ALONE (never the query, never a header):
 *
 * - `webhook` — what `parseNotificationBody` accepts from the body: `type`/`topic`
 *   plus `data.id`. Wins over `feed`, so a body carrying `resource` AND `data.id`
 *   is a `webhook` and still meets the signature gate;
 * - `feed` — `resource` and `topic` (non-empty strings) with NO `data` key;
 * - `desconhecido` — anything else, including a non-object.
 *
 * Only `feed` changes the flow; `webhook` and `desconhecido` take the same path.
 */
export type FormatoNotificacao = 'webhook' | 'feed' | 'desconhecido';

export function formatoNotificacao(raw: unknown): FormatoNotificacao {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return 'desconhecido';
  // Same parser the enqueue path uses, with an EMPTY query: the classification is
  // of the body, so a `?data.id=` cannot turn a feed body into a webhook.
  if (parseNotificationBody(raw, new URLSearchParams()) !== null) return 'webhook';
  const o = raw as Record<string, unknown>;
  const ehTexto = (v: unknown) => typeof v === 'string' && v.length > 0;
  if (ehTexto(o.resource) && ehTexto(o.topic) && !('data' in o)) return 'feed';
  return 'desconhecido';
}

/** The feed topics logged verbatim; any other value is logged as `outro`. */
const TOPICOS_FEED = new Set(['payment', 'merchant_order', 'chargebacks']);

/** `topic` reduced to the whitelist — the body is unauthenticated input. */
export function topicoFeed(topic: unknown): string {
  return typeof topic === 'string' && TOPICOS_FEED.has(topic) ? topic : 'outro';
}

/** A segment kept as-is: a plain lowercase word, or an API version (`v1`). */
const SEGMENTO_LITERAL = /^(?:[a-z][a-z_-]{0,39}|v\d{1,2})$/;
const MAX_SEGMENTOS = 8;

/**
 * The PATH SHAPE of a feed `resource` — `https://api.mercadopago.com/v1/payments/123`
 * → `/v1/payments/:id`. Scheme, host, query and fragment are dropped; every
 * segment that is not a plain word or a version becomes `:id`, so no id (numeric,
 * alphanumeric or UUID) ever reaches the log. Bounded to {@link MAX_SEGMENTOS}.
 */
export function formaDoRecurso(resource: string): string {
  const caminho = resource.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/, 1)[0]!;
  const segmentos = caminho.split('/').filter((s) => s.length > 0);
  const forma = segmentos
    .slice(0, MAX_SEGMENTOS)
    .map((s) => (SEGMENTO_LITERAL.test(s) ? s : ':id'));
  if (segmentos.length > MAX_SEGMENTOS) forma.push('…');
  return `/${forma.join('/')}`;
}

/** The raw body as JSON, or `unparseable` — narrowed to `SyntaxError` only. */
function lerJson(raw: string): { ok: true; valor: unknown } | { ok: false } {
  try {
    return { ok: true, valor: raw ? JSON.parse(raw) : {} };
  } catch (err) {
    if (err instanceof SyntaxError) return { ok: false };
    throw err;
  }
}

/**
 * Handle one MP notification. Throws ONLY when the enqueue failed AND persisting
 * it for the sweep failed with a transient (non-`ZodError`) error.
 */
export async function receberWebhookMercadoPago(
  req: Request,
  deps: ReceptorWebhookDeps,
): Promise<RespostaWebhook> {
  const raw = await req.text();
  const corpo = lerJson(raw);

  // The unsigned feed: ack before the signature verdict, never enqueue. Logged
  // as ONE line that names the shape and never the id.
  if (corpo.ok && formatoNotificacao(corpo.valor) === 'feed') {
    const feed = corpo.valor as { resource: string; topic: string };
    deps.log.info('[mercado-pago/webhook] feed', {
      formato: 'feed',
      topic: topicoFeed(feed.topic),
      resource: formaDoRecurso(feed.resource),
    });
    return RECEBIDO;
  }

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

  if (!corpo.ok) {
    // Ack 200 (not 4xx) so MP stops retrying — a malformed body won't parse on
    // a retry either. Logged for observability.
    deps.log.warn('[mercado-pago/webhook] ignoring unparseable body');
    return RECEBIDO;
  }

  // Noise (missing payment id / topic) → ack without enqueuing. The semantic
  // drops (sandbox / merchant_order / unknown collector) are decided in the
  // handler, keyed off the enqueued payload.
  const payload = parseNotificationBody(corpo.valor, new URL(req.url).searchParams);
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
