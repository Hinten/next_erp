/**
 * Typed errors raised by the HTTP `NFeHttpClient`. Each maps to a
 * specific failure shape `apps/nfe`'s route layer surfaces — the
 * client narrows the HTTP status code into one of these so callers
 * (e.g. `apps/web`) can branch on `err instanceof <X>` without
 * inspecting numeric codes.
 *
 * The base class `NFeHttpError` carries the raw status + body so
 * generic "unexpected" cases still surface diagnostics.
 */

/** Base — every HTTP-originated error is at least this. */
export class NFeHttpError extends Error {
  public readonly status: number;
  public readonly body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'NFeHttpError';
    this.status = status;
    this.body = body;
  }
}

/** 400 — malformed request body / query (Zod parse failure). */
export class NFeBadRequestError extends NFeHttpError {
  constructor(message: string, body: unknown) {
    super(message, 400, body);
    this.name = 'NFeBadRequestError';
  }
}

/** 401 / 403 — missing / invalid / unauthorized Firebase ID token. */
export class NFeAuthError extends NFeHttpError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = 'NFeAuthError';
  }
}

/** 404 — Pedido not found in Firestore. */
export class NFePedidoNotFoundError extends NFeHttpError {
  public readonly pedidoId: string;
  constructor(pedidoId: string, body: unknown) {
    super(`Pedido not found: ${pedidoId}`, 404, body);
    this.name = 'NFePedidoNotFoundError';
    this.pedidoId = pedidoId;
  }
}

/** 409 — `bloquearEmissaoNFe` flag is set on the Pedido. */
export class NFeBlockedError extends NFeHttpError {
  public readonly pedidoId: string;
  constructor(pedidoId: string, body: unknown) {
    super(`Pedido ${pedidoId} has bloquearEmissaoNFe set`, 409, body);
    this.name = 'NFeBlockedError';
    this.pedidoId = pedidoId;
  }
}

/**
 * 409 — inutilização aborted by the pre-check: a número in the requested range
 * belongs to an already-authorized NF-e, so sending the `inutNFe` would be
 * consumo indevido. Shares the 409 status with `NFeBlockedError` but is
 * disambiguated by the body marker `code === 'INUTILIZACAO_ABORTED'`.
 */
export class NFeInutilizacaoAbortedError extends NFeHttpError {
  constructor(message: string, body: unknown) {
    super(message, 409, body);
    this.name = 'NFeInutilizacaoAbortedError';
  }
}

/**
 * 422 — inutilização refused BEFORE any SEFAZ contact: the filial is in AC, BA
 * or SP, where Ajuste SINIEF nº 40/2026 ends the Pedido de Inutilização from
 * 01/11/2026. Marked by the body `code === 'INUTILIZACAO_NAO_SE_APLICA'`, so it
 * is never read as an `NFeRejectedError` (it carries no cStat). The message is
 * the route's pt-BR explanation, ready to show.
 */
export class NFeInutilizacaoNaoSeAplicaError extends NFeHttpError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = 'NFeInutilizacaoNaoSeAplicaError';
  }
}

/**
 * 422 — SEFAZ accepted the request but REJECTED the document
 * (`estado='rejeitada'`). The full emit result is attached for
 * caller inspection (the `cStat` + `xMotivo` are the actionable
 * diagnostics). Distinct from `NFeServerError` because this is the
 * happy-path-of-an-unhappy-outcome — the orchestrator did its job
 * end-to-end; SEFAZ said no.
 */
export class NFeRejectedError extends NFeHttpError {
  public readonly cStat: string;
  public readonly xMotivo: string;
  constructor(cStat: string, xMotivo: string, body: unknown) {
    super(`SEFAZ rejected: cStat=${cStat} ${xMotivo}`, 422, body);
    this.name = 'NFeRejectedError';
    this.cStat = cStat;
    this.xMotivo = xMotivo;
  }
}

/** A numeric field of a coded error body, or null. */
function numeroDoCorpo(body: unknown, campo: string): number | null {
  if (body === null || typeof body !== 'object' || !(campo in body)) return null;
  const v: unknown = (body as Record<string, unknown>)[campo];
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

/**
 * 409 from `POST /carta-correcao` with `code === 'CCE_EM_ANDAMENTO'` (#1676): a
 * carta of this NF-e is still being sent to SEFAZ — or its 573 is being
 * verified — so the server sent NOTHING. Not a failure and not a rejection:
 * the outcome lands on the in-flight record (the history list shows it). The
 * message is the route's pt-BR text, ready to show. Never retried — a 409 is
 * not in `isRetryableNFeHttpError`'s set.
 */
export class NFeCartaCorrecaoEmAndamentoError extends NFeHttpError {
  /** The sequence the in-flight carta holds (null if the body omitted it). */
  public readonly nSeqEvento: number | null;
  constructor(message: string, body: unknown) {
    super(message, 409, body);
    this.name = 'NFeCartaCorrecaoEmAndamentoError';
    this.nSeqEvento = numeroDoCorpo(body, 'nSeqEvento');
  }
}

/**
 * 409 from `POST /desvincular`: "Desvincular NF-e" refused to move the note,
 * and wrote NOTHING. `code` says why (`NFE_EM_PROCESSAMENTO`, `NFE_ALTERADA`,
 * `CCE_PENDENTE`, `PEDIDO_E_COPIA`, `NFE_SUBCOLECAO_DESCONHECIDA`,
 * `COPIA_INCONSISTENTE` — `NFeDesvinculoError` in apps/nfe); the message is the
 * route's pt-BR text, ready to show. Its own class because the generic 409 is
 * the emit block (`NFeBlockedError`). Never retried.
 */
export class NFeDesvinculoRecusadoError extends NFeHttpError {
  public readonly code: string | null;
  constructor(message: string, body: unknown) {
    super(message, 409, body);
    this.name = 'NFeDesvinculoRecusadoError';
    const code =
      body !== null && typeof body === 'object' && 'code' in body
        ? (body as { code: unknown }).code
        : null;
    this.code = typeof code === 'string' ? code : null;
  }
}

/**
 * 422 from `POST /carta-correcao` with `code === 'CCE_SEQUENCIA_OCUPADA'`
 * (#1676): SEFAZ answered 573 — it already holds that sequence for a carta the
 * ERP does not know. A subclass of `NFeRejectedError` (cStat 573), but its
 * `message` is the route's pt-BR EXPLANATION (a new carta replaces the
 * previous one, so it must carry every correction), which a caller should show
 * instead of the bare `cStat — xMotivo`.
 */
export class NFeCartaCorrecaoSequenciaOcupadaError extends NFeRejectedError {
  /** The highest CC-e sequence SEFAZ is known to hold (null if the body omitted it). */
  public readonly nSeqEventoSefazMax: number | null;
  constructor(message: string, xMotivo: string, body: unknown) {
    super('573', xMotivo, body);
    this.message = message;
    this.name = 'NFeCartaCorrecaoSequenciaOcupadaError';
    this.nSeqEventoSefazMax = numeroDoCorpo(body, 'nSeqEventoSefazMax');
  }
}

/**
 * 422 from the DANFE artifact endpoint (`GET /api/nfe/danfe`) — the NF-e is
 * **not renderable**: it never reached an authorizable estado
 * (aprovada / cancelada) or has no persisted procNFe. Distinct from
 * `NFeRejectedError`: this is a presentation precondition, not a SEFAZ
 * rejection, so it carries no `cStat` — callers must not treat it as one.
 */
export class NFeDanfeUnavailableError extends NFeHttpError {
  constructor(message: string, body: unknown) {
    super(message, 422, body);
    this.name = 'NFeDanfeUnavailableError';
  }
}

/**
 * Per-filial A1 certificate UPLOAD failure (`POST /api/nfe/certificado`) —
 * a client-side cert problem (wrong password, invalid/malformed PFX, CNPJ
 * mismatch, expired cert). The route returns these as **422** with a pt-BR
 * `error` message + a stable `code`. This is deliberately distinct from
 * `NFeRejectedError`: the upload **never contacts SEFAZ**, so its 422 must NOT
 * be surfaced as a "SEFAZ rejected" outcome. The message is the route's
 * pt-BR text, ready to show to the user.
 */
export class NFeCertificateError extends NFeHttpError {
  /** Stable code from the route body (e.g. `CERT_INVALIDO`, `CERT_EXPIRADO`, `CNPJ_DIVERGENTE`). */
  public readonly code?: string;
  constructor(message: string, status: number, body: unknown, code?: string) {
    super(message, status, body);
    this.name = 'NFeCertificateError';
    if (code !== undefined) this.code = code;
  }
}

/**
 * 503 — `apps/nfe` reports `getNFeRuntime()` failed. Usually cert
 * load, cert expiry, or SEFAZ TLS chain missing. The body's `error`
 * field carries the specific reason.
 */
export class NFeRuntimeNotReadyError extends NFeHttpError {
  constructor(message: string, body: unknown) {
    super(`NF-e runtime not ready: ${message}`, 503, body);
    this.name = 'NFeRuntimeNotReadyError';
  }
}

/** 5xx other than 503 — internal `apps/nfe` failure. */
export class NFeServerError extends NFeHttpError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = 'NFeServerError';
  }
}

/**
 * Network-level failure within the first seconds of a request — DNS, connection
 * refused, a CORS refusal, a connection dropped while the body was still
 * arriving. No complete response arrived. ⚠️ That does NOT prove the route never
 * RAN — a connection can drop after the request left — which is why
 * `withNFeRetry` states per endpoint whether a re-send is safe instead of
 * trusting this class. A failure that arrives LATE is an `NFeTimeoutError`.
 */
export class NFeNetworkError extends Error {
  public override readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'NFeNetworkError';
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * The request's OUTCOME IS UNKNOWN (#1094): this client's own deadline expired
 * (`origem: 'prazo'`), or the platform gateway gave up on the request
 * (`origem: 'gateway'`) — read as a 504 no route of ours wrote when the caller
 * can see the status, and in a cross-origin browser (where that 504 carries no
 * CORS headers) as a network failure after the request had been in flight past
 * `LIMIAR_FALHA_TARDIA_MS`.
 *
 * ⚠️ Either way `apps/nfe` may still be running it — no route observes a client
 * abort, and Cloud Run keeps processing after its own 504 — so an emission may
 * still be talking to SEFAZ. That is why `isRetryableNFeHttpError` returns
 * `false` for it: a re-POST now would overlap the live run.
 *
 * ⚠️ A SUBCLASS of `NFeNetworkError`, never a sibling: every NF-e catch site in
 * `apps/web` narrows on `NFeHttpError || NFeNetworkError` and rethrows anything
 * else, so a sibling would land as an unhandled rejection. Code that wants the
 * distinct copy puts an `NFeTimeoutError` arm BEFORE its `NFeNetworkError` arm.
 */
export class NFeTimeoutError extends NFeNetworkError {
  public readonly origem: 'prazo' | 'gateway';
  /** The deadline that expired; `null` for a gateway 504 (the platform's clock, not ours). */
  public readonly timeoutMs: number | null;
  /** The client method that timed out (`'emitir'`, `'danfe'`, …). */
  public readonly operacao: string;
  constructor(
    message: string,
    detalhes: {
      readonly origem: 'prazo' | 'gateway';
      readonly timeoutMs: number | null;
      readonly operacao: string;
    },
    cause?: unknown,
  ) {
    super(message, cause);
    this.name = 'NFeTimeoutError';
    this.origem = detalhes.origem;
    this.timeoutMs = detalhes.timeoutMs;
    this.operacao = detalhes.operacao;
  }
}

/**
 * The route answered 2xx and the body was not the shape this client claims —
 * the wrong fields, no body at all, or not JSON.
 *
 * ⚠️ Nothing here describes what WE send: it is a client-side `Error`, and
 * `status` records the 2xx the ROUTE sent us. That combination is the point —
 * an empty 200 on `/api/nfe/emitir` used to become `null as NFeEmitResult`,
 * asserting an authorized nota with no chave, no nRec and no cStat.
 *
 * ⚠️ A subclass of `NFeHttpError`, so every caller that narrows to that family
 * (and rethrows anything else) keeps working. `body` is deliberately `null`:
 * on this path the body is a FISCAL result, and the failing field names carry
 * the whole diagnostic — the same reasoning as `MelhorEnvioSchemaError`.
 */
export class NFeSchemaError extends NFeHttpError {
  /** Field PATHS that failed, never values. */
  public readonly campos: string[];
  constructor(message: string, status: number, campos: string[]) {
    super(message, status, null);
    this.name = 'NFeSchemaError';
    this.campos = campos;
  }
}

/**
 * A document failed the SEFAZ XSD inside `apps/nfe` — the route answered with
 * `code: 'NFeXsdValidationError'` (a 500 today). The document may be OUR request
 * (checked before any SEFAZ contact) or SEFAZ's REPLY (Consulta Cadastro, #1602).
 *
 * ⚠️ Deliberately NOT an `NFeServerError`, although the status is a 5xx. The
 * failure is DETERMINISTIC — a retry replays the same document — and for a reply
 * it is worse than useless: every retry re-runs the route, which POSTs to SEFAZ
 * again. `isRetryableNFeHttpError` therefore returns `false`, so `withNFeRetry`
 * makes exactly one attempt instead of a SEFAZ burst.
 */
export class NFeXsdValidationFailedError extends NFeHttpError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = 'NFeXsdValidationFailedError';
  }
}

/**
 * Is this NF-e client error transient (worth a client-side retry)? `true` only
 * for the three non-deterministic failures: a dropped connection
 * (`NFeNetworkError`), a 5xx (`NFeServerError`), or the runtime-not-ready 503
 * (`NFeRuntimeNotReadyError`). Every deterministic error — bad request, auth,
 * SEFAZ rejection, not-found, blocked, cert, inutilização-aborted, DANFE
 * unavailable, a document that failed the SEFAZ XSD — returns `false`: retrying
 * would just replay the same failure.
 *
 * ⚠️ **A timeout is never retryable (#1094), although it IS an
 * `NFeNetworkError`.** It says the request outlived its deadline — ours, or the
 * platform's (a gateway 504) — and `apps/nfe` may still be running it. A retry
 * 200–800 ms later would overlap that live run: for `emitir` the second request
 * retransmits the stored bytes while the first is still waiting on SEFAZ. It
 * would also triple the wait on a read, since the budget was already spent.
 * The check sits FIRST because the subclass would otherwise match the
 * `NFeNetworkError` arm below — the same shape as the #1602 XSD exclusion.
 *
 * Pure + dependency-free (only `instanceof`), so the `./http-provider` subpath
 * stays browser-safe. Callers in `apps/web` feed this to `retryAsync`.
 * NOTE: an endpoint that is NOT idempotent (e.g. `cartaCorrecao`, which
 * increments `nSeqEvento` per send) must NOT use this — only retry its
 * pre-send-503 (`NFeRuntimeNotReadyError`).
 */
export function isRetryableNFeHttpError(err: unknown): boolean {
  if (err instanceof NFeTimeoutError) return false;
  return (
    err instanceof NFeNetworkError ||
    err instanceof NFeServerError ||
    err instanceof NFeRuntimeNotReadyError
  );
}
