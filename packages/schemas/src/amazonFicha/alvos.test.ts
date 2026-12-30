/** Which places of the draft each error speaks of. */
import { describe, expect, it } from 'vitest';
import { lugaresDoErroAmazon } from './alvos';
import type { CaminhoFichaAmazon, RegraFichaAmazon } from './index';
import { REGRA_FICHA_AMAZON as R, regraFichaAmazonSchema } from './regras';
import { validarFichaAmazon } from './validar';

type Objeto = Record<string, unknown>;

const lugares = (esquema: Objeto, valores: Objeto) =>
  validarFichaAmazon(esquema, valores).erros.map((erro) => ({
    regra: erro.regra,
    lugares: lugaresDoErroAmazon(erro),
  }));

const X: readonly CaminhoFichaAmazon[] = [['x']];
const XY: readonly CaminhoFichaAmazon[] = [['x'], ['y']];
const grupo = { properties: { a: {} }, additionalProperties: false };
const pede = (...nomes: string[]) => ({ required: nomes });

/** Rule, what the attribute `x` must be, its value, and where the error leads. */
const DO_CAMPO: readonly (readonly [RegraFichaAmazon, unknown, unknown, typeof X])[] = [
  [R.type, { type: 'integer' }, 'a', X],
  [R.enum, { enum: ['a'] }, 'b', X],
  [R.const, { const: 1 }, 2, X],
  [R.required, { required: ['a'] }, {}, [['x', 'a']]],
  [R.additionalProperties, grupo, { a: 1, velha: 1 }, [['x', 'velha']]],
  [R.falseSchema, false, 1, X],
  [R.minItems, { minItems: 2 }, [1], X],
  [R.maxItems, { maxItems: 1 }, [1, 2], X],
  // The copy, and not the first one.
  [R.uniqueItems, { uniqueItems: true }, ['b', 'a', 'a'], [['x', 2]]],
  [R.contains, { contains: { const: 2 } }, [1], X],
  [R.minLength, { minLength: 2 }, 'a', X],
  [R.maxLength, { maxLength: 1 }, 'ab', X],
  [R.pattern, { pattern: '^b$' }, 'a', X],
  [R.format, { format: 'date' }, 'a', X],
  [R.minimum, { minimum: 1 }, 0, X],
  [R.maximum, { maximum: 1 }, 2, X],
  [R.exclusiveMinimum, { exclusiveMinimum: 0 }, 0, X],
  [R.exclusiveMaximum, { exclusiveMaximum: 1 }, 1, X],
  [R.multipleOf, { multipleOf: 2 }, 1, X],
  [
    R.anyOf,
    { anyOf: [pede('a'), pede('b')] },
    {},
    [
      ['x', 'a'],
      ['x', 'b'],
    ],
  ],
  [R.anyOf, { anyOf: [{ const: 1 }, { const: 2 }] }, 3, X],
  [
    R.oneOf,
    { oneOf: [pede('a'), pede('b')] },
    { a: 1, b: 1 },
    [
      ['x', 'a'],
      ['x', 'b'],
    ],
  ],
  [R.not, { not: pede('a') }, { a: 1 }, [['x', 'a']]],
  [R.not, { not: { const: 1 } }, 1, X],
  [R.minUniqueItems, { minUniqueItems: 2 }, [1], X],
  [R.maxUniqueItems, { maxUniqueItems: 1 }, [{}, {}], X],
  [R.minUtf8ByteLength, { minUtf8ByteLength: 2 }, 'a', X],
  [R.maxUtf8ByteLength, { maxUtf8ByteLength: 1 }, 'ç', X],
  [R.enumDeprecated, { $lifecycle: { enumDeprecated: ['a'] } }, 'a', X],
];

describe('the places an error speaks of', () => {
  it.each(DO_CAMPO)('%s %j', (regra, x, valor, esperado) => {
    expect(lugares({ properties: { x } }, { x: valor })).toEqual([{ regra, lugares: esperado }]);
  });

  it('every rule has a case', () => {
    const comCaso = new Set(DO_CAMPO.map(([regra]) => regra));
    expect(regraFichaAmazonSchema.options.filter((regra) => !comCaso.has(regra))).toEqual([]);
  });

  it.each<[string, Objeto, Objeto, typeof X]>([
    ['a missing attribute', pede('x'), {}, X],
    ['a choice', { anyOf: [pede('x'), pede('y')] }, {}, XY],
    ['two that exclude each other', { not: pede('x', 'y') }, { x: 1, y: 1 }, XY],
    [
      'the one to delete, and not the one that forbids it',
      { if: pede('y'), then: { not: pede('x') } },
      { x: 1, y: 1 },
      X,
    ],
    // `y` alone would not be enough, so the sentence does not ask for it, and no click leads to it.
    [
      'only the names the sentence asks for',
      { anyOf: [pede('x'), { ...pede('y'), properties: { z: { const: 2 } } }] },
      { z: 1 },
      X,
    ],
    [
      'a combination: the names in it, then the ones of its condition',
      { if: pede('y'), then: { not: { properties: { x: { const: 1 } } } } },
      { x: 1, y: 1 },
      XY,
    ],
    ['a rule with no name at all', { not: {} }, { x: 1 }, []],
  ])('of the whole draft: %s', (_caso, esquema, valores, esperado) => {
    expect(lugares(esquema, valores).map((erro) => erro.lugares)).toEqual([esperado]);
  });

  it('a key two branches ask for is one place', () => {
    const esquema = { anyOf: [pede('x', 'y'), pede('x', 'z')] };
    expect(lugares(esquema, {})[0]?.lugares).toEqual([['x'], ['y'], ['z']]);
  });
});
