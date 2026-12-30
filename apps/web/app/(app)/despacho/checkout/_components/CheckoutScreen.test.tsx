import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  CODIGO_ERRO_LI,
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  MODALIDADE_FRETE,
  freteDoPedidoSchema,
  type Pedido,
  type RespostaConferenciaPagamentoLi,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { LojaIntegradaClientHttpError } from '@/lib/loja-integrada/client';
import { showErrorNotification } from '@/lib/notifications/showErrorNotification';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';

import type { EtiquetaProviderUi } from '@/lib/checkout/etiqueta/types';
import {
  CheckoutPedidoNotFoundError,
  type CheckoutData,
  type FindPedidoResult,
} from '@/lib/checkout/loadPedidoCheckout';
import { RegistroNaoConferidoError } from '@/lib/data/lerDocConferido';
import type { PostSaveResult } from '@/lib/checkout/postSave';

/**
 * #1523 review 2, Q3-F1 — the checkout station's half of the Shopee client
 * threading. `postSave.test.ts` pins that the post-save USES the client it is
 * handed; this pins that the SCREEN hands over its own `useShopeeClient()`,
 * so a refactor that drops the prop (or swaps the hook for `null`) reds here
 * instead of ending every Shopee checkout in "cliente indisponível".
 *
 * Everything around the save is stubbed to the minimum that reaches
 * `runCheckoutPostSave`: the fixture seam loads an empty pedido through the
 * `?pedido=` deep link, the gates answer ok and the transaction resolves.
 */
const h = vi.hoisted(() => ({
  user: { uid: 'u1' } as { uid: string } | null,
  SHOPEE_SENTINEL: { __sentinela: 'shopee' },
  LI_SENTINEL: { __sentinela: 'loja-integrada' },
  AMAZON_SENTINEL: { __sentinela: 'amazon' },
  runCheckoutPostSave: vi.fn(),
  getDoc: vi.fn(),
  /** Every props object the "Outros Checkouts" reprint modal is rendered with. */
  outroCheckoutModal: vi.fn(),
  /** The client `useLojaIntegradaClient()` answers — the sentinel unless a test swaps it. */
  liClient: null as unknown,
  /** The pre-save gates, the transaction and the read-only route preview. */
  evaluatePreSave: vi.fn(),
  salvar: vi.fn(),
  prever: vi.fn(),
  /** Whether the SERVER holds the pedido, asked directly when it looks missing. */
  existe: false,
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('pedido=PED-1'),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({ __db: true }) }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: h.user }),
  usePermission: () => ({ allowed: true }),
}));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => null }));
vi.mock('@/lib/mercado-livre/client', () => ({ useMercadoLivreClient: () => null }));
vi.mock('@/lib/shopee/client', () => ({ useShopeeClient: () => h.SHOPEE_SENTINEL }));
vi.mock('@/lib/amazon/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => h.AMAZON_SENTINEL,
}));
vi.mock('@/lib/loja-integrada/client', async (importOriginal) => ({
  // The error classes stay real: the paid re-check narrows on them.
  ...(await importOriginal<typeof import('@/lib/loja-integrada/client')>()),
  useLojaIntegradaClient: () => h.liClient,
}));
vi.mock('@/lib/loja-integrada/rotaEtiqueta', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loja-integrada/rotaEtiqueta')>()),
  preverRotaEtiquetaLi: (...args: unknown[]) => h.prever(...args),
}));
vi.mock('@/lib/data/pedidoCollection', () => ({
  pedidoCollection: { docRef: () => ({ __ref: true }) },
}));
vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    getDoc: (ref: unknown) => h.getDoc(ref),
    waitForPendingWrites: () => Promise.resolve(),
    runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ get: () => Promise.resolve({ exists: () => h.existe }) }),
  };
});
vi.mock('@/lib/checkout/saveCheckout', () => ({
  CheckoutSaveError: class CheckoutSaveError extends Error {},
  evaluatePreSave: (...args: unknown[]) => h.evaluatePreSave(...args),
  salvarCheckoutTransacao: (...args: unknown[]) => h.salvar(...args),
}));
vi.mock('@/lib/checkout/postSave', () => ({
  runCheckoutPostSave: (args: unknown) => h.runCheckoutPostSave(args),
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showCopyableNotification: vi.fn(),
  showErrorNotification: vi.fn(),
}));
// The panes do their own Firestore / scanner I/O — none of it is under test.
vi.mock('./useScanPipeline', () => ({
  useScanPipeline: () => ({ enqueueScan: vi.fn(), resetQueue: vi.fn() }),
}));
vi.mock('./useComprarEtiquetaBridge', () => ({
  useComprarEtiquetaBridge: () => ({ comprarEtiqueta: vi.fn(), element: null }),
}));
// The REAL `CheckoutSidebar` and `OutrosCheckoutsPane` render: the reprint
// modal's Shopee client travels screen → sidebar → pane → modal, and every hop
// is a prop a refactor can drop (#1523 review 2 mutation pass, C4). Their
// leaves are stubbed, and the modal only records the props it is handed.
vi.mock('./NfeStatusTile', () => ({ NfeStatusTile: () => null }));
vi.mock('./FreteSummary', () => ({ FreteSummary: () => null }));
vi.mock('./useOutrosCheckouts', () => ({
  useOutrosCheckouts: () => ({ rows: [], loading: false, error: undefined }),
}));
vi.mock('./OutroCheckoutModal', () => ({
  OutroCheckoutModal: (props: Record<string, unknown>) => {
    h.outroCheckoutModal(props);
    return null;
  },
}));
vi.mock('./ExpectedPane', () => ({ ExpectedPane: () => null }));
vi.mock('./ScanLogPane', () => ({ ScanLogPane: () => null }));
vi.mock('./PedidoHeader', () => ({ PedidoHeader: () => null }));
vi.mock('./CheckoutBanners', () => ({ CheckoutBanners: () => null }));

import { staticFixture } from './fixtures';
import { CheckoutScreen } from './CheckoutScreen';

const DADOS: CheckoutData = {
  pedido: { numero: '1234', estado: null, freteInicial: null, itens: [] } as unknown as Pedido,
  pedidoId: 'PED-1',
  itens: [],
  produtos: new Map(),
  existingCheckout: null,
  incidentes: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.liClient = h.LI_SENTINEL;
  h.evaluatePreSave.mockReturnValue({ ok: true, estadoContinuar: null });
  h.salvar.mockResolvedValue(undefined);
  h.prever.mockResolvedValue({ tipo: 'ja-roteado', tipoAlvo: 'motoboy' });
  h.getDoc.mockResolvedValue({ exists: () => false, data: () => null });
  h.existe = false;
  h.runCheckoutPostSave.mockResolvedValue({
    nfe: { ok: true },
    danfe: null,
    etiqueta: null,
  } as unknown as PostSaveResult);
});

describe("CheckoutScreen — the post-save gets the SCREEN's Shopee client (#1523)", () => {
  it('Q3-F1: Salvar hands runCheckoutPostSave the screen useShopeeClient(), never null', async () => {
    render(
      <MantineTestProvider>
        <CheckoutScreen fixture={staticFixture(DADOS)} />
      </MantineTestProvider>,
    );
    const salvar = await screen.findByRole('button', { name: /Salvar/ });
    await waitFor(() => expect((salvar as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(salvar);

    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledTimes(1));
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({ pedidoId: 'PED-1', shopeeClient: h.SHOPEE_SENTINEL }),
    );
  });
});

function renderTela(fixture = staticFixture(DADOS)) {
  return render(
    <MantineTestProvider>
      <CheckoutScreen fixture={fixture} />
    </MantineTestProvider>,
  );
}

describe('CheckoutScreen — print preferences', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    h.user = { uid: 'u1' };
  });

  function choose(label: string, option: string) {
    fireEvent.click(screen.getByRole('combobox', { name: label }));
    fireEvent.click(screen.getByRole('option', { name: option }));
  }

  function expectFormats(danfe: string, etiqueta: string) {
    const value = (name: string) =>
      (screen.getByRole('combobox', { name }) as HTMLInputElement).value;
    expect(value('Formato do DANFE')).toBe(danfe);
    expect(value('Formato da etiqueta')).toBe(etiqueta);
  }

  it('remembers choices before saving and uses them for reprints and post-save', async () => {
    const first = renderTela();
    await screen.findByRole('button', { name: /Salvar/ });
    expectFormats('Simplificado PDF', 'PDF');
    choose('Formato do DANFE', 'Retrato PDF');
    choose('Formato da etiqueta', 'ZPL2');
    first.unmount();

    renderTela();
    const save = await screen.findByRole('button', { name: /Salvar/ });
    expectFormats('Retrato PDF', 'ZPL2');
    const formats = expect.objectContaining({ formatoDanfe: 'retrato', formatoEtiqueta: 'zpl2' });
    expect(h.outroCheckoutModal).toHaveBeenLastCalledWith(formats);
    fireEvent.click(save);
    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledWith(formats));
    expectFormats('Retrato PDF', 'ZPL2');
  });

  it('restores only valid choices for the current operator as auth changes', async () => {
    localStorage.setItem('delfrance:checkout:u1:formatoDanfe', 'obsolete');
    localStorage.setItem('delfrance:checkout:u1:formatoEtiqueta', 'zpl2');
    h.user = null;
    const fixture = staticFixture(DADOS);
    const view = renderTela(fixture);
    await screen.findByRole('button', { name: /Salvar/ });
    expectFormats('Simplificado PDF', 'PDF');
    function switchUser(uid: string) {
      h.user = { uid };
      view.rerender(
        <MantineTestProvider>
          <CheckoutScreen fixture={fixture} />
        </MantineTestProvider>,
      );
    }
    switchUser('u1');
    expectFormats('Simplificado PDF', 'ZPL2');
    switchUser('u2');
    expectFormats('Simplificado PDF', 'PDF');
    choose('Formato do DANFE', 'Paisagem PDF');
    switchUser('u1');
    expectFormats('Simplificado PDF', 'ZPL2');
    switchUser('u2');
    expectFormats('Paisagem PDF', 'PDF');
  });

  it('keeps the selectors usable when storage is blocked', async () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    renderTela();
    await screen.findByRole('button', { name: /Salvar/ });
    expectFormats('Simplificado PDF', 'PDF');
    choose('Formato do DANFE', 'Simplificado ZPL2');
    choose('Formato da etiqueta', 'ZPL2');
    expectFormats('Simplificado ZPL2', 'ZPL2');
  });
});

describe('CheckoutScreen — Limpar and Reiniciar', () => {
  it('Limpar returns to the empty finder and ignores a pending lookup', async () => {
    const fixture = staticFixture(DADOS);
    let finishLookup!: (result: FindPedidoResult) => void;
    const pending = new Promise<FindPedidoResult>((resolve) => {
      finishLookup = resolve;
    });
    const load = vi.fn(fixture.load);
    const find = vi.fn((text: string) => (text === 'pending' ? pending : fixture.find!(text)));
    renderTela({ load, find });
    const clear = await screen.findByRole('button', { name: 'Limpar' });
    const finder = screen.getByPlaceholderText('Bipe ou digite o pedido') as HTMLInputElement;
    fireEvent.change(finder, { target: { value: 'pending' } });
    fireEvent.keyDown(finder, { key: 'Enter' });
    expect(find).toHaveBeenLastCalledWith('pending');
    fireEvent.click(clear);
    await act(async () => {
      finishLookup({ kind: 'one', candidate: { id: 'PED-2', numero: '5678' } });
      await pending;
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(finder.value).toBe('');
    expect(document.activeElement).toBe(finder);
    expect(screen.queryByLabelText('Escanear produto')).toBeNull();
    fireEvent.change(finder, { target: { value: 'PED-1' } });
    fireEvent.keyDown(finder, { key: 'Enter' });
    expect(await screen.findByLabelText('Escanear produto')).toBe(document.activeElement);
    expect(h.salvar).not.toHaveBeenCalled();
  });

  it('Reiniciar reloads the selected order and focuses a blank scanner', async () => {
    const fixture = staticFixture(DADOS);
    const load = vi.fn(fixture.load);
    renderTela({ ...fixture, load });
    const scanner = await screen.findByLabelText('Escanear produto');
    fireEvent.change(scanner, { target: { value: 'partial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }));
    const fresh = (await screen.findByLabelText('Escanear produto')) as HTMLInputElement;
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith('PED-1');
    expect(fresh.value).toBe('');
    expect(document.activeElement).toBe(fresh);
    expect(h.salvar).not.toHaveBeenCalled();
  });
});

async function salvar() {
  const botao = (await screen.findByRole('button', { name: /Salvar/ })) as HTMLButtonElement;
  await waitFor(() => expect(botao.disabled).toBe(false));
  fireEvent.click(botao);
}

describe('CheckoutScreen — TikTok Seller Center', () => {
  it.each([true, false])(
    'preserves the Seller Center link after save when popup access is %s',
    async (popupAllowed) => {
      const numero = '600000000000000001';
      const url =
        'https://seller-br.tiktok.com/order/detail?order_no=' + numero + '&shop_region=BR';
      const pedido = {
        ...DADOS.pedido,
        numero,
        freteInicial: freteDoPedidoSchema.parse({
          modalidade: MODALIDADE_FRETE.fob,
          estado: ESTADO_FRETE.aguardandoNFe,
          externalOptionIntegracao: INTEGRACAO_FRETE.tiktok,
          externalOptionId: numero,
        }),
      };
      h.getDoc.mockResolvedValue({ exists: () => true, data: () => pedido });
      h.runCheckoutPostSave.mockImplementation(async ({ ui }: { ui: EtiquetaProviderUi }) => {
        ui.openUrl(url);
        return { nfe: { ok: true }, danfe: null, etiqueta: { status: 'opened' } };
      });
      const tab = { opener: window, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
      const open = vi
        .spyOn(window, 'open')
        .mockReturnValue(popupAllowed ? (tab as unknown as Window) : null);
      try {
        render(
          <MantineTestProvider>
            <CheckoutScreen fixture={staticFixture({ ...DADOS, pedido })} />
          </MantineTestProvider>,
        );
        await salvar();
        await waitFor(() => expect(screen.queryByRole('button', { name: /Salvar/ })).toBeNull());
        expect(
          screen.getByRole('link', { name: 'Abrir pedido no TikTok Shop' }).getAttribute('href'),
        ).toBe(url);
        expect(open).toHaveBeenNthCalledWith(1, 'about:blank', '_blank');
        if (popupAllowed) {
          expect(tab.opener).toBeNull();
          expect(tab.location.replace).toHaveBeenCalledExactlyOnceWith(url);
          expect(tab.close).not.toHaveBeenCalled();
        } else {
          expect(open).toHaveBeenNthCalledWith(2, url, '_blank', 'noopener,noreferrer');
        }
      } finally {
        open.mockRestore();
      }
    },
  );
});

describe('CheckoutScreen — the reprint pane and the pickup question (#1523)', () => {
  it('C4: the "Outros Checkouts" reprint modal gets the SAME client — screen → sidebar → pane → modal', async () => {
    renderTela();
    await waitFor(() => expect(h.outroCheckoutModal).toHaveBeenCalled());
    // Every render, never a transient null: a null anywhere on the chain fails
    // every Shopee reprint from this pane with the missing-client error.
    for (const [props] of h.outroCheckoutModal.mock.calls) {
      expect(props).toEqual(expect.objectContaining({ shopeeClient: h.SHOPEE_SENTINEL }));
    }
  });

  it("C5: the post-save's pickup question opens ON the screen, and Cancelar settles it (the save ends)", async () => {
    let resposta: unknown = 'pendente';
    h.runCheckoutPostSave.mockImplementation(async (args: { ui: EtiquetaProviderUi }) => {
      resposta = await args.ui.escolherEnvio({
        pedidoRotulo: '1234',
        pacoteRotulo: null,
        mensagem: 'Escolha como enviar o pacote.',
        enderecos: [
          {
            id: '200001',
            rotulo: 'Rua A, 10',
            principal: true,
            horarios: [{ id: 'slot-1', rotulo: 'Amanhã 08:00–12:00', recomendado: true }],
          },
        ],
        permiteDropoff: true,
        escolhaInvalida: false,
      });
      return { nfe: { ok: true }, danfe: null, etiqueta: null } as unknown as PostSaveResult;
    });
    renderTela();
    await salvar();

    expect(await screen.findByText('Pedido 1234 — Como enviar o pacote')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(resposta).toBeNull());
    // The post-save returned, so the screen reset for the next pedido.
    await waitFor(() => expect(screen.queryByRole('button', { name: /Salvar/ })).toBeNull());
  });
});

describe('CheckoutScreen — ready for the next pedido after Salvar', () => {
  it('empties the pedido finder when the screen resets after a save', async () => {
    renderTela();
    const finder = screen.getByPlaceholderText<HTMLInputElement>('Bipe ou digite o pedido');
    // The deep link loads without writing into the field — type the number an
    // operator would have scanned, so an un-cleared field is observable.
    fireEvent.change(finder, { target: { value: '1234' } });
    expect(finder.value).toBe('1234');

    await salvar();
    await waitFor(() => expect(screen.queryByRole('button', { name: /Salvar/ })).toBeNull());
    expect(finder.value).toBe('');
  });

  it('keeps "Outros checkouts" (and its reprint clients) on screen with no pedido loaded', async () => {
    renderTela();
    await salvar();
    await waitFor(() => expect(screen.queryByRole('button', { name: /Salvar/ })).toBeNull());

    expect(screen.getByText('Outros checkouts')).toBeTruthy();
    const depoisDoReset = h.outroCheckoutModal.mock.calls.length;
    // The pane is still mounted after the reset: it re-renders with the
    // pedido gone, and the reprint chain still carries the screen's client.
    fireEvent.change(screen.getByPlaceholderText('Bipe ou digite o pedido'), {
      target: { value: '9' },
    });
    await waitFor(() =>
      expect(h.outroCheckoutModal.mock.calls.length).toBeGreaterThan(depoisDoReset),
    );
    for (const [props] of h.outroCheckoutModal.mock.calls.slice(depoisDoReset)) {
      expect(props).toEqual(expect.objectContaining({ shopeeClient: h.SHOPEE_SENTINEL }));
    }
  });
});

describe('CheckoutScreen — the Amazon label client (step 15)', () => {
  it('Salvar hands runCheckoutPostSave the screen useAmazonClient(), never null', async () => {
    renderTela();
    await salvar();

    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledTimes(1));
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({ amazonClient: h.AMAZON_SENTINEL }),
    );
  });

  it('the reprint modal gets the SAME client on every render — screen → sidebar → pane → modal', async () => {
    renderTela();
    await waitFor(() => expect(h.outroCheckoutModal).toHaveBeenCalled());
    for (const [props] of h.outroCheckoutModal.mock.calls) {
      expect(props).toEqual(expect.objectContaining({ amazonClient: h.AMAZON_SENTINEL }));
    }
  });
});

describe('CheckoutScreen — the Loja Integrada paid re-check (step 15)', () => {
  it('Salvar hands runCheckoutPostSave the screen useLojaIntegradaClient()', async () => {
    renderTela();
    await salvar();

    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledTimes(1));
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({ lojaIntegradaClient: h.LI_SENTINEL }),
    );
  });

  it('the reprint modal gets the SAME client — screen → sidebar → pane → modal', async () => {
    renderTela();
    await waitFor(() => expect(h.outroCheckoutModal).toHaveBeenCalled());
    for (const [props] of h.outroCheckoutModal.mock.calls) {
      expect(props).toEqual(expect.objectContaining({ lojaIntegradaClient: h.LI_SENTINEL }));
    }
  });

  it("the post-save's `confirmarCiente` keeps Continuar disabled until the tick, ON the screen", async () => {
    let resposta: unknown = 'pendente';
    h.runCheckoutPostSave.mockImplementation(async (args: { ui: EtiquetaProviderUi }) => {
      resposta = await args.ui.confirmarCiente({
        titulo: 'Pagamento não confirmado na Loja Integrada',
        mensagem: 'Imprimir a etiqueta deste pedido pode levar ao despacho.',
      });
      return { nfe: { ok: true }, danfe: null, etiqueta: null } as unknown as PostSaveResult;
    });
    renderTela();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    const continuar = within(dialogo).getByRole<HTMLButtonElement>('button', {
      name: 'Continuar',
    });
    expect(continuar.disabled).toBe(true);
    fireEvent.click(within(dialogo).getByRole('checkbox', { name: 'Estou ciente do risco' }));
    expect(continuar.disabled).toBe(false);
    fireEvent.click(continuar);

    await waitFor(() => expect(resposta).toBe(true));
  });
});

/**
 * The save's hard gate of the paid re-check (master plan step 15): before the checkout
 * transaction — which removes stock — an imported Loja Integrada order's
 * CURRENT payment is asked of the backend. It runs after the confirm loop's
 * last dialog (so the window to the commit is as short as it can be) and never
 * inside the transaction: it is a network read, which a transaction callback
 * must not hold.
 */
describe('CheckoutScreen — the Loja Integrada paid re-check before the save', () => {
  const ID_LI = createHash('sha256').update('lojaIntegradaCONTA1-165').digest('hex');
  const DADOS_LI: CheckoutData = {
    ...DADOS,
    pedidoId: ID_LI,
    pedido: { ...DADOS.pedido, numero: '165' } as Pedido,
  };
  const FRESCO_LI = {
    estado: 'pago',
    numero: '165',
    integracaoPedidoOuterRef: 'documents/integracao/CONTA1',
    freteInicial: {
      integracaoFreteOuterRef: 'documents/int_frete/mot-1',
      enderecoFreteOuterReference: 'documents/clientes/c1/enderecos/e1',
      modalidade: '0',
      estado: 'emSeparacao',
    },
    itens: {},
  };
  const PAGO: RespostaConferenciaPagamentoLi = {
    aplicavel: true,
    fonte: 'loja',
    veredito: 'pago',
    codigo: 'pedido_pago',
    motivoContestacao: null,
    conferidoEmMs: 1_790_000_000_000,
    correlationId: null,
  };
  const conferir = vi.fn();

  beforeEach(() => {
    conferir.mockReset();
    h.liClient = lojaIntegradaClientFalso({ conferirPagamento: conferir });
    h.getDoc.mockResolvedValue({ exists: () => true, data: () => FRESCO_LI });
  });

  function renderLi(dados: CheckoutData = DADOS_LI) {
    return render(
      <MantineTestProvider>
        <CheckoutScreen fixture={staticFixture(dados)} />
      </MantineTestProvider>,
    );
  }

  it('⭐ runs AFTER the last confirm of the gate loop and BEFORE the transaction; a `pago` saves', async () => {
    h.evaluatePreSave
      .mockReturnValueOnce({
        ok: false,
        decision: 'confirm',
        kind: 'frete-estado',
        title: 'Atenção',
        message: 'Este pedido não está no estado "Despacho autorizado". Deseja continuar?',
      })
      .mockReturnValue({ ok: true, estadoContinuar: 'iniciado' });
    conferir.mockResolvedValue(PAGO);
    renderLi();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    // The loop's confirm is open: nothing has been asked of Loja Integrada yet.
    expect(conferir).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(h.salvar).toHaveBeenCalledTimes(1));
    expect(conferir).toHaveBeenCalledTimes(1);
    expect(conferir.mock.calls[0]![0]).toBe(ID_LI);
    expect(conferir.mock.invocationCallOrder[0]!).toBeLessThan(
      h.salvar.mock.invocationCallOrder[0]!,
    );
  });

  it("a `pago` rides the post-save as the chain's carried verdict, for THIS pedido", async () => {
    conferir.mockResolvedValue(PAGO);
    renderLi();
    await salvar();

    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledTimes(1));
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({
        conferenciaLi: expect.objectContaining({
          tipo: 'resposta',
          pedidoId: ID_LI,
          resposta: PAGO,
        }),
      }),
    );
  });

  it('`nao-pago` BLOCKS: no transaction, no post-save, and the toast says the checkout was not saved', async () => {
    conferir.mockResolvedValue({ ...PAGO, veredito: 'nao-pago', codigo: 'aguardando_pagamento' });
    renderLi();
    await salvar();

    await waitFor(() => expect(showErrorNotification).toHaveBeenCalledTimes(1));
    expect(vi.mocked(showErrorNotification).mock.calls[0]![0].message).toMatch(
      /não como pago\. O checkout não foi salvo\.$/,
    );
    expect(h.salvar).not.toHaveBeenCalled();
    expect(h.runCheckoutPostSave).not.toHaveBeenCalled();
  });

  it('an open contested aviso (the ERP mirror) BLOCKS like a live verdict', async () => {
    conferir.mockResolvedValue({
      aplicavel: true,
      fonte: 'erp',
      veredito: 'contestado',
      codigo: null,
      motivoContestacao: 'disputa',
      conferidoEmMs: null,
      correlationId: null,
    });
    renderLi();
    await salvar();

    await waitFor(() => expect(showErrorNotification).toHaveBeenCalledTimes(1));
    expect(h.salvar).not.toHaveBeenCalled();
  });

  it('the read switch OFF asks the configuration confirm; Cancelar saves nothing', async () => {
    conferir.mockRejectedValue(
      new LojaIntegradaClientHttpError('desligada', 503, CODIGO_ERRO_LI.chamadasDesligadas),
    );
    renderLi();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    expect(
      within(dialogo).getByText(/não está disponível \(a chave de chamadas está desligada\)/),
    ).toBeTruthy();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.salvar).not.toHaveBeenCalled();
    expect(showErrorNotification).not.toHaveBeenCalled();
  });

  it('⭐ a backend without the payment route (404, no envelope) asks — it never blocks silently and never passes silently', async () => {
    conferir.mockRejectedValue(new LojaIntegradaClientHttpError('sem rota', 404, null));
    renderLi();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    expect(
      within(dialogo).getByText(/o backend da Loja Integrada ainda não oferece esta conferência/),
    ).toBeTruthy();
    expect(h.salvar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(h.salvar).toHaveBeenCalledTimes(1));
    // A confirm carries no verdict: the chain's next gate asks again.
    await waitFor(() => expect(h.runCheckoutPostSave).toHaveBeenCalledTimes(1));
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({ conferenciaLi: null }),
    );
  });

  it('while the check runs, Salvar says so', async () => {
    let responder: (r: RespostaConferenciaPagamentoLi) => void = () => undefined;
    conferir.mockReturnValue(
      new Promise<RespostaConferenciaPagamentoLi>((resolve) => {
        responder = resolve;
      }),
    );
    renderLi();
    await salvar();

    expect(await screen.findByText('Conferindo pagamento na Loja Integrada…')).toBeTruthy();
    responder(PAGO);
    await waitFor(() => expect(h.salvar).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText('Conferindo pagamento na Loja Integrada…')).toBeNull(),
    );
  });

  it('⚠️ NEAR-MISS: a pedido that is not an imported Loja Integrada order never calls — not even a preview read', async () => {
    h.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...FRESCO_LI, integracaoPedidoOuterRef: 'documents/integracao/balcao' }),
    });
    renderLi(DADOS);
    await salvar();

    await waitFor(() => expect(h.salvar).toHaveBeenCalledTimes(1));
    expect(conferir).not.toHaveBeenCalled();
    expect(h.prever).not.toHaveBeenCalled();
    expect(h.runCheckoutPostSave).toHaveBeenCalledWith(
      expect.objectContaining({ conferenciaLi: null }),
    );
  });

  it('a label route the backend would refuse warns BEFORE the payment check; Cancelar asks nothing more', async () => {
    h.prever.mockResolvedValue({
      tipo: 'recusa',
      motivo: 'sem-mapeamento',
      mensagem: 'Esta forma de envio não está mapeada para uma transportadora.',
    });
    renderLi();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    expect(
      within(dialogo).getByText(/A etiqueta deste pedido não poderá ser gerada depois do checkout/),
    ).toBeTruthy();
    expect(conferir).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(conferir).not.toHaveBeenCalled();
    expect(h.salvar).not.toHaveBeenCalled();
  });

  it('Continuar on the route warning goes on to the payment check, then the save', async () => {
    h.prever.mockResolvedValue({
      tipo: 'recusa',
      motivo: 'sem-mapeamento',
      mensagem: 'Esta forma de envio não está mapeada para uma transportadora.',
    });
    conferir.mockResolvedValue(PAGO);
    renderLi();
    await salvar();

    const dialogo = await screen.findByRole('dialog');
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(h.salvar).toHaveBeenCalledTimes(1));
    expect(conferir).toHaveBeenCalledTimes(1);
    expect(h.prever.mock.invocationCallOrder[0]!).toBeLessThan(
      conferir.mock.invocationCallOrder[0]!,
    );
  });
});

describe('CheckoutScreen — is the pedido really missing?', () => {
  const naoConferido = new RegistroNaoConferidoError('cache-danificado');

  it('load: only a confirmed absence is "não encontrado"', async () => {
    const { unmount } = renderTela({
      ...staticFixture(DADOS),
      load: () => Promise.reject(new CheckoutPedidoNotFoundError('PED-1')),
    });
    expect(await screen.findByText('Pedido PED-1 não encontrado.')).toBeTruthy();
    unmount();

    renderTela({ ...staticFixture(DADOS), load: () => Promise.reject(naoConferido) });
    expect(
      await screen.findByText(/^Não foi possível abrir o pedido PED-1\. O registro existe/),
    ).toBeTruthy();
    expect(screen.queryByText(/não encontrado/)).toBeNull();
  });

  it('search: an unconfirmed miss is not "Pedido não encontrado"', async () => {
    renderTela({ ...staticFixture(DADOS), find: () => Promise.reject(naoConferido) });
    await waitFor(() =>
      expect(showErrorNotification).toHaveBeenCalledExactlyOnceWith({
        title: 'Não foi possível conferir o pedido',
        message: naoConferido.message,
      }),
    );
  });

  it('save: a pedido hidden by a damaged cache stops before the "foi excluído" gate', async () => {
    h.existe = true;
    renderTela();
    await salvar();
    await waitFor(() =>
      expect(showErrorNotification).toHaveBeenCalledExactlyOnceWith({
        title: 'Não foi possível salvar',
        message: naoConferido.message,
      }),
    );
    expect(h.evaluatePreSave).not.toHaveBeenCalled();
    expect(h.salvar).not.toHaveBeenCalled();
    // The screen stays usable: the same click can be repeated.
    await salvar();
    await waitFor(() => expect(showErrorNotification).toHaveBeenCalledTimes(2));
  });

  it('save: a pedido the server confirms as gone still reaches that gate', async () => {
    renderTela();
    await salvar();
    await waitFor(() =>
      expect(h.evaluatePreSave).toHaveBeenCalledWith(expect.objectContaining({ fresh: null })),
    );
  });
});
