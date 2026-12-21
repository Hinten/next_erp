/**
 * `variacaoPrecoLi.ts`: the price send's CHANGE GUARD. Every refusal has its near-miss beside it —
 * exactly the bound passes, one centavo past it refuses — so the test pins where the guard STOPS,
 * not only that it applies (root CLAUDE.md, "Test the fold's SCOPE"). Invented prices only.
 */
import { describe, expect, it } from 'vitest';
import type { EnvioPrecoLi } from '@delfrance/schemas';

import { variacaoPrecoLi } from './variacaoPrecoLi';

const alvo = (cheioCentavos: number, promo?: number): EnvioPrecoLi => ({
  cheioCentavos,
  promo: promo === undefined ? 'limpar' : { centavos: promo },
});
const atual = (cheio: unknown, promocional: unknown = null) => ({ cheio, promocional });
const guarda = (a: EnvioPrecoLi, b: ReturnType<typeof atual>, limitePct = 30) =>
  variacaoPrecoLi({ alvo: a, atual: b, limitePct });

describe('the bound: a move past it is refused, up or down', () => {
  it('EQUAL pair: exactly the bound passes, up and down', () => {
    expect(guarda(alvo(13000), atual(100))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(7000), atual(100))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(10100), atual(100), 1)).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(109900), atual(100), 999)).toEqual({ tipo: 'dentro' });
  });

  it('⚠️ NEAR-MISS: one centavo past the bound refuses, up and down', () => {
    expect(guarda(alvo(13001), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 30,
    });
    expect(guarda(alvo(6999), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 30,
    });
    expect(guarda(alvo(10101), atual(100), 1)).toMatchObject({ tipo: 'suspeita', pct: 1 });
    expect(guarda(alvo(109901), atual(100), 999)).toMatchObject({ tipo: 'suspeita', pct: 999 });
  });

  it('an unchanged price is within any bound', () => {
    expect(guarda(alvo(5555), atual(55.55), 1)).toEqual({ tipo: 'dentro' });
  });

  it('`pct` is the LARGEST move among the leaves, cut toward zero', () => {
    // Full price 100.00 → 150.00 (+50 %); buyer price 60.00 → 150.00 (+150 %), the promotion cleared.
    expect(guarda(alvo(15000), atual(100, 60))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 150,
    });
    // 100.00 → 133.33 is +33.33 %: 33.
    expect(guarda(alvo(13333), atual(100))).toMatchObject({ pct: 33 });
  });
});

describe('two leaves: the full price, and what the buyer pays', () => {
  it('a NEW deep promotion moves only what the buyer pays', () => {
    expect(guarda(alvo(10000, 5000), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['efetivo'],
      pct: 50,
    });
    expect(guarda(alvo(10000, 7000), atual(100))).toEqual({ tipo: 'dentro' });
  });

  it('a promotion CLEARED lifts what the buyer pays', () => {
    expect(guarda(alvo(10000), atual(100, 60))).toEqual({
      tipo: 'suspeita',
      folhas: ['efetivo'],
      pct: 66,
    });
    expect(guarda(alvo(10000), atual(100, 80))).toEqual({ tipo: 'dentro' });
  });

  it('a full price that moves far behind an unchanged promotion is judged on the full price', () => {
    expect(guarda(alvo(20000, 5000), atual(100, 50))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio'],
      pct: 100,
    });
  });

  it('a promotion above the full price is not what the buyer pays (the lower positive is)', () => {
    expect(guarda(alvo(10000, 50000), atual(100))).toEqual({ tipo: 'dentro' });
  });
});

describe('the store base, through the shared fold', () => {
  it("EQUAL: the store's spellings of one price are one base", () => {
    for (const cheio of [100, '100', '100.00', '100.0000'] as const) {
      expect(guarda(alvo(13000), atual(cheio, '0.0000')), String(cheio)).toEqual({
        tipo: 'dentro',
      });
      expect(guarda(alvo(13001), atual(cheio, '0.0000')), String(cheio)).toMatchObject({
        tipo: 'suspeita',
      });
    }
  });

  it('a store that shows NO price (empty or 0) bounds nothing: the first price passes', () => {
    // The owner, 2026-12-21: going from no price to a price is a rise the operator asked for.
    for (const cheio of [null, 0, '0.00', '0.0000']) {
      for (const promocional of [null, 0, '0.0000']) {
        expect(guarda(alvo(5555), atual(cheio, promocional), 1), String(cheio)).toEqual({
          tipo: 'dentro',
        });
        // A new promotion with it: what the buyer pays had no price either.
        expect(guarda(alvo(5555, 4444), atual(cheio, promocional), 1)).toEqual({ tipo: 'dentro' });
      }
    }
  });

  it('⚠️ NEAR-MISS: a store price of 0.01 IS a price — the move from it is bounded', () => {
    expect(guarda(alvo(5555), atual('0.01'))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 555_400,
    });
  });

  it('⚠️ NEAR-MISS: a store with no full price but a PROMOTION still bounds what the buyer pays', () => {
    // The buyer pays 30.00 now; a send making it 55.55 is +85 %.
    expect(guarda(alvo(5555), atual(null, 30))).toEqual({
      tipo: 'suspeita',
      folhas: ['efetivo'],
      pct: 85,
    });
    expect(guarda(alvo(3900), atual(null, 30))).toEqual({ tipo: 'dentro' });
  });

  it('an unreadable store price is no base: refused (the plan answers `atual-ilegivel` first)', () => {
    expect(guarda(alvo(5555), atual('abc'))).toMatchObject({ tipo: 'suspeita', pct: null });
    expect(guarda(alvo(5555), atual(100, 'abc'))).toMatchObject({ tipo: 'suspeita', pct: null });
  });

  it('a zero TARGET is refused against any base (the plan holds it earlier, `sem-preco`)', () => {
    expect(guarda(alvo(0), atual(100), 999)).toMatchObject({ tipo: 'suspeita', pct: null });
  });
});

describe('total: never throws, whatever the store answers', () => {
  it.each([undefined, {}, [], true, Number.NaN, Infinity, -1, '1,50', '1e3'])('%j', (v) => {
    expect(() => guarda(alvo(5555), atual(v, v))).not.toThrow();
  });
});
