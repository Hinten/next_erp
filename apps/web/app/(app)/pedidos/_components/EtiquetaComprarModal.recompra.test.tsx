import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { deferred } from '@delfrance/data/testing';
import {
  FreightLabelTerminalError,
  FreightNotFoundError,
  FreightServerError,
  type FreightSituacaoEtiquetaResult,
  FreightSubstituicaoRecusadaError,
  FreightTimeoutError,
  FreightValidationError,
} from '@delfrance/integrations-freight-br/http-client';

import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  comprar: vi.fn(),
  situacaoEtiqueta: vi.fn(),
  erro: vi.fn(),
  aviso: vi.fn(),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/loja-integrada/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loja-integrada/client')>()),
  useLojaIntegradaClient: () => null,
}));
vi.mock('@/lib/freight/client', () => {
  // One client for the whole test, like the real memoised one.
  const client = {
    comprar: h.comprar,
    situacaoEtiqueta: h.situacaoEtiqueta,
    conta: () => Promise.resolve({ balance: { balance: 500 } }),
    agencias: () => Promise.resolve({ agencies: [] }),
  };
  return { useFreightClient: () => client };
});
vi.mock('./etiquetaActions', () => ({
  resolveEtiquetaCartInput: () =>
    Promise.resolve({
      ok: true,
      intFreteId: 'INT-1',
      payload: { service: 3 },
      remetente: { estado: null, cidade: null },
      reverso: false,
      agenciasPadrao: [],
    }),
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showErrorNotification: h.erro,
  showCopyableNotification: h.aviso,
}));

import { decidirEtiquetaAnterior } from './EtiquetaAnterior';
import { EtiquetaComprarModal } from './EtiquetaComprarModal';

const CONFIRMO = 'Confirmo a compra de uma nova etiqueta';
const leitura = (
  situacao: FreightSituacaoEtiquetaResult['situacao'],
  extra: Partial<FreightSituacaoEtiquetaResult> = {},
): FreightSituacaoEtiquetaResult => ({
  printLabelId: 'old-label',
  situacao,
  tracking: 'OLD1BR',
  impedimento: null,
  ...extra,
});

function abrir({ recompra = true, needsPostedConfirm = true } = {}) {
  const onClose = vi.fn();
  render(
    // `retryDelay` too: the modal's reads carry their own `retry` predicate.
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })}
    >
      <MantineTestProvider>
        <EtiquetaComprarModal
          opened
          onClose={onClose}
          pedido={{ numero: 42, freteInicial: { printLabelId: 'old-label' } } as never}
          pedidoId="PED-1"
          intFreteId="INT-1"
          needsPostedConfirm={needsPostedConfirm}
          recompra={recompra}
        />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  return { onClose };
}
const botao = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name });
const habilitado = async (name: string) => {
  await waitFor(() => expect(botao(name)?.disabled).toBe(false));
  return botao(name)!;
};
const semBotaoDeCompra = () => {
  expect(botao('Comprar nova etiqueta')).toBeNull();
  expect(botao('Comprar etiqueta')).toBeNull();
  expect(botao('Continuar compra')).toBeNull();
};

beforeEach(() => {
  vi.resetAllMocks();
  h.comprar.mockResolvedValue({ printUrl: 'https://example.com/l', tracking: 'NEW1BR' });
  h.situacaoEtiqueta.mockResolvedValue(leitura('cancelada'));
});

describe('EtiquetaComprarModal — buying over a dead label', () => {
  it.each([
    ['cancelada', 'Etiqueta atual cancelada'],
    ['expirada', 'Etiqueta atual expirada'],
  ] as const)('⭐ %s: names the old label and buys only after the tick', async (s, titulo) => {
    h.situacaoEtiqueta.mockResolvedValue(leitura(s));
    abrir();
    expect(await screen.findByText(titulo)).toBeDefined();
    expect(screen.getByText(/A etiqueta OLD1BR está/)).toBeDefined();
    // One confirmation, not two: the posted-label tick would ask the same thing.
    expect(screen.queryByLabelText('Estou ciente do risco')).toBeNull();

    // Everything else is ready, and the button still waits for the tick.
    await screen.findByText(/500,00/);
    const comprar = botao('Comprar nova etiqueta')!;
    expect(comprar.disabled).toBe(true);
    fireEvent.click(comprar);
    expect(h.comprar).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText(CONFIRMO));
    fireEvent.click(await habilitado('Comprar nova etiqueta'));
    expect(await screen.findByText(/NEW1BR/)).toBeDefined();
    expect(h.comprar.mock.calls).toEqual([
      ['INT-1', 'PED-1', { service: 3 }, 'old-label', { substituirEtiqueta: 'old-label' }],
    ]);
  });

  it('while the situation is being read there is no buy button', async () => {
    const resposta = deferred<FreightSituacaoEtiquetaResult>();
    h.situacaoEtiqueta.mockReturnValue(resposta.promise);
    abrir();
    await screen.findByText(/500,00/);
    expect(screen.getByText(/Consultando a etiqueta atual/)).toBeDefined();
    semBotaoDeCompra();
    resposta.resolve(leitura('cancelada'));
    expect(await screen.findByLabelText(CONFIRMO)).toBeDefined();
  });

  it.each([
    ['ativa', /continua válida/],
    ['postada', /já foi postada/],
    ['suspensa', /está suspensa/],
    ['indefinida', /não informou a situação/],
  ] as const)('NEAR-MISS: %s offers nothing to buy', async (s, texto) => {
    h.situacaoEtiqueta.mockResolvedValue(leitura(s));
    abrir();
    expect(await screen.findByText(texto)).toBeDefined();
    semBotaoDeCompra();
    expect(screen.queryByLabelText(CONFIRMO)).toBeNull();
  });

  it('NEAR-MISS: a cancelled label on a pedido that may not ship offers nothing', async () => {
    h.situacaoEtiqueta.mockResolvedValue(
      leitura('cancelada', { impedimento: 'O pedido está cancelado.' }),
    );
    abrir();
    expect(await screen.findByText('O pedido está cancelado.')).toBeDefined();
    semBotaoDeCompra();
  });

  it.each([
    ['a refusal', new FreightServerError('Melhor Envio fora do ar', 502, null)],
    ['a backend without the route', new FreightNotFoundError('HTTP 404', null)],
  ])('NEAR-MISS: unreadable (%s) offers no buy, and can be asked again', async (_r, erro) => {
    h.situacaoEtiqueta.mockRejectedValueOnce(erro).mockRejectedValueOnce(erro);
    abrir();
    const denovo = await screen.findByRole('button', { name: 'Consultar de novo' });
    semBotaoDeCompra();
    fireEvent.click(denovo);
    expect(await screen.findByLabelText(CONFIRMO)).toBeDefined();
  });

  it.each([
    ['nao-paga', /não foi paga/],
    ['nao-gerada', /já foi paga/],
  ] as const)('%s: resumes that label — never a replacement', async (s, texto) => {
    h.situacaoEtiqueta.mockResolvedValue(leitura(s));
    abrir();
    expect(await screen.findByText(texto)).toBeDefined();
    fireEvent.click(await habilitado('Continuar compra'));
    await waitFor(() => expect(h.comprar).toHaveBeenCalledTimes(1));
    expect(h.comprar.mock.calls[0]).toEqual(['INT-1', 'PED-1', { service: 3 }, 'old-label']);
  });

  it('⭐ a refused payment asks again, and then resumes the NEW label instead of replacing', async () => {
    h.comprar.mockRejectedValueOnce(new FreightValidationError('sem saldo', {}, null));
    h.situacaoEtiqueta
      .mockResolvedValueOnce(leitura('cancelada'))
      .mockResolvedValueOnce(leitura('nao-paga', { printLabelId: 'new-label', tracking: null }));
    abrir();
    fireEvent.click(await screen.findByLabelText(CONFIRMO));
    fireEvent.click(await habilitado('Comprar nova etiqueta'));
    fireEvent.click(await habilitado('Continuar compra'));
    await waitFor(() => expect(h.comprar).toHaveBeenCalledTimes(2));
    expect(h.comprar.mock.calls[1]).toHaveLength(4);
    expect(h.erro).toHaveBeenCalledTimes(1);
  });

  it('⚠️ a tick never carries over to ANOTHER cancelled label', async () => {
    h.comprar.mockRejectedValueOnce(new FreightValidationError('x', {}, null));
    h.situacaoEtiqueta
      .mockResolvedValueOnce(leitura('cancelada'))
      .mockResolvedValueOnce(leitura('cancelada', { printLabelId: 'third', tracking: 'THIRD1BR' }));
    abrir();
    fireEvent.click(await screen.findByLabelText(CONFIRMO));
    fireEvent.click(await habilitado('Comprar nova etiqueta'));
    expect(await screen.findByText(/THIRD1BR/)).toBeDefined();
    expect(screen.getByLabelText<HTMLInputElement>(CONFIRMO).checked).toBe(false);
    await waitFor(() => expect(botao('Comprar nova etiqueta')?.disabled).toBe(true));
  });

  it.each([
    [
      'a refused replacement',
      new FreightSubstituicaoRecusadaError('A etiqueta mudou.', null),
      'Etiqueta não substituída',
    ],
    [
      'an unknown outcome',
      new FreightTimeoutError('x', { origem: 'prazo', timeoutMs: 1, operacao: 'comprar' }),
      'Tempo esgotado ao comprar etiqueta',
    ],
  ])('%s closes the window — no button left to click again', async (_r, erro, title) => {
    h.comprar.mockRejectedValueOnce(erro);
    const { onClose } = abrir();
    fireEvent.click(await screen.findByLabelText(CONFIRMO));
    fireEvent.click(await habilitado('Comprar nova etiqueta'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(h.aviso).toHaveBeenCalledWith(expect.objectContaining({ title }));
  });

  it('an ordinary buy that meets a dead label turns into the same confirmation', async () => {
    h.comprar.mockRejectedValueOnce(new FreightLabelTerminalError('x', 'canceled', null));
    abrir({ recompra: false, needsPostedConfirm: false });
    fireEvent.click(await habilitado('Comprar etiqueta'));
    fireEvent.click(await screen.findByLabelText(CONFIRMO));
    fireEvent.click(await habilitado('Comprar nova etiqueta'));
    await waitFor(() => expect(h.comprar).toHaveBeenCalledTimes(2));
    expect(h.comprar.mock.calls[1]?.[4]).toEqual({ substituirEtiqueta: 'old-label' });
  });

  it('NEAR-MISS: an ordinary first buy never asks about a label', async () => {
    abrir({ recompra: false, needsPostedConfirm: false });
    fireEvent.click(await habilitado('Comprar etiqueta'));
    await waitFor(() => expect(h.comprar).toHaveBeenCalledTimes(1));
    expect(h.situacaoEtiqueta).not.toHaveBeenCalled();
    expect(h.comprar.mock.calls[0]).toHaveLength(4);
  });
});

describe('decidirEtiquetaAnterior', () => {
  it('a pedido with no label is an ordinary buy, unless the pedido itself forbids it', () => {
    const semEtiqueta = { printLabelId: null, tracking: null } as const;
    expect(decidirEtiquetaAnterior(leitura(null, semEtiqueta)).tipo).toBe('livre');
    expect(
      decidirEtiquetaAnterior(leitura(null, { ...semEtiqueta, impedimento: 'não' })).tipo,
    ).toBe('bloquear');
  });

  it('NEAR-MISS: a label with no situation blocks', () => {
    expect(decidirEtiquetaAnterior(leitura(null)).tipo).toBe('bloquear');
  });
});
