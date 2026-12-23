import { describe, expect, it } from 'vitest';
import { regrasNaoSuportadasAmazon } from './index';
import { validarFichaAmazon } from './validar';

describe('the rules of a schema that are out of reach, without any value', () => {
  it('a schema of known keywords has none, boolean schemas included', () => {
    const esquema = {
      $schema: 'https://a.test/meta',
      $id: 'https://a.test/x',
      $defs: { texto: { type: 'string', $lifecycle: { enumDeprecated: [] } } },
      type: 'object',
      required: ['a'],
      properties: {
        // An attribute may be NAMED like a keyword.
        minContains: { $ref: '#/$defs/texto', title: 'A', editable: false, hidden: true },
        b: { items: { format: 'uri', pattern: '^s3:' }, selectors: ['x'], maxUniqueItems: 1 },
        c: false,
      },
      allOf: [{ if: true, then: { not: { const: null } }, else: { contains: true } }],
      additionalProperties: false,
    };
    expect(regrasNaoSuportadasAmazon(esquema)).toEqual([]);
  });

  it('lists each one in schema order, at any depth, behind a `$ref` too', () => {
    const esquema = {
      unevaluatedProperties: false,
      properties: {
        'a/b~c': { items: [{}], anyOf: [{ format: 'email' }, 5] },
        c: { contains: true, minContains: 0, $ref: '#/extra/d' },
        e: { $ref: 'https://a.test/x.json', pattern: '(' },
      },
      additionalProperties: { required: 'x' },
      then: { enumReplacement: {} },
      extra: { d: { type: 'foo', properties: { c: { $ref: '#' } } } },
      // Nobody points at `solta`; and the usual place of an Amazon condition.
      $defs: { solta: { xNova: 1 }, outro: { $id: 'https://a.test/y', xNova: 1 } },
      if: { properties: { x: { contains: { xNova: 1 } } } },
    };
    const linhas = regrasNaoSuportadasAmazon(esquema);
    expect(linhas.map(({ regra, caminhoEsquema }) => `${regra} ${caminhoEsquema}`)).toEqual([
      'unevaluatedProperties #/unevaluatedProperties',
      'extra #/extra',
      'items #/properties/a~1b~0c/items',
      'format #/properties/a~1b~0c/anyOf/0/format',
      'schema #/properties/a~1b~0c/anyOf/1',
      'minContains #/properties/c/minContains',
      'type #/extra/d/type',
      '$ref #/properties/e/$ref',
      'pattern #/properties/e/pattern',
      'required #/additionalProperties/required',
      'enumReplacement #/then/enumReplacement',
      'xNova #/$defs/solta/xNova',
      '$id #/$defs/outro/$id',
      'xNova #/if/properties/x/contains/xNova',
    ]);
  });

  it.each([
    ...['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else'],
    ...['additionalProperties', 'items', 'contains'],
  ])('looks inside `%s`', (palavra) => {
    const dentro = { xNova: 1 };
    const esquema = { [palavra]: palavra.endsWith('Of') ? [dentro] : dentro };
    expect(regrasNaoSuportadasAmazon(esquema)).toMatchObject([{ regra: 'xNova' }]);
  });

  it.each([
    ['not', {}],
    ['else', { if: false }],
  ])('a schema nested 50,000 levels in `%s` does not overflow the stack', (palavra, resto) => {
    let no: Record<string, unknown> = { xNova: 1 };
    for (let i = 0; i < 50_000; i += 1) no = { ...resto, [palavra]: no };
    expect(regrasNaoSuportadasAmazon(no)).toHaveLength(1);
    const { erros, regrasNaoVerificadas } = validarFichaAmazon(no, {});
    expect(erros).toEqual([]);
    expect(regrasNaoVerificadas).toMatchObject([{ regra: 'ciclo' }]);
  });

  it('what is below the last level the validator goes to is never read', () => {
    let lidas = 0;
    const fundo = {
      get required() {
        lidas += 1;
        return ['cor'];
      },
    };
    let no: Record<string, unknown> = fundo;
    for (let i = 0; i < 500; i += 1) no = { not: no };
    expect(validarFichaAmazon(no, {}).regrasNaoVerificadas).toMatchObject([{ regra: 'ciclo' }]);
    expect(lidas).toBe(0);
    // The near-miss: the same count sees it when it is within reach.
    validarFichaAmazon({ not: { not: fundo } }, {});
    expect(lidas).toBeGreaterThan(0);
  });
});
