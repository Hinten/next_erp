import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lerEstoqueTikTok } from './stock';

const mocks = vi.hoisted(() => ({
  getDocsFromServer: vi.fn<(request: unknown) => Promise<unknown>>(),
  getDocsByIds: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  documentId: () => '__name__',
  orderBy: (...args: unknown[]) => ({ orderBy: args }),
  getDocsFromServer: mocks.getDocsFromServer,
}));
vi.mock('@delfrance/data', () => ({
  groupQuery: () => 'estoques',
  buildQuery: (base: unknown, filters: unknown[]) => ({ base, filters }),
  paginate: ({ after, pageSize }: { after?: unknown; pageSize: number }) => [{ after, pageSize }],
  whereOp: (field: string, op: string, values: string[]) => ({ field, op, values }),
  // The converter's own soft parse; the fakes below are deliberately partial.
  parseSoftRead: (_schema: unknown, raw: unknown) => raw,
}));
vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: { resolvePath: () => 'produtos' },
}));
// The SKU batches run as one-shot pipelines (`lookupByValue` has its own test).
vi.mock('@/lib/data/lookupByValue', () => ({ lookupByValue: mocks.lookup }));
vi.mock('@/lib/data/estoqueProdutoCollection', () => ({
  estoqueProdutoCollection: { converter: {} },
}));
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: mocks.getDocsByIds }));

const db = {} as Firestore;
const DEPOSITO = 'D1';

type ProdutoFake = {
  sku: string;
  paiId?: string;
  filhoUnicoId?: string;
  ehKit?: boolean;
  componentesKit?: Record<string, { quantidade: number; limitarEstoque?: boolean }>;
};

type EstoqueFake = {
  produtoId: string;
  estoqueId: string;
  depositoOuterRef: string;
  quantidade: unknown;
  quantidadeReservada: unknown;
};

function estoque(
  produtoId: string,
  quantidade: unknown,
  quantidadeReservada: unknown,
  outro: Partial<EstoqueFake> = {},
): EstoqueFake {
  return {
    produtoId,
    estoqueId: 'est-' + produtoId + '-' + DEPOSITO,
    depositoOuterRef: 'documents/depositos/' + DEPOSITO,
    quantidade,
    quantidadeReservada,
    ...outro,
  };
}

function simularFirestore(produtos: Record<string, ProdutoFake>, estoques: EstoqueFake[] = []) {
  mocks.getDocsByIds.mockImplementation(
    (_db: unknown, _collection: unknown, ids: string[], _ctx: unknown, options: unknown) => {
      expect(options).toEqual({ source: 'server' });
      return Promise.resolve(new Map(Object.entries(produtos).filter(([id]) => ids.includes(id))));
    },
  );
  mocks.lookup.mockImplementation(
    (
      _db: unknown,
      spec: {
        source: { collection: { resolvePath: () => string } };
        where: { field: string; op: string; value: string[] };
      },
    ) => {
      // An `in` — so a pipeline, never a Listen, which on Enterprise walks all of
      // `produtos` for every batch.
      expect(spec.source.collection.resolvePath()).toBe('produtos');
      expect(spec.where).toMatchObject({ field: 'sku', op: 'in' });
      expect(spec.where.value.length).toBeLessThanOrEqual(30);
      return Promise.resolve(
        Object.entries(produtos)
          .filter(([, produto]) => spec.where.value.includes(produto.sku))
          .map(([id, produto]) => ({ id, ref: { path: 'produtos/' + id }, data: produto })),
      );
    },
  );
  mocks.getDocsFromServer.mockImplementation((request) => {
    const { base, filters } = request as {
      base: string;
      filters: [
        { field: string; op: string; values: string[] },
        unknown?,
        { after?: object; pageSize: number }?,
      ];
    };
    const [consulta, , pagina] = filters;
    expect(consulta.op).toBe('in');
    expect(base).toBe('estoques');
    expect(consulta).toEqual({
      field: 'depositoOuterRef',
      op: 'in',
      values: ['documents/depositos/D1', 'depositos/D1'],
    });
    expect(pagina).toBeDefined();
    const disponiveis = estoques
      .filter((row) => consulta.values.includes(row.depositoOuterRef))
      .map((row) => ({
        ref: { path: ['produtos', row.produtoId, 'estoques', row.estoqueId].join('/') },
        data: () => row,
      }));
    const depois = pagina?.after as { ref: { path: string } } | undefined;
    const inicio = depois
      ? disponiveis.findIndex((doc) => doc.ref.path === depois.ref.path) + 1
      : 0;
    const docs = disponiveis.slice(inicio, inicio + (pagina?.pageSize ?? 0));
    return Promise.resolve({ docs, size: docs.length });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('lerEstoqueTikTok', () => {
  it('reads exact seller SKUs in batches and distinguishes a real zero from a missing SKU', async () => {
    const adicionais = Array.from({ length: 29 }, (_, i) => 'SKU-' + i);
    simularFirestore({ primeira: { sku: '001-A' }, segunda: { sku: 'SEM-SALDO' } }, [
      estoque('primeira', 11.9, 3.1, { estoqueId: 'legado', depositoOuterRef: 'depositos/D1' }),
      estoque('primeira', 99, 0, { depositoOuterRef: 'documents/depositos/D2' }),
    ]);
    const result = await lerEstoqueTikTok(db, DEPOSITO, [
      '001-A',
      '1-A',
      'SEM-SALDO',
      ...adicionais,
    ]);
    expect(result.get('001-A')).toMatchObject({ status: 'ok', quantidade: 8 });
    expect(result.get('1-A')).toEqual({ status: 'sku-nao-encontrado' });
    expect(result.get('SEM-SALDO')).toMatchObject({ status: 'ok', quantidade: 0 });
    // 32 SKUs: two batches of at most 30, then one warehouse page.
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(mocks.getDocsFromServer).toHaveBeenCalledTimes(1);
  });

  it('resolves variants and sole-member legacy stock without summing duplicate warehouse documents', async () => {
    const produtos = {
      raiz: { sku: 'PAI', filhoUnicoId: 'unico' },
      unico: { sku: 'VAR-1', paiId: 'raiz' },
      outro: { sku: 'VAR-2', paiId: 'outro-pai' },
      colisaoA: { sku: 'DUP' },
      colisaoB: { sku: 'DUP' },
      indeterminado: { sku: 'EST-DUP' },
    };
    const legado = estoque('raiz', 6, 2, { estoqueId: 'legado' });
    const estoques = [
      legado,
      estoque('outro', 8, 14),
      estoque('outro', 99, 0, { estoqueId: 'outro-legado' }),
      estoque('indeterminado', 3, 1, { estoqueId: 'legado-x' }),
      estoque('indeterminado', 4, 1, { estoqueId: 'legado-y' }),
    ];
    const skus = ['PAI', 'VAR-1', 'VAR-2', 'DUP', 'EST-DUP'];
    simularFirestore(produtos, estoques);
    const result = await lerEstoqueTikTok(db, DEPOSITO, skus);
    expect(result.get('PAI')).toMatchObject({ status: 'ok', estoqueId: 'unico', quantidade: 4 });
    expect(result.get('VAR-1')).toEqual(result.get('PAI'));
    expect(result.get('VAR-2')).toMatchObject({ status: 'ok', quantidade: 0 });
    expect(result.get('DUP')).toEqual({ status: 'sku-ambiguo' });
    expect(result.get('EST-DUP')).toMatchObject({ status: 'estoque-indeterminado' });

    simularFirestore(produtos, [...estoques, estoque('unico', 0, 0)]);
    const resultComZero = await lerEstoqueTikTok(db, DEPOSITO, ['PAI']);
    expect(resultComZero.get('PAI')).toMatchObject({ status: 'ok', quantidade: 0 });
  });

  it('uses a kit’s constraining components and their sellable units without adding the kit’s own stock', async () => {
    simularFirestore(
      {
        kit: {
          sku: 'KIT-PAI',
          ehKit: true,
          filhoUnicoId: 'espelho',
          componentesKit: { familia: { quantidade: 2 }, componente: { quantidade: 1 } },
        },
        espelho: { sku: 'KIT', ehKit: true, paiId: 'kit' },
        familia: { sku: 'INSUMO', filhoUnicoId: 'filho' },
        filho: { sku: 'INSUMO-UN', paiId: 'familia' },
        componente: { sku: 'OUTRO' },
        semComponente: {
          sku: 'KIT-IND',
          ehKit: true,
          componentesKit: { faltante: { quantidade: 1 } },
        },
        kitLivre: {
          sku: 'KIT-LIVRE',
          ehKit: true,
          componentesKit: { componente: { quantidade: 8, limitarEstoque: false } },
        },
      },
      [
        estoque('kit', 98, 0),
        estoque('filho', 9, 2),
        estoque('componente', 7, -3),
        estoque('kitLivre', 10, -1),
      ],
    );
    const result = await lerEstoqueTikTok(db, DEPOSITO, ['KIT', 'KIT-IND', 'KIT-LIVRE']);
    expect(result.get('KIT')).toMatchObject({ status: 'ok', estoqueId: 'kit', quantidade: 3 });
    expect(result.get('KIT-IND')).toMatchObject({ status: 'estoque-indeterminado' });
    expect(result.get('KIT-LIVRE')).toMatchObject({ status: 'ok', quantidade: 10 });
  });

  it('finds stock on a later warehouse page before reporting a known zero', async () => {
    const anteriores = Array.from({ length: 300 }, (_, i) => estoque('antes-' + i, 1, 0));
    simularFirestore({ p: { sku: 'P' } }, [...anteriores, estoque('p', 7, 1)]);
    const result = await lerEstoqueTikTok(db, DEPOSITO, ['P']);
    expect(result.get('P')).toMatchObject({ status: 'ok', quantidade: 6 });
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    expect(mocks.getDocsFromServer).toHaveBeenCalledTimes(2);
  });

  it('fails on a server stock read error without manufacturing zeros', async () => {
    simularFirestore({ p: { sku: 'P' } });
    mocks.getDocsFromServer.mockRejectedValueOnce(new Error('stock read failed'));
    await expect(lerEstoqueTikTok(db, DEPOSITO, ['P'])).rejects.toThrow('stock read failed');
  });
});
