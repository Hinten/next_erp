import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  auditoriaDevolucaoInicial,
  type AuditoriaDevolucao,
  type ConsultaDevolucao,
  type LinhaDevolvida,
  type Pedido,
} from '@delfrance/schemas';
import type {
  AlvoConsultaDevolucao,
  AuditoriasLocalizadas,
  ParAuditoria,
  RecusaAuditoria,
} from '@delfrance/data/pedido';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  concedidas: { value: 0n },
  localizar: vi.fn(),
  conferir: vi.fn(),
  consultar: vi.fn(),
  erro: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@delfrance/data/pedido', () => ({ localizarAuditoriasDevolucao: h.localizar }));
vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: (exigidas: bigint) => ({
    allowed: (h.concedidas.value & exigidas) === exigidas,
    loading: false,
  }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/pedidos/clientPort', () => ({ createClientPedidoPort: () => ({}) }));
vi.mock('@/lib/notifications/showErrorNotification', () => ({ showErrorNotification: h.erro }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));
vi.mock('@/lib/devolucao/auditoriaMarketplace', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/devolucao/auditoriaMarketplace')>()),
  useAuditoriaMarketplace: () => ({
    conferir: h.conferir,
    ciente: vi.fn(),
    consultar: h.consultar,
  }),
}));

const { useAuditarDevolucaoAction } = await import('./useAuditarDevolucaoAction');
const { mensagemDaRecusa } = await import('./AuditoriasDevolucaoDialog');
const { MercadoLivreClientHttpError } = await import('@/lib/mercado-livre/client');
const { AuditarDevolucaoButton } = await import('./AuditarDevolucaoButton');

const TODAS = PERM.pedido.read | PERM.pedido.write | PERM.integracao.read | PERM.fiscal.read;

/** Mock ids only — no real store data. */
function item(nome: string | null, sku: string | null, quantidade = 1): LinhaDevolvida {
  return { ensureUniqueId: null, mktplaceId: null, produtoUid: null, nome, sku, quantidade };
}
function candidata(n: number, over: Partial<ParAuditoria> = {}, devolucoesDaVenda = 1) {
  return {
    entradaId: `dev-${n}`,
    pedidoOrigemId: 'venda-1',
    entradaNumero: `DEV-${n}`,
    origemNumero: 'VENDA-1',
    itens: [item(`Produto ${String(n)}`, null)],
    ...over,
    alvo: {
      devolucoesDaVenda,
      situacao: 'agendada' as const,
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      integracaoId: 'conta-1',
      pedidoOrigemId: 'venda-1',
      entradaId: `dev-${n}`,
    },
  };
}
function recusada(n: number, recusa: RecusaAuditoria) {
  const { alvo: _alvo, ...par } = candidata(n);
  return { ...par, recusa };
}
function localizadas(over: Partial<AuditoriasLocalizadas>): AuditoriasLocalizadas {
  return { candidatas: [], recusadas: [], consulta: null, recusa: null, ...over };
}

/** A concluded audit that charged `centavos`. */
function cobrada(centavos: number): AuditoriaDevolucao {
  const base = auditoriaDevolucaoInicial({
    canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
    entradaId: 'dev-1',
    integracaoId: 'conta-1',
    criadaEmUs: 1_800_000_000_000_000,
  });
  return {
    ...base,
    status: STATUS_AUDITORIA_DEVOLUCAO.concluida,
    conferidoEmUs: 1_800_000_000_000_000,
    tarifas: {
      ...base.tarifas,
      veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas,
      totalCentavos: centavos,
    },
  };
}
function adiada<T>() {
  let resolve!: (valor: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const secao = (n: number) => screen.getByRole('region', { name: `Devolução DEV-${String(n)}` });

let pendente: Promise<void> | void;
function Harness() {
  const { action, element } = useAuditarDevolucaoAction();
  return (
    <MantineTestProvider>
      {element}
      {action && (
        <button
          type="button"
          onClick={() => {
            pendente = action.run([{ id: 'venda-1', path: 'pedidos/venda-1', data: {} as Pedido }]);
          }}
        >
          {action.label}
        </button>
      )}
    </MantineTestProvider>
  );
}
async function clicar() {
  fireEvent.click(screen.getByText('Auditar devolução'));
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  // A `…Once` answer a test did not use would otherwise reach the next one.
  h.conferir.mockReset();
  h.consultar.mockReset();
  h.concedidas.value = TODAS;
  pendente = undefined;
  h.conferir.mockResolvedValue(
    auditoriaDevolucaoInicial({
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      entradaId: 'dev-1',
      integracaoId: 'conta-1',
      criadaEmUs: 1_800_000_000_000_000,
    }),
  );
});

describe('useAuditarDevolucaoAction', () => {
  it('one devolução: checks it straight away, from fresh docs', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1)] }));
    render(<Harness />);
    await clicar();
    expect(h.localizar).toHaveBeenCalledWith(expect.anything(), 'venda-1');
    expect(h.conferir).toHaveBeenCalledWith(candidata(1).alvo);
    expect(
      await screen.findByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/),
    ).toBeTruthy();
  });

  it('several: lists every one with its items at once, with no question first', async () => {
    h.conferir.mockReturnValue(new Promise(() => {}));
    h.localizar.mockResolvedValue(
      localizadas({
        candidatas: [
          candidata(1, { itens: [item('Camiseta Azul M', 'CAM-AZ-M', 2)] }),
          candidata(2, { itens: [item('Caneca', null), item(null, 'SO-SKU'), item(null, null)] }),
          candidata(3, { itens: [] }),
        ],
      }),
    );
    render(<Harness />);
    await clicar();
    expect(within(secao(1)).getByText('2× Camiseta Azul M (SKU CAM-AZ-M)')).toBeTruthy();
    expect(within(secao(2)).getByText('1× Caneca')).toBeTruthy();
    expect(within(secao(2)).getByText('1× SO-SKU')).toBeTruthy();
    expect(within(secao(2)).getByText('1× Item sem nome')).toBeTruthy();
    expect(within(secao(3)).getByText('Itens da devolução não informados.')).toBeTruthy();
  });

  it('several: checks one at a time, each answer in its own section', async () => {
    const respostas = [adiada<AuditoriaDevolucao>(), adiada<AuditoriaDevolucao>()];
    h.conferir.mockImplementation((alvo: { entradaId: string }) =>
      alvo.entradaId === 'dev-1' ? respostas[0]!.promise : respostas[1]!.promise,
    );
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1), candidata(2)] }));
    render(<Harness />);
    await clicar();
    expect(h.conferir.mock.calls).toEqual([[candidata(1).alvo]]);
    expect(within(secao(1)).getByText('Consultando o marketplace…')).toBeTruthy();
    expect(within(secao(2)).getByText('Aguardando a vez…')).toBeTruthy();

    await act(async () => respostas[0]!.resolve(cobrada(1000)));
    expect(within(secao(1)).getByText(/Total cobrado/).textContent).toContain('10,00');
    expect(h.conferir.mock.calls).toEqual([[candidata(1).alvo], [candidata(2).alvo]]);

    await act(async () => respostas[1]!.resolve(cobrada(2500)));
    expect(within(secao(1)).getByText(/Total cobrado/).textContent).toContain('10,00');
    expect(within(secao(2)).getByText(/Total cobrado/).textContent).toContain('25,00');
    // Never a figure for the devoluções together.
    expect(screen.queryByText(/35,00/)).toBeNull();
  });

  it('a failure in the middle marks only its own section', async () => {
    h.conferir
      .mockResolvedValueOnce(cobrada(1000))
      .mockRejectedValueOnce(new MercadoLivreClientHttpError('backend fora', 503, null))
      .mockResolvedValueOnce(cobrada(2500));
    h.localizar.mockResolvedValue(
      localizadas({ candidatas: [candidata(1), candidata(2), candidata(3)] }),
    );
    render(<Harness />);
    await clicar();
    expect(within(secao(1)).getByText(/Total cobrado/)).toBeTruthy();
    expect(within(secao(2)).getByText('Não foi possível auditar a devolução')).toBeTruthy();
    expect(within(secao(2)).getByText('backend fora')).toBeTruthy();
    expect(within(secao(3)).getByText(/Total cobrado/)).toBeTruthy();
  });

  it('closing stops the checks that have not started, and the action works again', async () => {
    const primeira = adiada<AuditoriaDevolucao>();
    h.conferir.mockReturnValueOnce(primeira.promise);
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1), candidata(2)] }));
    render(<Harness />);
    await clicar();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await act(async () => {
      await pendente;
    });

    // Reopened while the first check is still on the wire: it waits, never two at once.
    await clicar();
    expect(h.conferir).toHaveBeenCalledTimes(1);
    expect(within(secao(1)).getByText('Aguardando a vez…')).toBeTruthy();
    await act(async () => primeira.resolve(cobrada(1000)));
    // The late answer of the closed window started the new run, and nothing else.
    expect(
      h.conferir.mock.calls.map(([alvo]) => (alvo as { entradaId: string }).entradaId),
    ).toEqual(['dev-1', 'dev-1', 'dev-2']);
  });

  it('a check that fails after the window was closed still says so', async () => {
    let falhar!: (err: Error) => void;
    h.conferir.mockReturnValueOnce(new Promise((_, reject) => (falhar = reject)));
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1)] }));
    render(<Harness />);
    await clicar();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await act(async () => falhar(new MercadoLivreClientHttpError('backend fora', 503, null)));
    expect(h.notify.mock.calls).toEqual([
      [
        expect.objectContaining({
          title: 'Não foi possível auditar a devolução',
          message: 'Devolução DEV-1: backend fora',
        }),
      ],
    ]);
  });

  it('two devoluções of the same marketplace order: both say the amounts repeat', async () => {
    const pedidos = (entradaId: string, orderId: string) => ({
      ...cobrada(1000),
      entradaId,
      escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
      referencias: { claimIds: [], returnSns: [], orderIds: [orderId] },
    });
    h.conferir
      .mockResolvedValueOnce(pedidos('dev-1', '101'))
      .mockResolvedValueOnce(pedidos('dev-2', '101'))
      .mockResolvedValueOnce(pedidos('dev-3', '102'));
    h.localizar.mockResolvedValue(
      localizadas({ candidatas: [1, 2, 3].map((n) => candidata(n, {}, 3)) }),
    );
    render(<Harness />);
    await clicar();
    expect(within(secao(1)).getByText('Valores repetidos')).toBeTruthy();
    expect(within(secao(2)).getByText('Valores repetidos')).toBeTruthy();
    expect(screen.getAllByText('Valores repetidos')).toHaveLength(2);
    expect(screen.queryByText('Valores da venda inteira')).toBeNull();
  });

  it.each(['while checking', 'while still looking them up'])(
    'leaving the page %s starts no further check',
    async (quando) => {
      const primeira = adiada<AuditoriaDevolucao>();
      const busca = adiada<AuditoriasLocalizadas>();
      const achadas = localizadas({ candidatas: [candidata(1), candidata(2)] });
      h.conferir.mockReturnValueOnce(primeira.promise);
      h.localizar.mockReturnValue(busca.promise);
      const { unmount } = render(<Harness />);
      await clicar();
      if (quando === 'while checking') await act(async () => busca.resolve(achadas));
      const antes = h.conferir.mock.calls.length;
      unmount();
      await act(async () => {
        busca.resolve(achadas);
        primeira.resolve(cobrada(1000));
        await pendente;
      });
      expect(antes).toBe(quando === 'while checking' ? 1 : 0);
      expect(h.conferir).toHaveBeenCalledTimes(antes);
    },
  );

  it('an unexpected error in a check closes the window and is rethrown', async () => {
    h.conferir.mockRejectedValue(new TypeError('bug'));
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1), candidata(2)] }));
    render(<Harness />);
    fireEvent.click(screen.getByText('Auditar devolução'));
    await act(async () => {
      await expect(pendente).rejects.toBeInstanceOf(TypeError);
    });
    expect(h.conferir).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('one can and one cannot: audits the first and says why the other is left out', async () => {
    h.localizar.mockResolvedValue(
      localizadas({
        candidatas: [candidata(1)],
        recusadas: [
          recusada(2, { motivo: 'operacaoSemAuditoria', operacaoNome: 'Antiga' }),
          recusada(3, { motivo: 'devolucaoCancelada' }),
        ],
      }),
    );
    render(<Harness />);
    await clicar();
    expect(h.conferir.mock.calls).toEqual([[candidata(1).alvo]]);
    expect(within(secao(2)).getByText(/Não auditada: .*na operação “Antiga”/)).toBeTruthy();
    expect(within(secao(3)).getByText('Não auditada: A devolução está cancelada.')).toBeTruthy();
  });

  it('a devolução of two sales names the sale in each section', async () => {
    const outra = candidata(1);
    h.localizar.mockResolvedValue(
      localizadas({
        candidatas: [
          candidata(1),
          { ...outra, pedidoOrigemId: 'venda-2', origemNumero: 'VENDA-2' },
        ],
      }),
    );
    render(<Harness />);
    await clicar();
    expect(screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Devolução DEV-1 · Venda VENDA-1',
      'Devolução DEV-1 · Venda VENDA-2',
    ]);
  });

  it.each([
    [2, ESCOPO_AUDITORIA_DEVOLUCAO.venda, 1],
    [2, null, 1],
    [2, ESCOPO_AUDITORIA_DEVOLUCAO.pedidos, 0],
    [1, ESCOPO_AUDITORIA_DEVOLUCAO.venda, 0],
  ])(
    'a sale with %s devoluções and escopo %s: %s whole-sale notice(s)',
    async (devolucoesDaVenda, escopo, avisos) => {
      h.conferir.mockResolvedValue({ ...cobrada(1000), escopo });
      h.localizar.mockResolvedValue(
        localizadas({ candidatas: [candidata(1, {}, devolucoesDaVenda)] }),
      );
      render(<Harness />);
      await clicar();
      expect(screen.queryAllByText('Valores da venda inteira')).toHaveLength(avisos);
    },
  );

  it.each([
    localizadas({ recusa: { motivo: 'semDevolucao' } }),
    localizadas({ recusadas: [recusada(1, { motivo: 'semDevolucao' })] }),
  ])('nothing to audit: says why and calls no backend', async (r) => {
    h.localizar.mockResolvedValue(r);
    render(<Harness />);
    await clicar();
    expect(h.erro).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Este pedido não tem devolução vinculada.' }),
    );
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it('a second click while the first is still reading starts nothing', async () => {
    h.localizar.mockReturnValue(new Promise(() => {}));
    render(<Harness />);
    await clicar();
    await clicar();
    expect(h.localizar).toHaveBeenCalledTimes(1);
  });

  it('a Firestore failure is shown, and the action works again after it', async () => {
    h.localizar.mockRejectedValue(new FirebaseError('permission-denied', 'sem acesso'));
    render(<Harness />);
    await clicar();
    expect(h.erro).toHaveBeenCalledWith(expect.objectContaining({ message: 'sem acesso' }));
    await clicar();
    expect(h.localizar).toHaveBeenCalledTimes(2);
  });

  it('rethrows an unexpected error', async () => {
    h.localizar.mockRejectedValue(new TypeError('bug'));
    render(<Harness />);
    fireEvent.click(screen.getByText('Auditar devolução'));
    await expect(pendente).rejects.toBeInstanceOf(TypeError);
    expect(h.erro).not.toHaveBeenCalled();
  });

  // The route needs only pedido write, but the browser also reads the origin's
  // integração and the devolução's operação: without them it could only fail.
  it.each([
    ['pedido write', PERM.pedido.write],
    ['integração read', PERM.integracao.read],
    ['fiscal read', PERM.fiscal.read],
  ])('is absent without %s, in the list and in the tab', (_nome, falta) => {
    h.concedidas.value = TODAS & ~falta;
    render(<Harness />);
    render(
      <MantineTestProvider>
        <AuditarDevolucaoButton pedidoId="venda-1" />
      </MantineTestProvider>,
    );
    expect(screen.queryByText('Auditar devolução')).toBeNull();
  });
});

describe('a sale with no devolução in the ERP', () => {
  const ALVO: AlvoConsultaDevolucao = {
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    integracaoId: 'conta-1',
    pedidoOrigemId: 'venda-1',
    origemNumero: 'VENDA-1',
    podeCriarDevolucao: true,
  };
  const consulta = (over: Partial<ConsultaDevolucao> = {}): ConsultaDevolucao => {
    const { tarifas, reputacao, referencias } = cobrada(1500);
    return {
      canal: ALVO.canal,
      tarifas,
      reputacao,
      referencias,
      motivoIndisponivel: null,
      temDevolucao: true,
      conferidoEmUs: 1_800_000_000_000_000,
      ...over,
    };
  };
  async function abrir(over: Partial<AlvoConsultaDevolucao> = {}) {
    h.localizar.mockResolvedValue(localizadas({ consulta: { ...ALVO, ...over } }));
    render(<Harness />);
    await clicar();
    return within(screen.getByRole('region', { name: 'Venda VENDA-1' }));
  }
  const LINK = { name: 'Criar devolução integral' };

  it('asks the marketplace straight away, shows the answer, and says it is not saved', async () => {
    h.consultar.mockResolvedValue(consulta());
    const venda = await abrir();
    expect(h.consultar.mock.calls).toEqual([[ALVO]]);
    expect(h.conferir).not.toHaveBeenCalled();
    expect(h.erro).not.toHaveBeenCalled();
    expect(venda.getByText(/Total cobrado/).textContent).toContain('15,00');
    expect(venda.getByText('Resultado não salvo')).toBeTruthy();
    expect(venda.queryByText(/Próxima conferência automática/)).toBeNull();
    expect(venda.getByRole('link', LINK).getAttribute('href')).toBe(
      '/pedidos/entradas/novo?devolucaoDe=venda-1',
    );
  });

  it('offers no devolução for a sale that cannot have one yet', async () => {
    h.consultar.mockResolvedValue(consulta());
    const venda = await abrir({ podeCriarDevolucao: false });
    expect(venda.queryByRole('link', LINK)).toBeNull();
  });

  it('a marketplace that shows no return says so, with no verdict cards', async () => {
    h.consultar.mockResolvedValue(null);
    const venda = await abrir();
    expect(
      venda.getByText('Shopee não mostra devolução nem reclamação para esta venda.'),
    ).toBeTruthy();
    expect(venda.queryByTestId('auditoria-tarifas')).toBeNull();
    expect(venda.queryByRole('link', LINK)).toBeNull();
  });

  describe('a return the marketplace could not be shown to have', () => {
    const tarifas = { ...cobrada(0).tarifas, veredito: 'pendente' as const, itens: [] };
    const reputacao = { ...cobrada(0).reputacao, veredito: 'pendente' as const };
    const naoConfirmada = { temDevolucao: null, tarifas, reputacao };

    it('says so, and never that the marketplace is still deciding about it', async () => {
      h.consultar.mockResolvedValue(consulta(naoConfirmada));
      const venda = await abrir();
      expect(venda.getByText('Devolução não confirmada')).toBeTruthy();
      expect(venda.getByText('Resultado não salvo')).toBeTruthy();
      expect(venda.queryByText(/desta devolução|esta devolução/)).toBeNull();
      expect(venda.queryByTestId('auditoria-tarifas')).toBeNull();
      expect(venda.queryByTestId('auditoria-reputacao')).toBeNull();
      expect(venda.queryByRole('link', LINK)).toBeNull();
    });

    it('still shows money the marketplace keeps, and a half that failed', async () => {
      const previa = {
        situacao: 'retendo' as const,
        lidaEmUs: 1,
        cobradoCentavos: 0,
        retidoCentavos: 500,
        statusDevolucao: null,
        pagadorFrete: null,
        reembolsoDebitado: null,
        repasseCentavos: null,
      };
      h.consultar.mockResolvedValue(
        consulta({
          ...naoConfirmada,
          tarifas: { ...tarifas, previa },
          reputacao: { ...reputacao, veredito: 'desconhecido', motivo: 'sem-permissao-metricas' },
        }),
      );
      const venda = await abrir();
      expect(venda.getByText(/A Shopee está retendo/).textContent).toContain('5,00');
      expect(venda.getByTestId('auditoria-reputacao')).toBeTruthy();
      expect(venda.queryByTestId('auditoria-tarifas')).toBeNull();
    });

    it('NEAR MISS: with a confirmed return the same waiting halves are shown', async () => {
      h.consultar.mockResolvedValue(consulta({ ...naoConfirmada, temDevolucao: true }));
      const venda = await abrir();
      expect(venda.queryByText('Devolução não confirmada')).toBeNull();
      expect(venda.getByTestId('auditoria-tarifas')).toBeTruthy();
      expect(venda.getByTestId('auditoria-reputacao')).toBeTruthy();
      expect(venda.getByRole('link', LINK)).toBeTruthy();
    });
  });

  it('a conta that could not be asked gives the reason, never an empty result', async () => {
    h.consultar.mockResolvedValue(
      consulta({ motivoIndisponivel: 'conta-desconectada', temDevolucao: null }),
    );
    const venda = await abrir();
    // One reason is enough: the conta, not a second notice about the return.
    expect(venda.queryByText('Devolução não confirmada')).toBeNull();
    expect(venda.getByText(/A conta do marketplace está desconectada/)).toBeTruthy();
    expect(venda.queryByTestId('auditoria-tarifas')).toBeNull();
  });

  it('an expected failure is shown in the window; anything else is rethrown', async () => {
    h.consultar.mockRejectedValueOnce(new MercadoLivreClientHttpError('backend fora', 503, null));
    const venda = await abrir();
    expect(venda.getByText('backend fora')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await act(async () => {
      await pendente;
    });

    h.consultar.mockRejectedValueOnce(new TypeError('bug'));
    fireEvent.click(screen.getByText('Auditar devolução'));
    await act(async () => {
      await expect(pendente).rejects.toBeInstanceOf(TypeError);
    });
  });
});

describe('AuditarDevolucaoButton', () => {
  it('audits its own pedido', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1)] }));
    render(
      <MantineTestProvider>
        <AuditarDevolucaoButton pedidoId="venda-1" />
      </MantineTestProvider>,
    );
    await clicar();
    expect(h.localizar).toHaveBeenCalledWith(expect.anything(), 'venda-1');
    expect(h.conferir).toHaveBeenCalledWith(candidata(1).alvo);
  });
});

describe('mensagemDaRecusa', () => {
  it('names the operação whose switch is off', () => {
    expect(mensagemDaRecusa({ motivo: 'operacaoSemAuditoria', operacaoNome: 'Dev ML' })).toBe(
      'Ative “Auditar devolução no marketplace” na operação “Dev ML” e tente de novo.',
    );
  });
});
