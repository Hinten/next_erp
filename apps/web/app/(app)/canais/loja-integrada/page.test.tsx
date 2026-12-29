import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import {
  ACAO_ITEM_IMPORTACAO_LI,
  INTEGRACAO_TIPO,
  MODO_IMPORTACAO_LI,
  SITUACAO_ERP_ITEM_LI,
  STATUS_IMPORTACAO_LI,
  STATUS_PEDIDO_MANUAL_LI,
  integracaoSchema,
  type Integracao,
  TIPO_PRODUTO_LI,
} from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import {
  LojaIntegradaClientHttpError,
  type LojaIntegradaClient,
} from '@/lib/loja-integrada/client';
import { respostaImportacaoLiFalsa } from '@/lib/testing/importacaoLiFalsa';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { AlvoResultadoImportacaoLi } from './_components/CartaoImportacaoLi';

/**
 * The page's own decisions only — the dialog, the panel and the cards have
 * their own suites. `TableView` is replaced by a probe that records the props
 * the page hands it: which actions exist, and whether the imports panel is
 * mounted.
 */
const h = vi.hoisted(() => ({
  podeImportarPedidos: false,
  // `produto.write` gates the shared "Recalcular preços" action.
  podeRecalcularPrecos: false,
  permissoes: { read: true, write: true, delete: true },
  tableViewProps: null as null | Record<string, unknown>,
  client: null as LojaIntegradaClient | null,
  /** The price registry's verdict for the channel, real unless a test closes it. */
  precoLiberado: true,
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
  return {
    usePermission: (bit: bigint) => ({
      allowed:
        bit === PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE
          ? h.podeImportarPedidos
          : bit === PERM.produto.write
            ? h.podeRecalcularPrecos
            : bit === PERM.integracao.read
              ? h.permissoes.read
              : bit === PERM.integracao.write
                ? h.permissoes.write
                : h.permissoes.delete,
      loading: false,
    }),
  };
});
vi.mock('@/lib/loja-integrada/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/loja-integrada/client')>();
  return {
    ...actual,
    useBackendLojaIntegrada: () => ({
      client: h.client ?? lojaIntegradaClientFalso(),
      indisponivel: null,
    }),
  };
});
vi.mock('@/lib/marketplace/preco/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/marketplace/preco/registry')>();
  return {
    ...actual,
    suportePrecoDoCanal: (tipo: Parameters<typeof actual.suportePrecoDoCanal>[0]) =>
      h.precoLiberado
        ? actual.suportePrecoDoCanal(tipo)
        : ({ suportado: false, motivo: 'canal-nao-implementado' } as const),
  };
});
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

const { default: CanalLojaIntegradaPage } = await import('./page');

const CONTA_MANUAL = {
  id: 'conta-loja',
  path: 'integracao/conta-loja',
  data: integracaoSchema.parse({
    tipo: INTEGRACAO_TIPO.lojaIntegrada,
    nome: 'Loja selecionada',
    ativo: true,
  }),
};

function acaoPedidoManual(): ActionConfig<Integracao> {
  const actions = h.tableViewProps?.actions as ActionConfig<Integracao>[];
  const action = actions.find((a) => a.id === 'loja-integrada-importar-pedido-manual');
  if (!action) throw new Error('ação de importação manual ausente');
  return action;
}

function renderPage(superUser = false) {
  const qc = new QueryClient();
  render(
    <MantineTestProvider allowSavedDeletion={superUser}>
      <QueryClientProvider client={qc}>
        <CanalLojaIntegradaPage />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  const props = h.tableViewProps!;
  const actions = props.actions as Array<ActionConfig<Integracao>>;
  return {
    actionIds: actions.map((a) => a.id),
    painel: props.renderActionsPanelExtra as
      | ((ctx: { collapsed: boolean }) => ReactNode)
      | undefined,
    actionsPanel: props.actionsPanel,
  };
}

beforeEach(() => {
  h.podeImportarPedidos = false;
  h.podeRecalcularPrecos = false;
  h.permissoes = { read: true, write: true, delete: true };
  h.tableViewProps = null;
  h.client = null;
  h.precoLiberado = true;
});

/** A finished Simular of one selectable row, as a card hands it to the page. */
const RESULTADO: AlvoResultadoImportacaoLi = {
  conta: { id: 'conta-falsa-1', nome: 'Conta A' },
  job: respostaImportacaoLiFalsa({
    jobId: 'job-simulacao-1',
    status: STATUS_IMPORTACAO_LI.concluido,
    modo: MODO_IMPORTACAO_LI.simular,
  }),
};

/**
 * Open the result view the way a card does: through the `onAbrirResultado` the
 * page hands the imports panel (the panel's element, read off the probe).
 */
function abrirResultado(painel: ((ctx: { collapsed: boolean }) => ReactNode) | undefined) {
  const elemento = elementoDoPainel(painel, 'onAbrirResultado');
  const abrir = (elemento.props as { onAbrirResultado?: (alvo: AlvoResultadoImportacaoLi) => void })
    .onAbrirResultado;
  expect(abrir).toBeTypeOf('function');
  act(() => abrir?.(RESULTADO));
}

/**
 * The rail's element that takes `prop`: the rail stacks the imports panel and
 * the price receipts, so the probe walks the returned tree (one level of
 * children is enough here).
 */
function elementoDoPainel(
  painel: ((ctx: { collapsed: boolean }) => ReactNode) | undefined,
  prop: string,
  collapsed = false,
): ReactElement<Record<string, unknown>> {
  const raiz = painel?.({ collapsed });
  if (!isValidElement<{ children?: ReactNode }>(raiz))
    throw new Error('o painel não é um elemento');
  const candidatos = [raiz, ...Children.toArray(raiz.props.children)];
  const achado = candidatos.find(
    (c): c is ReactElement<Record<string, unknown>> =>
      isValidElement<Record<string, unknown>>(c) && prop in c.props,
  );
  if (achado === undefined) throw new Error(`nenhum elemento do painel recebe ${prop}`);
  return achado;
}

/** Whether the rail mounts an element that takes `prop`. */
function painelTem(
  painel: ((ctx: { collapsed: boolean }) => ReactNode) | undefined,
  prop: string,
): boolean {
  const raiz = painel?.({ collapsed: false });
  if (!isValidElement<{ children?: ReactNode }>(raiz)) return false;
  return [raiz, ...Children.toArray(raiz.props.children)].some(
    (c) => isValidElement<Record<string, unknown>>(c) && prop in c.props,
  );
}

function clientComUmItem() {
  return lojaIntegradaClientFalso({
    itensImportacao: vi.fn(async () => ({
      itens: [
        {
          liId: 101,
          tipo: TIPO_PRODUTO_LI.normal,
          sku: 'SKU-FALSO-101',
          nome: null,
          filhos: 0,
          situacaoErp: SITUACAO_ERP_ITEM_LI.ausente,
          erpId: null,
          acao: ACAO_ITEM_IMPORTACAO_LI.criar,
          aplicada: false,
          camposPreenchidos: [],
          categoriasCriadas: [],
          pendencias: [],
          atualizadoEmMs: 1_790_000_000_000,
        },
      ],
      proximo: null,
    })),
  });
}

describe('/canais/loja-integrada', () => {
  it('requires the order-import permissions and exactly one selected account', async () => {
    h.podeImportarPedidos = true;
    const { actionIds } = renderPage();
    expect(actionIds).toContain('loja-integrada-importar-pedido-manual');
    const action = acaoPedidoManual();
    expect(action.requiresSelection).toBe(true);
    expect(action.maxSelection).toBe(1);
    await act(async () => action.run([CONTA_MANUAL, { ...CONTA_MANUAL, id: 'outra-conta' }]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('validates the number, prevents double submission, and resumes the same request', async () => {
    h.podeImportarPedidos = true;
    let confirmarEnvio: () => void = () => undefined;
    const envio = new Promise<void>((resolve) => {
      confirmarEnvio = resolve;
    });
    const importar = vi.fn<LojaIntegradaClient['importarPedidoManual']>(async (_, corpo) => {
      await envio;
      return { solicitacaoId: corpo.solicitacaoId };
    });
    const consulta = vi
      .fn<LojaIntegradaClient['pedidoManual']>()
      .mockResolvedValueOnce({ status: STATUS_PEDIDO_MANUAL_LI.pendente, criadoEmMs: 123 })
      .mockResolvedValue({ status: STATUS_PEDIDO_MANUAL_LI.sincronizado, criadoEmMs: 123 });
    h.client = lojaIntegradaClientFalso({ importarPedidoManual: importar, pedidoManual: consulta });
    renderPage();
    await act(async () => acaoPedidoManual().run([CONTA_MANUAL]));
    expect(screen.getByText('Loja selecionada')).toBeTruthy();
    const numero = screen.getByRole('textbox', { name: 'Número do pedido' });
    fireEvent.change(numero, { target: { value: '1e3' } });
    const form = numero.closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText(/Informe um número de pedido válido/)).toBeTruthy();
    expect(importar).not.toHaveBeenCalled();

    fireEvent.change(numero, { target: { value: ' 123 ' } });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(importar).toHaveBeenCalledExactlyOnceWith(CONTA_MANUAL.id, {
      numero: '123',
      solicitacaoId: expect.any(String),
    });
    confirmarEnvio();
    expect(await screen.findByText('Em andamento')).toBeTruthy();
    await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await act(async () => acaoPedidoManual().run([CONTA_MANUAL]));
    expect(await screen.findByText('Pedido sincronizado com o ERP.')).toBeTruthy();
    expect(importar).toHaveBeenCalledTimes(1);
    expect(consulta.mock.calls[1]?.slice(0, 2)).toEqual(consulta.mock.calls[0]?.slice(0, 2));
  });

  it('reuses the request ID after an ambiguous submission response', async () => {
    h.podeImportarPedidos = true;
    const importar = vi.fn<LojaIntegradaClient['importarPedidoManual']>(async (_, corpo) => ({
      solicitacaoId: corpo.solicitacaoId,
    }));
    importar.mockRejectedValueOnce(
      new LojaIntegradaClientHttpError('Fila indisponível', 503, null),
    );
    h.client = lojaIntegradaClientFalso({
      importarPedidoManual: importar,
      pedidoManual: vi
        .fn()
        .mockResolvedValue({ status: STATUS_PEDIDO_MANUAL_LI.semMudanca, criadoEmMs: 123 }),
    });
    renderPage();
    await act(async () => acaoPedidoManual().run([CONTA_MANUAL]));
    fireEvent.change(screen.getByRole('textbox', { name: 'Número do pedido' }), {
      target: { value: '123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    expect(await screen.findByText(/Não foi possível confirmar o envio/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    expect(await screen.findByText('O pedido já está atualizado no ERP.')).toBeTruthy();
    expect(importar.mock.calls).toHaveLength(2);
    expect(importar.mock.calls[1]).toEqual(importar.mock.calls[0]);
  });

  it('a writer gets the import and price actions in the rail, with the imports panel and the price receipts under them', () => {
    const { actionIds, painel, actionsPanel } = renderPage();
    expect(actionIds).toEqual(['loja-integrada-importar-produtos', 'li-atualizar-precos']);
    expect(actionsPanel).toEqual({ width: 300 });
    expect(painelTem(painel, 'onAbrirResultado')).toBe(true);
    expect(painelTem(painel, 'recibos')).toBe(true);
  });

  it('⭐ a viewer without integracao.write gets NO import or price action — but still the imports panel, whose reads are .read routes', () => {
    h.permissoes = { read: true, write: false, delete: false };
    const { actionIds, painel } = renderPage();
    expect(actionIds).toEqual([]);
    expect(painelTem(painel, 'onAbrirResultado')).toBe(true);
    expect(painelTem(painel, 'recibos')).toBe(false);
  });

  it('⭐ NEAR MISS — while the price registry does not clear the channel, a writer gets no price action and no receipts', () => {
    h.precoLiberado = false;
    const { actionIds, painel } = renderPage();
    expect(actionIds).toEqual(['loja-integrada-importar-produtos']);
    expect(painelTem(painel, 'recibos')).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Atualizar preços na loja' })).toBeNull();
  });

  it('⭐ the price action opens its dialog for the ticked conta, and a 202 leaves a receipt in the rail', async () => {
    const atualizarPrecos = vi.fn(async () => ({
      execucaoId: 'estoque-reconcile-preco-falsa',
      modo: 'dry-run',
      permitirBaixar: false,
      chamadas: true,
      mensagem: 'Frase do backend.',
    }));
    h.client = lojaIntegradaClientFalso({ atualizarPrecos });
    renderPage();
    const actions = h.tableViewProps?.actions as ActionConfig<Integracao>[];
    const precos = actions.find((a) => a.id === 'li-atualizar-precos');
    await act(async () => precos?.run?.([CONTA_MANUAL]));
    const dialogo = screen.getByRole('dialog', { name: 'Atualizar preços na loja' });
    expect(dialogo.textContent).toMatch(/Loja selecionada/);
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Permitir baixar preços' }).checked,
    ).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Atualizar preços' }));
      await Promise.resolve();
    });
    expect(atualizarPrecos.mock.calls).toEqual([['conta-loja', { permitirBaixar: false }]]);
    expect(screen.queryByRole('dialog', { name: 'Atualizar preços na loja' })).toBeNull();
    const painel = h.tableViewProps?.renderActionsPanelExtra as (ctx: {
      collapsed: boolean;
    }) => ReactNode;
    const recibos = elementoDoPainel(painel, 'recibos').props.recibos as readonly unknown[];
    expect(recibos).toHaveLength(1);
  });

  it('NEAR MISS — with neither bit there is no panel either', () => {
    h.permissoes = { read: false, write: false, delete: true };
    const { actionIds, painel } = renderPage();
    expect(actionIds).toEqual([]);
    expect(painel).toBeUndefined();
  });

  it('offers account deletion to Super users', () => {
    expect(renderPage(true).actionIds).toContain('delete');
  });

  it('⭐ a card’s "Ver resultado" opens the result view, where a writer may import a selection', async () => {
    h.client = clientComUmItem();
    const { painel } = renderPage();
    expect(screen.queryByText('Resultado da simulação — Conta A')).toBeNull();
    abrirResultado(painel);
    expect(screen.getByText('Resultado da simulação — Conta A')).not.toBeNull();
    expect(await screen.findByText('SKU-FALSO-101')).not.toBeNull();
    expect(screen.getByRole('button', { name: /^Importar selecionados/ })).not.toBeNull();
  });

  it('NEAR MISS — a viewer who may only read gets the same result, with no way to start', async () => {
    h.permissoes = { read: true, write: false, delete: false };
    h.client = clientComUmItem();
    const { painel } = renderPage();
    abrirResultado(painel);
    expect(await screen.findByText('SKU-FALSO-101')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Importar selecionados/ })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('offers "Recalcular preços" to whoever may write produtos', () => {
    h.podeRecalcularPrecos = true;
    h.permissoes = { read: true, write: false, delete: false };
    expect(renderPage().actionIds).toEqual(['recalcular-precos']);
  });

  it('⭐ shows every action in the order shared by all channels', () => {
    h.podeImportarPedidos = true;
    h.podeRecalcularPrecos = true;
    expect(renderPage(true).actionIds).toEqual([
      'loja-integrada-importar-produtos',
      'loja-integrada-importar-pedido-manual',
      'recalcular-precos',
      'li-atualizar-precos',
      'delete',
    ]);
  });

  it('the delete stays gated on its own bit', () => {
    h.permissoes = { read: true, write: true, delete: false };
    expect(renderPage().actionIds).toEqual([
      'loja-integrada-importar-produtos',
      'li-atualizar-precos',
    ]);
  });

  it('says what the screen does today: the token, the freight settings, and the import', () => {
    renderPage();
    expect(screen.getByText('O que esta tela faz hoje')).not.toBeNull();
    // The token check is told as it is: once, when it is saved.
    expect(
      screen.getByText(/o token é validado na Loja Integrada no momento em que é salvo/),
    ).not.toBeNull();
    expect(screen.getByText(/mapeamento do frete/)).not.toBeNull();
    const importacao = screen.getByText(/Importar produtos da loja/);
    expect(importacao.textContent).toMatch(
      /Em “Simular”, mostra o que seria feito sem gravar nada/,
    );
    expect(importacao.textContent).toMatch(/preço e estoque nunca são importados/);
    expect(importacao.textContent).toMatch(
      /a importação só funciona depois da migração para este sistema: até lá, iniciar uma importação responde que as chamadas à Loja Integrada estão desligadas\./,
    );
  });

  it('⭐ says the order import and the freight status run on their own after the migration, and price goes only on a click', () => {
    renderPage();
    const pedidos = screen.getByText(/A importação de pedidos \(a cada 5 minutos\)/);
    expect(pedidos.textContent).toMatch(
      /o envio do andamento do frete de cada pedido para a Loja Integrada/,
    );
    expect(pedidos.textContent).toMatch(
      /também só funcionam depois da migração; a partir dela, rodam sozinhos/,
    );
    expect(pedidos.textContent).toMatch(/Preço só vai para a Loja Integrada quando alguém pede/);
    expect(pedidos.textContent).toMatch(/“Atualizar preços na loja”, para a conta selecionada/);
    // The click only queues a run: the copy sends the operator to its progress card, and names the
    // one action that has it.
    expect(pedidos.textContent).toMatch(
      /o andamento de “Atualizar preços na loja” aparece no painel ao lado da lista/,
    );
    // NEAR MISS — the old sentence, false since price and stock have code here.
    expect(screen.queryByText(/não existem neste canal/)).toBeNull();
    // NEAR MISS — never again "not running" or "nothing syncs": both turn false
    // the day the migration turns the calls on, with no change here.
    expect(screen.queryByText(/não estão rodando neste canal/)).toBeNull();
    expect(screen.queryByText(/nada é sincronizado automaticamente/)).toBeNull();
    expect(screen.queryByText(/Importar produtos, importar pedidos/)).toBeNull();
    expect(screen.queryByText(/ainda não estão ligados neste canal/)).toBeNull();
  });
});
