import { describe, expect, it } from 'vitest';
import type { ListaDePrecos } from '../../listaDePrecos';
import type { ComponentesKit } from '../collection/embedded/kit';
import { KIT_PESO_BRUTO_FALLBACK_KG } from './precoCalculo';
import type { ProdutoParaDimensoes } from './dimensoesKit';
import {
  ajustadoPeloPiso,
  aplicarPiso,
  computeRecalculoRow,
  pesoEfetivoOuRecusa,
  precoComPiso,
  temTabelaDePiso,
  type KitResolucaoComDimensoes,
  type PrecoAlteracao,
  type ProdutoPrecoRow,
} from './precoEmMassa';

/**
 * The price screens weigh a kit through the on-demand kit reader (#2358), fed
 * by the map a dimension loader READ — never a kit's stored copy, never a
 * synthetic map that weighs a sub-kit by its stored weight. The bulk-price
 * screen's own cases live in `apps/web/lib/produtos/bulkPreco/efetivos.test.ts`.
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

function resolucao(over: Partial<KitResolucaoComDimensoes> = {}): KitResolucaoComDimensoes {
  return {
    custoByProdutoId: {},
    paiByProdutoId: {},
    dimensoesByProdutoId: {},
    ...over,
  };
}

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

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

describe('pesoEfetivoOuRecusa — through the kit reader, over the loaded map', () => {
  it('a kit ignores its own stored weight', () => {
    const r = resolucao({ dimensoesByProdutoId: { c: prod({ pesoBrutoKg: 1.5 }) } });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 2 }), pesoBrutoKg: 99 }), r),
    ).toEqual({ pesoKg: 3 });
  });

  it('a NESTED kit weighs by its computed (recursive) weight — never the sub-kit’s stored copy', () => {
    const r = resolucao({
      dimensoesByProdutoId: {
        s: prod({ ehKit: true, componentesKit: kit({ ss: 2 }), pesoBrutoKg: 9 }),
        ss: prod({ ehKit: true, componentesKit: kit({ c: 3 }), pesoBrutoKg: 7 }),
        c: prod({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 }),
      },
    });
    // k = 1 × s; s = 2 × ss; ss = 3 × c (0.5 kg) ⇒ 3 kg. The stored 9 / 7 never reach it.
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ s: 1 }) }), r)).toEqual({
      pesoKg: 3,
    });
  });

  it('a component’s parent is read as loaded, and a parent read as absent takes the per-component fallback', () => {
    const comPai = resolucao({
      dimensoesByProdutoId: { c: prod({ paiId: 'pai' }), pai: prod({ pesoBrutoKg: 0.7 }) },
    });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), comPai),
    ).toEqual({ pesoKg: 0.7 });
    // `null` = the loader READ the parent and it does not exist (legacy fallback).
    const paiInexistente = resolucao({
      dimensoesByProdutoId: { c: prod({ paiId: 'pai' }), pai: null },
    });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), paiInexistente),
    ).toEqual({ pesoKg: KIT_PESO_BRUTO_FALLBACK_KG });
  });

  it('near miss: a parent the loader did NOT read refuses (naoCarregado) instead of falling back', () => {
    const r = resolucao({ dimensoesByProdutoId: { c: prod({ paiId: 'pai' }) } });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), r),
    ).toMatchObject({ recusa: { motivo: 'naoCarregado', ids: ['pai'] } });
  });

  it('a component the loader did not read REFUSES (naoCarregado)', () => {
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), resolucao()),
    ).toMatchObject({ recusa: { motivo: 'naoCarregado', ids: ['c'] } });
  });

  it('a kit naming ITSELF is refused as a cycle, never weighed', () => {
    const r = resolucao({ dimensoesByProdutoId: { k: prod({ pesoBrutoKg: 5 }) } });
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ k: 1 }), pesoBrutoKg: 5 }), r),
    ).toMatchObject({ recusa: { motivo: 'ciclo', ids: ['k', 'k'] } });
  });

  it('an EMPTY kit uses its own stored weight (owner decision 4)', () => {
    expect(
      pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: {}, pesoBrutoKg: 1.2 }), resolucao()),
    ).toEqual({ pesoKg: 1.2 });
  });

  it('a non-kit keeps its own chain (bruto ?? líquido ?? 0.25) and ignores the loader map', () => {
    const r = resolucao({ dimensoesByProdutoId: { k: prod({ pesoBrutoKg: 42 }) } });
    expect(pesoEfetivoOuRecusa(row({ pesoBrutoKg: 1.1 }), r)).toEqual({ pesoKg: 1.1 });
    expect(pesoEfetivoOuRecusa(row({ pesoLiquidoKg: 0.4 }), r)).toEqual({ pesoKg: 0.4 });
    expect(pesoEfetivoOuRecusa(row(), r)).toEqual({ pesoKg: 0.25 });
  });

  it('near miss: a non-kit with a stale recipe keeps its own weight chain', () => {
    expect(
      pesoEfetivoOuRecusa(
        row({ componentesKit: kit({ c: 1 }), pesoBrutoKg: null, pesoLiquidoKg: 0.4 }),
        resolucao(),
      ),
    ).toEqual({ pesoKg: 0.4 });
  });

  it('a malformed recipe entry is skipped, never NaN', () => {
    const componentesKit = {
      ...kit({ c: 1 }),
      ruim: { quantidade: 'x', limitarEstoque: true, timestamp: null },
    } as unknown as ComponentesKit;
    const r = resolucao({ dimensoesByProdutoId: { c: prod({ pesoBrutoKg: 2 }) } });
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit }), r)).toEqual({ pesoKg: 2 });
  });

  it('the ROW’s recipe decides when the loaded copy of the kit differs — cost and weight read one composition', () => {
    const dimensoesByProdutoId = {
      k: prod({ ehKit: true, componentesKit: kit({ c: 1 }) }),
      c: prod({ pesoBrutoKg: 1 }),
    };
    const r = resolucao({ dimensoesByProdutoId });
    // Same composition as loaded: the loaded entry is used as-is.
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 1 }) }), r)).toEqual({
      pesoKg: 1,
    });
    // The row says 4 × c (the doc changed between the two reads): 4 kg, not 1.
    expect(pesoEfetivoOuRecusa(row({ ehKit: true, componentesKit: kit({ c: 4 }) }), r)).toEqual({
      pesoKg: 4,
    });
    // The loader's map is never mutated by the overlay.
    expect(dimensoesByProdutoId.k.componentesKit).toEqual(kit({ c: 1 }));
  });
});

describe('computeRecalculoRow — the weight band reads the computed kit weight (#2358)', () => {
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

  it('a nested kit is priced from its RECURSIVE weight, not the sub-kit’s stored weight', () => {
    const r = resolucao({
      custoByProdutoId: { s: 20 },
      dimensoesByProdutoId: {
        // Stored 0.2 kg on the sub-kit would land in the ≤ 1 kg band (fee 10).
        s: prod({ ehKit: true, componentesKit: kit({ c: 4 }), pesoBrutoKg: 0.2 }),
        c: prod({ pesoBrutoKg: 0.5 }),
      },
    });
    const linha = computeRecalculoRow(
      row({ ehKit: true, componentesKit: kit({ s: 1 }), sku: 'KIT-1' }),
      r,
      'lista',
      listaPorPeso,
    );
    // 4 × 0.5 kg = 2 kg ⇒ fee 50; cost 20 ⇒ 70.
    expect(linha).toMatchObject({ erro: null, custo: 20, precoNovo: 70 });
  });

  it('a refused kit is an ERROR row with no price — never priced at 0.25 kg', () => {
    const r = resolucao({ custoByProdutoId: { k: 10 } });
    const linha = computeRecalculoRow(
      row({ ehKit: true, componentesKit: kit({ k: 1 }), sku: 'KIT-1' }),
      r,
      'lista',
      listaPorPeso,
    );
    expect(linha.precoNovo).toBeNull();
    expect(linha.erro).toMatch(/^Peso do kit não calculado \(ciclo: k → k\) - KIT-1 - Kit$/);
  });

  it('near miss: a kit whose component the loader did not read is refused too, naming it', () => {
    const r = resolucao({ custoByProdutoId: { c: 10 } });
    const linha = computeRecalculoRow(
      row({ ehKit: true, componentesKit: kit({ c: 1 }), sku: 'KIT-2' }),
      r,
      'lista',
      listaPorPeso,
    );
    expect(linha.precoNovo).toBeNull();
    expect(linha.erro).toBe('Peso do kit não calculado (naoCarregado: c) - KIT-2 - Kit');
  });
});

describe('floor table (tabela de piso)', () => {
  const alteracao = (over: Partial<PrecoAlteracao> = {}): PrecoAlteracao => ({
    produtoId: 'p1',
    sku: 'SKU1',
    nome: 'Produto 1',
    custo: 10,
    precoAtual: 20,
    precoNovo: 25,
    erro: null,
    precos: { alvo: { valor: 20 }, piso: { valor: 30 } },
    ...over,
  });

  it.each([
    ['above the calculated price', 30, 30],
    ['one centavo above', 25.01, 25.01],
    ['equal', 25, 25],
    ['one centavo below', 24.99, 25],
    ['well below', 10, 25],
  ])('uses the higher price when the floor is %s', (_caso, piso, esperado) => {
    expect(precoComPiso(25, { piso: { valor: piso } }, 'piso')).toEqual({
      valor: esperado,
      precoPiso: piso,
    });
  });

  it.each([
    ['no precos map', null],
    ['no entry in the floor table', { outra: { valor: 99 } }],
    ['a zero price', { piso: { valor: 0 } }],
    ['a string price', { piso: { valor: '99' } }],
    ['a bare number entry', { piso: 99 }],
  ])('keeps the calculated price with %s', (_caso, precos) => {
    expect(precoComPiso(25, precos, 'piso')).toEqual({ valor: 25, precoPiso: null });
  });

  it('raises a row to the floor and keeps the calculated price beside it', () => {
    const out = aplicarPiso(alteracao(), 'piso');
    expect(out).toMatchObject({ precoNovo: 30, precoCalculado: 25, precoPiso: 30, precoAtual: 20 });
    expect(ajustadoPeloPiso(out)).toBe(true);
    expect(temTabelaDePiso([out])).toBe(true);
  });

  it('records a missing floor price as null and does not count the row as raised', () => {
    const out = aplicarPiso(alteracao({ precos: null }), 'piso');
    expect(out).toMatchObject({ precoNovo: 25, precoCalculado: 25, precoPiso: null });
    expect(ajustadoPeloPiso(out)).toBe(false);
    expect(temTabelaDePiso([out])).toBe(true);
  });

  it('does not count a floor equal to the calculated price as raised', () => {
    const out = aplicarPiso(alteracao({ precos: { piso: { valor: 25 } } }), 'piso');
    expect(ajustadoPeloPiso(out)).toBe(false);
  });

  it('never invents a price: an error row stays the same even with a floor price', () => {
    const comErro = alteracao({ precoNovo: null, erro: 'Produto sem custo' });
    expect(aplicarPiso(comErro, 'piso')).toBe(comErro);
    const semPreco = alteracao({ precoNovo: null, foraDosLimites: true });
    expect(aplicarPiso(semPreco, 'piso')).toBe(semPreco);
  });

  it('returns the row untouched when no floor table was chosen', () => {
    const original = alteracao();
    expect(aplicarPiso(original, null)).toBe(original);
    expect(ajustadoPeloPiso(original)).toBe(false);
    expect(temTabelaDePiso([original])).toBe(false);
  });
});
