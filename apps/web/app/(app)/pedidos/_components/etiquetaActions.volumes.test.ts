import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import {
  DIMENSOES_PADRAO,
  estimarDimensoes,
  volumePadrao,
  type Pedido,
  type ProdutoMedidas,
} from '@delfrance/schemas';

/**
 * The volumes a Melhor Envio label is bought with (`volumesDoCarrinho`): the pedido's stored ones,
 * or the Frete tab's default Volume built for the payload alone — so a pedido that stores none (a
 * paid, edit-locked marketplace import) is never bought for Melhor Envio's fabricated box.
 */

const h = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock('./tabs/frete/produtoPeso', async (importActual) => ({
  ...(await importActual<typeof import('./tabs/frete/produtoPeso')>()),
  fetchProdutoPesoMap: h.fetch,
}));

const { volumesDoCarrinho } = await import('./etiquetaActions');

const db = {} as Firestore;
type Frete = NonNullable<Pedido['freteInicial']>;

function medidas(over: Partial<ProdutoMedidas> = {}): ProdutoMedidas {
  return {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ...over,
  };
}

const VOLUME_GRAVADO = {
  quantidade: 1,
  especie: 'Caixa',
  marca: null,
  numero: null,
  pesoBruto: 3,
  pesoLiquido: 2.7,
  dimensoes: { altura: 30, largura: 30, comprimento: 30 },
  lacres: null,
};

const ITENS = [{ produtoUid: 'produtos/p1', quantidade: 2 }] as Parameters<
  typeof volumesDoCarrinho
>[2];

beforeEach(() => {
  h.fetch.mockReset();
});

describe('volumesDoCarrinho', () => {
  it('stored volumes are bought as they are — no produto read', async () => {
    const frete = { volumes: [VOLUME_GRAVADO] } as unknown as Frete;
    expect(await volumesDoCarrinho(db, frete, ITENS)).toEqual([VOLUME_GRAVADO]);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('⭐ none stored ⇒ the Frete tab’s default Volume, from the produto measures', async () => {
    const m = {
      p1: medidas({ pesoBrutoKg: 0.25, alturaCm: 3, larguraCm: 25, profundidadeCm: 19 }),
    };
    h.fetch.mockResolvedValue(m);
    for (const vazio of [null, []]) {
      const frete = { volumes: vazio } as unknown as Frete;
      const volumes = await volumesDoCarrinho(db, frete, ITENS);
      expect(volumes).toEqual([volumePadrao(0.5, estimarDimensoes(ITENS, m))]);
    }
    // Normalized ids: the legacy full path reads the bare produto.
    expect(h.fetch).toHaveBeenCalledWith(db, ['p1']);
  });

  it('an unresolvable produto weighs 1 kg per unit with the default box (never Melhor Envio’s 20 cm cube)', async () => {
    h.fetch.mockResolvedValue({ p1: null });
    const [v] = (await volumesDoCarrinho(db, { volumes: null } as unknown as Frete, ITENS))!;
    expect(v).toMatchObject({ pesoBruto: 2, dimensoes: DIMENSOES_PADRAO });
  });

  it('⚠️ a produto read failure REJECTS — the buy shows it instead of pricing a guess', async () => {
    const falha = new Error('unavailable');
    h.fetch.mockRejectedValue(falha);
    await expect(volumesDoCarrinho(db, { volumes: null } as unknown as Frete, ITENS)).rejects.toBe(
      falha,
    );
  });
});
