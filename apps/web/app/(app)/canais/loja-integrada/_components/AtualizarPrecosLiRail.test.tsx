/**
 * "Atualizar preços na loja" in the rail of `/canais/loja-integrada` — the
 * hook (`useAtualizarPrecosLiAction`), its dialog and its receipts, wired the
 * way the page wires them: the action's `run` opens the dialog for the ticked
 * conta, a 202 closes it and writes the conta's receipt, a failure keeps it
 * open with the same choice.
 *
 * The client is a `lojaIntegradaClientFalso`, so a call the rail should not make
 * rejects naming itself. The error classes and the copy are the REAL ones. The
 * ids are obviously fake. What each card says as its run advances is
 * `CartaoAtualizacaoPrecoLi.test.tsx`; here the status route answers "nothing
 * recorded yet" unless a test says otherwise.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  CODIGO_ERRO_LI,
  INTEGRACAO_TIPO,
  integracaoSchema,
  type RespostaAndamentoAtualizacaoPrecoLi,
  type RespostaAtualizacaoPrecoLi,
} from '@delfrance/schemas';

import type { EstadoBackendLojaIntegrada } from '@/lib/loja-integrada/client';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  backend: null as unknown as import('@/lib/loja-integrada/client').EstadoBackendLojaIntegrada,
}));

vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => h.backend,
}));

const {
  useAtualizarPrecosLiAction,
  ID_ACAO_ATUALIZAR_PRECOS_LI,
  CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI,
} = await import('./useAtualizarPrecosLiAction');
const { AtualizarPrecosLiDialog } = await import('./AtualizarPrecosLiDialog');
const { RecibosAtualizacaoPrecoLi } = await import('./RecibosAtualizacaoPrecoLi');
const { NOTA_RESULTADO_ATUALIZACAO_PRECO_LI } = await import('./CartaoAtualizacaoPrecoLi');
const { LojaIntegradaClientHttpError, LojaIntegradaClientNetworkError } =
  await import('@/lib/loja-integrada/client');

const TITULO = 'Atualizar preços na loja';
const CONFIRMAR = 'Atualizar preços';
const BAIXAR = 'Permitir baixar preços';
const FRASE_202 = 'Frase do backend: pedido na fila.';
const AGORA_MS = 1_700_000_000_000;
/** Written out, never imported: the copy must not go back to a bare "repeating is safe". */
const INCERTA =
  'Não foi possível confirmar a atualização: ela pode ter entrado na fila. Repetir com a mesma ' +
  'opção é seguro; se você trocar a opção, a primeira atualização ainda pode valer.';

const linha = (id: string, nome: string) => ({
  id,
  path: `integracao/${id}`,
  data: integracaoSchema.parse({ tipo: INTEGRACAO_TIPO.lojaIntegrada, nome, ativo: true }),
});
const CONTA_A = linha('conta-falsa-a', 'Conta A');
const CONTA_B = linha('conta-falsa-b', 'Conta B');

type Atualizar = (
  integracaoId: string,
  corpo: { permitirBaixar?: boolean },
) => Promise<RespostaAtualizacaoPrecoLi>;

const resposta = (permitirBaixar = false): RespostaAtualizacaoPrecoLi => ({
  execucaoId: 'estoque-reconcile-preco-falsa',
  modo: 'dry-run',
  permitirBaixar,
  chamadas: true,
  mensagem: FRASE_202,
});

/** A promise the test answers when it wants to. */
function adiada<T>() {
  let resolver!: (valor: T) => void;
  const promessa = new Promise<T>((res) => {
    resolver = res;
  });
  return { promessa, resolver };
}

const andamentoPrecos =
  vi.fn<
    (contaId: string, execucaoId: string | null) => Promise<RespostaAndamentoAtualizacaoPrecoLi>
  >();

function comAtualizar(atualizar: Atualizar) {
  const espia = vi.fn(atualizar);
  const estado: EstadoBackendLojaIntegrada = {
    client: lojaIntegradaClientFalso({ atualizarPrecos: espia, andamentoPrecos }),
    indisponivel: null,
  };
  h.backend = estado;
  return espia;
}

/** The page's wiring, minus the table: one button per row the operator could tick. */
function Rail({ collapsed = false }: { collapsed?: boolean }) {
  const { action, state } = useAtualizarPrecosLiAction(() => AGORA_MS);
  return (
    <>
      <span data-testid="acao">{`${action.id}|${action.label}|${action.maxSelection}`}</span>
      <button type="button" onClick={() => void action.run?.([CONTA_A])}>
        abrir A
      </button>
      <button type="button" onClick={() => void action.run?.([CONTA_B])}>
        abrir B
      </button>
      <button type="button" onClick={() => void action.run?.([CONTA_A, CONTA_B])}>
        abrir duas
      </button>
      <AtualizarPrecosLiDialog state={state} />
      <RecibosAtualizacaoPrecoLi
        collapsed={collapsed}
        recibos={state.recibos}
        selecionadas={[]}
        dispensados={state.dispensados}
        onDispensar={state.dispensar}
      />
    </>
  );
}

const arvore = (cliente: QueryClient, collapsed = false) => (
  <QueryClientProvider client={cliente}>
    <MantineTestProvider>
      <Rail collapsed={collapsed} />
    </MantineTestProvider>
  </QueryClientProvider>
);
const montar = () => {
  const cliente = new QueryClient();
  const tela = render(arvore(cliente));
  return { ...tela, recolher: () => tela.rerender(arvore(cliente, true)) };
};

const dialogo = () => screen.queryByRole('dialog', { name: TITULO });
const confirmar = () => screen.getByRole<HTMLButtonElement>('button', { name: CONFIRMAR });
const opcaoBaixar = () => screen.getByRole<HTMLInputElement>('checkbox', { name: BAIXAR });
const recibos = () => screen.queryByRole('region', { name: 'Atualizações de preços pedidas' });

/** Click, then let the settled request reach the screen. */
async function clicar(alvo: HTMLElement) {
  await act(async () => {
    fireEvent.click(alvo);
    await Promise.resolve();
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  andamentoPrecos.mockReset().mockResolvedValue({ atualizacao: null });
  comAtualizar(() => Promise.resolve(resposta()));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the rail action', () => {
  it('is "Atualizar preços na loja", one conta at a time', () => {
    montar();
    expect(screen.getByTestId('acao').textContent).toBe(
      `${ID_ACAO_ATUALIZAR_PRECOS_LI}|${TITULO}|1`,
    );
  });

  it('opens the dialog for the ticked conta, naming it, with lowering OFF', () => {
    montar();
    expect(dialogo()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    const aberto = dialogo();
    expect(aberto).not.toBeNull();
    expect(within(aberto!).getByText('Conta A')).not.toBeNull();
    expect(opcaoBaixar().checked).toBe(false);
  });

  it('NEAR MISS — two rows open nothing (the rail also refuses them by maxSelection)', () => {
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir duas' }));
    expect(dialogo()).toBeNull();
  });
});

describe('a 202', () => {
  it('⭐ sends the conta and the choice, closes the dialog and writes the receipt', async () => {
    const espia = comAtualizar(() => Promise.resolve(resposta()));
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());

    expect(espia.mock.calls).toEqual([['conta-falsa-a', { permitirBaixar: false }]]);
    expect(dialogo()).toBeNull();
    const regiao = recibos();
    expect(regiao).not.toBeNull();
    expect(within(regiao!).getByText('Conta A')).not.toBeNull();
    expect(within(regiao!).getByText(FRASE_202)).not.toBeNull();
    expect(within(regiao!).getByText('Na fila')).not.toBeNull();
    expect(within(regiao!).getByText('Não baixa preços')).not.toBeNull();
    expect(within(regiao!).getByText(`Pedida em ${formatarInstanteJob(AGORA_MS)}`)).not.toBeNull();
    // It follows THAT run, by the id the 202 answered.
    expect(andamentoPrecos.mock.calls.map(([conta, id]) => [conta, id])).toEqual([
      ['conta-falsa-a', 'estoque-reconcile-preco-falsa'],
    ]);
    expect(within(regiao!).queryByText(NOTA_RESULTADO_ATUALIZACAO_PRECO_LI)).toBeNull();
  });

  it('⭐ a reload keeps following the same run; a dismissed one stays gone', async () => {
    const primeira = montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());
    primeira.unmount();
    andamentoPrecos.mockClear();

    const segunda = montar();
    expect(within(recibos()!).getByText('Conta A')).not.toBeNull();
    await waitFor(() =>
      expect(andamentoPrecos.mock.calls[0]?.slice(0, 2)).toEqual([
        'conta-falsa-a',
        'estoque-reconcile-preco-falsa',
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: `Dispensar ${TITULO} de Conta A` }));
    expect(recibos()).toBeNull();
    segunda.unmount();
    montar();
    expect(recibos()).toBeNull();
  });

  it.each([
    ['text that is not JSON', '{'],
    ['another shape', '{"a":1}'],
  ])('a stored value that is %s is no receipt, never a crash', (_c, guardado) => {
    window.sessionStorage.setItem(CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI, guardado);
    montar();
    expect(recibos()).toBeNull();
  });

  it('⚠️ one malformed stored receipt never costs its siblings', () => {
    window.sessionStorage.setItem(
      CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI,
      JSON.stringify([
        { conta: null },
        { conta: { id: 'c', nome: 'Conta C' }, recebidoEmMs: AGORA_MS, resposta: resposta() },
      ]),
    );
    montar();
    expect(within(recibos()!).getByText('Conta C')).not.toBeNull();
  });

  it('the receipt reads the lowering choice from the ANSWER', async () => {
    const espia = comAtualizar(() => Promise.resolve(resposta(true)));
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    fireEvent.click(opcaoBaixar());
    await clicar(confirmar());

    expect(espia.mock.calls).toEqual([['conta-falsa-a', { permitirBaixar: true }]]);
    expect(within(recibos()!).getByText('Pode baixar preços')).not.toBeNull();
  });

  it('⭐ re-arms: the next open starts with lowering OFF again', async () => {
    comAtualizar(() => Promise.resolve(resposta(true)));
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    fireEvent.click(opcaoBaixar());
    await clicar(confirmar());

    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    expect(opcaoBaixar().checked).toBe(false);
  });

  it('keeps one receipt per conta, the newest first, and the X hides only its own', async () => {
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());
    fireEvent.click(screen.getByRole('button', { name: 'abrir B' }));
    await clicar(confirmar());
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());

    const nomes = () =>
      within(recibos()!)
        .getAllByText(/^Conta [AB]$/)
        .map((n) => n.textContent);
    expect(nomes()).toEqual(['Conta A', 'Conta B']);

    fireEvent.click(
      within(recibos()!).getByRole('button', { name: `Dispensar ${TITULO} de Conta B` }),
    );
    expect(nomes()).toEqual(['Conta A']);
  });

  it('NEAR MISS — the collapsed rail shows no receipt', async () => {
    const { recolher } = montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());
    expect(recibos()).not.toBeNull();
    recolher();
    expect(recibos()).toBeNull();
  });
});

describe('a failure', () => {
  it('⭐ keeps the dialog open with the SAME choice, the uncertain sentence, and no receipt', async () => {
    const espia = comAtualizar(() =>
      Promise.reject(new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch'))),
    );
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    fireEvent.click(opcaoBaixar());
    await clicar(confirmar());

    expect(dialogo()).not.toBeNull();
    // Two alerts: the lowering aviso (the option is ticked) and the failure.
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(INCERTA);
    expect(opcaoBaixar().checked).toBe(true);
    expect(recibos()).toBeNull();

    // Repeating sends the same choice.
    espia.mockImplementation(() => Promise.resolve(resposta(true)));
    await clicar(confirmar());
    expect(espia.mock.calls).toEqual([
      ['conta-falsa-a', { permitirBaixar: true }],
      ['conta-falsa-a', { permitirBaixar: true }],
    ]);
    expect(dialogo()).toBeNull();
    expect(within(recibos()!).getByText('Pode baixar preços')).not.toBeNull();
  });

  it('a refused request shows the backend sentence', async () => {
    comAtualizar(() =>
      Promise.reject(
        new LojaIntegradaClientHttpError(
          'Frase do backend: preço desligado.',
          503,
          CODIGO_ERRO_LI.precoDesligado,
        ),
      ),
    );
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    await clicar(confirmar());
    expect(dialogo()).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Frase do backend: preço desligado.');
  });
});

describe('one request per confirm', () => {
  it('⭐ a request in flight cannot be repeated or closed, and the rail opens nothing', async () => {
    const pendente = adiada<RespostaAtualizacaoPrecoLi>();
    const espia = comAtualizar(() => pendente.promessa);
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    fireEvent.click(confirmar());
    fireEvent.click(confirmar());
    expect(espia).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(dialogo()!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'abrir B', hidden: true }));
    expect(dialogo()).not.toBeNull();
    expect(within(dialogo()!).getByText('Conta A')).not.toBeNull();

    await act(async () => {
      pendente.resolver(resposta());
      await Promise.resolve();
    });
    expect(dialogo()).toBeNull();
    expect(within(recibos()!).getByText('Conta A')).not.toBeNull();
  });
});

describe('the backend', () => {
  it('NEAR MISS — with no client the confirm stays off and the reason shows', () => {
    h.backend = { client: null, indisponivel: 'url-invalida' };
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'abrir A' }));
    expect(confirmar().disabled).toBe(true);
  });
});
