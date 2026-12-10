/**
 * The access-administration API as callables (#2264) — the synchronous half of
 * the coordinator whose asynchronous half (trigger, worker, watchdog) is
 * `processAccessOperation.ts` beside it. Ported from the seven
 * `apps/integrations/app/api/admin/**` routes (`lib/accessRoutes.ts`); the
 * coordinator's design is `apps/integrations/ACCESS_OPERATIONS.md`.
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
 * ERRORS. `accessCall` replaces the HTTP envelope: an `HttpsError` whose
 * `details` is always `{ status, code, operationId }`, so a client still tells
 * 401 from 403 from 409 and can follow a busy operation's id.
 *
 * CORS. `adminOrigins()` — the #821/T5 allow-list of `apps/integrations/proxy.ts`.
 *
 * Never log `request.data`: `criarUsuarioAcesso`'s carries the password.
 */
import { createHash } from 'node:crypto';
import { FirebaseAppError } from 'firebase-admin/app';
import { FirebaseAuthError, getAuth } from 'firebase-admin/auth';
import { logger } from 'firebase-functions';
import {
  HttpsError,
  onCall,
  type CallableRequest,
  type FunctionsErrorCode,
} from 'firebase-functions/v2/https';
import { z, ZodError } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  ACCESS_ACTION as A,
  accessIdSchema,
  cargoEditorReadSchema,
  cargoSchema,
  usuarioEditorReadSchema,
  usuarioSchema,
} from '@delfrance/schemas';
import { cargoCollection, usuarioCollection } from '@delfrance/data/admin/collections';
import {
  AccessError,
  actorCeiling,
  getAccessOperation,
  provisionAccessUser,
  retryAccessOperation,
  snapshotVersion,
  startAccessOperation,
  withAccessAuth,
} from '@delfrance/data/admin/cargo-claims';
import { getAdminApp, getDb } from '../lib/admin';

/** `apps/web`'s dev origin: `pnpm dev`, and the emulator e2e lane's `next start --port 3000`. */
const DEV_ORIGIN = 'http://localhost:3000';

/** One origin exactly as a browser sends it: `scheme://host[:port]`, lowercase, nothing after. */
const EXACT_ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;

/**
 * The browser origins allowed to call the access callables: the CSV in
 * `ALLOWED_ADMIN_ORIGINS`, plus `apps/web`'s dev origin ONLY under the
 * functions emulator. Unset in a deployed function ⇒ `[]` ⇒ no origin at all
 * (fail closed, as `proxy.ts` does in production).
 *
 * Only exact origins pass. `proxy.ts` matched entries literally, but `cors`
 * does not: a lone `*` becomes `Access-Control-Allow-Origin: *`. So `*`,
 * `null`, a path, a trailing slash or uppercase are dropped with a warning —
 * none could ever equal a browser's `Origin` anyway.
 *
 * Read once, at module load, into the `cors` option. That option is not part of
 * the deploy manifest — the installed firebase-functions resolves it per
 * request — so the analysis-time environment is irrelevant; the runtime one
 * arrives through `.env.deploy[.<project-id>]` (DEPLOY.md), and a change needs a
 * redeploy.
 */
export function adminOrigins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const origins: string[] = [];
  for (const entry of (env.ALLOWED_ADMIN_ORIGINS ?? '').split(',')) {
    const origin = entry.trim();
    if (!origin) continue;
    if (EXACT_ORIGIN.test(origin)) origins.push(origin);
    else logger.warn('ALLOWED_ADMIN_ORIGINS: entrada ignorada, não é uma origem exata', { origin });
  }
  if (env.FUNCTIONS_EMULATOR === 'true' && !origins.includes(DEV_ORIGIN)) origins.push(DEV_ORIGIN);
  return origins;
}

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

const lerAcessoSchema = z.object({
  tipo: z.enum(['cargo', 'usuario', 'operacao']),
  id: accessIdSchema,
});

export function lerAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const { tipo, id } = lerAcessoSchema.parse(request.data);
    const db = getDb();
    if (tipo === 'operacao') {
      const op = await getAccessOperation(db, id);
      // A self-demoted actor can still observe an already accepted operation.
      if (op.actorId !== caller.uid && (caller.bits & PERM.configuracoes.read) === 0n)
        throw new AccessError(
          403,
          'READ_PERMISSION',
          'Sem permissão para consultar esta operação.',
        );
      return op;
    }
    if ((caller.bits & PERM.configuracoes.read) === 0n)
      throw new AccessError(403, 'READ_PERMISSION', 'Sem permissão para consultar configurações.');
    const cargo = tipo === 'cargo';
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

const comandarAcessoSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('editar'),
    action: z.enum([A.createCargo, A.updateCargo, A.deleteCargo, A.updateUser]),
    targetId: accessIdSchema.nullable(),
    operationId: accessIdSchema,
    expectedVersion: z.string().nullable(),
    cargo: cargoSchema.nullable().default(null),
    usuario: usuarioSchema.nullable().default(null),
  }),
  z.object({
    tipo: z.literal('recalcularClaims'),
    uid: accessIdSchema,
    operationId: accessIdSchema,
  }),
  z.object({
    tipo: z.literal('retomar'),
    operationId: accessIdSchema,
  }),
]);

export function comandarAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const data = comandarAcessoSchema.parse(request.data);
    const db = getDb();
    switch (data.tipo) {
      case 'editar': {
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
      case 'recalcularClaims': {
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
      case 'retomar': {
        await retryAccessOperation(db, data.operationId, caller.uid, caller.bits);
        const op = await getAccessOperation(db, data.operationId);
        return { operationId: data.operationId, targetId: op.command.targetId };
      }
    }
  });
}

// `accessRoutes.ts`'s `createSchema`, verbatim. ⚠️ The callable SDK sends an
// `undefined` value as `null` (JSON dropped it), and `.default()` fills only
// `undefined`: a client must omit undefined keys, here and in `editar`'s cargo/usuario.
const criarUsuarioAcessoSchema = z.object({
  operationId: accessIdSchema,
  email: z.string().email().max(255),
  nome: z.string().min(1).max(255),
  senha: z.string().min(6).max(128),
  cargos: z.array(accessIdSchema).default([]),
  colaborador: z.boolean().default(false),
  isSuperUser: z.boolean().default(false),
});

export function criarUsuarioAcessoHandler(request: CallableRequest<unknown>) {
  return accessCall(async () => {
    const caller = await accessCaller(request);
    const { operationId, senha, ...perfil } = criarUsuarioAcessoSchema.parse(request.data);
    // Deterministic per (actor, operation): a lost answer is reconciled by uid.
    const uid =
      'access-' +
      createHash('sha256')
        .update(caller.uid + ':' + operationId)
        .digest('hex');
    const op = await startAccessOperation(getDb(), {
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

// Computed once, so a dropped entry is warned about once per instance.
const ADMIN_ORIGINS = adminOrigins();

export const lerAcesso = onCall({ cors: ADMIN_ORIGINS }, lerAcessoHandler);
export const comandarAcesso = onCall({ cors: ADMIN_ORIGINS }, comandarAcessoHandler);
// The old route's `maxDuration`; provisioning stops starting at 80 s (`provisionAccessUser`).
// Past the client SDK's 70 s default: call it with `{ timeout: 120_000 }`, or a slow
// creation reaches the browser as `deadline-exceeded`, with no operation id.
export const criarUsuarioAcesso = onCall(
  { timeoutSeconds: 120, cors: ADMIN_ORIGINS },
  criarUsuarioAcessoHandler,
);
