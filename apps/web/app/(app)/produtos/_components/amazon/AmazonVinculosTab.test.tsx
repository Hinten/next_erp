import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FirebaseError, initializeApp } from 'firebase/app';
import { getFirestore, type CollectionReference, type DocumentReference } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { SectionTabs } from '@delfrance/ui';

import { LIMITE_FILHOS_DESVINCULO_AMAZON } from '@/lib/amazon/vinculo';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { MantineTestProvider } from '@/lib/testing/mantine';

/**
 * The produto's Amazon tab (step 9): what it lists, what it reads, and the
 * unlink with its fail-closed family check. Firestore is doubled at its three
 * calls; the refs are real, so every path asserted is the one the rules see.
 */

type Doc = { id: string; dados: Record<string, unknown> };

const h = vi.hoisted(() => ({
  /** `produtos/{id}` → its `prodAmazon` docs. */
  particoes: new Map<string, { id: string; dados: Record<string, unknown> }[]>(),
  /** What the tab's own read says of its source: `true`, or the one produto read from the cache. */
  doCache: false as boolean | string,
  /** Every partition read, in order, by call. */
  lidas: [] as string[],
  lidasDoServidor: [] as string[],
  /** The most `getDocsFromServer` calls in flight at once. */
  emVoo: 0,
  maiorLote: 0,
  falhaDaLista: null as Error | null,
  falhaDoServidor: null as Error | null,
  deleteDoc: vi.fn(),
  notificar: vi.fn(),
  permissoes: [] as bigint[],
  podeExcluir: true,
  leiturasDeContas: 0,
  statusContas: 'success',
}));

function snapDe(ref: CollectionReference, doCache: boolean | string) {
  const produtoId = ref.path.split('/')[1] ?? '';
  expect(ref.path).toBe(`produtos/${produtoId}/prodAmazon`);
  const docs = (h.particoes.get(produtoId) ?? []).map((d) => ({ id: d.id, data: () => d.dados }));
  const fromCache = doCache === true || doCache === produtoId;
  return { produtoId, snap: { docs, metadata: { fromCache } } };
}

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs: async (ref: CollectionReference) => {
    const { produtoId, snap } = snapDe(ref, h.doCache);
    h.lidas.push(produtoId);
    if (h.falhaDaLista !== null) throw h.falhaDaLista;
    return snap;
  },
  getDocsFromServer: async (ref: CollectionReference) => {
    const { produtoId, snap } = snapDe(ref, false);
    h.lidasDoServidor.push(produtoId);
    h.emVoo += 1;
    h.maiorLote = Math.max(h.maiorLote, h.emVoo);
    await Promise.resolve();
    h.emVoo -= 1;
    if (h.falhaDoServidor !== null) throw h.falhaDoServidor;
    return snap;
  },
  deleteDoc: h.deleteDoc,
}));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notificar } }));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => {
    h.permissoes.push(bit);
    return { allowed: h.podeExcluir, loading: false };
  },
}));
vi.mock('@/lib/data/useIntegracoes', () => ({
  useIntegracoes: () => {
    h.leiturasDeContas += 1;
    return {
      rows: [],
      byId: new Map(h.statusContas === 'success' ? [['c1', { nome: 'Conta Teste' }]] : []),
      status: h.statusContas,
    };
  },
}));

const db = getFirestore(
  initializeApp({ projectId: 'demo-vinculos-amazon' }, 'vinculos-amazon'),
  'default',
);

const { AmazonVinculosTab } = await import('./AmazonVinculosTab');
type Props = Parameters<typeof AmazonVinculosTab>[0];

const link = (id: string, sku: string | null, extra: Record<string, unknown> = {}): Doc => ({
  id,
  dados: {
    contaAmazonOuterRef: 'documents/integracao/c1',
    name: `Título ${id}`,
    asin: `ASIN-${id}`,
    ...(sku === null ? {} : { sku }),
    ...extra,
  },
});

const filhosDoServidor = (ids: readonly string[]): Props['filhos'] => ({
  data: ids.map((id) => ({ id, data: { nome: `Variação ${id}` } })),
  loading: false,
  error: undefined,
  fromCache: false,
});

const SEM_FILHOS = filhosDoServidor([]);
const SIMPLES: Props['produto'] = { paiId: null, filhoUnicoId: null };

const salvarProduto = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());

const novoClient = () =>
  new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 } },
  });

/** The tab inside a REAL outer form, as ObjectView holds it, with the app's own query defaults. */
function montar(props: Partial<Props> = {}, client = novoClient()) {
  const arvore = (p: Partial<Props>) => (
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <form data-testid="form-do-produto" onSubmit={salvarProduto}>
          <AmazonVinculosTab
            db={db}
            produtoId="p1"
            produto={SIMPLES}
            filhos={SEM_FILHOS}
            {...props}
            {...p}
          />
        </form>
      </QueryClientProvider>
    </MantineTestProvider>
  );
  const { rerender } = render(arvore({}));
  return (p: Partial<Props>) => rerender(arvore(p));
}

async function abrirDesvinculo(sku: string) {
  fireEvent.click(await screen.findByRole('button', { name: `Desvincular o SKU ${sku}` }));
  const dialogo = await screen.findByRole('dialog', { name: 'Desvincular SKU da Amazon' });
  return {
    dialogo,
    confirmar: within(dialogo).getByRole('button', { name: 'Desvincular' }),
  };
}

const apagados = () => h.deleteDoc.mock.calls.map(([ref]) => (ref as DocumentReference).path);

beforeEach(() => {
  h.particoes.clear();
  h.doCache = false;
  h.lidas = [];
  h.lidasDoServidor = [];
  h.emVoo = 0;
  h.maiorLote = 0;
  h.falhaDaLista = null;
  h.falhaDoServidor = null;
  h.permissoes = [];
  h.podeExcluir = true;
  h.leiturasDeContas = 0;
  h.statusContas = 'success';
  h.notificar.mockClear();
  salvarProduto.mockClear();
  // As Firestore does: the doc is gone for the next read.
  h.deleteDoc.mockReset().mockImplementation((ref: DocumentReference) => {
    const [, produtoId = '', , linkId] = ref.path.split('/');
    h.particoes.set(
      produtoId,
      (h.particoes.get(produtoId) ?? []).filter((d) => d.id !== linkId),
    );
    return Promise.resolve();
  });
});

afterEach(() => {
  onlineManager.setOnline(true);
});

describe('AmazonVinculosTab — the list', () => {
  it('shows SKU, ASIN, title and the conta’s name, and NOT a doc with no SKU', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1'), link('rascunho', null), link('vazio', '')]);
    montar();
    const linha = await screen.findByTestId('amazon-vinculo-l1');
    expect(linha.textContent).toContain('SKU SKU-1');
    expect(linha.textContent).toContain('ASIN-l1');
    expect(linha.textContent).toContain('Título l1');
    expect(linha.textContent).toContain('Conta Teste');
    expect(screen.queryByTestId('amazon-vinculo-rascunho')).toBeNull();
    expect(screen.queryByTestId('amazon-vinculo-vazio')).toBeNull();
  });

  it('a conta the lookup does not hold shows its id — "não encontrada" only when the lookup ANSWERED', async () => {
    h.particoes.set('p1', [
      link('l1', 'SKU-1', { contaAmazonOuterRef: 'documents/integracao/c9' }),
      link('l2', 'SKU-2', { contaAmazonOuterRef: 'lixo' }),
    ]);
    const rerender = montar();
    const linha = await screen.findByTestId('amazon-vinculo-l1');
    expect(linha.textContent).toContain('Conta: c9 (não encontrada)');
    expect(screen.getByTestId('amazon-vinculo-l2').textContent).toContain('não identificada');
    // Near-miss: a denied lookup says nothing about the conta.
    h.statusContas = 'error';
    rerender({ filhos: filhosDoServidor([]) });
    expect(linha.textContent).toContain('Conta: c9');
    expect(linha.textContent).not.toContain('não encontrada');
  });

  it('a family of one reads its own partition AND the sole member’s, as one list by SKU', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-2')]);
    h.particoes.set('m1', [link('l2', 'SKU-1')]);
    montar({ produto: { paiId: null, filhoUnicoId: 'm1' }, filhos: filhosDoServidor(['m1']) });
    const linhas = await screen.findAllByTestId(/^amazon-vinculo-/);
    expect(linhas.map((l) => l.dataset.testid)).toEqual(['amazon-vinculo-l2', 'amazon-vinculo-l1']);
    expect(h.lidas).toEqual(['p1', 'm1']);
  });

  it('a KIT family of one reads both partitions too (the kit flag is not read)', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-2')]);
    h.particoes.set('m1', [link('l2', 'SKU-1')]);
    // The page passes only the two family fields. This guards the rule itself: a prop that also
    // carried the kit flag still reads both partitions, because the rule never reads that flag.
    const kit = { paiId: null, filhoUnicoId: 'm1', ehKit: true };
    montar({ produto: kit, filhos: filhosDoServidor(['m1']) });
    const linhas = await screen.findAllByTestId(/^amazon-vinculo-/);
    expect(linhas.map((l) => l.dataset.testid)).toEqual(['amazon-vinculo-l2', 'amazon-vinculo-l1']);
    expect(h.lidas).toEqual(['p1', 'm1']);
  });

  it.each([
    ['a numeric `filhoUnicoId`', 7],
    ['a `filhoUnicoId` naming the produto itself', 'p1'],
    ['a `filhoUnicoId` that is a path', 'm1/prodAmazon/x'],
  ])('NEAR-MISS: %s names no member: one partition read', async (_caso, filhoUnicoId) => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar({ produto: { paiId: null, filhoUnicoId }, filhos: filhosDoServidor(['m1']) });
    await screen.findByTestId('amazon-vinculo-l1');
    expect(h.lidas).toEqual(['p1']);
    expect(screen.getAllByTestId(/^amazon-vinculo-/)).toHaveLength(1);
  });

  it('a family of one with no link is not told of variations', async () => {
    montar({ produto: { paiId: null, filhoUnicoId: 'm1' }, filhos: filhosDoServidor(['m1']) });
    expect(await screen.findByText(/Canais de venda › Amazon/)).toBeDefined();
    expect(screen.queryByText(/aba Amazon de cada variação/)).toBeNull();
  });

  it.each([
    ['a numeric `filhoUnicoId`', 7],
    ['a `filhoUnicoId` naming the produto itself', 'p1'],
  ])(
    'NEAR-MISS: a root with children and %s, and no link, IS told of variations',
    async (_caso, filhoUnicoId) => {
      montar({ produto: { paiId: null, filhoUnicoId }, filhos: filhosDoServidor(['m1']) });
      expect(await screen.findByText(/Canais de venda › Amazon/)).toBeDefined();
      // No member is named, so the root's children keep their own Amazon tabs.
      expect(screen.getByText(/aba Amazon de cada variação/)).toBeDefined();
      expect(h.lidas).toEqual(['p1']);
    },
  );

  it('ONE of its two partitions read from the cache is enough to hold the unlink', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.doCache = 'm1';
    montar({ produto: { paiId: null, filhoUnicoId: 'm1' }, filhos: filhosDoServidor(['m1']) });
    expect(await screen.findByRole('button', { name: 'Desvincular o SKU SKU-1' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it.each([
    ['a family of two', { paiId: null, filhoUnicoId: null }],
    ['a CHILD that kept a stale `filhoUnicoId`', { paiId: 'raiz', filhoUnicoId: 'm1' }],
  ])('NEAR-MISS: %s reads only its own partition', async (_caso, produto) => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar({ produto, filhos: filhosDoServidor(['m1', 'm2']) });
    await screen.findByTestId('amazon-vinculo-l1');
    expect(h.lidas).toEqual(['p1']);
    expect(h.lidasDoServidor).toEqual([]);
  });

  it('reads nothing until the produto doc has loaded', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    const rerender = montar({ produto: null });
    expect(screen.getByRole('status', { name: 'Carregando os vínculos da Amazon' })).toBeDefined();
    expect(h.lidas).toEqual([]);
    rerender({ produto: SIMPLES });
    await screen.findByTestId('amazon-vinculo-l1');
    expect(h.lidas).toEqual(['p1']);
  });

  it('the empty state says where a link is made, and costs no conta read', async () => {
    const rerender = montar();
    expect(await screen.findByText(/Canais de venda › Amazon/)).toBeDefined();
    expect(screen.getByText(/item sem produto de um pedido/)).toBeDefined();
    expect(screen.queryByText(/aba Amazon de cada variação/)).toBeNull();
    expect(h.leiturasDeContas).toBe(0);
    // A parent of many is told where its variations' SKUs are.
    rerender({ filhos: filhosDoServidor(['a', 'b']) });
    expect(screen.getByText(/aba Amazon de cada variação/)).toBeDefined();
  });

  it('a failed read offers a retry that lists', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.falhaDaLista = new FirebaseError('unavailable', 'offline');
    montar();
    const tentar = await screen.findByRole('button', { name: 'Tentar de novo' });
    expect(screen.queryByText(/Nenhum SKU da Amazon/)).toBeNull();
    h.falhaDaLista = null;
    fireEvent.click(tentar);
    expect(await screen.findByTestId('amazon-vinculo-l1')).toBeDefined();
  });

  it('a cached answer shows the list with the unlink disabled, until a server one lands', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.doCache = true;
    montar();
    const botao = await screen.findByRole('button', { name: 'Desvincular o SKU SKU-1' });
    expect(botao).toHaveProperty('disabled', true);
    expect(screen.getByText(/veio do cache deste navegador/)).toBeDefined();
    h.doCache = false;
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(botao).toHaveProperty('disabled', false));
    expect(screen.queryByText(/veio do cache deste navegador/)).toBeNull();
  });

  it('a cached EMPTY answer never says there is no link', async () => {
    h.doCache = true;
    montar();
    expect(await screen.findByText(/veio do cache deste navegador/)).toBeDefined();
    expect(screen.queryByText(/Nenhum SKU da Amazon/)).toBeNull();
  });

  it('⭐ offline the cached list still shows, with the unlink disabled', async () => {
    onlineManager.setOnline(false);
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.doCache = true;
    montar();
    expect(await screen.findByRole('button', { name: 'Desvincular o SKU SKU-1' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('⭐ each opening reads again, however fresh the last answer: a link may be made elsewhere', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    const client = novoClient();
    montar({}, client);
    await screen.findByTestId('amazon-vinculo-l1');
    cleanup();
    h.particoes.set('p1', [link('l1', 'SKU-1'), link('l2', 'SKU-2')]);
    montar({}, client);
    expect(await screen.findByTestId('amazon-vinculo-l2')).toBeDefined();
    expect(h.lidas).toEqual(['p1', 'p1']);
  });

  it('reads nothing while its tab was never opened, and lists once it is', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    render(
      <MantineTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <SectionTabs
            sections={['Dados gerais', 'Amazon']}
            contents={{
              'Dados gerais': <div>dados</div>,
              Amazon: (
                <AmazonVinculosTab db={db} produtoId="p1" produto={SIMPLES} filhos={SEM_FILHOS} />
              ),
            }}
          />
        </QueryClientProvider>
      </MantineTestProvider>,
    );
    expect(screen.getByTestId('amazon-tab-placeholder')).toBeDefined();
    await act(async () => {});
    expect(h.lidas).toEqual([]);
    fireEvent.click(screen.getByRole('tab', { name: 'Amazon' }));
    expect(await screen.findByTestId('amazon-vinculo-l1')).toBeDefined();
    expect(h.lidas).toEqual(['p1']);
  });
});

describe('AmazonVinculosTab — the unlink', () => {
  it('asks for the produto DELETE bit, and without it offers no unlink', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.podeExcluir = false;
    montar();
    await screen.findByTestId('amazon-vinculo-l1');
    expect(screen.queryByRole('button', { name: /Desvincular/ })).toBeNull();
    expect(new Set(h.permissoes)).toEqual(new Set([PERM.produto.delete]));
  });

  it('a childless produto: the modal says what happens, then ONE server read, ONE delete, and the list is re-read', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1'), link('l2', 'SKU-2')]);
    montar();
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    expect(dialogo.textContent).toContain('SKU «SKU-1» da conta «Conta Teste»');
    expect(dialogo.textContent).toContain('A Amazon não é chamada');
    // Only when no other link holds the SKU: unlinking a duplicate is how orders bind again.
    expect(dialogo.textContent).toContain('Se este é o único vínculo do SKU nesta conta');
    expect(dialogo.textContent).toContain('com a última quantidade e o último preço');
    expect(dialogo.textContent).toContain('chegam sem produto até ele ser vinculado de novo');
    expect(h.deleteDoc).not.toHaveBeenCalled();

    fireEvent.click(confirmar);
    await waitFor(() => expect(screen.queryByTestId('amazon-vinculo-l1')).toBeNull());
    expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']);
    expect(screen.getByTestId('amazon-vinculo-l2')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.lidasDoServidor).toEqual(['p1']);
    expect(h.lidas).toEqual(['p1', 'p1']);
    expect(h.notificar).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: 'green', message: 'SKU «SKU-1» desvinculado.' }),
    );
  });

  it('Cancelar deletes nothing', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar();
    const { dialogo } = await abrirDesvinculo('SKU-1');
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.deleteDoc).not.toHaveBeenCalled();
  });

  it('a double click deletes once', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar();
    const { confirmar } = await abrirDesvinculo('SKU-1');
    act(() => {
      confirmar.click();
      confirmar.click();
    });
    await waitFor(() => expect(h.notificar).toHaveBeenCalled());
    expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']);
  });

  it('⭐ in flight, the modal stays open and no row can start another', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1'), link('l2', 'SKU-2')]);
    h.deleteDoc.mockReset().mockReturnValue(new Promise(() => {}));
    montar();
    // Near-miss: with nothing in flight, Escape closes it.
    fireEvent.keyDown((await abrirDesvinculo('SKU-1')).dialogo, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    await waitFor(() => expect(h.deleteDoc).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(dialogo, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Desvincular o SKU SKU-2', hidden: true }),
    ).toHaveProperty('disabled', true);
  });

  it('⭐ a list that turns out cached while the modal is open holds the confirmation', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    const client = novoClient();
    montar({}, client);
    const { confirmar } = await abrirDesvinculo('SKU-1');
    // A reopened tab shows its last answer while the new read is still running.
    h.doCache = true;
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(confirmar).toHaveProperty('disabled', true));
    fireEvent.click(confirmar);
    await act(async () => {});
    expect(h.lidasDoServidor).toEqual([]);
  });

  it.each([
    ['the `documents/` form', 'documents/produtos/p1/prodAmazon/l1'],
    ['the bare form', 'produtos/p1/prodAmazon/l1'],
  ])('a child link pointing here, in %s ⇒ refused, naming the child', async (_forma, ponteiro) => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.particoes.set('b', [link('lb', 'SKU-B', { produtoAmazonPaiOuterRef: ponteiro })]);
    montar({ filhos: filhosDoServidor(['a', 'b']) });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    const recusa = await within(dialogo).findByText(/dependem deste vínculo/);
    expect(recusa.textContent).toContain('«Variação b»');
    expect(recusa.textContent).not.toContain('Variação a');
    expect(h.lidasDoServidor).toEqual(['p1', 'a', 'b']);
    expect(h.deleteDoc).not.toHaveBeenCalled();
  });

  it('a child doc with NO SKU still refuses by its pointer', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.particoes.set('a', [
      link('la', null, { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' }),
    ]);
    montar({ filhos: filhosDoServidor(['a', 'b']) });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    expect(await within(dialogo).findByText(/dependem deste vínculo/)).toBeDefined();
    expect(h.deleteDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['another link of this produto', 'documents/produtos/p1/prodAmazon/outro'],
    ['the same link id of ANOTHER produto', 'documents/produtos/p2/prodAmazon/l1'],
  ])('NEAR-MISS: a child pointing at %s ⇒ deleted', async (_caso, ponteiro) => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.particoes.set('b', [link('lb', 'SKU-B', { produtoAmazonPaiOuterRef: ponteiro })]);
    montar({ filhos: filhosDoServidor(['a', 'b']) });
    fireEvent.click((await abrirDesvinculo('SKU-1')).confirmar);
    await waitFor(() => expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']));
  });

  it('a sibling link of the same produto pointing here ⇒ refused, naming its SKU', async () => {
    h.particoes.set('p1', [
      link('l1', 'SKU-1'),
      link('l2', 'SKU-2', { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' }),
    ]);
    montar({ filhos: filhosDoServidor(['a']) });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    expect((await within(dialogo).findByText(/depende deste/)).textContent).toContain('«SKU-2»');
    expect(h.deleteDoc).not.toHaveBeenCalled();

    // The refusal was about THAT link: the next one opens without it.
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await abrirDesvinculo('SKU-2')).dialogo.textContent).not.toContain('Não desvinculado');
  });

  it('⭐ the check trusts the server, not the list read when the tab was opened', async () => {
    const aponta = link('l2', 'SKU-2', { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' });
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar();
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    h.particoes.set('p1', [link('l1', 'SKU-1'), aponta]);
    fireEvent.click(confirmar);
    expect((await within(dialogo).findByText(/depende deste/)).textContent).toContain('«SKU-2»');
    expect(h.deleteDoc).not.toHaveBeenCalled();

    // Near-miss: gone from the server since, it refuses nothing.
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    fireEvent.click(confirmar);
    // "Nada foi removido" is not left over an attempt that is running.
    expect(dialogo.textContent).not.toContain('Não desvinculado');
    await waitFor(() => expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']));
  });

  it('the pointing sibling itself is deletable (near-miss of the refusal above)', async () => {
    h.particoes.set('p1', [
      link('l1', 'SKU-1'),
      link('l2', 'SKU-2', { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' }),
    ]);
    montar();
    fireEvent.click((await abrirDesvinculo('SKU-2')).confirmar);
    await waitFor(() => expect(apagados()).toEqual(['produtos/p1/prodAmazon/l2']));
  });

  it(`${String(LIMITE_FILHOS_DESVINCULO_AMAZON)} children ⇒ every partition read, a few at a time, then deleted`, async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `f${String(i)}`);
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar({ filhos: filhosDoServidor(ids) });
    fireEvent.click((await abrirDesvinculo('SKU-1')).confirmar);
    await waitFor(() => expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']));
    expect(h.lidasDoServidor).toEqual(['p1', ...ids]);
    expect(h.maiorLote).toBe(5);
  });

  it('51 children ⇒ refused, 0 partition reads', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `f${String(i)}`);
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar({ filhos: filhosDoServidor(ids) });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    expect(dialogo.textContent).toContain('mais de 50 variações');
    expect(confirmar).toHaveProperty('disabled', true);
    fireEvent.click(confirmar);
    await act(async () => {});
    expect(h.lidasDoServidor).toEqual([]);
    expect(h.deleteDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['from the cache, EMPTY', { ...SEM_FILHOS, fromCache: true }],
    ['from the cache, with children', { ...filhosDoServidor(['a']), fromCache: true }],
    ['of an unknown source', { ...SEM_FILHOS, fromCache: undefined }],
    ['still loading', { data: undefined, loading: true, error: undefined }],
    // `useSnapshot` keeps its last answer while a NEW query loads.
    ['of the PREVIOUS produto, while these load', { ...SEM_FILHOS, loading: true }],
  ] satisfies [string, Props['filhos']][])(
    'children %s ⇒ the confirmation waits, and opens once the server answered',
    async (_caso, filhos) => {
      h.particoes.set('p1', [link('l1', 'SKU-1')]);
      const rerender = montar({ filhos });
      const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
      expect(dialogo.textContent).toContain('Verificando as variações');
      expect(confirmar).toHaveProperty('disabled', true);
      fireEvent.click(confirmar);
      expect(h.deleteDoc).not.toHaveBeenCalled();

      rerender({ filhos: SEM_FILHOS });
      expect(dialogo.textContent).not.toContain('Verificando as variações');
      fireEvent.click(confirmar);
      await waitFor(() => expect(apagados()).toEqual(['produtos/p1/prodAmazon/l1']));
    },
  );

  it('a failed children query ⇒ refused', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    montar({
      filhos: {
        data: undefined,
        loading: false,
        error: new FirebaseError('permission-denied', 'negado'),
      },
    });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    expect(dialogo.textContent).toContain('Não foi possível conferir as variações');
    expect(confirmar).toHaveProperty('disabled', true);
  });

  it.each([
    ['a produto with children', 'p1', SIMPLES, filhosDoServidor(['a'])],
    ['a childless produto', 'p1', SIMPLES, SEM_FILHOS],
    ['the SOLE MEMBER', 'm1', { paiId: null, filhoUnicoId: 'm1' }, filhosDoServidor(['m1'])],
  ] satisfies [string, string, Props['produto'], Props['filhos']][])(
    '⭐ offline, the link of %s ⇒ refused with no delete queued, and the modal can be closed or retried',
    async (_caso, dono, produto, filhos) => {
      h.particoes.set(dono, [link('l1', 'SKU-1')]);
      h.falhaDoServidor = new FirebaseError('unavailable', 'offline');
      montar({ produto, filhos });
      const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
      fireEvent.click(confirmar);
      expect(await within(dialogo).findByText(/Nada foi removido: verifique/)).toBeDefined();
      expect(h.deleteDoc).not.toHaveBeenCalled();
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      h.falhaDoServidor = null;
      fireEvent.click((await abrirDesvinculo('SKU-1')).confirmar);
      await waitFor(() => expect(apagados()).toEqual([`produtos/${dono}/prodAmazon/l1`]));
    },
  );

  it('the SOLE MEMBER’s link is deleted under the member, whatever the children query says', async () => {
    h.particoes.set('m1', [link('l2', 'SKU-2')]);
    montar({
      produto: { paiId: null, filhoUnicoId: 'm1' },
      filhos: { ...filhosDoServidor(['m1']), fromCache: true },
    });
    fireEvent.click((await abrirDesvinculo('SKU-2')).confirmar);
    await waitFor(() => expect(apagados()).toEqual(['produtos/m1/prodAmazon/l2']));
    expect(h.lidasDoServidor).toEqual(['p1', 'm1']);
  });

  it('a family of one: the root’s link is refused while the member’s points at it, with no word of variations', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.particoes.set('m1', [
      link('l2', 'SKU-2', { produtoAmazonPaiOuterRef: 'documents/produtos/p1/prodAmazon/l1' }),
    ]);
    montar({ produto: { paiId: null, filhoUnicoId: 'm1' }, filhos: filhosDoServidor(['m1']) });
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    expect((await within(dialogo).findByText(/depende deste/)).textContent).toContain('«SKU-2»');
    expect(dialogo.textContent).not.toMatch(/varia(ção|ções)/);
    // The member is both listed and a child: read once.
    expect(h.lidasDoServidor).toEqual(['p1', 'm1']);
    expect(h.deleteDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['permission-denied', /não tem permissão para excluir vínculos/],
    ['internal', /O vínculo não foi removido\. Tente de novo\./],
  ])('a delete rejected with %s gets its own sentence and keeps the row', async (codigo, frase) => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.deleteDoc.mockReset().mockRejectedValue(new FirebaseError(codigo, 'falhou'));
    montar();
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    fireEvent.click(confirmar);
    expect(await within(dialogo).findByText(frase)).toBeDefined();
    expect(screen.getByTestId('amazon-vinculo-l1')).toBeDefined();
    expect(h.notificar).not.toHaveBeenCalled();
  });
});

describe('AmazonVinculosTab — inside the produto’s form', () => {
  it('no button of the tab or its modal submits it, and a submit event inside the modal stops there', async () => {
    h.particoes.set('p1', [link('l1', 'SKU-1')]);
    h.doCache = true;
    montar();
    // The cached notice's button, the row's, then every one of the modal's.
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    h.doCache = false;
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Desvincular o SKU/ })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    const { dialogo, confirmar } = await abrirDesvinculo('SKU-1');
    for (const botao of screen.getByTestId('form-do-produto').querySelectorAll('button')) {
      expect(botao.type).toBe('button');
    }
    fireEvent.keyDown(confirmar, { key: 'Enter' });
    fireEvent.submit(within(dialogo).getByText(/A Amazon não é chamada/));
    expect(salvarProduto).not.toHaveBeenCalled();
    fireEvent.click(confirmar);
    await waitFor(() => expect(h.deleteDoc).toHaveBeenCalledTimes(1));
    expect(salvarProduto).not.toHaveBeenCalled();

    // Near-miss: the spy does hear a submit of the produto's own form.
    fireEvent.submit(screen.getByTestId('form-do-produto'));
    expect(salvarProduto).toHaveBeenCalledTimes(1);
  });
});
