import { describe, expect, it } from 'vitest';
import { compararFamilias, lerProduto, linhasDoRelatorio } from './predicate';

const precos = (valores: Record<string, number>) =>
  Object.fromEntries(Object.entries(valores).map(([lista, valor]) => [lista, { valor }]));
const doc = (id: string, data: Record<string, unknown>) =>
  lerProduto(id, { sku: `SKU-${id}`, ...data });
const pai = (id: string, valores: Record<string, number>, data: Record<string, unknown> = {}) =>
  doc(id, { paiId: null, precos: precos(valores), propagatePriceToChildren: true, ...data });
const filho = (id: string, paiId: string, valores: Record<string, number>) =>
  doc(id, { paiId, precos: precos(valores) });

const VAZIO = { divergentes: [], orfas: [], propagacaoDesligada: 0, paiEhVariacao: 0 };

describe('variations whose prices differ from the parent', () => {
  it('reports a parent once, with only the variations and the tables that differ', () => {
    const { divergentes, ...resto } = compararFamilias([
      filho('v1', 'p', { atacado: 10, varejo: 20 }),
      filho('v2', 'p', { atacado: 8, varejo: 20 }),
      filho('v3', 'p', { atacado: 8, varejo: 15 }),
      pai('p', { atacado: 10, varejo: 20 }),
    ]);
    expect(resto).toEqual({ orfas: [], propagacaoDesligada: 0, paiEhVariacao: 0 });
    expect(divergentes).toHaveLength(1);
    expect(divergentes[0]).toMatchObject({
      pai: { id: 'p', sku: 'SKU-p' },
      totalDeVariacoes: 3,
      listas: ['atacado', 'varejo'],
      variacoes: [
        { id: 'v2', sku: 'SKU-v2', listas: [{ lista: 'atacado', pai: 10, variacao: 8 }] },
        {
          id: 'v3',
          listas: [
            { lista: 'atacado', pai: 10, variacao: 8 },
            { lista: 'varejo', pai: 20, variacao: 15 },
          ],
        },
      ],
    });
  });

  it('names a table that exists on one side only', () => {
    const { divergentes } = compararFamilias([
      pai('p', { nova: 5, igual: 1 }),
      filho('v', 'p', { antiga: 7, igual: 1 }),
    ]);
    expect(divergentes[0]?.variacoes[0]?.listas).toEqual([
      { lista: 'nova', pai: 5, variacao: null },
      { lista: 'antiga', pai: null, variacao: 7 },
    ]);
  });

  it('accepts the same prices in another key order, and no map next to an empty one', () => {
    expect(
      compararFamilias([
        pai('a', { x: 1, y: 2 }),
        filho('a1', 'a', { y: 2, x: 1 }),
        pai('b', {}, { precos: null }),
        filho('b1', 'b', {}),
      ]),
    ).toEqual(VAZIO);
  });

  it('NEAR-MISS: one cent apart is a difference', () => {
    expect(
      compararFamilias([pai('p', { x: 10 }), filho('v', 'p', { x: 10.01 })]).divergentes,
    ).toHaveLength(1);
  });

  it('treats a missing propagation field as on, and only an explicit false as off', () => {
    const familia = (propagatePriceToChildren: unknown) =>
      compararFamilias([
        pai('p', { x: 2 }, { propagatePriceToChildren }),
        filho('v', 'p', { x: 1 }),
      ]);
    expect(familia(undefined).divergentes).toHaveLength(1);
    expect(familia(null).divergentes).toHaveLength(1);
    expect(familia(false)).toEqual({ ...VAZIO, propagacaoDesligada: 1 });
  });

  it('reports a variation whose parent does not exist, whatever its prices', () => {
    const { orfas, ...resto } = compararFamilias([
      filho('v', 'sumiu', { x: 1 }),
      doc('w', { paiId: '' }),
    ]);
    expect(orfas.map(({ id, paiId }) => ({ id, paiId }))).toEqual([
      { id: 'v', paiId: 'sumiu' },
      { id: 'w', paiId: '' },
    ]);
    expect(resto).toEqual({ divergentes: [], propagacaoDesligada: 0, paiEhVariacao: 0 });
  });

  it('counts, without comparing, a variation of a variation and one naming itself', () => {
    expect(
      compararFamilias([
        pai('p', { x: 1 }),
        filho('v', 'p', { x: 1 }),
        filho('neto', 'v', { x: 9 }),
        filho('eu', 'eu', { x: 9 }),
      ]),
    ).toEqual({ ...VAZIO, paiEhVariacao: 2 });
  });

  it('survives malformed stored values instead of losing the run', () => {
    const lido = lerProduto('v', { sku: 3, paiId: 'p', precos: { x: null, y: 4 } });
    expect(lido).toEqual({
      id: 'v',
      sku: null,
      paiId: 'p',
      propaga: true,
      precos: { x: { valor: null }, y: { valor: null } },
    });
    expect(lerProduto('z', { precos: ['a'] }).precos).toBeNull();
    // A broken entry the parent lacks is still a difference, and is still named.
    expect(
      compararFamilias([pai('p', { y: 4 }), lido]).divergentes[0]?.variacoes[0]?.listas,
    ).toEqual([
      { lista: 'y', pai: 4, variacao: null },
      { lista: 'x', pai: null, variacao: null },
    ]);
  });
});

describe('the printed report', () => {
  it('counts variations per table and explains the repair', () => {
    const produtos = [
      pai('p', { x: 2, y: 2 }),
      filho('v1', 'p', { x: 1, y: 1 }),
      filho('v2', 'p', { x: 1, y: 2 }),
      filho('o', 'sumiu', {}),
    ];
    const linhas = linhasDoRelatorio(compararFamilias(produtos), produtos.length);
    expect(linhas.slice(0, 7)).toEqual([
      'produtos lidos: 4',
      'produtos com variações de preço diferente do pai: 1 (2 variações)',
      '  lista x: 2 variações',
      '  lista y: 1 variações',
      'variações cujo pai não existe: 1',
      'não comparadas, propagação desligada no pai: 0',
      'não comparadas, o pai também é uma variação: 0',
    ]);
    expect(linhas.slice(7).join('\n')).toContain('TODAS as listas');
  });

  it('gives no repair text when nothing differs', () => {
    expect(linhasDoRelatorio(VAZIO, 0)).toHaveLength(5);
  });
});
