import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  actionsPanel: undefined as { width?: number } | undefined,
  painel: undefined as ((p: { collapsed: boolean }) => ReactNode) | undefined,
  onSelectionChange: undefined as ((rows: unknown[]) => void) | undefined,
  podeImportar: true,
  podeLer: true,
  // `produto.write` gates the shared "Recalcular preços" action.
  podeRecalcularPrecos: false,
  importarPedidoManual: vi.fn(),
  statusImportacaoPedidoManual: vi.fn(),
  statusAtualizacaoPrecos: vi.fn(),
}));

// The rail starts EXPANDED, so the price-run panel the page hands it is on
// screen; "Alternar trilho" collapses it. Like `ActionSidePanel`, the stand-in
// puts the panel at a DIFFERENT spot of its tree in each state, so the panel
// remounts on every toggle. The selection is driven by hand through
// `h.onSelectionChange`.
vi.mock('@delfrance/ui', () => ({
  TableView: (props: {
    actions: ActionConfig<Integracao>[];
    actionsPanel?: { width?: number };
    renderActionsPanelExtra?: (p: { collapsed: boolean }) => ReactNode;
    onSelectionChange?: (rows: unknown[]) => void;
  }) => {
    h.actions = props.actions;
    h.actionsPanel = props.actionsPanel;
    h.painel = props.renderActionsPanelExtra;
    h.onSelectionChange = props.onSelectionChange;
    const [colapsado, setColapsado] = useState(false);
    const extra = props.renderActionsPanelExtra?.({ collapsed: colapsado }) ?? null;
    return (
      <>
        <button type="button" onClick={() => setColapsado((c) => !c)}>
          Alternar trilho
        </button>
        {colapsado ? (
          <aside>
            <span />
            {extra}
          </aside>
        ) : (
          <aside>
            <div>{extra}</div>
          </aside>
        )}
      </>
    );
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
    allowed:
      perm === (PERM.integracao.read | PERM.pedido.write)
        ? h.podeImportar
        : perm === PERM.produto.write
          ? h.podeRecalcularPrecos
          : h.podeLer,
  }),
}));
vi.mock('@/lib/amazon/client', () => ({
  useAmazonClient: () =>
    amazonClientFalso({
      importarPedidoManual: h.importarPedidoManual,
      statusImportacaoPedidoManual: h.statusImportacaoPedidoManual,
      statusAtualizacaoPrecos: h.statusAtualizacaoPrecos,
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
  h.podeRecalcularPrecos = false;
  h.importarPedidoManual
    .mockReset()
    .mockImplementation(({ solicitacaoId }) => Promise.resolve({ solicitacaoId }));
  h.statusImportacaoPedidoManual.mockReset();
  h.statusAtualizacaoPrecos.mockReset().mockResolvedValue(null);
  window.sessionStorage.clear();
});

describe('"Recalcular preços"', () => {
  it('is offered, between the order import and the price run, to whoever may write produtos', () => {
    h.podeRecalcularPrecos = true;
    renderPage();
    expect(h.actions.map(({ id }) => id)).toEqual([
      'amazon-importar-pedido-manual',
      'recalcular-precos',
      'amazon-atualizar-precos',
    ]);
  });
});

describe('the price run in the action rail', () => {
  const precos = () => h.actions.find(({ id }) => id === 'amazon-atualizar-precos');

  it('⭐ with the write bit: "Atualizar preços" after the order import, in a 300px rail, with the panel under it', () => {
    renderPage();
    // (Excluir follows only for a saved super user, which this suite does not mock.)
    expect(h.actions.map(({ id }) => id)).toEqual([
      'amazon-importar-pedido-manual',
      'amazon-atualizar-precos',
    ]);
    expect(precos()).toMatchObject({ label: 'Atualizar preços', maxSelection: 1 });
    expect(h.actionsPanel).toEqual({ width: 300 });
    expect(h.painel).toBeTypeOf('function');
  });

  it('⚠️ NEAR MISS — without it: neither the action nor the panel, and no status read', async () => {
    h.podeLer = false;
    renderPage();
    expect(precos()).toBeUndefined();
    expect(h.painel).toBeUndefined();
    await act(async () => {});
    expect(h.statusAtualizacaoPrecos).not.toHaveBeenCalled();
  });

  it('⭐ selecting the conta shows its card; the action opens its dialog with the consent OFF', async () => {
    renderPage();
    expect(screen.queryByRole('region', { name: /Atualização de preços na Amazon/ })).toBeNull();

    act(() => h.onSelectionChange?.([row]));
    const cartao = await screen.findByRole('region', {
      name: 'Atualização de preços na Amazon — Loja da Amazon',
    });
    expect(
      await within(cartao).findByText('Nenhuma atualização de preços registrada para esta conta.'),
    ).toBeDefined();
    expect(h.statusAtualizacaoPrecos).toHaveBeenCalledWith({
      integracaoId: 'conta-a',
      signal: expect.any(AbortSignal),
    });

    act(() => {
      void precos()?.run([row]);
    });
    const dialogo = await screen.findByRole('dialog', { name: 'Atualizar preços da conta' });
    expect(
      within(dialogo).getByRole<HTMLInputElement>('checkbox', { name: 'Permitir baixar preços' })
        .checked,
    ).toBe(false);
    expect(within(dialogo).getByRole('button', { name: 'Iniciar atualização' })).toBeDefined();
  });

  it("⭐ collapsing and expanding the rail keeps the card's open dialog, box ticked", async () => {
    renderPage();
    act(() => h.onSelectionChange?.([row]));
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    act(() => {
      void precos()?.run([row]);
    });
    const consentimento = async () =>
      within(
        await screen.findByRole('dialog', { name: 'Atualizar preços da conta' }),
      ).getByRole<HTMLInputElement>('checkbox', { name: 'Permitir baixar preços' });
    fireEvent.click(await consentimento());
    expect((await consentimento()).checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Alternar trilho' }));
    // Collapsed: the card is out of the document (this test's Mantine renders the
    // dialog inline; in the app it is portalled and stays on screen)...
    expect(screen.queryByRole('region', { name: /Atualização de preços na Amazon/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Alternar trilho' }));
    // ...and back: the same card, its dialog still open with the operator's tick.
    expect((await consentimento()).checked).toBe(true);
  });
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
