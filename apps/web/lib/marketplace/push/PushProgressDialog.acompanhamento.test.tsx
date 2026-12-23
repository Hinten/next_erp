import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';

import {
  type AcompanhamentoDoEnvio,
  INTERVALO_ACOMPANHAMENTO_MS,
  LIMITE_ACOMPANHAMENTO_MS,
} from './acompanhamento';
import { PushProgressDialog } from './PushProgressDialog';
import type { PushOutcome, PushRowBase } from './types';

/**
 * The dialog following the rows a run only queued. The clock is fake: nothing
 * here waits, and the number of questions asked is exact.
 */

type Consultar = AcompanhamentoDoEnvio<PushRowBase>['consultar'];

const linha = (n: number, outcome: PushOutcome = 'enfileirado', mensagem = 'Na fila.') =>
  ({
    key: `p${String(n)}`,
    produtoId: `p${String(n)}`,
    produtoNome: 'Camiseta',
    integracaoId: 'c1',
    integracaoNome: 'Loja',
    anuncioId: null,
    linkDocId: null,
    outcome,
    motivo: null,
    mensagem,
  }) satisfies PushRowBase;

const AGUARDANDO = 'Aguardando o resultado';
const CONTINUAR = { name: 'Continuar acompanhando' };
const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const umaPergunta = () => passar(INTERVALO_ACOMPANHAMENTO_MS);
const textoDe = (n: number) => screen.getByTestId(`linha-p${String(n)}`).textContent;

/** Render, click, and let the run end with `rows`. */
async function enviar(rows: PushRowBase[], consultar?: Consultar) {
  const onClose = vi.fn();
  const tela = render(
    <MantineTestProvider>
      <PushProgressDialog<PushRowBase, null>
        opened
        onClose={onClose}
        titulo="Enviando"
        rotuloAcao="Enviar"
        testIdPrefix="linha-"
        descricao="descrição"
        totalAlvos={1}
        opcaoInicial={null}
        renderOpcao={() => null}
        integracoesPorId={new Map()}
        executar={() => Promise.resolve({ rows, cancelado: false })}
        {...(consultar === undefined
          ? {}
          : {
              acompanhar: {
                pendente: (r: PushRowBase) => r.outcome === 'enfileirado',
                consultar,
                aviso: 'Aviso do canal.',
              },
            })}
      />
    </MantineTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  await passar(0);
  return { ...tela, onClose };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PushProgressDialog — following the queued rows', () => {
  it('⭐ each row turns into its result by itself, the summary with it, and the asking ends', async () => {
    const consultar = vi
      .fn<Consultar>()
      .mockResolvedValueOnce({ linhas: [], falhou: false })
      .mockResolvedValueOnce({ linhas: [linha(2, 'enviado', 'De 10 para 12.')], falhou: false })
      .mockResolvedValueOnce({ linhas: [linha(1, 'pulado', 'Já está igual.')], falhou: false });
    await enviar([linha(1), linha(2), linha(3, 'enviado', 'Outro canal.')], consultar);

    expect(screen.getByText('Enviados 1 · Enfileirados 2 · Pulados 0 · Falhas 0')).toBeTruthy();
    expect(screen.getAllByLabelText(AGUARDANDO)).toHaveLength(2);
    expect(screen.getByText(/Aviso do canal\. Você pode fechar esta janela/)).toBeTruthy();
    // Nothing is asked on the click itself.
    expect(consultar).not.toHaveBeenCalled();

    await umaPergunta();
    expect(consultar.mock.calls[0]?.[0].map((r) => r.key)).toEqual(['p1', 'p2']);

    await umaPergunta();
    expect(textoDe(2)).toContain('De 10 para 12.');
    expect(screen.getByText('Enviados 2 · Enfileirados 1 · Pulados 0 · Falhas 0')).toBeTruthy();

    await umaPergunta();
    // Only the row still pending is asked for.
    expect(consultar.mock.calls[2]?.[0].map((r) => r.key)).toEqual(['p1']);
    expect(screen.getByText('Enviados 2 · Pulados 1 · Falhas 0')).toBeTruthy();
    expect(screen.queryByLabelText(AGUARDANDO)).toBeNull();
    expect(textoDe(3)).toContain('Outro canal.');

    await passar(LIMITE_ACOMPANHAMENTO_MS);
    expect(consultar).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', CONTINUAR)).toBeNull();
  });

  it('⭐ NEAR MISS — a dialog that passes no `acompanhar` keeps "Enfileirado" and waits for nothing', async () => {
    await enviar([linha(1)]);
    await passar(LIMITE_ACOMPANHAMENTO_MS);
    expect(textoDe(1)).toContain('Enfileirado');
    expect(screen.queryByLabelText(AGUARDANDO)).toBeNull();
    expect(screen.queryByText(/fechar esta janela/)).toBeNull();
  });

  it('a run with nothing pending never asks', async () => {
    const consultar = vi.fn<Consultar>();
    await enviar([linha(1, 'enviado'), linha(2, 'falha')], consultar);
    await passar(LIMITE_ACOMPANHAMENTO_MS);
    expect(consultar).not.toHaveBeenCalled();
  });

  it('it can be closed while waiting, and closing stops the questions and drops the one in flight', async () => {
    const sinais: AbortSignal[] = [];
    const consultar = vi.fn<Consultar>((_rows, signal) => {
      sinais.push(signal);
      return new Promise(() => undefined);
    });
    const { onClose, unmount } = await enviar([linha(1)], consultar);
    await umaPergunta();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(sinais.map((s) => s.aborted)).toEqual([true]);
    await passar(LIMITE_ACOMPANHAMENTO_MS);
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it('never two questions at once: a slow answer delays the next one', async () => {
    let responder = (): void => undefined;
    const consultar = vi.fn<Consultar>(
      () =>
        new Promise((resolve) => {
          responder = () => resolve({ linhas: [], falhou: false });
        }),
    );
    await enviar([linha(1)], consultar);
    await umaPergunta();
    await passar(4 * INTERVALO_ACOMPANHAMENTO_MS);
    expect(consultar).toHaveBeenCalledTimes(1);
    responder();
    await umaPergunta();
    expect(consultar).toHaveBeenCalledTimes(2);
  });

  it('a question with no answer says so and is asked again', async () => {
    const consultar = vi
      .fn<Consultar>()
      .mockResolvedValueOnce({ linhas: [], falhou: true })
      .mockResolvedValue({ linhas: [], falhou: false });
    await enviar([linha(1)], consultar);
    await umaPergunta();
    expect(screen.getByText(/Não foi possível consultar o resultado agora/)).toBeTruthy();
    await umaPergunta();
    expect(screen.queryByText(/Não foi possível consultar o resultado agora/)).toBeNull();
  });

  it('⭐ after 15 minutes it stops, never claims an outcome, and goes on only when asked to', async () => {
    const consultar = vi.fn<Consultar>().mockResolvedValue({ linhas: [], falhou: false });
    await enviar([linha(1), linha(2, 'enviado')], consultar);
    await passar(LIMITE_ACOMPANHAMENTO_MS);
    const perguntas = consultar.mock.calls.length;
    expect(perguntas).toBe(LIMITE_ACOMPANHAMENTO_MS / INTERVALO_ACOMPANHAMENTO_MS);

    await passar(LIMITE_ACOMPANHAMENTO_MS);
    expect(consultar).toHaveBeenCalledTimes(perguntas);
    expect(textoDe(1)).toContain('Enfileirado');
    expect(screen.queryByLabelText(AGUARDANDO)).toBeNull();
    expect(screen.getByText(/Ainda sem resultado para 1 envio\(s\)/)).toBeTruthy();

    consultar.mockResolvedValue({ linhas: [linha(1, 'enviado', 'Agora sim.')], falhou: false });
    fireEvent.click(screen.getByRole('button', CONTINUAR));
    expect(screen.getAllByLabelText(AGUARDANDO)).toHaveLength(1);
    await umaPergunta();
    expect(textoDe(1)).toContain('Agora sim.');
    expect(screen.queryByRole('button', CONTINUAR)).toBeNull();
  });
});
