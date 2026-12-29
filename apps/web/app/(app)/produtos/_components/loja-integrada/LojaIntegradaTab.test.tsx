import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FirebaseError, initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { SectionTabs } from '@delfrance/ui';

import { chaveAnuncioLi } from '@/lib/loja-integrada/useAnuncioLi';
import type { LojaIntegradaClient, MotivoBackendLiIndisponivel } from '@/lib/loja-integrada/client';
import { mensagemBackendIndisponivel } from '@/lib/loja-integrada/erros';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { FILHO_LI, PAI_LI, respostaAnuncioLiFalsa } from '@/lib/testing/respostaAnuncioLiFalsa';

import { LojaIntegradaTab, type LojaIntegradaTabProps } from './LojaIntegradaTab';

/**
 * The produto's Loja Integrada tab (master plan step 11): when a store may be asked at all, and
 * which contas get a card. The card itself is `CartaoAnuncioLi.test.tsx`. The contas come through
 * the app's real shared read, with Firestore doubled at its one call.
 */

interface Conta {
  readonly id: string;
  readonly tipo: number;
  readonly nome: string;
  readonly ativo: boolean;
}
interface Dubles {
  client: LojaIntegradaClient | null;
  indisponivel: MotivoBackendLiIndisponivel | null;
  bits: Set<bigint>;
  lendoBits: boolean;
  lerContas: () => Promise<readonly Conta[]>;
  leiturasDeContas: number;
}
const h = vi.hoisted(
  (): Dubles => ({
    client: null,
    indisponivel: null,
    bits: new Set(),
    lendoBits: false,
    lerContas: () => Promise.resolve([]),
    leiturasDeContas: 0,
  }),
);
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs: async () => {
    h.leiturasDeContas += 1;
    return { docs: (await h.lerContas()).map(({ id, ...dados }) => ({ id, data: () => dados })) };
  },
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useBackendLojaIntegrada: () => ({ client: h.client, indisponivel: h.indisponivel }),
  useLojaIntegradaClient: () => h.client,
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: h.bits.has(bit), loading: h.lendoBits }),
}));

const db = getFirestore(initializeApp({ projectId: 'demo-aba-li' }, 'aba-li'), 'default');
const loja = (id: string, nome: string, over: Partial<Conta> = {}): Conta => ({
  id,
  nome,
  tipo: INTEGRACAO_TIPO.lojaIntegrada,
  ativo: true,
  ...over,
});
const DUAS = [loja('conta-1', 'Loja Exemplo'), loja('conta-2', 'Loja Dois')];
const PRINCIPAL = { paiId: null, nome: 'Camisa Exemplo', sku: 'SKU-A' };

const anuncio = vi.fn<LojaIntegradaClient['anuncio']>();
let qc: QueryClient;

beforeEach(() => {
  h.client = lojaIntegradaClientFalso({ anuncio });
  h.indisponivel = null;
  h.bits = new Set([PERM.integracao.read]);
  h.lendoBits = false;
  h.lerContas = () => Promise.resolve(DUAS);
  h.leiturasDeContas = 0;
  anuncio.mockReset().mockResolvedValue(respostaAnuncioLiFalsa());
  qc = new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 } },
  });
});
afterEach(() => qc.clear());

const aba = (over: Partial<LojaIntegradaTabProps> = {}) => (
  <LojaIntegradaTab
    produtoId={PAI_LI}
    db={db}
    produto={PRINCIPAL}
    filhos={[{ id: FILHO_LI, nome: 'Camisa Exemplo M', sku: 'SKU-A-M' }]}
    produtoSujoForaDoFormulario={false}
    {...over}
  />
);
const arvore = (conteudo: ReactNode) => (
  <MantineTestProvider>
    <QueryClientProvider client={qc}>{conteudo}</QueryClientProvider>
  </MantineTestProvider>
);
function montar(over?: Partial<LojaIntegradaTabProps>) {
  const { rerender } = render(arvore(aba(over)));
  return (outros?: Partial<LojaIntegradaTabProps>) => rerender(arvore(aba(outros)));
}

const temCartao = () => screen.queryByRole('status', { name: 'Situação do anúncio' }) !== null;
const abas = () => screen.queryAllByRole('tab').map((t) => t.textContent);
/** Every read the tab could start has started. */
const nadaLido = async () => {
  await act(async () => {});
  expect(h.leiturasDeContas).toBe(0);
  expect(anuncio).not.toHaveBeenCalled();
};

describe('before any store is asked', () => {
  it('nothing is read until the tab is opened', async () => {
    render(
      arvore(
        <SectionTabs
          sections={['Dados gerais', 'Loja Integrada']}
          contents={{ 'Dados gerais': <div>dados</div>, 'Loja Integrada': aba() }}
        />,
      ),
    );
    expect(screen.getByTestId('li-tab-placeholder')).toBeDefined();
    await nadaLido();
    fireEvent.click(screen.getByRole('tab', { name: 'Loja Integrada' }));
    await waitFor(() => expect(temCartao()).toBe(true));
    expect(anuncio.mock.calls).toEqual([['conta-1', PAI_LI]]);
  });

  it('the produto still loading: a loader, then its card', async () => {
    const mudar = montar({ produto: undefined });
    expect(screen.getByRole('status', { name: 'Carregando o produto' })).toBeDefined();
    await nadaLido();
    mudar();
    await waitFor(() => expect(temCartao()).toBe(true));
  });

  it.each([
    ['who may read the contas', [PERM.integracao.read]],
    ['who may not: the link needs no permission', []],
  ])('a variation’s page leads to the main product and reads nothing, for %s', async (_c, bits) => {
    h.bits = new Set(bits);
    montar({ produto: { ...PRINCIPAL, paiId: 'prod-raiz' } });
    expect(screen.getByRole('alert').textContent).toBe(
      'O anúncio da Loja Integrada fica no produto principal. Abrir o produto principal',
    );
    expect(
      screen.getByRole('link', { name: 'Abrir o produto principal' }).getAttribute('href'),
    ).toBe('/produtos/prod-raiz/editar');
    await nadaLido();
  });

  it('without the read permission: which one is missing, and nothing is read', async () => {
    // Every other bit of the card is no help.
    h.bits = new Set([PERM.integracao.write, PERM.produto.read, PERM.produto.delete]);
    h.lendoBits = true;
    const mudar = montar();
    expect(screen.getByRole('status', { name: 'Carregando as permissões' })).toBeDefined();
    expect(screen.queryByText(/o seu cargo precisa/)).toBeNull();
    await nadaLido();
    h.lendoBits = false;
    mudar();
    expect(
      screen.getByText(
        'Para ver os anúncios da Loja Integrada, o seu cargo precisa da permissão de leitura de ' +
          'Integrações.',
      ),
    ).toBeDefined();
    await nadaLido();
  });

  it('without the read permission in such a build: the permission is what to ask for', async () => {
    h.bits = new Set();
    h.client = null;
    h.indisponivel = 'inseguro';
    montar();
    expect(screen.getByText(/o seu cargo precisa da permissão de leitura/)).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    await nadaLido();
  });

  it('a build that cannot reach the backend says why, and nothing is read', async () => {
    h.client = null;
    h.indisponivel = 'inseguro';
    montar();
    expect(screen.getByRole('alert').textContent).toBe(mensagemBackendIndisponivel('inseguro'));
    await nadaLido();
  });
});

describe('which contas get a card', () => {
  it('a loader while they are read; a read that failed can be asked again', async () => {
    h.lerContas = () => Promise.reject(new FirebaseError('unavailable', 'offline'));
    montar();
    expect(screen.getByRole('status', { name: 'Carregando as contas' })).toBeDefined();
    expect(
      await screen.findByText('Não foi possível ler as contas da Loja Integrada.'),
    ).toBeDefined();
    expect(screen.queryByRole('status', { name: 'Carregando as contas' })).toBeNull();
    expect(screen.queryByText(/Nenhuma conta ativa/)).toBeNull();
    h.lerContas = () => Promise.resolve(DUAS);
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(temCartao()).toBe(true));
  });

  it('a later read of the contas that fails keeps the cards', async () => {
    montar();
    await waitFor(() => expect(temCartao()).toBe(true));
    h.lerContas = () => Promise.reject(new FirebaseError('unavailable', 'offline'));
    // One more timer than the read itself: that is when its end reaches the screen.
    await act(async () => {
      await qc.refetchQueries({ queryKey: ['integracoes'] });
      await new Promise((pronto) => setTimeout(pronto, 0));
    });
    expect(qc.getQueryState(['integracoes'])?.status).toBe('error');
    expect(temCartao()).toBe(true);
    expect(abas()).toEqual(['Loja Exemplo', 'Loja Dois']);
  });

  it('only the active contas of this channel, by name', async () => {
    h.lerContas = () =>
      Promise.resolve([
        loja('conta-0', 'Loja Parada', { ativo: false }),
        ...DUAS,
        loja('conta-3', 'Outro Canal', { tipo: INTEGRACAO_TIPO.shopee }),
        // A raw document that does not say whether it is active.
        loja('conta-4', 'Loja Sem Estado', { ativo: undefined }),
      ]);
    montar();
    await waitFor(() => expect(temCartao()).toBe(true));
    expect(abas()).toEqual(['Loja Exemplo', 'Loja Dois']);
  });

  it('none of them: said so, with the way to the contas', async () => {
    h.lerContas = () =>
      Promise.resolve([
        loja('conta-0', 'Loja Parada', { ativo: false }),
        loja('conta-3', 'Outro Canal', { tipo: INTEGRACAO_TIPO.shopee }),
      ]);
    montar();
    expect(await screen.findByText(/Nenhuma conta ativa da Loja Integrada\./)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Ver em Canais de venda' }).getAttribute('href')).toBe(
      '/canais/loja-integrada',
    );
    expect(abas()).toEqual([]);
    expect(anuncio).not.toHaveBeenCalled();
  });

  it('a conta’s card is read when its tab is opened, not before', async () => {
    montar();
    await waitFor(() => expect(temCartao()).toBe(true));
    expect(anuncio.mock.calls).toEqual([['conta-1', PAI_LI]]);
    expect(screen.getByTestId('li-conta-placeholder-conta-2')).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'Loja Dois' }));
    await waitFor(() => expect(anuncio).toHaveBeenLastCalledWith('conta-2', PAI_LI));
    expect(anuncio).toHaveBeenCalledTimes(2);
  });

  it('the card names the product and its variation as the page does', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Ver itens' }));
    const linhas = screen.getAllByRole('row').map((r) => r.textContent);
    expect(linhas).toEqual([
      'ItemSKUNa loja',
      'Camisa ExemploSKU-AProduto 500',
      'Camisa Exemplo MSKU-A-MProduto 501',
    ]);
  });

  it('another produto starts over: nothing of the last one stays on screen', async () => {
    const mudar = montar();
    fireEvent.click(await screen.findByRole('tab', { name: 'Loja Dois' }));
    await waitFor(() => expect(anuncio).toHaveBeenLastCalledWith('conta-2', PAI_LI));
    // Already read, so nothing on screen waits for a request.
    for (const conta of DUAS) {
      qc.setQueryData(chaveAnuncioLi(conta.id, 'prod-outro'), respostaAnuncioLiFalsa());
    }
    mudar({ produtoId: 'prod-outro' });
    expect(screen.getByRole('tab', { name: 'Loja Exemplo' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });
});
