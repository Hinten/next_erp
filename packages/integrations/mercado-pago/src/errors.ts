/**
 * Typed error hierarchy for the Mercado Pago integration. Every `catch` in
 * this package narrows on one of these (or a known platform error) and rethrows
 * anything else — no generic catch (repo rule). Callers branch on `instanceof`
 * to map to HTTP responses / re-auth prompts.
 */

/** Base class for every error this package raises. */
export class MercadoPagoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MercadoPagoError';
  }
}

/** A non-2xx response from a Mercado Pago REST endpoint. */
export class MercadoPagoHttpError extends MercadoPagoError {
  constructor(
    message: string,
    readonly status: number,
    /** The parsed error body, when JSON; the raw text otherwise. */
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'MercadoPagoHttpError';
  }
}

/** A response that did not match the expected Zod schema (MP changed a field). */
export class MercadoPagoValidationError extends MercadoPagoError {
  constructor(
    message: string,
    readonly issues: unknown,
  ) {
    super(message);
    this.name = 'MercadoPagoValidationError';
  }
}

/**
 * OUR OWN outbound body failed its strict request schema (`requests.ts`), so
 * nothing was sent. It is a bug on this side — a builder emitting a field Mercado
 * Pago's contract does not have, a string where a number belongs, a date with a
 * `Z` — never something the operator can fix, which is why `respond.ts` answers it
 * with the generic 500 `MP_ERROR` (any unknown {@link MercadoPagoError} subclass).
 *
 * ⚠️ The MESSAGE lists field PATHS only, never a value (the #1015 discipline of
 * {@link MercadoPagoValidationError}): the body of a preference can carry a payer's
 * e-mail, CPF and phone, and the message is what reaches a log line. An unknown
 * key is reported by its NAME (`notification_url`), which is code, not data.
 */
export class MercadoPagoRequestError extends MercadoPagoError {
  constructor(
    message: string,
    /** Invalid field paths, dot-joined (`items.0.unit_price`); `(raiz)` for the body itself. */
    readonly campos: readonly string[] = [],
  ) {
    super(message);
    this.name = 'MercadoPagoRequestError';
  }
}

/**
 * The stored grant is dead — `invalid_grant` on either the code exchange (the
 * authorization code is expired or already used) or a refresh (the refresh
 * token is expired, revoked, or already used), or a `401` from the REST API
 * (the access token was rejected), or no credential at all. The account must
 * complete the OAuth consent flow again; a plain retry won't fix it.
 *
 * ⚠️ `reason` is about the CREDENTIAL, not the grant type: `requestToken` raises
 * `'refresh_failed'` for an `invalid_grant` on a **code exchange** too, so it does
 * not tell you whether an authorization code or a refresh token died. The caller
 * knows which flow it started — infer it there, not from this field.
 *
 * `status`/`body` carry the MP response when there was one. They exist because
 * `invalid_grant` is the most common OAuth failure and dropping them left the
 * caller unable to tell an expired code from a `redirect_uri` mismatch. Both are
 * null when the error is raised without a response — e.g. `'no_token'`.
 */
export class MercadoPagoReauthRequiredError extends MercadoPagoError {
  constructor(
    readonly reason: 'no_token' | 'refresh_failed',
    message: string,
    readonly status: number | null = null,
    /** The parsed error body, when JSON; the raw text otherwise. */
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = 'MercadoPagoReauthRequiredError';
  }
}

/**
 * An identifier that cannot be ONE path segment of a Mercado Pago URL — empty,
 * `.` or `..` — refused before any request is built or a token is read.
 *
 * Like {@link MercadoPagoRequestError} the failure is ours and nothing was
 * sent, so `respond.ts` answers it with the generic 500 `MP_ERROR`: the ids
 * that reach a path come from stored documents and Mercado Pago's own
 * responses, never from something an operator typed.
 *
 * ⚠️ Carries the parameter's NAME and never its VALUE.
 */
export class MercadoPagoPathParamError extends MercadoPagoError {
  constructor(
    /** Which parameter was refused (`'paymentId'`, `'preferenceId'`). */
    readonly param: string,
  ) {
    super(`Identificador inválido para o Mercado Pago: ${param}.`);
    this.name = 'MercadoPagoPathParamError';
  }
}

/** A network-level failure reaching Mercado Pago (fetch threw). */
export class MercadoPagoNetworkError extends MercadoPagoError {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'MercadoPagoNetworkError';
  }
}
