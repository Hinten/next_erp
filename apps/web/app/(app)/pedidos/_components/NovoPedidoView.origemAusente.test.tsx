import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

/**
 * The three create pages that start from an existing pedido may say that it does not exist only
 * when the SERVER said so. The REAL client port runs, over a stubbed Firestore.
 */

const h = vi.hoisted(() => ({
  params: new URLSearchParams(),
  /** What this browser's cache shows, what the server holds, and whether there is a network. */
  noCache: null as Record<string, unknown> | null,
  noServidor: false,
  semRede: false,
  perguntas: 0,
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: async () => {
    // Offline, the SDK rejects a document that the cache does not hold.
    if (h.semRede) throw new FirebaseError('unavailable', 'the client is offline');
    return { exists: () => h.noCache !== null, data: () => h.noCache };
  },
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    h.perguntas += 1;
    return fn({ get: () => Promise.resolve({ exists: () => h.noServidor }) });
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => h.params,
}));
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('@/lib/firebase/client', () => ({
  getFirebaseFirestore: () => ({}),
  getFirebaseFunctions: () => ({}),
}));
vi.mock('@/lib/data/pedidoCollection', () => ({
  pedidoCollection: { docRef: (_db: unknown, _ctx: unknown, id: string) => ({ id }) },
}));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('@/lib/mercado-livre/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/mercado-livre/client')>()),
  useMercadoLivreClient: () => null,
}));
vi.mock('@/lib/shopee/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/shopee/client')>()),
  useShopeeClient: () => null,
}));
vi.mock('./useEmitirEntradaPrompt', () => ({
  useEmitirEntradaPrompt: () => ({ promptEmitirEntrada: vi.fn(), element: null }),
}));
vi.mock('./usePedidoEnderecoCopyPreparation', () => ({
  usePedidoEnderecoCopyPreparation: () => ({ prepareSubmit: vi.fn(), element: null }),
}));
vi.mock('./PedidoForm', () => ({ PedidoForm: () => <div>formulário</div> }));

const { NovoPedidoView } = await import('./NovoPedidoView');

function abrir(direcao: 'entrada' | 'saida', parametro: string) {
  h.params = new URLSearchParams({ [parametro]: 'ped-1' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <NovoPedidoView direcao={direcao} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.noCache = null;
  h.noServidor = false;
  h.semRede = false;
  h.perguntas = 0;
});
afterEach(() => onlineManager.setOnline(true));

describe.each([
  ['duplicar', 'saida', 'copiarDe', /O pedido a ser duplicado não existe mais/],
  ['devolução integral', 'entrada', 'devolucaoDe', /O pedido de origem .* não existe mais/],
  ['troca', 'saida', 'trocaDe', /Pedido ped-1 não encontrado/],
] as const)('%s — is the origin pedido really missing?', (_nome, direcao, parametro, ausente) => {
  it('an absence the server confirms says so, asked once', async () => {
    abrir(direcao, parametro);
    expect(await screen.findByText(ausente)).toBeTruthy();
    expect(h.perguntas).toBe(1);
  });

  it('a pedido hidden by a damaged cache does not, and is not asked about again', async () => {
    h.noServidor = true;
    abrir(direcao, parametro);
    expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
    expect(screen.queryByText(ausente)).toBeNull();
    expect(h.perguntas).toBe(1);
  });

  it('offline says that it could not check', async () => {
    onlineManager.setOnline(false);
    h.semRede = true;
    abrir(direcao, parametro);
    expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
    expect(screen.queryByText(ausente)).toBeNull();
  });
});

it('the retry opens the form once the server answers', async () => {
  h.semRede = true;
  abrir('saida', 'copiarDe');
  const tentar = await screen.findByRole('button', { name: 'Tentar de novo' });
  h.semRede = false;
  h.noCache = { ehSaida: true, estado: ESTADO_PEDIDO.pago, numero: 'V1', itens: {} };
  fireEvent.click(tentar);
  expect(await screen.findByText('formulário')).toBeTruthy();
  expect(h.perguntas).toBe(0);
});
