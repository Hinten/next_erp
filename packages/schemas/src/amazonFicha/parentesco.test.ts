/** What ties a family together on Amazon: its shape, and what could not be built. */
import { describe, expect, it } from 'vitest';
import { PARENTESCO_DEFINICAO_AMAZON as P } from '../definicaoAmazon';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  parentescoAmazon,
  pendentesDoEnvioAmazon,
  projetarFichaAmazon,
  valoresConferidosAmazon,
} from './index';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const loja = { marketplace_id: { type: 'string', enum: [BR.marketplace_id] } };
const L = { marketplace_id: BR.marketplace_id };
const lista = (properties: Objeto, resto: Objeto = {}) => ({
  type: 'array',
  items: { type: 'object', properties, ...resto },
});
const NIVEL = lista({ value: texto, ...loja });
const RELACAO = lista({ child_relationship_type: texto, parent_sku: texto, ...loja });
const TEMA = lista({ name: texto });
const TRES = {
  parentage_level: NIVEL,
  child_parent_sku_relationship: RELACAO,
  variation_theme: TEMA,
};

const projetar = (properties: Objeto, raiz: Objeto = {}) =>
  projetarFichaAmazon({ properties, ...raiz }, [], BR);
const familia = { tema: 'COR/TAMANHO', skuPai: 'PAI-1' };

describe('the three attributes', () => {
  it('of a child, with the selectors the schema declares', () => {
    expect(parentescoAmazon(projetar(TRES), P.filho, familia)).toEqual({
      calculados: {
        parentage_level: [{ value: 'child', ...L }],
        child_parent_sku_relationship: [
          { child_relationship_type: 'variation', parent_sku: 'PAI-1', ...L },
        ],
        variation_theme: [{ name: 'COR/TAMANHO' }],
      },
      semLugar: [],
      semValor: [],
    });
  });

  it('of a parent: no `parent_sku`, and its own SKU is not asked for', () => {
    expect(parentescoAmazon(projetar(TRES), P.pai, { ...familia, skuPai: null })).toEqual({
      calculados: {
        parentage_level: [{ value: 'parent', ...L }],
        child_parent_sku_relationship: [{ child_relationship_type: 'variation', ...L }],
        variation_theme: [{ name: 'COR/TAMANHO' }],
      },
      semLugar: [],
      semValor: [],
    });
  });

  it('of a listing alone: known to have none', () => {
    const { calculados, ...resto } = parentescoAmazon(projetar({}), P.nenhum, familia);
    expect(resto).toEqual({ semLugar: [], semValor: [] });
    expect(Object.keys(calculados).sort()).toEqual(Object.keys(TRES).sort());
    expect(Object.values(calculados)).toEqual([undefined, undefined, undefined]);
    expect(pendentesDoEnvioAmazon(calculados).has('variation_theme')).toBe(false);
  });
});

describe('what the family does not have yet', () => {
  it.each([
    [P.filho, null, 'PAI-1', ['tema'], ['variation_theme']],
    [P.filho, 'COR', '', ['skuPai'], ['child_parent_sku_relationship']],
    [P.filho, '', null, ['tema', 'skuPai'], ['child_parent_sku_relationship', 'variation_theme']],
    [P.pai, null, null, ['tema'], ['variation_theme']],
    [P.filho, ' ', '\t', ['tema', 'skuPai'], ['child_parent_sku_relationship', 'variation_theme']],
  ])('%s with theme %j and parent %j', (papel, tema, skuPai, semValor, esperam) => {
    const dela = parentescoAmazon(projetar(TRES), papel, { tema, skuPai });
    expect(dela).toMatchObject({ semValor, semLugar: [] });
    // Left out, and not `undefined`: in the browser the rules that need it wait.
    const pendentes = pendentesDoEnvioAmazon(dela.calculados);
    expect(Object.keys(TRES).filter((atributo) => pendentes.has(atributo))).toEqual(esperam);
  });
});

describe('what the product type cannot hold', () => {
  const fechada = lista({ name: texto }, { required: ['nome'], additionalProperties: false });
  it.each<[string, Objeto, readonly string[]]>([
    ['no such attribute', { ...TRES, variation_theme: undefined }, ['variation_theme']],
    [
      'only one part is missing',
      { ...TRES, child_parent_sku_relationship: lista({ parent_sku: texto }) },
      ['child_parent_sku_relationship'],
    ],
    [
      'the parent SKU has no place',
      { ...TRES, child_parent_sku_relationship: lista({ child_relationship_type: texto }) },
      ['child_parent_sku_relationship'],
    ],
    ['another shape', { ...TRES, parentage_level: texto }, ['parentage_level']],
    [
      'an object, not a list',
      { ...TRES, variation_theme: { type: 'object', properties: { name: texto } } },
      ['variation_theme'],
    ],
    ['nothing at all', {}, Object.keys(TRES)],
    ['a closed object that has it', { ...TRES, variation_theme: fechada }, []],
  ])('%s', (_caso, properties, semLugar) => {
    const dela = parentescoAmazon(projetar(properties), P.filho, familia);
    expect(dela.semLugar).toEqual(semLugar);
    expect(semLugar.filter((atributo) => Object.hasOwn(dela.calculados, atributo))).toEqual([]);
  });

  it('also when the family has no theme and no parent yet: there is none to choose', () => {
    const nada = { tema: null, skuPai: null };
    expect(parentescoAmazon(projetar({}), P.filho, nada).semLugar).toEqual(Object.keys(TRES));
    const semTema = projetar({ ...TRES, variation_theme: undefined });
    expect(parentescoAmazon(semTema, P.filho, nada).semLugar).toEqual(['variation_theme']);
  });

  it('a name that only a rule knows, in an object that refuses it', () => {
    const fechado = { additionalProperties: false, required: ['variation_theme'] };
    const { variation_theme: _tema, ...outros } = TRES;
    const dentro = lista({ outro: texto }, { required: ['name'], additionalProperties: false });
    expect(parentescoAmazon(projetar(outros, fechado), P.filho, familia).semLugar).toEqual([
      'variation_theme',
    ]);
    expect(
      parentescoAmazon(projetar({ ...outros, variation_theme: dentro }), P.filho, familia).semLugar,
    ).toEqual(['variation_theme']);
  });

  it('is not said of the relationship of a parent', () => {
    const { child_parent_sku_relationship: _relacao, ...outros } = TRES;
    const dela = parentescoAmazon(projetar(outros), P.pai, familia);
    expect(dela.semLugar).toEqual([]);
    expect(Object.keys(dela.calculados)).toEqual(['parentage_level', 'variation_theme']);
  });

  it('what was built reaches the send as it is', () => {
    const projecao = projetar(TRES);
    const { calculados } = parentescoAmazon(projecao, P.filho, familia);
    expect(valoresConferidosAmazon(projecao, {}, calculados)).toEqual(calculados);
  });
});
