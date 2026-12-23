import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PERM, PERMISSOES_IMPORTAR_TIKTOK } from '@delfrance/auth';
import type { SnapshotRow } from '@delfrance/data/hooks';
import type { Integracao, MercadoLivreImportarPedidoResult } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { MercadoLivreClientHttpError } from '@/lib/mercado-livre/client';
import { MantineTestProvider } from '@/lib/testing/mantine';
import CanalMercadoLivrePage from './page';

const h = vi.hoisted(() => ({
  permissions: 0n,
  selected: [] as SnapshotRow<Integracao>[],
  actionIds: [] as string[],
  importarPedido: vi.fn(),
}));

vi.mock('@delfrance/ui', async (original) => {
  const { ActionBar } = await original<typeof import('@delfrance/ui')>();
  return {
    TableView: ({ actions }: { actions: ActionConfig<Integracao>[] }) => {
      h.actionIds = actions.map((a) => a.id);
      return <ActionBar actions={actions} selectedRows={h.selected} />;
    },
  };
});
// The list mounts the shared "Recalcular preços" action, which navigates with
// the router; the App Router context does not exist here.
vi.mock('next/navigation', async (importActual) => ({
  ...(await importActual<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: (h.permissions & bit) === bit, loading: false }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/mercado-livre/client', async (original) => ({
  ...(await original<typeof import('@/lib/mercado-livre/client')>()),
  useMercadoLivreClient: () => ({ importarPedido: h.importarPedido }),
}));
vi.mock('./_components/MercadoLivreCallbackToast', () => ({
  MercadoLivreCallbackToast: () => null,
}));
vi.mock('./_components/MercadoLivreJobsPanel', () => ({ MercadoLivreJobsPanel: () => null }));

function conta(id: string, nome: string, ativo: boolean): SnapshotRow<Integracao> {
  return { id, path: `integracao/${id}`, data: { nome, ativo } as Integracao };
}

const ativa = conta('conta-a', 'Loja A', true);
const inativa = conta('conta-b', 'Loja B', false);
const orderId = '2000018144679512';

function renderPage() {
  render(<CanalMercadoLivrePage />, { wrapper: MantineTestProvider });
}

function openDialog() {
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'Importar pedido manualmente' }));
  return screen.getByRole<HTMLInputElement>('textbox', { name: 'Número do pedido' });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Importar pedido' }));
}

beforeEach(() => {
  h.permissions = PERMISSOES_IMPORTAR_TIKTOK | PERM.pedido.read;
  h.selected = [ativa];
  h.actionIds = [];
  h.importarPedido.mockReset();
});

describe('the action rail', () => {
  it('⭐ shows every action in the order shared by all channels', () => {
    h.permissions |= PERM.integracao.write | PERM.produto.write;
    render(
      <MantineTestProvider allowSavedDeletion>
        <CanalMercadoLivrePage />
      </MantineTestProvider>,
    );
    expect(h.actionIds).toEqual([
      'ml-importar-todos',
      'ml-importar-pedido',
      'recalcular-precos',
      'ml-atualizar-precos',
      'delete',
    ]);
  });
});

describe('manual order import on the Mercado Livre channel page', () => {
  it.each([
    { name: 'no selection', rows: [], disabled: true },
    { name: 'one active account', rows: [ativa], disabled: false },
    { name: 'one inactive account', rows: [inativa], disabled: true },
    { name: 'multiple accounts', rows: [ativa, conta('conta-c', 'Loja C', true)], disabled: true },
  ])('enforces the account selection for $name', ({ rows, disabled }) => {
    h.selected = rows;
    renderPage();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Importar pedido manualmente' })
        .disabled,
    ).toBe(disabled);
  });

  it('hides the action when a required permission is missing', () => {
    h.permissions &= ~PERM.pagamento.write;
    renderPage();
    expect(screen.queryByRole('button', { name: 'Importar pedido manualmente' })).toBeNull();
  });

  it('validates the number before sending it', async () => {
    const field = openDialog();
    expect(screen.getByText('Loja A')).toBeTruthy();
    fireEvent.change(field, { target: { value: '1e3' } });
    submit();
    expect(
      await screen.findByText('Informe um número de pedido válido do Mercado Livre.'),
    ).toBeTruthy();
    expect(h.importarPedido).not.toHaveBeenCalled();
  });

  it('keeps the account and number fixed while importing and prevents duplicate submissions', async () => {
    let finish!: (result: MercadoLivreImportarPedidoResult) => void;
    h.importarPedido.mockReturnValue(
      new Promise<MercadoLivreImportarPedidoResult>((resolve) => {
        finish = resolve;
      }),
    );
    const field = openDialog();
    fireEvent.change(field, { target: { value: ` ${orderId} ` } });
    submit();

    await waitFor(() => expect(field.disabled).toBe(true));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancelar' }).disabled).toBe(true);
    await act(async () => {
      fireEvent.submit(field.closest('form')!);
    });
    expect(h.importarPedido).toHaveBeenCalledOnce();
    finish({ pedidoId: 'pedido-1', created: true });

    expect(await screen.findByText('Pedido importado')).toBeTruthy();
    expect(h.importarPedido).toHaveBeenCalledExactlyOnceWith({ integracaoId: 'conta-a', orderId });
    expect(screen.getByRole('link', { name: 'Ver pedido' }).getAttribute('href')).toBe(
      '/pedidos/pedido-1/editar',
    );
  });

  it('allows a retry with the same number and confirms an existing order without a read link', async () => {
    h.permissions &= ~PERM.pedido.read;
    h.importarPedido
      .mockRejectedValueOnce(new MercadoLivreClientHttpError('Tente novamente.', 502, null))
      .mockResolvedValueOnce({ pedidoId: 'pedido-2', created: false });
    const field = openDialog();
    fireEvent.change(field, { target: { value: orderId } });
    submit();

    expect(await screen.findByText('Tente novamente.')).toBeTruthy();
    expect(field.value).toBe(orderId);
    expect(field.disabled).toBe(false);
    submit();

    expect(await screen.findByText('Pedido conferido com o Mercado Livre')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Ver pedido' })).toBeNull();
    expect(h.importarPedido.mock.calls).toEqual([
      [{ integracaoId: 'conta-a', orderId }],
      [{ integracaoId: 'conta-a', orderId }],
    ]);
  });
});
