import { describe, expect, it } from 'vitest';
import { medidasPadraoOmitidas } from './padroesNovoProduto';

describe('medidasPadraoOmitidas', () => {
  it('fills every omitted field with the "Novo produto" screen values', () => {
    expect(medidasPadraoOmitidas({})).toEqual({
      pesoBrutoKg: 1,
      pesoLiquidoKg: 0.9,
      alturaCm: 5,
      larguraCm: 10,
      profundidadeCm: 10,
    });
  });

  it('never replaces what was given, and an explicit null stays empty', () => {
    expect(medidasPadraoOmitidas({ alturaCm: 3, larguraCm: null })).toEqual({
      pesoBrutoKg: 1,
      pesoLiquidoKg: 0.9,
      profundidadeCm: 10,
    });
  });

  it('keeps a defaulted weight consistent with the given one', () => {
    expect(medidasPadraoOmitidas({ pesoBrutoKg: 0.3 }).pesoLiquidoKg).toBe(0.3);
    expect(medidasPadraoOmitidas({ pesoBrutoKg: 2 }).pesoLiquidoKg).toBe(0.9);
    expect(medidasPadraoOmitidas({ pesoLiquidoKg: 4 }).pesoBrutoKg).toBe(4);
    expect(medidasPadraoOmitidas({ pesoLiquidoKg: 0.2 }).pesoBrutoKg).toBe(1);
    expect(medidasPadraoOmitidas({ pesoLiquidoKg: null }).pesoBrutoKg).toBe(1);
  });
});
