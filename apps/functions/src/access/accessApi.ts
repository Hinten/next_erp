/**
 * The access-administration API as callables (#2264) — the synchronous half of
 * the coordinator whose asynchronous half (trigger, worker, watchdog) is
 * `processAccessOperation.ts` beside it. Ported from the seven `/api/admin/*`
 * routes of the deleted `apps/integrations`; the coordinator's design is
 * `ACCESS_OPERATIONS.md` beside this file. The request schemas and callable
 * names are shared with the browser client through `@delfrance/schemas`
 * (`accessApi.ts`), so a payload the client types is one this file parses.
 *
 * | Callable             | data                                        | was                                          |
 * | -------------------- | ------------------------------------------- | -------------------------------------------- |
 * | `lerAcesso`          | `{ tipo: 'cargo' \| 'usuario', id }`        | `GET /cargos/[id]`, `GET /users/[uid]`       |
 * |                      | `{ tipo: 'operacao', id }`                  | `GET /access-operations/[id]`                |
 * | `comandarAcesso`     | `{ tipo: 'editar', action, targetId, … }`   | `POST /cargos`, `PATCH`/`DELETE /cargos/[id]`, `PATCH /users/[uid]` |
 * |                      | `{ tipo: 'recalcularClaims', uid, … }`      | `POST /users/[uid]/claims`                   |
 * |                      | `{ tipo: 'retomar', operationId }`          | `POST /access-operations/[id]/retry`         |
 * | `criarUsuarioAcesso` | the creation body                           | `POST /users`                                |
 *
 * AUTH. `onCall` verifies the ID token WITHOUT revocation checking. Every
 * handler therefore re-verifies `request.auth.rawToken` with `checkRevoked` and
 * reads the permission bits ONLY from that result — never from
 * `request.auth.token`, and never through a `su` short-circuit (the callables
 * beside this one take it; here the coordinator intersects the token's mask with
 * the actor's CURRENT authorization, and a stale `su` must not step around that).
 *
 * ORDER. The permission check comes first (`exigirPermissao`): a caller whose mask
 * lacks the `configuracoes` bit a callable needs is refused before the coordinator
 * reads any state, with the same answer whether the operation it names is active,
 * missing, finished or someone else's. It only refuses earlier — the coordinator's
 * own checks still decide everything they decided before.
 *
 * ERRORS. `accessCall` replaces the HTTP envelope: an `HttpsError` whose
 * `details` is always `{ status, code, operationId }`, so a client still tells
 * 401 from 403 from 409 and can follow a busy operation's id.
 *
 * CORS. `ADMIN_ORIGINS` (`../lib/adminOrigins.ts`) — the #821/T5 allow-list the
 * deleted `apps/integrations` enforced in its `proxy.ts`, shared with the product
 * assistant's callables, which sat behind the same matcher.
 *
 * Never log `request.data`: `criarUsuarioAcesso`'s carries the password.
 */
import { createHash } from 'node:crypto';
import { FirebaseAppError } from 'firebase-admin/app';
import { FirebaseAuthError, getAuth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import {
  HttpsError,
  onCall,
  type CallableRequest,
  type FunctionsErrorCode,
} from 'firebase-functions/v2/https';
import { ZodError } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  ACCESS_ACTION as A,
  TIPO_COMANDO_ACESSO,
  TIPO_LEITURA_ACESSO,
  cargoEditorReadSchema,
  comandarAcessoRequestSchema,
  criarUsuarioAcessoRequestSchema,
  lerAcessoRequestSchema,
  usuarioEditorReadSchema,
  usuarioSchema,
} from '@delfrance/schemas';
import { cargoCollection, usuarioCollection } from '@delfrance/data/admin/collections';
import {
  AccessError,
  accessOperations,
  actorCeiling,
  getAccessOperation,
  provisionAccessUser,
  retryAccessOperation,
  snapshotVersion,
  startAccessOperation,
  withAccessAuth,
} from '@delfrance/data/admin/cargo-claims';
import { getAdminApp, getDb } from '../lib/admin';
import { ADMIN_ORIGINS } from '../lib/adminOrigins';

/** `verifyIdToken` refusals that mean "this token", not "the Auth service". */
const TOKEN_ERRORS: ReadonlySet<string> = new Set([
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/argument-error',
  'auth/user-disabled',
  'auth/invalid-id-token',
]);

interface AccessCaller {
  uid: string;
  bits: bigint;
}

async function accessCaller(request: CallableRequest<unknown>): Promise<AccessCaller> {
  const rawToken = request.auth?.rawToken;
  if (!rawToken) throw new AccessError(401, 'AUTH_REQUIRED', 'Token de autenticação ausente.');
  const decoded = await getAuth(getAdminApp()).verifyIdToken(rawToken, true);
  const permissions: unknown = decoded.permissions;
  let bits = 0n;
  if (typeof permissions === 'string' && /^\d+$/.test(permissions)) {
    try {
      bits = BigInt(permissions);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  return { uid: decoded.uid, bits };
}

/** `actorCeiling`'s own refusal, so the early answer and the authoritative one read alike. */
function semPermissaoParaAlterar() {
  return new AccessError(403, 'ACTOR_PERMISSION', 'Sem permissão atual para alterar acessos.');
}

/**
 * The permission check, ordered before any state read. A caller whose verified mask
 * lacks `bit` gets `recusa()` here, so a caller without the permission cannot tell an
 * active operation from a missing, conflicting or finished one.
 *
 * It never admits anything: a caller that passes runs exactly the path it ran before,
 * and the coordinator's checks (`actorCeiling`, inside the transaction) stay
 * authoritative. Nor does it refuse anyone they would admit — the ceiling is the
 * actor's current authorization ANDed with these same token bits, and every command
 * needs `configuracoes.write` in it. No `su` here either, for the reason in the header
 * (and `prepareClaims` mints `su` only beside the full mask).
 *
 * `propria` carries the one exception (ACCESS_OPERATIONS.md): an operation's own actor
 * may read, resume and resend it whatever its current bits — self-demotion. Checking
 * it costs one plain read of that operation, and only its `actorId` counts: a missing
 * operation and another actor's are the same refusal. Operations are never deleted in
 * production, so the coordinator's later read finds the same document.
 */
async function exigirPermissao(
  db: Firestore,
  caller: AccessCaller,
  bit: bigint,
  recusa: () => AccessError,
  propria: string | null = null,
): Promise<void> {
  if ((caller.bits & bit) !== 0n) return;
  if (propria !== null) {
    const snap = await accessOperations.docRef(db, {}, propria).get();
    const stored: Record<string, unknown> | undefined = snap.exists ? snap.data() : undefined;
    if (stored?.actorId === caller.uid) return;
  }
  throw recusa();
}

/** The HTTP API's statuses, as callable codes. `details.status` keeps the original. */
function httpsCode(status: number): FunctionsErrorCode {
  switch (status) {
    case 400:
      return 'invalid-argument';
    case 401:
      return 'unauthenticated';
    case 403:
      return 'permission-denied';
    case 404:
      return 'not-found';
    case 409:
      return 'aborted';
    case 422:
      return 'failed-precondition';
    case 502:
    case 503:
      return 'unavailable';
    case 500:
    default:
      return 'internal';
  }
}

export interface AccessErrorDetails {
  status: number;
  code: string;
  operationId: string | null;
}

function accessFailure(code: FunctionsErrorCode, message: string, details: AccessErrorDetails) {
  return new HttpsError(code, message, details);
}

/** Runs one handler, mapping the coordinator's failures to `HttpsError`; anything else propagates. */
export async function accessCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AccessError)
      throw accessFailure(httpsCode(err.status), err.message, {
        status: err.status,
        code: err.code,
        operationId: err.operationId,
      });
    if (err instanceof ZodError || err instanceof SyntaxError)
      throw accessFailure('invalid-argument', 'Dados inválidos.', {
        status: 400,
        code: 'INVALID_INPUT',
        operationId: null,
      });
    if (err instanceof FirebaseAuthError) {
      if (TOKEN_ERRORS.has(err.code))
        throw accessFailure('unauthenticated', 'Token inválido ou expirado.', {
          status: 401,
          code: err.code,
          operationId: null,
        });
      throw accessFailure('unavailable', 'Falha no serviço de autenticação.', {
        status: 502,
        code: err.code,
        operationId: null,
      });
    }
    if (err instanceof FirebaseAppError)
      throw accessFailure('internal', 'Falha ao inicializar Firebase Admin.', {
        status: 500,
        code: err.code,
        operationId: null,
      });
    throw err;
  }
}

export function lerAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const { tipo, id } = lerAcessoRequestSchema.parse(request.data);
    const db = getDb();
    if (tipo === TIPO_LEITURA_ACESSO.operacao) {
      // A self-demoted actor can still observe an already accepted operation.
      await exigirPermissao(
        db,
        caller,
        PERM.configuracoes.read,
        () =>
          new AccessError(403, 'READ_PERMISSION', 'Sem permissão para consultar esta operação.'),
        id,
      );
      return getAccessOperation(db, id);
    }
    await exigirPermissao(
      db,
      caller,
      PERM.configuracoes.read,
      () => new AccessError(403, 'READ_PERMISSION', 'Sem permissão para consultar configurações.'),
    );
    const cargo = tipo === TIPO_LEITURA_ACESSO.cargo;
    const snap = await (cargo ? cargoCollection : usuarioCollection).docRef(db, {}, id).get();
    if (!snap.exists) throw new AccessError(404, 'NOT_FOUND', 'Registro não encontrado.');
    return {
      value: cargo
        ? cargoEditorReadSchema.parse(snap.data())
        : usuarioEditorReadSchema.parse(snap.data()),
      version: snapshotVersion(snap),
    };
  });
}

export function comandarAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const data = comandarAcessoRequestSchema.parse(request.data);
    const db = getDb();
    // Every command needs `configuracoes.write` (`actorCeiling`). An operation's own
    // actor may still resume it, or resend it to get it back. A refresh takes no such
    // exception: there `actorCeiling` already runs before the coordinator, resend or not.
    await exigirPermissao(
      db,
      caller,
      PERM.configuracoes.write,
      semPermissaoParaAlterar,
      data.tipo === TIPO_COMANDO_ACESSO.recalcularClaims ? null : data.operationId,
    );
    switch (data.tipo) {
      case TIPO_COMANDO_ACESSO.editar: {
        // A creation targets its own operation id (the old `POST /cargos`); every
        // other edit names its target (the old URL segment).
        if ((data.action === A.createCargo) !== (data.targetId === null))
          throw new AccessError(400, 'INVALID_INPUT', 'Dados inválidos.');
        const targetId = data.targetId ?? data.operationId;
        const op = await startAccessOperation(db, {
          id: data.operationId,
          actorId: caller.uid,
          tokenBits: caller.bits,
          command: {
            action: data.action,
            targetId,
            expectedVersion: data.expectedVersion,
            cargo: data.cargo,
            usuario: data.usuario,
          },
        });
        return { operationId: op.id, targetId };
      }
      case TIPO_COMANDO_ACESSO.recalcularClaims: {
        await actorCeiling(db, caller.uid, caller.bits);
        const snap = await usuarioCollection.docRef(db, {}, data.uid).get();
        if (!snap.exists) throw new AccessError(404, 'NOT_FOUND', 'Usuário não encontrado.');
        const op = await startAccessOperation(db, {
          id: data.operationId,
          actorId: caller.uid,
          tokenBits: caller.bits,
          command: {
            action: A.refreshUser,
            targetId: data.uid,
            expectedVersion: snapshotVersion(snap),
            cargo: null,
            usuario: null,
          },
        });
        return { uid: data.uid, operationId: op.id, targetId: data.uid };
      }
      case TIPO_COMANDO_ACESSO.retomar: {
        await retryAccessOperation(db, data.operationId, caller.uid, caller.bits);
        const op = await getAccessOperation(db, data.operationId);
        return { operationId: data.operationId, targetId: op.command.targetId };
      }
    }
  });
}

// ⚠️ The callable SDK sends an `undefined` value as `null` (JSON dropped it), and
// `.default()` fills only `undefined`: a client must omit undefined keys, here and
// in `editar`'s cargo/usuario (the note on `@delfrance/schemas`' `accessApi.ts`).
export function criarUsuarioAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const { operationId, senha, ...perfil } = criarUsuarioAcessoRequestSchema.parse(request.data);
    const db = getDb();
    // The resend that reconciles a lost answer stays open to the operation's own actor.
    await exigirPermissao(
      db,
      caller,
      PERM.configuracoes.write,
      semPermissaoParaAlterar,
      operationId,
    );
    // Deterministic per (actor, operation): a lost answer is reconciled by uid.
    const uid =
      'access-' +
      createHash('sha256')
        .update(caller.uid + ':' + operationId)
        .digest('hex');
    const op = await startAccessOperation(db, {
      id: operationId,
      actorId: caller.uid,
      tokenBits: caller.bits,
      command: {
        action: A.createUser,
        targetId: uid,
        expectedVersion: null,
        cargo: null,
        usuario: usuarioSchema.parse({ ...perfil, ativo: true }),
      },
    });
    try {
      await provisionAccessUser(
        db,
        withAccessAuth(getAuth(getAdminApp()), FirebaseAuthError),
        op,
        senha,
      );
    } catch (err) {
      if (err instanceof FirebaseAuthError)
        throw new AccessError(
          502,
          err.code,
          'A criação da conta não foi concluída. Acompanhe a operação.',
          op.id,
        );
      throw err;
    }
    return { uid, operationId: op.id, targetId: uid };
  });
}

// The export names ARE the deployed names the browser calls through
// `ACCESS_CALLABLE` (`@delfrance/schemas`): rename one, rename both.

export const lerAcesso = onCall({ cors: ADMIN_ORIGINS }, lerAcessoHandler);
export const comandarAcesso = onCall({ cors: ADMIN_ORIGINS }, comandarAcessoHandler);
// The old route's `maxDuration`; provisioning stops starting at 80 s (`provisionAccessUser`).
// Past the client SDK's 70 s default: call it with `{ timeout: 130_000 }` (a margin past
// these 120 s), or a slow creation reaches the browser as `deadline-exceeded`, with no
// operation id.
export const criarUsuarioAcesso = onCall(
  { timeoutSeconds: 120, cors: ADMIN_ORIGINS },
  criarUsuarioAcessoHandler,
);
