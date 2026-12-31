import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Produto } from '@delfrance/schemas';

// Mock the Firestore SDK (only `getDoc` is used) and the produtoCollection
// handle (only `docRef`, which we make an identity stub so we can assert which
// id was looked up).
vi.mock('firebase/firestore', () => ({
  getDoc: vi.fn(),
}));

vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    docRef: vi.fn((_db: unknown, _ctx: unknown, id: string) => ({ id })),
  },
}));

import { getDoc } from 'firebase/firestore';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { lerProdutoUmaVez, precoFromProduto } from './precoLookup';

const getDocMock = vi.mocked(getDoc);
const docRefMock = vi.mocked(produtoCollection.docRef);

function produto(overrides: Partial<Produto>): Produto {
  return { nome: 'Produto', ...overrides } as Produto;
}

/** A price map with one entry in `listaA`, or none. */
function precosA(valor: number | null): Produto['precos'] {
  return valor === null ? null : { listaA: { valor } };
}

function pai(valor: number | null, propagatePriceToChildren: boolean): Produto {
  return produto({ precos: precosA(valor), propagatePriceToChildren });
}

function filho(valor: number | null): Produto {
  return produto({ paiId: 'pai-1', precos: precosA(valor) });
}

const db = {} as never;

afterEach(() => {
  vi.clearAllMocks();
});

describe('precoFromProduto — reads the parent for every variation child', () => {
  it('a produto with no paiId never reads Firestore', async () => {
    await expect(precoFromProduto(db, produto({ precos: precosA(42) }), 'listaA')).resolves.toBe(
      42,
    );
    expect(getDocMock).not.toHaveBeenCalled();
  });

  it('a PRICED child still reads its parent — its own price no longer short-circuits — and takes the propagating parent’s', async () => {
    getDocMock.mockResolvedValue({ data: () => pai(10.5, true) } as never);

    await expect(precoFromProduto(db, filho(12), 'listaA')).resolves.toBe(10.5);
    expect(docRefMock).toHaveBeenCalledWith(db, {}, 'pai-1');
    expect(getDocMock).toHaveBeenCalledTimes(1);
  });

  it('a non-propagating parent leaves the child its own price', async () => {
    getDocMock.mockResolvedValue({ data: () => pai(10.5, false) } as never);

    await expect(precoFromProduto(db, filho(12), 'listaA')).resolves.toBe(12);
  });

  it('a missing parent document ⇒ null', async () => {
    getDocMock.mockResolvedValue({ data: () => undefined } as never);

    await expect(precoFromProduto(db, filho(12), 'listaA')).resolves.toBeNull();
  });

  it('uses the reader it is given instead of its own getDoc', async () => {
    const lerPai = vi.fn(async () => pai(10.5, true));

    await expect(precoFromProduto(db, filho(12), 'listaA', lerPai)).resolves.toBe(10.5);
    expect(lerPai).toHaveBeenCalledWith('pai-1');
    expect(getDocMock).not.toHaveBeenCalled();
  });
});

describe('lerProdutoUmaVez — one read per id for the life of the reader', () => {
  it('two sizes of one family read their parent ONCE; a different id is its own read', async () => {
    getDocMock.mockImplementation(
      async (ref) =>
        ({
          data: () =>
            (ref as unknown as { id: string }).id === 'pai-1' ? pai(10.5, true) : undefined,
        }) as never,
    );
    const ler = lerProdutoUmaVez(db);

    const [p, m] = await Promise.all([
      precoFromProduto(db, filho(12), 'listaA', ler),
      precoFromProduto(db, filho(null), 'listaA', ler),
    ]);
    expect([p, m]).toEqual([10.5, 10.5]);
    expect(getDocMock).toHaveBeenCalledTimes(1);

    await ler('outro');
    expect(getDocMock).toHaveBeenCalledTimes(2);
  });

  it('a NEW reader reads again — the memo never outlives its batch', async () => {
    getDocMock.mockResolvedValue({ data: () => pai(10.5, true) } as never);

    await lerProdutoUmaVez(db)('pai-1');
    await lerProdutoUmaVez(db)('pai-1');
    expect(getDocMock).toHaveBeenCalledTimes(2);
  });
});
