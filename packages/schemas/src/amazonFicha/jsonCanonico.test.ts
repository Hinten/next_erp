import { describe, expect, it } from 'vitest';
import { jsonCanonico, jsonNaLista, tipoJson } from './jsonCanonico';

describe('the one equality of the listing validator', () => {
  it.each<{ a: unknown; b: unknown }>([
    { a: { a: 1, b: 2 }, b: { b: 2, a: 1 } },
    { a: { a: { c: 1, d: 2 } }, b: { a: { d: 2, c: 1 } } },
    { a: { a: 1, b: undefined }, b: { a: 1 } },
    { a: [undefined], b: [null] },
    { a: 1, b: 1.0 },
    { a: 0, b: -0 },
  ])('PAIR: $a equals $b', ({ a, b }) => {
    expect(jsonCanonico(a)).toBe(jsonCanonico(b));
    expect(jsonNaLista(a, [b])).toBe(true);
  });

  it.each<{ a: unknown; b: unknown }>([
    { a: 1, b: '1' },
    { a: true, b: 1 },
    { a: 'M', b: 'm' },
    { a: 'M', b: 'M ' },
    { a: 'é', b: 'é' },
    { a: null, b: 'null' },
    { a: { a: null }, b: {} },
    { a: [1, 2], b: [2, 1] },
    { a: [1, 11], b: [11, 1] },
    { a: [], b: {} },
    { a: ['a', 'b'], b: ['a,b'] },
    { a: { 'a":1,"b': 1 }, b: { a: 1, b: 1 } },
  ])('⚠️ NEAR-MISS: $a and $b stay distinct', ({ a, b }) => {
    expect(jsonCanonico(a)).not.toBe(jsonCanonico(b));
    expect(jsonNaLista(a, [b])).toBe(false);
  });

  it('what JSON cannot carry, or nests too deep, has no text and no answer', () => {
    const volta: unknown[] = [];
    volta.push(volta);
    for (const valor of [[NaN], { a: () => 1 }, { a: new Date(0) }, volta]) {
      expect(jsonCanonico(valor)).toBeNull();
      expect(jsonNaLista(valor, [1])).toBeUndefined();
    }
    const aninhar = (niveis: number): unknown =>
      Array.from({ length: niveis }).reduce<unknown>((dentro) => [dentro], 1);
    expect(jsonCanonico(aninhar(100))).not.toBeNull();
    expect(jsonCanonico(aninhar(101))).toBeNull();
    expect(tipoJson(Infinity)).toBeNull();
    expect(tipoJson(Object.create(null))).toBe('object');
  });
});
