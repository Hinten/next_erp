import { describe, expect, it } from 'vitest';

import type { ProdutoParaDimensoes } from '@delfrance/schemas';

import { custoEfetivo, pesoEfetivoOuRecusa } from './efetivos';
import type { KitResolucaoComDimensoes, ProdutoPrecoRow } from './loadCatalogo';

function baseRow(overrides: Partial<ProdutoPrecoRow> = {}): ProdutoPrecoRow {
  return {
    id: 'p1',
    sku: null,
    nome: 'Produto',
    custo: null,
    precos: null,
    categoriaId: null,
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    ehKit: false,
    componentesKit: null,
    ...overrides,
  };
}

function emptyResolucao(
  overrides: Partial<KitResolucaoComDimensoes> = {},
): KitResolucaoComDimensoes {
  return {
    custoByProdutoId: {},
    paiByProdutoId: {},
    pesoBrutoByProdutoId: {},
    pesoLiquidoByProdutoId: {},
    dimensoesByProdutoId: {},
    ...overrides,
  };
}

describe('custoEfetivo', () => {
  it('non-kit: returns the produto own custo untouched, never faltando', () => {
    expect(custoEfetivo(baseRow({ custo: 42 }), emptyResolucao())).toEqual({
      custo: 42,
      faltando: [],
    });
  });

  it('non-kit: a null custo passes through as null (caller reports the error upstream)', () => {
    expect(custoEfetivo(baseRow({ custo: null }), emptyResolucao())).toEqual({
      custo: null,
      faltando: [],
    });
  });

  it('kit: sums resolvable component costs via custoDoKit', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    const r = emptyResolucao({ custoByProdutoId: { c1: 10 } });
    expect(custoEfetivo(row, r)).toEqual({ custo: 20, faltando: [] });
  });

  it('kit: reports an unresolvable component in faltando, custo stays null', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
    });
    expect(custoEfetivo(row, emptyResolucao())).toEqual({ custo: null, faltando: ['c1'] });
  });

  it('kit: a component with no own cost resolves through its paiId fallback', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
    });
    const r = emptyResolucao({
      custoByProdutoId: { c1: null, parentOfC1: 30 },
      paiByProdutoId: { c1: 'parentOfC1' },
    });
    expect(custoEfetivo(row, r)).toEqual({ custo: 30, faltando: [] });
  });
});

/** A produto as the dimension loader reads it (`fetchMedidasParaDimensoes`). */
function lido(overrides: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes {
  return {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ehKit: false,
    componentesKit: null,
    ...overrides,
  };
}

describe('pesoEfetivoOuRecusa', () => {
  it('non-kit: prefers pesoBrutoKg over pesoLiquidoKg', () => {
    expect(
      pesoEfetivoOuRecusa(baseRow({ pesoBrutoKg: 3, pesoLiquidoKg: 2 }), emptyResolucao()),
    ).toEqual({ pesoKg: 3 });
  });

  it('non-kit: falls back to pesoLiquidoKg when bruto is absent', () => {
    expect(
      pesoEfetivoOuRecusa(baseRow({ pesoBrutoKg: null, pesoLiquidoKg: 2 }), emptyResolucao()),
    ).toEqual({ pesoKg: 2 });
  });

  it('non-kit: falls back to the crude 0.25kg default when both are absent', () => {
    expect(
      pesoEfetivoOuRecusa(baseRow({ pesoBrutoKg: null, pesoLiquidoKg: null }), emptyResolucao()),
    ).toEqual({ pesoKg: 0.25 });
  });

  it('kit: sums the loaded component bruto weights (kit-bruto branch wins over líquido)', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    const r = emptyResolucao({
      // líquido 999 must be ignored — bruto resolved.
      dimensoesByProdutoId: { c1: lido({ pesoBrutoKg: 1.5, pesoLiquidoKg: 999 }) },
    });
    expect(pesoEfetivoOuRecusa(row, r)).toEqual({ pesoKg: 3 });
  });

  it('kit: a component READ with no weight takes the per-component KIT_PESO_BRUTO_FALLBACK_KG', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    // Loaded, weightless, no parent: 0.3 kg × 2 — never the outer 0.25 default.
    const r = emptyResolucao({ dimensoesByProdutoId: { c1: lido() } });
    expect(pesoEfetivoOuRecusa(row, r)).toEqual({ pesoKg: 0.6 });
  });

  it('kit: a component the loader did NOT read is refused, never weighed at 0.25kg', () => {
    const row = baseRow({
      ehKit: true,
      componentesKit: { c1: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    expect(pesoEfetivoOuRecusa(row, emptyResolucao())).toMatchObject({
      recusa: { motivo: 'naoCarregado', ids: ['c1'] },
    });
  });

  it('kit: an empty componentesKit is a normal produto — its own chain, down to 0.25kg', () => {
    const row = baseRow({ ehKit: true, componentesKit: {} });
    expect(pesoEfetivoOuRecusa(row, emptyResolucao())).toEqual({ pesoKg: 0.25 });
  });

  it('kit: a null componentesKit behaves the same as empty (0.25kg default)', () => {
    const row = baseRow({ ehKit: true, componentesKit: null });
    expect(pesoEfetivoOuRecusa(row, emptyResolucao())).toEqual({ pesoKg: 0.25 });
  });
});
