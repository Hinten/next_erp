/**
 * Mercado Pago webhook ingestion core (#531) — the queue-based resilient
 * pipeline shared by the receiver route, the `onTaskDispatched` task handler,
 * and the `onSchedule` reprocess sweep. Mirrors
 * `apps/mercado-livre/lib/marketplace/notificacoes/notificacao.ts`, adapted marketplace →
 * payments.
 *
 * Flow (see the receiver route + the future functions/DEPLOY.md):
 *   1. the receiver validates the raw MP POST (`parseNotificationBody`) and
 *      ENQUEUES the lean payload onto the Cloud Tasks queue — acking 200 fast
 *      WITHOUT writing Firestore on the happy path;
 *   2. `handleNotificationTask` (the queued task) resolves the owning
 *      `metodo_pgto` account by MP collector `user_id`, RE-FETCHES the full
 *      payment from the MP API (the webhook body is never trusted — #531), maps
 *      it to a `Pagamento` and reconciles the pedido estado;
 *   3. a document is persisted to `notificacoesMercadoPago` ONLY when the
 *      notification can't be processed (retries exhausted / no linked account /
 *      pedido not found / missing external_reference);
 *   4. `reprocessNotifications` (the sweep) re-drives persisted `failed` docs and
 *      deletes them on success; `reprocessDeferredNotifications` does the same,
 *      once a day, for `deferred` ones.
 *
 * Disposition (`handleNotificationTask`):
 *  - `done`     — the payment was fetched, mapped and reconciled: NOTHING is
 *                 persisted (the cost win);
 *  - transient  — a transient infra failure (Firestore / MP API / network) THROWS
 *                 so the queue retries with backoff; on the FINAL attempt it
 *                 persists `failed` (so the sweep re-drives it) instead of throwing;
 *  - `failed`   — a deterministic failure worth a few hourly retries: an
 *                 ambiguous collector (two `metodo_pgto` claim it, or a v1 IPN
 *                 with several connected accounts), the refetched payment's
 *                 `collector_id` disagreeing with the resolved account, a `404`
 *                 on the payment refetch, a pedido that doesn't exist yet, or a
 *                 payment with no `external_reference`. Persisted immediately; the
 *                 hourly sweep re-drives it up to `MAX_TENTATIVAS`, then parks;
 *  - `deferred` — a precondition only a HUMAN can clear: no connected account
 *                 owns the collector yet, a dead OAuth grant (reauth required), or
 *                 the app's OAuth credentials missing from the functions env.
 *                 Persisted to the DAILY lane (`reprocessDeferredNotifications`)
 *                 for `MAX_TENTATIVAS_DEFERRED` days. These used to be `failed`,
 *                 which parked them ~6 h in — so a reconnect or a secret fix the
 *                 next morning could never reconcile the payment (#808's class;
 *                 2026-12-16 parked a real payment's notifications that way);
 *  - `dropped`  — silently acked, never processed or persisted: a sandbox
 *                 (`live_mode === false`) event, a non-payment topic
 *                 (`merchant_order`), or a malformed task payload (a coding/enqueue
 *                 bug — logged, no persist, no retry).
 *
 * Payment links (#367): after the reconcile, a payment that came in through one of
 * our links (`pagamento.linkPagamentoId`) may have used up its quota, in which case
 * the link is CLOSED — its Mercado Pago preference is expired so nobody can pay it
 * again. Mercado Pago has no native "max uses", so the close is ours. It runs here
 * (not inside the reconcile) because it calls the Mercado Pago API; the reconcile
 * hands back the count it derived from its own reads. A transient failure of the
 * close THROWS like any other transient failure: the queue retries, the reconcile
 * stale-skips the redelivery but still returns the count, and the close is
 * re-attempted — so a close that crashed is finished by the redelivery.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { nowMillis } from '@delfrance/core/datetime';
import { TIPO_INTEGRACAO_PGTO, nowMicros, type EstadoPedido } from '@delfrance/schemas';
import {
  metodoPagamentoCollection,
  notificacaoMercadoPagoCollection,
} from '@delfrance/data/admin/collections';
import { PedidoReconcileNotFoundError, reconcilePedidoFromPagamento } from '@delfrance/data/admin';
import {
  asInt,
  asMillis,
  defineNotificationPipeline,
  MAX_TENTATIVAS,
  MAX_TENTATIVAS_DEFERRED,
  type NotificationDisposition,
  type ReprocessOptions,
  type ReprocessResult,
  TASK_MAX_ATTEMPTS,
} from '@delfrance/data/admin/notifications';
import {
  MercadoPagoHttpError,
  MercadoPagoReauthRequiredError,
  createMercadoPagoApi,
  mpPaymentToPagamento,
  type MpPayment,
} from '@delfrance/integrations-mercado-pago';

import { encerrarLinkSeCompleto } from './links/encerrarLink';
import { MercadoPagoConfigError, loadMercadoPagoContext } from './mercadoPago';
import { type MetodoResolution, readMetodoByCollector } from './metodoCache';

/**
 * The deployed `onTaskDispatched` function name — which is ALSO its
 * auto-provisioned Cloud Tasks queue name. Single source of truth, shared by the
 * producer (`mpTasks.ts` builds the region-qualified queue path from it) and the
 * consumer (the nested `functions/` codebase — the `export const` there MUST be
 * named exactly this). Lives in this neutral shared module because the app
 * cannot import the functions-trigger file (that would pull the Functions SDK
 * into the Next bundle). Rename in BOTH places.
 */
export const MERCADO_PAGO_NOTIFICATION_QUEUE = 'processMercadoPagoNotification';

// The retry caps and the reprocess window are the SHARED pipeline's — re-exported
// here so this module stays the one import site for the channel's callers.
export { MAX_TENTATIVAS, MAX_TENTATIVAS_DEFERRED, TASK_MAX_ATTEMPTS };
export type { ReprocessOptions, ReprocessResult };

/**
 * The single MP topic the pipeline processes end-to-end. Everything else
 * (`merchant_order`, plan/subscription events, …) is dropped: the payment
 * refetch + reconcile only makes sense for a `payment` event.
 */
export const PAYMENT_TOPIC = 'payment';

/** True when the topic denotes a payment event (MP `type` or legacy `topic`). */
export function isPaymentTopic(topic: string): boolean {
  return topic === PAYMENT_TOPIC;
}

/**
 * The lean MP-wire payload the receiver enqueues onto the task queue and the
 * task handler re-validates (belt-and-suspenders across the wire boundary).
 * Tolerant (`passthrough`, nullable). `dateCreated` is already normalized to
 * epoch millis (or null) by `asMillis` before enqueue, so a persisted failure
 * doc can never be rejected on it.
 */
export const mpNotificationTaskSchema = z
  .object({
    id: z.string().nullable().default(null),
    paymentId: z.string().min(1),
    topic: z.string().min(1),
    collectorUserId: z.number().int().nullable().default(null),
    liveMode: z.boolean().nullable().default(null),
    dateCreated: z.number().nullable().default(null),
  })
  .passthrough();
export type MpNotificationPayload = z.infer<typeof mpNotificationTaskSchema>;

function asString(v: unknown): string | null {
  if (typeof v === 'string') return v.length > 0 ? v : null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}
function asBool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}
// `asInt` (MP's `user_id`, and the refetched `collector_id` below) and
// `asMillis` (MP's `date_created`, ISO-8601 or epoch millis) are the shared
// receiver coercers from `@delfrance/data/admin/notifications` — normalized at
// the source so a persisted failure doc can never be rejected by the strict
// write validator. (Informational only; the sweep gates on the local
// `processedAt`.) `asInt` used to be a private copy here; #810 collapsed it,
// because the ML channel's separate copy had silently drifted strict.

/**
 * Normalize a raw MP POST body (+ its query string) into the lean task payload.
 * Returns null for noise the receiver can ack without enqueuing: a non-object
 * body, or one with no resolvable payment id / topic.
 *
 * Handles both MP notification shapes:
 *  - **v2 (JSON Webhooks)**: `{ type:'payment', data:{ id }, user_id, live_mode }`
 *    — the payment id is `data.id`, the topic is `type`, the notification id is
 *    the top-level `id`.
 *  - **v1 (IPN)**: `?topic=payment&id=…` in the query string, with the JSON body
 *    carrying only `topic` — the payment id and topic come from the query.
 *
 * The values are never trusted (the handler re-fetches the payment from the MP
 * API); this only surfaces the routing fields.
 */
export function parseNotificationBody(
  raw: unknown,
  query: URLSearchParams,
): MpNotificationPayload | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const data = o.data && typeof o.data === 'object' ? (o.data as Record<string, unknown>) : null;

  // Topic: v2 `type`, else legacy `topic`, else the `?topic=`/`?type=` query.
  const topic =
    asString(o.type) ??
    asString(o.topic) ??
    asString(query.get('topic')) ??
    asString(query.get('type'));

  // Payment id: v2 `data.id`, else the `?data.id=`/`?id=` query. NOTE the
  // top-level body `id` is the NOTIFICATION id (v2), not the payment id.
  const paymentId =
    asString(data?.id) ?? asString(query.get('data.id')) ?? asString(query.get('id'));

  if (!topic || !paymentId) return null;

  // Notification id (doc key hint): the top-level body `id`; null ⇒ auto-id.
  const id = asString(o.id);

  return {
    id,
    paymentId,
    topic,
    collectorUserId: asInt(o.user_id),
    liveMode: asBool(o.live_mode),
    dateCreated: asMillis(o.date_created),
  };
}

/**
 * v1 IPN fallback scan cap. The legacy IPN form (`?topic=payment&id=…`) carries
 * NO `user_id`, so we page the (tiny — realistically one MP account per tenant)
 * `metodo_pgto` collection and pick the single connected account. Kept small.
 */
const V1_CONNECTED_SCAN_LIMIT = 10;

/**
 * Read a `metodo_pgto` doc's denormalized collector `user_id` from raw doc data
 * (null when the account isn't OAuth-connected yet).
 */
function readMetodoUserId(data: unknown): number | null {
  if (data != null && typeof data === 'object') {
    const v = (data as Record<string, unknown>).user_id;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * Outcome of resolving the owning `metodo_pgto` account for a notification.
 * Declared in `metodoCache.ts` (the cache stores it) and re-exported here, where
 * every consumer already looks for it.
 */
export type { MetodoResolution };

/**
 * Resolve the owning `metodo_pgto` account for an inbound notification. Two
 * strategies, keyed on whether MP told us the collector:
 *
 *  - **collector known** (v2 JSON webhook `user_id`): an equality query over the
 *    denormalized `user_id` field (tipo == mercadoPago), `limit(2)` so a
 *    duplicated denorm (two accounts claiming the same collector) is detectable.
 *    Exactly one → resolved. Zero (no account maps to the collector *yet*) or
 *    more than one (ambiguous denorm) → `failed` PARK — NOT a silent drop: the
 *    account may connect later and the sweep re-drives.
 *  - **collector unknown** (v1 IPN, which carries no `user_id`): fall back to the
 *    single connected MP account. Firestore can't express `user_id != null` in
 *    one handle query, so page the tiny collection (tipo == mercadoPago,
 *    `limit`) and filter the connected accounts in memory. Exactly one connected
 *    account → resolved candidate. Zero or more than one → `failed` PARK (nothing
 *    to attach to yet, or too ambiguous to guess).
 *
 * The resolved `userId` feeds the caller's post-refetch collector safety net
 * (never reconcile a payment whose real `collector_id` differs). A transient
 * Firestore failure here propagates (throws) so the caller treats it as retryable.
 */
export function resolveMetodoByCollector(
  db: Firestore,
  collectorUserId: number | null,
): Promise<MetodoResolution> {
  // `collectorUserId` is the only variable predicate — `tipo == mercadoPago` is
  // constant on both branches and the v1 cap is a module constant — so it alone
  // keys the entry. A `failed` outcome is never cached (see `metodoCache.ts`),
  // so both reason strings below stay exact on every call.
  return readMetodoByCollector(collectorUserId, () => queryMetodoByCollector(db, collectorUserId));
}

async function queryMetodoByCollector(
  db: Firestore,
  collectorUserId: number | null,
): Promise<MetodoResolution> {
  if (collectorUserId != null) {
    const snap = await metodoPagamentoCollection
      .ref(db, {})
      .where('tipo', '==', TIPO_INTEGRACAO_PGTO.mercadoPago)
      .where('user_id', '==', collectorUserId)
      .limit(2)
      .get();
    if (snap.docs.length === 1) {
      const doc = snap.docs[0]!;
      return { kind: 'resolved', metodoId: doc.id, userId: readMetodoUserId(doc.data()) };
    }
    if (snap.docs.length > 1) {
      return {
        kind: 'failed',
        reason: `collector ${collectorUserId} resolve para mais de uma conta metodo_pgto`,
        motivo: 'ambigua',
      };
    }
    return {
      kind: 'failed',
      reason: `collector ${collectorUserId} não mapeia nenhuma conta metodo_pgto conectada`,
      motivo: 'sem-conta',
    };
  }

  // v1 IPN — no `user_id`. Guess the single connected MP account.
  const snap = await metodoPagamentoCollection
    .ref(db, {})
    .where('tipo', '==', TIPO_INTEGRACAO_PGTO.mercadoPago)
    .limit(V1_CONNECTED_SCAN_LIMIT)
    .get();
  const connected = snap.docs.filter((d) => readMetodoUserId(d.data()) != null);
  if (connected.length === 1) {
    const doc = connected[0]!;
    return { kind: 'resolved', metodoId: doc.id, userId: readMetodoUserId(doc.data()) };
  }
  return connected.length === 0
    ? {
        kind: 'failed',
        reason: 'IPN v1 sem user_id e nenhuma conta Mercado Pago conectada',
        motivo: 'sem-conta',
      }
    : {
        kind: 'failed',
        reason: 'IPN v1 sem user_id e múltiplas contas Mercado Pago conectadas (ambíguo)',
        motivo: 'ambigua',
      };
}

/**
 * The MP-API seam the pipeline calls to VERIFY a notification by re-fetching the
 * full payment (never trusting the webhook body — #531). Injectable so the unit
 * tests pass a fake; the real one is {@link fetchPaymentViaContext}.
 */
export type PaymentFetcher = (
  db: Firestore,
  metodoId: string,
  paymentId: string,
) => Promise<MpPayment>;

/** Reconcile seam — the transactional pedido-estado writer (injectable for tests). */
export type PedidoReconciler = typeof reconcilePedidoFromPagamento;

/**
 * Payment-link auto-close seam (#367): expires the link's preference and marks it
 * `concluido` once its quota of approved payments is reached. Injectable so the
 * unit tests pass a fake; the real one is {@link encerrarLinkSeCompleto}.
 */
export type LinkCloser = typeof encerrarLinkSeCompleto;

export interface ProcessDeps {
  fetchPayment: PaymentFetcher;
  reconcile: PedidoReconciler;
  /**
   * Optional: absent means the real {@link encerrarLinkSeCompleto}, so a caller
   * that predates payment links (and every existing fake) keeps compiling. Tests
   * that must observe or fail the close pass their own.
   */
  encerrarLink?: LinkCloser;
}

/**
 * Real payment fetcher: load the account context, resolve a live access token
 * (refreshing on expiry) and GET the payment from the MP API. Throws on a dead
 * grant / network / HTTP failure — all transient from the pipeline's view.
 */
export const fetchPaymentViaContext: PaymentFetcher = async (db, metodoId, paymentId) => {
  const ctx = await loadMercadoPagoContext(db, metodoId);
  const accessToken = await ctx.resolveAccessToken();
  const api = createMercadoPagoApi({ getAccessToken: async () => accessToken });
  return api.getPayment(paymentId);
};

export const defaultProcessDeps: ProcessDeps = {
  fetchPayment: fetchPaymentViaContext,
  reconcile: reconcilePedidoFromPagamento,
  encerrarLink: encerrarLinkSeCompleto,
};

/**
 * What the pedido reconcile ACTUALLY did — the log-facing answer to "did work
 * happen", collapsed from `reconcilePedidoFromPagamento`'s
 * `{ transition, skippedStale }`.
 *
 * The collapse is lossless: `pedidoReconcile.ts` returns
 * `{ transition: null, skippedStale: true }` WITHOUT writing on the
 * update-if-newer guard, and `{ transition, skippedStale: false }` otherwise —
 * so `skippedStale` implies `transition === null` and the three cases never
 * overlap.
 *
 * ⚠️ Typed as the narrow union, not `string`, ON PURPOSE — `TaskResult.detail`
 * widens it for the log and that is the right shape there, but the widening also
 * means renaming or dropping a member would compile everywhere in silence.
 * Narrowing the PRODUCER makes the next such change a typecheck error here.
 * Mirrors `HandlerOutcome` in the Mercado Livre channel.
 *
 * (The reconcile's third field, `aprovadosDoLink`, is NOT part of this collapse:
 * it is an input to the payment-link close below, not something the log reports.)
 */
export type ReconcileOutcome = EstadoPedido | 'stale-ignorado' | 'sem-transicao';

/**
 * What the payment-link close did, for the log (#367): `encerrado` (quota reached,
 * preference expired), `aberto` (quota not reached yet), `ja-terminal` (already
 * closed / cancelled / a legacy link), `inexistente` (the link doc is gone) or
 * `erro-mp` (Mercado Pago refused the expiry — the link was still marked). Derived
 * from the closer's own return type so a new member cannot go unlogged.
 */
export type LinkEncerramento = Awaited<ReturnType<LinkCloser>>;

/**
 * Why a delivery was acked without processing. Low-cardinality on purpose — a
 * `drop` persists NOTHING in either phase, so this log line is the only record
 * the delivery ever arrived, and the free-text `reason` beside it is not
 * filterable.
 *
 * `sandbox-refetch` is kept apart from `sandbox` deliberately: it means the
 * webhook body claimed live and only the authoritative refetch disagreed, so an
 * MP API call was already spent.
 */
export type DropOutcome =
  | 'sandbox'
  | 'sandbox-refetch'
  | 'topico-nao-suportado'
  | 'pagamento-id-invalido';

/**
 * A Mercado Pago payment id: digits only. Every id MP issues is a number; the
 * webhook body merely carries it as text.
 *
 * ⚠️ Checked on the payload about to be PROCESSED, not in
 * `mpNotificationTaskSchema`: that schema also reads back the failure docs the
 * sweep re-drives, and tightening it would turn a stored row into a parse
 * failure instead of a drop.
 */
const PAYMENT_ID = /^\d{1,20}$/;

/** Deterministic result of processing one payload (transient failures THROW). */
export type ProcessOutcome =
  | {
      kind: 'reconciled';
      metodoId: string;
      pedidoId: string;
      /**
       * ⚠️ `reconciled` is a DISPOSITION, not an assertion that work happened: a
       * stale redelivery that wrote nothing and a payment that moved the pedido
       * to `pago` both resolve to it. Without this field they are
       * indistinguishable in the logs, which is exactly how a Mercado Livre
       * listing status silently failed to update for a full day during the first
       * live run (#1087).
       *
       * This REPLACES the `{ transition, skippedStale }` pair the reconcile
       * returns — the collapse is lossless (see {@link ReconcileOutcome}), and
       * carrying both would only invite the next reader to log the pair instead.
       */
      detail: ReconcileOutcome;
      /**
       * Present only when the payment came in through one of our payment links and
       * the close ran: what it did. Absent for every other payment, so a plain
       * card payment logs exactly as before.
       */
      linkEncerramento?: LinkEncerramento;
    }
  // ack, never persist. `metodoId` only on the post-refetch drop — the two
  // pre-refetch ones fire before any account is resolved.
  | { kind: 'dropped'; reason: string; detail: DropOutcome; metodoId?: string }
  // `metodoId` rides along on every park that resolved an account before failing
  // — it is the single most useful field for an operator triaging a parked
  // notification, and it was being dropped on the floor while already in hand.
  //
  // ⚠️ No `detail` here, and that asymmetry is the rule rather than an omission:
  // a `fail` WRITES a Firestore document carrying the whole `reason` as `erro`,
  // so the record already exists. `done` and `dropped` persist nothing, which is
  // why only those two need a filterable token in the log.
  | { kind: 'failed'; reason: string; metodoId?: string } // persist as `failed`, sweep re-drives
  // A precondition only a HUMAN can clear: connect or reconnect the conta, or
  // restore the app's OAuth credentials in the functions env. Persisted as
  // `deferred` — the daily lane, re-driven for a week — never the hourly one,
  // which parks after ~5 h and would lose a payment the next morning's fix could
  // still reconcile (#808 on Mercado Livre; seen here on 2026-12-16). No
  // `detail`, for the reason `failed` has none: the document is the record.
  | { kind: 'deferred'; reason: string; metodoId?: string };

/**
 * Process one notification payload — drop the noise, verify by refetch, map and
 * reconcile. Pure of the notification doc (reads the account + payment, not a
 * persisted notification), so it works identically for a fresh queued task and a
 * sweep re-drive. Deterministic outcomes RETURN; a transient failure (Firestore
 * / MP API / network) THROWS so the queue/sweep retry.
 */
export async function processNotificationPayload(
  db: Firestore,
  payload: MpNotificationPayload,
  deps: ProcessDeps = defaultProcessDeps,
): Promise<ProcessOutcome> {
  // Silent drops (ack, never persist): a sandbox event or a non-payment topic.
  if (payload.liveMode === false) {
    return { kind: 'dropped', reason: 'live_mode=false (sandbox)', detail: 'sandbox' };
  }
  if (!isPaymentTopic(payload.topic)) {
    return {
      kind: 'dropped',
      reason: `tópico não suportado: ${payload.topic}`,
      detail: 'topico-nao-suportado',
    };
  }

  // The id is about to be the path of the refetch. One that is not a payment id
  // names no payment Mercado Pago could have issued, so no retry and no later
  // connect can ever make it processable: ack and persist nothing. BEFORE the
  // account lookup — there is nothing to attribute it to.
  if (!PAYMENT_ID.test(payload.paymentId)) {
    return {
      kind: 'dropped',
      // The value itself is deliberately left out of the log line.
      reason: 'paymentId fora do formato numérico do Mercado Pago',
      detail: 'pagamento-id-invalido',
    };
  }

  const resolution = await resolveMetodoByCollector(db, payload.collectorUserId);
  if (resolution.kind === 'failed') {
    // No single owning account — never a silent drop. No connected account for
    // the collector is a precondition a human clears by connecting the conta, so
    // it DEFERS; two accounts claiming it is bad data no connect will fix, so it
    // FAILS. Logged WITHOUT any token/secret.
    console.error('[mercado-pago] could not resolve owning metodo_pgto', {
      collectorUserId: payload.collectorUserId,
      paymentId: payload.paymentId,
      reason: resolution.reason,
    });
    return resolution.motivo === 'sem-conta'
      ? { kind: 'deferred', reason: resolution.reason }
      : { kind: 'failed', reason: resolution.reason };
  }
  const { metodoId, userId: resolvedUserId } = resolution;

  // VERIFY-BY-REFETCH: the webhook body is never trusted. Narrow the refetch
  // failure:
  //  - a dead OAuth grant (reauth) or missing app credentials in this env is a
  //    precondition only a human clears (reconnect / restore the secret binding)
  //    → DEFER, so a fix tomorrow still reconciles the payment;
  //  - a `404` (the payment id doesn't exist) is deterministic → FAIL;
  //  - network / 5xx / 429 stay transient → rethrow so the queue/sweep retry
  //    with backoff.
  let payment: MpPayment;
  try {
    payment = await deps.fetchPayment(db, metodoId, payload.paymentId);
  } catch (err) {
    if (err instanceof MercadoPagoReauthRequiredError) {
      return {
        kind: 'deferred',
        reason: `conta Mercado Pago desconectada (reautenticação necessária): ${err.message}`,
        metodoId,
      };
    }
    // 2026-12-16: the functions codebase bound no secrets, so every refetch threw
    // this. As a transient throw it spent the queue's retries and five hourly
    // sweeps, then PARKED a real payment's notifications ~6 h in — terminally,
    // although the binding was fixed the next day.
    if (err instanceof MercadoPagoConfigError) {
      return { kind: 'deferred', reason: err.message, metodoId };
    }
    if (err instanceof MercadoPagoHttpError && err.status === 404) {
      return {
        kind: 'failed',
        reason: `pagamento ${payload.paymentId} inexistente na API do Mercado Pago (404)`,
        metodoId,
      };
    }
    throw err; // MercadoPagoNetworkError + other HTTP (5xx/429) + anything else — transient
  }

  // The refetched payment is authoritative for live_mode too.
  if (payment.live_mode === false) {
    return {
      kind: 'dropped',
      reason: 'payment.live_mode=false (sandbox)',
      detail: 'sandbox-refetch',
      metodoId,
    };
  }

  // Collector safety net: the refetched payment's `collector_id` is the TRUE
  // owning account. If it's known and differs from the account we resolved (a
  // wrong v1 single-account guess, or a stale denorm), never reconcile with the
  // mismatched collector — PARK for a human.
  const paymentCollectorId = asInt(payment.collector_id);
  if (
    paymentCollectorId != null &&
    resolvedUserId != null &&
    paymentCollectorId !== resolvedUserId
  ) {
    return {
      kind: 'failed',
      reason: `collector do pagamento (${paymentCollectorId}) difere da conta resolvida (user_id ${resolvedUserId})`,
      metodoId,
    };
  }

  const pedidoId = payment.external_reference ?? null;
  if (!pedidoId) {
    // No pedido to attach to. Park (a later redelivery can't invent one), don't
    // retry-throw.
    return {
      kind: 'failed',
      reason: `pagamento ${payload.paymentId} sem external_reference`,
      metodoId,
    };
  }

  const { pagamentoId, pagamento } = mpPaymentToPagamento(payment, {
    metodoOuterRef: `documents/metodo_pgto/${metodoId}`,
    nowMicros: nowMicros(),
  });

  let reconciled: Awaited<ReturnType<PedidoReconciler>>;
  try {
    reconciled = await deps.reconcile(db, { pedidoId, pagamentoId, pagamento });
  } catch (err) {
    // A pedido that no longer exists is deterministic — park it (a redelivery
    // after the pedido is created can settle it), never a retry-throw. Anything
    // else (transient Firestore) propagates.
    if (err instanceof PedidoReconcileNotFoundError) {
      return { kind: 'failed', reason: err.message, metodoId };
    }
    throw err;
  }
  const { transition, skippedStale, aprovadosDoLink } = reconciled;
  // The reconcile's own outcome rides out on `detail`. Discarding it made a
  // stale redelivery that wrote NOTHING and a real estado transition report
  // the same thing, so the log could not say whether anything was written.
  const detail: ReconcileOutcome = skippedStale
    ? 'stale-ignorado'
    : (transition ?? 'sem-transicao');

  // Payment-link auto-close (#367). Deliberately OUTSIDE the try above: that
  // catch is scoped to "the pedido does not exist", and a close failure must
  // never be mistaken for it — it is either transient (THROW, so the queue
  // retries) or already handled inside the closer.
  //
  // Gated on BOTH facts, and each does real work:
  //  - `linkPagamentoId` — only a payment attributed to one of our links has
  //    anything to close;
  //  - `aprovadosDoLink != null` — the reconcile derives the count from its own
  //    reads (`null` when the payment carries no link), so no query is spent here.
  // It runs on a `stale-ignorado` delivery too, on purpose: that is how a close
  // that crashed after the reconcile committed gets finished by the redelivery.
  if (pagamento.linkPagamentoId && aprovadosDoLink != null) {
    const linkEncerramento = await (deps.encerrarLink ?? encerrarLinkSeCompleto)(db, {
      metodoId,
      pedidoId,
      linkId: pagamento.linkPagamentoId,
      aprovados: aprovadosDoLink,
      agoraMs: nowMillis(),
    });
    return { kind: 'reconciled', metodoId, pedidoId, detail, linkEncerramento };
  }
  return { kind: 'reconciled', metodoId, pedidoId, detail };
}

export interface TaskResult {
  outcome: 'done' | 'failed' | 'dropped' | 'deferred';
  metodoId?: string;
  pedidoId?: string;
  topic?: string;
  /**
   * The channel's own `ProcessOutcome` discriminant, so the caller can tell a
   * `dropped` this channel decided on from the shared pipeline's schema-parse
   * drop — which is a CODING BUG and carries no `result` at all.
   */
  kind?: ProcessOutcome['kind'];
  /**
   * The reconcile's own outcome. Widened to `string` deliberately: this is the
   * log-facing shape, and `ReconcileOutcome` is the narrow union the PRODUCER is
   * held to.
   */
  detail?: string;
  /**
   * What the payment-link close did ({@link LinkEncerramento}), widened to
   * `string` for the same reason as `detail`. Present only for a payment that came
   * in through one of our links.
   */
  linkEncerramento?: string;
}
/**
 * The shared pipeline, bound to this channel. Built per call so the injectable
 * `deps` stay per-call (the factory only closes over config — no I/O, no state).
 *
 * Note what the persisted doc does NOT carry: any payment detail. MP's failure
 * doc keeps only the webhook's own POINTER fields, because the sweep re-FETCHES
 * the payment from the MP API rather than trusting a replayed body (#531). That
 * is the opposite of the WhatsApp channel, which has no re-fetch anchor and so
 * must carry its payload.
 */
function pipelineFor(deps: ProcessDeps) {
  return defineNotificationPipeline<MpNotificationPayload, ProcessOutcome>({
    channel: 'mercado-pago',
    collection: notificacaoMercadoPagoCollection,
    taskSchema: mpNotificationTaskSchema,
    docIdOf: (p) => p.id,
    dedupKeyOf: (p) => p.paymentId,
    toDocFields: (p) => ({
      id: p.id,
      paymentId: p.paymentId,
      topic: p.topic,
      collectorUserId: p.collectorUserId,
      liveMode: p.liveMode,
      dateCreated: p.dateCreated,
    }),
    fromDoc: (parsed) => {
      const doc = parsed as MpNotificationPayload;
      return {
        id: doc.id,
        paymentId: doc.paymentId,
        topic: doc.topic,
        collectorUserId: doc.collectorUserId,
        liveMode: doc.liveMode,
        dateCreated: doc.dateCreated,
      };
    },
    process: (db, payload) => processNotificationPayload(db, payload, deps),
    // A deferred row whose precondition cleared but whose re-drive then THROWS
    // (MP 5xx, network) is ordinary retryable work again: back to the hourly lane
    // with a fresh budget, not charged to the daily one.
    graduateDeferredTransientErrors: true,
    toDisposition: (outcome): NotificationDisposition => {
      // A `dropped` event (sandbox / non-payment topic) is never OURS to process
      // — in the task nothing is written at all, and in the sweep the doc leaves
      // the failures store. Same disposition in both phases.
      if (outcome.kind === 'dropped') return { kind: 'drop', reason: outcome.reason };
      if (outcome.kind === 'failed') return { kind: 'fail', reason: outcome.reason };
      // Same in both phases too: the task creates it `deferred`; the hot sweep
      // MIGRATES a `failed` row into the slow lane (a row the receiver persisted
      // when its enqueue failed, so this is the first time the blocker is known);
      // the deferred sweep keeps it there until its cap.
      if (outcome.kind === 'deferred') return { kind: 'defer', reason: outcome.reason };
      return { kind: 'resolve', label: 'reconciled' };
    },
  });
}

const basePipeline = pipelineFor(defaultProcessDeps);

/**
 * Persist a notification as `failed` (the sweep will re-drive it). The receiver
 * also calls this as a fallback when the enqueue itself fails, so MP never sees
 * a 5xx during an enqueue-path outage.
 */
export function persistNotificationFailure(
  db: Firestore,
  payload: MpNotificationPayload,
  erro: string,
): Promise<void> {
  return basePipeline.persistFailure(db, payload, erro);
}

/**
 * The `onTaskDispatched` handler body, extracted so the throw/persist
 * disposition is unit-testable. `retryCount` is the Cloud Tasks attempt index
 * (0-based); on the FINAL attempt a transient failure is persisted instead of
 * re-thrown so the sweep can re-drive it (the queue would otherwise drop it).
 */
export async function handleNotificationTask(
  db: Firestore,
  data: unknown,
  retryCount: number,
  deps: ProcessDeps = defaultProcessDeps,
): Promise<TaskResult> {
  const r = await pipelineFor(deps).handleTask(db, data, retryCount);
  // `payload` is absent only on the schema-parse drop, where there is no topic
  // to report; `result` is absent on the transient-failure path.
  //
  // Structural `in` checks rather than `r.result?.kind === 'reconciled'`:
  // `metodoId` now rides on all THREE arms and `detail` on two, and an equality
  // narrow silently stops covering an arm the moment another one gains the field
  // — whereas the `in` check keeps compiling and keeps reporting.
  const metodoId = r.result && 'metodoId' in r.result ? r.result.metodoId : null;
  const pedidoId = r.result && 'pedidoId' in r.result ? r.result.pedidoId : null;
  const detail = r.result && 'detail' in r.result ? r.result.detail : null;
  const linkEncerramento =
    r.result && 'linkEncerramento' in r.result ? (r.result.linkEncerramento ?? null) : null;
  return {
    // MP produces no `park` disposition, so `parked` is unreachable here —
    // mapped defensively rather than widening this channel's public union with an
    // arm it cannot emit. `deferred` IS reachable and reported as itself: folding
    // it into `failed` would hide a growing backlog of payments waiting on a
    // reconnect inside the ordinary retry noise.
    outcome: r.outcome === 'parked' ? 'failed' : r.outcome,
    ...(metodoId != null ? { metodoId } : {}),
    ...(pedidoId != null ? { pedidoId } : {}),
    ...(r.payload ? { topic: r.payload.topic } : {}),
    // `kind` needs no `in` check — every arm of a discriminated union has it, so
    // the `r.result` presence guard is the whole condition.
    ...(r.result ? { kind: r.result.kind } : {}),
    ...(detail != null ? { detail } : {}),
    ...(linkEncerramento != null ? { linkEncerramento } : {}),
  };
}

/**
 * The `onSchedule` reprocess backstop — re-drives persisted `failed`
 * notifications older than the window (a `failed` account may have connected, or
 * the pedido may now exist, or a transient outage has cleared). A resolved
 * delivery (reconciled, or now-dropped) DELETES the doc (failures-only store); a
 * persistent failure bumps `tentativas` up to `MAX_TENTATIVAS`, then parks.
 * Deduplicated by `paymentId` within a run, bounded, and ISOLATED per-doc so one
 * failure never aborts the batch. Inline (not re-enqueued): the sweep is already
 * rate-limited by its schedule + the `limit` cap. The caller logs the returned
 * counts/errors.
 */
export function reprocessNotifications(
  db: Firestore,
  opts: ReprocessOptions = {},
  deps: ProcessDeps = defaultProcessDeps,
): Promise<ReprocessResult> {
  return pipelineFor(deps).reprocess(db, opts);
}

/**
 * The SLOW lane of the same backstop: re-drives `deferred` notifications — a
 * payment waiting on a human (reconnect the conta, restore the app credentials)
 * — once a DAY for `MAX_TENTATIVAS_DEFERRED` days, then parks. A row whose
 * precondition cleared reconciles and is deleted; one that now fails for an
 * ordinary reason rejoins the hourly lane with a fresh budget.
 *
 * Called from the same `onSchedule` as {@link reprocessNotifications}; the
 * 24 h window is the cadence, so at a 30-minute schedule it finds nothing 47
 * runs out of 48. Same `(status, processedAt)` index as the hot lane.
 *
 * There is no connect-time re-drive (Mercado Livre's `redriveDeferredForUserId`)
 * yet, so a reconnect can take up to a day to reach a waiting payment; the
 * operator's "Sincronizar com Mercado Pago" reconciles a pedido at once.
 */
export function reprocessDeferredNotifications(
  db: Firestore,
  opts: ReprocessOptions = {},
  deps: ProcessDeps = defaultProcessDeps,
): Promise<ReprocessResult> {
  return pipelineFor(deps).reprocessDeferred(db, opts);
}
