import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ESTADO_FRETE, type FreteDoPedido, type Pedido } from '@delfrance/schemas';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { FreteCell } from './PedidoCells';

type CheckoutSnapshot = { docs: { data: () => { timestamp: number | string | null } }[] };

const { db, checkoutQuery, getDocs } = vi.hoisted(() => ({
  db: {},
  checkoutQuery: vi.fn((_db: unknown, pedidoId: string) => `pedidos/${pedidoId}/checkout`),
  getDocs: vi.fn<() => Promise<CheckoutSnapshot>>(),
}));

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => db }));
vi.mock('@/lib/checkout/queries', () => ({ latestCheckoutQuery: checkoutQuery }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs,
}));
vi.mock('./EtiquetaRowAction', () => ({
  EtiquetaRowAction: () => <button type="button">Imprimir etiqueta</button>,
}));

function pedido(freteInicial: Partial<FreteDoPedido>): Pedido {
  // The freight cell uses only this block of the order fixture.
  return { freteInicial } as Pedido;
}

function checkoutSnapshot(timestamp: number | string | null): CheckoutSnapshot {
  return { docs: [{ data: () => ({ timestamp }) }] };
}

function renderFretes(frete: Partial<FreteDoPedido>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retry: false } },
  });
  render(
    <MantineTestProvider>
      <QueryClientProvider client={queryClient}>
        <FreteCell pedido={pedido({ estado: ESTADO_FRETE.entregue, ...frete })} pedidoId="p1" />
        <FreteCell pedido={pedido({ estado: ESTADO_FRETE.iniciado })} pedidoId="p2" />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  return queryClient;
}

function freightStatusTarget() {
  return screen.getByText('Entregue').closest('[aria-haspopup="dialog"]')!;
}

describe('checkout in the freight HoverCard', () => {
  beforeEach(() => {
    checkoutQuery.mockClear();
    getDocs.mockReset();
  });

  it('loads only the hovered order, shows its loader and date, and reuses a fresh result', async () => {
    let resolveCheckout!: (snapshot: CheckoutSnapshot) => void;
    const pending = new Promise<CheckoutSnapshot>((resolve) => {
      resolveCheckout = resolve;
    });
    getDocs.mockReturnValueOnce(pending);
    renderFretes({ codRastreio: 'TRK-1' });
    expect(getDocs).not.toHaveBeenCalled();

    const status = freightStatusTarget();
    fireEvent.mouseEnter(status);

    expect(await screen.findByRole('status', { name: 'Carregando data do checkout' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copiar rastreio' })).toBeTruthy();
    expect(checkoutQuery).toHaveBeenCalledExactlyOnceWith(db, 'p1');
    expect(getDocs).toHaveBeenCalledExactlyOnceWith('pedidos/p1/checkout');
    expect(screen.queryByRole('button', { name: 'Imprimir etiqueta' })).toBeNull();

    const date = new Date('2026-10-14T16:25:00.000Z');
    const formatted = date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    resolveCheckout(checkoutSnapshot(date.getTime()));
    expect((await screen.findByText(formatted)).getAttribute('datetime')).toBe(date.toISOString());
    expect(screen.queryByRole('status')).toBeNull();

    fireEvent.mouseLeave(status);
    await waitForElementToBeRemoved(() => screen.queryByText(formatted));
    fireEvent.mouseEnter(status);
    expect(await screen.findByText(formatted)).toBeTruthy();
    expect(getDocs).toHaveBeenCalledTimes(1);
  });

  it('rechecks a missing checkout on reopen and renders a legacy timestamp if it appears', async () => {
    const iso = '2026-10-14T16:25:00.000Z';
    getDocs.mockResolvedValueOnce({ docs: [] }).mockResolvedValueOnce(checkoutSnapshot(iso));
    renderFretes({});
    const status = freightStatusTarget();
    fireEvent.mouseEnter(status);
    const empty = await screen.findByText('Nenhum checkout registrado.');

    fireEvent.mouseLeave(status);
    await waitForElementToBeRemoved(empty);
    fireEvent.mouseEnter(status);
    const formatted = new Date(iso).toLocaleString('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
    expect((await screen.findByText(formatted)).getAttribute('datetime')).toBe(iso);
    expect(getDocs).toHaveBeenCalledTimes(2);
  });

  it('omits the checkout row when its date is missing and tracking is available', async () => {
    getDocs.mockResolvedValueOnce(checkoutSnapshot(null));
    const client = renderFretes({ codRastreio: 'TRK-1' });
    fireEvent.mouseEnter(freightStatusTarget());

    await waitFor(() => expect(client.getQueryData(['pedido-frete-checkout', 'p1'])).toBeNull());
    expect(screen.getByText('TRK-1', { exact: false })).toBeTruthy();
    expect(screen.queryByText('Checkout')).toBeNull();
  });

  it('keeps the label action and dispatch deadline available if the checkout read fails', async () => {
    getDocs.mockRejectedValueOnce(new Error('Firestore unavailable'));
    renderFretes({ printLabelId: 'label-1', prazoDespacho: 1_792_000_000_000_000 });
    fireEvent.mouseEnter(freightStatusTarget());

    expect(await screen.findByText('Não foi possível carregar o checkout.')).toBeTruthy();
    expect(screen.getByText('Prazo:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Imprimir etiqueta' })).toBeTruthy();
  });
});
