import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  PAGADOR_FRETE_DEVOLUCAO,
  SITUACAO_PREVIA_REPUTACAO,
  SITUACAO_PREVIA_TARIFAS,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO_LABELS,
  VEREDITO_TARIFAS_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO_LABELS,
  auditoriaDevolucaoInicial,
  type AuditoriaDevolucao,
  type PreviaTarifasAuditoria,
  type VereditoReputacaoDevolucao,
  type VereditoTarifasDevolucao,
} from '@delfrance/schemas';
import type { AuditoriaDaDevolucao } from '@delfrance/data/pedido';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  conferir: vi.fn(),
  ciente: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@/lib/devolucao/auditoriaMarketplace', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/devolucao/auditoriaMarketplace')>();
  return {
    ...actual,
    useAuditoriaMarketplace: () => ({ conferir: h.conferir, ciente: h.ciente }),
  };
});
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));

const {
  AVISO_AUDITORIA_AGENDADA,
  AVISO_AUDITORIA_AMAZON,
  AVISO_AUDITORIA_NAO_FEITA,
  AuditoriaDevolucaoDialog,
  useAuditoriaDevolucaoPrompt,
} = await import('./AuditoriaDevolucaoDialog');
const { MercadoLivreClientHttpError } = await import('@/lib/mercado-livre/client');

/** Mock ids and amounts only — no real store data. */
const AGORA = 1_800_000_000_000_000;
function bloco(over: Partial<AuditoriaDevolucao> = {}): AuditoriaDevolucao {
  return {
    ...auditoriaDevolucaoInicial({
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      entradaId: 'entrada-1',
      integracaoId: 'conta-1',
      criadaEmUs: AGORA,
    }),
    ...over,
  };
}

function concluida(over: Partial<AuditoriaDevolucao> = {}): AuditoriaDevolucao {
  return bloco({
    status: STATUS_AUDITORIA_DEVOLUCAO.concluida,
    conferidoEmUs: AGORA,
    proximaConferenciaEm: null,
    tarifas: { ...bloco().tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma },
    reputacao: { ...bloco().reputacao, veredito: VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada },
    ...over,
  });
}

function renderDialog(auditoria: AuditoriaDevolucao) {
  return render(
    <MantineTestProvider>
      <AuditoriaDevolucaoDialog opened carregando={false} auditoria={auditoria} onClose={vi.fn()} />
    </MantineTestProvider>,
  );
}

beforeEach(() => {
  h.conferir.mockReset();
  h.ciente.mockReset();
  h.notify.mockReset();
});

describe('AuditoriaDevolucaoDialog — the Tarifas card, per verdict', () => {
  it('cobradas: the total and each item with the provider’s raw label, from centavos', () => {
    renderDialog(
      concluida({
        tarifas: {
          veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas,
          totalCentavos: 2350,
          itens: [
            {
              codigo: 'return_shipping',
              descricao: 'Tarifa de envio da devolução',
              valorCentavos: 1850,
              fonte: 'billing',
            },
            { codigo: 'RETURN_HANDLING_FEE', descricao: null, valorCentavos: 500, fonte: 'escrow' },
          ],
          estornadas: [
            {
              codigo: 'sale_fee',
              descricao: 'Tarifa de venda',
              valorCentavos: 1299,
              fonte: 'billing',
            },
          ],
          motivo: null,
        },
      }),
    );
    const card = within(screen.getByTestId('auditoria-tarifas'));
    expect(card.getByText(VEREDITO_TARIFAS_DEVOLUCAO_LABELS.cobradas)).toBeTruthy();
    expect(card.getByText(/R\$\s*23,50/)).toBeTruthy();
    expect(card.getByText('Tarifa de envio da devolução')).toBeTruthy();
    expect(card.getByText(/R\$\s*18,50/)).toBeTruthy();
    // No provider label ⇒ its token, never a blank row.
    expect(card.getByText('RETURN_HANDLING_FEE')).toBeTruthy();
    expect(card.getByText('Tarifas estornadas')).toBeTruthy();
    expect(card.getByText(/R\$\s*12,99/)).toBeTruthy();
  });

  it.each([
    [VEREDITO_TARIFAS_DEVOLUCAO.nenhuma, null, null],
    [VEREDITO_TARIFAS_DEVOLUCAO.pendente, null, /ainda não fechou as tarifas/],
    [
      VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento,
      /permissão “Faturamento”/,
    ],
  ] as const)('%s', (veredito: VereditoTarifasDevolucao, motivo, nota) => {
    renderDialog(concluida({ tarifas: { ...bloco().tarifas, veredito, motivo } }));
    const card = within(screen.getByTestId('auditoria-tarifas'));
    expect(card.getByText(VEREDITO_TARIFAS_DEVOLUCAO_LABELS[veredito])).toBeTruthy();
    expect(card.queryByText(/Total cobrado/)).toBeNull();
    if (nota) expect(card.getByText(nota)).toBeTruthy();
  });

  it('desconhecido is never worded as "nenhuma"', () => {
    renderDialog(
      concluida({
        tarifas: {
          ...bloco().tarifas,
          veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
          motivo: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
        },
      }),
    );
    const card = within(screen.getByTestId('auditoria-tarifas'));
    expect(card.queryByText(VEREDITO_TARIFAS_DEVOLUCAO_LABELS.nenhuma)).toBeNull();
    expect(card.getByText(/respondeu com erro/)).toBeTruthy();
  });
});

describe('AuditoriaDevolucaoDialog — the Reputação card, per verdict', () => {
  it('emRisco shows the provider deadline', () => {
    renderDialog(
      bloco({
        reputacao: {
          veredito: VEREDITO_REPUTACAO_DEVOLUCAO.emRisco,
          prazoUs: AGORA + 2 * 86_400_000_000,
          detalhes: [{ codigo: 'has_incentive', valorBruto: 'true' }],
          motivo: null,
        },
      }),
    );
    const card = within(screen.getByTestId('auditoria-reputacao'));
    expect(card.getByText(VEREDITO_REPUTACAO_DEVOLUCAO_LABELS.emRisco)).toBeTruthy();
    expect(card.getByText(/Prazo para agir no marketplace/)).toBeTruthy();
    expect(card.getByText('has_incentive: true')).toBeTruthy();
  });

  it.each([
    [VEREDITO_REPUTACAO_DEVOLUCAO.afetada, null, null],
    [VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada, null, null],
    [VEREDITO_REPUTACAO_DEVOLUCAO.pendente, null, /ainda não decidiu/],
    [
      VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
      /métricas da loja/,
    ],
  ] as const)('%s', (veredito: VereditoReputacaoDevolucao, motivo, nota) => {
    renderDialog(concluida({ reputacao: { ...bloco().reputacao, veredito, motivo } }));
    const card = within(screen.getByTestId('auditoria-reputacao'));
    expect(card.getByText(VEREDITO_REPUTACAO_DEVOLUCAO_LABELS[veredito])).toBeTruthy();
    if (nota) expect(card.getByText(nota)).toBeTruthy();
  });
});

describe('AuditoriaDevolucaoDialog — what a pending half already shows ("Até agora")', () => {
  const previa = (over: Partial<PreviaTarifasAuditoria> = {}): PreviaTarifasAuditoria => ({
    situacao: SITUACAO_PREVIA_TARIFAS.semCobranca,
    lidaEmUs: AGORA,
    cobradoCentavos: 0,
    retidoCentavos: 0,
    statusDevolucao: null,
    pagadorFrete: null,
    reembolsoDebitado: null,
    repasseCentavos: null,
    ...over,
  });
  const comPrevia = (over: Partial<PreviaTarifasAuditoria> = {}, bl = {}) => {
    renderDialog(
      bloco({
        canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
        tarifas: { ...bloco().tarifas, previa: previa(over) },
        ...bl,
      }),
    );
    return within(screen.getByTestId('auditoria-tarifas'));
  };

  it.each([
    [{ situacao: SITUACAO_PREVIA_TARIFAS.cobrando, cobradoCentavos: 900 }, /Já cobrou R\$\s*9,00/],
    [
      { situacao: SITUACAO_PREVIA_TARIFAS.retendo, retidoCentavos: 175 },
      /A Shopee está retendo R\$\s*1,75 desta venda/,
    ],
    [
      { situacao: SITUACAO_PREVIA_TARIFAS.aguardandoCobranca },
      /frete da devolução é do vendedor; a cobrança ainda não apareceu/,
    ],
    [{ situacao: SITUACAO_PREVIA_TARIFAS.semCobranca }, /Nenhuma cobrança da devolução lançada/],
    [{ situacao: SITUACAO_PREVIA_TARIFAS.desconhecido }, /Ainda não dá para saber/],
  ] as const)('%o', (over, frase) => {
    const card = comPrevia(over);
    expect(card.getByText('Até agora')).toBeTruthy();
    expect(card.getByText(frase)).toBeTruthy();
    // The verdict itself stays pending.
    expect(card.getByText(VEREDITO_TARIFAS_DEVOLUCAO_LABELS.pendente)).toBeTruthy();
  });

  it('shows the facts that came, signed, and omits the ones that did not', () => {
    const card = comPrevia({
      statusDevolucao: 'PROCESSING',
      pagadorFrete: PAGADOR_FRETE_DEVOLUCAO.marketplace,
      repasseCentavos: -175,
    });
    expect(card.getByText('Status da devolução: em processamento')).toBeTruthy();
    expect(card.getByText('Frete da devolução por conta de: Shopee')).toBeTruthy();
    expect(card.getByText(/Repasse atual da venda: -\s*R\$\s*1,75/)).toBeTruthy();
    expect(card.queryByText(/Reembolso do comprador/)).toBeNull();
  });

  it('an expired audit no longer says "Até agora"', () => {
    const card = comPrevia({}, { status: STATUS_AUDITORIA_DEVOLUCAO.expirada });
    expect(card.getByText('Última leitura')).toBeTruthy();
    expect(card.queryByText('Até agora')).toBeNull();
  });

  it('a final verdict shows no leftover previa', () => {
    renderDialog(
      concluida({
        tarifas: {
          ...bloco().tarifas,
          veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma,
          previa: previa(),
        },
      }),
    );
    expect(screen.queryByText('Até agora')).toBeNull();
  });

  it('reputação: "não aparece" keeps saying the order may still enter', () => {
    renderDialog(
      bloco({
        reputacao: {
          ...bloco().reputacao,
          detalhes: [{ codigo: 'nao-listado-no-periodo', valorBruto: null }],
          previa: { situacao: SITUACAO_PREVIA_REPUTACAO.naoListada, lidaEmUs: AGORA },
        },
      }),
    );
    const card = within(screen.getByTestId('auditoria-reputacao'));
    expect(card.getByText(/não aparece nas métricas .* ainda pode entrar/)).toBeTruthy();
    expect(card.queryByText('nao-listado-no-periodo')).toBeNull();
    expect(card.queryByText(VEREDITO_REPUTACAO_DEVOLUCAO_LABELS.naoAfetada)).toBeNull();
  });
});

describe('AuditoriaDevolucaoDialog — the audit as a whole', () => {
  it('pendente says the system re-checks on its own', () => {
    renderDialog(bloco());
    expect(
      screen.getByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/),
    ).toBeTruthy();
  });

  it('an expired audit whose last read failed promises no retry', () => {
    renderDialog(
      bloco({
        status: STATUS_AUDITORIA_DEVOLUCAO.expirada,
        motivoIndisponivel: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
      }),
    );
    expect(screen.getByText('Última consulta falhou')).toBeTruthy();
    expect(screen.getByText(/continua como na consulta anterior/)).toBeTruthy();
    expect(screen.queryByText(/tentar de novo/)).toBeNull();
  });

  it('a FIRST check that failed points at no earlier one', () => {
    const veredito = 'desconhecido' as const;
    renderDialog(
      bloco({
        motivoIndisponivel: MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada,
        tarifas: { ...bloco().tarifas, veredito },
        reputacao: { ...bloco().reputacao, veredito },
      }),
    );
    expect(screen.getByText('Última consulta falhou')).toBeTruthy();
    expect(screen.queryByText(/consulta anterior/)).toBeNull();
  });

  it('concluida does not promise a re-check', () => {
    renderDialog(concluida());
    expect(screen.queryByText(/reconferir|Próxima conferência/)).toBeNull();
  });

  it('indisponivel shows the reason', () => {
    renderDialog(
      bloco({
        status: STATUS_AUDITORIA_DEVOLUCAO.indisponivel,
        motivoIndisponivel: MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada,
      }),
    );
    expect(screen.getByText('Auditoria indisponível')).toBeTruthy();
    expect(screen.getByText(/conta do marketplace está desconectada/)).toBeTruthy();
  });
});

describe('useAuditoriaDevolucaoPrompt', () => {
  const AGENDADA: AuditoriaDaDevolucao = {
    situacao: 'agendada',
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    integracaoId: 'conta-1',
    pedidoOrigemId: 'pedido-origem-1',
    entradaId: 'entrada-1',
  };

  let pendente: Promise<void> | null = null;
  function Harness({
    alvo,
    devolucaoExistente,
  }: {
    alvo: AuditoriaDaDevolucao;
    devolucaoExistente?: boolean;
  }) {
    const { mostrarAuditoria, element } = useAuditoriaDevolucaoPrompt();
    return (
      <MantineTestProvider>
        {element}
        <button
          type="button"
          onClick={() => (pendente = mostrarAuditoria(alvo, { devolucaoExistente }))}
        >
          iniciar
        </button>
      </MantineTestProvider>
    );
  }

  beforeEach(() => {
    pendente = null;
  });

  it('agendada: calls the channel route, shows the verdict, and resolves only on close', async () => {
    h.conferir.mockResolvedValue(bloco({ canal: CANAL_AUDITORIA_DEVOLUCAO.shopee }));
    render(<Harness alvo={AGENDADA} />);
    fireEvent.click(screen.getByText('iniciar'));
    expect(h.conferir).toHaveBeenCalledWith(AGENDADA);
    await screen.findByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/);

    let resolvido = false;
    void pendente!.then(() => (resolvido = true));
    await act(async () => {});
    expect(resolvido).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await act(async () => {
      await pendente;
    });
    expect(resolvido).toBe(true);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('a channel failure closes the dialog and says the audit is scheduled', async () => {
    h.conferir.mockRejectedValue(new MercadoLivreClientHttpError('backend fora', 503, null));
    render(<Harness alvo={AGENDADA} />);
    fireEvent.click(screen.getByText('iniciar'));
    await act(async () => {
      await pendente;
    });
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: AVISO_AUDITORIA_AGENDADA, message: 'backend fora' }),
    );
    expect(screen.queryByText('Consultando o marketplace…')).toBeNull();
  });

  it('an existing devolução: a failure never claims the audit is scheduled', async () => {
    h.conferir.mockRejectedValue(
      new MercadoLivreClientHttpError(MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado, 422, null),
    );
    render(<Harness alvo={AGENDADA} devolucaoExistente />);
    fireEvent.click(screen.getByText('iniciar'));
    await act(async () => {
      await pendente;
    });
    expect(h.notify.mock.calls).toEqual([
      [
        expect.objectContaining({
          title: AVISO_AUDITORIA_NAO_FEITA,
          message: 'O pedido de origem não foi importado por esta conta do marketplace.',
        }),
      ],
    ]);
  });

  it('an unexpected error is rethrown to the caller, never swallowed', async () => {
    h.conferir.mockRejectedValue(new TypeError('bug'));
    render(<Harness alvo={AGENDADA} />);
    fireEvent.click(screen.getByText('iniciar'));
    await act(async () => {
      await expect(pendente).rejects.toBeInstanceOf(TypeError);
    });
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('"Continuar sem esperar" lets the flow go on while the check still runs', async () => {
    h.conferir.mockReturnValue(new Promise(() => {}));
    render(<Harness alvo={AGENDADA} />);
    fireEvent.click(screen.getByText('iniciar'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continuar sem esperar' }));
    await act(async () => {
      await pendente;
    });
    await waitFor(() => expect(screen.queryByText('Consultando o marketplace…')).toBeNull());
  });

  it('Amazon: the notice, and no call', async () => {
    render(<Harness alvo={{ situacao: 'amazonIndisponivel' }} />);
    fireEvent.click(screen.getByText('iniciar'));
    await act(async () => {
      await pendente;
    });
    expect(h.conferir).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: AVISO_AUDITORIA_AMAZON }),
    );
  });

  it('nothing to audit: no call, no notice', async () => {
    render(<Harness alvo={null} />);
    fireEvent.click(screen.getByText('iniciar'));
    await act(async () => {
      await pendente;
    });
    expect(h.conferir).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });
});
