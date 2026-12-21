import { describe, expect, it } from 'vitest';
import { DIMENSOES_PADRAO, normalizeProdutoId, type ProdutoMedidas } from './dimensoes';
import {
  CAMPOS_MEDIDAS_PRODUTO,
  idsDosProdutosParaMedidas,
  idsPaisParaMedidas,
  medidasDoProdutoArmazenado,
  pesoPedido,
  precisaDoPaiNoPedido,
  volumePadrao,
} from './volumePadrao';
import * as barrel from '../../index';

function peso(over: Partial<ProdutoMedidas> = {}): ProdutoMedidas {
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

describe('pesoPedido', () => {
  it('empty pedido → weight 1 (1kg floor)', () => {
    expect(pesoPedido([], {})).toBe(1);
  });

  it('single item, produto pesoBrutoKg 2.5, qty 3 → 7.5', () => {
    const result = pesoPedido([{ produtoUid: 'p1', quantidade: 3 }], {
      p1: peso({ pesoBrutoKg: 2.5 }),
    });
    expect(result).toBe(7.5);
  });

  it('item whose produto has both weights null but paiId → uses parent bruto', () => {
    const result = pesoPedido([{ produtoUid: 'child', quantidade: 2 }], {
      child: peso({ paiId: 'parent' }),
      parent: peso({ pesoBrutoKg: 4 }),
    });
    expect(result).toBe(8);
  });

  it('variation→parent falls back to parent pesoLiquidoKg when parent has no bruto', () => {
    const result = pesoPedido([{ produtoUid: 'child', quantidade: 1 }], {
      child: peso({ paiId: 'parent' }),
      parent: peso({ pesoLiquidoKg: 1.2 }),
    });
    expect(result).toBe(1.2);
  });

  it('variation→parent falls back to 1 when the parent is unresolvable', () => {
    const result = pesoPedido([{ produtoUid: 'child', quantidade: 2 }], {
      child: peso({ paiId: 'parent' }),
      // parent absent from the map
    });
    expect(result).toBe(2);
  });

  it('item with produto missing entirely contributes 1 * quantidade', () => {
    const result = pesoPedido([{ produtoUid: 'ghost', quantidade: 4 }], {});
    expect(result).toBe(4);
  });

  it('item with no produtoUid and null quantidade contributes 1', () => {
    const result = pesoPedido([{ produtoUid: null, quantidade: null }], {});
    expect(result).toBe(1);
  });

  it('item with no produtoUid but a quantidade contributes 1 * quantidade', () => {
    const result = pesoPedido([{ produtoUid: null, quantidade: 5 }], {});
    expect(result).toBe(5);
  });

  it('a quantidade <= 0 coerces to 1', () => {
    const withProduto = pesoPedido([{ produtoUid: 'p1', quantidade: 0 }], {
      p1: peso({ pesoBrutoKg: 2 }),
    });
    expect(withProduto).toBe(2);

    const withoutProduto = pesoPedido([{ produtoUid: null, quantidade: -3 }], {});
    expect(withoutProduto).toBe(1);
  });

  it('bruto is preferred over líquido when both are present', () => {
    const result = pesoPedido([{ produtoUid: 'p1', quantidade: 1 }], {
      p1: peso({ pesoBrutoKg: 3, pesoLiquidoKg: 9 }),
    });
    expect(result).toBe(3);
  });

  it('falls back to pesoLiquidoKg when bruto is absent', () => {
    const result = pesoPedido([{ produtoUid: 'p1', quantidade: 1 }], {
      p1: peso({ pesoLiquidoKg: 1.8 }),
    });
    expect(result).toBe(1.8);
  });

  it('a produto with both weights absent (no paiId) contributes 1 * quantidade', () => {
    const result = pesoPedido([{ produtoUid: 'p1', quantidade: 3 }], { p1: peso() });
    expect(result).toBe(3);
  });

  it('sums across multiple items, unrounded', () => {
    const result = pesoPedido(
      [
        { produtoUid: 'p1', quantidade: 2 },
        { produtoUid: null, quantidade: 1 },
      ],
      { p1: peso({ pesoBrutoKg: 1.111 }) },
    );
    expect(result).toBeCloseTo(3.222, 10);
  });

  it('a total that computes to <= 0 floors to 1', () => {
    // Not reachable through the coercions above with well-formed input, but
    // the final guard must still hold defensively.
    const result = pesoPedido([{ produtoUid: 'p1', quantidade: 1 }], {
      p1: peso({ pesoBrutoKg: 0, pesoLiquidoKg: 0 }),
    });
    // No paiId → pesoProduto falls back to the `?? 1` in the weight chain, not
    // the paiId branch — still exercises "everything resolves to the 1kg floor".
    expect(result).toBe(1);
  });

  it('resolves a legacy full-path produtoUid the same as its bare id (#1093 review)', () => {
    const result = pesoPedido([{ produtoUid: 'produtos/p1', quantidade: 2 }], {
      p1: peso({ pesoBrutoKg: 3 }),
    });
    expect(result).toBe(6);
  });
});

describe('normalizeProdutoId', () => {
  it('passes a bare id through unchanged', () => {
    expect(normalizeProdutoId('p1')).toBe('p1');
  });

  it('takes the last segment of a legacy full path', () => {
    expect(normalizeProdutoId('produtos/p1')).toBe('p1');
  });

  it('returns null for null, undefined or empty', () => {
    expect(normalizeProdutoId(null)).toBeNull();
    expect(normalizeProdutoId(undefined)).toBeNull();
    expect(normalizeProdutoId('')).toBeNull();
  });
});

describe('volumePadrao', () => {
  it('Volume.padrao(4) matches the legacy factory', () => {
    expect(volumePadrao(4)).toEqual({
      quantidade: 1,
      especie: 'Pacote',
      marca: null,
      numero: null,
      pesoBruto: 4,
      pesoLiquido: 3.6,
      dimensoes: DIMENSOES_PADRAO,
      lacres: null,
    });
  });

  it('defaults pesoBruto to 1 (0.9 líquido) when called with no argument', () => {
    const v = volumePadrao();
    expect(v.pesoBruto).toBe(1);
    expect(v.pesoLiquido).toBe(0.9);
  });
});

describe('idsDosProdutosParaMedidas — the first read wave', () => {
  it('dedupes, drops empties and normalizes legacy full paths, sorted', () => {
    expect(
      idsDosProdutosParaMedidas(['p2', 'produtos/p1', null, undefined, '', 'p1', 'p2']),
    ).toEqual(['p1', 'p2']);
  });
});

describe('idsPaisParaMedidas — the second read wave', () => {
  it('a variation with neither its own weight nor its own box needs its parent', () => {
    expect(idsPaisParaMedidas({ v: peso({ paiId: 'pai' }) })).toEqual(['pai']);
  });

  it('⚠️ a variation WITH a weight but NO box still needs its parent (the box fallback)', () => {
    expect(idsPaisParaMedidas({ v: peso({ pesoBrutoKg: 0.25, paiId: 'pai' }) })).toEqual(['pai']);
    // One missing axis is no box.
    expect(
      idsPaisParaMedidas({
        v: peso({ pesoBrutoKg: 0.25, alturaCm: 3, larguraCm: 25, paiId: 'pai' }),
      }),
    ).toEqual(['pai']);
  });

  it('⚠️ NEAR-MISS: a self-sufficient variation (weight AND a full box) needs no parent', () => {
    expect(
      idsPaisParaMedidas({
        v: peso({
          pesoBrutoKg: 0.25,
          alturaCm: 3,
          larguraCm: 25,
          profundidadeCm: 19,
          paiId: 'pai',
        }),
      }),
    ).toEqual([]);
  });

  it('skips a parent already in the map, a missing produto and a produto with no parent', () => {
    expect(
      idsPaisParaMedidas({
        a: peso({ paiId: 'pai' }),
        b: peso({ paiId: 'pai' }),
        pai: peso({ pesoBrutoKg: 1 }),
        c: null,
        d: peso(),
      }),
    ).toEqual([]);
    expect(idsPaisParaMedidas({ a: peso({ paiId: 'z' }), b: peso({ paiId: 'y' }) })).toEqual([
      'y',
      'z',
    ]);
  });

  it('a parent id that collides with Object.prototype is still asked for', () => {
    // A plain-object map answers `'constructor' in m` with true — the parent
    // would read as "already in the map" and never be loaded.
    expect(idsPaisParaMedidas({ v: peso({ paiId: 'constructor' }) })).toEqual(['constructor']);
  });
});

describe('precisaDoPaiNoPedido — the pedido rule, not the kit-component one', () => {
  const caixa = { alturaCm: 3, larguraCm: 25, profundidadeCm: 19 };

  it('both weights null-or-zero, or an incomplete box → needs the parent', () => {
    expect(precisaDoPaiNoPedido(peso({ ...caixa }))).toBe(true);
    expect(precisaDoPaiNoPedido(peso({ pesoBrutoKg: 0, pesoLiquidoKg: 0, ...caixa }))).toBe(true);
    expect(precisaDoPaiNoPedido(peso({ pesoBrutoKg: 1, ...caixa, alturaCm: 0 }))).toBe(true);
  });

  it('⚠️ NEAR-MISS: ONE weight and a full box is enough (unlike precisaDoPaiNoRollup)', () => {
    expect(precisaDoPaiNoPedido(peso({ pesoBrutoKg: 1, ...caixa }))).toBe(false);
    expect(precisaDoPaiNoPedido(peso({ pesoLiquidoKg: 1, ...caixa }))).toBe(false);
  });
});

describe('medidasDoProdutoArmazenado — a stored produto, unparsed', () => {
  it('reads the six fields as stored', () => {
    expect(
      medidasDoProdutoArmazenado({
        pesoBrutoKg: 0.25,
        pesoLiquidoKg: 0.2,
        alturaCm: 3,
        larguraCm: 25,
        profundidadeCm: 19,
        paiId: 'pai',
        nome: 'ignored',
      }),
    ).toEqual(
      peso({
        pesoBrutoKg: 0.25,
        pesoLiquidoKg: 0.2,
        alturaCm: 3,
        larguraCm: 25,
        profundidadeCm: 19,
        paiId: 'pai',
      }),
    );
  });

  it('an absent, null, non-finite or non-number field reads null — never a throw', () => {
    expect(
      medidasDoProdutoArmazenado({
        pesoBrutoKg: '0.25',
        pesoLiquidoKg: Number.NaN,
        alturaCm: Number.POSITIVE_INFINITY,
        larguraCm: null,
        paiId: 7,
      }),
    ).toEqual(peso());
    for (const v of [undefined, null, 'x', 3, [1]])
      expect(medidasDoProdutoArmazenado(v)).toEqual(peso());
  });

  it('normalizes a legacy full-path paiId, and an empty one reads null', () => {
    expect(medidasDoProdutoArmazenado({ paiId: 'produtos/pai' }).paiId).toBe('pai');
    expect(medidasDoProdutoArmazenado({ paiId: '' }).paiId).toBeNull();
  });

  it('the field mask names exactly the fields it reads', () => {
    expect(Object.keys(medidasDoProdutoArmazenado({})).sort()).toEqual(
      [...CAMPOS_MEDIDAS_PRODUTO].sort(),
    );
  });
});

describe('barrel', () => {
  it('exports the helpers from @delfrance/schemas', () => {
    expect(barrel.pesoPedido).toBe(pesoPedido);
    expect(barrel.volumePadrao).toBe(volumePadrao);
    expect(barrel.idsPaisParaMedidas).toBe(idsPaisParaMedidas);
    expect(barrel.precisaDoPaiNoPedido).toBe(precisaDoPaiNoPedido);
    expect(barrel.medidasDoProdutoArmazenado).toBe(medidasDoProdutoArmazenado);
  });
});
