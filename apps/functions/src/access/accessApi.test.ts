import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthErrorCode, FirebaseAuthError } from 'firebase-admin/auth';
import { AppErrorCode, FirebaseAppError } from 'firebase-admin/app';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  ACCESS_ACTION as A,
  ACCESS_CALLABLE,
  ACCESS_PHASE as P,
  accessAcceptedSchema,
  accessOperationSchema,
  accessUidResultSchema,
  cargoEditorResultSchema,
  cargoSchema,
  usuarioEditorResultSchema,
} from '@delfrance/schemas';

// Two origins, so the installed `cors` REFLECTS an allowed origin instead of
// answering every request with one fixed value (its single-origin shape).
const ORIGENS = vi.hoisted(() => {
  const origens = ['https://app.example', 'https://outra.example'];
  vi.stubEnv('ALLOWED_ADMIN_ORIGINS', origens.join(','));
  return origens;
});
const m = vi.hoisted(() => ({
  verify: vi.fn(),
  start: vi.fn(),
  get: vi.fn(),
  retry: vi.fn(),
  provision: vi.fn(),
  snapshot: vi.fn(),
  ceiling: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('firebase-admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/auth')>()),
  getAuth: () => ({ verifyIdToken: m.verify }),
}));
vi.mock('firebase-functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-functions')>();
  return { ...original, logger: { ...original.logger, warn: m.warn } };
});
// Records WHICH document is read: `docRef` is `db.collection(path).doc(id)`.
vi.mock('../lib/admin', () => ({
  getAdminApp: () => ({}),
  getDb: () => ({
    collection: (path: string) => ({
      doc: (id: string) => ({ get: () => m.snapshot(path, id) }),
    }),
  }),
}));
vi.mock('@delfrance/data/admin/cargo-claims', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/admin/cargo-claims')>()),
  startAccessOperation: m.start,
  getAccessOperation: m.get,
  retryAccessOperation: m.retry,
  provisionAccessUser: m.provision,
  actorCeiling: m.ceiling,
}));
import { AccessError } from '@delfrance/data/admin/cargo-claims';
import { adminOrigins } from '../lib/adminOrigins';
import { preflight } from '../testing/callablePreflight';
import {
  accessCall,
  comandarAcesso,
  comandarAcessoHandler,
  criarUsuarioAcesso,
  criarUsuarioAcessoHandler,
  lerAcesso,
  lerAcessoHandler,
  type AccessErrorDetails,
} from './accessApi';

const BITS = PERM.configuracoes.read | PERM.configuracoes.write;
const role = cargoSchema.parse({ nome: 'Cargo', descricao: null, permissoes: '1' });
/** An `accessOperations` document as `startAccessOperation` stores it. */
const operacaoArmazenada = {
  id: 'op',
  actorId: 'actor',
  ceiling: BITS.toString(),
  command: {
    action: A.updateCargo,
    targetId: 'role',
    expectedVersion: '1:2',
    cargo: role,
    usuario: null,
  },
  phase: P.applying,
  committed: true,
  cursor: null,
  validated: 3,
  processed: 1,
  updated: 1,
  unchanged: 0,
  missing: 0,
  external: 0,
  attempts: 0,
  startedAt: 1,
  progressAt: 2,
  finishedAt: null,
  leaseOwner: null,
  leaseUntil: 0,
  errorCode: null,
  errorMessage: null,
  errorTarget: null,
};
const operation = accessOperationSchema.parse(operacaoArmazenada);
/** The stored operation, as a snapshot whose actor is `actorId`. */
const operacaoDe = (actorId: string) => ({
  exists: true,
  data: () => ({ ...operacaoArmazenada, actorId }),
  updateTime: { seconds: 1, nanoseconds: 2 },
});
const corpo = { operationId: 'op', nome: 'User', email: 'u@example.com', senha: 'secret123' };

/**
 * The framework's own decoded token deliberately claims EVERYTHING (`su`, every
 * bit) for a DIFFERENT uid: a handler that read it instead of the
 * revocation-checked token would pass every permission test below and record
 * the wrong actor.
 */
function req(data: unknown = {}, rawToken: string | null = 't'): CallableRequest<unknown> {
  return {
    data,
    auth:
      rawToken === null
        ? undefined
        : {
            uid: 'framework',
            rawToken,
            token: { uid: 'framework', su: true, permissions: ((1n << 128n) - 1n).toString() },
          },
  } as unknown as CallableRequest<unknown>;
}
async function rejeicao(promise: Promise<unknown>) {
  const err = await promise.then(
    (result: unknown) => ({ resolvido: result }),
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpsError);
  return err as HttpsError & { details: AccessErrorDetails };
}
const editar = (extra: Record<string, unknown>) => ({
  tipo: 'editar',
  operationId: 'op',
  expectedVersion: '1:2',
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  m.verify.mockResolvedValue({ uid: 'actor', permissions: BITS.toString() });
  m.start.mockResolvedValue({ id: 'op', phase: 'validating' });
  m.get.mockResolvedValue(operation);
  m.snapshot.mockResolvedValue({
    exists: true,
    data: () => role,
    updateTime: { seconds: 1, nanoseconds: 2 },
  });
});
afterAll(() => {
  vi.unstubAllEnvs();
});

/** Every entry point, on a request that succeeds with the default mocks. */
const ENTRADAS: [string, () => Promise<unknown>][] = [
  ['lerAcesso cargo', () => lerAcessoHandler(req({ tipo: 'cargo', id: 'role' }))],
  ['lerAcesso usuario', () => lerAcessoHandler(req({ tipo: 'usuario', id: 'u' }))],
  ['lerAcesso operacao', () => lerAcessoHandler(req({ tipo: 'operacao', id: 'op' }))],
  [
    'comandarAcesso editar',
    () =>
      comandarAcessoHandler(req(editar({ action: A.updateCargo, targetId: 'role', cargo: role }))),
  ],
  [
    'comandarAcesso recalcularClaims',
    () =>
      comandarAcessoHandler(req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' })),
  ],
  [
    'comandarAcesso retomar',
    () => comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' })),
  ],
  ['criarUsuarioAcesso', () => criarUsuarioAcessoHandler(req(corpo))],
];

describe('authentication', () => {
  it('requires the raw ID token before anything else', async () => {
    const semAuth = await rejeicao(comandarAcessoHandler(req(editar({}), null)));
    expect(semAuth.code).toBe('unauthenticated');
    expect(semAuth.details).toEqual({ status: 401, code: 'AUTH_REQUIRED', operationId: null });
    expect((await rejeicao(lerAcessoHandler(req({}, '')))).details.code).toBe('AUTH_REQUIRED');
    expect(m.verify).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
  });

  it.each(ENTRADAS)('%s re-verifies the raw token with revocation checking', async (_, chamar) => {
    await chamar();
    expect(m.verify).toHaveBeenCalledTimes(1);
    expect(m.verify).toHaveBeenCalledWith('t', true);
  });

  it.each(ENTRADAS)('%s runs nothing behind a revoked token', async (_, chamar) => {
    m.verify.mockRejectedValue(
      new FirebaseAuthError({ code: AuthErrorCode.ID_TOKEN_REVOKED, message: 'revoked' }),
    );
    const err = await rejeicao(chamar());
    expect(err.code).toBe('unauthenticated');
    expect(err.details).toEqual({
      status: 401,
      code: 'auth/id-token-revoked',
      operationId: null,
    });
    for (const efeito of [m.start, m.get, m.retry, m.ceiling, m.snapshot, m.provision]) {
      expect(efeito).not.toHaveBeenCalled();
    }
  });

  it.each([
    AuthErrorCode.ID_TOKEN_EXPIRED,
    AuthErrorCode.ID_TOKEN_REVOKED,
    AuthErrorCode.USER_DISABLED,
    AuthErrorCode.INVALID_ARGUMENT,
    AuthErrorCode.INVALID_ID_TOKEN,
  ])('maps the rejected token %s to unauthenticated', async (code) => {
    m.verify.mockRejectedValue(new FirebaseAuthError({ code, message: 'invalid' }));
    const err = await rejeicao(lerAcessoHandler(req({ tipo: 'cargo', id: 'role' })));
    expect(err.code).toBe('unauthenticated');
    expect(err.message).toBe('Token inválido ou expirado.');
    expect(err.details).toEqual({ status: 401, code: `auth/${code}`, operationId: null });
  });

  it('maps an Auth service failure to unavailable and Admin initialization to internal', async () => {
    m.verify.mockRejectedValueOnce(
      new FirebaseAuthError({ code: AuthErrorCode.INTERNAL_ERROR, message: 'down' }),
    );
    const auth = await rejeicao(lerAcessoHandler(req({ tipo: 'cargo', id: 'role' })));
    expect(auth.code).toBe('unavailable');
    expect(auth.details).toEqual({ status: 502, code: 'auth/internal-error', operationId: null });
    m.verify.mockRejectedValueOnce(
      new FirebaseAppError({ code: AppErrorCode.INVALID_CREDENTIAL, message: 'bad' }),
    );
    const app = await rejeicao(lerAcessoHandler(req({ tipo: 'cargo', id: 'role' })));
    expect(app.code).toBe('internal');
    expect(app.details).toEqual({
      status: 500,
      code: 'app/invalid-credential',
      operationId: null,
    });
  });

  it('rethrows programming bugs unchanged', async () => {
    const bug = new TypeError('bug');
    m.verify.mockRejectedValueOnce(bug);
    await expect(lerAcessoHandler(req({ tipo: 'cargo', id: 'role' }))).rejects.toBe(bug);
  });

  it('never short-circuits on su: a su token whose mask is 0 is refused', async () => {
    m.verify.mockResolvedValue({ uid: 'actor', su: true, permissions: '0' });
    const err = await rejeicao(lerAcessoHandler(req({ tipo: 'cargo', id: 'role' })));
    expect(err.code).toBe('permission-denied');
    expect(err.details).toEqual({ status: 403, code: 'READ_PERMISSION', operationId: null });
    expect(m.snapshot).not.toHaveBeenCalled();
    m.verify.mockResolvedValue({ uid: 'actor', su: true });
    const criar = await rejeicao(criarUsuarioAcessoHandler(req(corpo)));
    expect(criar.details).toEqual({ status: 403, code: 'ACTOR_PERMISSION', operationId: null });
    expect(m.start).not.toHaveBeenCalled();
  });

  it.each([['12abc'], ['-1'], [42], [null]])(
    'reads a malformed permissions claim %j as no bits',
    async (permissions) => {
      m.verify.mockResolvedValue({ uid: 'actor', permissions });
      // The operation's own actor passes the early check, so the bits reach the coordinator.
      m.snapshot.mockResolvedValue(operacaoDe('actor'));
      await comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' }));
      expect(m.retry).toHaveBeenCalledWith(expect.anything(), 'op', 'actor', 0n);
    },
  );
});

describe('lerAcesso', () => {
  it('reads the named record from its own collection, with the server revision', async () => {
    expect(await lerAcessoHandler(req({ tipo: 'cargo', id: 'role' }))).toEqual({
      value: role,
      version: '1:2',
    });
    expect(m.snapshot.mock.calls).toEqual([['cargos', 'role']]);
    m.snapshot.mockClear();
    await lerAcessoHandler(req({ tipo: 'usuario', id: 'u' }));
    expect(m.snapshot.mock.calls).toEqual([['usuarios', 'u']]);
  });

  it('enforces read permission', async () => {
    m.verify.mockResolvedValue({ uid: 'actor', permissions: '0' });
    for (const tipo of ['cargo', 'usuario']) {
      const err = await rejeicao(lerAcessoHandler(req({ tipo, id: 'u' })));
      expect(err.code).toBe('permission-denied');
    }
    expect(m.snapshot).not.toHaveBeenCalled();
  });

  it('answers not-found for a missing record', async () => {
    m.snapshot.mockResolvedValue({ exists: false });
    const err = await rejeicao(lerAcessoHandler(req({ tipo: 'usuario', id: 'u' })));
    expect(err.code).toBe('not-found');
    expect(err.details).toEqual({ status: 404, code: 'NOT_FOUND', operationId: null });
  });

  it('opens legacy display data but rejects invalid authorization in editor reads', async () => {
    m.snapshot.mockResolvedValue({
      exists: true,
      data: () => ({ nome: 'Legacy', permissoes: '1' }),
      updateTime: { seconds: 1, nanoseconds: 2 },
    });
    expect(await lerAcessoHandler(req({ tipo: 'cargo', id: 'role' }))).toMatchObject({
      value: { nome: 'Legacy', descricao: null, permissoes: '1' },
      version: '1:2',
    });
    m.snapshot.mockResolvedValue({
      exists: true,
      data: () => ({ nome: 'Legacy', email: 'invalid email', ativo: true }),
      updateTime: { seconds: 1, nanoseconds: 2 },
    });
    expect(await lerAcessoHandler(req({ tipo: 'usuario', id: 'u' }))).toMatchObject({
      value: { email: 'invalid email', ativo: true },
    });
    m.snapshot.mockResolvedValue({ exists: true, data: () => ({ nome: 'Legacy', ativo: 'true' }) });
    const err = await rejeicao(lerAcessoHandler(req({ tipo: 'usuario', id: 'u' })));
    expect(err.code).toBe('invalid-argument');
    expect(err.details).toEqual({ status: 400, code: 'INVALID_INPUT', operationId: null });
  });

  it('lets a self-demoted actor read their operation, but denies unrelated readers', async () => {
    m.verify.mockResolvedValue({ uid: 'actor', permissions: '0' });
    m.snapshot.mockResolvedValue(operacaoDe('actor'));
    m.get.mockResolvedValue({ ...operation, actorId: 'actor' });
    expect(await lerAcessoHandler(req({ tipo: 'operacao', id: 'op-lida' }))).toEqual(operation);
    expect(m.snapshot.mock.calls).toEqual([['accessOperations', 'op-lida']]);
    expect(m.get).toHaveBeenCalledWith(expect.anything(), 'op-lida');
    m.get.mockClear();
    m.snapshot.mockResolvedValue(operacaoDe('another'));
    const err = await rejeicao(lerAcessoHandler(req({ tipo: 'operacao', id: 'op' })));
    expect(err.details).toEqual({ status: 403, code: 'READ_PERMISSION', operationId: null });
    expect(m.get).not.toHaveBeenCalled();
    m.verify.mockResolvedValue({ uid: 'actor', permissions: BITS.toString() });
    m.get.mockResolvedValue({ ...operation, actorId: 'another' });
    expect(await lerAcessoHandler(req({ tipo: 'operacao', id: 'op' }))).toMatchObject({
      actorId: 'another',
    });
  });

  it('rejects an invalid id or tipo before reading anything', async () => {
    for (const data of [
      { tipo: 'cargo', id: '../bad' },
      { tipo: 'pedido', id: 'x' },
    ]) {
      expect((await rejeicao(lerAcessoHandler(req(data)))).details.code).toBe('INVALID_INPUT');
    }
    expect(m.snapshot).not.toHaveBeenCalled();
    expect(m.get).not.toHaveBeenCalled();
  });
});

describe('comandarAcesso', () => {
  it('returns an accepted operation without claiming the cargo was saved', async () => {
    expect(
      await comandarAcessoHandler(
        req(editar({ action: A.updateCargo, targetId: 'role', cargo: role })),
      ),
    ).toEqual({ operationId: 'op', targetId: 'role' });
    expect(m.start.mock.calls[0]?.[1]).toEqual({
      id: 'op',
      actorId: 'actor',
      tokenBits: BITS,
      command: {
        action: A.updateCargo,
        targetId: 'role',
        expectedVersion: '1:2',
        cargo: role,
        usuario: null,
      },
    });
  });

  it('uses the same coordinator for creation, deletion and user edits', async () => {
    expect(
      await comandarAcessoHandler(
        req(editar({ action: A.createCargo, targetId: null, expectedVersion: null, cargo: role })),
      ),
    ).toEqual({ operationId: 'op', targetId: 'op' });
    expect(m.start.mock.calls.at(-1)?.[1].command).toMatchObject({
      action: A.createCargo,
      targetId: 'op',
    });
    await comandarAcessoHandler(req(editar({ action: A.deleteCargo, targetId: 'role' })));
    expect(m.start.mock.calls.at(-1)?.[1].command).toMatchObject({
      action: A.deleteCargo,
      cargo: null,
    });
    await comandarAcessoHandler(
      req(editar({ action: A.updateUser, targetId: 'target', usuario: { nome: 'User' } })),
    );
    expect(m.start.mock.calls.at(-1)?.[1].command).toMatchObject({
      action: A.updateUser,
      targetId: 'target',
    });
  });

  it('refuses a creation that names a target and an edit that names none', async () => {
    for (const data of [
      editar({ action: A.createCargo, targetId: 'role', expectedVersion: null, cargo: role }),
      editar({ action: A.updateCargo, targetId: null, cargo: role }),
      editar({ action: A.deleteCargo, targetId: null }),
      editar({ action: A.updateUser, targetId: null, usuario: { nome: 'User' } }),
    ]) {
      const err = await rejeicao(comandarAcessoHandler(req(data)));
      expect(err.code).toBe('invalid-argument');
      expect(err.details).toEqual({ status: 400, code: 'INVALID_INPUT', operationId: null });
    }
    expect(m.start).not.toHaveBeenCalled();
  });

  it('rejects invalid input, and the two actions editar does not carry, without starting anything', async () => {
    for (const data of [
      editar({ action: A.updateCargo, targetId: 'role', operationId: '../bad', cargo: role }),
      editar({ action: A.createUser, targetId: 'role', usuario: { nome: 'User' } }),
      editar({ action: A.refreshUser, targetId: 'role' }),
      { tipo: 'outro', operationId: 'op' },
      null,
    ]) {
      expect((await rejeicao(comandarAcessoHandler(req(data)))).code).toBe('invalid-argument');
    }
    expect(m.start).not.toHaveBeenCalled();
  });

  it('reports a busy operation id', async () => {
    m.start.mockRejectedValue(new AccessError(409, 'ACCESS_BUSY', 'Aguarde', 'other'));
    const err = await rejeicao(
      comandarAcessoHandler(req(editar({ action: A.updateCargo, targetId: 'role', cargo: role }))),
    );
    expect(err.code).toBe('aborted');
    expect(err.message).toBe('Aguarde');
    expect(err.details).toEqual({ status: 409, code: 'ACCESS_BUSY', operationId: 'other' });
  });

  it('refreshes the TARGET through the coordinator with its server version, after the actor ceiling', async () => {
    expect(
      await comandarAcessoHandler(
        req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' }),
      ),
    ).toEqual({ uid: 'target', operationId: 'op', targetId: 'target' });
    expect(m.ceiling).toHaveBeenCalledWith(expect.anything(), 'actor', BITS);
    expect(m.ceiling.mock.invocationCallOrder[0]).toBeLessThan(
      m.snapshot.mock.invocationCallOrder[0]!,
    );
    expect(m.snapshot.mock.calls).toEqual([['usuarios', 'target']]);
    expect(m.start.mock.calls[0]?.[1]).toEqual({
      id: 'op',
      actorId: 'actor',
      tokenBits: BITS,
      command: {
        action: A.refreshUser,
        targetId: 'target',
        expectedVersion: '1:2',
        cargo: null,
        usuario: null,
      },
    });
    m.snapshot.mockResolvedValue({ exists: false });
    const missing = await rejeicao(
      comandarAcessoHandler(req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' })),
    );
    expect(missing.details).toEqual({ status: 404, code: 'NOT_FOUND', operationId: null });
    expect(m.start).toHaveBeenCalledTimes(1);
  });

  it('stops a refresh at the actor ceiling before reading the target', async () => {
    m.ceiling.mockRejectedValue(new AccessError(403, 'ACTOR_PERMISSION', 'Sem permissão'));
    const err = await rejeicao(
      comandarAcessoHandler(req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' })),
    );
    expect(err.details).toEqual({ status: 403, code: 'ACTOR_PERMISSION', operationId: null });
    expect(m.snapshot).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
  });

  it('passes retry authorization to the coordinator and answers the retried target', async () => {
    m.get.mockResolvedValue({ ...operation, command: { ...operation.command, targetId: 'u' } });
    expect(await comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'role' }))).toEqual({
      operationId: 'role',
      targetId: 'u',
    });
    expect(m.retry.mock.calls[0]?.slice(1)).toEqual(['role', 'actor', BITS]);
    expect(m.get).toHaveBeenCalledWith(expect.anything(), 'role');
  });
});

describe('criarUsuarioAcesso', () => {
  const uid = 'access-' + createHash('sha256').update('actor:op').digest('hex');

  it('never persists the password and derives the uid from actor and operation', async () => {
    expect(await criarUsuarioAcessoHandler(req(corpo))).toEqual({
      uid,
      operationId: 'op',
      targetId: uid,
    });
    const command = m.start.mock.calls[0]?.[1].command;
    expect(command).toMatchObject({ action: A.createUser, targetId: uid, expectedVersion: null });
    expect(command.usuario).toMatchObject({ nome: 'User', email: 'u@example.com', ativo: true });
    expect(command.usuario).not.toHaveProperty('senha');
    expect(command.usuario).not.toHaveProperty('operationId');
    expect(m.provision.mock.calls[0]?.[3]).toBe('secret123');
  });

  it('carries every profile field of the body into the command', async () => {
    await criarUsuarioAcessoHandler(
      req({ ...corpo, cargos: ['c1', 'c2'], colaborador: true, isSuperUser: true }),
    );
    const input = m.start.mock.calls[0]?.[1];
    expect(input).toEqual({
      id: 'op',
      actorId: 'actor',
      tokenBits: BITS,
      command: {
        action: A.createUser,
        targetId: uid,
        expectedVersion: null,
        cargo: null,
        usuario: expect.objectContaining({
          nome: 'User',
          email: 'u@example.com',
          cargos: ['c1', 'c2'],
          colaborador: true,
          isSuperUser: true,
          ativo: true,
        }),
      },
    });
    expect(input.command.usuario).not.toHaveProperty('senha');
    expect(input.command.usuario).not.toHaveProperty('operationId');
  });

  it('refuses a null the HTTP body would have omitted: the client drops undefined keys', async () => {
    // The callable SDK sends `undefined` as `null`; `.default()` fills only `undefined`.
    const err = await rejeicao(criarUsuarioAcessoHandler(req({ ...corpo, colaborador: null })));
    expect(err.details).toEqual({ status: 400, code: 'INVALID_INPUT', operationId: null });
    expect(m.start).not.toHaveBeenCalled();
  });

  it('reports a superuser authorization refusal before provisioning', async () => {
    m.start.mockRejectedValue(new AccessError(403, 'SUPERUSER_PERMISSION', 'Sem permissão'));
    const err = await rejeicao(criarUsuarioAcessoHandler(req({ ...corpo, isSuperUser: true })));
    expect(err.code).toBe('permission-denied');
    expect(err.details).toEqual({ status: 403, code: 'SUPERUSER_PERMISSION', operationId: null });
    expect(m.provision).not.toHaveBeenCalled();
  });

  it('reports an Auth refusal during provisioning with the operation to follow', async () => {
    m.provision.mockRejectedValue(
      new FirebaseAuthError({ code: AuthErrorCode.INTERNAL_ERROR, message: 'unavailable' }),
    );
    const err = await rejeicao(criarUsuarioAcessoHandler(req(corpo)));
    expect(err.code).toBe('unavailable');
    expect(err.message).toBe('A criação da conta não foi concluída. Acompanhe a operação.');
    expect(err.details).toEqual({
      status: 502,
      code: 'auth/internal-error',
      operationId: 'op',
    });
  });

  it('returns a duplicate email as a conflict with the rejected operation ID', async () => {
    const message = 'Este e-mail já está em uso. Informe outro e-mail.';
    m.provision.mockRejectedValue(new AccessError(409, 'auth/email-already-exists', message, 'op'));
    const err = await rejeicao(criarUsuarioAcessoHandler(req(corpo)));
    expect(err.code).toBe('aborted');
    expect(err.message).toBe(message);
    expect(err.details).toEqual({
      status: 409,
      code: 'auth/email-already-exists',
      operationId: 'op',
    });
  });

  it('rejects a short password before starting anything', async () => {
    const err = await rejeicao(criarUsuarioAcessoHandler(req({ ...corpo, senha: '123' })));
    expect(err.details.code).toBe('INVALID_INPUT');
    expect(m.start).not.toHaveBeenCalled();
  });
});

describe('the permission check comes first', () => {
  const COMANDOS = ENTRADAS.filter(([nome]) => !nome.startsWith('lerAcesso'));
  const NAO_ALTERA = {
    code: 'permission-denied',
    message: 'Sem permissão atual para alterar acessos.',
    details: { status: 403, code: 'ACTOR_PERMISSION', operationId: null },
  };
  const NAO_LE = {
    code: 'permission-denied',
    message: 'Sem permissão para consultar esta operação.',
    details: { status: 403, code: 'READ_PERMISSION', operationId: null },
  };
  /**
   * Server states, each with the answers the coordinator would give in it. Were
   * the check not first, a caller without the permission would read them apart
   * (and the refresh's target read would answer 404 in the first two).
   */
  const ESTADOS: [string, () => void][] = [
    [
      'another operation holds the reservation',
      () => {
        m.snapshot.mockResolvedValue({ exists: false });
        m.start.mockRejectedValue(new AccessError(409, 'ACCESS_BUSY', 'Aguarde', 'other'));
        m.retry.mockRejectedValue(new AccessError(409, 'NOT_RETRYABLE', 'Indisponível'));
        m.get.mockResolvedValue({ ...operation, actorId: 'another' });
      },
    ],
    [
      'the named operation does not exist',
      () => {
        const ausente = new AccessError(404, 'OPERATION_MISSING', 'Operação não encontrada.');
        m.snapshot.mockResolvedValue({ exists: false });
        m.start.mockRejectedValue(new AccessError(409, 'VERSION_CONFLICT', 'Recarregue'));
        m.retry.mockRejectedValue(ausente);
        m.get.mockRejectedValue(ausente);
      },
    ],
    [
      "the named operation is another actor's",
      () => {
        m.snapshot.mockResolvedValue(operacaoDe('another'));
        m.start.mockRejectedValue(new AccessError(409, 'IDEMPOTENCY_CONFLICT', 'Outro comando'));
        m.retry.mockRejectedValue(new AccessError(409, 'NOT_RETRYABLE', 'Indisponível'));
        m.get.mockResolvedValue({ ...operation, actorId: 'another' });
      },
    ],
  ];
  async function recusa(chamar: () => Promise<unknown>) {
    const err = await rejeicao(chamar());
    for (const efeito of [m.start, m.get, m.retry, m.ceiling, m.provision]) {
      expect(efeito).not.toHaveBeenCalled();
    }
    // The one read allowed is the named operation's actor, for the exception below.
    for (const [path] of m.snapshot.mock.calls) expect(path).toBe('accessOperations');
    return { code: err.code, message: err.message, details: err.details };
  }

  describe.each([
    ['no permissions claim', { uid: 'actor' }],
    ['an empty mask', { uid: 'actor', permissions: '0' }],
    ['configuracoes.read only', { uid: 'actor', permissions: PERM.configuracoes.read.toString() }],
  ])('a caller with %s', (_, token) => {
    describe.each(ESTADOS)('when %s', (_, preparar) => {
      it.each(COMANDOS)('%s answers the same refusal, before any state', async (_, chamar) => {
        m.verify.mockResolvedValue(token);
        preparar();
        expect(await recusa(chamar)).toEqual(NAO_ALTERA);
      });
    });
  });

  describe.each([
    ['no permissions claim', { uid: 'actor' }],
    ['an empty mask', { uid: 'actor', permissions: '0' }],
  ])('a reader with %s', (_, token) => {
    it.each(ESTADOS)('is refused the operation alike when %s', async (_, preparar) => {
      m.verify.mockResolvedValue(token);
      preparar();
      expect(await recusa(() => lerAcessoHandler(req({ tipo: 'operacao', id: 'op' })))).toEqual(
        NAO_LE,
      );
    });
  });

  it('a refresh reads nothing at all, even naming an operation of its own', async () => {
    m.verify.mockResolvedValue({ uid: 'actor', permissions: '0' });
    m.snapshot.mockResolvedValue(operacaoDe('actor'));
    expect(
      await recusa(() =>
        comandarAcessoHandler(req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' })),
      ),
    ).toEqual(NAO_ALTERA);
    expect(m.snapshot).not.toHaveBeenCalled();
  });

  it.each(ENTRADAS)('%s costs an authorised caller no extra read', async (_, chamar) => {
    await chamar();
    expect(m.snapshot.mock.calls.filter(([path]) => path === 'accessOperations')).toEqual([]);
  });

  it('leaves an authorised caller every answer the coordinator gives', async () => {
    m.retry.mockRejectedValueOnce(new AccessError(409, 'NOT_RETRYABLE', 'Indisponível'));
    expect(
      (await rejeicao(comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' })))).details,
    ).toEqual({ status: 409, code: 'NOT_RETRYABLE', operationId: null });
    m.retry.mockRejectedValueOnce(new AccessError(404, 'OPERATION_MISSING', 'Não encontrada.'));
    expect(
      (await rejeicao(comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' })))).details,
    ).toEqual({ status: 404, code: 'OPERATION_MISSING', operationId: null });
    m.get.mockRejectedValueOnce(new AccessError(404, 'OPERATION_MISSING', 'Não encontrada.'));
    expect((await rejeicao(lerAcessoHandler(req({ tipo: 'operacao', id: 'op' })))).details).toEqual(
      { status: 404, code: 'OPERATION_MISSING', operationId: null },
    );
    m.start.mockRejectedValueOnce(new AccessError(409, 'IDEMPOTENCY_CONFLICT', 'Outro comando'));
    expect((await rejeicao(criarUsuarioAcessoHandler(req(corpo)))).details).toEqual({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      operationId: null,
    });
  });

  describe("an operation's own actor, self-demoted", () => {
    beforeEach(() => {
      m.verify.mockResolvedValue({ uid: 'actor', permissions: '0' });
      m.snapshot.mockResolvedValue(operacaoDe('actor'));
    });

    it('resumes it under the accepted authorization', async () => {
      expect(await comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' }))).toEqual({
        operationId: 'op',
        targetId: 'role',
      });
      expect(m.snapshot.mock.calls).toEqual([['accessOperations', 'op']]);
      expect(m.retry.mock.calls[0]?.slice(1)).toEqual(['op', 'actor', 0n]);
    });

    it('resends a command and the coordinator answers it, as before', async () => {
      expect(
        await comandarAcessoHandler(
          req(editar({ action: A.updateCargo, targetId: 'role', cargo: role })),
        ),
      ).toEqual({ operationId: 'op', targetId: 'role' });
      expect(m.start.mock.calls[0]?.[1]).toMatchObject({ id: 'op', tokenBits: 0n });
      await criarUsuarioAcessoHandler(req(corpo));
      expect(m.start.mock.calls[1]?.[1]).toMatchObject({ id: 'op', tokenBits: 0n });
      expect(m.provision).toHaveBeenCalledTimes(1);
    });
  });
});

describe('accessCall', () => {
  it.each([
    [400, 'invalid-argument'],
    [401, 'unauthenticated'],
    [403, 'permission-denied'],
    [404, 'not-found'],
    [409, 'aborted'],
    [422, 'failed-precondition'],
    [500, 'internal'],
    [502, 'unavailable'],
    [503, 'unavailable'],
    [418, 'internal'],
    [429, 'internal'],
  ])('maps AccessError status %i to %s, keeping the status in details', async (status, code) => {
    const err = await rejeicao(
      accessCall(() => Promise.reject(new AccessError(status, 'X', 'mensagem', 'op-1'))),
    );
    expect(err.code).toBe(code);
    expect(err.message).toBe('mensagem');
    expect(err.details).toEqual({ status, code: 'X', operationId: 'op-1' });
  });

  it('maps ZodError and SyntaxError to INVALID_INPUT', async () => {
    for (const failure of [z.string().safeParse(1).error, new SyntaxError('json')]) {
      const err = await rejeicao(accessCall(() => Promise.reject(failure)));
      expect(err.code).toBe('invalid-argument');
      expect(err.message).toBe('Dados inválidos.');
      expect(err.details).toEqual({ status: 400, code: 'INVALID_INPUT', operationId: null });
    }
  });

  it('passes a result through and rethrows anything unclassified unchanged', async () => {
    expect(await accessCall(() => Promise.resolve(1))).toBe(1);
    const outro = new HttpsError('internal', 'x');
    await expect(accessCall(() => Promise.reject(outro))).rejects.toBe(outro);
  });
});

describe('adminOrigins', () => {
  it('fails closed when unset', () => {
    expect(adminOrigins({})).toEqual([]);
    expect(adminOrigins({ ALLOWED_ADMIN_ORIGINS: ' , ' })).toEqual([]);
    expect(m.warn).not.toHaveBeenCalled();
  });
  it('reads the CSV trimmed, empties dropped', () => {
    expect(
      adminOrigins({ ALLOWED_ADMIN_ORIGINS: ' https://a.example , ,https://b.example:8443 ' }),
    ).toEqual(['https://a.example', 'https://b.example:8443']);
  });
  it('drops, with a warning, every entry that is not one exact origin', () => {
    const inexatas = [
      '*',
      'null',
      'https://a.example/',
      'https://a.example/admin',
      'HTTPS://A.EXAMPLE',
      'https://*.example',
      'a.example',
    ];
    expect(
      adminOrigins({ ALLOWED_ADMIN_ORIGINS: [...inexatas, 'http://localhost:3001'].join(',') }),
    ).toEqual(['http://localhost:3001']);
    expect(m.warn).toHaveBeenCalledTimes(inexatas.length);
    for (const origin of inexatas) {
      expect(m.warn).toHaveBeenCalledWith(expect.any(String), { origin });
    }
    expect(adminOrigins({ ALLOWED_ADMIN_ORIGINS: '*' })).toEqual([]);
  });
  it('adds the web dev origin under the functions emulator only', () => {
    expect(adminOrigins({ FUNCTIONS_EMULATOR: 'true' })).toEqual(['http://localhost:3000']);
    expect(
      adminOrigins({
        FUNCTIONS_EMULATOR: 'true',
        ALLOWED_ADMIN_ORIGINS: 'https://a.example,http://localhost:3000',
      }),
    ).toEqual(['https://a.example', 'http://localhost:3000']);
  });
  it('never adds it in a deployed function, whatever NODE_ENV says', () => {
    for (const env of [
      { NODE_ENV: 'development', ALLOWED_ADMIN_ORIGINS: 'https://a.example' },
      { FUNCTIONS_EMULATOR: 'false' },
      { FUNCTIONS_EMULATOR: '1' },
    ]) {
      expect(adminOrigins(env)).not.toContain('http://localhost:3000');
    }
  });
});

describe('the callables', () => {
  it('answers a preflight only for a listed origin', async () => {
    expect(await preflight(lerAcesso, ORIGENS[0]!)).toBe(ORIGENS[0]);
    expect(await preflight(comandarAcesso, ORIGENS[1]!)).toBe(ORIGENS[1]);
    expect(await preflight(criarUsuarioAcesso, 'https://evil.example')).toBeUndefined();
  });

  /** The module as a function instance would load it under `env`. */
  async function carregarCom(env: Record<string, string>) {
    vi.stubEnv('ALLOWED_ADMIN_ORIGINS', '');
    vi.stubEnv('FUNCTIONS_EMULATOR', '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.resetModules();
    const modulo = await import('./accessApi');
    return [modulo.lerAcesso, modulo.comandarAcesso, modulo.criarUsuarioAcesso];
  }

  it('allows no origin at all when ALLOWED_ADMIN_ORIGINS is unset', async () => {
    for (const callable of await carregarCom({})) {
      for (const origin of [...ORIGENS, 'http://localhost:3000', 'https://evil.example']) {
        expect(await preflight(callable, origin)).toBeUndefined();
      }
    }
    // The same through the installed library directly: `[]` is "no CORS headers", never "any".
    expect(
      await preflight(
        onCall({ cors: [] }, () => null),
        ORIGENS[0]!,
      ),
    ).toBeUndefined();
  });

  it('never turns a wildcard entry into an allow-any', async () => {
    for (const callable of await carregarCom({ ALLOWED_ADMIN_ORIGINS: '*' })) {
      expect(await preflight(callable, 'https://evil.example')).toBeUndefined();
    }
    expect(m.warn).toHaveBeenCalledWith(expect.any(String), { origin: '*' });
    // Why the filter exists: unfiltered, the installed `cors` reads a lone `*` as any origin.
    expect(
      await preflight(
        onCall({ cors: ['*'] }, () => null),
        'https://evil.example',
      ),
    ).toBe('*');
  });

  it('admits the web dev origin under the emulator', async () => {
    for (const callable of await carregarCom({ FUNCTIONS_EMULATOR: 'true' })) {
      expect(await preflight(callable, 'http://localhost:3000')).toBe('http://localhost:3000');
    }
  });

  it('keeps cors out of the deploy manifest and the region to the global options', () => {
    for (const callable of [lerAcesso, comandarAcesso, criarUsuarioAcesso]) {
      expect(callable.__endpoint.callableTrigger).toBeDefined();
      expect(callable.__endpoint.region).toBeUndefined();
      expect(JSON.stringify(callable.__endpoint)).not.toContain('example');
    }
    expect(criarUsuarioAcesso.__endpoint.timeoutSeconds).toBe(120);
  });

  it('are deployed under the names the browser calls (ACCESS_CALLABLE)', async () => {
    const nomes = Object.values(ACCESS_CALLABLE);
    expect(Object.keys(await import('./accessApi'))).toEqual(expect.arrayContaining(nomes));
    // The deployed name is the key `src/index.ts` exports, so an alias there
    // (`lerAcesso as …`) would strand the client just the same.
    const indice = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    const reexport = /export\s*\{([^}]*)\}\s*from\s*'\.\/access\/accessApi'/.exec(indice);
    expect(reexport?.[1]?.split(',').map((nome) => nome.trim())).toEqual(nomes);
  });
});

describe('results', () => {
  /** Documents as stored, keyed `<collection>/<id>`; the legacy ones carry no stamps. */
  const armazenados: Record<string, unknown> = {
    'cargos/role': {
      nome: 'Cargo',
      descricao: null,
      permissoes: '1',
      timestamp: 1_700_000_000_000,
    },
    'usuarios/u': { nome: 'User', email: 'u@example.com', cargos: ['role'], ativo: true },
    'usuarios/target': { nome: 'Target', ativo: true },
    'accessOperations/op': operacaoArmazenada,
  };

  it('are plain JSON the callable encoder passes through, in the shapes the web client parses', async () => {
    const real = await vi.importActual<typeof import('@delfrance/data/admin/cargo-claims')>(
      '@delfrance/data/admin/cargo-claims',
    );
    m.get.mockImplementation(real.getAccessOperation);
    m.snapshot.mockImplementation((path: string, id: string) => {
      const data = armazenados[`${path}/${id}`];
      return Promise.resolve(
        data === undefined
          ? { exists: false }
          : { exists: true, data: () => data, updateTime: { seconds: 1, nanoseconds: 2 } },
      );
    });
    const casos: [z.ZodType, unknown][] = [
      [cargoEditorResultSchema, await lerAcessoHandler(req({ tipo: 'cargo', id: 'role' }))],
      [usuarioEditorResultSchema, await lerAcessoHandler(req({ tipo: 'usuario', id: 'u' }))],
      [accessOperationSchema, await lerAcessoHandler(req({ tipo: 'operacao', id: 'op' }))],
      [
        accessAcceptedSchema,
        await comandarAcessoHandler(
          req(editar({ action: A.updateCargo, targetId: 'role', cargo: role })),
        ),
      ],
      [
        accessUidResultSchema,
        await comandarAcessoHandler(
          req({ tipo: 'recalcularClaims', uid: 'target', operationId: 'op' }),
        ),
      ],
      [
        accessAcceptedSchema,
        await comandarAcessoHandler(req({ tipo: 'retomar', operationId: 'op' })),
      ],
      [accessUidResultSchema, await criarUsuarioAcessoHandler(req(corpo))],
    ];
    expect(casos[2]?.[1]).toStrictEqual(operation);
    for (const [schema, result] of casos) {
      // toStrictEqual fails on an `undefined` key, a Date or a class instance: the
      // cases where JSON and the callable encoder disagree. Plain JSON, they agree.
      const wire: unknown = JSON.parse(JSON.stringify(result));
      expect(wire).toStrictEqual(result);
      expect(schema.parse(wire)).toStrictEqual(wire);
    }
  });
});
