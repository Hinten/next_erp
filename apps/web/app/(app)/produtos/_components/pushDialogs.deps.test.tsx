import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';
import { INTERVALO_ACOMPANHAMENTO_MS } from '@/lib/marketplace/push/acompanhamento';
import type { PushAlvo } from '@/lib/marketplace/push/types';

/**
 * The three /produtos push dialogs hand the run EVERY channel client the page holds (master plan
 * step 12): `PushDeps` makes each field required, but a dialog that passed a literal `null` (or
 * dropped the hook) would still compile and give a LOGGED-IN operator that channel's "not logged
 * in" rows. Each client hook returns a distinct sentinel here, and the run each dialog calls is a
 * recording mock: nothing reaches Firestore or a backend.
 */

const h = vi.hoisted(() => ({
  ml: { canal: 'mercado-livre' },
  shopee: { canal: 'shopee' },
  li: { canal: 'loja-integrada', resultadosPrecos: vi.fn() },
  amazon: { canal: 'amazon' },
  db: { firestore: 'falso' },
  byId: new Map<string, unknown>(),
  estoque: vi.fn(),
  preco: vi.fn(),
  status: vi.fn(),
  /** Loja Integrada's pause, as its registry would clear it once the channel is implemented. */
  pausaLiLiberada: false,
}));

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => h.db }));
vi.mock('@/lib/data/useIntegracoes', () => ({
  useIntegracoes: () => ({ byId: h.byId, status: 'success' }),
}));
vi.mock('@/lib/marketplace/caps/AvisoCanaisNaoSuportados', () => ({
  AvisoCanaisNaoSuportados: () => null,
}));
vi.mock('@/lib/mercado-livre/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mercado-livre/client')>()),
  useMercadoLivreClient: () => h.ml,
}));
vi.mock('@/lib/shopee/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shopee/client')>()),
  useShopeeClient: () => h.shopee,
}));
vi.mock('@/lib/loja-integrada/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loja-integrada/client')>()),
  useLojaIntegradaClient: () => h.li,
}));
vi.mock('@/lib/amazon/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => h.amazon,
}));
vi.mock('@/lib/marketplace/estoque/enviarEstoqueRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/marketplace/estoque/enviarEstoqueRun')>()),
  enviarEstoqueParaMarketplaces: h.estoque,
}));
vi.mock('@/lib/marketplace/preco/enviarPrecoRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/marketplace/preco/enviarPrecoRun')>()),
  enviarPrecoParaMarketplaces: h.preco,
}));
vi.mock('@/lib/marketplace/anuncioStatus/pausarAnunciosRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/marketplace/anuncioStatus/pausarAnunciosRun')>()),
  definirStatusParaMarketplaces: h.status,
}));
vi.mock('@/lib/marketplace/anuncioStatus/registry', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/marketplace/anuncioStatus/registry')>();
  return {
    ...real,
    suporteAnuncioStatusDoCanal: (tipo: IntegracaoTipo) =>
      h.pausaLiLiberada && tipo === INTEGRACAO_TIPO.lojaIntegrada
        ? { suportado: true }
        : real.suporteAnuncioStatusDoCanal(tipo),
  };
});

const { EnviarEstoqueDialog } = await import('./EnviarEstoqueDialog');
const { EnviarPrecoDialog } = await import('./EnviarPrecoDialog');
const { PausarAnunciosDialog } = await import('./PausarAnunciosDialog');

const ALVOS: readonly PushAlvo[] = [
  { produtoId: 'p1', produtoNome: 'Camiseta', integracoesComProduto: ['c1'] },
];

describe('the /produtos push dialogs hand the run every channel client', () => {
  it.each([
    [
      'Enviar estoque',
      h.estoque,
      <EnviarEstoqueDialog key="e" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
    [
      'Enviar preços',
      h.preco,
      <EnviarPrecoDialog key="p" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
    [
      'Pausar anúncios',
      h.status,
      <PausarAnunciosDialog key="s" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
  ] as const)(
    '%s: deps carry the Mercado Livre, Shopee, Loja Integrada AND Amazon clients — never a null',
    async (botao, run: ReturnType<typeof vi.fn>, dialogo: ReactElement) => {
      run.mockReset();
      run.mockResolvedValue({ rows: [], cancelado: false });
      render(<MantineTestProvider>{dialogo}</MantineTestProvider>);

      fireEvent.click(screen.getByRole('button', { name: botao }));

      await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      const [, , runDeps] = run.mock.calls[0] ?? [];
      expect((runDeps as { deps: unknown }).deps).toStrictEqual({
        mercadoLivre: h.ml,
        shopee: h.shopee,
        lojaIntegrada: h.li,
        amazon: h.amazon,
      });
      expect((runDeps as { db: unknown }).db).toBe(h.db);
    },
  );
});

describe('the /produtos push dialogs paint a row in its conta’s registered colour', () => {
  it.each([
    [
      'Enviar estoque',
      h.estoque,
      <EnviarEstoqueDialog key="e" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
    [
      'Enviar preços',
      h.preco,
      <EnviarPrecoDialog key="p" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
    [
      'Pausar anúncios',
      h.status,
      <PausarAnunciosDialog key="s" opened alvos={ALVOS} onClose={() => undefined} />,
    ],
  ] as const)('%s', async (botao, run: ReturnType<typeof vi.fn>, dialogo: ReactElement) => {
    h.byId.set('c1', { cor: 0x2196f3, tipo: INTEGRACAO_TIPO.shopee });
    run.mockReset();
    run.mockResolvedValue({
      rows: [
        {
          key: 'p1:c1:1',
          produtoId: 'p1',
          produtoNome: 'Camiseta',
          integracaoId: 'c1',
          integracaoNome: 'Loja azul',
          anuncioId: 'A1',
          linkDocId: null,
          outcome: 'enviado',
          motivo: null,
          mensagem: 'Feito.',
        },
      ],
      cancelado: false,
    });
    render(<MantineTestProvider>{dialogo}</MantineTestProvider>);

    fireEvent.click(screen.getByRole('button', { name: botao }));

    const badge = (await screen.findByText('Loja azul')).closest<HTMLElement>(
      '.mantine-Badge-root',
    );
    expect(badge?.style.backgroundColor).toBe('rgb(33, 150, 243)');
  });
});

/**
 * A Loja Integrada row is only QUEUED by the push: "Enviar preços" asks what its send did. The
 * stock dialog shows the same kind of row, and nobody saves a stock send's result.
 */
describe('the results of the queued sends', () => {
  const CHAVE = `preco-${'a'.repeat(64)}`;
  const naFila = (key: string, extra: object) => ({
    key,
    produtoId: key,
    produtoNome: 'Camiseta',
    integracaoId: 'c1',
    integracaoNome: 'Loja',
    anuncioId: null,
    linkDocId: null,
    outcome: 'enfileirado',
    motivo: null,
    mensagem: 'Na fila.',
    ...extra,
  });

  const abrirEEnviar = async (
    botao: string,
    run: ReturnType<typeof vi.fn>,
    dialogo: ReactElement,
  ) => {
    vi.useFakeTimers();
    h.li.resultadosPrecos.mockReset();
    h.li.resultadosPrecos.mockResolvedValue({
      resultados: [
        {
          chave: CHAVE,
          situacao: 'enviado',
          motivo: 'nenhum',
          mensagem: 'Enviado e conferido na loja: preço de R$ 10,00 para R$ 12,00.',
          precoAnterior: 10,
          preco: 12,
        },
      ],
    });
    run.mockReset();
    run.mockResolvedValue({
      rows: [naFila('li', { chaveResultado: CHAVE }), naFila('outro-canal', {})],
      cancelado: false,
    });
    render(<MantineTestProvider>{dialogo}</MantineTestProvider>);
    fireEvent.click(screen.getByRole('button', { name: botao }));
    // The run ends in a render of its own; only then does the following start.
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(INTERVALO_ACOMPANHAMENTO_MS));
    await act(() => vi.advanceTimersByTimeAsync(INTERVALO_ACOMPANHAMENTO_MS));
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('⭐ Enviar preços: the row with a key turns into its result; another channel’s stays queued', async () => {
    await abrirEEnviar(
      'Enviar preços',
      h.preco,
      <EnviarPrecoDialog opened alvos={ALVOS} onClose={() => undefined} />,
    );
    // One question answered every row it could ask for: the second interval asks nothing.
    expect(h.li.resultadosPrecos.mock.calls.map(([chaves]) => chaves as unknown)).toEqual([
      [CHAVE],
    ]);
    expect(screen.getByText('Enviados 1 · Enfileirados 1 · Pulados 0 · Falhas 0')).toBeTruthy();
    expect(screen.getByTestId('envio-preco-row-li').textContent).toContain('conferido na loja');
    expect(screen.getByTestId('envio-preco-row-outro-canal').textContent).toContain('Enfileirado');
  });

  it('NEAR MISS — Enviar estoque asks nothing', async () => {
    await abrirEEnviar(
      'Enviar estoque',
      h.estoque,
      <EnviarEstoqueDialog opened alvos={ALVOS} onClose={() => undefined} />,
    );
    expect(h.li.resultadosPrecos).not.toHaveBeenCalled();
    expect(screen.getByText('Enviados 0 · Enfileirados 2 · Pulados 0 · Falhas 0')).toBeTruthy();
  });
});

/**
 * "Enviar preços" never lowers a price nobody asked to lower (owner decision, 2026-12-07): one
 * tick governs every channel of the run, so it starts OFF.
 */
describe('"Enviar preços" on /produtos: the options the dialog opens with', () => {
  const abrir = () => {
    h.preco.mockReset();
    h.preco.mockResolvedValue({ rows: [], cancelado: false });
    return render(
      <MantineTestProvider>
        <EnviarPrecoDialog opened alvos={ALVOS} onClose={() => undefined} />
      </MantineTestProvider>,
    );
  };
  const baixar = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /^Permitir baixar/ });
  const enviar = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));
    await waitFor(() => expect(h.preco).toHaveBeenCalledTimes(1));
    return h.preco.mock.calls[0]?.[1] as unknown;
  };

  it('opens with lowering OFF and hidden produtos ON, and an untouched run sends exactly that', async () => {
    abrir();
    expect(baixar().checked).toBe(false);
    expect(await enviar()).toStrictEqual({ baixarPreco: false, incluirNaoPublicados: true });
  });

  it('NEAR MISS — ticked, the run may lower, and only that option changed', async () => {
    abrir();
    fireEvent.click(baixar());
    expect(await enviar()).toStrictEqual({ baixarPreco: true, incluirNaoPublicados: true });
  });

  it('a tick never leaks into the next run: a fresh mount opens OFF again', () => {
    const primeira = abrir();
    fireEvent.click(baixar());
    expect(baixar().checked).toBe(true);
    primeira.unmount();
    abrir();
    expect(baixar().checked).toBe(false);
  });
});

describe('"Pausar anúncios" on /produtos: the sentence about the Loja Integrada queue', () => {
  const FRASE = 'Na Loja Integrada a pausa entra na fila e leva alguns minutos.';

  /** The dialog over one produto per entry, each with the contas it names. */
  const mostra = (liberada: boolean, contas: readonly string[][]): boolean => {
    h.pausaLiLiberada = liberada;
    h.byId.clear();
    h.byId.set('conta-li', { tipo: INTEGRACAO_TIPO.lojaIntegrada });
    h.byId.set('conta-li-inativa', { tipo: INTEGRACAO_TIPO.lojaIntegrada, ativo: false });
    h.byId.set('conta-shopee', { tipo: INTEGRACAO_TIPO.shopee });
    const alvos = contas.map((integracoesComProduto, i) => ({
      produtoId: `prod-${String(i)}`,
      produtoNome: 'Camisa Exemplo',
      integracoesComProduto,
    }));
    render(
      <MantineTestProvider>
        <PausarAnunciosDialog opened alvos={alvos} onClose={() => undefined} />
      </MantineTestProvider>,
    );
    // The dialog is really there, so a missing sentence is not an empty screen.
    expect(screen.getByRole('button', { name: 'Pausar anúncios' })).toBeDefined();
    return screen.queryByText(FRASE) !== null;
  };

  it.each<[string, boolean, string[][], boolean]>([
    ['the channel not implemented, with one of its contas selected', false, [['conta-li']], false],
    ['implemented, with one of its contas selected', true, [['conta-li']], true],
    [
      'implemented, and only the second produto names it',
      true,
      [['conta-shopee'], ['conta-shopee', 'conta-li']],
      true,
    ],
    ['implemented, and no selected produto names one', true, [['conta-shopee']], false],
    ['implemented, and the only one it names is inactive', true, [['conta-li-inativa']], false],
    ['implemented, and the conta it names is unknown', true, [['conta-apagada']], false],
  ])('%s', (_caso, liberada, contas, esperado) => {
    expect(mostra(liberada, contas)).toBe(esperado);
  });
});
