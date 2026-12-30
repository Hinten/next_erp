/**
 * The card of one "Atualizar preços na loja" request: what it shows at each stage, which run it
 * asks about, and what it falls back to. The sentences are `andamentoPreco.test.ts`'s; every
 * answer here is invented.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAUSA_DESCARTE_PRECO_LI,
  ETAPA_ATUALIZACAO_PRECO_LI,
  MOTIVO_PARADA_PRECO_LI,
  SITUACAO_ATUALIZACAO_PRECO_LI,
  type AndamentoAtualizacaoPrecoLi,
} from '@delfrance/schemas';

import {
  andamentoPrecoLiFalso as andamento,
  enviosPrecoLiFalsos as envios,
} from '@/lib/testing/andamentoPrecoLiFalso';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  backend: null as unknown as import('@/lib/loja-integrada/client').EstadoBackendLojaIntegrada,
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => h.backend,
}));

const { NOTA_RESULTADO_ATUALIZACAO_PRECO_LI } = await import('./CartaoAtualizacaoPrecoLi');
const { RecibosAtualizacaoPrecoLi } = await import('./RecibosAtualizacaoPrecoLi');
const { LojaIntegradaClientHttpError, LojaIntegradaClientNetworkError } =
  await import('@/lib/loja-integrada/client');

const CONTA = { id: 'conta-falsa', nome: 'Conta Falsa' };
const RUN = 'estoque-reconcile-preco-falsa';
const RECIBO = {
  conta: CONTA,
  recebidoEmMs: 1_700_000_000_000,
  resposta: {
    execucaoId: RUN,
    modo: 'on',
    permitirBaixar: false,
    chamadas: true,
    mensagem: 'Frase do backend.',
  },
} as const;

const andamentoPrecos = vi.fn();
const responder = (atualizacao: AndamentoAtualizacaoPrecoLi | null) =>
  andamentoPrecos.mockResolvedValue({ atualizacao });
const perguntas = () => andamentoPrecos.mock.calls.map(([conta, id]) => [conta, id] as unknown[]);

beforeEach(() => {
  andamentoPrecos.mockReset();
  h.backend = { client: lojaIntegradaClientFalso({ andamentoPrecos }), indisponivel: null };
});

function montar(o: { recibo?: boolean; dispensados?: readonly string[] } = {}) {
  const onDispensar = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <RecibosAtualizacaoPrecoLi
          collapsed={false}
          recibos={o.recibo === false ? [] : [RECIBO]}
          selecionadas={[CONTA]}
          dispensados={new Set(o.dispensados ?? [])}
          onDispensar={onDispensar}
        />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  return onDispensar;
}

describe('with this tab’s receipt', () => {
  it('⭐ sending: the badge, the bar in preços, and ONE card for a conta asked and ticked', async () => {
    responder(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.enviando,
        permitirBaixar: true,
        envios: envios({ total: 8, enviados: 2, pendentes: 6 }),
      }),
    );
    montar();
    expect(await screen.findByText('Enviando')).toBeTruthy();
    const barra = screen.getByRole('progressbar', { name: '2 de 8 preços com resultado' });
    expect(barra.getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByText('Pode baixar preços')).toBeTruthy();
    expect(screen.getAllByText('Conta Falsa')).toHaveLength(1);
    expect(perguntas()).toEqual([['conta-falsa', RUN]]);
  });

  it.each([
    [
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo,
        etapa: ETAPA_ATUALIZACAO_PRECO_LI.erp,
      }),
      'Conferindo',
    ],
    [
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.concluida,
        envios: envios({ total: 1, enviados: 1 }),
      }),
      'Concluída',
    ],
    [
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.descartada,
        causaDescarte: CAUSA_DESCARTE_PRECO_LI.outraExecucao,
      }),
      'Descartada',
    ],
    [
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.parada,
        motivoParada: MOTIVO_PARADA_PRECO_LI.naoComecou,
      }),
      'Parada',
    ],
  ])('shows each situation by name (%#)', async (resposta, selo) => {
    responder(resposta);
    montar();
    expect(await screen.findByText(selo)).toBeTruthy();
    expect(screen.queryByText('Na fila')).toBeNull();
  });

  it('⭐ a dropped request says that nothing was sent', async () => {
    responder(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.descartada,
        causaDescarte: CAUSA_DESCARTE_PRECO_LI.outraExecucao,
      }),
    );
    montar();
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Outra conferência começou antes.*nenhum preço foi enviado/,
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('⚠️ a backend older than the route: the receipt stays, with the id to look for', async () => {
    andamentoPrecos.mockRejectedValue(new LojaIntegradaClientHttpError('404', 404, null));
    montar();
    expect(await screen.findByText(NOTA_RESULTADO_ATUALIZACAO_PRECO_LI)).toBeTruthy();
    expect(screen.getByText(RUN)).toBeTruthy();
    expect(screen.getByText('Frase do backend.')).toBeTruthy();
  });

  it('a passing failure keeps the receipt and offers the retry, which reads again', async () => {
    andamentoPrecos.mockRejectedValueOnce(
      new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch')),
    );
    responder(andamento({ situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo }));
    montar();
    expect(await screen.findByText(/continua no servidor/)).toBeTruthy();
    expect(screen.getByText('Na fila')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /tentar/i }));
    expect(await screen.findByText('Conferindo')).toBeTruthy();
  });
});

describe('a ticked conta with no receipt', () => {
  it('⭐ shows the conta’s newest request, asked for by no id; the X hides THAT run', async () => {
    responder(andamento({ situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo }));
    const onDispensar = montar({ recibo: false });
    expect(await screen.findByText('Conferindo')).toBeTruthy();
    expect(perguntas()).toEqual([['conta-falsa', null]]);
    fireEvent.click(
      screen.getByRole('button', { name: 'Dispensar Atualizar preços na loja de Conta Falsa' }),
    );
    expect(onDispensar.mock.calls).toEqual([['conta-falsa', RUN]]);
  });

  it('nothing recorded, or a hidden run ⇒ no card; NEAR-MISS: another run hidden ⇒ the card', async () => {
    responder(andamento({ situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo }));
    montar({ recibo: false, dispensados: [RUN] });
    await vi.waitFor(() => expect(andamentoPrecos).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByText('Conta Falsa')).toBeNull();
    montar({ recibo: false, dispensados: ['outra'] });
    expect(await screen.findByText('Conta Falsa')).toBeTruthy();
  });
});
