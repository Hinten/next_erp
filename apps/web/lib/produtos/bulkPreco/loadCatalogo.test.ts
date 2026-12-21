import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  custoDoKit,
  type ComponentesKit,
  type ListaDePrecos,
  type Produto,
} from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';

import { computeRecalculoRow } from './computeRecalculo';
import {
  loadKitResolucao,
  toProdutoPrecoRow,
  type ComponenteProdutoData,
  type FetchMedidas,
  type ProdutoPrecoRow,
} from './loadCatalogo';

// Both default fetchers (cost and the shared kit-weight loader) read through
// `getDocsByIds`; each test serves them from one in-memory catalogue.
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: vi.fn() }));
const batchMock = vi.mocked(getDocsByIds);

type Doc = Record<string, unknown>;

/** Serve each by-ids read from one catalogue, echoing only the ids asked for. */
function catalogue(docs: Record<string, Doc>) {
  batchMock.mockImplementation(async (_db, _handle, ids) => {
    const out = new Map<string, Doc>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out as never;
  });
}

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

beforeEach(() => {
  batchMock.mockReset();
  catalogue({});
});

function fakeSnap(id: string, data: Partial<Produto>): QueryDocumentSnapshot<Produto> {
  return { id, data: () => data as Produto } as unknown as QueryDocumentSnapshot<Produto>;
}

describe('toProdutoPrecoRow', () => {
  it('projects the slim fields and extracts categoriaId from the outerRef', () => {
    const row = toProdutoPrecoRow(
      fakeSnap('p1', {
        sku: 'SKU1',
        nome: 'Produto 1',
        custo: 10,
        precos: { lista1: { valor: 20 } },
        categoriaProdutoOuterRef: 'documents/categorias/cat1',
        pesoBrutoKg: 1.5,
        pesoLiquidoKg: 1.2,
        ehKit: false,
        componentesKit: null,
      }),
    );

    expect(row).toEqual<ProdutoPrecoRow>({
      id: 'p1',
      sku: 'SKU1',
      nome: 'Produto 1',
      custo: 10,
      precos: { lista1: { valor: 20 } },
      categoriaId: 'cat1',
      pesoBrutoKg: 1.5,
      pesoLiquidoKg: 1.2,
      ehKit: false,
      componentesKit: null,
    });
  });

  it('handles the trailing-id extraction on a nested (subcollection) outerRef', () => {
    const row = toProdutoPrecoRow(
      fakeSnap('p1', {
        sku: null,
        nome: 'Produto',
        custo: null,
        precos: null,
        categoriaProdutoOuterRef: 'documents/categorias/parentCat/sub/cat9',
        pesoBrutoKg: null,
        pesoLiquidoKg: null,
        ehKit: false,
        componentesKit: null,
      }),
    );
    expect(row.categoriaId).toBe('cat9');
  });

  it('maps a null categoriaProdutoOuterRef (and every other optional field) to null without throwing', () => {
    const row = toProdutoPrecoRow(
      fakeSnap('p2', {
        sku: null,
        nome: 'Produto 2',
        custo: null,
        precos: null,
        categoriaProdutoOuterRef: null,
        pesoBrutoKg: null,
        pesoLiquidoKg: null,
        ehKit: true,
        componentesKit: { c1: { quantidade: 2, limitarEstoque: true, timestamp: null } },
      }),
    );

    expect(row.categoriaId).toBeNull();
    expect(row.sku).toBeNull();
    expect(row.custo).toBeNull();
    expect(row.precos).toBeNull();
    expect(row.ehKit).toBe(true);
    expect(row.componentesKit).toEqual({
      c1: { quantidade: 2, limitarEstoque: true, timestamp: null },
    });
  });
});

describe('loadKitResolucao', () => {
  const kitRow: ProdutoPrecoRow = {
    id: 'kit1',
    sku: 'KIT1',
    nome: 'Kit 1',
    custo: null,
    precos: null,
    categoriaId: null,
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    ehKit: true,
    componentesKit: { comp1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
  };
  const parentOfComp1: ProdutoPrecoRow = {
    id: 'parentOfComp1',
    sku: 'PAR1',
    nome: 'Parent of comp1',
    custo: 50,
    precos: null,
    categoriaId: null,
    pesoBrutoKg: 2,
    pesoLiquidoKg: 1.8,
    ehKit: false,
    componentesKit: null,
  };
  const produtos = [kitRow, parentOfComp1];
  const db = {} as unknown as Firestore;
  const semMedidas: FetchMedidas = async () => ({});

  it('seeds the cost maps from the parent rows (own paiId is always null)', async () => {
    const fetch = vi.fn(async () => new Map<string, ComponenteProdutoData>());
    const r = await loadKitResolucao(db, produtos, fetch, semMedidas);
    expect(r.custoByProdutoId.parentOfComp1).toBe(50);
    expect(r.paiByProdutoId.parentOfComp1).toBeNull();
    expect(r.paiByProdutoId.kit1).toBeNull();
  });

  it('fetches only the kit-component ids that are not already loaded', async () => {
    const fetch = vi.fn(async (_db: unknown, ids: string[]) => {
      expect(ids).toEqual(['comp1']);
      return new Map<string, ComponenteProdutoData>([
        ['comp1', { custo: null, paiId: 'parentOfComp1' }],
      ]);
    });

    const r = await loadKitResolucao(db, produtos, fetch, semMedidas);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(r.custoByProdutoId.comp1).toBeNull();
    expect(r.paiByProdutoId.comp1).toBe('parentOfComp1');
  });

  it('does not call the cost fetcher when no kit references an unloaded component', async () => {
    const fetch = vi.fn(async () => new Map<string, ComponenteProdutoData>());
    const selfContained: ProdutoPrecoRow[] = [
      {
        ...kitRow,
        id: 'kit2',
        // Component id happens to equal an already-loaded row's id, so
        // nothing is missing.
        componentesKit: { kit2: { quantidade: 1, limitarEstoque: true, timestamp: null } },
      },
    ];

    await loadKitResolucao(db, selfContained, fetch, semMedidas);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a component that resolves through paiByProdutoId feeds custoDoKit correctly (parent fallback path)', async () => {
    const fetch = async () =>
      new Map<string, ComponenteProdutoData>([['comp1', { custo: null, paiId: 'parentOfComp1' }]]);

    const r = await loadKitResolucao(db, produtos, fetch, semMedidas);
    const result = custoDoKit(kitRow.componentesKit, r.custoByProdutoId, r.paiByProdutoId);
    // comp1 has no own custo, but its paiId (parentOfComp1) resolves to 50.
    expect(result).toEqual({ custo: 50, faltando: [] });
  });

  it('leaves a still-unresolvable component id absent from every cost map (no throw, no recursion)', async () => {
    const fetch = async () => new Map<string, ComponenteProdutoData>();
    const r = await loadKitResolucao(db, produtos, fetch, semMedidas);
    expect(r.custoByProdutoId.comp1).toBeUndefined();
    expect(r.paiByProdutoId.comp1).toBeUndefined();
  });

  it('weight: ONE loader call for the whole catalogue, with every kit-with-components row as a root', async () => {
    const fetchMedidas = vi.fn<FetchMedidas>(async () => ({}));
    const outroKit: ProdutoPrecoRow = { ...kitRow, id: 'kit3' };
    // Near misses: an EMPTY kit and a non-kit with a stale recipe are normal produtos.
    const vazio: ProdutoPrecoRow = { ...kitRow, id: 'vazio', componentesKit: {} };
    const comum: ProdutoPrecoRow = { ...parentOfComp1, id: 'comum', componentesKit: kit({ c: 1 }) };
    await loadKitResolucao(
      db,
      [kitRow, parentOfComp1, outroKit, vazio, comum],
      async () => new Map(),
      fetchMedidas,
    );
    expect(fetchMedidas).toHaveBeenCalledTimes(1);
    expect(fetchMedidas).toHaveBeenCalledWith(db, ['kit1', 'kit3']);
  });

  it('weight: no kit rows ⇒ no loader read at all', async () => {
    const fetchMedidas = vi.fn<FetchMedidas>(async () => ({}));
    const r = await loadKitResolucao(db, [parentOfComp1], async () => new Map(), fetchMedidas);
    expect(fetchMedidas).not.toHaveBeenCalled();
    expect(r.dimensoesByProdutoId).toEqual({});
  });
});

describe('loadKitResolucao → computeRecalculoRow, through the REAL client loader (#2358)', () => {
  const db = {} as unknown as Firestore;
  // `T` is a weight-banded fixed fee: ≤ 1 kg → 10, above → 50.
  const listaPorPeso: Pick<ListaDePrecos, 'formulasCalculoPreco' | 'formulasPorCategoria'> = {
    formulasCalculoPreco: [
      {
        limiar: 100000,
        formula: 'C + T',
        taxaFixa: 0,
        custoFixo: 0,
        margemDeLucro: 0,
        comissaoMarketplace: 0,
        imposto: 0,
        frete: 0,
        marketing: 0,
        faixasTaxaFixaPeso: [
          { pesoMinKg: 0, pesoMaxKg: 1, taxaFixa: 10 },
          { pesoMinKg: 1.01, pesoMaxKg: 1000, taxaFixa: 50 },
        ],
      },
    ],
    formulasPorCategoria: null,
  };
  const linha = (over: Partial<ProdutoPrecoRow>): ProdutoPrecoRow => ({
    id: 'k',
    sku: 'KIT-1',
    nome: 'Kit',
    custo: null,
    precos: null,
    categoriaId: null,
    pesoBrutoKg: 0.1, // a stored kit weight nothing may read
    pesoLiquidoKg: 0.1,
    ehKit: true,
    componentesKit: null,
    ...over,
  });

  it('a NESTED kit is priced from its computed (recursive) weight, not the sub-kit’s stored weight', async () => {
    const k = linha({ componentesKit: kit({ s: 1 }) });
    catalogue({
      k: { ...k, paiId: null },
      // The sub-kit's stored 0.2 kg would land in the ≤ 1 kg band (fee 10).
      s: { custo: 20, pesoBrutoKg: 0.2, paiId: null, ehKit: true, componentesKit: kit({ c: 4 }) },
      c: { custo: 5, pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4, paiId: null, ehKit: false },
    });
    const r = await loadKitResolucao(db, [k]);
    // 4 × 0.5 kg = 2 kg ⇒ fee 50; cost 20 (the sub-kit's) ⇒ 70.
    expect(computeRecalculoRow(k, r, 'lista', listaPorPeso)).toMatchObject({
      erro: null,
      custo: 20,
      precoNovo: 70,
    });
  });

  it('near miss: a sub-kit with NO recipe is a normal produto — its stored weight is its weight', async () => {
    const k = linha({ componentesKit: kit({ s: 1 }) });
    catalogue({
      k: { ...k, paiId: null },
      s: { custo: 20, pesoBrutoKg: 0.2, paiId: null, ehKit: true, componentesKit: null },
    });
    const r = await loadKitResolucao(db, [k]);
    expect(computeRecalculoRow(k, r, 'lista', listaPorPeso)).toMatchObject({ precoNovo: 30 });
  });

  it('a kit that contains itself is an error row naming it — never priced at 0.25 kg', async () => {
    const k = linha({ custo: 10, componentesKit: kit({ k: 1 }) });
    catalogue({ k: { ...k, paiId: null } });
    const r = await loadKitResolucao(db, [k]);
    const out = computeRecalculoRow(k, r, 'lista', listaPorPeso);
    expect(out.precoNovo).toBeNull();
    expect(out.erro).toMatch(/^Peso do kit não calculado \(ciclo: k → k\) - KIT-1 - Kit$/);
  });

  it('a failed loader read REJECTS — the screen reports it, nothing is priced', async () => {
    const k = linha({ componentesKit: kit({ c: 1 }) });
    batchMock.mockRejectedValue(new Error('offline'));
    await expect(loadKitResolucao(db, [k])).rejects.toThrow('offline');
  });
});
