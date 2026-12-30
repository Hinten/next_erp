import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import type { CollectionReference, DocumentReference, Query } from 'firebase/firestore';
import { RESULTADO_ENVIO_ESTOQUE_AMAZON, VIA_ENVIO_ESTOQUE_AMAZON } from '@delfrance/schemas';

import { LIMITE_FILHOS_FAMILIA_AMAZON } from '@/lib/amazon/familia';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { MantineTestProvider } from '@/lib/testing/mantine';

/**
 * The family page's view (PRs 11-c2 and 11-c3) over its real reads: Firestore is doubled at
 * `getDoc` and `getDocs`, the refs are real, and the app's query defaults apply. Every fixture is
 * invented.
 */

type Doc = { id: string; dados: Record<string, unknown> };

const h = vi.hoisted(() => ({
  produtos: new Map<string, Record<string, unknown>>(),
  filhos: [] as { id: string; dados: Record<string, unknown> }[],
  particoes: new Map<string, { id: string; dados: Record<string, unknown> }[]>(),
  doCache: false,
  falha: null as Error | null,
  /** Produto ids missing from an offline cache: the SDK rejects their read `unavailable`. */
  semRede: new Set<string>(),
  /** Produto ids the server HAS, and a damaged cache reports as deleted (`fromCache: false`). */
  cacheDanificado: new Set<string>(),
  lidos: [] as string[],
  lidasParticoes: [] as string[],
  busca: '',
  router: { replace: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => h.router,
  useSearchParams: () => new URLSearchParams(h.busca),
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: async (ref: DocumentReference) => {
    const id = ref.path.split('/')[1] ?? '';
    h.lidos.push(id);
    if (h.falha !== null) throw h.falha;
    if (h.semRede.has(id)) throw new FirebaseError('unavailable', 'the client is offline');
    const dados = h.produtos.get(id);
    return { exists: () => dados !== undefined, data: () => dados, metadata: { fromCache: false } };
  },
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      get: (ref: DocumentReference) =>
        Promise.resolve({ exists: () => h.cacheDanificado.has(ref.path.split('/')[1] ?? '') }),
    }),
  getDocs: async (alvo: Query | CollectionReference) => {
    const produtoId =
      alvo.type === 'query' ? null : ((alvo as CollectionReference).path.split('/')[1] ?? '');
    const docs = produtoId === null ? h.filhos : (h.particoes.get(produtoId) ?? []);
    if (produtoId !== null) h.lidasParticoes.push(produtoId);
    return {
      docs: docs.map((d) => ({ id: d.id, data: () => d.dados })),
      metadata: { fromCache: h.doCache },
    };
  },
}));
vi.mock('@/lib/firebase/client', async () => {
  const app = await import('firebase/app');
  const fs = await import('firebase/firestore');
  const db = fs.getFirestore(
    app.initializeApp({ projectId: 'demo-familia' }, 'familia-view'),
    'default',
  );
  return { getFirebaseFirestore: () => db };
});

const { FamiliaAmazonView } = await import('./FamiliaAmazonView');

const link = (sku: string, conta = 'conta-1', extra: Record<string, unknown> = {}): Doc => ({
  id: `l-${sku}-${conta}`,
  dados: { contaAmazonOuterRef: `documents/integracao/${conta}`, sku, ...extra },
});
const RECUSADO_2 = {
  via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
  emMs: 1_800_000_000_000,
  quantidade: 3,
  resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado,
  submissionId: 'sub-1',
  problemas: [1, 2].map((n) => ({
    code: `TESTE-${String(n)}`,
    message: 'Teste',
    severity: 'ERROR',
  })),
};

function mostrar(id = 'raiz', contaId = 'conta-1') {
  const client = new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 } },
  });
  render(
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <FamiliaAmazonView id={id} contaId={contaId} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

const linha = (ids: string) => screen.findByTestId(`amazon-familia-linha-${ids}`);
const problemasDe = async (ids: string) =>
  (await linha(ids)).querySelector('[data-testid="problemas-da-linha"]')?.textContent;

beforeEach(() => {
  h.produtos = new Map([
    ['raiz', { nome: 'Produto raiz', paiId: null }],
    ['f1', { nome: 'Filho 1', paiId: 'raiz' }],
  ]);
  h.filhos = [
    { id: 'f1', dados: { nome: 'Filho 1', paiId: 'raiz', ordem: 1 } },
    { id: 'f2', dados: { nome: 'Filho 2', paiId: 'raiz', ordem: 2 } },
  ];
  h.particoes = new Map([
    ['f1', [link('SKU-1', 'conta-1', { envioEstoqueAmazon: RECUSADO_2 })]],
    ['f2', [link('SKU-2', 'conta-2')]],
  ]);
  h.doCache = false;
  h.falha = null;
  h.semRede = new Set();
  h.cacheDanificado = new Set();
  h.lidos = [];
  h.lidasParticoes = [];
  h.busca = '';
  h.router.replace.mockClear();
});
afterEach(cleanup);

describe('FamiliaAmazonView', () => {
  it('the family lists the parent and every child, each with an issue count', async () => {
    mostrar();
    expect(await screen.findByRole('heading', { name: 'Produto raiz' })).toBeTruthy();
    expect(screen.getByText('Anúncios na Amazon · Conta conta-1')).toBeTruthy();
    expect(await problemasDe('raiz')).toBe('Problemas: 0');
    expect(await problemasDe('f1')).toBe('Problemas: 2');
    expect(screen.getAllByTestId(/^amazon-familia-linha-/).map((l) => l.dataset.testid)).toEqual([
      'amazon-familia-linha-raiz',
      'amazon-familia-linha-f1',
      'amazon-familia-linha-f2',
    ]);
  });

  it('roles: a family\'s root reads "Pai" and its children "Variação"; a produto with no child reads "Produto"', async () => {
    mostrar();
    expect(within(await linha('raiz')).getByText('Pai')).toBeTruthy();
    expect(within(await linha('f1')).getByText('Variação')).toBeTruthy();
    expect(screen.queryByText(/^Forma ilegível/)).toBeNull();
    cleanup();
    h.filhos = [];
    mostrar();
    expect(within(await linha('raiz')).getByText('Produto')).toBeTruthy();
    expect(within(await linha('raiz')).queryByText('Pai')).toBeNull();
  });

  it('NEAR-MISS: one child and no pointer ⇒ the "Forma ilegível" banner, each produto on its own row', async () => {
    h.filhos = h.filhos.slice(0, 1);
    mostrar();
    expect(await screen.findByText(/^Forma ilegível: /)).toBeTruthy();
    expect(within(await linha('f1')).getByText('Variação')).toBeTruthy();
  });

  it('while reading, and while moving a child to its root, the page shows only the loader', async () => {
    mostrar('f1');
    const carregando = { name: 'Carregando os anúncios guardados da família' };
    expect(screen.getByRole('status', carregando)).toBeTruthy();
    await waitFor(() =>
      expect(h.router.replace).toHaveBeenCalledWith('/produtos/raiz/amazon/conta-1?produto=f1'),
    );
    expect(screen.getByRole('status', carregando)).toBeTruthy();
    expect(screen.queryByTestId(/^amazon-familia-linha-/)).toBeNull();
  });

  it('opening a child with ?sku= moves to its root keeping the SKU', async () => {
    h.busca = 'sku=SKU-9';
    mostrar('f1');
    await waitFor(() =>
      expect(h.router.replace).toHaveBeenCalledWith(
        '/produtos/raiz/amazon/conta-1?produto=f1&sku=SKU-9',
      ),
    );
  });

  it('a family with no doc of this conta, read from the server ⇒ "Nenhum anúncio"', async () => {
    h.particoes.clear();
    mostrar();
    expect(await screen.findByText('Nenhum anúncio desta conta nesta família.')).toBeTruthy();
    expect(screen.queryByText(/Lista não conferida/)).toBeNull();
  });

  it('NEAR-MISS: the same empty answer from the cache never says "Nenhum anúncio"', async () => {
    h.particoes.clear();
    h.doCache = true;
    mostrar();
    expect(await screen.findByText(/^Lista não conferida com o servidor/)).toBeTruthy();
    expect(screen.queryByText(/Nenhum anúncio/)).toBeNull();
  });

  it(`more than ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} children ⇒ the banner, and "empty" only among the produtos read`, async () => {
    h.particoes.clear();
    h.filhos = Array.from({ length: LIMITE_FILHOS_FAMILIA_AMAZON + 1 }, (_, i) => ({
      id: `g${String(i + 10)}`,
      dados: { nome: `Filho ${String(i + 10)}`, paiId: 'raiz' },
    }));
    mostrar();
    expect(
      await screen.findByText('A família tem mais de 50 filhos; só os 50 primeiros estão aqui.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Nenhum anúncio desta conta nesta família entre os produtos lidos.'),
    ).toBeTruthy();
  });

  it('an empty answer beside a produto only the cache answered, with no doc ⇒ "empty" only among the produtos read', async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: null, filhoUnicoId: 'fora' });
    h.semRede = new Set(['fora']);
    h.filhos = [];
    h.particoes.clear();
    mostrar();
    expect(
      await screen.findByText('Nenhum anúncio desta conta nesta família entre os produtos lidos.'),
    ).toBeTruthy();
    expect(screen.queryByText('Nenhum anúncio desta conta nesta família.')).toBeNull();
  });

  it('the opened child missing from the children read, and only the cache answered for it ⇒ the warning, and its partition never read', async () => {
    h.busca = 'produto=f9&sku=SKU-9';
    h.semRede = new Set(['f9']);
    mostrar();
    expect(
      await screen.findByText('O produto aberto não veio na lista de filhos. (produto f9)'),
    ).toBeTruthy();
    expect(h.lidos).toEqual(['raiz', 'f9']);
    expect(h.lidasParticoes).not.toContain('f9');
  });

  it('NEAR-MISS: the opened child in the list ⇒ no warning', async () => {
    h.busca = 'produto=f1';
    mostrar();
    await linha('f1');
    expect(screen.queryByText(/não veio na lista de filhos/)).toBeNull();
  });

  it("a sole member outside the children read that only the cache answered, with no doc ⇒ the member's warning", async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: null, filhoUnicoId: 'fora' });
    h.semRede = new Set(['fora']);
    mostrar();
    expect(
      await screen.findByText(
        'O membro único indicado não veio na lista de filhos; seus anúncios não estão aqui. (produto fora)',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/aponta para outro produto/)).toBeNull();
  });

  it('a sole member outside the children read, proven a child of the root ⇒ merged into the root row, with the "pode estar incompleta" note', async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: null, filhoUnicoId: 'fora' });
    h.produtos.set('fora', { paiId: 'raiz' });
    h.filhos = [];
    h.particoes.set('fora', [link('SKU-7')]);
    mostrar();
    expect(
      await screen.findByText(
        'A família pode estar incompleta: um filho não veio na leitura por nome.',
      ),
    ).toBeTruthy();
    const unica = await linha('raiz+fora');
    expect(within(unica).getByText('Pai e membro único')).toBeTruthy();
    expect(unica.textContent).toContain('SKU-7');
    expect(screen.queryByText(/não veio na lista de filhos/)).toBeNull();
    expect(screen.queryByText(/^Forma ilegível/)).toBeNull();
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it(`NEAR-MISS: the same proven member beside more than ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} children ⇒ only the limit banner, no "pode estar incompleta" note`, async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: null, filhoUnicoId: 'fora' });
    h.produtos.set('fora', { paiId: 'raiz' });
    h.filhos = Array.from({ length: LIMITE_FILHOS_FAMILIA_AMAZON + 1 }, (_, i) => ({
      id: `g${String(i + 10)}`,
      dados: { nome: `Filho ${String(i + 10)}`, paiId: 'raiz' },
    }));
    mostrar();
    expect(
      await screen.findByText('A família tem mais de 50 filhos; só os 50 primeiros estão aqui.'),
    ).toBeTruthy();
    expect(await linha('fora')).toBeTruthy();
    expect(screen.queryByText(/pode estar incompleta/)).toBeNull();
  });

  it('a sole-member pointer to a produto of another root ⇒ "aponta para outro produto", nothing merged, its partition never read', async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: null, filhoUnicoId: 'fora' });
    h.produtos.set('fora', { nome: 'Fora', paiId: 'outra' });
    h.particoes.set('fora', [link('SKU-7')]);
    mostrar();
    expect(
      await screen.findByText(
        'Forma ilegível: filhoUnicoId aponta para outro produto. (produto fora)',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/não veio na lista de filhos/)).toBeNull();
    expect(screen.queryByText(/pode estar incompleta/)).toBeNull();
    expect(screen.queryByTestId('amazon-familia-linha-fora')).toBeNull();
    expect(document.body.textContent).not.toContain('SKU-7');
    expect(h.lidasParticoes).not.toContain('fora');
  });

  it('NEAR-MISS: a ?produto= naming a produto of another root ⇒ ignored: no note at all', async () => {
    h.busca = 'produto=x';
    h.produtos.set('x', { nome: 'Outro', paiId: 'outra' });
    mostrar();
    await linha('f2');
    expect(h.lidos).toEqual(['raiz', 'x']);
    expect(
      screen.queryByText(/não veio na lista de filhos|pode estar incompleta|aponta para outro/),
    ).toBeNull();
    expect(h.lidasParticoes).not.toContain('x');
  });

  it('a family emptied of this conta whose missed child was proven ⇒ "empty" only among the produtos read, beside the note', async () => {
    h.busca = 'produto=f9';
    h.produtos.set('f9', { paiId: 'raiz' });
    h.particoes.clear();
    mostrar();
    expect(
      await screen.findByText('Nenhum anúncio desta conta nesta família entre os produtos lidos.'),
    ).toBeTruthy();
    expect(screen.queryByText('Nenhum anúncio desta conta nesta família.')).toBeNull();
    expect(screen.getByText(/^A família pode estar incompleta/)).toBeTruthy();
    expect(h.lidasParticoes).toContain('f9');
  });

  it('NEAR-MISS: the same empty family with the opened child in the children read ⇒ "Nenhum anúncio" with no qualifier', async () => {
    h.busca = 'produto=f1';
    h.particoes.clear();
    mostrar();
    expect(await screen.findByText('Nenhum anúncio desta conta nesta família.')).toBeTruthy();
    expect(screen.queryByText(/entre os produtos lidos|pode estar incompleta/)).toBeNull();
  });

  it('a bad address says so and reads nothing', async () => {
    mostrar('raiz', 'conta/1');
    expect(await screen.findByText('Endereço inválido.')).toBeTruthy();
    expect(h.lidos).toEqual([]);
  });

  it('NEAR-MISS: a produto the server says does not exist ⇒ "Produto não encontrado."', async () => {
    mostrar('nada');
    expect(await screen.findByText('Produto não encontrado.')).toBeTruthy();
  });

  it('a produto or parent hidden by a damaged cache ⇒ it exists, never "não encontrado" nor "Sem conexão"', async () => {
    h.produtos.delete('raiz');
    h.cacheDanificado = new Set(['raiz']);
    for (const [aberto, doPai] of [
      ['raiz', false],
      ['f1', true],
    ] as const) {
      mostrar(aberto);
      expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
      expect(screen.queryByText('Não foi possível abrir o pai deste produto.') !== null).toBe(
        doPai,
      );
      expect(screen.queryByText(/não (foi )?encontrado|Sem conexão/)).toBeNull();
      cleanup();
    }
  });

  it('offline with no cached produto, or no cached parent ⇒ "Sem conexão" naming which, with a retry, never "não encontrado"', async () => {
    for (const [aberto, texto] of [
      ['raiz', 'Sem conexão: não foi possível conferir o produto.'],
      ['f1', 'Sem conexão: não foi possível conferir o pai deste produto.'],
    ] as const) {
      h.semRede = new Set(['raiz']);
      mostrar(aberto);
      expect(await screen.findByText(texto)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
      expect(screen.queryByText(/não encontrado/)).toBeNull();
      cleanup();
    }
  });

  it('any other read error ⇒ the generic message, which names no Amazon call', async () => {
    h.falha = new FirebaseError('internal', 'falha de teste');
    mostrar();
    expect(
      await screen.findByText(/^Não foi possível ler os anúncios guardados desta família\./),
    ).toBeTruthy();
  });

  it('a refused read ⇒ an error with a retry that reads again, never "não encontrado"', async () => {
    h.falha = new FirebaseError('permission-denied', 'Missing or insufficient permissions.');
    mostrar();
    expect(await screen.findByText(/seu usuário não tem permissão/)).toBeTruthy();
    expect(screen.queryByText(/não encontrado/)).toBeNull();
    const lidos = h.lidos.length;
    h.falha = null;
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { name: 'Produto raiz' })).toBeTruthy();
    expect(h.lidos.length).toBeGreaterThan(lidos);
  });

  it('a parent with a parent ⇒ "Família ilegível"; a parent that is gone ⇒ its warning', async () => {
    h.produtos.set('raiz', { nome: 'Produto raiz', paiId: 'avo' });
    mostrar('f1');
    expect(await screen.findByText('Família ilegível: o pai também tem pai.')).toBeTruthy();
    cleanup();
    h.produtos.delete('raiz');
    h.filhos = [];
    mostrar('f1');
    expect(await screen.findByText('O pai deste produto não foi encontrado.')).toBeTruthy();
    expect(screen.queryByText(/^Forma ilegível/)).toBeNull();
    // The child stays on its own row, read as a produto with no family, never as a parent.
    const f1 = (await linha('f1')).textContent;
    expect(f1).toContain('Produto');
    expect(f1).not.toContain('Pai');
  });

  it('"Atualizar" reads the family again', async () => {
    mostrar();
    await linha('f2');
    const antes = h.lidasParticoes.length;
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
    await waitFor(() => expect(h.lidasParticoes.length).toBe(antes * 2));
  });
});
