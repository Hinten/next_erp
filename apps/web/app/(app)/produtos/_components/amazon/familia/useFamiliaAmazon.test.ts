import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, onlineManager, useQuery } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { FirebaseError, initializeApp } from 'firebase/app';
import {
  getFirestore,
  type CollectionReference,
  type DocumentReference,
  type Query,
} from 'firebase/firestore';

import { LIMITE_FILHOS_FAMILIA_AMAZON } from '@/lib/amazon/familia';
import { lerParticoesAmazon, lerProdutoFamiliaAmazon } from '@/lib/amazon/leituraFamilia';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';

/**
 * The family page's reads (PRs 11-c2 and 11-c3), against the app's own query defaults: a per-query option
 * is load-bearing only when the defaults alone would do otherwise. Firestore is doubled at
 * `getDoc` and `getDocs`; the refs are real. Every fixture is invented.
 */

type Doc = { id: string; dados: Record<string, unknown> };

const h = vi.hoisted(() => ({
  produtos: new Map<string, Record<string, unknown>>(),
  /** Produto ids whose doc read answers from the cache. */
  produtosDoCache: new Set<string>(),
  /** Produto ids missing from an offline cache: the SDK rejects their read `unavailable`. */
  semRede: new Set<string>(),
  /** Produto ids the server HAS, and a damaged cache reports as deleted (`fromCache: false`). */
  cacheDanificado: new Set<string>(),
  emVoo: 0,
  maiorEmVoo: 0,
  filhos: [] as { id: string; dados: Record<string, unknown> }[],
  /** The children read answers from the cache. */
  filhosDoCache: false,
  particoes: new Map<string, { id: string; dados: Record<string, unknown> }[]>(),
  particoesDoCache: false,
  falhaDoProduto: null as Error | null,
  /** A failure for one produto's doc read only. */
  falhasPorProduto: new Map<string, Error>(),
  /** A produto's doc read waits for this before it answers. */
  portoes: new Map<string, Promise<void>>(),
  falhaDaParticao: null as string | null,
  lidos: [] as string[],
  consultasDeFilhos: 0,
  lidasParticoes: [] as string[],
  router: { replace: vi.fn() },
}));

vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: async (ref: DocumentReference) => {
    const id = ref.path.split('/')[1] ?? '';
    expect(ref.path).toBe(`produtos/${id}`);
    // Read as stored: no converter.
    expect(ref.converter).toBeNull();
    h.lidos.push(id);
    await h.portoes.get(id);
    if (h.falhaDoProduto !== null) throw h.falhaDoProduto;
    const falha = h.falhasPorProduto.get(id);
    if (falha !== undefined) throw falha;
    if (h.semRede.has(id)) {
      throw new FirebaseError(
        'unavailable',
        'Failed to get document because the client is offline.',
      );
    }
    const dados = h.produtos.get(id);
    return {
      exists: () => dados !== undefined,
      data: () => dados,
      metadata: { fromCache: h.produtosDoCache.has(id) },
    };
  },
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      get: (ref: DocumentReference) =>
        Promise.resolve({ exists: () => h.cacheDanificado.has(ref.path.split('/')[1] ?? '') }),
    }),
  getDocs: async (alvo: Query | CollectionReference) => {
    if (alvo.type === 'query') {
      h.consultasDeFilhos += 1;
      return {
        docs: h.filhos.map((f) => ({ id: f.id, data: () => f.dados })),
        metadata: { fromCache: h.filhosDoCache },
      };
    }
    const produtoId = (alvo as CollectionReference).path.split('/')[1] ?? '';
    h.lidasParticoes.push(produtoId);
    h.emVoo += 1;
    h.maiorEmVoo = Math.max(h.maiorEmVoo, h.emVoo);
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.emVoo -= 1;
    if (h.falhaDaParticao === produtoId) throw new FirebaseError('unavailable', 'sem rede');
    return {
      docs: (h.particoes.get(produtoId) ?? []).map((d) => ({ id: d.id, data: () => d.dados })),
      metadata: { fromCache: h.particoesDoCache },
    };
  },
}));

const db = getFirestore(
  initializeApp({ projectId: 'demo-familia-amazon' }, 'familia-amazon-hook'),
  'default',
);
const { useFamiliaAmazon } = await import('./useFamiliaAmazon');
type Entrada = Parameters<typeof useFamiliaAmazon>[0];
type Estado = ReturnType<typeof useFamiliaAmazon>['estado'];

const novoClient = () =>
  new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 } },
  });
const envolver = (client: QueryClient) => ({
  wrapper: ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children),
});

function abrir(entrada: Partial<Entrada> = {}, client = novoClient()) {
  return renderHook(
    () =>
      useFamiliaAmazon({
        db,
        id: 'raiz',
        contaId: 'conta-1',
        produtoParam: null,
        sku: null,
        ...entrada,
      }),
    envolver(client),
  );
}

async function ate<T extends Estado['tipo']>(
  r: { result: { current: { estado: Estado } } },
  tipo: T,
): Promise<Extract<Estado, { tipo: T }>> {
  await waitFor(() => expect(r.result.current.estado.tipo).toBe(tipo));
  return r.result.current.estado as Extract<Estado, { tipo: T }>;
}

const esperar = () => new Promise((resolve) => setTimeout(resolve, 20));
const link = (sku: string): Doc => ({
  id: `l-${sku}`,
  dados: { contaAmazonOuterRef: 'documents/integracao/conta-1', sku },
});
const filhos = (n: number): Doc[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `f${String(i + 1).padStart(2, '0')}`,
    dados: { nome: `Filho ${String(i + 1)}`, paiId: 'raiz' },
  }));

beforeEach(() => {
  h.produtos = new Map([
    ['raiz', { nome: 'Raiz', paiId: null }],
    ['f1', { nome: 'Filho 1', paiId: 'raiz' }],
  ]);
  h.produtosDoCache = new Set();
  h.semRede = new Set();
  h.cacheDanificado = new Set();
  h.emVoo = 0;
  h.maiorEmVoo = 0;
  h.filhos = [
    { id: 'f1', dados: { nome: 'Filho 1', paiId: 'raiz' } },
    { id: 'f2', dados: { nome: 'Filho 2', paiId: 'raiz' } },
  ];
  h.filhosDoCache = false;
  h.particoes = new Map([['f1', [link('SKU-1')]]]);
  h.particoesDoCache = false;
  h.falhaDoProduto = null;
  h.falhasPorProduto = new Map();
  h.portoes = new Map();
  h.falhaDaParticao = null;
  h.lidos = [];
  h.consultasDeFilhos = 0;
  h.lidasParticoes = [];
  h.router.replace.mockClear();
});
afterEach(cleanup);

describe('useFamiliaAmazon', () => {
  it('reads the root, its children and every listed partition, and builds one row each', async () => {
    const familia = await ate(abrir(), 'pronta');
    expect(familia.linhas.map((l) => l.produtoIds)).toEqual([['raiz'], ['f1'], ['f2']]);
    expect(familia.linhas[1]?.skus.map((s) => s.sku)).toEqual(['SKU-1']);
    expect(h.lidos).toEqual(['raiz']);
    expect(h.consultasDeFilhos).toBe(1);
    expect(h.lidasParticoes).toEqual(['raiz', 'f1', 'f2']);
    expect(familia).toMatchObject({ doCache: false, paiAusente: false, excedeLimite: false });
  });

  it.each([
    ['a produto id that is a path', 'a/b', 'conta-1'],
    ['a conta id with a slash', 'raiz', 'conta/1'],
    ['an empty conta id', 'raiz', ''],
  ])('NEAR-MISS: %s ⇒ invalid address, nothing read', async (_c, id, contaId) => {
    const r = abrir({ id, contaId });
    await esperar();
    expect(r.result.current.estado).toEqual({ tipo: 'endereco-invalido' });
    expect([h.lidos, h.lidasParticoes, h.consultasDeFilhos]).toEqual([[], [], 0]);
  });

  it('a second open reads again (staleTime 0)', async () => {
    const client = novoClient();
    const primeira = abrir({}, client);
    await ate(primeira, 'pronta');
    primeira.unmount();
    abrir({}, client);
    await waitFor(() => expect(h.lidos).toEqual(['raiz', 'raiz']));
  });

  it('NEAR-MISS: a control query on the app defaults alone reads once', async () => {
    const client = novoClient();
    const controle = () =>
      renderHook(
        () =>
          useQuery({ queryKey: ['controle'], queryFn: () => lerProdutoFamiliaAmazon(db, 'raiz') }),
        envolver(client),
      );
    const primeira = controle();
    await waitFor(() => expect(primeira.result.current.isSuccess).toBe(true));
    primeira.unmount();
    controle();
    await esperar();
    expect(h.lidos).toEqual(['raiz']);
  });

  it('a failing partition read is not retried: each partition read once, then the error', async () => {
    h.falhaDaParticao = 'f1';
    const estado = await ate(abrir(), 'erro');
    expect(estado.erro).toBeInstanceOf(FirebaseError);
    expect(h.lidasParticoes).toEqual(['raiz', 'f1', 'f2']);
  });

  it('NEAR-MISS: a control partition query on the app defaults reads again', async () => {
    h.falhaDaParticao = 'f1';
    const r = renderHook(
      () => useQuery({ queryKey: ['controle'], queryFn: () => lerParticoesAmazon(db, ['f1']) }),
      envolver(novoClient()),
    );
    await waitFor(() => expect(r.result.current.isError).toBe(true));
    expect(h.lidasParticoes).toEqual(['f1', 'f1']);
  });

  it('a child moves to its root, naming the child and keeping ?sku=, with nothing else read', async () => {
    const r = abrir({ id: 'f1', sku: 'SKU 1&x' });
    const destino = '/produtos/raiz/amazon/conta-1?produto=f1&sku=SKU+1%26x';
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith(destino));
    expect(r.result.current.estado).toEqual({ tipo: 'redirecionando', destino });
    expect(h.lidos).toEqual(['f1', 'raiz']);
    expect([h.consultasDeFilhos, h.lidasParticoes]).toEqual([0, []]);
  });

  it('NEAR-MISS: with no ?sku= none is added; a root does not move', async () => {
    abrir({ id: 'f1' });
    await waitFor(() =>
      expect(h.router.replace).toHaveBeenCalledWith('/produtos/raiz/amazon/conta-1?produto=f1'),
    );
    cleanup();
    h.router.replace.mockClear();
    await ate(abrir({ sku: 'SKU-1' }), 'pronta');
    expect(h.router.replace).not.toHaveBeenCalled();
  });

  it('a parent with a parent of its own ⇒ the family is unreadable, and nothing more is read', async () => {
    h.produtos.set('raiz', { nome: 'Raiz', paiId: 'avo' });
    await ate(abrir({ id: 'f1' }), 'familia-ilegivel');
    expect([h.consultasDeFilhos, h.lidasParticoes, h.router.replace.mock.calls]).toEqual([
      0,
      [],
      [],
    ]);
  });

  it('a parent the server says is gone ⇒ the page stays on the child, with the warning flag', async () => {
    h.produtos.delete('raiz');
    h.filhos = [];
    const familia = await ate(abrir({ id: 'f1' }), 'pronta');
    expect(familia.paiAusente).toBe(true);
    expect(familia.linhas.map((l) => l.produtoIds)).toEqual([['f1']]);
    expect(h.lidasParticoes).toEqual(['f1']);
    expect(h.router.replace).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: a parent missing from an offline cache (the read rejects unavailable) ⇒ not checked, nothing listed', async () => {
    h.semRede.add('raiz');
    expect(await ate(abrir({ id: 'f1' }), 'nao-conferido')).toMatchObject({ alvo: 'pai' });
    expect([h.consultasDeFilhos, h.lidasParticoes]).toEqual([0, []]);
  });

  it('a produto, or a parent, that only this browser cannot find ⇒ not checked and flagged, never "not found"', async () => {
    h.produtos.delete('raiz');
    h.cacheDanificado.add('raiz');
    expect(await ate(abrir(), 'nao-conferido')).toEqual({
      tipo: 'nao-conferido',
      alvo: 'produto',
      cacheDanificado: true,
    });
    expect(await ate(abrir({ id: 'f1' }), 'nao-conferido')).toEqual({
      tipo: 'nao-conferido',
      alvo: 'pai',
      cacheDanificado: true,
    });
    expect([h.consultasDeFilhos, h.lidasParticoes]).toEqual([0, []]);
  });

  it('the opened produto read refused (permission-denied) ⇒ an error, never "not found"', async () => {
    h.falhaDoProduto = new FirebaseError(
      'permission-denied',
      'Missing or insufficient permissions.',
    );
    const estado = await ate(abrir(), 'erro');
    expect(estado.erro).toMatchObject({ code: 'permission-denied' });
  });

  it('NEAR-MISS: the server says there is no doc ⇒ not found; offline with no cached doc ⇒ not checked', async () => {
    await ate(abrir({ id: 'nada' }), 'nao-encontrado');
    h.semRede.add('outro');
    expect(await ate(abrir({ id: 'outro' }), 'nao-conferido')).toMatchObject({ alvo: 'produto' });
    expect(h.lidos.filter((id) => id === 'outro')).toEqual(['outro']);
    expect(h.lidasParticoes).toEqual([]);
  });

  it(`${String(LIMITE_FILHOS_FAMILIA_AMAZON + 1)} children ⇒ the root and the first ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} partitions read, flagged`, async () => {
    h.filhos = filhos(LIMITE_FILHOS_FAMILIA_AMAZON + 1);
    const familia = await ate(abrir(), 'pronta');
    expect(familia.excedeLimite).toBe(true);
    expect(h.lidasParticoes).toHaveLength(LIMITE_FILHOS_FAMILIA_AMAZON + 1);
    expect(h.lidasParticoes).not.toContain(`f${String(LIMITE_FILHOS_FAMILIA_AMAZON + 1)}`);
  });

  it(`NEAR-MISS: exactly ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} children ⇒ all read, not flagged`, async () => {
    h.filhos = filhos(LIMITE_FILHOS_FAMILIA_AMAZON);
    const familia = await ate(abrir(), 'pronta');
    expect(familia.excedeLimite).toBe(false);
    expect(h.lidasParticoes).toHaveLength(LIMITE_FILHOS_FAMILIA_AMAZON + 1);
  });

  it('a partition from the cache, or the root from the cache, marks the family as not checked', async () => {
    h.particoesDoCache = true;
    expect((await ate(abrir(), 'pronta')).doCache).toBe(true);
    cleanup();
    h.particoesDoCache = false;
    h.produtosDoCache.add('raiz');
    expect((await ate(abrir(), 'pronta')).doCache).toBe(true);
  });

  it('NEAR-MISS: the children read alone from the cache marks the family as not checked', async () => {
    h.filhosDoCache = true;
    expect((await ate(abrir(), 'pronta')).doCache).toBe(true);
  });

  it('offline, the reads still run: the cache answers them', async () => {
    onlineManager.setOnline(false);
    try {
      await ate(abrir(), 'pronta');
      expect(h.lidos).toEqual(['raiz']);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('NEAR-MISS: a child whose parent is still being read is never shown as not checked', async () => {
    const tipos: Estado['tipo'][] = [];
    renderHook(() => {
      const saida = useFamiliaAmazon({
        db,
        id: 'f1',
        contaId: 'conta-1',
        produtoParam: null,
        sku: null,
      });
      tipos.push(saida.estado.tipo);
      return saida;
    }, envolver(novoClient()));
    await waitFor(() => expect(h.router.replace).toHaveBeenCalled());
    expect(tipos).toContain('redirecionando');
    expect(tipos).not.toContain('nao-conferido');
  });

  it('atualizar reads the produto, the children and every partition again', async () => {
    const r = abrir();
    await ate(r, 'pronta');
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.lidasParticoes).toHaveLength(6));
    expect(h.lidos).toEqual(['raiz', 'raiz']);
    expect(h.consultasDeFilhos).toBe(2);
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
  });

  it('atualizar after a child was added reads each partition once, never more than 5 at a time', async () => {
    h.filhos = filhos(12);
    const r = abrir();
    await ate(r, 'pronta');
    h.lidasParticoes = [];
    h.maiorEmVoo = 0;
    h.filhos = filhos(13);
    act(() => r.result.current.atualizar());
    await waitFor(() => {
      const { estado } = r.result.current;
      expect(estado.tipo === 'pronta' ? estado.linhas.length : 0).toBe(14);
    });
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    expect(h.lidasParticoes).toHaveLength(14);
    expect(h.maiorEmVoo).toBe(5);
  });

  it("a second open never shows the first open's answer while it reads again", async () => {
    const client = novoClient();
    const primeira = abrir({}, client);
    await ate(primeira, 'pronta');
    primeira.unmount();
    await esperar();
    const segunda = abrir({}, client);
    expect(segunda.result.current.estado.tipo).toBe('carregando');
    await ate(segunda, 'pronta');
  });

  it('an opened child or a sole member only the cache answered, with no doc, is named and its partition never read', async () => {
    h.produtos.set('raiz', { nome: 'Raiz', paiId: null, filhoUnicoId: 'fora' });
    h.filhos = [];
    h.semRede = new Set(['fora', 'f9']);
    const familia = await ate(abrir({ produtoParam: 'f9' }), 'pronta');
    expect(familia.foraDaLista).toEqual([
      { id: 'fora', membroUnico: true },
      { id: 'f9', membroUnico: false },
    ]);
    expect(familia).toMatchObject({ recuperados: [], ponteiroRefutado: null, doCache: false });
    expect(h.lidos).toEqual(['raiz', 'fora', 'f9']);
    expect(h.lidasParticoes).toEqual(['raiz']);
  });

  it('NEAR-MISS: an opened child the children read returned ⇒ no warning', async () => {
    const familia = await ate(abrir({ produtoParam: 'f1' }), 'pronta');
    expect(familia.foraDaLista).toEqual([]);
  });
});

describe('useFamiliaAmazon — produtos the children read missed', () => {
  /** A root naming `fora` as its sole member, with no child the read by nome returns. */
  const raizComPonteiro = (fora: Record<string, unknown> | null) => {
    h.produtos.set('raiz', { nome: 'Raiz', paiId: null, filhoUnicoId: 'fora' });
    if (fora === null) h.produtos.delete('fora');
    else h.produtos.set('fora', fora);
    h.filhos = [];
    h.particoes = new Map([['fora', [link('SKU-1')]]]);
  };

  it('a pointer outside the children whose paiId is the root ⇒ one more read, its partition read, merged into the root row', async () => {
    // Stored with no nome: the read by nome never returns it.
    raizComPonteiro({ paiId: 'raiz' });
    const familia = await ate(abrir(), 'pronta');
    expect(h.lidos).toEqual(['raiz', 'fora']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
    expect(familia).toMatchObject({
      recuperados: ['fora'],
      ponteiroRefutado: null,
      foraDaLista: [],
    });
    // A plain family of one: ONE row, as when the children read returns the member.
    expect(familia.linhas.map((l) => [l.papel, l.produtoIds])).toEqual([
      ['raiz-e-membro', ['raiz', 'fora']],
    ]);
    expect(familia.linhas[0]?.skus.map((s) => s.sku)).toEqual(['SKU-1']);
  });

  it("NEAR-MISS: the pointer's paiId names another root ⇒ refuted, nothing merged, its partition never read", async () => {
    raizComPonteiro({ paiId: 'outra' });
    const familia = await ate(abrir(), 'pronta');
    expect(h.lidos).toEqual(['raiz', 'fora']);
    expect(h.lidasParticoes).toEqual(['raiz']);
    expect(familia).toMatchObject({ recuperados: [], ponteiroRefutado: 'fora', foraDaLista: [] });
    expect(familia.linhas.map((l) => l.produtoIds)).toEqual([['raiz']]);
    expect(familia.vazia).toBe(true);
  });

  it('NEAR-MISS: the server says the pointer does not exist ⇒ refuted, no warning of a missed child', async () => {
    raizComPonteiro(null);
    const familia = await ate(abrir(), 'pronta');
    expect(familia).toMatchObject({ recuperados: [], ponteiroRefutado: 'fora', foraDaLista: [] });
    expect(h.lidasParticoes).toEqual(['raiz']);
  });

  it('a ?produto= child stored with no nome (absent from the children read) ⇒ read once, joined, its SKU listed', async () => {
    h.produtos.set('f9', { paiId: 'raiz' });
    h.particoes.set('f9', [link('SKU-9')]);
    const familia = await ate(abrir({ produtoParam: 'f9' }), 'pronta');
    expect(h.lidos).toEqual(['raiz', 'f9']);
    expect(h.lidasParticoes).toEqual(['raiz', 'f1', 'f2', 'f9']);
    expect(familia).toMatchObject({ recuperados: ['f9'], ponteiroRefutado: null, foraDaLista: [] });
    const f9 = familia.linhas.find((l) => l.produtoIds[0] === 'f9');
    expect(f9?.skus.map((s) => s.sku)).toEqual(['SKU-9']);
  });

  it('NEAR-MISS: a ?produto= naming an unrelated produto, or none at all ⇒ not joined, no note, its partition never read', async () => {
    h.produtos.set('x', { nome: 'Outro', paiId: 'outra' });
    h.particoes.set('x', [link('SKU-X')]);
    for (const produtoParam of ['x', 'nada']) {
      h.lidos = [];
      h.lidasParticoes = [];
      const familia = await ate(abrir({ produtoParam }), 'pronta');
      expect(h.lidos).toEqual(['raiz', produtoParam]);
      expect(h.lidasParticoes).toEqual(['raiz', 'f1', 'f2']);
      expect(familia).toMatchObject({ recuperados: [], ponteiroRefutado: null, foraDaLista: [] });
      expect(familia.linhas.map((l) => l.produtoIds)).toEqual([['raiz'], ['f1'], ['f2']]);
      cleanup();
    }
  });

  it('a member the children read returned ⇒ no extra read, as pointer or as ?produto=', async () => {
    h.produtos.set('raiz', { nome: 'Raiz', paiId: null, filhoUnicoId: 'f1' });
    h.filhos = [{ id: 'f1', dados: { nome: 'Filho 1', paiId: 'raiz' } }];
    const familia = await ate(abrir({ produtoParam: 'f1' }), 'pronta');
    expect(h.lidos).toEqual(['raiz']);
    expect(h.lidasParticoes).toEqual(['raiz', 'f1']);
    expect(familia.linhas.map((l) => l.produtoIds)).toEqual([['raiz', 'f1']]);
    expect(familia.recuperados).toEqual([]);
  });

  it('only the cache answered for the pointer, with no doc ⇒ the missed-child warning stays, its partition never read, the family not marked cached', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.semRede.add('fora');
    const familia = await ate(abrir(), 'pronta');
    expect(familia).toMatchObject({
      foraDaLista: [{ id: 'fora', membroUnico: true }],
      recuperados: [],
      ponteiroRefutado: null,
      doCache: false,
    });
    expect(h.lidasParticoes).toEqual(['raiz']);
  });

  it('NEAR-MISS: the cache holds the pointer, and its paiId is the root ⇒ joined, and the family is marked cached', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.produtosDoCache.add('fora');
    const familia = await ate(abrir(), 'pronta');
    expect(familia).toMatchObject({ recuperados: ['fora'], foraDaLista: [], doCache: true });
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it("no partition is read while a candidate's read is still running", async () => {
    raizComPonteiro({ paiId: 'raiz' });
    let abrirPortao = (): void => undefined;
    h.portoes.set(
      'fora',
      new Promise<void>((resolve) => {
        abrirPortao = resolve;
      }),
    );
    const r = abrir();
    await waitFor(() => expect(h.lidos).toEqual(['raiz', 'fora']));
    await esperar();
    expect(r.result.current.estado.tipo).toBe('carregando');
    expect(h.lidasParticoes).toEqual([]);
    abrirPortao();
    await ate(r, 'pronta');
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it('NEAR-MISS: one candidate answered and the other still reading ⇒ no partition read until both answer, then each once', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.produtos.set('f9', { paiId: 'raiz' });
    let abrirPortao = (): void => undefined;
    h.portoes.set(
      'f9',
      new Promise<void>((resolve) => {
        abrirPortao = resolve;
      }),
    );
    const r = abrir({ produtoParam: 'f9' });
    await waitFor(() => expect(h.lidos).toEqual(['raiz', 'fora', 'f9']));
    await esperar();
    expect(r.result.current.estado.tipo).toBe('carregando');
    expect(h.lidasParticoes).toEqual([]);
    abrirPortao();
    expect((await ate(r, 'pronta')).recuperados).toEqual(['fora', 'f9']);
    await esperar();
    expect(h.lidasParticoes).toEqual(['raiz', 'fora', 'f9']);
  });

  it("at most two candidates are read, and a joined candidate's own pointer is never followed", async () => {
    raizComPonteiro({ paiId: 'raiz', filhoUnicoId: 'neto' });
    h.produtos.set('f9', { paiId: 'raiz', filhoUnicoId: 'neto' });
    h.produtos.set('neto', { nome: 'Neto', paiId: 'raiz' });
    const r = abrir({ produtoParam: 'f9' });
    const familia = await ate(r, 'pronta');
    await esperar();
    expect(h.lidos).toEqual(['raiz', 'fora', 'f9']);
    expect(familia.recuperados).toEqual(['fora', 'f9']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora', 'f9']);
    expect(h.router.replace).not.toHaveBeenCalled();
  });

  it("a candidate's failing read (permission-denied) ⇒ the page's error, and no partition read", async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.falhasPorProduto.set(
      'fora',
      new FirebaseError('permission-denied', 'Missing or insufficient permissions.'),
    );
    const estado = await ate(abrir(), 'erro');
    expect(estado.erro).toMatchObject({ code: 'permission-denied' });
    expect(h.lidasParticoes).toEqual([]);
  });

  it('atualizar reads the joined candidate and every partition again, its own included', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    const r = abrir();
    await ate(r, 'pronta');
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.lidasParticoes).toHaveLength(4));
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    expect(h.lidos).toEqual(['raiz', 'fora', 'raiz', 'fora']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora', 'raiz', 'fora']);
  });

  it('NEAR-MISS: a candidate no longer proven on atualizar ⇒ dropped, and each remaining partition read once', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    const r = abrir();
    await ate(r, 'pronta');
    h.produtos.set('fora', { paiId: 'outra' });
    act(() => r.result.current.atualizar());
    await waitFor(() => {
      const { estado } = r.result.current;
      expect(estado.tipo === 'pronta' ? estado.ponteiroRefutado : null).toBe('fora');
    });
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    await esperar();
    expect(h.lidos).toEqual(['raiz', 'fora', 'raiz', 'fora']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora', 'raiz']);
  });

  it("a candidate's failed read is read again by atualizar, the retry, and the family then shows", async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.falhasPorProduto.set('fora', new FirebaseError('internal', 'falha de teste'));
    const r = abrir();
    await ate(r, 'erro');
    h.falhasPorProduto.clear();
    h.lidos = [];
    act(() => r.result.current.atualizar());
    const familia = await ate(r, 'pronta');
    expect(h.lidos).toEqual(['raiz', 'fora']);
    expect(familia.recuperados).toEqual(['fora']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it("NEAR-MISS: a joined candidate's read failing on atualizar ⇒ the error, and no partition read again", async () => {
    raizComPonteiro({ paiId: 'raiz' });
    const r = abrir();
    await ate(r, 'pronta');
    h.falhasPorProduto.set('fora', new FirebaseError('internal', 'falha de teste'));
    h.lidasParticoes = [];
    act(() => r.result.current.atualizar());
    await ate(r, 'erro');
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    await esperar();
    expect(r.result.current.estado.tipo).toBe('erro');
    expect(h.lidasParticoes).toEqual([]);
  });

  it('NEAR-MISS: atualizar while a candidate is still being read ⇒ that read is not repeated, the partitions read once', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    let abrirPortao = (): void => undefined;
    h.portoes.set(
      'fora',
      new Promise<void>((resolve) => {
        abrirPortao = resolve;
      }),
    );
    const r = abrir();
    await waitFor(() => expect(h.lidos).toEqual(['raiz', 'fora']));
    act(() => r.result.current.atualizar());
    abrirPortao();
    await ate(r, 'pronta');
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    await esperar();
    expect(h.lidos).toEqual(['raiz', 'fora', 'raiz']);
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it.each([
    ['names another root ⇒ dropped, with its SKU', { paiId: 'outra' }, []],
    ['still names the root ⇒ kept', { paiId: 'raiz' }, ['f9']],
  ])(
    'a candidate on the page before and after atualizar is read again: when it %s',
    async (_caso, f9, recuperados) => {
      // Both join first: the pointer and the opened child, each stored with no nome.
      raizComPonteiro({ paiId: 'raiz' });
      h.produtos.set('f9', { paiId: 'raiz' });
      h.particoes.set('f9', [link('SKU-9')]);
      const r = abrir({ produtoParam: 'f9' });
      expect((await ate(r, 'pronta')).recuperados).toEqual(['fora', 'f9']);
      // The pointer gains a nome (the children read now returns it), so the candidates change.
      h.produtos.set('fora', { nome: 'Fora', paiId: 'raiz' });
      h.filhos = [{ id: 'fora', dados: { nome: 'Fora', paiId: 'raiz' } }];
      h.produtos.set('f9', f9);
      h.lidos = [];
      act(() => r.result.current.atualizar());
      await waitFor(() => expect(r.result.current.atualizando).toBe(false));
      const familia = await ate(r, 'pronta');
      expect(h.lidos.filter((id) => id === 'f9')).toEqual(['f9']);
      expect(familia.recuperados).toEqual(recuperados);
      const skus = familia.linhas.flatMap((l) => l.skus.map((s) => s.sku));
      expect(skus.includes('SKU-9')).toBe(recuperados.length > 0);
    },
  );

  it('atualizar after a joined pointer gained a nome (the same produtos, now from the children read) ⇒ every partition read again', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    const r = abrir();
    await ate(r, 'pronta');
    h.produtos.set('fora', { nome: 'Fora', paiId: 'raiz' });
    h.filhos = [{ id: 'fora', dados: { nome: 'Fora', paiId: 'raiz' } }];
    h.lidasParticoes = [];
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.lidasParticoes).toEqual(['raiz', 'fora']));
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    const familia = await ate(r, 'pronta');
    expect(familia.recuperados).toEqual([]);
    expect(familia.linhas.map((l) => [l.papel, l.produtoIds])).toEqual([
      ['raiz-e-membro', ['raiz', 'fora']],
    ]);
    await esperar();
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it('atualizar when the children and a slow candidate both change ⇒ no partition read until the candidate answers, then each read once', async () => {
    raizComPonteiro({ paiId: 'raiz' });
    h.filhos = filhos(2);
    const r = abrir();
    await ate(r, 'pronta');
    let abrirPortao = (): void => undefined;
    h.portoes.set(
      'fora',
      new Promise<void>((resolve) => {
        abrirPortao = resolve;
      }),
    );
    h.filhos = filhos(3);
    h.produtos.set('fora', { paiId: 'outra' });
    h.lidasParticoes = [];
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.consultasDeFilhos).toBe(2));
    await esperar();
    expect(h.lidasParticoes).toEqual([]);
    abrirPortao();
    await waitFor(() => {
      const { estado } = r.result.current;
      expect(estado.tipo === 'pronta' ? estado.ponteiroRefutado : null).toBe('fora');
    });
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    await esperar();
    expect(h.lidasParticoes).toEqual(['raiz', 'f01', 'f02', 'f03']);
  });

  it("NEAR-MISS: atualizar after a refuted pointer is proven ⇒ the loader until its partition is read, never the old list's rows under the new one", async () => {
    raizComPonteiro({ paiId: 'outra' });
    const estados: Estado[] = [];
    const r = renderHook(() => {
      const saida = useFamiliaAmazon({
        db,
        id: 'raiz',
        contaId: 'conta-1',
        produtoParam: null,
        sku: null,
      });
      estados.push(saida.estado);
      return saida;
    }, envolver(novoClient()));
    expect((await ate(r, 'pronta')).ponteiroRefutado).toBe('fora');
    h.produtos.set('fora', { paiId: 'raiz' });
    // The root's read waits, so the pointer's new answer is on screen before the others end.
    let abrirPortao = (): void => undefined;
    h.portoes.set(
      'raiz',
      new Promise<void>((resolve) => {
        abrirPortao = resolve;
      }),
    );
    h.lidos = [];
    h.lidasParticoes = [];
    estados.length = 0;
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.lidos).toEqual(['raiz', 'fora']));
    await esperar();
    expect(r.result.current.estado.tipo).toBe('carregando');
    abrirPortao();
    await waitFor(() => {
      const { estado } = r.result.current;
      expect(estado.tipo === 'pronta' ? estado.recuperados : null).toEqual(['fora']);
    });
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    const juntos = estados.filter(
      (e): e is Extract<Estado, { tipo: 'pronta' }> =>
        e.tipo === 'pronta' && e.recuperados.includes('fora'),
    );
    expect(juntos.length).toBeGreaterThan(0);
    for (const e of juntos) {
      expect(e.linhas.flatMap((l) => l.skus.map((s) => s.sku))).toEqual(['SKU-1']);
    }
    expect(h.lidasParticoes).toEqual(['raiz', 'fora']);
  });

  it('the root pointer refuted by a doc the cache held ⇒ the family is marked cached', async () => {
    raizComPonteiro({ paiId: 'outra' });
    h.produtosDoCache.add('fora');
    const familia = await ate(abrir(), 'pronta');
    expect(familia).toMatchObject({ ponteiroRefutado: 'fora', doCache: true });
  });

  it('NEAR-MISS: a ?produto= the page ignores, answered by the cache, never marks the family cached', async () => {
    h.produtos.set('x', { nome: 'Outro', paiId: 'outra' });
    h.produtosDoCache.add('x');
    const familia = await ate(abrir({ produtoParam: 'x' }), 'pronta');
    expect(familia).toMatchObject({
      doCache: false,
      recuperados: [],
      foraDaLista: [],
      ponteiroRefutado: null,
    });
  });
});

describe('useFamiliaAmazon — what atualizar shows while it reads', () => {
  /** Opens the root and records every state it renders. */
  function abrirGravando() {
    const tipos: Estado['tipo'][] = [];
    const r = renderHook(() => {
      const saida = useFamiliaAmazon({
        db,
        id: 'raiz',
        contaId: 'conta-1',
        produtoParam: null,
        sku: null,
      });
      tipos.push(saida.estado.tipo);
      return saida;
    }, envolver(novoClient()));
    return { r, tipos };
  }

  it('the same produtos ⇒ the rows stay on screen while every partition is read again', async () => {
    const { r, tipos } = abrirGravando();
    await ate(r, 'pronta');
    tipos.length = 0;
    act(() => r.result.current.atualizar());
    await waitFor(() => expect(h.lidasParticoes).toHaveLength(6));
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
    expect(new Set(tipos)).toEqual(new Set(['pronta']));
  });

  it('reads that all answer before the page renders again ⇒ every partition is still read again', async () => {
    const { r } = abrirGravando();
    await ate(r, 'pronta');
    h.lidasParticoes = [];
    // One act scope: React renders only once every read has answered and the hold is over.
    await act(async () => {
      r.result.current.atualizar();
      await esperar();
    });
    await waitFor(() => expect(h.lidasParticoes).toEqual(['raiz', 'f1', 'f2']));
    await waitFor(() => expect(r.result.current.atualizando).toBe(false));
  });

  it("NEAR-MISS: a child added ⇒ the page waits for the new list's partitions, never showing the old ones under it", async () => {
    const { r, tipos } = abrirGravando();
    await ate(r, 'pronta');
    tipos.length = 0;
    h.filhos = filhos(3);
    act(() => r.result.current.atualizar());
    await waitFor(() => {
      const { estado } = r.result.current;
      expect(estado.tipo === 'pronta' ? estado.linhas.length : 0).toBe(4);
    });
    expect(tipos).toContain('carregando');
  });
});
