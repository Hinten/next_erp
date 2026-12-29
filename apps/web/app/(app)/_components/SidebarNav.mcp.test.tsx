import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { SidebarNav } from './SidebarNav';

const h = vi.hoisted(() => ({ mcp: false }));
vi.mock('next/navigation', () => ({ usePathname: () => '/produtos' }));
vi.mock('@/lib/erp-mcp/enabled', () => ({ ERP_MCP_ENABLED: true }));
vi.mock('@/lib/erp-mcp/useErpMcp', () => ({
  useErpMcp: () => ({ allowed: h.mcp, loading: false }),
}));
vi.mock('@/lib/auth', () => ({
  useTenant: () => ({
    claims: { permissions: String(PERM.produto.read | PERM.produto.write) },
    loading: false,
  }),
}));

it('lists the MCP review queue only for whoever may use the MCP, in the menu and in the search', () => {
  const { rerender } = render(<SidebarNav />, { wrapper: MantineTestProvider });
  const search = screen.getByPlaceholderText('Pesquisar');
  expect(screen.getByRole('link', { name: 'Produtos' })).toBeTruthy();
  expect(screen.queryByText('Revisões do catálogo')).toBeNull();
  fireEvent.change(search, { target: { value: 'revisões' } });
  expect(screen.queryByText('Revisões do catálogo')).toBeNull();
  h.mcp = true;
  rerender(<SidebarNav />);
  expect(screen.getByText('Revisões do catálogo')).toBeTruthy();
});
