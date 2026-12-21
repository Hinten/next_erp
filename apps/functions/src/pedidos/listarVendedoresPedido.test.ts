import { expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { PERM } from '@delfrance/auth';
const mocks = vi.hoisted(() => {
  // createReadCache captures Date.now when the module loads.
  vi.useFakeTimers({ toFake: ['Date'] });
  return { get: vi.fn(), select: vi.fn(), where: vi.fn() };
});
vi.mock('../lib/admin', () => ({ getDb: () => ({ collection: () => mocks }) }));
import { listarVendedoresPedidoHandler as list } from './listarVendedoresPedido';

function request(token?: Record<string, unknown>, data: unknown = {}) {
  return { auth: token ? { uid: 'actor', token } : undefined, data } as CallableRequest<unknown>;
}

it('requires order read access on every request and returns only internal names and IDs for 60 seconds', async () => {
  try {
    const reader = { permissions: PERM.pedido.read.toString() };
    await expect(list(request())).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(list(request(reader, { uid: 'other' }))).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    expect(mocks.where).not.toHaveBeenCalled();
    mocks.where.mockReturnValue(mocks);
    mocks.select.mockReturnValue(mocks);
    const doc = (id: string, nome: string, extra: object) => ({
      id,
      data: () => ({ nome, email: 'private', cargos: ['private'], ...extra }),
    });
    mocks.get.mockResolvedValue({
      docs: [
        doc('old', 'Zeca', { jaFoiColaborador: true, ativo: false }),
        doc('staff', 'Ana', { colaborador: true }),
        doc('admin', 'Clara', { isSuperUser: true }),
        doc('external', 'Contact', { externalId: 'chat' }),
      ],
    });
    const expected = [
      { uid: 'staff', nome: 'Ana' },
      { uid: 'admin', nome: 'Clara' },
      { uid: 'old', nome: 'Zeca' },
    ];
    expect(await list(request(reader))).toEqual(expected);
    expect(mocks.select).toHaveBeenCalledWith('nome', 'externalId');
    await expect(list(request({ permissions: '0' }))).rejects.toMatchObject({
      code: 'permission-denied',
    });
    vi.advanceTimersByTime(59999);
    expect(await list(request({ su: true }))).toEqual(expected);
    expect(mocks.get).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    await list(request(reader));
    expect(mocks.get).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
