import { describe, expect, it } from 'vitest';
import { medidaCalculadaPeloKit } from './medidaDoKitNoAssistente';

const componente = { quantidade: 2, limitarEstoque: true, timestamp: null };

describe('medidaCalculadaPeloKit — which assistant suggestions a kit refuses (#2358)', () => {
  const campos = ['pesoBrutoKg', 'pesoLiquidoKg', 'alturaCm', 'larguraCm', 'profundidadeCm'];

  it.each(campos)('a kit WITH components refuses %s', (campo) => {
    expect(medidaCalculadaPeloKit(campo, { ehKit: true, componentesKit: { c1: componente } })).toBe(
      true,
    );
  });

  it('a kit-variation child (recipe + paiId, unreliable ehKit) refuses too', () => {
    expect(
      medidaCalculadaPeloKit('pesoBrutoKg', {
        ehKit: false,
        componentesKit: { c1: componente },
        paiId: 'pai',
      }),
    ).toBe(true);
  });

  it('⭐ near miss: a kit with NO components is a normal produto — its weight applies (decision 4)', () => {
    for (const componentesKit of [null, {}, { c1: { ...componente, _delete: true } }]) {
      expect(medidaCalculadaPeloKit('pesoBrutoKg', { ehKit: true, componentesKit })).toBe(false);
    }
  });

  it('near miss: a non-kit with a stale recipe and no paiId applies normally', () => {
    expect(
      medidaCalculadaPeloKit('alturaCm', { ehKit: false, componentesKit: { c1: componente } }),
    ).toBe(false);
  });

  it('near miss: a non-measure field on a kit with components applies normally', () => {
    expect(
      medidaCalculadaPeloKit('nome', { ehKit: true, componentesKit: { c1: componente } }),
    ).toBe(false);
  });
});
