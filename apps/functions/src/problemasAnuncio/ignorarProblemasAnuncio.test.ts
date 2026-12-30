import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { PERM } from '@delfrance/auth';

const mocks = vi.hoisted(() => ({ db: {}, aplicar: vi.fn() }));
vi.mock('../lib/admin', () => ({ getDb: () => mocks.db }));
vi.mock('@delfrance/data/admin/problemas-anuncio', () => ({
  aplicarAcaoNoProblemaAnuncio: mocks.aplicar,
}));
import { ignorarProblemasAnuncioHandler as chamar } from './ignorarProblemasAnuncio';

const ESCREVE = { permissions: PERM.produto.write.toString() };
const IGNORAR = {
  acao: 'ignorar',
  motivo: 'fora de linha',
  itens: [
    { id: 'a', assinatura: 'sa' },
    { id: 'b', assinatura: 'sb' },
  ],
};

function request(token: Record<string, unknown> | undefined, data: unknown) {
  return { auth: token ? { uid: 'op', token } : undefined, data } as CallableRequest<unknown>;
}

describe('ignorarProblemasAnuncio', () => {
  beforeEach(() => {
    mocks.aplicar.mockReset().mockResolvedValue('aplicado');
  });

  it('refuses everyone but a holder of produto.write (or su), writing nothing', async () => {
    await expect(chamar(request(undefined, IGNORAR))).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    await expect(
      chamar(request({ permissions: PERM.produto.read.toString() }, IGNORAR)),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(chamar(request(ESCREVE, { acao: 'apagar' }))).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    expect(mocks.aplicar).not.toHaveBeenCalled();
    await expect(chamar(request({ su: true }, IGNORAR))).resolves.toBeDefined();
  });

  it('hides each row with its own signature and the CALLER as author, and reports each one', async () => {
    mocks.aplicar.mockResolvedValueOnce('aplicado').mockResolvedValueOnce('mudou');
    await expect(chamar(request(ESCREVE, IGNORAR))).resolves.toEqual({
      resultados: [
        { id: 'a', resultado: 'aplicado' },
        { id: 'b', resultado: 'mudou' },
      ],
    });
    const quem = { uid: 'op', agoraMs: expect.any(Number) as number };
    expect(mocks.aplicar.mock.calls).toEqual([
      [mocks.db, 'a', { tipo: 'ignorar', motivo: 'fora de linha', assinatura: 'sa' }, quem],
      [mocks.db, 'b', { tipo: 'ignorar', motivo: 'fora de linha', assinatura: 'sb' }, quem],
    ]);
  });

  it('undoes it, writing a repeated id once', async () => {
    const itens = [{ id: 'a' }, { id: 'a' }];
    await expect(chamar(request(ESCREVE, { acao: 'reabrir', itens }))).resolves.toEqual({
      resultados: [{ id: 'a', resultado: 'aplicado' }],
    });
    expect(mocks.aplicar).toHaveBeenCalledExactlyOnceWith(
      mocks.db,
      'a',
      { tipo: 'reabrir' },
      expect.objectContaining({ uid: 'op' }),
    );
  });
});
