/** Changing one field: what changes, what stays, what counts as empty, and what is checked. */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CaminhoFichaAmazon,
  avaliarFichaAmazon,
  comValorDoCampoAmazon,
  projetarFichaAmazon,
  semItemAmazon,
  valoresConferidosAmazon,
  vazioFichaAmazon,
} from './index';

const texto = { type: 'string' };
const loja = { type: 'string', enum: [BR.marketplace_id] };
const L = { marketplace_id: BR.marketplace_id };
const PT = { language_tag: 'pt_BR', ...L };
const EN = { language_tag: 'en_US', ...L };

const lista = (properties: object, resto: object = {}) => ({
  type: 'array',
  items: { type: 'object', properties, ...resto },
});
const medida = { value: { type: 'number' }, unit: { ...texto, enum: ['g', 'kg'] } };

const esquema = {
  properties: {
    frase: lista({ value: texto, tom: texto, language_tag: texto, marketplace_id: loja }),
    pilhas: lista({ value: { type: 'boolean' }, marketplace_id: loja }),
    peso: lista({ ...medida, marketplace_id: loja }),
    nota: lista({ value: texto }),
    materiais: { type: 'array', items: texto },
    peca: lista({
      tamanho: lista({ value: { type: 'number' }, marketplace_id: loja }),
      lados: { type: 'object', properties: { largura: { type: 'object', properties: medida } } },
      tipo: { type: 'array', items: texto },
      marketplace_id: loja,
    }),
    par: lista({ value: texto, unit: texto }),
    preco: lista({ value: { type: 'number' }, currency: { ...texto, enum: [BR.currency] } }),
    rotulo: lista({
      value: { type: 'number' },
      tipo: { type: 'object', properties: { value: texto, language_tag: texto } },
      massa: { type: 'object', properties: { ...medida, marketplace_id: loja } },
    }),
    livre: { type: ['object', 'string'] },
    solto: { type: 'number' },
  },
};
const projecao = projetarFichaAmazon(esquema, [], BR);

function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null) Object.values(valor).forEach(congelar);
  return Object.freeze(valor);
}

/** Every value is frozen: a write that changes its input throws. */
const escrever = (atual: unknown, caminho: CaminhoFichaAmazon, novo: unknown) =>
  comValorDoCampoAmazon(projecao, congelar(atual), caminho, congelar(novo));

const no = (atributo: string) => {
  const achado = projecao.atributos.get(atributo);
  if (!achado) throw new Error('no node');
  return achado;
};

describe('what counts as empty', () => {
  it.each<[string, string, unknown]>([
    ['absent', 'frase', undefined],
    ['null', 'frase', null],
    ['a blank text', 'solto', ' '],
    ['no row', 'frase', []],
    ['an object with nothing', 'frase', [{}]],
    ['only the selectors', 'frase', [PT, L]],
    ['a blank value', 'frase', [{ value: ' ', ...PT }]],
    ['a unit with no number', 'peso', [{ unit: 'g', ...L }]],
    ['a nested list and a nested object with nothing', 'peca', [{ tamanho: [L], lados: {} }]],
    ['nothing in a JSON box', 'livre', {}],
    ['a list with nothing where a number belongs', 'solto', []],
  ])('%s', (_caso, atributo, valor) => {
    expect(vazioFichaAmazon(no(atributo), valor)).toBe(true);
  });

  it.each<[string, string, unknown]>([
    ['no', 'pilhas', [{ value: false, ...L }]],
    ['zero', 'solto', 0],
    ['zero with no unit', 'peso', [{ value: 0 }]],
    ['the text 0', 'frase', [{ value: '0' }]],
    ['a key the schema does not have', 'frase', [{ antigo: 1 }]],
    ['the same, with no value either', 'frase', [{ antigo: null }]],
    ['a row of another language', 'frase', [EN]],
    ['of another store', 'frase', [{ language_tag: 'pt_BR', marketplace_id: 'OUTRA' }]],
    ['of another currency', 'preco', [{ currency: 'USD' }]],
    ['a nested object of another language', 'rotulo', [{ tipo: { language_tag: 'en_US' } }]],
    ['a `unit` that is an ordinary field', 'par', [{ unit: 'par' }]],
    ['a number where a list belongs', 'frase', 7],
    ['no, where an object belongs', 'frase', [false]],
    ['another field of the row', 'frase', [{ tom: 'x' }]],
    ['an empty list inside a JSON box', 'livre', { a: [] }],
  ])('not: %s', (_caso, atributo, valor) => {
    expect(vazioFichaAmazon(no(atributo), valor)).toBe(false);
  });
});

describe('writing one field', () => {
  it('a first value brings the selectors its object declares, at every depth', () => {
    expect(escrever(undefined, ['frase', 0, 'value'], 'oi')).toEqual([{ value: 'oi', ...PT }]);
    expect(escrever(null, ['pilhas', 0, 'value'], false)).toEqual([{ value: false, ...L }]);
    expect(escrever(undefined, ['peca', 0, 'tamanho', 0, 'value'], 1)).toEqual([
      { tamanho: [{ value: 1, ...L }], ...L },
    ]);
    // Declared nowhere, written nowhere: Amazon refuses a key it does not know.
    expect(escrever(undefined, ['nota', 0, 'value'], 'oi')).toEqual([{ value: 'oi' }]);
    expect(escrever(undefined, ['solto'], 3)).toBe(3);
  });

  it('a text is kept as it was typed', () => {
    const atual = [{ value: 'a', ...PT }];
    expect(escrever(atual, ['frase', 0, 'value'], ' oi ')).toEqual([{ value: ' oi ', ...PT }]);
  });

  it('a field may have any name', () => {
    const properties = JSON.parse('{ "__proto__": { "type": "string" } }') as object;
    const daqui = projetarFichaAmazon({ properties: { x: lista(properties) } }, [], BR);
    const depois = comValorDoCampoAmazon(daqui, undefined, ['x', 0, '__proto__'], 'oi');
    expect(JSON.stringify(depois)).toBe('[{"__proto__":"oi"}]');
  });

  it('only the way to the field is copied', () => {
    const outra = { value: 'a', ...EN };
    const nossa = { value: 'b', tom: 'x', antigo: { z: 1 }, ...PT };
    const depois = escrever([outra, nossa], ['frase', 1, 'value'], 'c') as (typeof nossa)[];
    expect(depois).toEqual([outra, { ...nossa, value: 'c' }]);
    expect(depois[0]).toBe(outra);
    expect(depois[1]?.antigo).toBe(nossa.antigo);
  });

  it('one past the last row adds a row, after the ones of another language', () => {
    const outra = [{ value: 'hi', ...EN }];
    expect(escrever(outra, ['frase', 1, 'value'], 'oi')).toEqual([
      ...outra,
      { value: 'oi', ...PT },
    ]);
    expect(escrever(['x'], ['materiais', 1], 'y')).toEqual(['x', 'y']);
  });

  it('a stored row with no selector gets it when it is edited', () => {
    expect(escrever([{ value: 'a' }], ['frase', 0, 'tom'], 'x')).toEqual([
      { value: 'a', tom: 'x', ...PT },
    ]);
  });

  it('a number and its unit are written together, and the rest of the row stays', () => {
    const atual = [{ value: 1, unit: 'g', antigo: 7, ...L }];
    expect(escrever(atual, ['peso', 0], { value: 2, unit: 'kg' })).toEqual([
      { value: 2, unit: 'kg', antigo: 7, ...L },
    ]);
    expect(escrever(atual, ['peso', 0], { value: 2 })).toEqual([{ value: 2, antigo: 7, ...L }]);
    // The number is gone, but the row still has a key nobody may lose.
    expect(escrever(atual, ['peso', 0], undefined)).toEqual([{ antigo: 7, ...L }]);
    expect(escrever([{ value: 1, unit: 'g', ...L }], ['peso', 0], { unit: 'g' })).toBeUndefined();
    expect(escrever(undefined, ['peso', 0], { value: 0, unit: 'g' })).toEqual([
      { value: 0, unit: 'g', ...L },
    ]);
    // Typed in a JSON box: something that is not a number with a unit takes its place.
    expect(escrever([{ value: 1, unit: 'g' }], ['peso', 0], 'x')).toEqual(['x']);
  });

  it('a nested object of another store is one value: it is written whole', () => {
    const massa = { value: 1, unit: 'g', marketplace_id: 'OUTRA' };
    const nossa = { value: 1, unit: 'g', ...L };
    expect(escrever([{ massa }], ['rotulo', 0, 'massa'], nossa)).toEqual([{ massa: nossa }]);
    expect(escrever([{ value: 2, massa }], ['rotulo', 0, 'massa'], undefined)).toEqual([
      { value: 2 },
    ]);
  });

  it('a value typed in a JSON box over a known part gets its selectors too', () => {
    expect(escrever('torto', ['frase'], [{ value: 'a' }, { value: 'b', ...EN }])).toEqual([
      { value: 'a', ...PT },
      { value: 'b', ...EN },
    ]);
  });

  it.each<[string, unknown, CaminhoFichaAmazon, unknown]>([
    ['the same text', [{ value: 'a', ...PT }], ['frase', 0, 'value'], 'a'],
    ['the same object, other key order', { b: 1, a: 2 }, ['livre'], { a: 2, b: 1 }],
    ['the same number and unit', [{ value: 1, unit: 'g' }], ['peso', 0], { unit: 'g', value: 1 }],
    ['clearing what is not there', [{ value: 'a' }], ['frase', 0, 'tom'], undefined],
    ['a blank where nothing is', [{ value: 'a' }], ['frase', 0, 'tom'], ''],
    ['nothing in the blank row', [{ value: 'a' }], ['frase', 1, 'value'], undefined],
    ['an unknown attribute', [1], ['nada'], 2],
    ['an unknown key', [{ antigo: 1 }], ['frase', 0, 'antigo'], 2],
    [
      'clearing an unknown key that is not there',
      [{ value: 'a' }],
      ['frase', 0, 'nada'],
      undefined,
    ],
    ['something inside an unknown attribute', [1], ['nada', 0], undefined],
    ['a row before the first', [{ value: 'a' }], ['frase', -1, 'value'], 'b'],
    ['a row between two', [{ value: 'a' }, { value: 'b' }], ['frase', 0.5, 'value'], 'c'],
    ['no row number', [{ value: 'a' }], ['frase', NaN, 'value'], 'b'],
    ['a selector', [{ value: 'a', ...PT }], ['frase', 0, 'language_tag'], undefined],
    ['two past the last row', [{ value: 'a' }], ['frase', 2, 'value'], 'b'],
    ['the second row of nothing', undefined, ['frase', 1, 'value'], 'b'],
    ['a way through a value of another shape', ['a'], ['frase', 0, 'value'], 'b'],
    ['a way through a text', 'a', ['frase', 0, 'value'], 'b'],
  ])('%s changes nothing: the very same value comes back', (_caso, atual, caminho, novo) => {
    expect(escrever(atual, caminho, novo)).toBe(atual);
  });

  it('a value with no JSON text is written, so that storing it can refuse it by name', () => {
    expect(escrever(NaN, ['solto'], NaN)).toBeNaN();
    expect(escrever(1, ['solto'], NaN)).toBeNaN();
  });
});

describe('clearing', () => {
  it.each<[string, unknown, CaminhoFichaAmazon, unknown]>([
    ['the only field: nothing is left', [{ value: 'a', ...PT }], ['frase', 0, 'value'], undefined],
    [
      'one of two fields: the row stays',
      [{ value: 'a', tom: 'x', ...PT }],
      ['frase', 0, 'value'],
      [{ tom: 'x', ...PT }],
    ],
    [
      'the last of three rows',
      [
        { value: 'a', ...PT },
        { value: 'b', ...EN },
        { value: 'c', ...PT },
      ],
      ['frase', 2, 'value'],
      [
        { value: 'a', ...PT },
        { value: 'b', ...EN },
      ],
    ],
    [
      'ours, beside another language: that one stays',
      [
        { value: 'a', ...PT },
        { value: 'b', ...EN },
      ],
      ['frase', 0, 'value'],
      [{ value: 'b', ...EN }],
    ],
    [
      'the only row of a nested list: no `[]` is left behind',
      [{ tamanho: [{ value: 1, ...L }], tipo: ['x'], ...L }],
      ['peca', 0, 'tamanho', 0, 'value'],
      [{ tipo: ['x'], ...L }],
    ],
    [
      'the only side of a nested object: no `{}` either',
      [{ lados: { largura: { value: 1, unit: 'g' } }, tipo: ['x'], ...L }],
      ['peca', 0, 'lados', 'largura'],
      [{ tipo: ['x'], ...L }],
    ],
    [
      'a key the schema does not have',
      [{ value: 'a', antigo: 1, ...PT }],
      ['frase', 0, 'antigo'],
      [{ value: 'a', ...PT }],
    ],
    [
      'a stored `null`: the key goes away',
      [{ value: null, tom: 'x', ...PT }],
      ['frase', 0, 'value'],
      [{ tom: 'x', ...PT }],
    ],
    ['a value of another shape', { torto: 1 }, ['frase'], undefined],
    ['an attribute the schema does not have', [1], ['nada'], undefined],
  ])('%s', (_caso, atual, caminho, esperado) => {
    // Strict: a key left behind with no value would not be the same.
    expect(escrever(atual, caminho, undefined)).toStrictEqual(esperado);
  });

  it('the empty path, of an error about the whole draft, clears nothing', () => {
    const guardado = congelar([{ value: 'a' }]);
    expect(comValorDoCampoAmazon(projecao, guardado, [], undefined)).toBe(guardado);
    expect(semItemAmazon(projecao, guardado, [])).toBe(guardado);
    // The near-miss: an attribute the product type does not have is discarded by its name.
    expect(comValorDoCampoAmazon(projecao, guardado, ['sumido'], undefined)).toBeUndefined();
  });

  it('a text turned blank is a clear too', () => {
    expect(escrever([{ value: 'a', ...PT }], ['frase', 0, 'value'], '  ')).toBeUndefined();
  });
});

describe('removing a row', () => {
  const tirar = (atual: unknown, caminho: CaminhoFichaAmazon) =>
    semItemAmazon(projecao, congelar(atual), caminho);

  it('ours, or one of another language', () => {
    const atual = [
      { value: 'a', ...PT },
      { value: 'b', ...EN },
    ];
    expect(tirar(atual, ['frase', 0])).toEqual([atual[1]]);
    expect(tirar(atual, ['frase', 1])).toEqual([atual[0]]);
    expect(tirar(['x', 'y'], ['materiais', 0])).toEqual(['y']);
  });

  it('whatever it holds, a number with a unit and an unknown key too', () => {
    expect(tirar([{ value: 1, unit: 'g', antigo: 1 }, { value: 2 }], ['peso', 0])).toEqual([
      { value: 2 },
    ]);
  });

  it('the last one leaves nothing, and a nested one climbs', () => {
    expect(tirar([{ value: 'a', ...PT }], ['frase', 0])).toBeUndefined();
    expect(tirar([{ tamanho: [{ value: 1 }], tipo: ['x'] }], ['peca', 0, 'tamanho', 0])).toEqual([
      { tipo: ['x'], ...L },
    ]);
  });

  it.each<[string, CaminhoFichaAmazon]>([
    ['a row that is not there', ['frase', 1]],
    ['a field', ['frase', 0, 'value']],
    ['the attribute', ['frase']],
    ['an unknown attribute', ['nada', 0]],
  ])('%s changes nothing', (_caso, caminho) => {
    const atual = [{ value: 'a' }];
    expect(tirar(atual, caminho)).toBe(atual);
  });
});

describe('what is checked and sent', () => {
  const conferir = (valores: Record<string, unknown>, calculados = {}) =>
    valoresConferidosAmazon(projecao, congelar(valores), calculados);

  it('nothing empty, and nothing this product type does not have', () => {
    const valores = { frase: [PT], nota: [{ value: 'a' }], sumido: 1, materiais: [] };
    expect(conferir(valores)).toEqual({ nota: [{ value: 'a' }] });
  });

  it('every selector is there, in our rows only; the draft is not touched', () => {
    const outra = { value: 'b', language_tag: 'en_US' };
    const frase = [{ value: 'a' }, outra, { value: 'c', language_tag: null }];
    const peca = [{ tamanho: [{ value: 1 }] }];
    expect(conferir({ frase, peca })).toEqual({
      frase: [{ value: 'a', ...PT }, outra, { value: 'c', ...PT }],
      peca: [{ tamanho: [{ value: 1, ...L }], ...L }],
    });
    const completa = [{ value: 'a', ...PT }];
    expect(conferir({ frase: completa }).frase).toBe(completa);
    const rotulo = [{ value: 1, tipo: { value: 'Count', language_tag: 'en_US' } }];
    expect(conferir({ rotulo }).rotulo).toBe(rotulo);
  });

  it('an empty field goes away, and a blank row keeps its place', () => {
    const frase = [{ value: 'a', tom: ' ' }, {}, null, { value: 'c' }];
    const peca = [{ tamanho: [], lados: {}, tipo: ['x'] }];
    expect(conferir({ frase, peca })).toStrictEqual({
      frase: [{ value: 'a', ...PT }, PT, PT, { value: 'c', ...PT }],
      peca: [{ tipo: ['x'], ...L }],
    });
    // Not empty, only wrong: it is for the check to say so.
    expect(conferir({ frase: 7 })).toEqual({ frase: 7 });
  });

  it('a row with no language is not an error about something nobody can see', () => {
    const exigente = {
      properties: {
        frase: lista(
          { value: texto, language_tag: texto },
          { required: ['value', 'language_tag'] },
        ),
      },
    };
    const daqui = projetarFichaAmazon(exigente, [], BR);
    const erros = (valores: Record<string, unknown>) =>
      avaliarFichaAmazon(exigente, valores).erros.map(({ parametros }) => parametros.faltando);
    const guardado = { frase: [{ value: 'a' }, {}] };
    expect(erros(guardado)).toEqual(['language_tag', 'value', 'language_tag']);
    // The blank row: the one thing a person can fill in.
    expect(erros(valoresConferidosAmazon(daqui, guardado, {}))).toEqual(['value']);
  });

  it('a field that is there and blank is as missing as one that is not', () => {
    const exigente = {
      properties: { frase: lista({ value: texto, tom: texto }, { required: ['value'] }) },
    };
    const daqui = projetarFichaAmazon(exigente, [], BR);
    const valores = { frase: [{ value: ' ', tom: 'x' }] };
    const { erros } = avaliarFichaAmazon(exigente, valoresConferidosAmazon(daqui, valores, {}));
    expect(erros).toMatchObject([{ regra: 'required', caminho: ['frase', 0] }]);
  });

  it('a computed name has the computed value or none, never a typed one', () => {
    const properties = { purchasable_offer: texto, list_price: texto };
    const daqui = projetarFichaAmazon({ properties }, [], BR);
    const valores = { purchasable_offer: 'digitado', list_price: 'digitado' };
    expect(valoresConferidosAmazon(daqui, valores, {})).toEqual({ list_price: 'digitado' });
    const estranhos = { purchasable_offer: 'calculado', list_price: 'calculado' };
    expect(valoresConferidosAmazon(daqui, valores, estranhos)).toEqual({
      purchasable_offer: 'calculado',
      list_price: 'digitado',
    });
  });

  it('a computed value the product type does not have is not sent, and is not an error', () => {
    const calculados = { purchasable_offer: 1, other_product_image_locator_8: 'foto' };
    for (const additionalProperties of [true, false]) {
      const daqui = { properties: { purchasable_offer: {} }, additionalProperties };
      const conferidos = valoresConferidosAmazon(
        projetarFichaAmazon(daqui, [], BR),
        {},
        calculados,
      );
      expect(conferidos).toEqual({ purchasable_offer: 1 });
      expect(avaliarFichaAmazon(daqui, conferidos).erros).toEqual([]);
    }
    // Asked for by name and described nowhere: sent where the listing is open.
    const pede = { required: ['other_product_image_locator_8'] };
    const aberto = projetarFichaAmazon(pede, [], BR);
    expect(valoresConferidosAmazon(aberto, {}, calculados)).toEqual({
      other_product_image_locator_8: 'foto',
    });
    const fechado = projetarFichaAmazon({ ...pede, additionalProperties: false }, [], BR);
    expect(valoresConferidosAmazon(fechado, {}, calculados)).toEqual({});
  });

  it('an unknown key inside an attribute goes along', () => {
    expect(conferir({ nota: [{ value: 'a', velha: 1 }] })).toEqual({
      nota: [{ value: 'a', velha: 1 }],
    });
  });

  it('a name with no schema keeps its value only where the object is open', () => {
    const aberto = { required: ['sumido'] };
    const valores = { sumido: 'a' };
    const daqui = projetarFichaAmazon(aberto, [], BR);
    expect(valoresConferidosAmazon(daqui, valores, {})).toEqual(valores);
    const fechado = projetarFichaAmazon({ ...aberto, additionalProperties: false }, [], BR);
    expect(valoresConferidosAmazon(fechado, valores, {})).toEqual({});
  });
});
