import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';

const { notifShowMock, escolherMock, cancelarPedidoMock, desvincularMock } = vi.hoisted(() => ({
  notifShowMock: vi.fn(),
  escolherMock: vi.fn(),
  cancelarPedidoMock: vi.fn(),
  desvincularMock: vi.fn(),
}));

vi.mock('@mantine/notifications', () => ({
  notifications: { show: notifShowMock },
}));
vi.mock('@/lib/pedidos/clientPort', () => ({
  createClientPedidoPort: vi.fn(() => ({})),
}));
vi.mock('@/lib/firebase/client', () => ({
  getFirebaseFirestore: vi.fn(() => ({})),
}));
vi.mock('@/app/(app)/pedidos/_components/ConfirmDialog', () => ({
  useEscolhaDialog: () => ({ escolher: escolherMock, element: null }),
}));
vi.mock('@delfrance/data/pedido', () => ({
  cancelarPedido: cancelarPedidoMock,
}));

import { useCancelarPedidoPrompt } from './useCancelarPedidoPrompt';

afterEach(() => {
  vi.clearAllMocks();
});

function montar(permitido = true) {
  return renderHook(() => useCancelarPedidoPrompt({ permitido, desvincular: desvincularMock }))
    .result;
}

/** The `value`s the question offered, in order. */
function opcoesOferecidas(): string[] {
  const pergunta = escolherMock.mock.calls[0]?.[0] as { opcoes: Array<{ value: string }> };
  return pergunta.opcoes.map((o) => o.value);
}

describe('useCancelarPedidoPrompt', () => {
  it('offers Desvincular first, then cancelar, then nada — with the move explained', async () => {
    escolherMock.mockResolvedValue('nada');
    const result = montar();

    await result.current.promptCancelarPedido('PED-1', 's1');

    expect(opcoesOferecidas()).toEqual(['desvincular', 'cancelar', 'nada']);
    const pergunta = escolherMock.mock.calls[0]?.[0] as { message: string };
    expect(pergunta.message).toMatch(/pedido cópia/);
    expect(pergunta.message).toMatch(/nova NF-e/);
  });

  it('without fiscal + pedido write the Desvincular choice is not offered', async () => {
    escolherMock.mockResolvedValue('nada');
    const result = montar(false);

    await result.current.promptCancelarPedido('PED-1', 's1');

    expect(opcoesOferecidas()).toEqual(['cancelar', 'nada']);
  });

  it('Desvincular moves THAT note without a second confirmation, and never cancels the pedido', async () => {
    escolherMock.mockResolvedValue('desvincular');
    desvincularMock.mockResolvedValue(true);
    const result = montar();

    await result.current.promptCancelarPedido('PED-1', 's1');

    expect(desvincularMock).toHaveBeenCalledWith('PED-1', { nfeId: 's1', semConfirmacao: true });
    expect(cancelarPedidoMock).not.toHaveBeenCalled();
  });

  it('a failed move still resolves — the cancelamento stays reported', async () => {
    escolherMock.mockResolvedValue('desvincular');
    desvincularMock.mockResolvedValue(false);
    const result = montar();

    await expect(result.current.promptCancelarPedido('PED-1', 's1')).resolves.toBeUndefined();
    expect(cancelarPedidoMock).not.toHaveBeenCalled();
  });

  it('"Cancelar o pedido também" cancels the pedido and moves nothing', async () => {
    escolherMock.mockResolvedValue('cancelar');
    cancelarPedidoMock.mockResolvedValue(true);
    const result = montar();

    await result.current.promptCancelarPedido('PED-1', 's1');

    // No usuarioRef: the onPedidoEstadoChanged trigger derives the actor from
    // this write's own auth context.
    expect(cancelarPedidoMock).toHaveBeenCalledWith(expect.anything(), { pedidoId: 'PED-1' });
    expect(desvincularMock).not.toHaveBeenCalled();
  });

  it('"Nada" leaves the pedido and the note untouched', async () => {
    escolherMock.mockResolvedValue('nada');
    const result = montar();

    await result.current.promptCancelarPedido('PED-1', 's1');

    expect(cancelarPedidoMock).not.toHaveBeenCalled();
    expect(desvincularMock).not.toHaveBeenCalled();
  });

  it('a FirebaseError warns without asserting the pedido stayed unchanged', async () => {
    escolherMock.mockResolvedValue('cancelar');
    cancelarPedidoMock.mockRejectedValue(new FirebaseError('permission-denied', 'nope'));
    const result = montar();

    // Resolves — the NF-e cancelamento already succeeded and must stay reported.
    await result.current.promptCancelarPedido('PED-1', 's1');

    expect(notifShowMock).toHaveBeenCalledWith({
      color: 'yellow',
      message: 'Não foi possível confirmar o cancelamento do pedido — verifique o pedido.',
    });
  });

  it('rethrows anything that is not a FirebaseError', async () => {
    escolherMock.mockResolvedValue('cancelar');
    cancelarPedidoMock.mockRejectedValue(new TypeError('bug'));
    const result = montar();

    await expect(result.current.promptCancelarPedido('PED-1', 's1')).rejects.toThrow(TypeError);
    expect(notifShowMock).not.toHaveBeenCalled();
  });
});
