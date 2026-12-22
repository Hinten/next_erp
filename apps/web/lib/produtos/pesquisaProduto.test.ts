import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { pesquisarProdutos, etapasCatalogo, prefixoNome } from './pesquisaProduto';

const { getDocs, getDoc, execute, byIds, lookup } = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  execute: vi.fn(),
  byIds: vi.fn(),
  lookup: vi.fn(),
}));
vi.mock('firebase/firestore', () => ({ getDocs, getDoc }));
vi.mock('firebase/firestore/pipelines', () => ({ execute }));
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: byIds }));
// The item-id `in` lookups run as one-shot pipelines (a Listen `in` full-scans
// on Firestore Enterprise); `lookupByValue` has its own test.
vi.mock('@/lib/data/lookupByValue', () => ({ lookupByValue: lookup }));
vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    resolvePath: () => 'produtos',
    ref: () => 'produtos',
    docRef: (_db: unknown, _ctx: unknown, id: string) => id,
  },
}));
vi.mock('@/lib/data/produtoMercadoLivreLinkCollection', () => ({
  produtoMercadoLivreLinkCollection: {},
}));
vi.mock('@/lib/data/variacaoMercadoLivreLinkCollection', () => ({
  variacaoMercadoLivreLinkCollection: {},
}));
vi.mock('@/lib/data/produtoShopeeLinkCollection', () => ({
  produtoShopeeLinkCollection: {},
}));
vi.mock('@/lib/data/produtoMarketplaceSubcollections', () => ({
  prodAmazonCollection: {},
}));
vi.mock('@delfrance/data', () => ({
  buildQuery: (base: string, filters: unknown[]) => ({ base, filters }),
  buildPipeline: (_db: unknown, spec: unknown) => spec,
  isPipelineSupported: () => true,
  sanitizeSearchDsl: (t: string) => t.replace('-', ' '),
  parseSoftRead: (_schema: unknown, value: unknown) => value,
  whereEqual: (field: string, value: string) => ({ field, value }),
  whereOp: (field: string, op: string, value: string) => ({ field, op, value }),
  groupQuery: (_db: unknown, base: string) => base,
  orderByField: (field: string) => ({ order: field }),
  limit: (count: number) => ({ count }),
}));
const db = {} as Firestore;
const opts = { limit: 15 };
function row(id: string, extra: Record<string, unknown> = {}) {
  return { id, data: () => ({ nome: 'Blusa', paiId: null, ehKit: false, ...extra }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  getDocs.mockResolvedValue({ docs: [] });
  getDoc.mockResolvedValue({ exists: () => false });
  execute.mockResolvedValue({ results: [] });
  lookup.mockResolvedValue([]);
});

describe('product search priority', () => {
  it('needs only one name range on a prefix hit', async () => {
    getDocs.mockResolvedValue({ docs: [row('a')] });
    expect((await pesquisarProdutos(db, 'Blusa', opts)).stage).toBe('prefixo');
    expect(getDocs).toHaveBeenCalledTimes(1);
    expect(getDocs.mock.calls[0]![0].filters).toContainEqual({
      field: 'nome',
      op: '>=',
      value: 'Blusa',
    });
    expect(getDoc).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it('resolves the exact family before a hyphenated name prefix in the catalog', async () => {
    getDoc.mockResolvedValue({ ...row('shirt-1'), exists: () => true });
    const [sku, id, prefix] = etapasCatalogo(db, 'shirt-1');
    await expect(sku?.resolveIds?.()).resolves.toMatchObject({ ids: [] });
    await expect(id?.resolveIds?.()).resolves.toMatchObject({ ids: ['shirt-1'] });
    expect(getDoc).toHaveBeenCalledWith('shirt-1');
    expect(prefix?.filters?.[0]).toEqual({ field: 'nome', op: 'gte', value: 'shirt-1' });
  });
  it('keeps variation choices when a hyphenated parent name is also its id', async () => {
    getDocs
      .mockResolvedValueOnce({ docs: [] })
      .mockResolvedValueOnce({ docs: [row('shirt-1'), row('child', { paiId: 'shirt-1' })] });
    const result = await pesquisarProdutos(db, 'shirt-1', opts);
    expect(result.rows.map((r) => r.id)).toEqual(['shirt-1', 'child']);
    expect(getDoc).not.toHaveBeenCalled();
  });
  it('checks only exact SKU and GTIN and deduplicates hits', async () => {
    getDocs.mockResolvedValue({ docs: [row('child', { paiId: 'parent' })] });
    const result = await pesquisarProdutos(db, ' 00123456 ', opts);
    expect(result.rows.map((r) => r.id)).toEqual(['child']);
    expect(getDocs.mock.calls.map(([q]) => q.filters[0])).toEqual([
      { field: 'gtin', value: '00123456' },
      { field: 'sku', value: '00123456' },
    ]);
    expect(getDoc).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it('returns only the parent for bulk editing a child SKU', async () => {
    getDocs.mockResolvedValue({ docs: [row('child', { paiId: 'parent' })] });
    byIds.mockResolvedValue(new Map([['parent', row('parent').data()]]));
    const result = await pesquisarProdutos(db, 'abc-1', { ...opts, parents: true });
    expect(result.rows.map((r) => r.id)).toEqual(['parent']);
    expect(getDocs).toHaveBeenCalledTimes(1);
  });
  it('keeps the member for MLBU picker hits and skips unrelated lookups', async () => {
    getDocs
      .mockResolvedValueOnce({ docs: [] })
      .mockResolvedValueOnce({ docs: [{ ref: { parent: { parent: { id: 'member' } } } }] });
    byIds.mockResolvedValue(new Map([['member', row('member').data()]]));
    expect((await pesquisarProdutos(db, 'mlbu-123456', opts)).rows[0]?.id).toBe('member');
    expect(getDocs).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
  });
  it('continues past excluded and kit matches while keeping the constraints', async () => {
    getDocs
      .mockResolvedValueOnce({ docs: [row('self'), row('kit', { ehKit: true })] })
      .mockResolvedValueOnce({ docs: [row('ok')] });
    const result = await pesquisarProdutos(db, 'Blusa', {
      ...opts,
      filters: [{ field: 'ehKit', op: 'eq', value: false }],
      excludeIds: ['self'],
    });
    expect(result.rows.map((r) => r.id)).toEqual(['ok']);
    expect(getDocs).toHaveBeenCalledTimes(2);
    expect(getDoc).not.toHaveBeenCalled();
  });
  it('tries the indexed words before the last substring search', async () => {
    vi.stubEnv('NEXT_PUBLIC_USE_FIREBASE_EMULATOR', 'false');
    try {
      execute
        .mockResolvedValueOnce({ results: [] })
        .mockResolvedValueOnce({ results: [row('mid')] });
      const result = await pesquisarProdutos(db, 'blusa azul', opts);
      expect(result.stage).toBe('trecho');
      expect(execute.mock.calls[0]![0].textSearch).toEqual({ query: 'blusa azul' });
      expect(execute.mock.calls[1]![0].search).toEqual({
        fields: ['nome', 'sku'],
        term: 'blusa azul',
      });
      expect(etapasCatalogo(db, 'porta-lápis')).toContainEqual(
        expect.objectContaining({ textSearch: { query: 'porta lápis' } }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  // Production, 2026-12-16: a pasted `​MLB1940716232` walked six stages to
  // "Nenhum resultado." in ~11 s. The catalog must plan ONE indexed lookup.
  it('plans a single listing lookup for an id pasted with an invisible character', async () => {
    getDocs.mockResolvedValue({ docs: [] });
    const stages = etapasCatalogo(db, '​MLB1940716232');
    expect(stages).toHaveLength(1);
    await stages[0]!.resolveIds!();
    expect(lookup.mock.calls.map(([, spec]) => spec.where)).toEqual([
      { field: 'id', op: 'in', value: ['MLB1940716232'] },
      { field: 'itemId', op: 'in', value: ['MLB1940716232'] },
    ]);
    expect(getDocs).not.toHaveBeenCalled();
  });
  it('bounds the nome range on the cleaned term, in the catalog and its classic fallback', () => {
    expect(prefixoNome('​Camiseta‎')).toEqual([
      { field: 'nome', op: 'gte', value: 'Camiseta' },
      { field: 'nome', op: 'lte', value: 'Camiseta' },
    ]);
    expect(etapasCatalogo(db, '﻿Camiseta')[0]?.filters).toEqual(prefixoNome('Camiseta'));
  });
  // The picker builds its OWN nome range (not `prefixoNome`), and the catalog's
  // substring stages read the term directly — both must get the cleaned one.
  it('searches the picker nome range and the catalog substring stages by the cleaned term', () => {
    getDocs.mockResolvedValue({ docs: [row('a')] });
    return pesquisarProdutos(db, '​Blusa', opts).then(() => {
      expect(getDocs.mock.calls[0]![0].filters).toContainEqual({
        field: 'nome',
        op: '>=',
        value: 'Blusa',
      });
      expect(etapasCatalogo(db, '​blusa azul').at(-1)).toMatchObject({
        search: { fields: ['nome', 'sku'], term: 'blusa azul' },
      });
    });
  });
  it('finds a picker row for an id pasted with an invisible character', async () => {
    lookup.mockResolvedValueOnce([
      { id: 'link', ref: { parent: { parent: { id: 'kit' } } }, data: {} },
    ]);
    byIds.mockResolvedValue(new Map([['kit', row('kit').data()]]));
    const result = await pesquisarProdutos(db, '#MLB 1940716232​', opts);
    expect(result).toMatchObject({ stage: 'anuncio', rows: [{ id: 'kit' }] });
    expect(lookup.mock.calls[0]![1].where).toEqual({
      field: 'id',
      op: 'in',
      value: ['MLB1940716232'],
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it('does not treat failures or stale requests as empty results', async () => {
    getDocs.mockRejectedValueOnce(new Error('denied'));
    await expect(pesquisarProdutos(db, 'blusa', opts)).rejects.toThrow('denied');
    const abort = new AbortController();
    const pending = pesquisarProdutos(db, 'blusa', { ...opts, signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(getDocs).toHaveBeenCalledTimes(2);
    expect(getDoc).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});
