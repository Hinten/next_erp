/**
 * `variacaoPrecoLi.ts`: the price send's CHANGE GUARD, on DECREASES only (the owner, 2026-12-23).
 * Every refusal has its near-miss beside it — exactly the bound passes, one centavo past it
 * refuses, and the same distance upward passes — so the test pins where the guard STOPS, not only
 * that it applies (root CLAUDE.md, "Test the fold's SCOPE"). Invented prices only.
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

describe('the bound: a drop past it is refused, a rise never is', () => {
  it('EQUAL pair: a drop of exactly the bound passes', () => {
    expect(guarda(alvo(7000), atual(100))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(9900), atual(100), 1)).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(100), atual(100), 99)).toEqual({ tipo: 'dentro' });
  });

  it('⚠️ NEAR-MISS: a drop one centavo past the bound refuses', () => {
    expect(guarda(alvo(6999), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 30,
    });
    expect(guarda(alvo(9899), atual(100), 1)).toMatchObject({ tipo: 'suspeita', pct: 1 });
    expect(guarda(alvo(99), atual(100), 99)).toMatchObject({ tipo: 'suspeita', pct: 99 });
  });

  it('⚠️ a RISE of any size passes, under the tightest bound too (the owner, 2026-12-23)', () => {
    for (const novo of [10001, 13000, 13001, 20000, 100_000, 10_000_000]) {
      expect(guarda(alvo(novo), atual(100), 1), String(novo)).toEqual({ tipo: 'dentro' });
    }
  });

  it('no price falls by 100 %: from a bound of 100 up no drop is refused', () => {
    expect(guarda(alvo(1), atual(100), 99)).toMatchObject({ tipo: 'suspeita', pct: 99 });
    expect(guarda(alvo(1), atual(100), 100)).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(1), atual(100), 999)).toEqual({ tipo: 'dentro' });
  });

  it('an unchanged price is within any bound', () => {
    expect(guarda(alvo(5555), atual(55.55), 1)).toEqual({ tipo: 'dentro' });
  });

  it('`pct` is the LARGEST drop among the leaves, cut toward zero, whichever leaf it is on', () => {
    // Full price 100.00 → 60.00 (−40 %); buyer price 100.00 → 20.00 (−80 %), a new promotion.
    expect(guarda(alvo(6000, 2000), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 80,
    });
    // Full price 100.00 → 20.00 (−80 %); buyer price 40.00 → 20.00 (−50 %), the promotion cleared.
    expect(guarda(alvo(2000), atual(100, 40))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 80,
    });
    // 100.00 → 66.67 is −33.33 %: 33.
    expect(guarda(alvo(6667), atual(100))).toMatchObject({ pct: 33 });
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

  it('a promotion CLEARED only lifts what the buyer pays: it passes, however deep it was', () => {
    expect(guarda(alvo(10000), atual(100, 80))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(10000), atual(100, 60))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(10000), atual(100, '0.01'), 1)).toEqual({ tipo: 'dentro' });
  });

  it('a full price that falls far behind an unchanged promotion is judged on the full price', () => {
    expect(guarda(alvo(10000, 5000), atual(200, 50))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio'],
      pct: 50,
    });
    expect(guarda(alvo(14000, 5000), atual(200, 50))).toEqual({ tipo: 'dentro' });
  });

  it('⚠️ MIXED: a rise on one leaf never hides a large drop on the other', () => {
    // Full price 100.00 → 500.00, with a new promotion of 50.00: the buyer pays half.
    expect(guarda(alvo(50000, 5000), atual(100))).toEqual({
      tipo: 'suspeita',
      folhas: ['efetivo'],
      pct: 50,
    });
    // The buyer pays 40.00 → 60.00, but the full price falls 100.00 → 60.00.
    expect(guarda(alvo(6000), atual(100, 40))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio'],
      pct: 40,
    });
    // NEAR-MISS: the same two shapes with the drop exactly at the bound pass.
    expect(guarda(alvo(50000, 7000), atual(100))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(7000), atual(100, 40))).toEqual({ tipo: 'dentro' });
  });

  it('a promotion above the full price is not what the buyer pays (the lower positive is)', () => {
    expect(guarda(alvo(10000, 50000), atual(100))).toEqual({ tipo: 'dentro' });
  });
});

describe('the store base, through the shared fold', () => {
  it("EQUAL: the store's spellings of one price are one base", () => {
    for (const cheio of [100, '100', '100.00', '100.0000'] as const) {
      expect(guarda(alvo(7000), atual(cheio, '0.0000')), String(cheio)).toEqual({
        tipo: 'dentro',
      });
      expect(guarda(alvo(6999), atual(cheio, '0.0000')), String(cheio)).toMatchObject({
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

  it('⚠️ NEAR-MISS: a store price of 0.02 IS a price — the drop to 0.01 is bounded', () => {
    expect(guarda(alvo(1), atual('0.02'))).toEqual({
      tipo: 'suspeita',
      folhas: ['cheio', 'efetivo'],
      pct: 50,
    });
    // The rise from the smallest price is a rise like any other.
    expect(guarda(alvo(5555), atual('0.01'))).toEqual({ tipo: 'dentro' });
  });

  it('⚠️ NEAR-MISS: a store with no full price but a PROMOTION still bounds what the buyer pays', () => {
    // The buyer pays 30.00 now; a send making it 20.99 is −30.03 %.
    expect(guarda(alvo(2099), atual(null, 30))).toEqual({
      tipo: 'suspeita',
      folhas: ['efetivo'],
      pct: 30,
    });
    expect(guarda(alvo(2100), atual(null, 30))).toEqual({ tipo: 'dentro' });
    expect(guarda(alvo(5555), atual(null, 30))).toEqual({ tipo: 'dentro' });
  });

  it('an unreadable store price is no base: refused (the plan answers `atual-ilegivel` first)', () => {
    expect(guarda(alvo(5555), atual('abc'))).toMatchObject({ tipo: 'suspeita', pct: null });
    expect(guarda(alvo(5555), atual(100, 'abc'))).toMatchObject({ tipo: 'suspeita', pct: null });
  });

  it('a zero TARGET is refused against any base (the plan holds it earlier, `sem-preco`)', () => {
    expect(guarda(alvo(0), atual(100), 999)).toMatchObject({ tipo: 'suspeita', pct: null });
  });

  it('an INFINITE target is not a rise: refused (the shared no-lower rule throws on it earlier)', () => {
    expect(guarda(alvo(Infinity), atual(100), 999)).toMatchObject({ tipo: 'suspeita', pct: null });
  });
});

describe('total: never throws, whatever the store answers', () => {
  it.each([undefined, {}, [], true, Number.NaN, Infinity, -1, '1,50', '1e3'])('%j', (v) => {
    expect(() => guarda(alvo(5555), atual(v, v))).not.toThrow();
  });
});
