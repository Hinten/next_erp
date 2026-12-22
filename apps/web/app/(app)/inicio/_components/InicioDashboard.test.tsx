import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
const mocks = vi.hoisted(() => ({ checkout: vi.fn(), dispatch: vi.fn() }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/inicio/queries', async (original) => ({
  ...(await original<typeof import('@/lib/inicio/queries')>()),
  loadCheckoutInicio: mocks.checkout,
  loadDespachoInicio: mocks.dispatch,
}));
vi.mock('@mantine/charts', () => ({
  PieChart: ({ data }: { data: unknown }) => <div data-testid="pie">{JSON.stringify(data)}</div>,
}));
import { CheckoutCard, DespachoCard } from './InicioDashboard';

describe('dispatch card', () => {
  it.each([
    [3, 1, 25, 'Checkout pendente, incluindo atrasados'],
    [0, 2, 100, 'Todos os checkouts concluídos'],
    [0, 0, 0, 'Nenhum pedido no período'],
  ] as const)(
    'shows %i pending and %i dispatched',
    async (faltam, despachados, progress, message) => {
      mocks.dispatch.mockResolvedValue({
        faltam,
        despachados,
        total: faltam + despachados,
        atrasados: faltam ? 1 : 0,
        faltaImprimir: 0,
        paraAmanha: faltam,
        proximosDias: 5,
        proximosDiasSemImpressao: 2,
      });
      const client = new QueryClient();
      const view = render(
        <MantineTestProvider>
          <QueryClientProvider client={client}>
            <DespachoCard
              uid="u"
              day={new Date(2026, 8, faltam ? 25 : 26).getTime()}
              canalId="a"
              nome="Balcão"
            />
          </QueryClientProvider>
        </MantineTestProvider>,
      );
      await screen.findByText(message);
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(String(progress));
      expect(screen.getAllByRole('link')).toHaveLength(8);
      const preview = screen.getByRole('link', { name: faltam ? 'Para segunda' : 'Para amanhã' });
      expect(preview.getAttribute('aria-description')).toBe(String(faltam));
      const url = new URL(preview.getAttribute('href')!, 'https://example.com');
      expect(JSON.parse(url.searchParams.get('inicioDespacho')!.slice(3))).toEqual({
        canalId: 'a',
        metrica: 'paraAmanha',
        inicioUs: new Date(2026, 8, faltam ? 26 : 27).getTime() * 1000,
        fimUs: new Date(2026, 8, faltam ? 29 : 28).getTime() * 1000 - 1,
      });
      const pending = screen.getByRole('link', { name: 'Faltam' });
      expect(pending.textContent).toBe('Faltam' + faltam);
      expect(decodeURIComponent(pending.getAttribute('href')!)).toContain('"metrica":"faltam"');
      view.unmount();
      client.clear();
    },
  );
});

describe('checkout card', () => {
  it('switches chart periods using loaded counts and keeps unknown users', async () => {
    mocks.checkout.mockResolvedValue({
      total: { dia: 1, semana: 3, mes: 2 },
      rows: [{ userId: null, label: 'Outros usuários', dia: 1, semana: 3, mes: 2 }],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MantineTestProvider>
        <QueryClientProvider client={client}>
          <CheckoutCard uid="u" day={1} />
        </QueryClientProvider>
      </MantineTestProvider>,
    );
    expect(screen.getByRole('link', { name: 'Checkout' }).getAttribute('href')).toBe(
      '/despacho/checkout',
    );
    await waitFor(() => expect(screen.getByTestId('pie').textContent).toContain('"value":1'));
    fireEvent.click(screen.getByText('Semana', { selector: 'span' }));
    expect(screen.getByTestId('pie').textContent).toContain('"value":3');
    fireEvent.click(screen.getByText('Mês', { selector: 'span' }));
    expect(screen.getByTestId('pie').textContent).toContain('"value":2');
    expect(screen.getByText('Outros usuários')).toBeTruthy();
    expect(mocks.checkout).toHaveBeenCalledOnce();
    client.clear();
  });
});
