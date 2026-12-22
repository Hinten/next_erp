import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import type { Cliente } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';
import { MantineTestProvider } from '@/lib/testing/mantine';
import ClientesPage from './page';

const state = vi.hoisted(() => ({
  term: '',
  permissions: 0n,
  actions: [] as ActionConfig<Cliente>[],
}));

vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: (state.permissions & bit) === bit }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/list/useSearchTermParam', () => ({
  useSearchTermParam: () => [state.term, vi.fn()],
}));
vi.mock('@delfrance/ui', () => ({
  TableView: ({ actions }: { actions: ActionConfig<Cliente>[] }) => {
    state.actions = actions;
    return null;
  },
}));

it.each([
  [0n, false, []],
  [PERM.cliente.delete, false, []],
  [PERM.pedido.read, false, ['Ver pedidos do cliente', 'Ver devoluções do cliente']],
  [PERM.cliente.delete, true, ['Excluir']],
  [
    PERM.pedido.read | PERM.cliente.delete,
    true,
    ['Ver pedidos do cliente', 'Ver devoluções do cliente', 'Excluir'],
  ],
] as const)(
  'shows customer actions for permission mask %s and Super user status %s',
  (permissions, superUser, labels) => {
    state.permissions = permissions;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MantineTestProvider allowSavedDeletion={superUser}>
          <ClientesPage />
        </MantineTestProvider>
      </QueryClientProvider>,
    );
    expect(state.actions.map((action) => action.label)).toEqual(labels);
  },
);

it('blocks restored tracking queries without order access', () => {
  state.permissions = 0n;
  state.term = 'Rastreio:RET-123';
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <ClientesPage />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText(/permissão para ler pedidos/)).toBeTruthy();
  expect(screen.getByDisplayValue('Rastreio')).toBeTruthy();
  expect(screen.getByDisplayValue('RET-123')).toBeTruthy();
  state.term = '';
});
