/**
 * Typed errors for the Melhor Envio core. Callers branch on
 * `err instanceof <X>` (CLAUDE.md rule 6) — the `apps/melhor-envio` route
 * layer maps these to HTTP status codes (e.g. ReauthRequired → 409).
 */
import type { OperacaoMelhorEnvio } from './prazos';
import type { SituacaoEtiqueta } from './situacaoEtiqueta';

/** Base — every ME-originated failure is at least this. */
export class MelhorEnvioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MelhorEnvioError';
  }
}

/**
 * Which Melhor Envio call a transport-level error came from: a `MelhorEnvioApi`
 * method, `'token'` for `POST /oauth/token`, or `null` when the thrower did not
 * say (an error built outside this package's transports).
 *
 * It exists because one API call can make TWO requests — `request()` asks
 * `getAccessToken()` first, which may refresh the token — and a caller deciding
 * whether a PAID step's money moved must not mistake a failed token refresh
 * (nothing was sent to `checkout`) for a failed checkout (#1677).
 */
export type OrigemChamadaMelhorEnvio = OperacaoMelhorEnvio | 'token' | null;

/**
 * A non-2xx HTTP response from the ME API (other than the specialized
 * cases below). Carries the raw status + parsed/raw body for diagnostics.
 */
export class MelhorEnvioHttpError extends MelhorEnvioError {
  public readonly status: number;
  public readonly body: unknown;
  /** Which call answered it — see {@link OrigemChamadaMelhorEnvio}. */
  public readonly operacao: OrigemChamadaMelhorEnvio;
  constructor(
    message: string,
    status: number,
    body: unknown,
    operacao: OrigemChamadaMelhorEnvio = null,
  ) {
    super(message);
    this.name = 'MelhorEnvioHttpError';
    this.status = status;
    this.body = body;
    this.operacao = operacao;
  }
}

/**
 * `422` — ME accepted the request shape but rejected its contents
 * (e.g. invalid CEP). `errors` is the field → messages map ME returns.
 */
export class MelhorEnvioValidationError extends MelhorEnvioError {
  public readonly errors: Record<string, string[]>;
  public readonly body: unknown;
  constructor(message: string, errors: Record<string, string[]>, body: unknown) {
    super(message);
    this.name = 'MelhorEnvioValidationError';
    this.errors = errors;
    this.body = body;
  }
}

/**
 * The account must be (re)connected via OAuth — there is no usable token.
 * Raised when:
 *  - no token doc exists yet (`reason: 'no_token'`), or
 *  - the refresh grant was rejected (`reason: 'refresh_failed'`) — ME
 *    refresh tokens expire after 45 days, after which only a fresh
 *    authorization-code flow recovers access.
 *
 * The route layer maps this to HTTP 409 `{ code: 'ME_REAUTH' }` so the
 * UI can prompt "reconecte a conta".
 */
export class MelhorEnvioReauthRequiredError extends MelhorEnvioError {
  public readonly reason: 'no_token' | 'refresh_failed';
  public readonly body: unknown;
  public readonly status: number | null;
  constructor(
    reason: 'no_token' | 'refresh_failed',
    message: string,
    body?: unknown,
    status: number | null = null,
  ) {
    super(message);
    this.name = 'MelhorEnvioReauthRequiredError';
    this.reason = reason;
    this.body = body;
    this.status = status;
  }
}

/**
 * A **200 whose body did not match the expected schema** — ME answered OK and we
 * cannot use the payload.
 *
 * Deliberately NOT `MelhorEnvioValidationError`: that one means ME's own `422`
 * field-errors payload and the route layer maps it to HTTP 422
 * (`apps/melhor-envio/lib/freight/respond.ts`). Conflating the two would turn a
 * broken upstream response into a "your input was invalid" 422.
 *
 * Before this existed, `oauth.ts` called `tokenResponseSchema.parse()` and a
 * malformed 200 escaped as a bare `ZodError` — which `isMelhorEnvioError` rejects,
 * so the OAuth callback rethrew it and the browser got an unhandled 500 instead of
 * a redirect it could explain.
 *
 * `issues` holds the Zod issues. ⚠️ Callers logging them must take PATHS and CODES
 * only: an issue can carry the inspected input, and on the token path that input is
 * a token response.
 *
 * ⚠️ It deliberately does **not** carry the offending `body`, unlike its HTTP
 * sibling. On this path the body IS the token response — a 200 that merely lacked a
 * required field still holds a live `access_token` — and no caller ever needs it:
 * the failing field names in `issues` are the whole diagnostic. Attaching it would
 * park a credential on an object that propagates, waiting for the first structured
 * logger that serializes own properties. (`MelhorEnvioHttpError.body` is safe by
 * contrast: it is built only from a non-2xx ERROR response.)
 */
export class MelhorEnvioSchemaError extends MelhorEnvioError {
  public readonly issues: unknown;
  constructor(message: string, issues: unknown) {
    super(message);
    this.name = 'MelhorEnvioSchemaError';
    this.issues = issues;
  }
}

/**
 * A network-level failure reaching Melhor Envio (fetch threw).
 *
 * Exists so a transport failure is distinguishable from "some other ME error":
 * it used to be raised as the bare `MelhorEnvioError` base, which is also what an
 * unmapped error looks like, so no caller could tell a dead network from an
 * unrecognised failure. Mirrors `FreightNetworkError` in `../http-client/errors`.
 */
export class MelhorEnvioNetworkError extends MelhorEnvioError {
  /** Which call failed — see {@link OrigemChamadaMelhorEnvio}. */
  public readonly operacao: OrigemChamadaMelhorEnvio;
  constructor(
    message: string,
    override readonly cause?: unknown,
    operacao: OrigemChamadaMelhorEnvio = null,
  ) {
    super(message);
    this.name = 'MelhorEnvioNetworkError';
    this.operacao = operacao;
  }
}

/**
 * A call to Melhor Envio outlived its deadline (`PRAZO_ME_MS` /
 * `PRAZO_ME_TOKEN_MS`, #1679) and we stopped waiting.
 *
 * ⚠️ The OUTCOME IS UNKNOWN: aborting our side does not stop Melhor Envio from
 * processing the request. On `checkout` that means the label may be paid; the
 * message says so, and the route layer answers `504 { code: 'ME_TIMEOUT' }` so
 * the browser can tell it apart from the platform's own gateway 504.
 *
 * ⚠️ A SUBCLASS of `MelhorEnvioNetworkError`, never a sibling: the OAuth
 * callback classifies a network failure as `'rede'`, and the notification
 * pipeline retries anything it does not recognise as terminal — a timeout must
 * land in both of those buckets without either caller changing.
 */
export class MelhorEnvioTimeoutError extends MelhorEnvioNetworkError {
  /** The `MelhorEnvioApi` method that timed out, or `'token'` for `/oauth/token` — never `null`. */
  declare public readonly operacao: OperacaoMelhorEnvio | 'token';
  public readonly timeoutMs: number;
  constructor(
    message: string,
    detalhes: { readonly operacao: OperacaoMelhorEnvio | 'token'; readonly timeoutMs: number },
    cause?: unknown,
  ) {
    super(message, cause, detalhes.operacao);
    this.name = 'MelhorEnvioTimeoutError';
    this.timeoutMs = detalhes.timeoutMs;
  }
}

export type MotivoEtiquetaTerminal = 'canceled' | 'expired' | 'suspended';

/**
 * The label can't continue through the buy pipeline because Melhor Envio has
 * it in a terminal state — `canceled`, `expired` or `suspended`. Buying again
 * needs a fresh label, and only an explicitly confirmed replacement may create
 * one (`ComprarEtiquetaDeps.substituir`); the route layer maps this to HTTP 409.
 */
export class MelhorEnvioLabelTerminalError extends MelhorEnvioError {
  public readonly reason: MotivoEtiquetaTerminal;
  constructor(reason: MotivoEtiquetaTerminal, message: string) {
    super(message);
    this.name = 'MelhorEnvioLabelTerminalError';
    this.reason = reason;
  }
}

/**
 * The operator confirmed replacing the pedido's label, and Melhor Envio does not
 * report it as cancelled or expired. Raised BEFORE the cart insert: nothing was
 * bought, and the old label is untouched.
 */
export class MelhorEnvioEtiquetaNaoSubstituivelError extends MelhorEnvioError {
  constructor(
    public readonly labelId: string,
    public readonly situacao: SituacaoEtiqueta,
  ) {
    super('A etiqueta do pedido não está cancelada nem expirada no Melhor Envio.');
    this.name = 'MelhorEnvioEtiquetaNaoSubstituivelError';
  }
}
