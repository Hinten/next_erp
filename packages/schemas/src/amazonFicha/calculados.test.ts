/** The attributes the ERP computes: which ones, and what the browser may say about them. */
import { describe, expect, it } from 'vitest';
import {
  ATRIBUTOS_CALCULADOS_AMAZON,
  CALCULO_AMAZON as C,
  type CalculadosFichaAmazon,
  avaliarFichaAmazon,
  calculoDoAtributoAmazon,
  pendentesDoEnvioAmazon,
} from './index';

describe('which attributes are computed', () => {
  it.each([
    ['purchasable_offer', C.preco],
    ['fulfillment_availability', C.estoque],
    ['main_product_image_locator', C.foto],
    ['other_product_image_locator_1', C.foto],
    ['other_product_image_locator_8', C.foto],
    ['item_package_weight', C.pacote],
    ['item_package_dimensions', C.pacote],
    ['parentage_level', C.parentesco],
    ['child_parent_sku_relationship', C.parentesco],
    ['variation_theme', C.parentesco],
  ])('%s: %s', (atributo, calculo) => {
    expect(calculoDoAtributoAmazon(atributo)).toBe(calculo);
  });

  it.each([
    'item_weight',
    'item_dimensions',
    'list_price',
    'condition_type',
    'swatch_product_image_locator',
    'other_product_image_locator_9',
    'other_product_image_locator',
    'Purchasable_offer',
    'constructor',
    '__proto__',
  ])('%s is an ordinary attribute', (atributo) => {
    expect(calculoDoAtributoAmazon(atributo)).toBeNull();
  });

  it('one main photo and eight others', () => {
    const outras = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `other_product_image_locator_${i}`);
    const fotos = Object.entries(ATRIBUTOS_CALCULADOS_AMAZON).filter(([, dele]) => dele === C.foto);
    expect(fotos.map(([nome]) => nome).sort()).toEqual(['main_product_image_locator', ...outras]);
  });
});

describe('what depends on a value only the send knows', () => {
  const texto = { type: 'string' };
  /** As the page asks: what the ERP will compute later is not known. */
  const avaliar = (
    esquema: Record<string, unknown>,
    valores: Record<string, unknown>,
    calculados: CalculadosFichaAmazon = {},
  ) => {
    const todos = { ...valores, ...calculados };
    const avaliacao = avaliarFichaAmazon(esquema, todos, pendentesDoEnvioAmazon(calculados));
    return {
      nomes: avaliacao.erros.flatMap(({ atributos }) => atributos).sort(),
      obrigatorios: [...avaliacao.obrigatorios.keys()].sort(),
      semVeredito: avaliacao.regrasNaoVerificadas,
    };
  };

  const doFilho = {
    if: { properties: { parentage_level: { const: 'child' } }, required: ['parentage_level'] },
    then: { required: ['item_package_weight', 'main_product_image_locator', 'cor'] },
  };
  const seTemOferta = {
    if: { required: ['purchasable_offer'] },
    then: { required: ['garantia'] },
    else: { required: ['motivo'] },
  };
  const esquema = {
    required: ['frase', 'fulfillment_availability'],
    properties: { parentage_level: { enum: ['child', 'parent'] }, purchasable_offer: texto },
    allOf: [doFilho, seTemOferta],
  };
  const filho = { parentage_level: 'child' };

  it('a complete child has no error, and only the condition without an answer is told', () => {
    expect(avaliar(esquema, { frase: 'Oi', cor: 'Azul' }, filho)).toEqual({
      nomes: [],
      obrigatorios: ['cor', 'frase'],
      semVeredito: [{ regra: 'required', caminhoEsquema: '#/allOf/1/if/required', caminho: [] }],
    });
  });

  it('a condition that only waits for the send, and only asks for what the send fills in, says so', () => {
    const se = { if: { required: ['purchasable_offer'] } };
    const [estoque, peso] = [['fulfillment_availability'], ['item_package_weight']];
    const esperam = (dele: Record<string, unknown>, valores = {}) =>
      avaliar(dele, valores).semVeredito.map(({ esperaEnvio = false }) => esperaEnvio);
    expect(esperam({ ...se, then: { required: estoque } })).toEqual([true]);
    expect(esperam({ ...se, then: { required: estoque }, else: { required: peso } })).toEqual([
      true,
    ]);
    // A person can fill this one in.
    expect(esperam({ ...se, then: { required: [...estoque, 'garantia'] } })).toEqual([false]);
    expect(esperam({ ...se, then: { required: estoque }, else: { required: ['x'] } })).toEqual([
      false,
    ]);
    expect(esperam({ anyOf: [{ required: estoque }, { required: peso }] })).toEqual([true, true]);
    expect(esperam({ anyOf: [{ required: estoque }, { required: ['x'] }] })).toEqual([false]);
    expect(esperam({ not: { required: estoque } })).toEqual([true]);
    expect(esperam({ not: { required: [...estoque, 'x'] } }, { x: 'a' })).toEqual([false]);
    // Asks for nothing by name: it may be about anything.
    expect(esperam({ ...se, then: { minProperties: 3 } })).not.toContain(true);
    // The question inside only waits for the send, and the answer is still for a person.
    const qualquer = { anyOf: [{ required: estoque }, { required: peso }] };
    expect(esperam({ if: qualquer, then: { required: ['x'] } })).toEqual([false, false]);
    expect(esperam({ if: qualquer, then: { required: peso } })).toEqual([true, true]);
    // Nobody can check this rule, with or without the send.
    const semRegra = { properties: { x: { type: 'string', pattern: '(' } } };
    expect(esperam({ if: semRegra, then: { required: estoque } }, { x: 'a' })).toEqual([false]);
  });

  it('a rule that also asks for something without a name is told', () => {
    const [required, peso] = [['fulfillment_availability'], { required: ['item_package_weight'] }];
    const espera = (then: unknown, senao?: unknown): boolean => {
      const se = { if: { required: ['purchasable_offer'] }, then };
      const { semVeredito } = avaliar(
        { ...se, ...(senao !== undefined && { else: senao }) },
        {
          cor: 'x',
        },
      );
      expect(semVeredito).toHaveLength(1);
      return semVeredito[0]?.esperaEnvio === true;
    };
    // Each of these can refuse what the person typed.
    for (const mais of [
      { additionalProperties: false },
      { additionalProperties: { type: 'string', maxLength: 2 } },
      { minProperties: 3 },
      { const: { cor: 'y' } },
      { type: 'array' },
      { allOf: [{ additionalProperties: false }] },
      { anyOf: [{ propertyNames: { maxLength: 3 } }, { required }] },
      { $ref: '#/$defs/sumido' },
      { palavraNova: 1 },
      { not: 'x' },
      // What every draft is, turned around: it refuses all of them.
      ...[{ not: {} }, { not: true }, { not: { type: 'object' } }, { not: { maxLength: 3 } }],
      ...[{ oneOf: [true, {}] }, { oneOf: [{ required }, { title: 'x' }] }],
      ...[{ not: { anyOf: [{ required }, true] } }, { not: { required: [] } }],
      ...[{ const: {} }, { const: true }, { enum: [{}] }],
      // Another document.
      ...[{ $id: 'outro' }, { allOf: [{ $id: 'outro', required }] }],
    ]) {
      expect(espera({ required, ...mais }), JSON.stringify(mais)).toBe(false);
    }
    expect(espera(false, peso)).toBe(false);
    expect(espera(peso, false)).toBe(false);
    // And these ask for nothing: information, what every draft is, and rules of another type.
    for (const mais of [
      { title: 'Estoque', $comment: 'x', type: 'object' },
      { additionalProperties: true },
      { pattern: 'x', items: false, minItems: 2, minimum: 1 },
      { properties: { purchasable_offer: { additionalProperties: false, minProperties: 3 } } },
      { allOf: [true, {}] },
      { not: peso },
      { oneOf: [peso, { required }] },
    ]) {
      expect(espera({ required, ...mais }), JSON.stringify(mais)).toBe(true);
    }
    expect(espera(true, peso)).toBe(true);
  });

  it('told for one reason and not for the other: told', () => {
    const $defs = { espera: { required: ['purchasable_offer'] } };
    const se = { if: { $ref: '#/$defs/espera' } };
    const soEnvio = { ...se, then: { required: ['fulfillment_availability'] } };
    const pessoa = { ...se, then: { required: ['garantia'] } };
    for (const allOf of [
      [soEnvio, pessoa],
      [pessoa, soEnvio],
    ]) {
      const [linha, ...outras] = avaliar({ $defs, allOf }, {}).semVeredito;
      expect(outras).toEqual([]);
      expect(linha).not.toHaveProperty('esperaEnvio');
    }
    expect(avaliar({ $defs, allOf: [soEnvio] }, {}).semVeredito).toMatchObject([
      { esperaEnvio: true },
    ]);
  });

  it('what a person can fill in, and a wrong computed value, are still errors', () => {
    expect(avaliar(esquema, { cor: 'Azul' }, filho).nomes).toEqual(['frase']);
    expect(avaliar(esquema, { frase: 'Oi' }, filho).nomes).toEqual(['cor']);
    const neto = { parentage_level: 'neto' };
    expect(avaliar(esquema, { frase: 'Oi' }, neto).nomes).toEqual(['parentage_level']);
  });

  it('with the value known, its rules count again', () => {
    const cheia = { frase: 'Oi', cor: 'Azul' };
    const comOferta = { ...filho, purchasable_offer: 'x' };
    expect(avaliar(esquema, cheia, comOferta).nomes).toEqual(['garantia']);
    // Given with no value: it is known that there is none.
    const semOferta = { ...filho, purchasable_offer: undefined };
    expect(avaliar(esquema, cheia, semOferta).nomes).toEqual(['motivo']);
    // In the draft, it is known too, whatever the caller says.
    const { erros: nenhum } = avaliarFichaAmazon({ required: ['x'] }, { x: 1 }, new Set(['x']));
    expect(nenhum).toEqual([]);
    const { obrigatorios } = avaliarFichaAmazon({ required: ['x'] }, { x: 1 }, new Set(['x']));
    expect([...obrigatorios.keys()]).toEqual(['x']);
    // On the server nothing is pending: what is missing is missing.
    const { erros } = avaliarFichaAmazon(esquema, { ...cheia, ...filho });
    expect(erros.flatMap(({ atributos }) => atributos)).toEqual([
      'fulfillment_availability',
      'item_package_weight',
      'main_product_image_locator',
      'motivo',
    ]);
  });

  it('what another condition requires stays required', () => {
    const semEstoque = { not: { required: ['fulfillment_availability'] } };
    const duas = {
      allOf: [
        { if: { required: ['bateria'] }, then: { required: ['x'] } },
        { if: semEstoque, then: { required: ['x'] } },
      ],
    };
    expect(avaliar(duas, { bateria: true })).toMatchObject({ nomes: ['x'], obrigatorios: ['x'] });
    expect(avaliar(duas, {})).toMatchObject({ nomes: [], obrigatorios: [] });
  });

  it('and so does what a condition requires with the value or without it', () => {
    const seAmbos = { if: { required: ['y', 'purchasable_offer'] }, else: { required: ['x'] } };
    expect(avaliar(seAmbos, {})).toMatchObject({ nomes: ['x'], semVeredito: [] });
    expect(avaliar(seAmbos, { y: 1 })).toMatchObject({ nomes: [], obrigatorios: [] });
  });

  it.each<[string, object, readonly string[]]>([
    ['one of the two', { anyOf: [{ required: ['purchasable_offer'] }, { required: ['x'] }] }, []],
    ['none of it', { not: { required: ['purchasable_offer'] } }, []],
    [
      'a condition that describes it',
      { if: { properties: { purchasable_offer: texto } }, then: { required: ['x'] } },
      [],
    ],
    // The near-miss: the same name inside an attribute is an ordinary field.
    ['a field with that name', { properties: { y: { required: ['purchasable_offer'] } } }, ['y']],
  ])('%s: %#', (_caso, regra, nomes) => {
    const daqui = avaliar(regra as Record<string, unknown>, { y: {} });
    expect(daqui.nomes).toEqual(nomes);
    expect(daqui.semVeredito).toHaveLength(nomes.length === 0 ? 1 : 0);
  });

  /** `x` is required if the rule holds for the whole draft. */
  const seVale = (regra: object, valores: Record<string, unknown>) => {
    const { nomes, semVeredito } = avaliar({ if: regra, then: { required: ['x'] } }, valores);
    return [nomes, semVeredito.map((linha) => linha.regra)];
  };

  it('a rule about "every other attribute" waits for the ones not known yet', () => {
    const fechado = { properties: { y: true }, additionalProperties: false };
    expect(seVale(fechado, { y: 1 })).toEqual([[], ['additionalProperties']]);
    const soTexto = { properties: { y: true }, additionalProperties: texto };
    expect(seVale(soTexto, { y: 1 })).toEqual([[], ['additionalProperties']]);
    // Surely false already, or surely true whatever comes.
    expect(seVale(fechado, { y: 1, z: 1 })).toEqual([[], []]);
    expect(seVale({ additionalProperties: true }, { y: 1 })).toEqual([['x'], []]);
    // Every computed name is known, or described on its own.
    const nomes = Object.keys(ATRIBUTOS_CALCULADOS_AMAZON);
    const semNenhum = Object.fromEntries(nomes.map((nome) => [nome, undefined]));
    const esquemaDele = { if: fechado, then: { required: ['x'] } };
    expect(avaliar(esquemaDele, { y: 1 }, semNenhum).nomes).toEqual(['x']);
    const descritos = Object.fromEntries(nomes.map((nome) => [nome, true]));
    const { semVeredito } = avaliar(
      { not: { ...fechado, properties: { y: true, ...descritos } } },
      { y: 1 },
    );
    expect(semVeredito.map(({ regra }) => regra)).not.toContain('additionalProperties');
    // Closed itself, the form complains about what is there and not about what will come.
    expect(avaliar(fechado, { y: 1 })).toEqual({ nomes: [], obrigatorios: [], semVeredito: [] });
  });

  it('and so does a fixed value for the whole draft, not one for an attribute', () => {
    expect(seVale({ const: { y: 1 } }, { y: 1 })).toEqual([[], ['const']]);
    expect(seVale({ enum: [{ y: 1 }] }, { y: 1 })).toEqual([[], ['enum']]);
    expect(seVale({ properties: { y: { const: 1 } } }, { y: 1 })).toEqual([['x'], []]);
    expect(seVale({ properties: { y: { enum: [1] } } }, { y: 1 })).toEqual([['x'], []]);
  });

  it('no error and no cause names what nobody can fill in', () => {
    const y = (valor: string) => ({ properties: { y: { const: valor } } });
    const ouUm = { anyOf: [{ required: ['purchasable_offer'], ...y('a') }, y('b')] };
    expect(avaliar(ouUm, { y: 'c' }).nomes).toEqual(['y']);
    expect(avaliar(ouUm, { y: 'c' }, { purchasable_offer: 1 }).nomes).toEqual([
      'purchasable_offer',
      'y',
    ]);
    const seAmbos = { if: { required: ['y', 'purchasable_offer'] }, else: { required: ['x'] } };
    const { obrigatorios } = avaliarFichaAmazon(seAmbos, {}, pendentesDoEnvioAmazon({}));
    expect(obrigatorios.get('x')).toEqual({ motivo: 'condicao', porCausaDe: ['y'] });
  });

  it('a rule nobody could check before is still in the list', () => {
    const comPadrao = { properties: { frase: { ...texto, pattern: '(' } } };
    expect(avaliar(comPadrao, { frase: 'Oi' }).semVeredito).toMatchObject([{ regra: 'pattern' }]);
  });
});
