/**
 * The ONE place `apps/web` turns a callable's failure into something a screen can
 * branch on (#2264). Every client of the callables that replaced the deleted
 * `apps/integrations` HTTP routes goes through {@link chamarCallable}: the access
 * administration (`@/lib/admin/users`) and the product assistant
 * (`@/lib/produtos/assistente/client`). Each supplies only its own wording
 * ({@link TextosCallable}); the mapping itself is not repeated anywhere.
 *
 * The server side of the contract: a refusal the function maps is an
 * `HttpsError` whose message is the text the operator reads and whose `details`
 * carries `{ status, code }` — the old route's HTTP status and code — plus, for
 * the access callables, `operationId`.
 *
 * ⚠️ The error classes keep the `AdminClient*` names they were born with (the
 * access screens branch on them, and the assistant screens caught the very same
 * classes when both clients still shared the old `fetch` helper). They now
 * describe ANY callable client here, not just the administration one.
 */

import { z } from 'zod';
import { FirebaseError } from 'firebase/app';
import { FunctionsError, httpsCallable, type HttpsCallableOptions } from 'firebase/functions';
import { camposInvalidos, resumirCampos } from '@delfrance/core/wire';
import { getFirebaseFunctions } from '@/lib/firebase/client';

/**
 * The callable refused, with a status the UI can branch on.
 *
 * ⚠️ `status` is the old HTTP API's status, carried in the callable error's
 * `details` for everything the server maps. Framework refusals carry no details
 * (an expired token, a malformed request); for those `status` is derived from
 * the callable code and `code` is that code.
 */
export class AdminClientHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    readonly operationId: string | null = null,
  ) {
    super(message);
    this.name = 'AdminClientHttpError';
  }
}

/**
 * The call never got a structured answer: a network failure, a CORS refusal, a
 * client-side timeout, or an unhandled server error. The Functions SDK reports
 * all of them as `internal` / `unavailable` / `deadline-exceeded` with no
 * details, and cannot tell them apart.
 */
export class AdminClientNetworkError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'AdminClientNetworkError';
  }
}

/** The callable answered with something that is not the shape we claimed. */
export class AdminClientRespostaInvalidaError extends AdminClientHttpError {
  constructor(
    message: string,
    status: number,
    /** Field PATHS that failed, never values. */
    readonly campos: string[],
  ) {
    super(message, status, 'RESPOSTA_INVALIDA');
    this.name = 'AdminClientRespostaInvalidaError';
  }
}

/** What each client says in its own words; everything else is shared. */
export interface TextosCallable {
  /** Who refused, as the subject of a sentence: `O serviço de administração`. */
  servico: string;
  /** No structured answer reached us; `codigo` is the SDK's `functions/…` code. */
  semResposta: (codigo: string) => string;
  /** The answer had the wrong shape; `campos` is already summarized. */
  respostaInvalida: (campos: string) => string;
}

/**
 * The server's mapped `HttpsError.details`; absent on the framework's own
 * refusals. `operationId` exists only on the access callables' errors.
 */
const detalhesSchema = z.object({
  status: z.number(),
  code: z.string(),
  operationId: z.string().nullable().default(null),
});

/** No structured answer reached us (see {@link AdminClientNetworkError}). */
const SEM_RESPOSTA: ReadonlySet<string> = new Set([
  'functions/internal',
  'functions/unavailable',
  'functions/deadline-exceeded',
]);

/** The inverse of the servers' status → code tables, for a refusal that carries no status. */
const STATUS_DO_CODIGO: Readonly<Record<string, number>> = {
  'functions/invalid-argument': 400,
  'functions/unauthenticated': 401,
  'functions/permission-denied': 403,
  'functions/not-found': 404,
  'functions/aborted': 409,
  'functions/failed-precondition': 422,
};

/**
 * The SDK appends the HTTP status to the server's message (`… [409]`); the
 * operator reads the server's sentence, the status stays on the error object.
 */
function semStatusHttp(message: string): string {
  return message.replace(/ \[\d{3}\]$/, '');
}

/**
 * The framework's own refusal an operator can actually meet, in Portuguese: the
 * callable wrapper rejects an invalid or expired ID token BEFORE the handler runs,
 * with the English `Unauthenticated` and no details. The other detail-less codes
 * (a malformed envelope, `Bad Request`) are SDK bugs, shown as they came.
 */
const MOTIVO_DO_FRAMEWORK: Readonly<Record<string, string>> = {
  'functions/unauthenticated': 'a sessão expirou ou não é válida — entre novamente',
};

/**
 * Drop `undefined` object keys at every depth — what the old `JSON.stringify`
 * body did. The callable SDK encodes `undefined` as `null` instead, and a server
 * schema's `.default()` fills only `undefined` (and a strict optional refuses
 * `null`), so a stray `undefined` would turn an accepted call into a refusal.
 */
export function semUndefined<T>(valor: T): T {
  if (Array.isArray(valor)) return valor.map((item: unknown) => semUndefined(item)) as T;
  if (valor === null || typeof valor !== 'object') return valor;
  const proto: unknown = Object.getPrototypeOf(valor);
  if (proto !== Object.prototype && proto !== null) return valor;
  return Object.fromEntries(
    Object.entries(valor)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, semUndefined(v)]),
  ) as T;
}

function erroDoCallable(
  err: FirebaseError,
  textos: TextosCallable,
): AdminClientHttpError | AdminClientNetworkError {
  const detalhes = detalhesSchema.safeParse(err instanceof FunctionsError ? err.details : null);
  if (detalhes.success)
    return new AdminClientHttpError(
      semStatusHttp(err.message),
      detalhes.data.status,
      detalhes.data.code,
      detalhes.data.operationId,
    );
  if (SEM_RESPOSTA.has(err.code))
    return new AdminClientNetworkError(textos.semResposta(err.code), err);
  const motivo = MOTIVO_DO_FRAMEWORK[err.code] ?? semStatusHttp(err.message);
  return new AdminClientHttpError(
    `${textos.servico} recusou a chamada (${err.code}): ${motivo}`,
    STATUS_DO_CODIGO[err.code] ?? 500,
    err.code,
  );
}

/**
 * Call one callable and validate its answer.
 *
 * A `FirebaseError` becomes {@link AdminClientHttpError} or
 * {@link AdminClientNetworkError}; anything else (a missing
 * `NEXT_PUBLIC_FUNCTIONS_REGION`, a bug) propagates untouched. A callable cannot
 * be aborted: a screen that stops waiting must ignore the late answer itself.
 */
export async function chamarCallable<Req, S extends z.ZodType>(
  nome: string,
  dados: Req,
  schema: S,
  textos: TextosCallable,
  opcoes?: HttpsCallableOptions,
): Promise<z.infer<S>> {
  let data: unknown;
  try {
    const callable = httpsCallable<Req, unknown>(getFirebaseFunctions(), nome, opcoes);
    data = (await callable(semUndefined(dados))).data;
  } catch (err) {
    if (err instanceof FirebaseError) throw erroDoCallable(err, textos);
    throw err;
  }
  const leitura = schema.safeParse(data);
  if (leitura.success) return leitura.data;
  const campos = camposInvalidos(leitura.error.issues);
  throw new AdminClientRespostaInvalidaError(
    textos.respostaInvalida(resumirCampos(campos)),
    200,
    campos,
  );
}
