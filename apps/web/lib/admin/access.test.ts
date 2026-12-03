import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCESS_ACTION as A,
  ACCESS_PHASE as P,
  cargoSchema,
  comandarAcessoRequestSchema,
  lerAcessoRequestSchema,
  usuarioSchema,
  type AccessOperation,
} from '@delfrance/schemas';

/**
 * Each editor function → the callable it names and the EXACT payload it sends
 * (`toStrictEqual`, so a stray `undefined` key fails), plus a parse of that
 * payload with the server's own request schema: the wire the old HTTP routes
 * accepted must be the wire the callables accept.
 */

const m = vi.hoisted(() => ({
  httpsCallable: vi.fn(),
  callable: vi.fn(),
  functions: { sentinela: 'functions' },
}));
vi.mock('firebase/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/functions')>()),
  httpsCallable: m.httpsCallable,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFunctions: () => m.functions }));

import {
  readAccessOperation,
  readCargo,
  readUsuario,
  retryAccessOperation,
  saveCargo,
  saveUsuario,
} from './access';
import { AdminClientRespostaInvalidaError } from './users';

const CARGO = cargoSchema.parse({ nome: 'Cargo', descricao: null, permissoes: '1' });
const USUARIO = usuarioSchema.parse({ nome: 'User', email: 'u@example.com', cargos: ['role'] });
const ACEITO = { operationId: 'op', targetId: 'role' };
const OPERACAO: AccessOperation = {
  id: 'op',
  actorId: 'actor',
  ceiling: '3',
  command: {
    action: A.deleteCargo,
    targetId: 'role',
    expectedVersion: '1:0',
    cargo: null,
    usuario: null,
  },
  phase: P.validating,
  committed: false,
  cursor: null,
  validated: 0,
  processed: 0,
  updated: 0,
  unchanged: 0,
  missing: 0,
  external: 0,
  attempts: 0,
  startedAt: 1,
  progressAt: 1,
  finishedAt: null,
  leaseOwner: null,
  leaseUntil: 0,
  errorCode: null,
  errorMessage: null,
  errorTarget: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  m.httpsCallable.mockReturnValue(m.callable);
});

/** The one call made: callable name, options, and the exact payload sent. */
function enviado() {
  expect(m.httpsCallable).toHaveBeenCalledTimes(1);
  expect(m.callable).toHaveBeenCalledTimes(1);
  const [functions, nome, opcoes] = m.httpsCallable.mock.calls[0] as unknown[];
  expect(functions).toBe(m.functions);
  return { nome, opcoes, dados: (m.callable.mock.calls[0] as unknown[])[0] };
}

describe('reads go through lerAcesso', () => {
  it.each([
    ['readCargo', () => readCargo('role'), 'cargo', { value: CARGO, version: '1:2' }],
    ['readUsuario', () => readUsuario('role'), 'usuario', { value: USUARIO, version: '1:2' }],
    ['readAccessOperation', () => readAccessOperation('role'), 'operacao', OPERACAO],
  ] as const)('%s', async (_, ler, tipo, resposta) => {
    m.callable.mockResolvedValue({ data: resposta });

    await expect(ler()).resolves.toEqual(resposta);

    expect(enviado()).toStrictEqual({
      nome: 'lerAcesso',
      opcoes: undefined,
      dados: { tipo, id: 'role' },
    });
    expect(lerAcessoRequestSchema.safeParse(enviado().dados).success).toBe(true);
  });

  it('validates the record it hands to the editor', async () => {
    // A read without a version would let the editor save with no precondition.
    m.callable.mockResolvedValue({ data: { value: CARGO } });
    await expect(readCargo('role')).rejects.toBeInstanceOf(AdminClientRespostaInvalidaError);
  });

  it('validates the operation it polls', async () => {
    m.callable.mockResolvedValue({ data: { ...OPERACAO, phase: 'desconhecida' } });
    await expect(readAccessOperation('op')).rejects.toMatchObject({ campos: ['phase'] });
  });
});

describe('commands go through comandarAcesso', () => {
  it.each([
    [
      'retryAccessOperation → retomar',
      () => retryAccessOperation('op'),
      { tipo: 'retomar', operationId: 'op' },
    ],
    [
      '⭐ saveCargo without an id → createCargo, targetId null',
      () => saveCargo(null, CARGO, null, 'op'),
      {
        tipo: 'editar',
        action: A.createCargo,
        targetId: null,
        operationId: 'op',
        expectedVersion: null,
        cargo: CARGO,
      },
    ],
    [
      'saveCargo with an id and a cargo → updateCargo',
      () => saveCargo('role', CARGO, '1:2', 'op'),
      {
        tipo: 'editar',
        action: A.updateCargo,
        targetId: 'role',
        operationId: 'op',
        expectedVersion: '1:2',
        cargo: CARGO,
      },
    ],
    [
      '⭐ saveCargo with an id and NO cargo → deleteCargo, cargo sent as null',
      () => saveCargo('role', null, '1:2', 'op'),
      {
        tipo: 'editar',
        action: A.deleteCargo,
        targetId: 'role',
        operationId: 'op',
        expectedVersion: '1:2',
        cargo: null,
      },
    ],
    [
      'saveUsuario → updateUser',
      () => saveUsuario('u', USUARIO, '1:2', 'op'),
      {
        tipo: 'editar',
        action: A.updateUser,
        targetId: 'u',
        operationId: 'op',
        expectedVersion: '1:2',
        usuario: USUARIO,
      },
    ],
  ] as const)('%s', async (_, comandar, payload) => {
    m.callable.mockResolvedValue({ data: ACEITO });

    await expect(comandar()).resolves.toEqual(ACEITO);

    expect(enviado()).toStrictEqual({ nome: 'comandarAcesso', opcoes: undefined, dados: payload });
    expect(comandarAcessoRequestSchema.safeParse(enviado().dados).success).toBe(true);
  });

  it('⭐ omits an undefined stamp inside the document instead of sending it as null', async () => {
    // A form value can carry `ultimaModificacao: undefined`, which the SDK would
    // send as null. The old JSON body dropped it, and any `.default()` field
    // inside the document (`ativo`, `colaborador`, …) rejects that null.
    m.callable.mockResolvedValue({ data: ACEITO });
    await saveUsuario('u', { ...USUARIO, ultimaModificacao: undefined }, '1:2', 'op');
    expect((enviado().dados as { usuario: unknown }).usuario).toStrictEqual(USUARIO);
  });

  it('validates the acceptance before the screen remembers its operation', async () => {
    m.callable.mockResolvedValue({ data: { operationId: 'op' } });
    await expect(saveCargo('role', CARGO, '1:2', 'op')).rejects.toMatchObject({
      campos: ['targetId'],
    });
  });
});
