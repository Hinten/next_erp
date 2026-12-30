import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';

/** The props PedidoForm hands the (lazy) Link Pgto tab — what the stub below records. */
interface LinkStubProps {
  pedidoId: string;
  pedido: unknown;
  estado: string;
  formDirty: boolean;
  fromCache: boolean;
  nfeEstado: string | null;
  nfeCarregando: boolean;
}

const { incidenteStub, linkStub, nfeSnap, guardState, notificationShow } = vi.hoisted(() => ({
  incidenteStub: {
    mounts: 0,
    unmounts: 0,
    flushResult: true,
    order: [] as string[],
    /** `linhasSemProdutoAmazon` as the latest render passed it. */
    linhas: undefined as unknown,
  },
  // The Link Pgto lazy stub: mount/unmount counts prove it stays mounted across
  // tab switches, `lastProps` is what the form passed on its latest render.
  linkStub: {
    mounts: 0,
    unmounts: 0,
    lastProps: null as LinkStubProps | null,
  },
  // What the (only) `useSnapshot` in PedidoForm — the NF-e lock query — returns.
  nfeSnap: { data: undefined as unknown, loading: false, fromCache: false },
  guardState: { dirty: false },
  notificationShow: vi.fn(),
}));

vi.mock('@hookform/resolvers/zod', () => ({
  zodResolver: () => async (values: unknown) => ({ values, errors: {} }),
}));
vi.mock('@delfrance/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/ui')>()),
  useUnsavedChangesGuard: (dirty: boolean) => {
    guardState.dirty = dirty;
  },
}));
vi.mock('@mantine/notifications', () => ({ notifications: { show: notificationShow } }));

// PedidoForm pulls in every tab, the footer and the firebase/auth hooks. Stub
// them so these tests exercise the form shell, its tab lifecycle and save
// coordinator without mounting every domain editor at once.
vi.mock('./tabs', () => {
  const Empty = () => null;
  return {
    // Surfaces the seeded vendedor so the create-stamp below is observable
    // without rendering the real tab. It also gets the REAL `form` (the props
    // PedidoForm hands the real tab), so the controls can dirty it through
    // react-hook-form. They also let coordinator tests cross the invalid →
    // valid boundary and mutate the address-copy selection without mounting
    // the domain editor.
    PrincipalTab: ({
      form,
      disabled,
      podeVincularItemTikTok,
      podeIncluirClienteTardio,
      pedidoId,
    }: {
      disabled?: boolean;
      podeIncluirClienteTardio?: boolean;
      podeVincularItemTikTok?: boolean;
      pedidoId?: string;
      form: {
        getValues: (name: string) => unknown;
        setValue: (name: string, value: unknown, options?: { shouldDirty?: boolean }) => void;
      };
    }) => (
      <>
        <span data-testid="exchange-operation">
          {String(form.getValues('operacaoPedidoOuterRef'))}
        </span>
        <span data-testid="exchange-fields">
          {String(form.getValues('integracaoPedidoOuterRef'))}|
          {String(form.getValues('listaDePrecosOuterRef'))}
        </span>
        <button
          type="button"
          onClick={() => {
            form.setValue('integracaoPedidoOuterRef', 'documents/integracao/manual', {
              shouldDirty: true,
            });
            form.setValue('operacaoPedidoOuterRef', 'documents/operacao/manual', {
              shouldDirty: true,
            });
            form.setValue('listaDePrecosOuterRef', 'documents/listaDePrecos/manual', {
              shouldDirty: true,
            });
          }}
        >
          Alterar seleção
        </button>
        <span data-testid="principal-lock" hidden>
          {String(disabled)}:{String(podeVincularItemTikTok)}
        </span>
        <span data-testid="cliente-tardio" hidden>
          {String(podeIncluirClienteTardio)}
        </span>
        <span>{`vendedor:${String(form.getValues('vendedorPedidoOuterRef'))}`}</span>
        <span>{`pedido:${String(pedidoId)}`}</span>
        <button
          type="button"
          onClick={() => form.setValue('infCpl', 'texto', { shouldDirty: true })}
        >
          Sujar o formulário
        </button>
        <button
          type="button"
          onClick={() =>
            form.setValue(
              '_itensFlat',
              [
                {
                  _rowId: 'row-valid',
                  produtoUid: 'prod-1',
                  ordem: 1,
                  sku: 'SKU-1',
                  nomeDeVenda: 'Produto de teste',
                  precoDeVenda: 10,
                  descontoUnitario: 0,
                  quantidade: 1,
                  custo: null,
                },
              ],
              { shouldDirty: true },
            )
          }
        >
          Corrigir itens
        </button>
        <button
          type="button"
          onClick={() =>
            form.setValue('clientePedidoOuterRef', 'documents/clientes/outro', {
              shouldDirty: true,
            })
          }
        >
          Trocar cliente
        </button>
      </>
    ),
    // A bare uncontrolled input: it proves an ordinary tab UNMOUNTS on a switch.
    // It is NOT registered with react-hook-form, so typing in it never dirties
    // the form — do not use it to assert anything about `formState.isDirty`.
    FiscalTab: () => <input aria-label="Rascunho fiscal" />,
    FreteTab: Empty,
    DevolucaoTab: Empty,
    CheckoutTab: Empty,
    EstadoHistoricoTab: ({
      disabled,
      form,
    }: {
      disabled: boolean;
      form: { getValues: (name: string) => string };
    }) => (
      <input
        aria-label="Estado"
        readOnly
        disabled={disabled}
        value={form.getValues('estado') ?? ''}
      />
    ),
    EstoqueSyncTab: Empty,
    ModificacoesTab: Empty,
  };
});
vi.mock('./tabs/LazyIncidentesTab', async () => {
  const { useEffect, useState } = await import('react');

  return {
    LazyIncidentesTab: ({
      onDirtyChange,
      flushRef,
      linhasSemProdutoAmazon,
    }: {
      linhasSemProdutoAmazon?: unknown;
      onDirtyChange?: (dirty: boolean) => void;
      flushRef?: { current: null | (() => Promise<boolean>) };
    }) => {
      const [draft, setDraft] = useState('');
      const [error, setError] = useState<string | null>(null);

      useEffect(() => {
        incidenteStub.mounts += 1;
        return () => {
          incidenteStub.unmounts += 1;
        };
      }, []);
      // No deps on purpose: record the prop of EVERY render.
      useEffect(() => {
        incidenteStub.linhas = linhasSemProdutoAmazon;
      });
      useEffect(() => {
        if (!flushRef) return;
        flushRef.current = async () => {
          incidenteStub.order.push('incidente');
          if (!incidenteStub.flushResult) {
            setError('Conflito no incidente');
            return false;
          }
          onDirtyChange?.(false);
          return true;
        };
        return () => {
          flushRef.current = null;
        };
      }, [flushRef, onDirtyChange]);

      return (
        <>
          <label>
            Rascunho incidente
            <input
              value={draft}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                onDirtyChange?.(true);
              }}
            />
          </label>
          {error}
        </>
      );
    },
  };
});
// The Link Pgto tab is lazy AND keepMounted, so it is mocked at its own module
// (like Incidentes above) — the './tabs' barrel mock would not cover it. The stub
// records the props PedidoForm passes and holds a local draft, so a tab switch
// that unmounted it would visibly lose what was typed.
vi.mock('./tabs/LazyLinkPagamentoTab', async () => {
  const { useEffect, useState } = await import('react');

  return {
    LazyLinkPagamentoTab: (props: LinkStubProps) => {
      const [draft, setDraft] = useState('');

      useEffect(() => {
        linkStub.mounts += 1;
        return () => {
          linkStub.unmounts += 1;
        };
      }, []);
      // No deps on purpose: record the props of EVERY render.
      useEffect(() => {
        linkStub.lastProps = props;
      });

      return (
        <label>
          Rascunho vaquinha
          <input value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
        </label>
      );
    },
  };
});
// Exposes the `disabled` PedidoForm computes from the NF-e lock, so the switch to
// the shared `pagamentosTravadosPorNFe` predicate is observable end to end.
vi.mock('./PagamentosSection', () => ({
  PagamentosSection: ({ disabled }: { disabled?: boolean }) => (
    <span data-testid="pagamentos-section" data-disabled={String(disabled)}>
      PagamentosSection
    </span>
  ),
}));
vi.mock('./PedidoFooter', () => ({
  PedidoFooter: ({ onSaveAndContinue }: { onSaveAndContinue?: () => void }) => (
    <button type="button" onClick={onSaveAndContinue}>
      Salvar e continuar editando
    </button>
  ),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true, loading: false }) }));
let usuarioAtual: { uid: string; email: string } | null = null;
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: usuarioAtual }) }));
vi.mock('@delfrance/data/hooks', () => ({
  useSnapshot: () => ({ ...nfeSnap, error: undefined }),
}));
// Edit mode builds the NF-e lock query against the (stubbed) Firestore handle.
// The result is never read — `useSnapshot` is stubbed above — it only has to be
// constructible. Everything else in the package stays real.
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: { ref: () => ({}) } }));
vi.mock('@delfrance/data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data')>()),
  buildQuery: () => ({}),
}));

// Import AFTER the mocks are registered.
import {
  ESTADO_NFE,
  ESTADO_PEDIDO,
  MARKETPLACE_PEDIDO_TIPO,
  pedidoSchema,
  type EstadoNFe,
  type EstadoPedido,
  type Pedido,
} from '@delfrance/schemas';
import { PedidoForm } from './PedidoForm';

it.each([true, false])('seeds a clean ordinary draft once (ehSaida=%s)', (ehSaida) => {
  const draft = (id: string) => (
    <MantineTestProvider>
      <PedidoForm
        ehSaida={ehSaida}
        onSubmit={async () => {}}
        novoDefaults={{
          integracaoPedidoOuterRef: `documents/integracao/${id}`,
          listaDePrecosOuterRef: `documents/listaDePrecos/${id}`,
          operacaoPedidoOuterRef: null,
        }}
      />
    </MantineTestProvider>
  );
  const { rerender } = render(draft('initial'));
  const fields = () => screen.getByTestId('exchange-fields').textContent;
  expect(fields()).toBe('documents/integracao/initial|documents/listaDePrecos/initial');
  expect(guardState.dirty).toBe(false);
  fireEvent.click(screen.getByText('Alterar seleção'));
  rerender(draft('refreshed'));
  expect(fields()).toBe('documents/integracao/manual|documents/listaDePrecos/manual');
});

it('keeps manual exchange selections across a refresh and tab switch', () => {
  const draft = (id: string) => (
    <MantineTestProvider>
      <PedidoForm
        ehSaida
        onSubmit={async () => {}}
        trocaDefaults={{
          clientePedidoOuterRef: null,
          enderecoFiscalOuterRef: null,
          itensDevolvidos: null,
          operacaoPedidoOuterRef: `documents/operacao/${id}`,
          integracaoPedidoOuterRef: `documents/integracao/${id}`,
          listaDePrecosOuterRef: `documents/listaDePrecos/${id}`,
        }}
      />
    </MantineTestProvider>
  );
  const { rerender } = render(draft('initial'));
  const operation = () => screen.getByTestId('exchange-operation').textContent;
  expect(operation()).toBe('documents/operacao/initial');
  const fields = () => screen.getByTestId('exchange-fields').textContent;
  expect(fields()).toBe('documents/integracao/initial|documents/listaDePrecos/initial');
  fireEvent.click(screen.getByText('Alterar seleção'));
  rerender(draft('refreshed'));
  expect(operation()).toBe('documents/operacao/manual');
  expect(fields()).toBe('documents/integracao/manual|documents/listaDePrecos/manual');
  fireEvent.click(screen.getByRole('tab', { name: /Devolução/ }));
  fireEvent.click(screen.getByRole('tab', { name: /Principal/ }));
  expect(operation()).toBe('documents/operacao/manual');
  expect(fields()).toBe('documents/integracao/manual|documents/listaDePrecos/manual');
});

function renderCreateForm(ehSaida: boolean) {
  return render(
    <MantineTestProvider>
      <PedidoForm ehSaida={ehSaida} onSubmit={async () => {}} />
    </MantineTestProvider>,
  );
}

beforeEach(() => {
  usuarioAtual = { uid: 'u-lucas', email: 'lucas@delfrance.com' };
  incidenteStub.mounts = 0;
  incidenteStub.unmounts = 0;
  incidenteStub.flushResult = true;
  incidenteStub.order = [];
  incidenteStub.linhas = undefined;
  linkStub.mounts = 0;
  linkStub.unmounts = 0;
  linkStub.lastProps = null;
  nfeSnap.data = undefined;
  nfeSnap.loading = false;
  nfeSnap.fromCache = false;
  guardState.dirty = false;
  notificationShow.mockReset();
});

describe('PedidoForm — the vendedor is stamped on create, never on edit', () => {
  // Until this seed landed, `createPedidoWithNumero` wrote `values` verbatim
  // with a null vendedor while the screen showed the operator's email — so a
  // pedido created here recorded no seller at all and the print sheet had no
  // line to render.
  it('seeds the logged-in user on a plain create', () => {
    renderCreateForm(true);
    expect(screen.getByText('vendedor:documents/usuarios/u-lucas')).toBeTruthy();
  });

  // The anchored negative, and the reported bug: opening someone else's pedido
  // must not reattribute it to whoever happened to look at it.
  it('leaves a loaded pedido bound to its own vendedor', () => {
    const existente = {
      ehSaida: true,
      vendedorPedidoOuterRef: 'documents/usuarios/u-maria',
      itens: {},
    } as unknown as Pedido;

    render(
      <MantineTestProvider>
        <PedidoForm defaultValues={existente} pedidoId="ped-1" ehSaida onSubmit={async () => {}} />
      </MantineTestProvider>,
    );

    expect(screen.getByText('vendedor:documents/usuarios/u-maria')).toBeTruthy();
    expect(screen.queryByText('vendedor:documents/usuarios/u-lucas')).toBeNull();
  });

  // A Duplicar / Devolução seed already carries its own vendedor and arrives
  // through `defaultValues`, so the create branch must not overwrite it either.
  it('leaves a create SEED bound to the vendedor it arrived with', () => {
    const semente = {
      ehSaida: true,
      vendedorPedidoOuterRef: 'documents/usuarios/u-maria',
      itens: {},
    } as unknown as Pedido;

    render(
      <MantineTestProvider>
        <PedidoForm defaultValues={semente} ehSaida onSubmit={async () => {}} />
      </MantineTestProvider>,
    );

    expect(screen.getByText('vendedor:documents/usuarios/u-maria')).toBeTruthy();
  });
});

it.each([true, false])(
  'keeps the seeded status locked only for a cancelled full return (fixed=%s)',
  (fixed) => {
    const estado = fixed ? ESTADO_PEDIDO.cancelado : ESTADO_PEDIDO.iniciado;
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={pedidoSalvo({ ehSaida: false, estado })}
          ehSaida={false}
          estadoFixo={fixed}
          onSubmit={async () => {}}
        />
      </MantineTestProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Estado/Histórico' }));
    const field = screen.getByLabelText<HTMLInputElement>('Estado');
    expect(field.value).toBe(estado);
    expect(field.disabled).toBe(fixed);
  },
);

it.each([
  ['the "Desvincular NF-e" copy', 'pedidos/PED-0', true],
  ['a plain cancelled pedido (near-miss)', null, false],
] as const)('locks the estado on %s, and says so atop the form', (_rotulo, origem, travado) => {
  render(
    <MantineTestProvider>
      <PedidoForm
        defaultValues={pedidoSalvo({ estado: ESTADO_PEDIDO.cancelado, nfeDesvinculadaDe: origem })}
        onSubmit={async () => {}}
      />
    </MantineTestProvider>,
  );
  expect(screen.queryByText('Pedido cópia de NF-e desvinculada') !== null).toBe(travado);
  fireEvent.click(screen.getByRole('tab', { name: 'Estado/Histórico' }));
  expect(screen.getByLabelText<HTMLInputElement>('Estado').disabled).toBe(travado);
});

describe('PedidoForm — Pagamento tab in create mode', () => {
  // The same shared form backs both directions (pedido / entrada), so the
  // create-mode hint must be correct for each — "tanto no pedido quanto na
  // entrada".
  it.each([
    ['saída (pedido)', true],
    ['entrada', false],
  ] as const)('shows the save-first hint, not the placeholder, on a %s', (_label, ehSaida) => {
    renderCreateForm(ehSaida);
    // keepMounted={false}: only the active panel mounts, so activate Pagamento.
    fireEvent.click(screen.getByRole('tab', { name: 'Pagamento' }));

    // Payments are ported — the hint explains they unlock once the doc is saved
    // (the subcollection is keyed by pedidoId), it does not claim the feature is
    // unbuilt.
    expect(screen.getByText('Salve o pedido para registrar pagamentos.')).toBeTruthy();
    // The old, wrong "coming soon / use the legacy app" copy must be gone.
    expect(screen.queryByText(/em breve/i)).toBeNull();
    expect(screen.queryByText(/app antigo/i)).toBeNull();
    // And it must not prematurely mount the real editor (needs a saved pedidoId).
    expect(screen.queryByText('PagamentosSection')).toBeNull();
  });
});

/** A saved saída pedido as the edit page hands it over: the LIVE snapshot doc. */
function pedidoSalvo(overrides: Record<string, unknown> = {}): Pedido {
  return {
    ehSaida: true,
    numero: '1234',
    valorCobrado: 100,
    itens: {},
    ...overrides,
  } as unknown as Pedido;
}

function renderEditForm(
  options: { defaults?: Pedido; liveEstado?: EstadoPedido; fromCache?: boolean } = {},
) {
  const defaults = options.defaults ?? pedidoSalvo();
  render(
    <MantineTestProvider>
      <PedidoForm
        defaultValues={defaults}
        pedidoId="ped-1"
        liveEstado={options.liveEstado}
        fromCache={options.fromCache}
        onSubmit={async () => {}}
      />
    </MantineTestProvider>,
  );
  return defaults;
}

describe('PedidoForm — Link Pgto tab in create mode', () => {
  it('shows the save-first hint, not the placeholder, and mounts no editor', () => {
    renderCreateForm(true);
    // Create mode has no draft to keep, so the panel is an ordinary one: it does
    // not exist until the tab is opened. That makes the assertion below about the
    // click, not about a hidden node that was always in the DOM.
    expect(screen.queryByText('Salve o pedido para gerar links de pagamento.')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));

    expect(screen.getByText('Salve o pedido para gerar links de pagamento.')).toBeTruthy();
    // The old, wrong "coming soon / use the legacy app" copy must be gone.
    expect(screen.queryByText(/em breve/i)).toBeNull();
    expect(screen.queryByText(/app antigo/i)).toBeNull();
    // And the editor needs a saved pedidoId: it is neither mounted nor even loaded.
    expect(screen.queryByLabelText('Rascunho vaquinha')).toBeNull();
    expect(linkStub.mounts).toBe(0);
  });

  it('has no Link Pgto tab on an entrada — a payment link is a sale-side flow', () => {
    renderCreateForm(false);
    expect(screen.queryByRole('tab', { name: 'Link Pgto' })).toBeNull();
  });
});

describe('PedidoForm — Link Pgto tab in edit mode', () => {
  it('stays unloaded until the tab is first opened', () => {
    renderEditForm();

    expect(screen.getByRole('tab', { name: 'Link Pgto' })).toBeTruthy();
    expect(screen.queryByLabelText('Rascunho vaquinha')).toBeNull();
    expect(linkStub.mounts).toBe(0);
    expect(linkStub.lastProps).toBeNull();
  });

  it('hands the tab the LIVE doc, the estado and the NF-e state', () => {
    nfeSnap.data = [{ data: { estado: ESTADO_NFE.aprovada } }];
    const doc = renderEditForm({ liveEstado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento });

    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));

    expect(screen.getByLabelText('Rascunho vaquinha')).toBeTruthy();
    expect(screen.queryByText('Salve o pedido para gerar links de pagamento.')).toBeNull();
    expect(linkStub.lastProps).toMatchObject({
      pedidoId: 'ped-1',
      estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
      nfeEstado: ESTADO_NFE.aprovada,
      nfeCarregando: false,
      fromCache: false,
      formDirty: false,
    });
    // The SAME object the page snapshot supplied — never a copy rebuilt from
    // `form.getValues`, which is only the loaded (possibly stale) values.
    expect(linkStub.lastProps?.pedido).toBe(doc);
  });

  it('reports the NF-e snapshot still resolving as nfeCarregando', () => {
    nfeSnap.loading = true;
    renderEditForm();

    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));

    expect(linkStub.lastProps).toMatchObject({ nfeCarregando: true, nfeEstado: null });
  });

  it('forwards the page snapshot fromCache flag', () => {
    renderEditForm({ fromCache: true });

    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));

    expect(linkStub.lastProps?.fromCache).toBe(true);
  });

  it('flips formDirty once the form is edited through react-hook-form', async () => {
    renderEditForm();
    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));
    expect(linkStub.lastProps?.formDirty).toBe(false);

    // The tab stays mounted while another one is active, so it keeps receiving
    // props: dirty the form from the Principal stub (which gets the real `form`).
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sujar o formulário' }));

    await waitFor(() => expect(linkStub.lastProps?.formDirty).toBe(true));
    expect(guardState.dirty).toBe(true);
  });

  it('keeps the tab mounted, draft included, across tab switches', () => {
    renderEditForm();
    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));
    fireEvent.change(screen.getByLabelText('Rascunho vaquinha'), {
      target: { value: '3 pessoas' },
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Pagamento' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Link Pgto' }));

    expect((screen.getByLabelText('Rascunho vaquinha') as HTMLInputElement).value).toBe(
      '3 pessoas',
    );
    expect(linkStub.mounts).toBe(1);
    expect(linkStub.unmounts).toBe(0);
    // The two lazy tabs latch independently: opening one never loads the other.
    expect(incidenteStub.mounts).toBe(0);
  });

  it('has no Link Pgto tab on a saved entrada', () => {
    renderEditForm({ defaults: pedidoSalvo({ ehSaida: false }) });

    expect(screen.queryByRole('tab', { name: 'Link Pgto' })).toBeNull();
  });
});

describe('PedidoForm — Pagamento lock follows the shared NF-e predicate', () => {
  // The rule moved from an inline expression to `pagamentosTravadosPorNFe`
  // (schemas), which the Link Pgto tab and the server gate share — so the Pagamento
  // tab must lock in exactly the cases it always did.
  it.each<[string, EstadoNFe | null, EstadoPedido, boolean]>([
    ['no NF-e never locks', null, ESTADO_PEDIDO.pago, false],
    [
      'an aprovada NF-e locks outside the carve-out estados',
      ESTADO_NFE.aprovada,
      ESTADO_PEDIDO.pago,
      true,
    ],
    [
      'an aprovada NF-e still allows aguardandoConfirmacaoDePagamento',
      ESTADO_NFE.aprovada,
      ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
      false,
    ],
    [
      'a cancelada NF-e locks even in a carve-out estado',
      ESTADO_NFE.cancelada,
      ESTADO_PEDIDO.iniciado,
      true,
    ],
    [
      'an inutilizada numeração locks even in a carve-out estado',
      ESTADO_NFE.numeracaoInutilizada,
      ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
      true,
    ],
    ['a rejeitada NF-e does not lock', ESTADO_NFE.rejeitada, ESTADO_PEDIDO.pago, false],
  ])('%s', (_label, nfeEstado, estado, locked) => {
    nfeSnap.data = nfeEstado ? [{ data: { estado: nfeEstado } }] : undefined;
    renderEditForm({ liveEstado: estado });

    fireEvent.click(screen.getByRole('tab', { name: 'Pagamento' }));

    expect(screen.getByTestId('pagamentos-section').getAttribute('data-disabled')).toBe(
      String(locked),
    );
  });

  it('locks while the NF-e snapshot is still resolving (default-deny)', () => {
    nfeSnap.loading = true;
    renderEditForm({ liveEstado: ESTADO_PEDIDO.iniciado });

    fireEvent.click(screen.getByRole('tab', { name: 'Pagamento' }));

    expect(screen.getByTestId('pagamentos-section').getAttribute('data-disabled')).toBe('true');
  });
});

describe('PedidoForm — a cliente informed after the estado lock', () => {
  const tardio = () => screen.getByTestId('cliente-tardio').textContent;

  beforeEach(() => {
    nfeSnap.data = [];
    nfeSnap.loading = false;
    nfeSnap.fromCache = false;
  });

  it('allows it on a paid pedido saved without one', () => {
    renderEditForm({ liveEstado: ESTADO_PEDIDO.pago });
    expect(tardio()).toBe('true');
    // Choosing one does not lock the field before it is saved.
    fireEvent.click(screen.getByText('Trocar cliente'));
    expect(tardio()).toBe('true');
  });

  it.each<[string, () => void, Record<string, unknown>, EstadoPedido]>([
    [
      'a saved cliente',
      () => {},
      { clientePedidoOuterRef: 'documents/clientes/c1' },
      ESTADO_PEDIDO.pago,
    ],
    ['a cancelled pedido', () => {}, {}, ESTADO_PEDIDO.cancelado],
    ['the "Desvincular NF-e" copy', () => {}, { nfeDesvinculadaDe: 'p/1' }, ESTADO_PEDIDO.pago],
    [
      'an aprovada NF-e',
      () => (nfeSnap.data = [{ data: { estado: ESTADO_NFE.aprovada } }]),
      {},
      ESTADO_PEDIDO.pago,
    ],
    ['an NF-e still loading', () => (nfeSnap.loading = true), {}, ESTADO_PEDIDO.pago],
    ['an NF-e read from cache', () => (nfeSnap.fromCache = true), {}, ESTADO_PEDIDO.pago],
  ])('refuses it for %s', (_nome, preparar, overrides, estado) => {
    preparar();
    renderEditForm({ defaults: pedidoSalvo(overrides), liveEstado: estado });
    expect(tardio()).toBe('false');
  });
});

describe('PedidoForm — persistent lazy Incidentes tab', () => {
  const existente = {
    ehSaida: true,
    integracaoPedidoOuterRef: 'documents/integracoes/int-1',
    itens: {
      'prod-1': [
        {
          produtoUid: 'prod-1',
          ordem: 1,
          sku: 'SKU-1',
          nomeDeVenda: 'Produto de teste',
          precoDeVenda: 10,
          descontoUnitario: 0,
          quantidade: 1,
          custo: null,
        },
      ],
    },
  } as unknown as Pedido;

  function renderEdit(onSubmit = vi.fn(async () => true)) {
    render(
      <MantineTestProvider>
        <PedidoForm defaultValues={existente} pedidoId="ped-1" ehSaida onSubmit={onSubmit} />
      </MantineTestProvider>,
    );
    return onSubmit;
  }

  it.each([
    { fromCache: false, nfeEstado: null, podeVincular: true },
    { fromCache: true, nfeEstado: null, podeVincular: false },
    { fromCache: false, nfeEstado: ESTADO_NFE.aprovada, podeVincular: false },
  ])('gates binding a paid TikTok item by NF-e state (%j)', (caso) => {
    nfeSnap.fromCache = caso.fromCache;
    nfeSnap.data = caso.nfeEstado ? [{ data: { estado: caso.nfeEstado } }] : [];
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={{
            ...existente,
            marketplace: pedidoSchema.shape.marketplace.parse({
              tipo: MARKETPLACE_PEDIDO_TIPO.tiktok,
              status: 'Aguardando envio',
            }),
          }}
          pedidoId="tiktok-exemplo"
          liveEstado={ESTADO_PEDIDO.pago}
          onSubmit={async () => true}
        />
      </MantineTestProvider>,
    );
    expect(screen.getByTestId('principal-lock').textContent).toBe(`true:${caso.podeVincular}`);
  });

  it('keeps an unlinked imported item without a marketplace ID when saving the order', async () => {
    const semVinculo = {
      ...existente.itens['prod-1']![0]!,
      produtoUid: null,
      mktplaceId: null,
      ensureUniqueId: '1',
      sku: 'SKU-AUSENTE',
      nomeDeVenda: 'Produto vendido no TikTok',
      quantidade: 2,
      precoDeVenda: 20,
      descontoUnitario: 5,
    };
    const onSubmit = vi.fn(async (_values: Pedido) => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={{ ...existente, itens: { NONE: [semVinculo] } }}
          pedidoId="tiktok-exemplo"
          ehSaida
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sujar o formulário' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      itens: { NONE: [semVinculo] },
      itensIds: ['NONE'],
      valorCobrado: 30,
    });
  });

  it('does not mount before first activation, then preserves its state across tab changes', () => {
    renderEdit();
    expect(screen.queryByLabelText('Rascunho incidente')).toBeNull();
    expect(incidenteStub.mounts).toBe(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    const incidenteInput = screen.getByLabelText('Rascunho incidente') as HTMLInputElement;
    fireEvent.change(incidenteInput, { target: { value: 'texto preservado' } });
    expect(guardState.dirty).toBe(true);

    fireEvent.click(screen.getByRole('tab', { name: 'Fiscal' }));
    const fiscalInput = screen.getByLabelText('Rascunho fiscal') as HTMLInputElement;
    fireEvent.change(fiscalInput, { target: { value: 'será descartado' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Fiscal' }));
    expect((screen.getByLabelText('Rascunho fiscal') as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('tab', { name: /^Incidentes/ }));
    expect((screen.getByLabelText('Rascunho incidente') as HTMLInputElement).value).toBe(
      'texto preservado',
    );
    expect(incidenteStub.mounts).toBe(1);
    expect(incidenteStub.unmounts).toBe(0);
  });

  it('flushes incidentes before the pedido and reports incident-only work as saved', async () => {
    const onSubmit = vi.fn(async () => {
      incidenteStub.order.push('pedido');
      return true;
    });
    renderEdit(onSubmit);
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'pendente' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(incidenteStub.order).toEqual(['incidente', 'pedido']);
    const submitArgs = onSubmit.mock.calls[0] as unknown as unknown[];
    expect(submitArgs[2]).toEqual({
      continueEditing: true,
      incidenteSaved: true,
      preparation: { enderecoCopyPlan: null },
    });
    expect(guardState.dirty).toBe(false);
  });

  it('flushes incidentes from an invalid pedido but keeps the pedido blocked', async () => {
    const onSubmit = vi.fn(async () => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={{ ehSaida: true, itens: {} } as unknown as Pedido}
          pedidoId="ped-invalido"
          ehSaida
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'deve salvar mesmo assim' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(incidenteStub.order).toEqual(['incidente']));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Incidente salvo; pedido inválido', color: 'yellow' }),
    );
    expect(notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'red', message: expect.stringContaining('Principal') }),
    );
  });

  it('prioritizes an incidente conflict even when the pedido is invalid', async () => {
    incidenteStub.flushResult = false;
    const onSubmit = vi.fn(async () => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={{ ehSaida: true, itens: {} } as unknown as Pedido}
          pedidoId="ped-invalido"
          ehSaida
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'com conflito' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    expect(await screen.findByText('Conflito no incidente')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /^Incidentes/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Incidente não salvo', color: 'red' }),
    );
    expect(notificationShow).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Incidente salvo; pedido inválido' }),
    );
  });

  it('blocks the pedido save, reopens Incidentes and preserves its error when flush fails', async () => {
    incidenteStub.flushResult = false;
    const onSubmit = renderEdit();
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'com conflito' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    expect(await screen.findByText('Conflito no incidente')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /^Incidentes/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect((screen.getByLabelText('Rascunho incidente') as HTMLInputElement).value).toBe(
      'com conflito',
    );
  });

  it('warns when the incidente committed but the pedido save was rejected', async () => {
    const onSubmit = vi.fn(async () => false);
    renderEdit(onSubmit);
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'salvo primeiro' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Incidente salvo; pedido pendente', color: 'yellow' }),
    );
  });

  it('runs preparation before incidentes and canceling it performs no write', async () => {
    const onSubmit = vi.fn(async () => true);
    const prepareSubmit = vi.fn(async () => {
      incidenteStub.order.push('prepare');
      return false as const;
    });
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={existente}
          pedidoId="ped-1"
          ehSaida
          prepareSubmit={prepareSubmit}
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    fireEvent.change(screen.getByLabelText('Rascunho incidente'), {
      target: { value: 'não deve ser gravado' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(prepareSubmit).toHaveBeenCalledTimes(1));
    expect(incidenteStub.order).toEqual(['prepare']);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(guardState.dirty).toBe(true);
  });

  it('reuses an address-copy confirmation after the invalid pedido is corrected', async () => {
    const origem = 'documents/clientes/antigo/enderecos/e1';
    const enderecoCopyPlan = {
      clienteId: 'novo',
      copies: [
        {
          sourceOuterRef: origem,
          sourcePath: 'clientes/antigo/enderecos/e1',
          targetOuterRef: 'documents/clientes/novo/enderecos/copy',
          targetPath: 'clientes/novo/enderecos/copy',
          usos: ['fiscal', 'entrega'] as const,
        },
      ],
    };
    const prepareSubmit = vi.fn(async () => ({ enderecoCopyPlan }));
    const onSubmit = vi.fn(async () => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={
            {
              ehSaida: true,
              integracaoPedidoOuterRef: 'documents/integracoes/int-1',
              clientePedidoOuterRef: 'documents/clientes/novo',
              enderecoFiscalOuterRef: origem,
              freteInicial: { enderecoFreteOuterReference: origem },
              itens: {},
            } as unknown as Pedido
          }
          pedidoId="ped-invalido"
          ehSaida
          prepareSubmit={prepareSubmit}
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(prepareSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Corrigir itens' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(prepareSubmit).toHaveBeenCalledTimes(1);
    const submitArgs = onSubmit.mock.calls[0] as unknown as unknown[];
    expect(submitArgs[2]).toEqual(expect.objectContaining({ preparation: { enderecoCopyPlan } }));
  });

  it('asks for a new preparation when the client changes after confirmation', async () => {
    const origem = 'documents/clientes/antigo/enderecos/e1';
    const prepareSubmit = vi.fn(async (_values: Pedido) => ({
      enderecoCopyPlan: {
        clienteId: 'destino',
        copies: [
          {
            sourceOuterRef: origem,
            sourcePath: 'clientes/antigo/enderecos/e1',
            targetOuterRef: 'documents/clientes/destino/enderecos/copy',
            targetPath: 'clientes/destino/enderecos/copy',
            usos: ['fiscal'] as const,
          },
        ],
      },
    }));
    const onSubmit = vi.fn(async () => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={
            {
              ehSaida: true,
              integracaoPedidoOuterRef: 'documents/integracoes/int-1',
              clientePedidoOuterRef: 'documents/clientes/novo',
              enderecoFiscalOuterRef: origem,
              itens: {},
            } as unknown as Pedido
          }
          pedidoId="ped-invalido"
          ehSaida
          prepareSubmit={prepareSubmit}
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(prepareSubmit).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Trocar cliente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir itens' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(prepareSubmit).toHaveBeenCalledTimes(2);
    expect(prepareSubmit.mock.calls[1]?.[0].clientePedidoOuterRef).toBe('documents/clientes/outro');
  });

  it('rebases copied refs after save-and-continue so the next preparation sees the copy', async () => {
    const origem = 'documents/clientes/antigo/enderecos/e1';
    const destino = 'documents/clientes/novo/enderecos/copy';
    const enderecoCopyPlan = {
      clienteId: 'novo',
      copies: [
        {
          sourceOuterRef: origem,
          sourcePath: 'clientes/antigo/enderecos/e1',
          targetOuterRef: destino,
          targetPath: 'clientes/novo/enderecos/copy',
          usos: ['fiscal', 'entrega'] as const,
        },
      ],
    };
    const seen: Pedido[] = [];
    const prepareSubmit = vi.fn(async (values: Pedido) => {
      seen.push(values);
      return seen.length === 1 ? { enderecoCopyPlan } : { enderecoCopyPlan: null };
    });
    const onSubmit = vi.fn(async () => true);
    render(
      <MantineTestProvider>
        <PedidoForm
          defaultValues={
            {
              ...existente,
              clientePedidoOuterRef: 'documents/clientes/novo',
              enderecoFiscalOuterRef: origem,
              freteInicial: { enderecoFreteOuterReference: origem },
            } as unknown as Pedido
          }
          pedidoId="ped-1"
          ehSaida
          prepareSubmit={prepareSubmit}
          onSubmit={onSubmit}
        />
      </MantineTestProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(prepareSubmit).toHaveBeenCalledTimes(2));

    expect(seen[1]?.enderecoFiscalOuterRef).toBe(destino);
    expect(seen[1]?.freteInicial?.enderecoFreteOuterReference).toBe(destino);
  });

  it('⭐ after save-and-continue holds the STORED freight, not the one it loaded', async () => {
    const seen: Pedido[] = [];
    const onSubmit = vi.fn(async (values: Pedido) => {
      seen.push(values);
      return true;
    });
    const formulario = (codRastreio: string | null) => (
      <MantineTestProvider>
        <PedidoForm
          defaultValues={{ ...existente, freteInicial: { codRastreio } } as unknown as Pedido}
          pedidoId="ped-1"
          ehSaida
          onSubmit={onSubmit}
        />
      </MantineTestProvider>
    );
    const { rerender } = render(formulario(null));
    // A payment advanced the freight while the editor was open.
    rerender(formulario('BR1'));

    fireEvent.click(screen.getByRole('button', { name: 'Trocar cliente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Trocar cliente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar editando' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));

    expect(seen[1]?.freteInicial?.codRastreio).toBe('BR1');
  });
});

describe('PedidoForm — the Amazon lines with no produto', () => {
  const linha = (over: Record<string, unknown>) => ({ ordem: 1, quantidade: 1, ...over });
  const SEM_PRODUTO = linha({ mktplaceId: '123', sku: ' Sku-1 ' });
  const formulario = (itens: Record<string, unknown>) => (
    <MantineTestProvider>
      <PedidoForm
        defaultValues={pedidoSalvo({ itens })}
        pedidoId="ped-1"
        onSubmit={async () => {}}
      />
    </MantineTestProvider>
  );

  it('gives the Principal tab the pedido id, which a create does not have', () => {
    renderEditForm();
    expect(screen.getByText('pedido:ped-1')).toBeTruthy();
    cleanup();
    renderCreateForm(true);
    expect(screen.getByText('pedido:undefined')).toBeTruthy();
  });

  it('⭐ gives the Incidentes tab the STORED lines, live, never the form values', async () => {
    const { rerender } = render(
      formulario({
        NONE: [SEM_PRODUTO, linha({ ordem: 2, mktplaceId: '456', sku: null })],
        // The map's key is the produto: this line is bound.
        'prod-1': [linha({ ordem: 3, mktplaceId: '789', sku: 'SKU-3' })],
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Incidentes' }));
    expect(incidenteStub.linhas).toEqual([{ mktplaceId: '123', sku: ' Sku-1 ' }]);

    // The form's lines change; the stored pedido's do not.
    fireEvent.click(screen.getByRole('tab', { name: 'Principal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir itens' }));
    await waitFor(() => expect(guardState.dirty).toBe(true));
    expect(incidenteStub.linhas).toEqual([{ mktplaceId: '123', sku: ' Sku-1 ' }]);

    // The re-import binds the line: the dirty form is not repainted, the list is.
    rerender(formulario({ 'prod-9': [SEM_PRODUTO] }));
    expect(incidenteStub.linhas).toEqual([]);
  });
});
