/**
 * Client for the access-administration callables (`apps/functions/src/access/accessApi.ts`,
 * #2264): `lerAcesso`, `comandarAcesso`, `criarUsuarioAcesso`. The Functions SDK
 * attaches the signed-in user's ID token; the server re-verifies it with
 * revocation checking and applies the cascade-permission guard — the caller
 * cannot grant bits they don't hold.
 *
 * Payloads are typed from the server's own request schemas, and results are
 * parsed with the result schemas the server's tests check its answers against
 * (both in `@delfrance/schemas`' `accessApi.ts`). Results are validated here: a
 * callable answers whatever its deployed version answers, and a type on
 * `res.data` would only be a claim.
 */

import { z } from 'zod';
import { FirebaseError } from 'firebase/app';
import { FunctionsError, httpsCallable, type HttpsCallableOptions } from 'firebase/functions';
import { camposInvalidos, resumirCampos } from '@delfrance/core/wire';
import {
  ACCESS_CALLABLE,
  TIPO_COMANDO_ACESSO,
  accessUidResultSchema,
  type AccessUidResult,
  type ComandarAcessoRequest,
  type CriarUsuarioAcessoRequest,
  type LerAcessoRequest,
} from '@delfrance/schemas';
import { getFirebaseFunctions } from '@/lib/firebase/client';

/**
 * The admin backend refused the call, with a status the UI can branch on.
 *
 * ⚠️ `status` is the old HTTP API's status, carried in the callable error's
 * `details` (`{ status, code, operationId }`) for everything the server maps.
 * Framework refusals carry no details (an expired token, a malformed request);
 * for those `status` is derived from the callable code and `code` is that code.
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

export type CreateUserPayload = Omit<CriarUsuarioAcessoRequest, 'operationId'> & {
  operationId?: string;
};

/** `criarUsuarioAcesso`'s and `recalcularClaims`' answer; `operationId` is the
 * durable operation whose completion confirms the change. */
export type CreateUserResult = AccessUidResult;
export type RefreshClaimsResult = AccessUidResult;

/** Each callable's payload — the server's parse schema's INPUT type. */
type AccessRequest = {
  [ACCESS_CALLABLE.ler]: LerAcessoRequest;
  [ACCESS_CALLABLE.comandar]: ComandarAcessoRequest;
  [ACCESS_CALLABLE.criarUsuario]: CriarUsuarioAcessoRequest;
};

/** `accessCall`'s `HttpsError.details`; absent on the framework's own refusals. */
const detalhesSchema = z.object({
  status: z.number(),
  code: z.string(),
  operationId: z.string().nullable(),
});

/** No structured answer reached us (see {@link AdminClientNetworkError}). */
const SEM_RESPOSTA: ReadonlySet<string> = new Set([
  'functions/internal',
  'functions/unavailable',
  'functions/deadline-exceeded',
]);

/** The inverse of the server's `httpsCode`, for a refusal that carries no status. */
const STATUS_DO_CODIGO: Readonly<Record<string, number>> = {
  'functions/invalid-argument': 400,
  'functions/unauthenticated': 401,
  'functions/permission-denied': 403,
  'functions/not-found': 404,
  'functions/aborted': 409,
  'functions/failed-precondition': 422,
};

/**
 * Drop `undefined` object keys at every depth — what the old `JSON.stringify`
 * body did. The callable SDK encodes `undefined` as `null` instead, and the
 * server's `.default()` fills only `undefined`, so a stray `undefined` (an
 * optional form field, an unset stamp inside `cargo`/`usuario`) would turn an
 * accepted call into `INVALID_INPUT`.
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

function erroDoCallable(err: FirebaseError): AdminClientHttpError | AdminClientNetworkError {
  const detalhes = detalhesSchema.safeParse(err instanceof FunctionsError ? err.details : null);
  if (detalhes.success)
    return new AdminClientHttpError(
      err.message,
      detalhes.data.status,
      detalhes.data.code,
      detalhes.data.operationId,
    );
  if (SEM_RESPOSTA.has(err.code))
    return new AdminClientNetworkError(
      `O serviço de administração não respondeu (${err.code}). Verifique a conexão e tente ` +
        'novamente nesta mesma tela, sem recarregar a página: o reenvio reutiliza a mesma ' +
        'operação, então um pedido que já tenha sido aceito não é duplicado.',
      err,
    );
  return new AdminClientHttpError(
    `O serviço de administração recusou a chamada (${err.code}): ${err.message}`,
    STATUS_DO_CODIGO[err.code] ?? 500,
    err.code,
  );
}

/**
 * Call one access callable and validate its answer.
 *
 * A `FirebaseError` becomes {@link AdminClientHttpError} or
 * {@link AdminClientNetworkError}; anything else (a missing
 * `NEXT_PUBLIC_FUNCTIONS_REGION`, a bug) propagates untouched.
 */
export async function callAccess<N extends keyof AccessRequest, S extends z.ZodType>(
  nome: N,
  dados: AccessRequest[N],
  schema: S,
  opcoes?: HttpsCallableOptions,
): Promise<z.infer<S>> {
  let data: unknown;
  try {
    const callable = httpsCallable<AccessRequest[N], unknown>(getFirebaseFunctions(), nome, opcoes);
    data = (await callable(semUndefined(dados))).data;
  } catch (err) {
    if (err instanceof FirebaseError) throw erroDoCallable(err);
    throw err;
  }
  const leitura = schema.safeParse(data);
  if (leitura.success) return leitura.data;
  const campos = camposInvalidos(leitura.error.issues);
  throw new AdminClientRespostaInvalidaError(
    'O serviço de administração respondeu num formato que este aplicativo não reconhece. ' +
      `Campos inválidos: ${resumirCampos(campos)}. Normalmente isso significa que as funções ` +
      'de acesso e esta tela estão em versões diferentes — recarregue a página e, se continuar, ' +
      'avise o suporte.',
    200,
    campos,
  );
}

/**
 * `criarUsuarioAcesso`. ⚠️ Called with a 130 s timeout: the server runs up to
 * 120 s (`timeoutSeconds`), and at the SDK's 70 s default a slow creation would
 * surface as `deadline-exceeded`, with no operation id, while the server keeps
 * provisioning. The 10 s margin is there because this timer starts before the
 * request leaves and the server's starts when it arrives: at exactly 120 s, an
 * answer sent in the server's last seconds would lose the race.
 */
export function createUser(payload: CreateUserPayload): Promise<CreateUserResult> {
  return callAccess(
    ACCESS_CALLABLE.criarUsuario,
    { ...payload, operationId: payload.operationId ?? crypto.randomUUID() },
    accessUidResultSchema,
    { timeout: 130_000 },
  );
}

export function refreshClaims(uid: string): Promise<RefreshClaimsResult> {
  return callAccess(
    ACCESS_CALLABLE.comandar,
    { tipo: TIPO_COMANDO_ACESSO.recalcularClaims, uid, operationId: crypto.randomUUID() },
    accessUidResultSchema,
  );
}
