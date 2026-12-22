import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Integracao } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';
import type { ReactNode } from 'react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { shopeeClientFalso } from '@/lib/testing/shopeeClientFalso';

/**
 * The page's own decisions only — the cards, the panel and the dialogs have
 * their own suites. `TableView` is replaced by a probe that records the props
 * the page hands it: which actions exist, and whether the jobs panel is mounted.
 */
const h = vi.hoisted(() => ({
  permissoes: { write: true, delete: true, importarPedido: true },
  tableViewProps: null as null | Record<string, unknown>,
}));

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
// The list mounts the shared "Recalcular preços" action, which navigates with
// the router; the App Router context does not exist here.
vi.mock('next/navigation', async (importActual) => ({
  ...(await importActual<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/lib/auth', async () => {
  const { PERM, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } = await import('@delfrance/auth');
  const permissoes = new Map([
    [PERM.integracao.write, 'write'],
    [PERM.integracao.delete, 'delete'],
    [PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE, 'importarPedido'],
  ] as const);
  return {
    usePermission: (bit: bigint) => {
      const permissao = permissoes.get(bit);
      return { allowed: permissao !== undefined && h.permissoes[permissao], loading: false };
    },
  };
});
vi.mock('@/lib/shopee/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shopee/client')>();
  return { ...actual, useShopeeClient: () => shopeeClientFalso() };
});
vi.mock('./_components/ShopeeCallbackToast', () => ({ ShopeeCallbackToast: () => null }));
vi.mock('@delfrance/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@delfrance/ui')>();
  return {
    ...actual,
    TableView: (props: Record<string, unknown>) => {
      h.tableViewProps = props;
      return <div data-testid="table-view" />;
    },
  };
});

const { default: CanalShopeePage } = await import('./page');

function renderPage(superUser = false) {
  const qc = new QueryClient();
  render(
    <MantineTestProvider allowSavedDeletion={superUser}>
      <QueryClientProvider client={qc}>
        <CanalShopeePage />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  const props = h.tableViewProps!;
  const actions = props.actions as ActionConfig<Integracao>[];
  return {
    actions,
    actionIds: actions.map((a) => a.id),
    painel: props.renderActionsPanelExtra as
      | ((ctx: { collapsed: boolean }) => ReactNode)
      | undefined,
    actionsPanel: props.actionsPanel,
  };
}

const FRASE_PRODUTOS =
  /Enviar estoque, enviar preços e pausar ou reativar anúncios pela lista de produtos ainda não atendem a Shopee\./;

beforeEach(() => {
  h.permissoes = { write: true, delete: true, importarPedido: true };
  h.tableViewProps = null;
});

describe('/canais/shopee', () => {
  it('a writer gets both job actions in the rail, with the jobs panel under them', () => {
    const { actionIds, painel, actionsPanel } = renderPage();
    expect(actionIds).toEqual([
      'shopee-importar-todos',
      'shopee-atualizar-precos',
      'shopee-importar-pedido',
    ]);
    expect(actionsPanel).toEqual({ width: 300 });
    expect(painel).toBeTypeOf('function');
  });

  it('⭐ a viewer without integracao.write gets neither the actions NOR the panel — its reads are .write routes', () => {
    h.permissoes = { write: false, delete: true, importarPedido: false };
    const { actionIds, painel } = renderPage();
    expect(actionIds).toEqual([]);
    expect(painel).toBeUndefined();
  });

  it('keeps deletion behind the Super user role', () => {
    h.permissoes = { write: true, delete: true, importarPedido: false };
    expect(renderPage().actionIds).toEqual(['shopee-importar-todos', 'shopee-atualizar-precos']);
    expect(renderPage(true).actionIds).toContain('delete');
  });

  it('opens manual import for exactly one selected account with the marketplace order mask', () => {
    h.permissoes = { write: false, delete: false, importarPedido: true };
    const { actions, actionIds } = renderPage();
    expect(actionIds).toEqual(['shopee-importar-pedido']);
    const [action] = actions;
    expect(action).toMatchObject({ requiresSelection: true, maxSelection: 1 });
    const conta = { id: 'a', path: 'integracao/a', data: { nome: 'Loja A' } as Integracao };
    const outra = { ...conta, id: 'b', path: 'integracao/b' };

    act(() => {
      void action!.run([]);
      void action!.run([conta, outra]);
    });
    expect(screen.queryByRole('dialog', { name: 'Importar pedido manualmente' })).toBeNull();

    act(() => {
      void action!.run([conta]);
    });
    expect(screen.getByRole('dialog', { name: 'Importar pedido manualmente' })).toBeTruthy();
    expect(screen.getByText('Loja A')).toBeTruthy();
  });

  it('says what the screen does, with no deployment claim', () => {
    renderPage();
    expect(
      screen.getByText(
        /inicia duas tarefas longas: importar todos os anúncios e atualizar os preços/,
      ),
    ).not.toBeNull();
    expect(screen.queryByText(/ainda não estão ligados neste canal/)).toBeNull();
    expect(screen.queryByText(FRASE_PRODUTOS)).toBeNull();
  });
});
