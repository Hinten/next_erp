import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { PERM, PERMISSOES_RELATORIOS_VENDAS } from '@delfrance/auth';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { compareSales } from '@/lib/reports/yearlySales';
import SalesChart from './SalesChart';
import SalesPage from './page';

const mock = vi.hoisted(() => ({ call: vi.fn(), permissions: '' }));
vi.mock('@/lib/auth/useTenant', () => ({
  useTenant: () => ({ claims: { uid: 'viewer', permissions: mock.permissions }, loading: false }),
}));
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: { uid: 'viewer' } }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFunctions: () => ({}) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => mock.call }));
vi.mock('./StatusReport', () => ({ default: () => <span>Análise operacional</span> }));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => children,
  BarChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
    <>
      <output data-testid="bars">{JSON.stringify(data)}</output>
      {children}
    </>
  ),
  LineChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
    <>
      <output data-testid="lines">{JSON.stringify(data)}</output>
      {children}
    </>
  ),
  Bar: ({ dataKey, fill, fillOpacity }: { dataKey: string; fill: string; fillOpacity: number }) => (
    <span data-testid={dataKey} data-fill={fill} data-opacity={fillOpacity} />
  ),
  Line: ({
    dataKey,
    stroke,
    strokeDasharray,
  }: {
    dataKey: string;
    stroke: string;
    strokeDasharray?: string;
  }) => <span data-testid={dataKey} data-stroke={stroke} data-dash={strokeDasharray} />,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  ReferenceLine: () => null,
}));

afterEach(() => vi.restoreAllMocks());
it('only queries on request, reuses both periods across controls and clears results on revocation', async () => {
  const geradoEm = Date.parse('2026-01-04T14:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(geradoEm);
  mock.permissions = PERMISSOES_RELATORIOS_VENDAS.toString();
  mock.call.mockResolvedValue({
    data: {
      geradoEm,
      operacoesNaoResolvidas: 1,
      valoresInvalidos: 1,
      contas: [{ id: 'a', nome: 'Filial', ativa: false, tipo: INTEGRACAO_TIPO.amazon }],
      linhas: [
        {
          dia: '2026-01-01',
          conta: 'a',
          anterior: false,
          bruto: 20000,
          devolucoes: 0,
          pedidos: 1,
        },
        { dia: '2026-01-03', conta: 'a', anterior: false, bruto: 0, devolucoes: 3000, pedidos: 0 },
        { dia: '2026-01-01', conta: null, anterior: false, bruto: 1000, devolucoes: 0, pedidos: 1 },
        { dia: '2025-01-01', conta: 'a', anterior: true, bruto: 12500, devolucoes: 0, pedidos: 1 },
      ],
    },
  });
  const client = new QueryClient();
  const ui = () => (
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <SalesPage />
      </QueryClientProvider>
    </MantineTestProvider>
  );
  const view = render(ui());
  expect(mock.call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));
  const summary = await screen.findByRole('region', { name: 'Vendas líquidas' });
  expect(mock.call).toHaveBeenCalledWith({
    incluirCores: true,
    inicio: '2026-01-01',
    fim: '2026-01-03',
  });
  expect(within(summary).getByText('R$ 180,00')).toBeTruthy();
  expect(screen.getByText(/entrada\(s\) sem operação/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Lojas de Amazon' }));
  fireEvent.click(screen.getByRole('button', { name: 'Filial — inativo' }));
  expect(within(summary).getByText('R$ 170,00')).toBeTruthy();
  expect(JSON.parse(screen.getByTestId('bars').textContent!)).toMatchObject([
    { current: 20000, previous: 12500 },
    { current: 0, previous: 0 },
    { current: -3000, previous: 0 },
  ]);
  fireEvent.click(screen.getByText('Acumulado'));
  expect(JSON.parse(screen.getByTestId('lines').textContent!)).toMatchObject([
    { current: 20000, previous: 12500 },
    { current: 20000, previous: 12500 },
    { current: 17000, previous: 12500 },
  ]);
  fireEvent.click(screen.getByText('Mensal'));
  expect(JSON.parse(screen.getByTestId('lines').textContent!)).toMatchObject([
    { current: 17000, previous: 12500 },
  ]);
  fireEvent.change(screen.getByLabelText('Indicador'), { target: { value: 'devolucoes' } });
  expect(JSON.parse(screen.getByTestId('lines').textContent!)).toMatchObject([
    { current: 3000, previous: 0 },
  ]);
  fireEvent.click(screen.getByText('Detalhamento diário'));
  expect(await screen.findByText('03/01/2026')).toBeTruthy();
  expect(mock.call).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  await screen.findByRole('region', { name: 'Vendas líquidas' });
  expect(mock.call).toHaveBeenCalledTimes(2);
  mock.permissions = PERM.pedido.read.toString();
  view.rerender(ui());
  expect(screen.queryByRole('region', { name: 'Vendas líquidas' })).toBeNull();
  mock.permissions = PERMISSOES_RELATORIOS_VENDAS.toString();
  view.rerender(ui());
  expect(screen.queryByRole('region', { name: 'Vendas líquidas' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Por estado' }));
  expect(screen.getByText('Análise operacional')).toBeTruthy();
});

it('keeps colors per store within one marketplace and distinguishes cumulative periods', () => {
  const dia = '2026-01-01';
  const report = {
    geradoEm: Date.parse('2026-01-04T14:00Z'),
    operacoesNaoResolvidas: 0,
    valoresInvalidos: 0,
    contas: ['a', 'b', 'c'].map((id, i) => ({
      id,
      nome: id,
      tipo: INTEGRACAO_TIPO.amazon,
      ativa: i === 0,
      cor: [0xff128899, 0x0055cc, null][i] ?? null,
    })),
    linhas: ['a', 'b', 'c'].map((conta, i) => ({
      conta,
      dia,
      anterior: false,
      bruto: 100 + i,
      devolucoes: 0,
      pedidos: 1,
    })),
  };
  const ui = (store: string | null) => (
    <MantineTestProvider>
      <SalesChart
        data={compareSales(report, { inicio: dia, fim: dia }, 'Amazon', store)}
        market="Amazon"
        platforms={['Amazon']}
        select={vi.fn()}
      />
    </MantineTestProvider>
  );
  const view = render(ui(null));
  expect(JSON.parse(screen.getByTestId('bars').textContent!)[0].values).toMatchObject({
    current0: 100,
    current1: 101,
    current2: 102,
  });
  expect(screen.getByTestId('values.current0').dataset.fill).toBe('#128899');
  expect(screen.getByTestId('values.previous0').dataset.opacity).toBe('0.45');
  expect(screen.getByTestId('values.current1').dataset.fill).toBe('#0055cc');
  expect(screen.getByTestId('values.current2').dataset.fill).toBe('var(--mantine-color-gray-6)');
  fireEvent.click(screen.getByText('Acumulado'));
  expect(screen.getByTestId('current').dataset.stroke).toBe('var(--mantine-primary-color-filled)');
  expect(screen.getByTestId('previous').dataset.dash).toBe('6 4');
  expect(screen.getByTestId('previous').dataset.stroke).toBe('var(--mantine-color-gray-6)');
  view.rerender(ui('b'));
  expect(screen.getByTestId('current').dataset.stroke).toBe('#0055cc');
  expect(screen.getByTestId('current').dataset.dash).toBeUndefined();
});
