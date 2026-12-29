import { Activity, type ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACAO_ANUNCIO_LI, type RespostaAnuncioLi } from '@delfrance/schemas';

import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { respostaAnuncioLiFalsa } from '@/lib/testing/respostaAnuncioLiFalsa';

import { INTERVALO_CARTAO_LI_MS } from './anuncio';
import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  type LojaIntegradaClient,
} from './client';
import { chaveAnuncioLi, useAnuncioLi, type LeituraDoAnuncioLi } from './useAnuncioLi';

/**
 * How the listing card is read (master plan step 11), over the app's own query defaults and a client
 * whose answers the test hands out one by one. No request leaves this file.
 */

const sessao = vi.hoisted((): { client: LojaIntegradaClient | null } => ({ client: null }));

vi.mock('./client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useLojaIntegradaClient: () => sessao.client,
}));

/** `n` tells one answer from another. */
const cartao = (n: number, emAndamento = false): RespostaAnuncioLi =>
  respostaAnuncioLiFalsa({ emAndamento, mensagem: `Resposta ${String(n)}.` });

interface Pedido {
  readonly ids: readonly [string, string];
  readonly responder: (card: RespostaAnuncioLi) => Promise<void>;
  readonly falhar: (err: Error) => Promise<void>;
}

/** Every `anuncio` call waits here until the test answers it. */
let pedidos: Pedido[] = [];
const anuncio: LojaIntegradaClient['anuncio'] = (contaId, produtoId) =>
  new Promise<RespostaAnuncioLi>((resolve, reject) => {
    pedidos.push({
      ids: [contaId, produtoId],
      responder: (card) => passar(0, () => resolve(card)),
      falhar: (err) => passar(0, () => reject(err)),
    });
  });

/** Do `antes`, then let `ms` go by and React catch up. */
const passar = (ms: number, antes: () => void = () => undefined) =>
  act(async () => {
    antes();
    await vi.advanceTimersByTimeAsync(ms);
  });

/** The pedido number `n`, counted from 1. */
function pedido(n: number): Pedido {
  const p = pedidos[n - 1];
  if (p === undefined) throw new Error(`só ${String(pedidos.length)} leituras foram pedidas`);
  return p;
}

let qc: QueryClient;

beforeEach(() => {
  vi.useFakeTimers();
  pedidos = [];
  sessao.client = lojaIntegradaClientFalso({ anuncio });
  qc = new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS });
});
afterEach(() => {
  onlineManager.setOnline(true);
  qc.clear();
  vi.useRealTimers();
});

/** The hook under a tab that can hide, as the product page hides its own. */
async function abrir(contaId = 'conta-1', produtoId = 'prod-pai') {
  let atual: LeituraDoAnuncioLi | undefined;
  function Sonda() {
    atual = useAnuncioLi(contaId, produtoId);
    return null;
  }
  const arvore = (filho: ReactNode, aba: 'visible' | 'hidden') => (
    <QueryClientProvider client={qc}>
      <Activity mode={aba}>{filho}</Activity>
    </QueryClientProvider>
  );
  const tela = render(arvore(<Sonda />, 'visible'));
  await passar(0);
  return {
    get atual(): LeituraDoAnuncioLi {
      if (atual === undefined) throw new Error('o hook não renderizou');
      return atual;
    },
    aba: (modo: 'visible' | 'hidden') => {
      tela.rerender(arvore(<Sonda />, modo));
      return passar(0);
    },
    fechar: tela.unmount,
  };
}

/** Ask for a read, as a click does, and see how it ends without waiting for it. */
async function pedirReleitura(aba: { readonly atual: LeituraDoAnuncioLi }) {
  const fim: { valor?: Awaited<ReturnType<LeituraDoAnuncioLi['reler']>> } = {};
  await passar(0, () => {
    void aba.atual.reler().then((v) => {
      fim.valor = v;
    });
  });
  return fim;
}

describe('useAnuncioLi: when it reads', () => {
  it('once for an idle card, by both ids, and again on the next opening', async () => {
    const aba = await abrir();
    expect(aba.atual).toMatchObject({ card: undefined, lidoEm: 0, erro: null });
    expect(pedido(1).ids).toEqual(['conta-1', 'prod-pai']);

    await pedido(1).responder(cartao(1));
    expect(aba.atual).toMatchObject({ card: cartao(1), lidoEm: Date.now() });

    // Closed and opened at once: well inside the app's own 30 s of freshness.
    aba.fechar();
    const outra = await abrir();
    expect(outra.atual.card).toEqual(cartao(1));
    await pedido(2).responder(cartao(2));
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(2);
    expect(outra.atual.card).toEqual(cartao(2));
  });

  it('every 10 s while a job runs, and never after its end', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1, true));
    await passar(INTERVALO_CARTAO_LI_MS - 1);
    expect(pedidos).toHaveLength(1);
    await passar(1);
    expect(pedidos).toHaveLength(2);
    // An outage in the middle does not stop it, and the card stays.
    await pedido(2).falhar(new LojaIntegradaClientNetworkError());
    expect(aba.atual.card).toEqual(cartao(1, true));
    await passar(INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(3);

    await pedido(3).responder(cartao(3));
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(3);
    expect(aba.atual).toMatchObject({ card: cartao(3), erro: null });
  });

  it('a hidden tab does not poll, and showing it reads at once', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1, true));
    await aba.aba('hidden');
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(1);
    await aba.aba('visible');
    expect(pedidos).toHaveLength(2);
  });

  it('a first read that failed is not repeated by itself', async () => {
    const aba = await abrir();
    const err = new LojaIntegradaClientHttpError('Frase do backend.', 503, null);
    await pedido(1).falhar(err);
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(1);
    expect(aba.atual).toMatchObject({ card: undefined, lidoEm: 0 });
    expect(aba.atual.erro).toBe(err);
  });

  it('a connection that comes back reads nothing by itself', async () => {
    await abrir();
    await pedido(1).responder(cartao(1));
    await passar(0, () => onlineManager.setOnline(false));
    await passar(0, () => onlineManager.setOnline(true));
    expect(pedidos).toHaveLength(1);
  });

  it('with nobody logged in, never', async () => {
    sessao.client = null;
    const aba = await abrir();
    expect(pedidos).toHaveLength(0);
    expect(aba.atual.card).toBeUndefined();
  });
});

describe('useAnuncioLi: reler', () => {
  it('waits for its own read: a poll that left before it never answers for it', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1, true));
    await passar(INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(2);

    const fim = await pedirReleitura(aba);
    expect(pedidos).toHaveLength(3);
    await pedido(2).responder(cartao(2));
    expect(fim.valor).toBeUndefined();
    expect(aba.atual.card).toEqual(cartao(1, true));

    await passar(5);
    await pedido(3).responder(cartao(3));
    expect(fim.valor).toEqual({ card: cartao(3), em: Date.now() });
    expect(aba.atual).toMatchObject({ card: cartao(3), lidoEm: Date.now() });
  });

  it('a read that failed is no card, although the old one stays on screen', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1));
    const { lidoEm } = aba.atual;

    await passar(5);
    const fim = await pedirReleitura(aba);
    const err = new LojaIntegradaClientHttpError('Frase do backend.', 503, null);
    await pedido(2).falhar(err);

    expect(fim.valor).toEqual({ card: null, em: lidoEm });
    expect(aba.atual).toMatchObject({ card: cartao(1), lidoEm });
    expect(aba.atual.erro).toBe(err);
  });

  it('comes back while the browser is offline', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1));
    await passar(0, () => onlineManager.setOnline(false));

    const fim = await pedirReleitura(aba);
    expect(pedidos).toHaveLength(2);
    await pedido(2).falhar(new LojaIntegradaClientNetworkError(new TypeError('sem rede')));
    expect(fim.valor?.card).toBeNull();
  });

  it('a tab hidden meanwhile still waits for the answer, and gets the new card', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1));
    const fim = await pedirReleitura(aba);
    await aba.aba('hidden');
    await passar(100);
    expect(fim.valor).toBeUndefined();

    await pedido(2).responder(cartao(2));
    expect(fim.valor?.card).toEqual(cartao(2));
    await aba.aba('visible');
    expect(aba.atual.card).toEqual(cartao(2));
  });
});

describe('useAnuncioLi: guardar', () => {
  it('shows what the click said, polls from it, and drops the poll that left before it', async () => {
    const aba = await abrir();
    await pedido(1).responder(cartao(1, true));
    await passar(INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(2);

    const acao = ACAO_ANUNCIO_LI.pausar;
    await passar(0, () => void aba.atual.guardar((card) => ({ ...card, acao })));
    expect(aba.atual.card).toEqual({ ...cartao(1, true), acao });
    // The older answer lands now, on nobody's card.
    await pedido(2).responder(cartao(2));
    expect(aba.atual.card).toEqual({ ...cartao(1, true), acao });

    await passar(INTERVALO_CARTAO_LI_MS);
    expect(pedidos).toHaveLength(3);
  });

  it('with no card on screen it invents none', async () => {
    const aba = await abrir();
    await pedido(1).falhar(new LojaIntegradaClientNetworkError());
    const atualizar = vi.fn((card: RespostaAnuncioLi) => card);
    await passar(0, () => void aba.atual.guardar(atualizar));
    expect(atualizar).not.toHaveBeenCalled();
    expect(aba.atual.card).toBeUndefined();
  });

  it('two products of one conta keep their own cards', async () => {
    const um = await abrir('conta-1', 'prod-pai');
    const outro = await abrir('conta-1', 'prod-outro');
    expect(pedidos.map((p) => p.ids[1])).toEqual(['prod-pai', 'prod-outro']);
    await pedido(1).responder(cartao(1));
    expect(outro.atual.card).toBeUndefined();
    await pedido(2).responder(cartao(2));
    expect([um.atual.card, outro.atual.card]).toEqual([cartao(1), cartao(2)]);
  });

  it('two contas of one product keep their own cards', async () => {
    const uma = await abrir('conta-1');
    const outra = await abrir('conta-2');
    expect(pedidos.map((p) => p.ids[0])).toEqual(['conta-1', 'conta-2']);
    await pedido(1).responder(cartao(1));
    await pedido(2).responder(cartao(2));
    await passar(0, () => void uma.atual.guardar(() => cartao(3)));
    expect([uma.atual.card, outra.atual.card]).toEqual([cartao(3), cartao(2)]);
    expect(qc.getQueryData(chaveAnuncioLi('conta-2', 'prod-pai'))).toEqual(cartao(2));
  });
});
