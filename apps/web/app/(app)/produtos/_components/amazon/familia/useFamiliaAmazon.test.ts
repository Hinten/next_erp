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
 * The family page's reads (PR 11-c2), against the app's own query defaults: a per-query option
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
  emVoo: 0,
  maiorEmVoo: 0,
  filhos: [] as { id: string; dados: Record<string, unknown> }[],
  /** The children read answers from the cache. */
  filhosDoCache: false,
  particoes: new Map<string, { id: string; dados: Record<string, unknown> }[]>(),
  particoesDoCache: false,
  falhaDoProduto: null as Error | null,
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
    if (h.falhaDoProduto !== null) throw h.falhaDoProduto;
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

  it('an opened child or a sole member the children read missed is named, and never read', async () => {
    h.produtos.set('raiz', { nome: 'Raiz', paiId: null, filhoUnicoId: 'fora' });
    h.filhos = [];
    const familia = await ate(abrir({ produtoParam: 'f9' }), 'pronta');
    expect(familia.foraDaLista).toEqual([
      { id: 'fora', membroUnico: true },
      { id: 'f9', membroUnico: false },
    ]);
    expect(h.lidos).toEqual(['raiz']);
    expect(h.lidasParticoes).toEqual(['raiz']);
  });

  it('NEAR-MISS: an opened child the children read returned ⇒ no warning', async () => {
    const familia = await ate(abrir({ produtoParam: 'f1' }), 'pronta');
    expect(familia.foraDaLista).toEqual([]);
  });
});
