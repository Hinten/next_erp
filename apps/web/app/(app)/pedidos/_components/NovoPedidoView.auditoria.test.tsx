import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  auditoriaDevolucaoInicial,
  type AuditoriaDevolucao,
} from '@delfrance/schemas';
import type { AuditoriaDaDevolucao } from '@delfrance/data/pedido';
import { MantineTestProvider } from '@/lib/testing/mantine';

/**
 * The post-commit half of "Auditar devolução no marketplace" in the create
 * page: after the devolução commits, the channel route is called (mocked
 * client), the verdict dialog opens, and only then does the flow continue to the
 * NF-e prompt / the next devolução. The form, the data layer and every other
 * dialog are stubs — what is under test is the ORDER and the best-effort rule.
 */

const h = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  notify: vi.fn(),
  promptEmitir: vi.fn(),
  seed: vi.fn(),
  criarIntegral: vi.fn(),
  incidenteIntegral: vi.fn(),
  prepare: vi.fn(),
  criarTroca: vi.fn(),
  mlAuditoria: vi.fn(),
  spAuditoria: vi.fn(),
  ordem: [] as string[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.replace }),
  useSearchParams: () => h.params,
}));
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/pedidos/clientPort', () => ({ createClientPedidoPort: () => ({}) }));
vi.mock('@/lib/pedidos/createPedido', () => ({
  createPedidoWithNumero: vi.fn(),
  resolveOperacaoNome: vi.fn(async () => 'Venda'),
}));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('@/lib/data/useIntegracoes', () => ({
  useIntegracoes: () => ({ status: 'success', rows: [] }),
}));
vi.mock('@/components/pickers/OperacaoPicker', () => ({
  useOperacoesPedido: () => ({ isPending: false, data: [] }),
}));
vi.mock('./novoPedidoDefaults', () => ({ novoPedidoDefaults: () => ({}) }));
vi.mock('./useEmitirEntradaPrompt', () => ({
  useEmitirEntradaPrompt: () => ({ promptEmitirEntrada: h.promptEmitir, element: null }),
}));
vi.mock('./usePedidoEnderecoCopyPreparation', () => ({
  usePedidoEnderecoCopyPreparation: () => ({ prepareSubmit: vi.fn(), element: null }),
}));
vi.mock('./devolucaoSaveFlow', () => ({
  podeEmitirDevolucao: () => false,
  runDevolucaoDialogs: async () => ({ prosseguir: true, criarDevolucao: true, emitirNfe: false }),
}));
vi.mock('./trocaIncidentesBestEffort', () => ({
  registrarIncidentesDeTrocaBestEffort: vi.fn(async () => {}),
}));
vi.mock('./emitirNFeComNotificacao', () => ({ emitirNFeComNotificacao: vi.fn() }));
vi.mock('./PedidoForm', () => ({
  PedidoForm: (p: {
    defaultValues?: Record<string, unknown>;
    onSubmit: (v: unknown, d: unknown, o: unknown) => Promise<unknown>;
  }) => (
    <button
      type="button"
      onClick={() =>
        void p.onSubmit(
          p.defaultValues ?? { ehSaida: true },
          {},
          {
            continueEditing: false,
            incidenteSaved: false,
            preparation: { enderecoCopyPlan: null },
          },
        )
      }
    >
      Criar
    </button>
  ),
}));
vi.mock('@delfrance/data/pedido', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/data/pedido')>();
  return {
    ...actual,
    buildDevolucaoIntegralSeed: h.seed,
    criarEntradaDevolucaoIntegral: h.criarIntegral,
    registrarIncidenteDeDevolucaoIntegral: h.incidenteIntegral,
    prepareDevolucaoSave: h.prepare,
    criarSaidaComDevolucao: h.criarTroca,
  };
});
vi.mock('@/lib/mercado-livre/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/mercado-livre/client')>();
  return {
    ...actual,
    useMercadoLivreClient: () => ({
      auditoriaDevolucao: h.mlAuditoria,
      cienteAuditoriaDevolucao: vi.fn(),
    }),
  };
});
vi.mock('@/lib/shopee/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/shopee/client')>();
  return {
    ...actual,
    useShopeeClient: () => ({
      auditoriaDevolucao: h.spAuditoria,
      cienteAuditoriaDevolucao: vi.fn(),
    }),
  };
});
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));

const { NovoPedidoView } = await import('./NovoPedidoView');
const { MercadoLivreClientNetworkError } = await import('@/lib/mercado-livre/client');
const { AVISO_AUDITORIA_AGENDADA, AVISO_AUDITORIA_AMAZON } =
  await import('./AuditoriaDevolucaoDialog');

/** Mock ids only — no real store data. */
const ORIGEM = 'pedido-origem-1';
const ENTRADA = 'entrada-nova-1';

function bloco(canal: AuditoriaDevolucao['canal']): AuditoriaDevolucao {
  return auditoriaDevolucaoInicial({
    canal,
    entradaId: ENTRADA,
    integracaoId: 'conta-1',
    criadaEmUs: 1_800_000_000_000_000,
  });
}

const AGENDADA_ML: AuditoriaDaDevolucao = {
  situacao: 'agendada',
  canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
  integracaoId: 'conta-1',
  pedidoOrigemId: ORIGEM,
  entradaId: ENTRADA,
  devolucoesDaVenda: 1,
};
const IDS = { integracaoId: 'conta-1', pedidoOrigemId: ORIGEM, entradaId: ENTRADA };

function renderView(direcao: 'entrada' | 'saida') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <NovoPedidoView direcao={direcao} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  for (const fn of [
    h.replace,
    h.notify,
    h.promptEmitir,
    h.seed,
    h.criarIntegral,
    h.incidenteIntegral,
    h.prepare,
    h.criarTroca,
    h.mlAuditoria,
    h.spAuditoria,
  ]) {
    fn.mockReset();
  }
  h.ordem.length = 0;
  h.promptEmitir.mockImplementation(async () => {
    h.ordem.push('prompt-nfe');
  });
  h.incidenteIntegral.mockResolvedValue(undefined);
});

describe('NovoPedidoView — integral devolução (?devolucaoDe=)', () => {
  function integral(auditoria: AuditoriaDaDevolucao) {
    h.params = new URLSearchParams({ devolucaoDe: ORIGEM });
    h.seed.mockResolvedValue({
      values: { ehSaida: false, estado: 'iniciado', itens: {} },
      operacao: {
        outerRef: null,
        id: 'op',
        nome: 'Dev',
        fiscalCapable: true,
        auditarMarketplace: true,
      },
      originNumero: 'VEN-000001',
      originBaseline: {},
    });
    h.criarIntegral.mockImplementation(async () => {
      h.ordem.push('commit');
      return {
        entradaId: ENTRADA,
        numero: 'DEV-000001',
        operacao: {
          outerRef: null,
          id: 'op',
          nome: 'Dev',
          fiscalCapable: true,
          auditarMarketplace: true,
        },
        auditoria,
      };
    });
    renderView('entrada');
  }

  it('after the commit, calls the channel route and opens the verdict BEFORE the NF-e prompt', async () => {
    h.mlAuditoria.mockImplementation(async () => {
      h.ordem.push('auditoria');
      return { auditoria: bloco(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre) };
    });
    integral(AGENDADA_ML);
    fireEvent.click(await screen.findByRole('button', { name: 'Criar' }));

    await screen.findByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/);
    expect(h.mlAuditoria).toHaveBeenCalledWith(IDS);
    expect(h.spAuditoria).not.toHaveBeenCalled();
    // The flow waits on the dialog.
    expect(h.promptEmitir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(h.promptEmitir).toHaveBeenCalled());
    expect(h.ordem).toEqual(['commit', 'auditoria', 'prompt-nfe']);
    await waitFor(() =>
      expect(h.replace).toHaveBeenCalledWith(`/pedidos/entradas/${ENTRADA}/editar`),
    );
  });

  it('a failed call never blocks the flow: "Auditoria agendada", then the NF-e prompt', async () => {
    h.mlAuditoria.mockRejectedValue(new MercadoLivreClientNetworkError('sem rede'));
    integral(AGENDADA_ML);
    fireEvent.click(await screen.findByRole('button', { name: 'Criar' }));

    await waitFor(() => expect(h.promptEmitir).toHaveBeenCalled());
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: AVISO_AUDITORIA_AGENDADA }),
    );
    expect(h.replace).toHaveBeenCalled();
  });

  it('an Amazon origin under an audited operação: the notice, no call', async () => {
    integral({ situacao: 'amazonIndisponivel' });
    fireEvent.click(await screen.findByRole('button', { name: 'Criar' }));

    await waitFor(() => expect(h.promptEmitir).toHaveBeenCalled());
    expect(h.mlAuditoria).not.toHaveBeenCalled();
    expect(h.spAuditoria).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: AVISO_AUDITORIA_AMAZON }),
    );
  });

  it('nothing to audit (switch off): no call, no dialog', async () => {
    integral(null);
    fireEvent.click(await screen.findByRole('button', { name: 'Criar' }));

    await waitFor(() => expect(h.promptEmitir).toHaveBeenCalled());
    expect(h.mlAuditoria).not.toHaveBeenCalled();
    expect(screen.queryByText('Auditoria da devolução no marketplace')).toBeNull();
  });
});

describe('NovoPedidoView — troca with returned items', () => {
  it('audits each linked devolução in turn, by its own canal', async () => {
    h.params = new URLSearchParams();
    h.prepare.mockResolvedValue({
      originIds: [ORIGEM, 'pedido-origem-2'],
      originBaselines: new Map(),
      temOutraDevolucao: false,
      entradas: [{}, {}, {}],
      notasDeOrigem: new Map(),
    });
    h.criarTroca.mockResolvedValue({
      saidaId: 'saida-1',
      saidaNumero: 'VEN-000010',
      devolucoes: [
        { id: ENTRADA, numero: 'DEV-000011', auditoria: AGENDADA_ML },
        {
          id: 'entrada-nova-2',
          numero: 'DEV-000012',
          auditoria: {
            situacao: 'agendada',
            canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
            integracaoId: 'conta-2',
            pedidoOrigemId: 'pedido-origem-2',
            entradaId: 'entrada-nova-2',
            devolucoesDaVenda: 1,
          },
        },
        { id: 'entrada-avulsa', numero: 'DEV-000013', auditoria: null },
      ],
    });
    h.mlAuditoria.mockResolvedValue({ auditoria: bloco(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre) });
    h.spAuditoria.mockResolvedValue({ auditoria: bloco(CANAL_AUDITORIA_DEVOLUCAO.shopee) });
    renderView('saida');

    fireEvent.click(await screen.findByRole('button', { name: 'Criar' }));
    await screen.findByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/);
    expect(h.mlAuditoria).toHaveBeenCalledWith(IDS);
    // One dialog at a time: the second audit waits for the first to close.
    expect(h.spAuditoria).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await waitFor(() =>
      expect(h.spAuditoria).toHaveBeenCalledWith({
        integracaoId: 'conta-2',
        pedidoOrigemId: 'pedido-origem-2',
        entradaId: 'entrada-nova-2',
      }),
    );
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Fechar' }));
    });
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/pedidos/saida-1/editar'));
    expect(h.mlAuditoria).toHaveBeenCalledTimes(1);
    expect(h.spAuditoria).toHaveBeenCalledTimes(1);
  });
});
