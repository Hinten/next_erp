import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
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
  li: { canal: 'loja-integrada' },
  amazon: { canal: 'amazon' },
  db: { firestore: 'falso' },
  byId: new Map<string, unknown>(),
  estoque: vi.fn(),
  preco: vi.fn(),
  status: vi.fn(),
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
