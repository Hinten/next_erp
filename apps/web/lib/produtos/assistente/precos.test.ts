import { listaDePrecosSchema } from '@delfrance/schemas';
import { describe, expect, it, vi } from 'vitest';
import { sugerirPrecosAssistente } from './precos';

type SugestaoInput = Parameters<typeof sugerirPrecosAssistente>[0];

function lista(id: string, formula: string | null = 'C*2', ativo = true) {
  return {
    id,
    data: listaDePrecosSchema.parse({
      nome: id,
      ativo,
      formulasCalculoPreco: formula === null ? null : [{ formula, limiar: 1000 }],
    }),
  };
}

function entrada(overrides?: Partial<SugestaoInput>): SugestaoInput {
  return {
    listas: () => [lista('Varejo')],
    lerForm: () => ({ custo: 10, pesoLiquidoKg: 1 }),
    carregarProdutos: vi.fn(async () => new Map<never, never>()),
    ...overrides,
  };
}

describe('sugerirPrecosAssistente', () => {
  it('uses the category formula and the live net weight and leaves the draft untouched', async () => {
    const ativo = lista('Varejo', 'C*10');
    ativo.data = listaDePrecosSchema.parse({
      ...ativo.data,
      formulasPorCategoria: {
        roupa: {
          name: 'Roupa',
          formulasCalculoPreco: [
            {
              formula: 'C*2+T',
              limiar: 1000,
              faixasTaxaFixaPeso: [
                { pesoMinKg: 0, pesoMaxKg: 0.5, taxaFixa: 3 },
                { pesoMinKg: 0.51, pesoMaxKg: 2, taxaFixa: 6 },
              ],
            },
          ],
        },
      },
    });
    const form = Object.freeze({
      custo: 10,
      pesoLiquidoKg: 0.501,
      categoriaProdutoOuterRef: 'documents/categorias/roupa',
      precos: Object.freeze({ Varejo: Object.freeze({ valor: 24 }) }),
    });
    const input = entrada({ listas: () => [ativo], lerForm: () => form });

    await expect(sugerirPrecosAssistente(input)).resolves.toEqual({
      alteracoes: [{ listaId: 'Varejo', valor: 26 }],
      avisos: [],
    });
    expect(input.carregarProdutos).not.toHaveBeenCalled();
    expect(form.precos.Varejo.valor).toBe(24);
  });

  it('requires the rounded result to exceed effective cost by distinguishing a cent increase', async () => {
    const resultado = await sugerirPrecosAssistente(
      entrada({
        listas: () => [lista('Mesmo', 'C+0.004'), lista('Maior', 'C+0.006'), lista('Menor', 'C-1')],
        lerForm: () => ({ custo: 10 }),
      }),
    );

    expect(resultado.alteracoes).toEqual([{ listaId: 'Maior', valor: 10.01 }]);
    expect(resultado.avisos).toEqual([
      'O preço calculado de “Mesmo” é igual ou inferior ao custo.',
      'O preço calculado de “Menor” é igual ou inferior ao custo.',
    ]);
  });

  it('allows a price decrease above cost and skips an unchanged price in cents', async () => {
    const resultado = await sugerirPrecosAssistente(
      entrada({
        listas: () => [lista('Menor'), lista('Mantida')],
        lerForm: () => ({
          custo: 10,
          precos: { Menor: { valor: 30 }, Mantida: { valor: 20.004 } },
        }),
      }),
    );

    expect(resultado).toEqual({ alteracoes: [{ listaId: 'Menor', valor: 20 }], avisos: [] });
  });

  it('uses real kit component quantities, parent costs and the removal state', async () => {
    const carregarProdutos = vi.fn<SugestaoInput['carregarProdutos']>();
    carregarProdutos.mockResolvedValueOnce(
      new Map([['filho', { custo: null, paiId: 'pai', sku: 'FILHO', nome: 'Variação' }]]),
    );
    carregarProdutos.mockResolvedValueOnce(
      new Map([['pai', { custo: 7, paiId: null, sku: 'PAI', nome: 'Produto' }]]),
    );
    const resultado = await sugerirPrecosAssistente(
      entrada({
        lerForm: () => ({
          custo: 99,
          ehKit: true,
          componentesKit: { filho: { quantidade: 2 }, removido: { quantidade: 1, _delete: true } },
        }),
        carregarProdutos,
      }),
    );

    expect(carregarProdutos.mock.calls).toEqual([[['filho']], [['pai']]]);
    expect(resultado).toEqual({ alteracoes: [{ listaId: 'Varejo', valor: 28 }], avisos: [] });
  });

  it('warns when a kit component has no effective cost', async () => {
    const resultado = await sugerirPrecosAssistente(
      entrada({
        lerForm: () => ({
          custo: 99,
          ehKit: true,
          componentesKit: { faltando: { quantidade: 2 } },
        }),
      }),
    );

    expect(resultado).toEqual({
      alteracoes: [],
      avisos: ['Componentes sem custo cadastrado: faltando.'],
    });
  });

  it('skips inactive, unrequested, formula-less and pending-removal rows', async () => {
    const resultado = await sugerirPrecosAssistente(
      entrada({
        listas: () => [
          lista('Varejo'),
          lista('Removida'),
          lista('Sem fórmula', null),
          lista('Inativa', 'C*2', false),
          lista('Outra'),
        ],
        listaIds: ['Varejo', 'Removida', 'Sem fórmula', 'Inativa'],
        lerForm: () => ({ custo: 10, precos: { Removida: { _delete: true, valor: 5 } } }),
      }),
    );

    expect(resultado.alteracoes).toEqual([{ listaId: 'Varejo', valor: 20 }]);
    expect(resultado.avisos).toEqual([
      'Algumas listas solicitadas estão inativas ou indisponíveis.',
      '“Removida” tem remoção pendente.',
      'Nenhuma fórmula aplicável gerou um preço válido para “Sem fórmula”.',
    ]);
  });

  it.each(['quantidade', 'fórmula', 'preço'] as const)(
    'drops results if %s changes while resolving kit costs',
    async (mudanca) => {
      const varejo = lista('Varejo');
      const form = {
        ehKit: true,
        componentesKit: { parte: { quantidade: 1 } },
        precos: { Varejo: { valor: 5 } },
      };
      const carregarProdutos: SugestaoInput['carregarProdutos'] = async () => {
        if (mudanca === 'quantidade') form.componentesKit.parte.quantidade = 2;
        if (mudanca === 'fórmula') varejo.data.formulasCalculoPreco![0]!.formula = 'C*3';
        if (mudanca === 'preço') form.precos.Varejo.valor = 20;
        return new Map([['parte', { custo: 10, paiId: null, sku: null, nome: 'Parte' }]]);
      };

      const resultado = await sugerirPrecosAssistente(
        entrada({ listas: () => [varejo], lerForm: () => form, carregarProdutos }),
      );

      expect(resultado).toEqual({
        alteracoes: [],
        avisos: ['Os dados do cálculo mudaram. Recalcule os preços novamente.'],
      });
    },
  );

  describe('kit weight (#2358)', () => {
    /** A lista whose price depends on the weight band: ≤0,5 kg → +3, above → +6. */
    function listaPorPeso() {
      return {
        id: 'Varejo',
        data: listaDePrecosSchema.parse({
          nome: 'Varejo',
          ativo: true,
          formulasCalculoPreco: [
            {
              formula: 'C*2+T',
              limiar: 1000,
              faixasTaxaFixaPeso: [
                { pesoMinKg: 0, pesoMaxKg: 0.5, taxaFixa: 3 },
                { pesoMinKg: 0.51, pesoMaxKg: 200, taxaFixa: 6 },
              ],
            },
          ],
        }),
      };
    }

    it('uses the líquido weight COMPUTED from the components, never the form copy', async () => {
      const carregarProdutos = vi.fn<SugestaoInput['carregarProdutos']>(async (ids) => {
        const docs = new Map([
          [
            'parte',
            {
              custo: 5,
              paiId: null,
              sku: 'P',
              nome: 'Parte',
              pesoBrutoKg: 0.3,
              pesoLiquidoKg: 0.2,
              alturaCm: 1,
              larguraCm: 1,
              profundidadeCm: 1,
            },
          ],
        ]);
        return new Map([...docs].filter(([id]) => ids.includes(id)));
      });
      const resultado = await sugerirPrecosAssistente(
        entrada({
          listas: () => [listaPorPeso()],
          lerForm: () => ({
            ehKit: true,
            // A stale stored copy in the heavy band — must not be read.
            pesoLiquidoKg: 99,
            componentesKit: { parte: { quantidade: 2, limitarEstoque: true, timestamp: null } },
          }),
          carregarProdutos,
        }),
      );

      // custo 2×5 = 10; weight 2×0,2 = 0,4 kg → band +3 → 23 (99 kg would give 26).
      expect(resultado).toEqual({ alteracoes: [{ listaId: 'Varejo', valor: 23 }], avisos: [] });
      // The cost and the weight share ONE read of the component.
      expect(carregarProdutos.mock.calls).toEqual([[['parte']]]);
    });

    it('near-miss: a non-kit keeps its form weight', async () => {
      const resultado = await sugerirPrecosAssistente(
        entrada({
          listas: () => [listaPorPeso()],
          lerForm: () => ({ custo: 10, pesoLiquidoKg: 0.9 }),
        }),
      );
      expect(resultado).toEqual({ alteracoes: [{ listaId: 'Varejo', valor: 26 }], avisos: [] });
    });

    it('refuses a kit that contains itself instead of guessing a weight', async () => {
      const resultado = await sugerirPrecosAssistente(
        entrada({
          lerForm: () => ({
            id: 'k1',
            ehKit: true,
            componentesKit: { k1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
          }),
          carregarProdutos: async (ids) =>
            new Map(
              ids
                .filter((id) => id === 'k1')
                .map((id) => [
                  id,
                  {
                    custo: 5,
                    paiId: null,
                    sku: null,
                    nome: 'Kit',
                    ehKit: true,
                    componentesKit: {
                      k1: { quantidade: 1, limitarEstoque: true, timestamp: null },
                    },
                  },
                ]),
            ),
        }),
      );
      expect(resultado).toEqual({
        alteracoes: [],
        avisos: ['Não foi possível calcular o peso do kit: o kit contém a si mesmo (k1 → k1).'],
      });
    });
  });
});
