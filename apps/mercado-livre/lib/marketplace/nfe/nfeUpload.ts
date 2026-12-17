/**
 * Mercado Livre NF-e invoice upload (Step 12, issue #739) — port of the legacy
 * `signalEnviarNFeMercadoLivre`
 * (`.old/packages/canais_de_venda/mercado_livre/lib/src/tasks.dart:2778-2847`):
 * when a sale NF-e reaches `estado 'a'` (aprovada) with a produção
 * (`<tpAmb>1</tpAmb>`) `xml_nfe_proc`, POST the raw signed nfeProc XML to
 * `POST /shipments/{shipmentId}/invoice_data?siteId=MLB` so the shipment
 * leaves `invoice_pending` and ML generates the label.
 *
 * ⚠️ This used to note that `MarketplaceChannel.uploadInvoice` "deliberately
 * stays uncalled". That contract is deleted (#815), and its `uploadInvoice` is
 * a worked example of why: it was typed `(ctx, orderId, xml) => Promise<void>`,
 * while ML posts to a SHIPMENT — not an order — and the response is the thing
 * this flow reads back to decide whether the upload landed. A `void` return and
 * the wrong resource meant no channel could implement it as specified.
 *
 * Persistence (owner decision, REV 2): this flow writes NOTHING to Firestore
 * on the happy path — legacy cost parity (the Dart signal wrote nothing
 * either). The ONLY Firestore write in the entire flow is the failure stamp
 * `freteInicial.estado = 'error'` on the pedido (`stampFreteErro`), so the
 * despacho screens surface a genuinely failed upload. Failure DETAIL lives in
 * structured Cloud Logging only. Idempotency is the live shipment-status gate:
 * the shipment's substatus leaves `invoice_pending` once ML has an invoice, so
 * a fresh GET before every POST makes duplicate tasks converge to
 * `ja-processado`/`ja-enviado`. Observability = Cloud Logging plus ML's own
 * `getShipmentInvoiceData`.
 *
 * Three cooperating pieces:
 *
 *  - `decideNfeSaleUploadDispatch` in `@delfrance/schemas` checks the NF-e
 *    snapshot for the trigger, manual route and checkout recovery.
 *  - `shouldUploadForPedido` — the 1-read pedido-side check for a
 *    trigger/route that starts from a pedido id instead of an NF-e write.
 *  - `processNfeUploadTask` — the task handler core: FRESH reads, re-gates
 *    every precondition, resolves the conta, gates on the live shipment
 *    status and POSTs the XML. Deterministic outcomes RETURN (success to the
 *    queue; the caller logs outcome + retryCount); transient conditions THROW
 *    so the queue retries with backoff — the NF-e-before-shipment race (order
 *    importer runs every 15 min) self-heals inside the backoff window. On the
 *    FINAL attempt the failure is logged and returned instead of thrown
 *    (massImport.ts disposition precedent); when the exhausted error is a raw
 *    ML transient (the upload itself failed) the pedido's
 *    `freteInicial.estado` is also stamped `error`.
 *
 * ⚠️ **A shipment for a LATER day is not transient — it is scheduled.** When
 * the operator checks out tomorrow's orders early, ML holds each shipment at
 * `pending` + `buffered` until `lead_time.buffering.date` (ML docs, *Mercado
 * Envios 2*) and accepts the invoice only at `ready_to_ship` +
 * `invoice_pending` (*Importar Nota Fiscal*). The retry window above is ~25
 * minutes; the release is usually the next day. That used to exhaust every
 * attempt as `shipment-pendente` and leave the NF-e un-sent, so the next day's
 * label print fell into the slow `invoice_pending` self-heal (17/12/2026,
 * ML order 2000016616951209, ~20 shipments at once, all retrying on a queue
 * that dispatches one task at a time). The handler now re-enqueues itself for
 * `buffering.date + 5 min` (`reagendarEnvioRetido`) and resolves `agendado`.
 *
 * ⚠️ **From 01/01/2027 `invoice_pending` is no longer the only door.** ML's new
 * import flow (*Reforma Tributária: Importar Nota Fiscal*) lets Flex, Turbo and
 * Mercado Envios 1 shipments take the NF-e "sem aguardar esse substatus" — they
 * never stop at `invoice_pending`, so the gate below used to read every one of
 * them as `ja-processado` (or retry `handling` until it gave up) and their notes
 * never reached ML. From `NFE_IMPORTACAO_SEM_INVOICE_PENDING_DESDE_MS` such a
 * shipment (`importaNfeSemInvoicePending`) in `handling` / `ready_to_ship` is
 * uploaded. Without the substatus there is no status gate to deduplicate on, so
 * the task first asks ML what the shipment already holds
 * (`GET …/invoice_data`): the same chave → `ja-enviado`, a DIFFERENT chave → a
 * logged, frete-stamped refusal (replacing a note is `PUT /shipment_invoice`,
 * which this flow does not do). Drop Off / Places / Coletas / Coleta Rápida keep
 * the `invoice_pending` gate. A POST accepted with `value_coverage.status ===
 * 'PENDING_COMPLEMENT'` is logged: ML wants a complementary NF-e by month end.
 */
import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { coerceToMicros, millisToMicros } from '@delfrance/core/datetime';
import {
  CHAVE_NFE_REGEX,
  ESTADO_FRETE,
  ESTADO_NFE,
  INTEGRACAO_FRETE,
  decideNfeUploadDispatch,
  extractChaveNfeProc,
  extractTpAmb,
  finalidadeDaNfeProc,
  idFromRef,
  type NfeUploadDispatch,
} from '@delfrance/schemas';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
  createMercadoLivreApi,
  importaNfeSemInvoicePending,
  liberacaoDoEnvio,
  type MercadoLivreApi,
  type MlShipment,
  type MlShipmentInvoice,
} from '@delfrance/integrations-mercado-livre';
import { nfev4Collection, pedidoCollection } from '@delfrance/data/admin/collections';

import { MercadoLivreContaNotConfiguredError, loadMercadoLivreContext } from '../core/mercadoLivre';

/** The larger of two µs watermarks (either may be absent). */
function maiorUsNfe(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return a > b ? a : b;
}

/* ------------------------------- queue contract ----------------------------- */

/** The Cloud Tasks queue / function name (`onTaskDispatched` in `functions/`). */
export const MERCADO_LIVRE_NFE_UPLOAD_QUEUE = 'processMercadoLivreNfeUpload';

/** Queue attempts before the failure is logged instead of rethrown. */
export const NFE_UPLOAD_MAX_ATTEMPTS = 6;

/**
 * When ML's new import flow starts taking the NF-e of a Flex / Turbo / ME1
 * shipment without `invoice_pending`: 01/01/2027 00:00 in São Paulo (UTC−3, no
 * DST since 2019). Until then ML keeps the old flow — those logistics ATTACH the
 * note rather than import it — so the gate stays exactly as it was.
 */
export const NFE_IMPORTACAO_SEM_INVOICE_PENDING_DESDE_MS = Date.UTC(2027, 0, 1, 3, 0, 0);

/**
 * How long after ML's `lead_time.buffering.date` the re-scheduled upload runs.
 * A margin, not a guess: if ML opens `invoice_pending` a little late, the new
 * task's own 6-attempt retry window still covers it.
 */
export const NFE_UPLOAD_MARGEM_LIBERACAO_MS = 5 * 60_000;

/** Re-check cadence for a `buffered` shipment ML published no release date for. */
export const NFE_UPLOAD_RECHECK_SEM_DATA_MS = 60 * 60_000;

/** Floor for a scheduled upload — a release date already in the past runs ~now. */
export const NFE_UPLOAD_ATRASO_MINIMO_MS = 60_000;

/**
 * Cloud Tasks refuses a `scheduleTime` more than 30 days ahead; stay a minute
 * inside it. A release that far out re-schedules itself again on arrival.
 */
export const NFE_UPLOAD_HORIZONTE_MAXIMO_MS = 30 * 24 * 60 * 60_000 - 60_000;

/**
 * Re-schedules one NF-e may take while its shipment stays `buffered`. Each
 * normally lands right after ML's release, so one is the common case; the cap
 * bounds the no-date path (≥ 2 days of hourly re-checks) and a release date ML
 * keeps pushing back.
 */
export const NFE_UPLOAD_MAX_REAGENDAMENTOS = 48;

/** Task payload — re-validated on dispatch (Cloud Tasks payloads are wire data). */
export const nfeUploadTaskSchema = z.object({
  pedidoId: z.string().min(1),
  nfeId: z.string().min(1),
  /**
   * How many times this NF-e was re-scheduled for a `buffered` shipment.
   * Absent on every task the trigger, the manual route and older code enqueue
   * (read as 0) — that is what keeps in-flight tasks parsing across a deploy.
   */
  reagendamentos: z.number().int().min(0).nullable().optional(),
});
export type NfeUploadTaskPayload = z.infer<typeof nfeUploadTaskSchema>;

/** Per-enqueue options — only the re-schedule of a `buffered` shipment sets one. */
export interface NfeUploadEnqueueOptions {
  /** Do not dispatch before this instant (Cloud Tasks `scheduleTime`). */
  scheduleTime?: Date;
}

/**
 * The enqueue seam. The dispatch and the task handler depend on this
 * interface, not the transport; the real implementation is
 * `createMlNfeUploadScheduler()` in `./mlNfeUploadTasks`.
 */
export interface MlNfeUploadScheduler {
  enqueue(payload: NfeUploadTaskPayload, opts?: NfeUploadEnqueueOptions): Promise<void>;
}

/**
 * When to run the upload for a shipment ML holds until `liberacaoMs`:
 * `liberacaoMs + 5 min`, never sooner than `now + 1 min`, never past Cloud
 * Tasks' horizon. No release date ⇒ look again in an hour.
 */
export function horarioDoReagendamento(liberacaoMs: number | null, nowMs: number): number {
  const alvo =
    liberacaoMs == null
      ? nowMs + NFE_UPLOAD_RECHECK_SEM_DATA_MS
      : liberacaoMs + NFE_UPLOAD_MARGEM_LIBERACAO_MS;
  return Math.min(
    Math.max(alvo, nowMs + NFE_UPLOAD_ATRASO_MINIMO_MS),
    nowMs + NFE_UPLOAD_HORIZONTE_MAXIMO_MS,
  );
}

/* ---------------------------- tpAmb + dispatch ------------------------------ */

export { extractTpAmb, decideNfeUploadDispatch, type NfeUploadDispatch };

/* --------------------------- pedido-side dispatch --------------------------- */

export type PedidoUploadCheck =
  | { action: 'enqueue' }
  | { action: 'skip'; reason: 'pedido-nao-encontrado' | 'nao-mercado-livre' | 'sem-integracao' };

/**
 * The 1-read pedido-side check for a caller that starts from a pedido id
 * (rather than an NF-e write): is this pedido's freight Mercado Livre's to
 * feed an invoice to?
 *
 *  - pedido missing → skip;
 *  - `freteInicial.externalOptionIntegracao === mercadoLivre` → enqueue;
 *  - freteInicial owned by another integradora → skip;
 *  - no freteInicial AND no `integracaoPedidoOuterRef` → local pedido, skip;
 *  - no freteInicial but the integração ref exists → ENQUEUE: this is the
 *    order-import race (the importer that writes freteInicial runs every
 *    15 min), and the task's transient `sem-frete` throw + queue backoff
 *    resolves it — a non-ML pedido that slips through this optimistic enqueue
 *    is discarded by the task's own `nao-mercado-livre` gate.
 */
export async function shouldUploadForPedido(
  db: Firestore,
  pedidoId: string,
): Promise<PedidoUploadCheck> {
  const snap = await pedidoCollection.docRef(db, {}, pedidoId).get();
  if (!snap.exists) return { action: 'skip', reason: 'pedido-nao-encontrado' };
  const pedido = pedidoCollection.parseRead(
    snap.data() ?? {},
    pedidoCollection.docPath({}, pedidoId),
  );
  const frete = pedido.freteInicial;
  if (frete != null) {
    return frete.externalOptionIntegracao === INTEGRACAO_FRETE.mercadoLivre
      ? { action: 'enqueue' }
      : { action: 'skip', reason: 'nao-mercado-livre' };
  }
  if (pedido.integracaoPedidoOuterRef == null) return { action: 'skip', reason: 'sem-integracao' };
  return { action: 'enqueue' };
}

/* ----------------------------- error taxonomy ------------------------------- */

/** The conta doc exists and is ML-tipo but is flagged inactive (`ativo === false`). */
export class MercadoLivreContaInativaError extends Error {
  constructor(integracaoId: string) {
    super(`Integração ${integracaoId} está inativa.`);
    this.name = 'MercadoLivreContaInativaError';
  }
}

/**
 * A transient condition this handler DELIBERATELY throws to ride the queue's
 * backoff (NF-e-before-shipment race, pre-eligible shipment window). `tag`
 * becomes the logged `motivo` when the final attempt exhausts.
 */
export class NfeUploadTransientError extends Error {
  /**
   * Whether exhausting the retries on THIS transient may stamp
   * `freteInicial.estado='error'`. Only the invoice-POST catch sets it: a
   * frete 'error' must mean the upload itself failed, and every pre-POST
   * transient (shipment GET 429/5xx/network, token-refresh blips, the
   * not-yet-eligible windows) is excluded by construction — the shipment was
   * never touched, so a stamp would flag a healthy pedido.
   */
  readonly stampFreteOnExhaust: boolean;

  constructor(
    readonly tag: string,
    message: string,
    opts?: { stampFreteOnExhaust?: boolean },
  ) {
    super(message);
    this.name = 'NfeUploadTransientError';
    this.stampFreteOnExhaust = opts?.stampFreteOnExhaust ?? false;
  }
}

/** How a failed `sendShipmentInvoiceData` call must be handled. */
export type InvoiceErrorClassification =
  | { kind: 'ja-enviado' } // success-equivalent: ML already has this invoice
  | { kind: 'transient' } // rethrow — the queue retries with backoff
  | { kind: 'reauth' } // dead credential — log, never retry
  | { kind: 'deterministic'; code: string | null }; // ML rejected the XML — log + stamp the frete

/** ML error codes that are transient despite arriving as a 4xx. */
const TRANSIENT_INVOICE_CODES: ReadonlySet<string> = new Set([
  'shipment_already_being_processed',
  'internal_error',
]);

/**
 * Classify an invoice-POST failure. Exported so tests pin the table:
 *  - `shipment_invoice_already_saved` → ja-enviado (idempotent success);
 *  - 429 (plain rethrow — the queue's min backoff covers it, no pause doc),
 *    any 5xx, `shipment_already_being_processed`/`internal_error`, network →
 *    transient;
 *  - 401 / MercadoLivreReauthRequiredError → reauth;
 *  - every other 4xx (duplicated_fiscal_key, invalid_nfe_cstat,
 *    wrong_invoice_date, wrong_receiver_*, nfe_order_value_divergence,
 *    invalid_shipment, unknown 400/403/409) → deterministic.
 */
export function classifyInvoiceError(
  err: MercadoLivreHttpError | MercadoLivreNetworkError | MercadoLivreReauthRequiredError,
): InvoiceErrorClassification {
  if (err instanceof MercadoLivreReauthRequiredError) return { kind: 'reauth' };
  if (err instanceof MercadoLivreNetworkError) return { kind: 'transient' };
  const code = extractMlErrorCode(err.body);
  if (code === 'shipment_invoice_already_saved') return { kind: 'ja-enviado' };
  if (err.status === 429 || err.status >= 500) return { kind: 'transient' };
  if (code != null && TRANSIENT_INVOICE_CODES.has(code)) return { kind: 'transient' };
  // Production-unreachable: toHttpError maps every 401 to
  // MercadoLivreReauthRequiredError first — kept as belt-and-suspenders.
  if (err.status === 401) return { kind: 'reauth' };
  return { kind: 'deterministic', code };
}

// A machine code token, not free prose ("Invoice already saved" has spaces →
// rejected; 'wrong_receiver_cpf' matches).
const CODE_TOKEN_REGEX = /^[a-z][a-z0-9_.-]*$/i;

function codeCandidate(v: unknown): string | null {
  return typeof v === 'string' && CODE_TOKEN_REGEX.test(v) ? v : null;
}

/**
 * Scan an ML error body for its machine code — the `code`/`error`/`message`
 * top-level shapes plus the `cause[]`/`causes[]` nested variants ML mixes
 * across endpoints.
 */
function extractMlErrorCode(body: unknown): string | null {
  const rec = asPlainRecord(body);
  if (rec == null) return null;
  const direct = codeCandidate(rec.code) ?? codeCandidate(rec.error) ?? codeCandidate(rec.message);
  if (direct != null) return direct;
  for (const key of ['cause', 'causes']) {
    const arr = rec[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === 'string') {
        const c = codeCandidate(item);
        if (c != null) return c;
        continue;
      }
      const it = asPlainRecord(item);
      if (it == null) continue;
      const c = codeCandidate(it.code) ?? codeCandidate(it.error) ?? codeCandidate(it.message);
      if (c != null) return c;
    }
  }
  return null;
}

/* ------------------------------ task handler -------------------------------- */

export interface NfeUploadDeps {
  db: Firestore;
  /** ONE clock read for the whole task (`Date.now()` in prod). */
  nowMs: number;
  /** Test seam; defaults to loadMercadoLivreContext → resolveChannelContext → createMercadoLivreApi. */
  resolveApi?: (db: Firestore, integracaoId: string) => Promise<MercadoLivreApi>;
  /**
   * Where a `buffered` shipment's upload is re-scheduled. Injected (the
   * function passes `createMlNfeUploadScheduler()`) because the transport
   * module imports this one — a default here would be an import cycle.
   */
  scheduler: MlNfeUploadScheduler;
}

export interface NfeUploadResult {
  outcome:
    | 'enviado'
    | 'agendado'
    | 'ja-enviado'
    | 'ja-processado'
    | 'descartado'
    | 'erro-deterministico'
    | 'erro-final'
    | 'nfe-nao-encontrada';
  motivo: string | null;
}

/** Shipment statuses past which an invoice upload is moot. */
const SHIPMENT_STATUS_ENCERRADO: ReadonlySet<string> = new Set([
  'shipped',
  'delivered',
  'not_delivered',
  'cancelled',
]);

async function defaultResolveApi(db: Firestore, integracaoId: string): Promise<MercadoLivreApi> {
  const ctx = await loadMercadoLivreContext(db, integracaoId);
  if (ctx.conta.ativo === false) throw new MercadoLivreContaInativaError(integracaoId);
  const channelCtx = await ctx.resolveChannelContext();
  return createMercadoLivreApi({
    getAccessToken: channelCtx.getAccessToken,
    onAccessTokenRejected: channelCtx.invalidateAccessToken,
  });
}

/**
 * Process one NF-e upload task. Fresh reads, re-gates everything; THROWS only
 * for transient conditions (the queue retries with backoff); on the FINAL
 * attempt logs the failure and returns `erro-final` instead of throwing.
 *
 * Zero Firestore writes on every path except one: a DETERMINISTIC ML
 * rejection of the POST, and a raw-ML-transient exhaustion of the final
 * attempt, stamp `freteInicial.estado = 'error'` on the pedido
 * (`stampFreteErro`). Everything else — discards, ja-processado/ja-enviado,
 * reauth, conta-* — RETURNS its outcome and lets the caller log it; failure
 * detail goes to Cloud Logging here.
 */
export async function processNfeUploadTask(
  deps: NfeUploadDeps,
  payload: NfeUploadTaskPayload,
  retryCount: number,
): Promise<NfeUploadResult> {
  const { db, nowMs } = deps;
  const nowUs = millisToMicros(nowMs);
  const { pedidoId, nfeId } = payload;

  // Filled once the pedido is read; the final-attempt wrapper below consumes
  // it to decide whether (and with which id) to stamp the frete.
  const freteCtx: { hasFrete: boolean; shipmentId: string | null } = {
    hasFrete: false,
    shipmentId: null,
  };

  const descartado = (motivo: string): NfeUploadResult => ({ outcome: 'descartado', motivo });

  try {
    // (1) Fresh NF-e read — RAW (legacy docs may not match the strict schema;
    // only estado + xml_nfe_proc are consumed).
    const nfeSnap = await nfev4Collection.docRef(db, { pedidoId }, nfeId).get();
    if (!nfeSnap.exists) return { outcome: 'nfe-nao-encontrada', motivo: null };
    const nfe = (nfeSnap.data() ?? {}) as Record<string, unknown>;

    // (2) Estado regressed since dispatch (cancelamento etc.) — nothing to
    // send. A later re-approval re-fires the trigger and re-runs the ladder.
    if (nfe.estado !== ESTADO_NFE.aprovada) return descartado('nao-aprovada');

    // (3) XML vanished since dispatch.
    const xml = nfe.xml_nfe_proc;
    if (xml == null || typeof xml !== 'string') return descartado('xml-ausente');

    // (4) Ambiente gate — homologação is a clean discard; an unparseable
    // tpAmb is a malformed XML, a deterministic error (NO pedido stamp: the
    // shipment was never touched).
    const tpAmb = extractTpAmb(xml);
    if (tpAmb === '2') return descartado('tpamb-homologacao');
    if (tpAmb == null) return { outcome: 'erro-deterministico', motivo: 'xml-invalido' };

    const finalidade = finalidadeDaNfeProc(xml);
    if (finalidade === 'outra') return descartado('nfe-nao-e-de-venda');
    if (finalidade === 'ilegivel')
      return { outcome: 'erro-deterministico', motivo: 'xml-invalido' };

    // (5) Pedido read.
    const pedidoSnap = await pedidoCollection.docRef(db, {}, pedidoId).get();
    if (!pedidoSnap.exists) return descartado('pedido-nao-encontrado');
    const pedido = pedidoCollection.parseRead(
      pedidoSnap.data() ?? {},
      pedidoCollection.docPath({}, pedidoId),
    );

    const frete = pedido.freteInicial;
    freteCtx.hasFrete = frete != null;
    freteCtx.shipmentId = frete?.externalId != null ? String(frete.externalId) : null;

    // (6) Another integradora owns this frete — never upload for it.
    if (frete != null && frete.externalOptionIntegracao !== INTEGRACAO_FRETE.mercadoLivre) {
      return descartado('nao-mercado-livre');
    }

    // (7) A local pedido (no integração) has no ML shipment to feed.
    if (pedido.integracaoPedidoOuterRef == null) return descartado('sem-integracao');

    // (8) NF-e-before-shipment race: the order importer runs every 15 min, so
    // the queue backoff window self-heals both gaps — TRANSIENT, not discard.
    if (frete == null) {
      throw new NfeUploadTransientError(
        'sem-frete',
        `Pedido ${pedidoId} ainda não tem freteInicial — aguardando o import do shipment.`,
      );
    }
    if (frete.externalId == null) {
      throw new NfeUploadTransientError(
        'sem-shipment-id',
        `freteInicial do pedido ${pedidoId} ainda não tem externalId — aguardando o import do shipment.`,
      );
    }
    const shipmentId = String(frete.externalId);

    // (9) Conta → live ML API. A dead credential never heals by backoff
    // (estoqueSend precedent) — log and succeed to the queue.
    // conta-nao-configurada / conta-inativa are OPERATOR-FIXABLE, the same
    // class as 'reauth': once the conta is fixed, a poke or the manual route
    // re-drives the upload. NO pedido stamp — the shipment was never touched.
    const integracaoId = idFromRef(pedido.integracaoPedidoOuterRef);
    let api: MercadoLivreApi;
    try {
      api = await (deps.resolveApi ?? defaultResolveApi)(db, integracaoId);
    } catch (err) {
      if (err instanceof MercadoLivreContaNotConfiguredError) {
        return { outcome: 'erro-deterministico', motivo: 'conta-nao-configurada' };
      }
      if (err instanceof MercadoLivreContaInativaError) {
        return { outcome: 'erro-deterministico', motivo: 'conta-inativa' };
      }
      if (err instanceof MercadoLivreReauthRequiredError) {
        console.error('[mercado-livre] nfe-upload: credencial morta — reconecte a conta', {
          pedidoId,
          nfeId,
          integracaoId,
          error: err.message,
        });
        return { outcome: 'erro-deterministico', motivo: 'reauth' };
      }
      throw err;
    }

    // (10) Live shipment state. 404 = shipment permanently gone; other 4xx =
    // deterministic BUT the shipment state is unknown, so NO pedido stamp (do
    // not error a frete we could not even read); 5xx/network = transient.
    let shipment: MlShipment;
    try {
      shipment = await api.getShipment(shipmentId);
    } catch (err) {
      // The client's toHttpError maps EVERY 401 to MercadoLivreReauthRequiredError
      // (it never surfaces as MercadoLivreHttpError(401)) — mirror the
      // resolve-time reauth branch above: log, never retry, NO pedido stamp.
      if (err instanceof MercadoLivreReauthRequiredError) {
        console.error('[mercado-livre] nfe-upload: credencial morta na consulta do shipment', {
          pedidoId,
          nfeId,
          shipmentId,
          error: err.message,
        });
        return { outcome: 'erro-deterministico', motivo: 'reauth' };
      }
      if (err instanceof MercadoLivreHttpError) {
        if (err.status === 404) return descartado('shipment-404');
        if (err.status >= 400 && err.status < 500 && err.status !== 429) {
          const motivo = `get-shipment-${err.status}`;
          console.error('[mercado-livre] nfe-upload: consulta do shipment rejeitada pelo ML', {
            pedidoId,
            nfeId,
            shipmentId,
            status: err.status,
            message: err.message,
            body: err.body,
          });
          return { outcome: 'erro-deterministico', motivo };
        }
        // 429 + 5xx: transient (the queue's min backoff covers retry-after),
        // but TAGGED — the shipment state is unknown and no upload was
        // attempted, so exhausting these must NOT stamp the frete.
        throw new NfeUploadTransientError(
          'consulta-shipment',
          `Falha transitória ao consultar o shipment ${shipmentId}: HTTP ${err.status}`,
        );
      }
      if (err instanceof MercadoLivreNetworkError) {
        throw new NfeUploadTransientError(
          'consulta-shipment',
          `Falha de rede ao consultar o shipment ${shipmentId}: ${err.message}`,
        );
      }
      throw err;
    }

    // (11) Eligibility gate on status/substatus.
    const status = shipment.status ?? null;
    const substatus = shipment.substatus ?? null;
    const semInvoicePending =
      nowMs >= NFE_IMPORTACAO_SEM_INVOICE_PENDING_DESDE_MS && importaNfeSemInvoicePending(shipment);
    if (
      substatus === 'invoice_pending' &&
      (status === 'ready_to_ship' || status === 'invoice_pending')
    ) {
      // Eligible — fall through to the POST.
    } else if (semInvoicePending && (status === 'ready_to_ship' || status === 'handling')) {
      // Flex / Turbo / ME1 under ML's 2027 import flow: eligible WITHOUT
      // invoice_pending, so the status gate below cannot be the dedup here —
      // ask ML what the shipment already holds before POSTing. Must sit ABOVE
      // the `ready_to_ship` → ja-processado rung, which would swallow it.
      const jaImportada = await notaJaImportadaNoEnvio(deps, api, xml, {
        pedidoId,
        nfeId,
        shipmentId,
      });
      if (jaImportada != null) return jaImportada;
    } else if (status === 'ready_to_ship') {
      // Past invoice_pending (ready_to_print etc.) — the invoice already
      // reached ML by some path; success-equivalent. This gate is ALSO the
      // dedup for redundant tasks (zero-write model: no marker exists).
      return { outcome: 'ja-processado', motivo: 'ja-processado' };
    } else if (liberacaoDoEnvio(shipment).retido) {
      // ML is HOLDING this shipment for a later day (`pending` + `buffered`):
      // it refuses the invoice (`invalid_shipment`) and the label until
      // `lead_time.buffering.date`. Retrying cannot win — the old transient
      // path burned 6 attempts in ~25 min, gave up, and nothing ever re-drove
      // the upload — so re-enqueue for just after the release instead.
      return await reagendarEnvioRetido(deps, payload, shipment, shipmentId);
    } else if (status === 'pending' || status === 'handling') {
      // Pre-eligible consistency window — ML has not opened invoice_pending yet.
      throw new NfeUploadTransientError(
        'shipment-pendente',
        `Shipment ${shipmentId} ainda em '${status}' — aguardando invoice_pending.`,
      );
    } else if (status != null && SHIPMENT_STATUS_ENCERRADO.has(status)) {
      return descartado('shipment-encerrado');
    } else {
      // Unknown/missing status — conservative transient.
      throw new NfeUploadTransientError(
        'shipment-status-desconhecido',
        `Shipment ${shipmentId} com status desconhecido (${String(status)}).`,
      );
    }

    // (12) The ONE POST this task exists for — the signed nfeProc VERBATIM.
    let importada: MlShipmentInvoice;
    try {
      importada = await api.sendShipmentInvoiceData(shipmentId, xml);
    } catch (err) {
      if (
        err instanceof MercadoLivreHttpError ||
        err instanceof MercadoLivreNetworkError ||
        err instanceof MercadoLivreReauthRequiredError
      ) {
        const cls = classifyInvoiceError(err);
        if (cls.kind === 'transient') {
          // The ONE transient class allowed to stamp the frete on exhaustion:
          // the upload itself was attempted and failed (Copilot review catch —
          // pre-POST transients must never produce a frete 'error').
          throw new NfeUploadTransientError(
            'tentativas-esgotadas',
            `Falha transitória no envio da NF-e ao ML: ${err.message}`,
            { stampFreteOnExhaust: true },
          );
        }
        if (cls.kind === 'reauth') {
          console.error(
            '[mercado-livre] nfe-upload: credencial morta no envio — reconecte a conta',
            {
              pedidoId,
              nfeId,
              error: err.message,
            },
          );
          return { outcome: 'erro-deterministico', motivo: 'reauth' };
        }
        if (cls.kind === 'ja-enviado') {
          return { outcome: 'ja-enviado', motivo: 'ja-enviado' };
        }
        // Deterministic rejection: full detail to Cloud Logging, then the
        // pedido stamp so the despacho screens surface the failure — the ONLY
        // Firestore write in the whole flow.
        console.error('[mercado-livre] nfe-upload: rejeição determinística do ML — sem retry', {
          pedidoId,
          nfeId,
          shipmentId,
          code: cls.code,
          message: err.message,
          body: err instanceof MercadoLivreHttpError ? err.body : null,
        });
        await stampFreteErro(db, pedidoId, shipmentId, nowUs);
        return { outcome: 'erro-deterministico', motivo: 'envio-rejeitado' };
      }
      throw err;
    }

    // Accepted, but ML's value check (2027 flow) found the note BELOW what the
    // buyer paid: the shipment proceeds and ML asks for a complementary NF-e
    // of `pending_amount` by month end. Nothing here can emit it — say so.
    const cobertura = importada.value_coverage;
    if (cobertura?.status === 'PENDING_COMPLEMENT') {
      console.warn(
        '[mercado-livre] nfe-upload: NF-e aceita com divergência — o ML pede NF-e complementar',
        {
          pedidoId,
          nfeId,
          shipmentId,
          valorPendente: cobertura.pending_amount ?? null,
          valorEsperado: cobertura.expected_amount ?? null,
          valorCoberto: cobertura.covered_amount ?? null,
        },
      );
      return { outcome: 'enviado', motivo: 'complementar-pendente' };
    }
    return { outcome: 'enviado', motivo: null };
  } catch (err) {
    // Transient-throw wrapper. Only the classes this handler DELIBERATELY
    // lets ride the queue backoff are finalized here; anything else (Firestore
    // failure, coding bug) propagates untouched on every attempt.
    if (
      !(err instanceof NfeUploadTransientError) &&
      !(err instanceof MercadoLivreHttpError) &&
      !(err instanceof MercadoLivreNetworkError)
    ) {
      throw err;
    }
    if (retryCount < NFE_UPLOAD_MAX_ATTEMPTS - 1) throw err;

    // FINAL attempt: log the failure and return instead of throwing
    // (massImport.ts disposition precedent) — tagged transients keep their
    // tag as motivo (sem-frete / sem-shipment-id / consulta-shipment /
    // shipment-pendente / shipment-status-desconhecido / tentativas-esgotadas);
    // an untagged ML error can only come from a pre-POST path (e.g. a 5xx
    // during the token refresh) and collapses to 'tentativas-esgotadas'.
    const motivo = err instanceof NfeUploadTransientError ? err.tag : 'tentativas-esgotadas';
    console.error('[mercado-livre] nfe-upload: tentativas esgotadas', {
      pedidoId,
      nfeId,
      shipmentId: freteCtx.shipmentId,
      retryCount,
      motivo,
      error: err.message,
    });
    // Stamp the frete ONLY when the exhausted transient came from the invoice
    // POST itself (`stampFreteOnExhaust`, set solely by the POST catch):
    // freteInicial 'error' means the upload itself failed. Everything else —
    // never-became-eligible windows, shipment-GET or token-refresh blips —
    // never touched the upload; legacy silently skipped those states, and
    // false-stamping would flag healthy pedidos in the despacho screens. A
    // stamp failure is logged loudly, never thrown — it must not mask the
    // primary disposition.
    if (err instanceof NfeUploadTransientError && err.stampFreteOnExhaust && freteCtx.hasFrete) {
      try {
        await stampFreteErro(db, pedidoId, freteCtx.shipmentId, nowUs);
        // eslint-disable-next-line delfrance/no-error-as-sole-instanceof -- best-effort frete stamp; must not mask the primary disposition
      } catch (persistErr) {
        if (!(persistErr instanceof Error)) throw persistErr;
        console.error('[mercado-livre] nfe-upload: falha ao stampar o frete na tentativa final', {
          pedidoId,
          nfeId,
          cause: err.message,
          persistError: persistErr.message,
        });
      }
    }
    return { outcome: 'erro-final', motivo };
  }
}

/* -------------------------- buffered re-schedule ---------------------------- */

/**
 * Re-enqueue the upload for just after ML releases a `buffered` shipment and
 * resolve THIS task. Zero Firestore writes, like the rest of the flow.
 *
 * - Duplicates stay harmless: two schedules for one NF-e (an Eventarc
 *   redelivery, a manual resend) both re-gate on the live shipment, and the
 *   second one lands on `ja-processado`.
 * - An enqueue failure is NOT caught: it propagates, the queue retries this
 *   task, and the retry schedules again. Resolving without a successor would
 *   be the silent drop this branch exists to remove.
 * - Past `NFE_UPLOAD_MAX_REAGENDAMENTOS` it stops and logs — no frete stamp,
 *   since no upload was ever attempted (same rule as `shipment-pendente`).
 */
async function reagendarEnvioRetido(
  deps: NfeUploadDeps,
  payload: NfeUploadTaskPayload,
  shipment: MlShipment,
  shipmentId: string,
): Promise<NfeUploadResult> {
  const { pedidoId, nfeId } = payload;
  const feitos = payload.reagendamentos ?? 0;
  const { liberacaoMs } = liberacaoDoEnvio(shipment);
  const liberacaoEm = liberacaoMs == null ? null : new Date(liberacaoMs).toISOString();

  if (feitos >= NFE_UPLOAD_MAX_REAGENDAMENTOS) {
    console.error(
      '[mercado-livre] nfe-upload: envio segue retido pelo ML após o limite de reagendamentos',
      {
        pedidoId,
        nfeId,
        shipmentId,
        reagendamentos: feitos,
        liberacaoEm,
      },
    );
    return { outcome: 'erro-final', motivo: 'shipment-retido-esgotado' };
  }

  const scheduleTime = new Date(horarioDoReagendamento(liberacaoMs, deps.nowMs));
  await deps.scheduler.enqueue({ pedidoId, nfeId, reagendamentos: feitos + 1 }, { scheduleTime });
  console.warn('[mercado-livre] nfe-upload: envio retido pelo ML — upload agendado', {
    pedidoId,
    nfeId,
    shipmentId,
    liberacaoEm,
    agendadoPara: scheduleTime.toISOString(),
    reagendamentos: feitos + 1,
  });
  return { outcome: 'agendado', motivo: 'shipment-retido' };
}

/* --------------------- 2027 import flow: what ML holds ---------------------- */

/**
 * ML's chave, only when it arrived as a STRING in the shared `CHAVE_NFE_REGEX`
 * format — which admits the alphanumeric CNPJ body, so those issuers stay
 * comparable. A JSON number cannot hold 44 digits (nor letters) exactly.
 */
function chaveFiscalDaNota(nota: MlShipmentInvoice): string | null {
  const k = nota.fiscal_key;
  return typeof k === 'string' && CHAVE_NFE_REGEX.test(k) ? k : null;
}

/**
 * Before a Flex / Turbo / ME1 upload: does ML already hold a note for this
 * shipment? `null` = nothing there, go ahead and POST.
 *
 *  - 404 → nothing imported yet;
 *  - a note with THIS chave → `ja-enviado` (redundant task, manual resend);
 *  - a note with ANOTHER chave → logged + frete stamped, never a POST: a second
 *    original on the same shipment is not ours to decide (the replacement is
 *    `PUT /shipment_invoice/{id}`), and the operator must see it;
 *  - a note whose chave cannot be compared (missing, or a bare JSON number) →
 *    `ja-enviado`: something is there, and re-POSTing it could only earn
 *    `duplicated_fiscal_key`, which the POST ladder reads as a REJECTION;
 *  - 429 / 5xx / network → transient `consulta-nota` (pre-POST: never stamps);
 *  - any other 4xx → proceed: ML did not say a note exists, and a duplicate
 *    POST still lands on `shipment_invoice_already_saved` → `ja-enviado`.
 */
async function notaJaImportadaNoEnvio(
  deps: NfeUploadDeps,
  api: MercadoLivreApi,
  xml: string,
  ctx: { pedidoId: string; nfeId: string; shipmentId: string },
): Promise<NfeUploadResult | null> {
  let nota: MlShipmentInvoice;
  try {
    nota = await api.getShipmentInvoiceData(ctx.shipmentId);
  } catch (err) {
    if (err instanceof MercadoLivreReauthRequiredError) {
      console.error('[mercado-livre] nfe-upload: credencial morta na consulta da nota do envio', {
        ...ctx,
        error: err.message,
      });
      return { outcome: 'erro-deterministico', motivo: 'reauth' };
    }
    if (err instanceof MercadoLivreHttpError) {
      if (err.status === 404) return null;
      if (err.status === 429 || err.status >= 500) {
        throw new NfeUploadTransientError(
          'consulta-nota',
          `Falha transitória ao consultar a nota do shipment ${ctx.shipmentId}: HTTP ${err.status}`,
        );
      }
      console.warn(
        '[mercado-livre] nfe-upload: consulta da nota do envio recusada — seguindo com o envio',
        {
          ...ctx,
          status: err.status,
          body: err.body,
        },
      );
      return null;
    }
    if (err instanceof MercadoLivreNetworkError) {
      throw new NfeUploadTransientError(
        'consulta-nota',
        `Falha de rede ao consultar a nota do shipment ${ctx.shipmentId}: ${err.message}`,
      );
    }
    throw err;
  }

  if (nota.id == null && nota.fiscal_key == null) return null;
  const noMl = chaveFiscalDaNota(nota);
  const nossa = extractChaveNfeProc(xml);
  if (noMl != null && nossa != null && noMl !== nossa) {
    console.error('[mercado-livre] nfe-upload: o envio já tem OUTRA NF-e importada no ML', {
      ...ctx,
      invoiceId: nota.id ?? null,
      chaveNoMl: noMl,
      chaveDaNfe: nossa,
    });
    await stampFreteErro(deps.db, ctx.pedidoId, ctx.shipmentId, millisToMicros(deps.nowMs));
    return { outcome: 'erro-deterministico', motivo: 'outra-nfe-no-envio' };
  }
  return { outcome: 'ja-enviado', motivo: 'ja-importada' };
}

/* ------------------------------ frete stamp --------------------------------- */

/**
 * Stamp `freteInicial.estado = 'error'` (+ `ultimaModificacao`) on the
 * pedido — single-read transaction (orderShipmentImport.ts shape). Guards
 * re-check the TX-FRESH pedido (it may have changed since the task's read):
 * pedido gone → warn + skip; frete gone → silent skip; frete owned by another
 * integradora → warn + skip (never stamp a frete we don't own); externalId
 * divergence → warn but stamp anyway. Error DETAIL stays in Cloud Logging.
 */
async function stampFreteErro(
  db: Firestore,
  pedidoId: string,
  shipmentId: string | null,
  nowUs: number,
): Promise<void> {
  await db.runTransaction(async (tx: Transaction) => {
    const ref = pedidoCollection.docRef(db, {}, pedidoId);
    const snap = await tx.get(ref);
    if (!snap.exists) {
      console.warn('[mercado-livre] nfe-upload: pedido sumiu antes do stamp de erro no frete', {
        pedidoId,
      });
      return;
    }
    const pedido = pedidoCollection.parseRead(
      snap.data() ?? {},
      pedidoCollection.docPath({}, pedidoId),
    );
    const frete = pedido.freteInicial;
    if (frete == null) return;
    if (frete.externalOptionIntegracao !== INTEGRACAO_FRETE.mercadoLivre) {
      console.warn(
        '[mercado-livre] nfe-upload: frete pertence a outra integradora — stamp de erro ignorado',
        { pedidoId, externalOptionIntegracao: frete.externalOptionIntegracao },
      );
      return;
    }
    if (shipmentId != null && String(frete.externalId) !== String(shipmentId)) {
      console.warn(
        '[mercado-livre] nfe-upload: externalId divergente do freteInicial armazenado — stampando mesmo assim',
        { pedidoId, shipmentId, storedExternalId: frete.externalId },
      );
    }
    tx.update(
      ref,
      pedidoCollection.parseMerge({
        freteInicial: { ...frete, estado: ESTADO_FRETE.error },
        // Wall clock, monotonic. NOT `lastMarketplaceUpdate`: that is the ML
        // ORDER-clock watermark and the order import is its single writer
        // (#791/O15) — this stamp records that WE modified the doc, which is
        // exactly what `ultimaModificacao` means everywhere else in the repo.
        ultimaModificacao: maiorUsNfe(coerceToMicros(pedido.ultimaModificacao), nowUs),
      }),
    );
  });
}

/* --------------------------------- helpers ---------------------------------- */

function asPlainRecord(v: unknown): Record<string, unknown> | null {
  return v != null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}
