import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SERVER_ANSWER_TIMEOUT_MS } from '@delfrance/ui';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  exists: false,
  snap: {} as { data: null; loading: boolean; error: undefined; fromCache?: boolean },
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => h.exists }) }),
}));
vi.mock('@delfrance/data/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: () => h.snap,
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/pedidoCollection', () => ({ pedidoCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('./PedidoForm', () => ({ PedidoForm: () => null }));
vi.mock('./useEmitirEntradaPrompt', () => ({ useEmitirEntradaPrompt: () => ({}) }));
vi.mock('./usePedidoEnderecoCopyPreparation', () => ({
  usePedidoEnderecoCopyPreparation: () => ({}),
}));

import { EditarPedidoView } from './EditarPedidoView';

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <EditarPedidoView />
      </MantineTestProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  h.exists = false;
  vi.useFakeTimers();
  h.snap = { data: null, loading: false, error: undefined };
});
afterEach(() => vi.useRealTimers());

describe('EditarPedidoView — is the pedido really missing?', () => {
  it('an empty cached snapshot waits, then says the server did not answer', () => {
    h.snap.fromCache = true;
    show();
    expect(screen.queryByText('Pedido não encontrado.')).toBeNull();
    advance(SERVER_ANSWER_TIMEOUT_MS);
    expect(screen.queryByText('Pedido não encontrado.')).toBeNull();
    expect(screen.getByText('Não foi possível conferir este registro no servidor')).toBeTruthy();
  });

  it('absence confirmed by the server is "não encontrado"', async () => {
    h.snap.fromCache = false;
    show();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('Pedido não encontrado.')).toBeTruthy();
  });

  it('absence reported by a damaged cache is not', async () => {
    h.snap.fromCache = false;
    h.exists = true;
    show();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByText('Pedido não encontrado.')).toBeNull();
    expect(screen.getByText(/este navegador não consegue abri-lo/)).toBeTruthy();
  });
});
