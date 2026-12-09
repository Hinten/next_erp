/**
 * `AtualizarPrecosLi` — "Atualizar preços na loja" on the conta page, as it is
 * once the channel's caps allow a price push (the registry verdict is replaced;
 * `AtualizarPrecosLi.gate.test.tsx` holds the real one): the permission, the
 * re-armed consent, one request per confirm, a dialog that stays open while the
 * request is in flight, and what each answer shows.
 *
 * The client is a `lojaIntegradaClientFalso`, so a call the dialog should not
 * make rejects naming itself. The error classes and the copy are the REAL ones.
 * The ids are obviously fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import { CODIGO_ERRO_LI, type RespostaAtualizacaoPrecoLi } from '@delfrance/schemas';

import type { EstadoBackendLojaIntegrada } from '@/lib/loja-integrada/client';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  permitido: true,
  bitPedido: null as bigint | null,
  backend: null as unknown as import('@/lib/loja-integrada/client').EstadoBackendLojaIntegrada,
}));

vi.mock('@/lib/auth', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth')>()),
  usePermission: (bit: bigint) => {
    h.bitPedido = bit;
    return { allowed: h.permitido, loading: false };
  },
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => h.backend,
}));
vi.mock('@/lib/marketplace/preco/registry', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/preco/registry')>()),
  suportePrecoDoCanal: () => ({ suportado: true }),
}));

const { AtualizarPrecosLi, NotaRecalculoPrecosLi } = await import('./AtualizarPrecosLi');
const { DESCRICAO_PERMITIR_BAIXAR_LI, PARAGRAFOS_ATUALIZACAO_PRECO_LI } =
  await import('@/lib/loja-integrada/atualizacaoPreco');
const {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
} = await import('@/lib/loja-integrada/client');

const CONTA_A = 'conta-falsa-a';
const CONTA_B = 'conta-falsa-b';
const TITULO = 'Atualizar preços na loja';
const CONFIRMAR = 'Atualizar preços';
const BAIXAR = 'Permitir baixar preços';
const PODE_BAIXAR = 'Esta atualização pode baixar preços na loja.';
const FRASE_202 = 'Frase do backend: pedido na fila.';
/** Written out, never imported: the copy must not go back to a bare "repeating is safe". */
const INCERTA =
  'Não foi possível confirmar a atualização: ela pode ter entrado na fila. Repetir com a mesma ' +
  'opção é seguro; se você trocar a opção, a primeira atualização ainda pode valer.';

type Atualizar = (
  integracaoId: string,
  corpo: { permitirBaixar?: boolean },
) => Promise<RespostaAtualizacaoPrecoLi>;

const resposta = (): RespostaAtualizacaoPrecoLi => ({
  execucaoId: 'estoque-reconcile-preco-falsa',
  modo: 'on',
  permitirBaixar: false,
  chamadas: true,
  mensagem: FRASE_202,
});

/** A promise the test answers when it wants to. */
function adiada<T>() {
  let resolver!: (valor: T) => void;
  let rejeitar!: (erro: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

function comAtualizar(atualizar: Atualizar) {
  const espia = vi.fn(atualizar);
  const estado: EstadoBackendLojaIntegrada = {
    client: lojaIntegradaClientFalso({ atualizarPrecos: espia }),
    indisponivel: null,
  };
  h.backend = estado;
  return espia;
}

const arvore = (id = CONTA_A) => (
  <MantineTestProvider>
    <AtualizarPrecosLi key={id} integracaoId={id} />
  </MantineTestProvider>
);

const botaoDaPagina = () => screen.getByRole('button', { name: TITULO });
const confirmar = () => screen.getByRole<HTMLButtonElement>('button', { name: CONFIRMAR });
const opcaoBaixar = () => screen.getByRole<HTMLInputElement>('checkbox', { name: BAIXAR });
const dialogo = () => screen.queryByRole('dialog', { name: TITULO });
const abrir = () => fireEvent.click(botaoDaPagina());

/** Click, then let the settled request reach the screen. */
async function clicar(alvo: HTMLElement) {
  await act(async () => {
    fireEvent.click(alvo);
    await Promise.resolve();
  });
}

/** Let the timers already due run (the focus trap's first focus, Node's unhandled rejections). */
async function rodarTimers() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const naoTratadas: unknown[] = [];
const registrar = (motivo: unknown) => naoTratadas.push(motivo);

beforeEach(() => {
  h.permitido = true;
  h.bitPedido = null;
  comAtualizar(() => Promise.resolve(resposta()));
  naoTratadas.length = 0;
  process.on('unhandledRejection', registrar);
});
afterEach(() => {
  process.off('unhandledRejection', registrar);
  vi.restoreAllMocks();
});

describe('AtualizarPrecosLi — who sees it', () => {
  it('⭐ renders nothing without the write permission of integrações, the route’s bit', () => {
    h.permitido = false;
    render(arvore());
    expect(screen.queryByRole('button')).toBeNull();
    expect(h.bitPedido).toBe(PERM.integracao.write);
  });

  it('shows the button, and the note about "Recalcular preços"', () => {
    render(
      <MantineTestProvider>
        <AtualizarPrecosLi integracaoId={CONTA_A} />
        <NotaRecalculoPrecosLi />
      </MantineTestProvider>,
    );
    expect(botaoDaPagina()).toBeTruthy();
    // It never says that recalculating stays in the ERP: the price trigger sends what changed.
    const nota = screen.getByText(/^Ao recalcular preços, /).textContent;
    expect(nota).toContain('também vão para a Loja Integrada, inclusive os que baixarem, quando o');
    expect(nota).not.toMatch(/só os preços do ERP/);
  });
});

describe('AtualizarPrecosLi — the consent to lower', () => {
  it('⭐ the dialog shows every paragraph and the option’s own line before anything is asked', () => {
    render(arvore());
    abrir();
    expect(PARAGRAFOS_ATUALIZACAO_PRECO_LI.length).toBeGreaterThan(0);
    for (const frase of [...PARAGRAFOS_ATUALIZACAO_PRECO_LI, DESCRICAO_PERMITIR_BAIXAR_LI]) {
      expect(screen.getByText(frase)).toBeTruthy();
    }
  });

  it('⭐ is off by default, and the request says so', async () => {
    const atualizar = comAtualizar(() => Promise.resolve(resposta()));
    render(arvore());
    abrir();
    expect(opcaoBaixar().checked).toBe(false);
    expect(screen.queryByText(PODE_BAIXAR)).toBeNull();
    await clicar(confirmar());
    expect(atualizar.mock.calls).toEqual([[CONTA_A, { permitirBaixar: false }]]);
  });

  it('ticked: the warning shows, and the request may lower', async () => {
    const atualizar = comAtualizar(() => Promise.resolve(resposta()));
    render(arvore());
    abrir();
    fireEvent.click(opcaoBaixar());
    expect(screen.getByText(PODE_BAIXAR)).toBeTruthy();
    await clicar(confirmar());
    expect(atualizar.mock.calls).toEqual([[CONTA_A, { permitirBaixar: true }]]);
  });

  it('⭐ re-arms OFF on every open, after a request and after a plain close', async () => {
    const atualizar = comAtualizar(() => Promise.resolve(resposta()));
    render(arvore());
    abrir();
    fireEvent.click(opcaoBaixar());
    await clicar(confirmar());
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(dialogo()).toBeNull();

    abrir();
    expect(opcaoBaixar().checked).toBe(false);
    // The last answer belongs to the last opening.
    expect(screen.queryByText(FRASE_202)).toBeNull();

    fireEvent.click(opcaoBaixar());
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    abrir();
    expect(opcaoBaixar().checked).toBe(false);
    await clicar(confirmar());
    expect(atualizar.mock.calls.map(([, corpo]) => corpo)).toEqual([
      { permitirBaixar: true },
      { permitirBaixar: false },
    ]);
  });

  it('a retry after a failure, in the same opening, keeps the choice', async () => {
    let vez = 0;
    const atualizar = comAtualizar(() =>
      ++vez === 1
        ? Promise.reject(new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch')))
        : Promise.resolve(resposta()),
    );
    render(arvore());
    abrir();
    fireEvent.click(opcaoBaixar());
    await clicar(confirmar());
    expect(opcaoBaixar().checked).toBe(true);
    await clicar(confirmar());
    expect(atualizar.mock.calls.map(([, corpo]) => corpo)).toEqual([
      { permitirBaixar: true },
      { permitirBaixar: true },
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(FRASE_202);
  });
});

describe('AtualizarPrecosLi — while the request is in flight', () => {
  it('⭐ two clicks before the re-render are ONE request', async () => {
    const espera = adiada<RespostaAtualizacaoPrecoLi>();
    const atualizar = comAtualizar(() => espera.promessa);
    render(arvore());
    abrir();
    const botao = confirmar();
    await act(async () => {
      // Native clicks: `fireEvent` would flush a render between the two.
      botao.click();
      botao.click();
      await Promise.resolve();
    });
    expect(atualizar).toHaveBeenCalledTimes(1);
    await act(async () => {
      espera.resolver(resposta());
      await espera.promessa;
    });
    expect(screen.getByRole('status').textContent).toBe(FRASE_202);
  });

  it('⭐ the dialog cannot be closed, by any of its ways out, until the answer arrives', async () => {
    const espera = adiada<RespostaAtualizacaoPrecoLi>();
    comAtualizar(() => espera.promessa);
    const { baseElement } = render(arvore());
    const fora = () => baseElement.querySelector('.mantine-Modal-overlay')!;
    // The near misses first: with nothing in flight the same gestures close it.
    abrir();
    fireEvent.click(fora());
    expect(dialogo()).toBeNull();
    abrir();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(dialogo()).toBeNull();
    abrir();
    expect(baseElement.querySelector('.mantine-Modal-close')).not.toBeNull();
    await clicar(confirmar());

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(dialogo()).not.toBeNull();
    fireEvent.click(fora());
    expect(dialogo()).not.toBeNull();
    expect(baseElement.querySelector('.mantine-Modal-close')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Voltar' }).disabled).toBe(true);
    expect(opcaoBaixar().disabled).toBe(true);
    expect(confirmar().hasAttribute('data-loading')).toBe(true);

    await act(async () => {
      espera.resolver(resposta());
      await espera.promessa;
    });
    // Closable again once there is an answer to have read.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(dialogo()).toBeNull();
  });

  it('a key change mid-flight: the answer of conta A is never rendered on conta B', async () => {
    const espera = adiada<RespostaAtualizacaoPrecoLi>();
    comAtualizar(() => espera.promessa);
    const view = render(arvore(CONTA_A));
    abrir();
    await clicar(confirmar());
    view.rerender(arvore(CONTA_B));
    expect(dialogo()).toBeNull();
    await act(async () => {
      espera.resolver(resposta());
      await espera.promessa;
    });
    expect(screen.queryByText(FRASE_202)).toBeNull();
    abrir();
    expect(screen.queryByText(FRASE_202)).toBeNull();
    expect(confirmar().disabled).toBe(false);
  });
});

describe('AtualizarPrecosLi — what the answer shows', () => {
  it('⭐ a 202 is the backend’s own sentence, and nothing is left to confirm', async () => {
    render(arvore());
    abrir();
    await rodarTimers();
    await clicar(confirmar());
    await rodarTimers();
    expect(screen.getByRole('status').textContent).toBe(FRASE_202);
    expect(screen.queryByRole('button', { name: CONFIRMAR })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fechar' }));
  });

  it.each([
    ['the network', () => new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch'))],
    ['our deadline', () => new LojaIntegradaClientTempoEsgotadoError()],
    [
      'a 2xx this build cannot read',
      () => new LojaIntegradaClientRespostaInvalidaError('formato', 202, ['mensagem']),
    ],
    ['a codeless 500', () => new LojaIntegradaClientHttpError('x', 500, null)],
  ])('⭐ %s: the uncertain copy, whole', async (_caso, erro) => {
    comAtualizar(() => Promise.reject(erro()));
    render(arvore());
    abrir();
    await clicar(confirmar());
    expect(screen.getByRole('alert').textContent).toBe(INCERTA);
    expect(confirmar().disabled).toBe(false);
  });

  it.each([
    [409, CODIGO_ERRO_LI.reconcileEmAndamento],
    [409, CODIGO_ERRO_LI.precoDrenando],
    [409, CODIGO_ERRO_LI.contaSemTabelaNormal],
    [409, CODIGO_ERRO_LI.contaSemDeposito],
    [503, CODIGO_ERRO_LI.precoDesligado],
    [503, CODIGO_ERRO_LI.tarefasDesligadas],
  ])('a %i %s shows the backend’s sentence', async (status, code) => {
    const frase = `Frase do backend para ${code}.`;
    comAtualizar(() => Promise.reject(new LojaIntegradaClientHttpError(frase, status, code)));
    render(arvore());
    abrir();
    await clicar(confirmar());
    expect(screen.getByRole('alert').textContent).toBe(frase);
  });

  it('a session token that cannot be read asks for a new sign-in', async () => {
    comAtualizar(() => Promise.reject(new FirebaseError('auth/network-request-failed', 'x')));
    render(arvore());
    abrir();
    await clicar(confirmar());
    expect(screen.getByRole('alert').textContent).toMatch(/^Não foi possível confirmar sua sessão/);
  });

  it('⭐ an error that is not a failed call: the generic copy, the original on the console, nothing unhandled', async () => {
    const consola = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bug = new TypeError('boom');
    comAtualizar(() => Promise.reject(bug));
    render(arvore());
    abrir();
    await clicar(confirmar());
    expect(screen.getByRole('alert').textContent).toBe(
      'Não foi possível pedir a atualização de preços.',
    );
    expect(consola.mock.calls.some((args) => args.includes(bug))).toBe(true);
    await rodarTimers();
    expect(naoTratadas).toEqual([]);
  });
});

describe('AtualizarPrecosLi — no client', () => {
  it('a build that cannot reach the backend says why, and cannot confirm', () => {
    h.backend = { client: null, indisponivel: 'inseguro' };
    render(arvore());
    abrir();
    expect(confirmar().disabled).toBe(true);
    expect(screen.getByText(/NEXT_PUBLIC_LOJA_INTEGRADA_URL/)).toBeTruthy();
  });

  it('logged out: cannot confirm, and no build problem is invented', () => {
    h.backend = { client: null, indisponivel: null };
    render(arvore());
    abrir();
    expect(confirmar().disabled).toBe(true);
    expect(screen.queryByText(/NEXT_PUBLIC_LOJA_INTEGRADA_URL/)).toBeNull();
  });
});
