import { describe, expect, it } from 'vitest';
import type { ComponentesKit } from '../collection/embedded/kit';
import { KIT_PESO_BRUTO_FALLBACK_KG } from './precoCalculo';
import type { ProdutoParaDimensoes } from './dimensoesKit';
import {
  computeRecalculoRow,
  pesoEfetivoKg,
  pesoEfetivoOuRecusa,
  type KitResolucao,
  type ProdutoPrecoRow,
} from './precoEmMassa';

/**
 * `pesoEfetivoKg` goes through the on-demand kit reader (#2358). The bulk-price
 * screen's own cases live in `apps/web/lib/produtos/bulkPreco/efetivos.test.ts`;
 * these pin what routing it through `dimensoesEfetivas` changed — and what it
 * must NOT have changed.
 */
function row(over: Partial<ProdutoPrecoRow> = {}): ProdutoPrecoRow {
  return {
    id: 'k',
    sku: null,
    nome: 'Kit',
    custo: null,
    precos: null,
    categoriaId: null,
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    ehKit: false,
    componentesKit: null,
    ...over,
  };
}

function resolucao(over: Partial<KitResolucao> = {}): KitResolucao {
  return {
    custoByProdutoId: {},
    pesoBrutoByProdutoId: {},
    pesoLiquidoByProdutoId: {},
    paiByProdutoId: {},
    ...over,
  };
}

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

describe('pesoEfetivoKg — through the kit reader', () => {
  it('a kit ignores its own stored weight', () => {
    const r = resolucao({ pesoBrutoByProdutoId: { c: 1.5 } });
    expect(
      pesoEfetivoKg(row({ ehKit: true, componentesKit: kit({ c: 2 }), pesoBrutoKg: 99 }), r),
    ).toBe(3);
  });

  it('a component’s parent fallback still resolves, and an unloaded parent still takes the crude default', () => {
    const comPai = resolucao({
      pesoBrutoByProdutoId: { c: null, pai: 0.7 },
      paiByProdutoId: { c: 'pai' },
    });
    expect(pesoEfetivoKg(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), comPai)).toBe(0.7);
    const semPai = resolucao({ pesoBrutoByProdutoId: { c: null }, paiByProdutoId: { c: 'pai' } });
    expect(pesoEfetivoKg(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), semPai)).toBe(
      KIT_PESO_BRUTO_FALLBACK_KG,
    );
  });

  it('an EMPTY kit uses its own stored weight (owner decision 4)', () => {
    expect(
      pesoEfetivoKg(row({ ehKit: true, componentesKit: {}, pesoBrutoKg: 1.2 }), resolucao()),
    ).toBe(1.2);
  });

  it('a malformed recipe entry is skipped, never NaN', () => {
    const componentesKit = {
      ...kit({ c: 1 }),
      ruim: { quantidade: 'x', limitarEstoque: true, timestamp: null },
    } as unknown as ComponentesKit;
    const r = resolucao({ pesoBrutoByProdutoId: { c: 2 } });
    expect(pesoEfetivoKg(row({ ehKit: true, componentesKit }), r)).toBe(2);
  });

  it('a kit naming ITSELF reads the crude 0.25 kg, not a number computed from a loop', () => {
    const r = resolucao({ pesoBrutoByProdutoId: { k: 5 } });
    expect(
      pesoEfetivoKg(row({ ehKit: true, componentesKit: kit({ k: 1 }), pesoBrutoKg: 5 }), r),
    ).toBe(0.25);
  });

  it('near miss: a non-kit with a stale recipe keeps its own weight chain', () => {
    expect(
      pesoEfetivoKg(
        row({ componentesKit: kit({ c: 1 }), pesoBrutoKg: null, pesoLiquidoKg: 0.4 }),
        resolucao(),
      ),
    ).toBe(0.4);
  });
});

describe('pesoEfetivoOuRecusa — a refused kit is "weight not computed", never 0.25 kg (#2358)', () => {
  const prod = (over: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes => ({
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ehKit: false,
    componentesKit: null,
    ...over,
  });

  it('a kit naming itself answers the refusal', () => {
    const r = resolucao({ pesoBrutoByProdutoId: { k: 5 } });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ k: 1 }) }), r),
    ).toMatchObject({ recusa: { motivo: 'ciclo' } });
  });

  it('with the REAL loader map, a sub-kit weighs by its OWN recipe — never its stored copy', () => {
    const r = resolucao({
      // The synthetic maps would weigh the sub-kit `s` by its stored 9 kg.
      pesoBrutoByProdutoId: { s: 9 },
      dimensoesByProdutoId: {
        s: prod({ ehKit: true, componentesKit: kit({ c: 2 }), pesoBrutoKg: 9 }),
        c: prod({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 }),
      },
    });
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ s: 1 }) }), r)).toEqual({
      pesoKg: 1,
    });
  });

  it('with the REAL loader map, a component’s parent is read as loaded — not an all-null fallback', () => {
    const r = resolucao({
      dimensoesByProdutoId: {
        c: prod({ paiId: 'pai' }),
        pai: prod({ pesoBrutoKg: 0.7, pesoLiquidoKg: 0.6 }),
      },
    });
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), r)).toEqual({
      pesoKg: 0.7,
    });
  });

  it('with the REAL loader map, a component the loader did not read REFUSES (naoCarregado)', () => {
    const r = resolucao({ dimensoesByProdutoId: {} });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), r),
    ).toMatchObject({ recusa: { motivo: 'naoCarregado', ids: ['c'] } });
  });

  it('near miss: a non-kit row ignores the loader map and keeps its own weight chain', () => {
    const r = resolucao({ dimensoesByProdutoId: { k: prod({ pesoBrutoKg: 42 }) } });
    expect(pesoEfetivoOuRecusa(row({ pesoBrutoKg: 1.1 }), r)).toEqual({ pesoKg: 1.1 });
  });

  it('computeRecalculoRow: a refused kit is an ERROR row with no price — never priced at 0.25 kg', () => {
    const r = resolucao({ custoByProdutoId: { k: 10 }, pesoBrutoByProdutoId: { k: 5 } });
    const linha = computeRecalculoRow(
      row({ ehKit: true, componentesKit: kit({ k: 1 }), sku: 'KIT-1' }),
      r,
      'lista',
      { formulasCalculoPreco: [], formulasPorCategoria: {} } as never,
    );
    expect(linha.precoNovo).toBeNull();
    expect(linha.erro).toMatch(/^Peso do kit não calculado \(ciclo: k → k\) - KIT-1 - Kit$/);
  });
});
