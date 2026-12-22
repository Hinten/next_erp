import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  CHAVE_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO_LABELS,
  VEREDITO_TARIFAS_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO_LABELS,
  incidenteAuditoriaDevolucaoInicial,
  type AuditoriaDevolucao,
  type VereditoReputacaoDevolucao,
  type VereditoTarifasDevolucao,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  conferir: vi.fn(),
  ciente: vi.fn(),
  notify: vi.fn(),
  podeAgir: { value: true },
  devolucoes: new Map<string, number>(),
  entrada: { value: {} as { data?: unknown; error?: Error } },
  docRef: vi.fn((_db: unknown, _params: unknown, id: string) => ({ id })),
}));

vi.mock('@delfrance/data/hooks', () => ({ useDocSnapshot: () => h.entrada.value }));
vi.mock('@/lib/data/pedidoCollection', () => ({ pedidoCollection: { docRef: h.docRef } }));
vi.mock('@/lib/firebase/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/firebase/client')>()),
  getFirebaseFirestore: () => ({}),
}));

vi.mock('@/lib/devolucao/auditoriaMarketplace', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/devolucao/auditoriaMarketplace')>();
  return {
    ...actual,
    useAuditoriaMarketplace: () => ({ conferir: h.conferir, ciente: h.ciente }),
  };
});
vi.mock('@/lib/auth', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth')>();
  return { ...actual, usePermission: () => ({ allowed: h.podeAgir.value, loading: false }) };
});
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));

const { AuditoriaDevolucaoPanel } = await import('./AuditoriaDevolucaoPanel');
const { ShopeeClientNetworkError } = await import('@/lib/shopee/client');

/** Mock ids only — no real store data. */
const AGORA = 1_800_000_000_000_000;
const ORIGEM = 'pedido-origem-1';

function incidente(over: Partial<AuditoriaDevolucao> = {}): Record<string, unknown> {
  const base = incidenteAuditoriaDevolucaoInicial({
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    entradaId: 'entrada-1',
    integracaoId: 'conta-shopee-1',
    agoraUs: AGORA,
  });
  return {
    ...base,
    [CHAVE_AUDITORIA_DEVOLUCAO]: {
      ...(base[CHAVE_AUDITORIA_DEVOLUCAO] as AuditoriaDevolucao),
      ...over,
    },
  };
}

function renderPanel(inc: Record<string, unknown>) {
  return render(
    <MantineTestProvider>
      <AuditoriaDevolucaoPanel
        pedidoId={ORIGEM}
        incidente={inc}
        compararCom={(entradaId) => ({
          devolucoes: h.devolucoes.get(entradaId) ?? 1,
          auditorias: [],
        })}
      />
    </MantineTestProvider>,
  );
}

const ALVO = {
  canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
  integracaoId: 'conta-shopee-1',
  pedidoOrigemId: ORIGEM,
  entradaId: 'entrada-1',
};

beforeEach(() => {
  h.conferir.mockReset();
  h.ciente.mockReset();
  h.notify.mockReset();
  h.podeAgir.value = true;
  h.entrada.value = {};
  h.devolucoes.clear();
});

describe('AuditoriaDevolucaoPanel', () => {
  it('names the items of the audited devolução, read by its id', () => {
    h.entrada.value = {
      data: {
        id: 'entrada-1',
        data: { itens: { p1: [{ nomeDeVenda: 'Camiseta', sku: 'CAM-1', quantidade: 1 }] } },
      },
    };
    renderPanel(incidente());
    expect(h.docRef).toHaveBeenCalledWith(expect.anything(), {}, 'entrada-1');
    expect(screen.getByText('1× Camiseta (SKU CAM-1)')).toBeTruthy();
  });

  it.each([
    ['the devolução cannot be read', { error: new Error('permission-denied') }],
    ['it no longer exists', { data: null }],
  ])('%s: the verdict still shows', (_nome, estado) => {
    h.entrada.value = estado;
    renderPanel(incidente({ conferidoEmUs: AGORA }));
    expect(screen.getByTestId('auditoria-tarifas')).toBeTruthy();
    expect(screen.queryByText(/Itens da devolução/)).toBeNull();
  });

  it.each([
    ['its own devolução', 'entrada-1', 1],
    ['another one', 'entrada-2', 0],
  ])('warns that amounts repeat only when %s has company', (_nome, entradaId, avisos) => {
    h.devolucoes.set(entradaId, 2);
    renderPanel(
      incidente({
        conferidoEmUs: AGORA,
        reputacao: {
          veredito: VEREDITO_REPUTACAO_DEVOLUCAO.afetada,
          motivo: null,
          previa: null,
        } as unknown as AuditoriaDevolucao['reputacao'],
      }),
    );
    expect(screen.queryAllByText('Valores da venda inteira')).toHaveLength(avisos);
  });

  it('shows the stored verdict, the last and the next check, and a link to the entrada', () => {
    renderPanel(incidente({ conferidoEmUs: AGORA, proximaConferenciaEm: AGORA + 86_400_000_000 }));
    expect(screen.getByText(/Última conferência:/).textContent).not.toContain('—');
    expect(
      screen.getByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir devolução' }).getAttribute('href')).toBe(
      '/pedidos/entradas/entrada-1/editar',
    );
  });

  it('a pending audit whose last check failed says so, and that the verdict shown is older', () => {
    renderPanel(
      incidente({
        conferidoEmUs: AGORA,
        motivoIndisponivel: MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada,
      }),
    );
    expect(screen.getByText('Última consulta falhou')).toBeTruthy();
    expect(screen.getByText(/A conta do marketplace está desconectada/)).toBeTruthy();
    expect(screen.queryByText('Auditoria indisponível')).toBeNull();
  });

  it('a never-checked stub says so (no fabricated dates)', () => {
    renderPanel(incidente({ proximaConferenciaEm: null }));
    expect(screen.getByText(/Última conferência:/).textContent).toContain('—');
    expect(screen.getByText('O sistema vai reconferir automaticamente.')).toBeTruthy();
  });

  it.each([
    [VEREDITO_TARIFAS_DEVOLUCAO.cobradas, VEREDITO_REPUTACAO_DEVOLUCAO.afetada],
    [VEREDITO_TARIFAS_DEVOLUCAO.nenhuma, VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada],
    [VEREDITO_TARIFAS_DEVOLUCAO.pendente, VEREDITO_REPUTACAO_DEVOLUCAO.emRisco],
    [VEREDITO_TARIFAS_DEVOLUCAO.desconhecido, VEREDITO_REPUTACAO_DEVOLUCAO.pendente],
    [VEREDITO_TARIFAS_DEVOLUCAO.desconhecido, VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido],
  ] as const)(
    'renders tarifas %s / reputação %s',
    (tarifas: VereditoTarifasDevolucao, reputacao: VereditoReputacaoDevolucao) => {
      renderPanel(
        incidente({
          status: STATUS_AUDITORIA_DEVOLUCAO.concluida,
          tarifas: {
            veredito: tarifas,
            totalCentavos: 0,
            itens: [],
            estornadas: [],
            motivo: null,
          },
          reputacao: { veredito: reputacao, prazoUs: null, detalhes: [], motivo: null },
        }),
      );
      expect(
        within(screen.getByTestId('auditoria-tarifas')).getByText(
          VEREDITO_TARIFAS_DEVOLUCAO_LABELS[tarifas],
        ),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId('auditoria-reputacao')).getByText(
          VEREDITO_REPUTACAO_DEVOLUCAO_LABELS[reputacao],
        ),
      ).toBeTruthy();
    },
  );

  it('a verdict a newer backend added reads as "não foi possível verificar", not a crash', () => {
    const inc = incidente();
    const bloco = inc[CHAVE_AUDITORIA_DEVOLUCAO] as AuditoriaDevolucao;
    renderPanel({
      ...inc,
      [CHAVE_AUDITORIA_DEVOLUCAO]: {
        ...bloco,
        tarifas: { ...bloco.tarifas, veredito: 'vereditoFuturo' },
      },
    });
    expect(
      within(screen.getByTestId('auditoria-tarifas')).getByText(
        VEREDITO_TARIFAS_DEVOLUCAO_LABELS.desconhecido,
      ),
    ).toBeTruthy();
  });

  it('an unreadable block shows an alert instead of the panel', () => {
    renderPanel({ ...incidente(), [CHAVE_AUDITORIA_DEVOLUCAO]: { status: 'pendente' } });
    expect(screen.getByText(/não puderam ser lidos/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Reconferir/ })).toBeNull();
  });

  it('"Reconferir" runs one check on the channel, addressed to THIS origin pedido', async () => {
    h.conferir.mockResolvedValue(undefined);
    renderPanel(incidente());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Reconferir/ }));
    });
    expect(h.conferir).toHaveBeenCalledWith(ALVO);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('"Ciente" records the acknowledgement; once recorded it becomes a badge', async () => {
    h.ciente.mockResolvedValue(undefined);
    const { unmount } = renderPanel(incidente());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Ciente/ }));
    });
    expect(h.ciente).toHaveBeenCalledWith(ALVO);
    unmount();

    renderPanel(incidente({ cienteEm: AGORA }));
    expect(screen.queryByRole('button', { name: /^Ciente$/ })).toBeNull();
    expect(screen.getByText(/Ciente em/)).toBeTruthy();
  });

  it('a channel failure is a notification, never an unhandled rejection', async () => {
    h.conferir.mockRejectedValue(new ShopeeClientNetworkError('sem rede'));
    renderPanel(incidente());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Reconferir/ }));
    });
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Não foi possível reconferir agora', message: 'sem rede' }),
    );
  });

  it('without pedido write permission, both buttons are disabled', () => {
    h.podeAgir.value = false;
    renderPanel(incidente());
    expect((screen.getByRole('button', { name: /Reconferir/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('button', { name: /Ciente/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
