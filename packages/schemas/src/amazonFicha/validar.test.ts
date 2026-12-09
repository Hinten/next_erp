/**
 * The listing validator, rule by rule: a value that passes beside a near-miss that must not. Every
 * schema and every value is invented. `diferencial.test.ts` compares the same rules with ajv; here is
 * also what ajv cannot say (bad schemas, "not verified", reasons, warnings).
 */
import { describe, expect, it } from 'vitest';
import { motivoObrigatorioAmazonSchema } from './obrigatorios';
import { nivelFichaAmazonSchema, regraFichaAmazonSchema } from './regras';
import { PASSOS_MAXIMOS } from './validar';
// Through the barrel: proof that the subpath exports the whole API.
import {
  type ErroFichaAmazon,
  MOTIVO_OBRIGATORIO_AMAZON,
  NIVEL_FICHA_AMAZON,
  REGRA_FICHA_AMAZON as R,
  type RegraFichaAmazon,
  type ResultadoFichaAmazon,
  atributosObrigatoriosAmazon,
  regrasNaoSuportadasAmazon,
  validarFichaAmazon,
} from './index';

type Objeto = Record<string, unknown>;

/** The sub-schema on one attribute, `v`. */
function noCampo(esquema: unknown, valor: unknown): ResultadoFichaAmazon {
  return validarFichaAmazon({ properties: { v: esquema } }, { v: valor });
}
function regras(erros: readonly ErroFichaAmazon[]): RegraFichaAmazon[] {
  return erros.map((erro) => erro.regra);
}

/** The "fill in one of these" options of the first error on the whole draft. */
function alternativasDe(esquema: Objeto, valores: Objeto): unknown {
  return validarFichaAmazon(esquema, valores).erros[0]?.parametros.alternativas;
}

const LOJA_E_IDIOMA = { maxUniqueItems: 1, selectors: ['loja', 'idioma'] };
const PAR_DE_DATAS = { oneOf: [{ format: 'date' }, { format: 'date-time' }] };

describe('each rule: what passes, and the near-miss that does not', () => {
  it.each<[RegraFichaAmazon, unknown, readonly unknown[], readonly unknown[]]>([
    [R.type, { type: 'integer' }, [3, 3.0, -1], [3.1, '3', null, true]],
    [R.type, { type: ['string', 'null'] }, ['', null], [0, [], {}]],
    [R.type, { type: 'object' }, [{}], [[], null]],
    [
      R.enum,
      { enum: ['M', 1, { a: 1, b: 2 }] },
      ['M', 1, { b: 2, a: 1 }],
      ['m', 'M ', '1', { a: 1 }],
    ],
    [R.const, { const: [1, 2] }, [[1, 2]], [[2, 1], [1, 2, null], null]],
    [R.const, { const: { a: null } }, [{ a: null }], [{}, { a: undefined }, { a: 0 }]],
    [R.minItems, { minItems: 1 }, [['a'], 'another type'], [[]]],
    [R.maxItems, { maxItems: 0 }, [[], undefined], [['a']]],
    [
      R.uniqueItems,
      { uniqueItems: true },
      [
        [1, '1'],
        [null, 0],
      ],
      [
        [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
        [undefined, null],
      ],
    ],
    [R.uniqueItems, { uniqueItems: false }, [[1, 1]], []],
    [R.contains, { contains: { const: 2 } }, [[1, 2]], [[1, 3], []]],
    [R.minLength, { minLength: 2 }, ['ab', '😀😀', 5], ['a', '😀']],
    [R.maxLength, { maxLength: 2 }, ['😀😀', 123], ['😀😀😀', 'abc']],
    [R.minUtf8ByteLength, { minUtf8ByteLength: 2 }, ['ç', 'ab'], ['c']],
    [R.maxUtf8ByteLength, { maxUtf8ByteLength: 4 }, ['aça', 'abcd', 12_345], ['açã', 'abcde']],
    [R.pattern, { pattern: '^\\p{Lu}.$' }, ['Éa', 'A😀'], ['ab', 'Abc', 'A\n', 'x\nAb']],
    [R.minimum, { minimum: 1 }, [1, 'a'], [0.99]],
    [R.maximum, { maximum: 1 }, [1], [1.01]],
    [R.exclusiveMinimum, { exclusiveMinimum: 0 }, [0.01], [0, -1]],
    [R.exclusiveMaximum, { exclusiveMaximum: 1 }, [0.99], [1]],
    // 895926.19 / 0.01 is 1.5e-8 away from an integer; 1.0000001 / 0.01 is 1e-5 away.
    [
      R.multipleOf,
      { multipleOf: 0.01 },
      [19.99, 0.07, 1.1, 0, 895_926.19],
      [19.995, 0.011, 1.0000001],
    ],
    [R.anyOf, { anyOf: [{ const: 1 }, { minimum: 5 }] }, [1, 6], [2]],
    [R.oneOf, { oneOf: [{ minimum: 5 }, { maximum: 9 }] }, [1, 10], [5, 9]],
    [R.not, { not: { type: 'string' } }, [1], ['a']],
    [R.falseSchema, false, [undefined], [null, 0, '']],
    [
      R.maxUniqueItems,
      LOJA_E_IDIOMA,
      [
        [
          { loja: 'A', idioma: 'pt' },
          { loja: 'A', idioma: 'en' },
        ],
        [{ loja: 'A', idioma: null }, { loja: 'A' }],
        [{ value: 1 }],
        ['x', 'x'],
        // The two parts stay apart: 1 and 11 is not 11 and 1.
        [
          { loja: 1, idioma: 11 },
          { loja: 11, idioma: 1 },
        ],
      ],
      [
        [
          { loja: 'A', idioma: 'pt', value: 1 },
          { loja: 'A', idioma: 'pt', value: 2 },
        ],
        // The selectors are missing in both: the same combination.
        [{ value: 1 }, { value: 2 }],
      ],
    ],
    // A blank selector is no selector, as in Amazon's Java example.
    [R.maxUniqueItems, { maxUniqueItems: 1, selectors: [' '] }, [[{ a: 1 }, { a: 2 }]], [[{}, {}]]],
    [
      R.maxUniqueItems,
      { maxUniqueItems: 1 },
      [
        [
          { a: 1, b: 2 },
          { a: 1, b: 3 },
        ],
        [{ a: { b: 1 } }, { a: { b: 2 } }],
      ],
      [
        [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
      ],
    ],
  ])('%s: %j', (regra, esquema, passam, falham) => {
    for (const valor of passam) {
      const limpo: ResultadoFichaAmazon = { erros: [], regrasNaoVerificadas: [] };
      expect(noCampo(esquema, valor), JSON.stringify(valor)).toEqual(limpo);
    }
    for (const valor of falham) {
      const { erros, regrasNaoVerificadas } = noCampo(esquema, valor);
      expect(regras(erros), JSON.stringify(valor)).toEqual([regra]);
      expect(erros[0]).toMatchObject({ atributo: 'v', atributos: ['v'], caminho: ['v'] });
      expect(regrasNaoVerificadas).toEqual([]);
    }
  });

  it('formats are checked, so the `oneOf` pair of date and date-time works', () => {
    const fimDeMes = Array.from({ length: 12 }, (_, mes) =>
      new Date(Date.UTC(2026, mes + 1, 0)).toISOString().slice(0, 10),
    );
    const boas = [
      ...fimDeMes,
      ...['2026-12-08', '2028-02-29', '2000-02-29', '2026-12-08T10:00:00Z'],
      ...['2026-12-08t10:00:00.123z', '2026-12-08T10:00:00-03:00', '2026-12-08T10:00:00-00:00'],
      // A leap second sits at 23:59:60 UTC, whatever the offset.
      ...['2016-12-31T23:59:60Z', '2016-12-31T20:59:60-03:00', '2017-01-01T08:59:60+09:00'],
      ...['2017-01-01T05:29:60+05:30', '2026-12-08T10:00:59Z'],
    ];
    const ruins = [
      ...fimDeMes.map((data) => data.slice(0, 8) + String(Number(data.slice(8)) + 1)),
      ...['2026-12-00', '2026-12-08T 10:00:00Z', '2026-12-08T10:00:00Z ', '2026-12-08T10:00:00.Z'],
      ...['2026-02-30', '2027-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31'],
      ...['08/12/2026', '2026-1-2', ' 2026-12-08', '2026-12-08\n', '2026-12-08T10:00:00'],
      ...['2026-12-08 10:00:00Z', '2026-12-08T24:00:00Z', '2026-12-08T10:60:00Z'],
      ...['2026-02-30T10:00:00Z', '2026-12-08T10:00:00+24:00', '2026-12-08T10:00:00-0300'],
      ...['2026-12-08T10:00:00+10:60'],
      ...['2016-12-31T22:59:60Z', '2016-12-31T23:59:60-03:00', '2016-12-31T23:59:61Z'],
    ];
    for (const data of boas) expect(noCampo(PAR_DE_DATAS, data).erros, data).toEqual([]);
    for (const data of ruins) {
      expect(regras(noCampo(PAR_DE_DATAS, data).erros), data).toEqual([R.oneOf]);
    }
  });

  it('an address needs a scheme, only legal characters, and then the pattern', () => {
    const endereco = { format: 'uri', pattern: '^(https?|s3)://' };
    for (const bom of ['https://a.test/x', 's3://b/Y%2Fz', 'http://[::1]:80/?q=1#f']) {
      expect(noCampo(endereco, bom).erros, bom).toEqual([]);
    }
    expect(regras(noCampo(endereco, 'ftp://a.test/x').erros)).toEqual([R.pattern]);
    for (const semEsquema of ['a.test/x', ' https://a.test/x', '1a:x']) {
      const { erros } = noCampo(endereco, semEsquema);
      expect(regras(erros), semEsquema).toEqual([R.format, R.pattern]);
    }
    for (const fim of ['ç', 'x y', '%zz', 'a#b#c', '\n']) {
      expect(regras(noCampo(endereco, `https://a.test/${fim}`).erros), fim).toEqual([R.format]);
    }
  });

  it('an address is checked part by part: user, host, port, path, query, fragment', () => {
    const boas = [
      ...[
        'mailto:a@b.test',
        'urn:isbn:0451450523',
        'file:///tmp/a.jpg',
        'a:',
        'HTTPS://A.TEST/%2F',
      ],
      ...['https://u:p%40@a.test:8080/x', 'https://a.test:/x', 'https://192.0.2.1/x'],
      ...["https://a.test/!$&'()*+,;=:@-._~", 'https://a.test?x/y?z#q/r?s', 'https://a.test#'],
      ...['https://[::]/', 'https://[::1]:443', 'https://[1:2:3:4:5:6:7:8]/'],
      ...['https://[1:2:3:4:5:6:7::]/', 'https://[::ffff:192.0.2.1]/', 'https://[A::b:C]/'],
      ...['https://[1:2:3:4:5:6:192.0.2.1]/', 'https://[V1F.a:b]/'],
    ];
    const ruins = [
      ...['https://[', 'https://example.com:abc/x', 'https://a.test:8a/', 'https://a.test:80:90/'],
      ...['https://a@b@c.test/', 'https://a.test/x[1]', 'https://a]b/', 'https://a.test?x[0]=1'],
      ...['https://a.test#b#c', 'https://a b/', 'https://%zz/', 'https://u%zz@a/', 'https://u^@a/'],
      ...['https://[::1', 'https://[::1]x/', 'https://[1::2::3]/', 'https://[12345::]/'],
      ...['https://[1:2:3:4::5:6:7:8::9]/', 'https://a.test/x['],
      ...[
        'https://[1:2:3:4:5:6:7]/',
        'https://[1:2:3:4:5:6:7:8:9]/',
        'https://[1:2:3:4:5:6:7:8::]/',
      ],
      ...['https://[:1::2]/', 'https://[1::2:]/', 'https://[:::]/', 'https://[g::]/'],
      ...['https://[1.2.3.4]/', 'https://[::256.0.0.1]/', 'https://[::01.2.3.4]/'],
      ...['https://[::1.2.3]/', 'https://[1.2.3.4::]/', 'https://[::1.2.3.4:5]/'],
      ...['https://[1:2:3:4:5:6:7:192.0.2.1]/', 'https://[fe80::1%25eth0]/'],
      ...[
        'https://[v.x]/',
        'https://[vg.x]/',
        'https://[v1.]/',
        'https://[v1.x/y]/',
        'https://[]/',
      ],
    ];
    for (const boa of boas) expect(noCampo({ format: 'uri' }, boa).erros, boa).toEqual([]);
    for (const ruim of ruins) {
      expect(regras(noCampo({ format: 'uri' }, ruim).erros), ruim).toEqual([R.format]);
    }
  });

  it('unknown keys: refused at the root and inside an item; a schema there is applied', () => {
    const esquema = {
      properties: { a: { items: { properties: { b: true }, additionalProperties: false } } },
      additionalProperties: false,
    };
    expect(validarFichaAmazon(esquema, { a: [{ b: 1 }], x: undefined }).erros).toEqual([]);
    const regra = R.additionalProperties;
    expect(validarFichaAmazon(esquema, { a: [{ b: 1 }, { c: 1 }], x: 1 }).erros).toMatchObject([
      { regra, atributo: 'a', caminho: ['a', 1], parametros: { chave: 'c' } },
      { regra, atributo: 'x', caminho: [], parametros: { chave: 'x' } },
    ]);
    const comEsquema = { additionalProperties: { minimum: 5 } };
    expect(validarFichaAmazon(comEsquema, { x: 1 }).erros).toMatchObject([
      { regra: R.minimum, caminho: ['x'], atributo: 'x' },
    ]);
  });

  it('the parameters carry the numbers of the rule', () => {
    expect(noCampo({ maxUtf8ByteLength: 4 }, 'açã').erros[0]).toMatchObject({
      caminhoEsquema: '#/properties/v/maxUtf8ByteLength',
      parametros: { max: 4, atual: 5 },
    });
    const { erros } = noCampo({ uniqueItems: true }, ['a', 'b', 'a']);
    expect(erros[0]?.parametros).toEqual({ primeiro: 0, repetido: 2 });
  });
});

describe('warnings', () => {
  it('each named member holds its own value: `aviso` is never `erro`', () => {
    expect(NIVEL_FICHA_AMAZON).toEqual(nivelFichaAmazonSchema.enum);
    expect(R).toEqual(regraFichaAmazonSchema.enum);
    expect(MOTIVO_OBRIGATORIO_AMAZON).toEqual(motivoObrigatorioAmazonSchema.enum);
  });

  it('`minUniqueItems` counts combinations, and a miss is only a warning', () => {
    const esquema = { minUniqueItems: 2, selectors: ['idioma'] };
    expect(noCampo(esquema, [{ idioma: 'pt' }, { idioma: 'en' }]).erros).toEqual([]);
    // A plain item is compared whole, with selectors too.
    for (const itens of [
      ['a', 'b'],
      ['a', undefined],
    ]) {
      expect(noCampo(esquema, itens)).toEqual({ erros: [], regrasNaoVerificadas: [] });
    }
    const { erros, regrasNaoVerificadas } = noCampo(esquema, [{ idioma: 'pt' }, { idioma: 'pt' }]);
    expect(erros).toMatchObject([{ regra: R.minUniqueItems, nivel: NIVEL_FICHA_AMAZON.aviso }]);
    expect(regrasNaoVerificadas).toEqual([]);
  });

  it('⚠️ inside a condition a `minUniqueItems` miss decides nothing: one row, no branch', () => {
    const esquema = { if: { minUniqueItems: 2 }, then: false, else: false };
    const caminhoEsquema = '#/properties/v/if/minUniqueItems';
    expect(noCampo(esquema, [{ a: 1 }])).toEqual({
      erros: [],
      regrasNaoVerificadas: [{ regra: 'minUniqueItems', caminhoEsquema, caminho: ['v'] }],
    });
  });

  it('a deprecated value still passes, with a warning, inside a branch of an open list too', () => {
    const lista = { enum: ['novo', 'velho'], $lifecycle: { enumDeprecated: ['velho'] } };
    // Amazon's page lists `enumDeprecated` as a keyword of its own too. Both: still one warning.
    const direto = { ...lista, enumDeprecated: ['velho'] };
    for (const esquema of [
      ...[lista, direto, { enumDeprecated: ['velho'] }],
      ...[{ anyOf: [{ type: 'string' }, lista] }, { oneOf: [lista] }],
    ]) {
      expect(noCampo(esquema, 'novo').erros).toEqual([]);
      expect(noCampo(esquema, 'velho').erros).toMatchObject([
        { regra: R.enumDeprecated, nivel: NIVEL_FICHA_AMAZON.aviso, caminho: ['v'] },
      ]);
    }
    expect(noCampo({ $lifecycle: {} }, 'a')).toEqual({ erros: [], regrasNaoVerificadas: [] });
  });

  it('errors come first, then warnings, each group in schema order', () => {
    const esquema = { $lifecycle: { enumDeprecated: ['velho'] }, minLength: 9, maxLength: 1 };
    const { erros } = noCampo(esquema, 'velho');
    expect(regras(erros)).toEqual([R.minLength, R.maxLength, R.enumDeprecated]);
    // The schema's order, not the draft's.
    const campos = validarFichaAmazon({ properties: { b: false, a: false } }, { a: 1, b: 1 });
    expect(campos.erros.map((erro) => erro.atributo)).toEqual(['b', 'a']);
  });
});

describe('one error per field, never repeated', () => {
  it('`anyOf`: branches that only miss keys become alternatives', () => {
    const esquema = { anyOf: [{ required: ['codigo'] }, { required: ['marca', 'modelo'] }] };
    expect(validarFichaAmazon(esquema, { marca: 1 }).erros).toMatchObject([
      {
        atributo: null,
        atributos: ['codigo', 'marca', 'modelo'],
        parametros: { alternativas: [['codigo'], ['modelo']] },
      },
    ]);
    // Near-miss: a branch that fails for another reason, or misses a key further inside, or misses
    // one AND fails for another reason, is left out. It does not hide the branch that can be filled.
    for (const marca of [{ type: 'string' }, { required: ['nome'] }]) {
      for (const outro of [{ properties: { marca } }, { properties: { marca }, required: ['x'] }]) {
        const esquemaDois = { anyOf: [{ required: ['codigo'] }, outro] };
        expect(validarFichaAmazon(esquemaDois, { marca: {} }).erros).toMatchObject([
          { atributos: expect.arrayContaining(['codigo', 'marca']) },
        ]);
        expect(alternativasDe(esquemaDois, { marca: {} })).toEqual([['codigo']]);
        expect(alternativasDe({ anyOf: [outro] }, { marca: {} })).toBeNull();
      }
    }
  });

  it('an `anyOf` inside a branch gives its own options, unless more is wrong there', () => {
    const dentro = { anyOf: [{ required: ['a'] }, { required: ['b'] }] };
    const c = { required: ['c'] };
    expect(alternativasDe({ anyOf: [dentro, c] }, {})).toEqual([['a'], ['b'], ['c']]);
    expect(alternativasDe({ anyOf: [{ ...dentro, required: ['d'] }, c] }, {})).toEqual([['c']]);
    // Both are filled in and exclude each other: nothing to fill in there.
    const soUma = { oneOf: dentro.anyOf };
    expect(alternativasDe({ anyOf: [soUma, c] }, { a: 1, b: 1 })).toEqual([['c']]);
    // The same key asked for twice, beside a warning: still one key to fill in.
    const repetido = { ...c, allOf: [c], enumDeprecated: [{}] };
    expect(alternativasDe({ anyOf: [repetido] }, {})).toEqual([['c']]);
  });

  it('the format pair says which formats, when the format is all that is wrong', () => {
    const data = { type: 'string', format: 'date' };
    const formatosDe = (esquema: Objeto, valor: unknown): unknown =>
      noCampo(esquema, valor).erros[0]?.parametros.formatos;
    const par = { oneOf: [data, { type: 'string', format: 'date-time' }] };
    expect(formatosDe(par, '08/12/2026')).toEqual(['date', 'date-time']);
    expect(formatosDe(par, 5)).toBeNull();
    expect(formatosDe({ anyOf: [data, { const: 'x' }] }, '08/12/2026')).toBeNull();
    expect(formatosDe({ anyOf: [{ ...data, maxLength: 1 }] }, '08/12/2026')).toBeNull();
    expect(formatosDe({ anyOf: [{ items: data }] }, ['x'])).toBeNull();
  });

  it('`not: { required }` names the keys to clear, at any depth', () => {
    const proibidosDe = (not: unknown, valor: unknown): unknown => {
      const { erros } = noCampo({ items: { not } }, [valor]);
      expect(erros).toMatchObject([{ regra: R.not, atributos: ['v'], caminho: ['v', 0] }]);
      return erros[0]?.parametros.proibidos;
    };
    expect(proibidosDe({ required: ['ate'] }, { de: 1, ate: 2 })).toEqual(['ate']);
    expect(proibidosDe({ required: ['de', 'ate'], title: 'T' }, { de: 1, ate: 2 })).toEqual([
      'de',
      'ate',
    ]);
    // Near-miss: another rule beside it, nothing required, or a value with no keys.
    expect(
      proibidosDe({ required: ['de'], properties: { de: { const: 1 } } }, { de: 1 }),
    ).toBeNull();
    expect(proibidosDe({ required: [] }, {})).toBeNull();
    expect(proibidosDe({ required: ['ate'] }, 'texto')).toBeNull();
  });

  it('`oneOf` tells none from more than one', () => {
    const esquema = { oneOf: [{ required: ['a'] }, { required: ['b'] }] };
    expect(validarFichaAmazon(esquema, { a: 1 }).erros).toEqual([]);
    const alternativas = [['a'], ['b']];
    const nenhuma = { alternativas, formatos: null, maisDeUma: false };
    expect(validarFichaAmazon(esquema, {}).erros[0]?.parametros).toEqual(nenhuma);
    expect(validarFichaAmazon(esquema, { a: 1, b: 1 }).erros[0]).toMatchObject({
      atributos: ['a', 'b'],
      parametros: { ...nenhuma, maisDeUma: true },
    });
    // Near-miss: the two branches that pass do not differ by the keys they ask for.
    const ab = { required: ['a', 'b'] };
    for (const oneOf of [
      [ab, { required: ['b', 'a'] }],
      [ab, true],
      [ab, { required: [] }],
    ]) {
      expect(alternativasDe({ oneOf }, { a: 1, b: 1 })).toBeNull();
    }
    expect(noCampo(esquema, 5).erros).toMatchObject([
      { parametros: { alternativas: null, maisDeUma: true } },
    ]);
  });

  it('the same demand from two places is one error; another demand is another error', () => {
    const esquema = { allOf: [{ maxLength: 2 }, { maxLength: 2 }, { maxLength: 1 }] };
    const { erros } = noCampo(esquema, 'abc');
    expect(erros.map((erro) => erro.parametros.max)).toEqual([2, 1]);
    expect(erros[0]?.caminhoEsquema).toBe('#/properties/v/allOf/0/maxLength');
    const listas = { allOf: [{ enum: [1, 2] }, { enum: [1, 2] }, { enum: [1] }] };
    expect(noCampo(listas, 3).erros).toHaveLength(2);
    // The same numbers, from two rules.
    expect(noCampo({ minLength: 3, minUtf8ByteLength: 3 }, 'ab').erros).toHaveLength(2);
    // The parameters of these rules do not say what was asked, so the place tells them apart.
    for (const allOf of [
      [{ not: { minItems: 0 } }, { not: { minItems: 1 } }],
      [{ anyOf: [{ const: 1 }] }, { anyOf: [{ const: 2 }] }],
      [{ oneOf: [{ const: 1 }] }, { oneOf: [{ const: 2 }] }],
      [{ contains: { const: 1 } }, { contains: { const: 2 } }],
    ]) {
      expect(noCampo({ allOf }, [3]).erros, JSON.stringify(allOf)).toHaveLength(2);
    }
  });

  it('⚠️ the same "one of these" twice is one error, unless it speaks of other attributes', () => {
    const umDeDois = { anyOf: [{ required: ['a'] }, { required: ['b'] }] };
    expect(validarFichaAmazon({ allOf: [umDeDois, umDeDois] }, {}).erros).toHaveLength(1);
    const limpar = { not: { required: ['a'] } };
    expect(validarFichaAmazon({ allOf: [limpar, limpar] }, { a: 1 }).erros).toHaveLength(1);
    // Both ask for `a`. Merged, the error would no longer say that `y` takes part in it.
    const ouValor = (nome: string): Objeto => ({
      anyOf: [{ required: ['a'] }, { properties: { [nome]: { const: 1 } } }],
    });
    const { erros } = validarFichaAmazon({ allOf: [ouValor('x'), ouValor('y')] }, { x: 2, y: 2 });
    expect(erros.map((erro) => erro.atributos)).toEqual([
      ['a', 'x'],
      ['a', 'y'],
    ]);
  });
});

/** "The attribute has an item with this value": the shape of a condition. */
function temValor(nome: string, valor: string): Objeto {
  const contains = { properties: { value: { const: valor } } };
  return { required: [nome], properties: { [nome]: { contains } } };
}

describe('conditions, what is required now, and why', () => {
  const esquema = {
    required: ['item_name'],
    $defs: { tema: { if: temValor('parentage_level', 'parent'), then: { required: ['theme'] } } },
    allOf: [
      {
        if: temValor('parentage_level', 'child'),
        then: { required: ['parent_sku'] },
        else: { properties: { parent_sku: { maxItems: 0 } }, $ref: '#/$defs/tema' },
      },
    ],
  };
  const filho = { item_name: 'x', parentage_level: [{ value: 'child' }] };
  const pai = { item_name: 'x', parentage_level: [{ value: 'parent' }] };

  it('a missing attribute names the condition that asks for it', () => {
    expect(validarFichaAmazon(esquema, filho).erros).toEqual([
      {
        atributo: 'parent_sku',
        atributos: ['parent_sku'],
        porCausaDe: ['parentage_level'],
        caminho: [],
        caminhoEsquema: '#/allOf/0/then/required',
        regra: R.required,
        parametros: { faltando: 'parent_sku' },
        nivel: NIVEL_FICHA_AMAZON.erro,
      },
    ]);
    // Always required: no reason. And the errors inside the `if` itself are never shown.
    expect(validarFichaAmazon(esquema, {}).erros).toMatchObject([
      { atributo: 'item_name', porCausaDe: [] },
    ]);
    const proibido = { ...pai, theme: 1, parent_sku: ['P'] };
    expect(validarFichaAmazon(esquema, proibido).erros).toMatchObject([
      { regra: R.maxItems, atributo: 'parent_sku', porCausaDe: ['parentage_level'] },
    ]);
  });

  it('required now follows the branch that applies, filled in or not', () => {
    const sempre = { motivo: MOTIVO_OBRIGATORIO_AMAZON.sempre, porCausaDe: [] };
    const porCausaDe = ['parentage_level'];
    const condicao = { motivo: MOTIVO_OBRIGATORIO_AMAZON.condicao, porCausaDe };
    for (const valores of [filho, { ...filho, parent_sku: 1 }]) {
      expect(Object.fromEntries(atributosObrigatoriosAmazon(esquema, valores))).toEqual({
        item_name: sempre,
        parent_sku: condicao,
      });
    }
    expect(Object.fromEntries(atributosObrigatoriosAmazon(esquema, pai))).toEqual({
      item_name: sempre,
      theme: condicao,
    });
  });

  it('⚠️ `anyOf`, `oneOf`, `not`, an `if` and a nested `required` require no attribute', () => {
    const outros = {
      anyOf: [{ required: ['a'] }, true],
      oneOf: [{ required: ['b'] }, true],
      not: { required: ['c'] },
      if: { required: ['d'] },
      then: true,
      properties: { e: { required: ['f'] } },
    };
    expect(atributosObrigatoriosAmazon(outros, { e: {} }).size).toBe(0);
  });

  it('the names appear once, sorted, through nested `if`s, `$ref` and `allOf`', () => {
    const aninhado = {
      $defs: {
        // `n` is a field inside another attribute.
        z: { properties: { z: true, a: true }, additionalProperties: { required: ['n'] } },
        depois: {
          allOf: [{ if: { properties: { a: true, b: true } }, then: { required: ['x'] } }],
        },
      },
      if: { allOf: [{ $ref: '#/$defs/z' }, { not: { required: ['m'] } }] },
      then: { $ref: '#/$defs/depois' },
    };
    expect(validarFichaAmazon(aninhado, {}).erros[0]?.porCausaDe).toEqual(['a', 'b', 'm', 'z']);
  });

  it('⚠️ the search for the names ends on a recursive `$ref`', () => {
    const volta = {
      $defs: { a: { anyOf: [{ required: ['x'] }, { $ref: '#/$defs/a' }] } },
      if: { $ref: '#/$defs/a' },
      then: { required: ['y'] },
    };
    expect(validarFichaAmazon(volta, { x: 1 }).erros).toMatchObject([
      { atributo: 'y', porCausaDe: ['x'] },
    ]);
  });

  it('asked for twice: both reasons, and "always" wins', () => {
    const se = (nome: string): Objeto => ({
      if: { properties: { [nome]: true } },
      then: { required: ['x'] },
    });
    const duas = { allOf: [se('b'), se('a')] };
    expect(validarFichaAmazon(duas, {}).erros).toMatchObject([{ porCausaDe: ['a', 'b'] }]);
    expect(atributosObrigatoriosAmazon(duas, {}).get('x')?.porCausaDe).toEqual(['a', 'b']);
    const sempre = { allOf: [se('b'), { required: ['x'] }, se('a')] };
    expect(validarFichaAmazon(sempre, {}).erros).toMatchObject([{ porCausaDe: [] }]);
    expect(atributosObrigatoriosAmazon(sempre, {}).get('x')?.porCausaDe).toEqual([]);
  });

  it('a condition inside an attribute reads that attribute; one that names none is none', () => {
    const dentro = { items: { if: { required: ['value'] }, then: { required: ['unit'] } } };
    expect(noCampo(dentro, [{ value: 1 }]).erros).toMatchObject([
      { caminho: ['v', 0], atributo: 'v', porCausaDe: ['v'], parametros: { faltando: 'unit' } },
    ]);
    const semNome = { if: true, then: { required: ['x'] } };
    expect(atributosObrigatoriosAmazon(semNome, {}).get('x')).toEqual({
      motivo: MOTIVO_OBRIGATORIO_AMAZON.sempre,
      porCausaDe: [],
    });
  });

  it('an error at the root of the draft lists every attribute it speaks of', () => {
    const { erros } = validarFichaAmazon({ not: { required: ['b', 'a'] } }, { a: 1, b: 1 });
    expect(erros).toMatchObject([{ regra: R.not, atributo: null, atributos: ['a', 'b'] }]);
    const proibe = (nome: string): Objeto => ({ if: { required: [nome] }, then: false });
    const combinacoes = { allOf: [proibe('a'), proibe('b')] };
    expect(validarFichaAmazon(combinacoes, { a: 1, b: 1 }).erros).toMatchObject([
      { regra: R.falseSchema, atributo: null, atributos: [], porCausaDe: ['a'] },
      { regra: R.falseSchema, atributo: null, atributos: [], porCausaDe: ['b'] },
    ]);
  });
});

describe('"not verified" never invents a verdict', () => {
  const linha = (regra: string, resto = regra): Objeto => ({
    regra,
    caminhoEsquema: `#/properties/v/${resto}`,
    caminho: ['v'],
  });
  const DUVIDA = { xNova: 1 };
  const DUVIDA_OU_2 = { ...DUVIDA, const: 2 };

  it('an unknown keyword passes WITH a row; a known rule beside it still fails', () => {
    expect(noCampo(DUVIDA, 'a')).toEqual({ erros: [], regrasNaoVerificadas: [linha('xNova')] });
    const { erros, regrasNaoVerificadas } = noCampo({ ...DUVIDA, maxLength: 0 }, 'a');
    expect(regras(erros)).toEqual([R.maxLength]);
    expect(regrasNaoVerificadas).toEqual([linha('xNova')]);
  });

  it.each<[string, Objeto, unknown]>([
    ['if', { if: DUVIDA, then: false, else: false }, 'a'],
    ['not', { not: DUVIDA }, 'a'],
    ['not, inside an if', { if: { not: DUVIDA }, then: false, else: false }, 'a'],
    ['anyOf', { anyOf: [false, DUVIDA] }, 'a'],
    ['oneOf, none sure', { oneOf: [false, DUVIDA] }, 'a'],
    ['oneOf, one sure', { oneOf: [true, DUVIDA] }, 'a'],
    ['contains', { contains: DUVIDA_OU_2 }, [1, 2]],
  ])('%s unsure: no error, one row', (_nome, esquema, valor) => {
    const { erros, regrasNaoVerificadas } = noCampo(esquema, valor);
    expect(erros).toEqual([]);
    expect(regrasNaoVerificadas).toMatchObject([{ regra: 'xNova' }]);
  });

  it.each<[string, Objeto, unknown, RegraFichaAmazon[]]>([
    ['if fails', { if: DUVIDA_OU_2, then: true, else: false }, 1, [R.falseSchema]],
    ['if, with no branch', { if: DUVIDA }, 1, []],
    [
      'not: a rule that passes comes after the one that fails',
      { not: { allOf: [false, true] } },
      1,
      [],
    ],
    ['not: the inside fails', { not: DUVIDA_OU_2 }, 1, []],
    ['not: the inside passes', { not: { const: 1 } }, 1, [R.not]],
    ['anyOf: one sure pass', { anyOf: [DUVIDA, true] }, 'a', []],
    ['oneOf: two sure passes', { oneOf: [DUVIDA, true, true] }, 'a', [R.oneOf]],
    ['contains: one sure pass', { contains: { anyOf: [{ const: 1 }, DUVIDA_OU_2] } }, [2, 1], []],
  ])('%s: the verdict is sure without the unknown rule, so no row', (_, esquema, valor, sao) => {
    const { erros, regrasNaoVerificadas } = noCampo(esquema, valor);
    expect(regras(erros)).toEqual(sao);
    expect(regrasNaoVerificadas).toEqual([]);
  });

  it.each<[string, Objeto, unknown]>([
    ['required', { required: 'x' }, {}],
    ['required', { required: ['a', 1] }, {}],
    ['maxLength', { maxLength: 'a' }, 'abc'],
    ['maxLength', { maxLength: -1 }, 'abc'],
    ['maxLength', { maxLength: 2.5 }, 'abc'],
    ['type', { type: 'foo' }, 1],
    ['type', { type: ['string', 'foo'] }, 1],
    ['type', { type: [] }, 1],
    ['enum', { enum: 'a' }, 'b'],
    ['enum', { enum: [] }, 'b'],
    ['anyOf', { anyOf: [] }, 1],
    ['oneOf', { oneOf: {} }, 1],
    ['not', { not: 5 }, 1],
    ['if', { if: 5, then: false, else: false }, 1],
    ['then', { if: true, then: 5 }, 1],
    ['else', { if: false, else: 5 }, 1],
    ['properties', { properties: [] }, {}],
    ['additionalProperties', { additionalProperties: 5 }, { a: 1 }],
    ['items', { items: [{ type: 'string' }] }, [1]],
    ['contains', { contains: 5 }, [1]],
    ['minContains', { contains: false, minContains: 0 }, [1]],
    ['maxContains', { contains: false, maxContains: 1 }, [1, 2]],
    ['uniqueItems', { uniqueItems: 'sim' }, [1, 1]],
    ['multipleOf', { multipleOf: 0 }, 1],
    ['multipleOf', { multipleOf: -1 }, 1.5],
    ['minimum', { minimum: '5' }, 1],
    ['minimum', { minimum: NaN }, 1],
    ['pattern', { pattern: '(' }, 'a'],
    ['format', { format: 'email' }, 'a'],
    ['format', { format: 'toString' }, 'a'],
    ['$lifecycle', { $lifecycle: { enumDeprecated: 'a' } }, 'a'],
    ['$lifecycle', { $lifecycle: 5 }, 'a'],
    ['enumDeprecated', { enumDeprecated: 'a' }, 'a'],
    ['$ref', { $ref: 'https://a.test/x.json' }, 1],
    ['$ref', { $ref: '#/$defs/nada' }, 1],
    ['$ref', { $ref: '#ancora' }, 1],
    ['$ref', { $ref: '#/constructor' }, 1],
    ['$ref', { title: 'T', $ref: '#/properties/v/title' }, 1],
    ['$ref', { $ref: '#/%E0%A4%A' }, 1],
    ['$ref', { $ref: 5 }, 1],
  ])('%s: %j gives a row, no error and no throw, with or without a value', (regra, v, valor) => {
    expect(noCampo(v, valor)).toEqual({ erros: [], regrasNaoVerificadas: [linha(regra)] });
    const { regra: nome, caminhoEsquema } = linha(regra);
    expect(regrasNaoSuportadasAmazon({ properties: { v } })).toEqual([
      { regra: nome, caminhoEsquema },
    ]);
  });

  it('a number too large to divide: a row, although the argument is good', () => {
    const regrasNaoVerificadas = [linha('multipleOf')];
    expect(noCampo({ multipleOf: 1e-200 }, 1e200)).toEqual({ erros: [], regrasNaoVerificadas });
  });

  it.each(['a', null])('malformed selectors (%j) leave the unique-items rule out too', (ruins) => {
    const { erros, regrasNaoVerificadas } = noCampo({ selectors: ruins, maxUniqueItems: 0 }, [{}]);
    expect(erros).toEqual([]);
    expect(regrasNaoVerificadas).toEqual([linha('selectors'), linha('maxUniqueItems')]);
  });

  it('items that cannot be compared: no verdict on whether they repeat', () => {
    for (const esquema of [
      { uniqueItems: true },
      { maxUniqueItems: 1, selectors: ['a'] },
      { minUniqueItems: 9 },
    ]) {
      const { erros, regrasNaoVerificadas } = noCampo(esquema, [{ a: NaN }, { a: 1 }]);
      expect(erros).toMatchObject([{ regra: R.type, caminho: ['v', 0, 'a'] }]);
      expect(regrasNaoVerificadas).toEqual([linha(Object.keys(esquema)[0] ?? '')]);
    }
    // Two others that surely repeat are still an error.
    const { erros, regrasNaoVerificadas } = noCampo({ uniqueItems: true }, [NaN, 1, 1]);
    expect(regras(erros)).toEqual([R.uniqueItems, R.type]);
    expect(regrasNaoVerificadas).toEqual([]);
  });

  it('a keyword of another type asks nothing, malformed included', () => {
    const esquema = { maxLength: 'a', format: 'email', required: 'x' };
    expect(noCampo(esquema, 5)).toEqual({ erros: [], regrasNaoVerificadas: [] });
    // An index is an own key of a list, but not a property.
    const indice = noCampo({ properties: { 0: false } }, [1]);
    expect(indice).toEqual({ erros: [], regrasNaoVerificadas: [] });
  });

  it('a keyword that holds `undefined` is absent', () => {
    const v = { maxLength: undefined, xNova: undefined };
    expect(noCampo(v, 'a')).toEqual({ erros: [], regrasNaoVerificadas: [] });
    expect(regrasNaoSuportadasAmazon({ properties: { v } })).toEqual([]);
  });

  it.each([
    ...['minContains', 'maxContains', 'additionalItems', 'unevaluatedItems'].map((p) => [p, []]),
    ...['minProperties', 'maxProperties', 'patternProperties', 'propertyNames'].map((p) => [p, {}]),
    ...['dependentRequired', 'dependentSchemas', 'unevaluatedProperties'].map((p) => [p, {}]),
  ] as [string, unknown][])('%s is not supported: a row on its own type only', (palavra, valor) => {
    const regrasNaoVerificadas = [linha(palavra)];
    expect(noCampo({ [palavra]: {} }, valor)).toEqual({ erros: [], regrasNaoVerificadas });
    expect(noCampo({ [palavra]: {} }, 'a')).toEqual({ erros: [], regrasNaoVerificadas: [] });
  });

  it.each([
    ...['$anchor', '$comment', '$defs', '$schema', '$vocabulary', 'default', 'deprecated'],
    ...['description', 'editable', 'enumNames', 'examples', 'hidden', 'readOnly', 'replacedBy'],
    ...['replaces', 'title', 'writeOnly'],
  ])('%s is only information: a condition that holds it stays sure', (palavra) => {
    const { erros, regrasNaoVerificadas } = noCampo({ if: { [palavra]: {} }, then: false }, 1);
    expect(regras(erros)).toEqual([R.falseSchema]);
    expect(regrasNaoVerificadas).toEqual([]);
  });

  it('a row appears once; another value or another place is another row', () => {
    const $defs = { d: { xNova: 1 } };
    const duasVezes = { allOf: [{ $ref: '#/$defs/d' }, { $ref: '#/$defs/d' }] };
    const linhas = (v: unknown, valor: unknown): readonly unknown[] =>
      validarFichaAmazon({ $defs, properties: { v } }, { v: valor }).regrasNaoVerificadas;
    expect(linhas(duasVezes, 1)).toEqual([
      { regra: 'xNova', caminhoEsquema: '#/$defs/d/xNova', caminho: ['v'] },
    ]);
    expect(linhas({ items: duasVezes }, [1, 2])).toHaveLength(2);
    expect(linhas({ ...DUVIDA, allOf: [DUVIDA] }, 1)).toHaveLength(2);
    // Item 0 surely fails: the row is only at the item in doubt.
    expect(linhas({ contains: DUVIDA_OU_2 }, [1, 2])).toEqual([
      { ...linha('xNova', 'contains/xNova'), caminho: ['v', 1] },
    ]);
  });

  it('beside `patternProperties`, a key outside `properties` is neither refused nor accepted', () => {
    const esquema = { properties: { a: true }, patternProperties: {}, additionalProperties: false };
    expect(noCampo(esquema, { a: 1, b: 1 })).toEqual({
      erros: [],
      regrasNaoVerificadas: [linha('patternProperties'), linha('additionalProperties')],
    });
    expect(noCampo(esquema, { a: 1 }).regrasNaoVerificadas).toEqual([linha('patternProperties')]);
    for (const properties of ['a', null]) {
      expect(noCampo({ properties, additionalProperties: false }, { length: 1 })).toEqual({
        erros: [],
        regrasNaoVerificadas: [linha('properties'), linha('additionalProperties')],
      });
    }
  });

  it('something that is not a schema, where one belongs', () => {
    const { regrasNaoVerificadas } = noCampo({ allOf: [null] }, 1);
    expect(regrasNaoVerificadas).toEqual([linha('schema', 'allOf/0')]);
    expect(validarFichaAmazon(null as unknown as Objeto, {}).regrasNaoVerificadas).toEqual([
      { regra: 'schema', caminhoEsquema: '#', caminho: [] },
    ]);
  });
});

describe('`$ref`, and the end of every walk', () => {
  it('siblings apply too, and any local pointer works', () => {
    const esquema = {
      // `~01` is the text `~1`, not a slash.
      $defs: { 'a/b~1c d': { type: 'string' } },
      properties: { v: { maxLength: 1, $ref: '#/$defs/a~1b~01c%20d' } },
    };
    expect(validarFichaAmazon(esquema, { v: 1 }).erros).toMatchObject([
      { regra: R.type, caminhoEsquema: '#/$defs/a~1b~01c d/type' },
    ]);
    expect(regras(validarFichaAmazon(esquema, { v: 'ab' }).erros)).toEqual([R.maxLength]);
  });

  it('⚠️ `$id` below the root starts another document, so nothing under it is judged', () => {
    const esquema = {
      $id: 'https://a.test/raiz',
      $defs: {
        s: { type: 'string' },
        outro: {
          $id: 'https://a.test/outro',
          $defs: { s: { type: 'number' } },
          // Here `#` is the inner document: a number is right.
          properties: { a: { $ref: '#/$defs/s' } },
        },
      },
      properties: { v: { $ref: '#/$defs/outro' }, w: { $ref: '#/$defs/s' } },
    };
    const { erros, regrasNaoVerificadas } = validarFichaAmazon(esquema, { v: { a: 5 }, w: 5 });
    expect(erros).toMatchObject([{ regra: R.type, caminho: ['w'] }]);
    expect(regrasNaoVerificadas).toEqual([
      { regra: '$id', caminhoEsquema: '#/$defs/outro/$id', caminho: ['v'] },
    ]);
  });

  it('a cycle ends with one row', () => {
    const esquema = {
      $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } },
      properties: { v: { $ref: '#/$defs/a' } },
    };
    expect(validarFichaAmazon(esquema, { v: 1 })).toEqual({
      erros: [],
      regrasNaoVerificadas: [{ regra: 'ciclo', caminhoEsquema: '#/$defs/b/$ref', caminho: ['v'] }],
    });
    expect(validarFichaAmazon({ $ref: '#' }, {}).regrasNaoVerificadas).toHaveLength(1);
  });

  it('a long chain is fully checked; past 100 levels it is not verified', () => {
    /** d0 → d1 → ... → the last one, which accepts only a text. */
    const cadeia = (elos: number): Objeto => {
      const defs: Objeto = { [`d${elos}`]: { type: 'string' } };
      for (let i = 0; i < elos; i += 1) defs[`d${i}`] = { $ref: `#/$defs/d${i + 1}` };
      return { $defs: defs, properties: { v: { $ref: '#/$defs/d0' } } };
    };
    // `v` is level 1 and d0 level 2, so d98 is level 100.
    expect(regras(validarFichaAmazon(cadeia(98), { v: 1 }).erros)).toEqual([R.type]);
    const { erros, regrasNaoVerificadas } = validarFichaAmazon(cadeia(99), { v: 1 });
    expect(erros).toEqual([]);
    expect(regrasNaoVerificadas).toMatchObject([{ regra: 'ciclo' }]);
    // One place on one value, in reach by one way and too deep by the other: two rules, two rows.
    const $defs = { ...(cadeia(97).$defs as Objeto), d97: { allOf: [null] } };
    const v = { allOf: [{ $ref: '#/$defs/d97' }, { $ref: '#/$defs/d0' }] };
    const caminhoEsquema = '#/$defs/d97/allOf/0';
    expect(validarFichaAmazon({ $defs, properties: { v } }, { v: 1 }).regrasNaoVerificadas).toEqual(
      [
        { regra: 'schema', caminhoEsquema, caminho: ['v'] },
        { regra: 'ciclo', caminhoEsquema, caminho: ['v'] },
      ],
    );
  });

  it('a recursive schema follows the value, and a cyclic value ends', () => {
    const esquema = { properties: { filho: { $ref: '#' } }, required: ['nome'] };
    const { erros } = validarFichaAmazon(esquema, { nome: 1, filho: { filho: { nome: 1 } } });
    expect(erros).toMatchObject([{ caminho: ['filho'], regra: R.required }]);
    // One row from the schema, and one from the walk of the values, where no schema has to look. The
    // second way round would double that walk at each level: it stops at the first row.
    const volta: Objeto = { nome: 1 };
    Object.assign(volta, { filho: volta, outro: volta });
    const linhasDe = (resultado: ResultadoFichaAmazon): string[] =>
      resultado.regrasNaoVerificadas.map(({ regra }) => regra);
    expect(linhasDe(validarFichaAmazon(esquema, volta))).toEqual(['ciclo', 'ciclo']);
    expect(linhasDe(validarFichaAmazon({}, volta))).toEqual(['ciclo']);
    expect(linhasDe(noCampo({ const: {} }, volta))).toEqual(['const', 'ciclo']);
  });

  it('a schema that doubles the work at each level is cut', { timeout: 30_000 }, () => {
    const defs: Objeto = { d40: { type: 'string' } };
    for (let i = 0; i < 40; i += 1) {
      const proximo = { $ref: `#/$defs/d${i + 1}` };
      defs[`d${i}`] = { allOf: [proximo, proximo] };
    }
    const { regrasNaoVerificadas } = validarFichaAmazon({ $defs: defs, $ref: '#/$defs/d0' }, {});
    expect(new Set(regrasNaoVerificadas.map((l) => l.regra))).toEqual(new Set(['limite']));
    expect(PASSOS_MAXIMOS).toBe(200_000);
  });

  it('the names of a long `properties` count as work too, filled in or not', () => {
    const nomes = Array.from({ length: 2_000 }, (_, i) => [`n${i}`, true]);
    const properties = Object.fromEntries(nomes) as Objeto;
    // The root, 99 times 2,001, and the last ones: 1,900 of them make 200,000 steps.
    const comMais = (ultimos: number): Objeto => ({
      allOf: [...Array<unknown>(99).fill({ properties }), ...Array<unknown>(ultimos).fill(true)],
    });
    expect(validarFichaAmazon(comMais(1_900), {}).regrasNaoVerificadas).toEqual([]);
    expect(validarFichaAmazon(comMais(1_901), {}).regrasNaoVerificadas).toEqual([
      { regra: 'limite', caminhoEsquema: '#/allOf/1999', caminho: [] },
    ]);
  });
});

describe('values and keys a form or `JSON.parse` can produce', () => {
  it('a key that holds `undefined` is absent; in a list it is the `null` that would be sent', () => {
    const esquema = { required: ['a'], properties: { a: false, b: false } };
    const { erros } = validarFichaAmazon(esquema, { a: undefined, b: undefined });
    expect(erros).toMatchObject([{ regra: R.required, atributo: 'a' }]);
    const textos = { items: { type: 'string' } };
    expect(noCampo(textos, ['a', undefined]).erros).toMatchObject([
      { caminho: ['v', 1], parametros: { tipos: ['string'] } },
    ]);
    expect(noCampo({ contains: { type: 'null' } }, [undefined]).erros).toEqual([]);
  });

  it.each([NaN, Infinity, -Infinity, new Date(0), new Map(), () => 1, Symbol('s'), BigInt(1)])(
    'a value JSON cannot carry fails under any schema (%#)',
    (valor) => {
      for (const esquema of [
        ...[true, false, {}],
        ...[{ type: 'number' }, { minimum: 1 }, { not: { const: 1 } }],
      ]) {
        expect(regras(noCampo(esquema, valor).erros)).toEqual([R.type]);
      }
      expect(regras(noCampo({ uniqueItems: true, items: true }, [valor]).erros)).toEqual([R.type]);
    },
  );

  it.each<[string, Objeto, Objeto, (string | number)[]]>([
    ['no keyword names it', { required: ['x'] }, { x: NaN }, ['x']],
    ['`true`', { properties: { x: true } }, { x: { y: [1, new Date(0)] } }, ['x', 'y', 1]],
    ['no `items`', { properties: { x: { type: 'array' } } }, { x: [Infinity] }, ['x', 0]],
  ])('⚠️ ... also where no schema looks: %s', (_, esquema, valores, caminho) => {
    expect(validarFichaAmazon(esquema, valores)).toMatchObject({
      erros: [{ regra: R.type, atributo: 'x', porCausaDe: [], caminho, parametros: { tipos: [] } }],
      regrasNaoVerificadas: [],
    });
    // It does not stop at the first one.
    expect(validarFichaAmazon(esquema, { ...valores, z: NaN }).erros).toHaveLength(2);
  });

  it('⚠️ own keys only: `constructor`, `toString` and `__proto__` are ordinary names', () => {
    const nomes = ['constructor', 'toString', '__proto__'];
    const todas = JSON.parse('{"constructor":1,"toString":1,"__proto__":{"poluido":1}}') as Objeto;
    expect(validarFichaAmazon({ required: nomes }, {}).erros).toHaveLength(3);
    expect(validarFichaAmazon({ required: nomes }, todas).erros).toEqual([]);
    expect(atributosObrigatoriosAmazon({ required: nomes }, {}).size).toBe(3);
    const porNomes = { maxUniqueItems: 1, selectors: nomes };
    expect(regras(noCampo(porNomes, [{}, {}]).erros)).toEqual([R.maxUniqueItems]);
    const fechado = { properties: {}, additionalProperties: false };
    expect(validarFichaAmazon(fechado, todas).erros.map((e) => e.parametros.chave)).toEqual(nomes);

    const esquema = JSON.parse('{"properties":{"__proto__":{"type":"string"}}}') as Objeto;
    expect(validarFichaAmazon(esquema, {}).erros).toEqual([]);
    expect(validarFichaAmazon(esquema, todas).erros).toMatchObject([{ atributo: '__proto__' }]);
    const palavra = noCampo(JSON.parse('{"__proto__":1}'), 1).regrasNaoVerificadas;
    expect(palavra).toMatchObject([{ regra: '__proto__' }]);
    expect(({} as Objeto).poluido).toBeUndefined();
  });

  it('the inputs are not changed', () => {
    const congelar = (valor: unknown): void => {
      if (typeof valor !== 'object' || valor === null) return;
      Object.values(Object.freeze(valor)).forEach(congelar);
    };
    const esquema = { allOf: [{ required: ['b', 'a'] }], properties: { v: LOJA_E_IDIOMA } };
    const valores = { v: [{ loja: 'B' }, { loja: 'A' }] };
    congelar(esquema);
    congelar(valores);
    expect(validarFichaAmazon(esquema, valores).erros).toHaveLength(2);
  });

  it('a very long list is linear work: 20,000 items', { timeout: 30_000 }, () => {
    const itens = Array.from({ length: 20_000 }, (_, i) => ({ loja: 'A', idioma: `l${i}` }));
    const esquema = { ...LOJA_E_IDIOMA, uniqueItems: true, items: { required: ['loja'] } };
    expect(noCampo(esquema, itens)).toEqual({ erros: [], regrasNaoVerificadas: [] });
  });
});
