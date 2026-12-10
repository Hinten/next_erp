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

import type { z } from 'zod';
import type { HttpsCallableOptions } from 'firebase/functions';
import {
  ACCESS_CALLABLE,
  TIPO_COMANDO_ACESSO,
  accessUidResultSchema,
  type AccessUidResult,
  type ComandarAcessoRequest,
  type CriarUsuarioAcessoRequest,
  type LerAcessoRequest,
} from '@delfrance/schemas';
import { chamarCallable, type TextosCallable } from '@/lib/firebase/callable';

// The transport errors and `semUndefined` live in the shared callable transport
// (`@/lib/firebase/callable`, also used by the product assistant); re-exported so
// the access screens keep importing them from here.
export {
  AdminClientHttpError,
  AdminClientNetworkError,
  AdminClientRespostaInvalidaError,
  semUndefined,
} from '@/lib/firebase/callable';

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

/** The access screens' own words; the mapping is `chamarCallable`'s. */
const TEXTOS_ACESSO: TextosCallable = {
  servico: 'O serviço de administração',
  semResposta: (codigo) =>
    `O serviço de administração não respondeu (${codigo}). Verifique a conexão e tente ` +
    'novamente nesta mesma tela, sem recarregar a página: o reenvio reutiliza a mesma ' +
    'operação, então um pedido que já tenha sido aceito não é duplicado.',
  respostaInvalida: (campos) =>
    'O serviço de administração respondeu num formato que este aplicativo não reconhece. ' +
    `Campos inválidos: ${campos}. Normalmente isso significa que as funções ` +
    'de acesso e esta tela estão em versões diferentes — recarregue a página e, se continuar, ' +
    'avise o suporte.',
};

/**
 * Call one access callable and validate its answer (`chamarCallable`): a
 * `FirebaseError` becomes `AdminClientHttpError` (with the access error's
 * `operationId`) or `AdminClientNetworkError`; anything else (a missing
 * `NEXT_PUBLIC_FUNCTIONS_REGION`, a bug) propagates untouched.
 */
export function callAccess<N extends keyof AccessRequest, S extends z.ZodType>(
  nome: N,
  dados: AccessRequest[N],
  schema: S,
  opcoes?: HttpsCallableOptions,
): Promise<z.infer<S>> {
  return chamarCallable(nome, dados, schema, TEXTOS_ACESSO, opcoes);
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
