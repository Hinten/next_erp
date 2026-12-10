import { describe, expect, it } from 'vitest';
import { emLotes, espalhar, ritmoEm } from './lotes';

describe('commit batches', () => {
  it('splits contiguous runs by count and by size; an oversized item travels alone', () => {
    const sizes = [1, 1, 1, 5, 9, 1];
    expect(emLotes(sizes, (n) => n, { operacoes: 2, tamanho: 6 })).toEqual([
      [1, 1],
      [1, 5],
      [9],
      [1],
    ]);
    expect(emLotes([], () => 1)).toEqual([]);
  });
  it('spreads neighbours apart and visits each item exactly once, at any length', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 6, 10, 97, 100, 8663]) {
      const input = Array.from({ length: n }, (_, i) => i);
      const spread = espalhar(input);
      expect([...spread].sort((a, b) => a - b)).toEqual(input);
      if (n < 97) continue;
      for (let i = 1; i < n; i++)
        expect(Math.abs(spread[i]! - spread[i - 1]!)).toBeGreaterThan(n / 4);
    }
  });
  it('ramps 500 → +50% every 5 minutes, never above the ceiling', () => {
    const minutes = (m: number) => m * 60_000;
    const rate = ritmoEm(1500);
    expect([0, 4.9, 5, 10, 15, 60].map((m) => rate(minutes(m)))).toEqual([
      500, 500, 750, 1125, 1500, 1500,
    ]);
    expect(ritmoEm(200)(0)).toBe(200);
  });
});
