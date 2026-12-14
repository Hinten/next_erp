import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { markPedidosPrinted } from '@/lib/pedido-print/batch';
import { MantineTestProvider } from '@/lib/testing/mantine';

// Hoisted spy so we can assert whether the batch build was triggered.
const { buildSpy } = vi.hoisted(() => ({
  buildSpy: vi.fn((..._args: unknown[]) => new Promise<unknown>(() => {})),
}));

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/pedido-print/batch', () => ({
  buildModelsInWaves: (...args: unknown[]) => buildSpy(...args),
  markPedidosPrinted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./ComumSheet', () => ({ ComumSheet: () => null }));
vi.mock('./awaitImages', () => ({ awaitImages: async () => undefined }));
const print = vi.fn();
vi.mock('react-to-print', () => ({ useReactToPrint: (options: unknown) => () => print(options) }));

import { PrintComumDialog } from './PrintComumDialog';

function renderDialog(props: {
  opened: boolean;
  pedidoIds: string[];
  alreadyPrintedCount: number;
}) {
  return render(
    <MantineTestProvider>
      <PrintComumDialog {...props} onClose={() => undefined} />
    </MantineTestProvider>,
  );
}

describe('PrintComumDialog — already-printed guard', () => {
  it('asks for confirmation (and does not build yet) when some were already printed', () => {
    buildSpy.mockClear();
    renderDialog({ opened: true, pedidoIds: ['a', 'b'], alreadyPrintedCount: 1 });
    const body = document.body.textContent ?? '';
    expect(body).toMatch(/já foi impresso/);
    expect(body).toContain('Imprimir mesmo assim');
    expect(buildSpy).not.toHaveBeenCalled();
  });

  it('builds directly when none were already printed', () => {
    buildSpy.mockClear();
    renderDialog({ opened: true, pedidoIds: ['a'], alreadyPrintedCount: 0 });
    expect(buildSpy).toHaveBeenCalledTimes(1);
  });
});

async function startPrint(combined = true, fail = false) {
  vi.clearAllMocks();
  const onEmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  buildSpy.mockResolvedValueOnce({
    models: [{ pedidoId: 'a' }, { pedidoId: 'c' }],
    failures: [{ pedidoId: 'b', message: 'offline' }],
  });
  print.mockImplementationOnce(({ onAfterPrint, onPrintError }) => {
    if (fail) onPrintError('print', new Error('Impressora indisponível'));
    else onAfterPrint();
  });
  render(
    <MantineTestProvider>
      <PrintComumDialog
        opened
        pedidoIds={['a', 'b', 'c']}
        alreadyPrintedCount={0}
        onClose={onClose}
        onEmit={combined ? onEmit : undefined}
      />
    </MantineTestProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Imprimir' }));
  return { onEmit, onClose };
}

describe('print completion', () => {
  it('stops when no models load', async () => {
    vi.clearAllMocks();
    buildSpy.mockResolvedValueOnce({
      models: [],
      failures: [{ pedidoId: 'a', message: 'offline' }],
    });
    const onEmit = vi.fn();
    render(
      <MantineTestProvider>
        <PrintComumDialog
          opened
          pedidoIds={['a']}
          alreadyPrintedCount={0}
          onClose={vi.fn()}
          onEmit={onEmit}
        />
      </MantineTestProvider>,
    );
    expect(await screen.findByText('Nenhum pedido pôde ser carregado.')).toBeTruthy();
    expect(print).not.toHaveBeenCalled();
    expect(markPedidosPrinted).not.toHaveBeenCalled();
    expect(onEmit).not.toHaveBeenCalled();
  });

  it('waits for confirmation and a successful write, then emits the printed IDs once', async () => {
    let finish!: () => void;
    vi.mocked(markPedidosPrinted).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { onEmit, onClose } = await startPrint();
    expect(screen.getByText(/impressão de 2 pedidos/)).toBeTruthy();
    expect(markPedidosPrinted).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'Imprimi, emitir NF-e' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(markPedidosPrinted).toHaveBeenCalledExactlyOnceWith({}, ['a', 'c'], expect.any(Number));
    expect(onEmit).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onEmit).toHaveBeenCalledExactlyOnceWith(['a', 'c']);
  });

  it('allows canceling after the native dialog without marking or emitting', async () => {
    const { onEmit, onClose } = await startPrint();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(markPedidosPrinted).not.toHaveBeenCalled();
    expect(onEmit).not.toHaveBeenCalled();
  });

  it('retries a failed write without printing again', async () => {
    vi.mocked(markPedidosPrinted).mockRejectedValueOnce(
      new FirebaseError('unavailable', 'offline'),
    );
    const { onEmit } = await startPrint();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimi, emitir NF-e' }));
    const retry = await screen.findByRole('button', { name: 'Tentar registrar e emitir NF-e' });
    expect(onEmit).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(onEmit).toHaveBeenCalledOnce());
    expect(print).toHaveBeenCalledOnce();
    expect(markPedidosPrinted).toHaveBeenCalledTimes(2);
  });

  it('stops on a print error', async () => {
    const { onEmit } = await startPrint(true, true);
    expect(screen.getByText('Impressora indisponível')).toBeTruthy();
    expect(markPedidosPrinted).not.toHaveBeenCalled();
    expect(onEmit).not.toHaveBeenCalled();
  });

  it('still marks immediately in standalone mode', async () => {
    await startPrint(false);
    expect(markPedidosPrinted).toHaveBeenCalledOnce();
    expect(screen.getByText(/Impressão enviada/)).toBeTruthy();
  });
});
