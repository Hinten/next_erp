import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { SUPERUSER_MASK } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { SidebarNav } from '../_components/SidebarNav';
import CheckoutPage from '../despacho/checkout/page';
import PedidosLayout from '../pedidos/layout';
import RelatoriosLayout from './layout';
import RelatoriosIndexPage from './page';

const auth = vi.hoisted(() => ({
  pathname: '/relatorios',
  permissions: '',
  loading: false,
  replace: vi.fn(),
  recentOrders: vi.fn(),
}));

vi.mock('@/lib/problemasAnuncio/useContagemProblemas', () => ({
  useContagemProblemas: () => null,
}));
vi.mock('next/navigation', () => ({
  usePathname: () => auth.pathname,
  useRouter: () => ({ replace: auth.replace }),
}));
vi.mock('@/lib/auth/useTenant', () => ({
  useTenant: () => ({ claims: { permissions: auth.permissions }, loading: auth.loading }),
}));
vi.mock('./_components/useRecentPedidos', () => ({ useRecentPedidos: auth.recentOrders }));
vi.mock('../despacho/checkout/_components/CheckoutScreen', () => ({
  CheckoutScreen: () => <div>Operação de checkout</div>,
}));

const SALES_ROUTES = [
  '/relatorios/produtos',
  '/relatorios/vendas',
  '/relatorios/mais-vendidos',
  '/relatorios/vendas-estampas',
];
const CHECKOUT_ROUTE = '/relatorios/checkouts';
const LOCATION_ROUTE = '/relatorios/localizacao-produtos';
const REPORT_ROUTES = [CHECKOUT_ROUTE, LOCATION_ROUTE, ...SALES_ROUTES];
const PACKER_PERMISSIONS =
  PERM.pedido.read |
  PERM.pedido.write |
  PERM.produto.read |
  PERM.estoque.read |
  PERM.integracao.read;

function linkPaths(scope: HTMLElement) {
  return within(scope)
    .getAllByRole('link')
    .map((link) => link.getAttribute('href'));
}

beforeEach(() => {
  auth.pathname = '/relatorios';
  auth.permissions = PACKER_PERMISSIONS.toString();
  auth.loading = false;
  auth.replace.mockClear();
  auth.recentOrders.mockReset().mockReturnValue({ data: [], loading: false, error: null });
});

describe('report access', () => {
  it('hides reports from packers in the menu and search while preserving operational access', () => {
    render(
      <>
        <SidebarNav />
        <PedidosLayout>
          <h1>Lista de pedidos</h1>
        </PedidosLayout>
        <CheckoutPage />
      </>,
      { wrapper: MantineTestProvider },
    );
    expect(screen.queryByText('Relatórios', { exact: true })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Lista de pedidos' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Checkout' })).toBeTruthy();
    expect(auth.replace).not.toHaveBeenCalled();

    const search = screen.getByPlaceholderText('Pesquisar');
    for (const value of ['Relatórios', 'Mais Vendidos', 'Localização de produtos', 'Checkouts']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByText('Nenhum item encontrado')).toBeTruthy();
    }
  });

  it.each(['/relatorios', ...REPORT_ROUTES])(
    'redirects a packer from %s before mounting its content',
    (path) => {
      auth.pathname = path;
      const Report = vi.fn(() => <h1>Conteúdo do relatório</h1>);
      render(
        <RelatoriosLayout>
          <Report />
        </RelatoriosLayout>,
      );
      expect(auth.replace).toHaveBeenCalledWith('/inicio');
      expect(Report).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: 'Sales',
      bits:
        PERM.relatoriosVendas.read | PERM.pedido.read | PERM.produto.read | PERM.integracao.read,
      allowed: SALES_ROUTES,
      salesOverview: true,
    },
    {
      name: 'Checkouts',
      bits: PERM.relatoriosCheckouts.read | PERM.pedido.read,
      allowed: [CHECKOUT_ROUTE],
      salesOverview: false,
    },
    {
      name: 'Product Locations',
      bits: PERM.relatoriosLocalizacao.read | PERM.estoque.read | PERM.produto.read,
      allowed: [LOCATION_ROUTE],
      salesOverview: false,
    },
    {
      name: 'superuser',
      bits: SUPERUSER_MASK,
      allowed: REPORT_ROUTES,
      salesOverview: true,
    },
  ])('shows only the routes allowed for $name in the menu, overview and direct URLs', (role) => {
    auth.permissions = role.bits.toString();
    function View() {
      return (
        <>
          <nav aria-label="Menu">
            <SidebarNav />
          </nav>
          <main>
            <RelatoriosLayout>
              {auth.pathname === '/relatorios' ? (
                <RelatoriosIndexPage />
              ) : (
                <h1>Relatório aberto</h1>
              )}
            </RelatoriosLayout>
          </main>
        </>
      );
    }
    const view = render(<View />, { wrapper: MantineTestProvider });
    const nav = within(screen.getByRole('navigation', { name: 'Menu' }));
    fireEvent.click(nav.getByText('Relatórios', { exact: true }));
    const sidebarReports = linkPaths(screen.getByRole('navigation', { name: 'Menu' })).filter(
      (path) => path?.startsWith('/relatorios/'),
    );
    expect(sidebarReports).toEqual(role.allowed);
    expect(linkPaths(screen.getByRole('main'))).toEqual(role.allowed);

    if (role.salesOverview) {
      expect(auth.recentOrders).toHaveBeenCalled();
      expect(screen.getByText('Receita', { exact: true })).toBeTruthy();
    } else {
      expect(auth.recentOrders).not.toHaveBeenCalled();
      expect(screen.queryByText('Receita', { exact: true })).toBeNull();
      fireEvent.change(nav.getByPlaceholderText('Pesquisar'), {
        target: { value: 'Mais Vendidos' },
      });
      expect(nav.getByText('Nenhum item encontrado')).toBeTruthy();
    }

    for (const path of REPORT_ROUTES) {
      auth.pathname = path;
      auth.replace.mockClear();
      view.rerender(<View />);
      if (role.allowed.includes(path)) {
        expect(screen.getByRole('heading', { name: 'Relatório aberto' })).toBeTruthy();
        expect(auth.replace).not.toHaveBeenCalled();
      } else {
        expect(screen.queryByRole('heading', { name: 'Relatório aberto' })).toBeNull();
        expect(auth.replace).toHaveBeenCalledWith('/inicio');
      }
    }
  });

  it.each([
    { path: '/relatorios', permissions: PERM.relatoriosVendas.read },
    { path: CHECKOUT_ROUTE, permissions: PERM.relatoriosCheckouts.read },
    {
      path: LOCATION_ROUTE,
      permissions: PERM.relatoriosLocalizacao.read | PERM.estoque.read,
    },
    {
      path: LOCATION_ROUTE,
      permissions: PERM.relatoriosLocalizacao.read | PERM.produto.read,
    },
    {
      path: '/relatorios/vendas-estampas',
      permissions: PERM.relatoriosVendas.read | PERM.pedido.read,
    },
    {
      path: '/relatorios/mais-vendidos',
      permissions: PERM.relatoriosVendas.read | PERM.pedido.read | PERM.produto.read,
    },
    {
      path: '/relatorios/mais-vendidos',
      permissions: PERM.relatoriosVendas.read | PERM.pedido.read | PERM.integracao.read,
    },
  ])('requires the underlying data permissions for $path', ({ path, permissions }) => {
    auth.pathname = path;
    auth.permissions = permissions.toString();
    render(<RelatoriosLayout>Relatório aberto</RelatoriosLayout>);
    expect(auth.replace).toHaveBeenCalledWith('/inicio');
    expect(screen.queryByText('Relatório aberto')).toBeNull();
  });

  it('waits for claims and unmounts a report after losing access', () => {
    auth.pathname = '/relatorios/vendas';
    auth.loading = true;
    const report = <RelatoriosLayout>Relatório aberto</RelatoriosLayout>;
    const view = render(report);
    expect(screen.queryByText('Relatório aberto')).toBeNull();
    expect(auth.replace).not.toHaveBeenCalled();

    auth.loading = false;
    auth.permissions = (PACKER_PERMISSIONS | PERM.relatoriosVendas.read).toString();
    view.rerender(<RelatoriosLayout>Relatório aberto</RelatoriosLayout>);
    expect(screen.getByText('Relatório aberto')).toBeTruthy();

    auth.permissions = PACKER_PERMISSIONS.toString();
    view.rerender(<RelatoriosLayout>Relatório aberto</RelatoriosLayout>);
    expect(screen.queryByText('Relatório aberto')).toBeNull();
    expect(auth.replace).toHaveBeenCalledWith('/inicio');
  });
});
