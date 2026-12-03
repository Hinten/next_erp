import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import { FunctionsError, type FunctionsErrorCodeCore } from 'firebase/functions';
import { comandarAcessoRequestSchema, criarUsuarioAcessoRequestSchema } from '@delfrance/schemas';

/**
 * The transport half of the access-administration client: which callable is
 * called with what, and how each way a callable can fail reaches the screens.
 * The screens branch on these classes — `AdminClientHttpError` keeps the form
 * and forgets the command id, `AdminClientNetworkError` keeps both so a resend
 * reuses the operation — so a wrong class is a wrong recovery, not a wording bug.
 */

const m = vi.hoisted(() => ({
  httpsCallable: vi.fn(),
  callable: vi.fn(),
  getFunctions: vi.fn(),
  functions: { sentinela: 'functions' },
}));
vi.mock('firebase/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/functions')>()),
  httpsCallable: m.httpsCallable,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFunctions: m.getFunctions }));

import {
  AdminClientHttpError,
  AdminClientNetworkError,
  AdminClientRespostaInvalidaError,
  createUser,
  refreshClaims,
  semUndefined,
} from './users';

const UUID = '00000000-0000-4000-8000-000000000000';
const PAYLOAD = { email: 'alguem@example.com', nome: 'Alguém', senha: 'secret123', cargos: [] };
const ACEITO = { uid: 'u1', operationId: 'op', targetId: 'u1' };

beforeEach(() => {
  vi.resetAllMocks();
  m.getFunctions.mockReturnValue(m.functions);
  m.httpsCallable.mockReturnValue(m.callable);
  m.callable.mockResolvedValue({ data: ACEITO });
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(UUID);
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The one call made: callable name, options, and the exact payload sent. */
function enviado() {
  expect(m.httpsCallable).toHaveBeenCalledTimes(1);
  expect(m.callable).toHaveBeenCalledTimes(1);
  const [functions, nome, opcoes] = m.httpsCallable.mock.calls[0] as unknown[];
  expect(functions).toBe(m.functions);
  return { nome, opcoes, dados: (m.callable.mock.calls[0] as unknown[])[0] };
}

async function falha(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (resolvido: unknown) => ({ resolvido }),
    (err: unknown) => err,
  );
}

describe('createUser', () => {
  it('⭐ calls criarUsuarioAcesso with a 130 s timeout — past the 120 s server timeout, not at the SDK 70 s default', async () => {
    await expect(createUser({ ...PAYLOAD, operationId: 'req-1' })).resolves.toEqual(ACEITO);
    expect(enviado()).toStrictEqual({
      nome: 'criarUsuarioAcesso',
      opcoes: { timeout: 130_000 },
      dados: { ...PAYLOAD, operationId: 'req-1' },
    });
  });

  it('mints an operation id when the caller gives none', async () => {
    await createUser(PAYLOAD);
    expect(enviado().dados).toStrictEqual({ ...PAYLOAD, operationId: UUID });
  });

  it('⭐ omits an undefined field instead of sending it as null', async () => {
    // The callable SDK encodes `undefined` as `null`, and the server's
    // `.default(false)` fills only `undefined` — so this exact payload, sent
    // as-is, fails INVALID_INPUT where the old HTTP body (JSON) dropped the key.
    await createUser({ ...PAYLOAD, colaborador: undefined, isSuperUser: undefined });
    const { dados } = enviado();
    expect(dados).toStrictEqual({ ...PAYLOAD, operationId: UUID });
    expect(criarUsuarioAcessoRequestSchema.parse(dados)).toMatchObject({
      colaborador: false,
      isSuperUser: false,
    });
  });
});

describe('refreshClaims', () => {
  it('calls comandarAcesso recalcularClaims with a fresh operation, no options', async () => {
    await expect(refreshClaims('u1')).resolves.toEqual(ACEITO);
    const { nome, opcoes, dados } = enviado();
    expect(nome).toBe('comandarAcesso');
    expect(opcoes).toBeUndefined();
    expect(dados).toStrictEqual({ tipo: 'recalcularClaims', uid: 'u1', operationId: UUID });
    expect(comandarAcessoRequestSchema.safeParse(dados).success).toBe(true);
  });
});

describe('semUndefined', () => {
  it('drops undefined keys at every depth and keeps null, arrays and non-plain objects', () => {
    const data = new Date(0);
    expect(
      semUndefined({
        a: undefined,
        b: null,
        c: { d: undefined, e: 0, f: [{ g: undefined, h: '' }] },
        data,
      }),
    ).toStrictEqual({ b: null, c: { e: 0, f: [{ h: '' }] }, data });
  });
});

describe('a refusal the server mapped (details present)', () => {
  it.each<
    [string, FunctionsErrorCodeCore, { status: number; code: string; operationId: string | null }]
  >([
    ['a busy coordinator', 'aborted', { status: 409, code: 'ACCESS_BUSY', operationId: 'outra' }],
    [
      '⭐ an unfinished account creation — unavailable, yet it HAS an answer',
      'unavailable',
      { status: 502, code: 'auth/internal-error', operationId: 'op' },
    ],
    [
      'an Admin init failure — internal, yet it HAS an answer',
      'internal',
      { status: 500, code: 'app/invalid-credential', operationId: null },
    ],
    [
      'a revoked token',
      'unauthenticated',
      { status: 401, code: 'auth/id-token-revoked', operationId: null },
    ],
  ])('%s keeps status, code and operation id', async (_, codigo, detalhes) => {
    m.callable.mockRejectedValue(new FunctionsError(codigo, 'Mensagem do servidor', detalhes));

    const err = await falha(createUser(PAYLOAD));

    expect(err).toBeInstanceOf(AdminClientHttpError);
    expect(err).not.toBeInstanceOf(AdminClientRespostaInvalidaError);
    expect(err).toMatchObject({ message: 'Mensagem do servidor', ...detalhes });
  });
});

describe('a call that never got a structured answer', () => {
  it.each<FunctionsErrorCodeCore>(['internal', 'unavailable', 'deadline-exceeded'])(
    '⭐ %s with no details is a network error, carrying the original',
    async (codigo) => {
      // A network drop, a CORS refusal, a timeout and an unhandled server error
      // all reach the SDK this way. Not an HttpError: the screens then keep the
      // command id, so a resend reuses the same operation.
      const original = new FunctionsError(codigo, codigo);
      m.callable.mockRejectedValue(original);

      const err = await falha(refreshClaims('u1'));

      expect(err).toBeInstanceOf(AdminClientNetworkError);
      expect(err).not.toBeInstanceOf(AdminClientHttpError);
      expect((err as AdminClientNetworkError).cause).toBe(original);
      expect((err as Error).message).toContain(`functions/${codigo}`);
    },
  );

  it('treats malformed details as no details', async () => {
    m.callable.mockRejectedValue(new FunctionsError('internal', 'x', { code: 'SEM_STATUS' }));
    expect(await falha(refreshClaims('u1'))).toBeInstanceOf(AdminClientNetworkError);
  });
});

describe('a framework refusal (no details)', () => {
  it.each<[FunctionsErrorCodeCore, number]>([
    ['invalid-argument', 400],
    ['unauthenticated', 401],
    ['permission-denied', 403],
    ['not-found', 404],
    ['aborted', 409],
    ['failed-precondition', 422],
    ['resource-exhausted', 500],
    ['already-exists', 500],
    ['unknown', 500],
    ['cancelled', 500],
  ])('%s → HTTP %i, code = the callable code, no operation', async (codigo, status) => {
    m.callable.mockRejectedValue(new FunctionsError(codigo, 'Unauthenticated'));

    const err = await falha(createUser(PAYLOAD));

    expect(err).toBeInstanceOf(AdminClientHttpError);
    expect(err).toMatchObject({ status, code: `functions/${codigo}`, operationId: null });
    expect((err as Error).message).toContain(`functions/${codigo}`);
  });

  it('derives the status from the code when details are malformed', async () => {
    m.callable.mockRejectedValue(
      new FunctionsError('failed-precondition', 'x', {
        status: '409',
        code: 'X',
        operationId: null,
      }),
    );
    expect(await falha(createUser(PAYLOAD))).toMatchObject({
      status: 422,
      code: 'functions/failed-precondition',
      operationId: null,
    });
  });

  it('maps a FirebaseError that is not a FunctionsError by its code alone', async () => {
    m.callable.mockRejectedValue(new FirebaseError('functions/permission-denied', 'x'));
    expect(await falha(createUser(PAYLOAD))).toMatchObject({
      status: 403,
      code: 'functions/permission-denied',
    });
  });
});

describe('anything that is not a FirebaseError', () => {
  it('propagates untouched from the call', async () => {
    const bug = new TypeError('boom');
    m.callable.mockRejectedValue(bug);
    await expect(createUser(PAYLOAD)).rejects.toBe(bug);
  });

  it('propagates untouched from the Functions instance (a missing region)', async () => {
    const semRegiao = new Error('NEXT_PUBLIC_FUNCTIONS_REGION is not set');
    m.getFunctions.mockImplementation(() => {
      throw semRegiao;
    });
    await expect(createUser(PAYLOAD)).rejects.toBe(semRegiao);
    expect(m.callable).not.toHaveBeenCalled();
  });
});

describe('an answer that is not the shape we claimed', () => {
  it('⭐ raises a typed error naming the failing fields, never values', async () => {
    // The caller reads `.uid` / `.operationId` immediately: `{}` must not pass.
    m.callable.mockResolvedValue({ data: {} });

    const err = await falha(createUser(PAYLOAD));

    expect(err).toBeInstanceOf(AdminClientRespostaInvalidaError);
    expect(err).toMatchObject({
      status: 200,
      code: 'RESPOSTA_INVALIDA',
      campos: ['uid', 'operationId', 'targetId'],
    });
  });

  it('calls it version skew between the access functions and this screen', async () => {
    m.callable.mockResolvedValue({ data: { uid: 'u1', permissions: 12345 } });

    const err = (await falha(refreshClaims('u1'))) as AdminClientRespostaInvalidaError;

    expect(err).toBeInstanceOf(AdminClientRespostaInvalidaError);
    expect(err.message).toContain('funções de acesso e esta tela estão em versões diferentes');
    // The deleted HTTP backend is no deploy target any more.
    expect(err.message).not.toContain('apps/integrations');
    expect(err.campos).toEqual(['operationId', 'targetId']);
  });

  it('rejects a null answer as well', async () => {
    m.callable.mockResolvedValue({ data: null });
    expect(await falha(createUser(PAYLOAD))).toMatchObject({ campos: ['(raiz)'] });
  });
});
