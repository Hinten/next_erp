import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PERM } from '@delfrance/auth';
import {
  integracaoSchema,
  INTEGRACAO_TIPO,
  STATUS_IMPORTACAO_MANUAL_AMAZON as STATUS,
} from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';
import type { Integracao } from '@delfrance/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AmazonRedeError } from '@/lib/amazon/erros';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';
import CanalAmazonPage from './page';

const h = vi.hoisted(() => ({
  actions: [] as ActionConfig<Integracao>[],
  podeImportar: true,
  podeLer: true,
  importarPedidoManual: vi.fn(),
  statusImportacaoPedidoManual: vi.fn(),
}));

vi.mock('@delfrance/ui', () => ({
  TableView: ({ actions }: { actions: ActionConfig<Integracao>[] }) => {
    h.actions = actions;
    return null;
  },
}));
// The list mounts the shared "Recalcular preços" action, which navigates with
// the router; the App Router context does not exist here.
vi.mock('next/navigation', async (importActual) => ({
  ...(await importActual<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (perm: bigint) => ({
    allowed: perm === (PERM.integracao.read | PERM.pedido.write) ? h.podeImportar : h.podeLer,
  }),
}));
vi.mock('@/lib/amazon/client', () => ({
  useAmazonClient: () =>
    amazonClientFalso({
      importarPedidoManual: h.importarPedidoManual,
      statusImportacaoPedidoManual: h.statusImportacaoPedidoManual,
    }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('./_components/AmazonCallbackToast', () => ({ AmazonCallbackToast: () => null }));

const pedidoId = 'e'.repeat(64);
const row = {
  id: 'conta-a',
  path: 'integracao/conta-a',
  data: {
    ...integracaoSchema.partial().parse({ tipo: INTEGRACAO_TIPO.amazon }),
    nome: 'Loja da Amazon',
    ativo: true,
  } as Integracao,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MantineTestProvider>
        <CanalAmazonPage />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  return h.actions.find(({ id }) => id === 'amazon-importar-pedido-manual');
}

beforeEach(() => {
  h.podeImportar = true;
  h.podeLer = true;
  h.importarPedidoManual
    .mockReset()
    .mockImplementation(({ solicitacaoId }) => Promise.resolve({ solicitacaoId }));
  h.statusImportacaoPedidoManual.mockReset();
});

describe('manual order import on the Amazon account list', () => {
  it('hides the action without the import permission', () => {
    h.podeImportar = false;
    expect(renderPage()).toBeUndefined();
  });

  it('shows the selected account, validates and trims the number, then links the created order', async () => {
    h.statusImportacaoPedidoManual.mockResolvedValue({
      status: STATUS.criado,
      pedidoId,
      motivo: null,
    });
    const action = renderPage();
    expect(action).toMatchObject({
      requiresSelection: true,
      maxSelection: 1,
      rowEligibilityFields: ['ativo'],
    });
    expect(action?.rowIneligibleReason?.({ ...row, data: { ...row.data, ativo: false } })).toMatch(
      /inativa/i,
    );
    expect(action?.rowIneligibleReason?.(row)).toBeNull();
    act(() => {
      void action?.run([row]);
    });
    expect(await screen.findByText('Loja da Amazon')).toBeDefined();

    const campo = screen.getByRole('textbox', { name: 'Número do pedido Amazon' });
    const enviar = screen.getByRole('button', { name: 'Importar pedido' });
    fireEvent.change(campo, { target: { value: '123' } });
    fireEvent.click(enviar);
    expect(await screen.findByText(/Digite o número no formato/)).toBeDefined();
    expect(h.importarPedidoManual).not.toHaveBeenCalled();

    fireEvent.change(campo, { target: { value: ' 123-4567890-1234567 ' } });
    fireEvent.click(enviar);
    expect(await screen.findByText('Pedido importado')).toBeDefined();
    expect(h.importarPedidoManual).toHaveBeenCalledWith({
      integracaoId: 'conta-a',
      amazonOrderId: '123-4567890-1234567',
      solicitacaoId: expect.any(String),
    });
    expect(screen.getByRole('link', { name: 'Abrir pedido' }).getAttribute('href')).toBe(
      `/pedidos/${pedidoId}/editar`,
    );
  });

  it('rechecks the same request after a status error and hides the order link without read access', async () => {
    h.podeLer = false;
    h.statusImportacaoPedidoManual
      .mockRejectedValueOnce(new AmazonRedeError())
      .mockResolvedValueOnce({
        status: STATUS.semMudanca,
        pedidoId,
        motivo: null,
      });
    const action = renderPage();
    act(() => {
      void action?.run([row]);
    });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Número do pedido Amazon' }), {
      target: { value: '123-4567890-1234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Importar pedido' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar novamente' }));

    expect(await screen.findByText('O pedido já estava atualizado')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Abrir pedido' })).toBeNull();
    await waitFor(() => expect(h.statusImportacaoPedidoManual).toHaveBeenCalledTimes(2));
    expect(h.statusImportacaoPedidoManual.mock.calls[0]?.[0]).toBe(
      h.statusImportacaoPedidoManual.mock.calls[1]?.[0],
    );
    expect(h.importarPedidoManual).toHaveBeenCalledTimes(1);
  });
});
