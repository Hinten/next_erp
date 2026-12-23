/** From a problem to the thing on the page: which part to show, and which field gets the focus. */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CaminhoFichaAmazon,
  avaliarFichaAmazon,
  desenharFichaAmazon,
  idDoCampoAmazon,
  ondeCorrigirAmazon,
  projetarFichaAmazon,
  valoresConferidosAmazon,
} from './index';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const L = { marketplace_id: BR.marketplace_id };
const PT = { language_tag: 'pt_BR', ...L };
const EN = { language_tag: 'en_US', ...L };
const seletores = {
  language_tag: texto,
  marketplace_id: { type: 'string', enum: [BR.marketplace_id] },
};
const lista = (properties: Objeto, resto: Objeto = {}) => ({
  type: 'array',
  items: { type: 'object', properties: { ...properties, ...seletores }, ...resto },
});

/** `[part, path found, field with the focus]` for a place of the attribute `x`. */
function onde(
  esquemaDele: unknown,
  valor: unknown,
  lugar: CaminhoFichaAmazon,
  preencher: boolean,
  { aoVivo = null, resto = {} }: { readonly aoVivo?: Objeto | null; readonly resto?: Objeto } = {},
) {
  const esquema = { properties: { x: esquemaDele }, ...resto };
  const valores = valor === undefined ? {} : { x: valor };
  const projecao = projetarFichaAmazon(esquema, [], BR);
  const avaliacao = avaliarFichaAmazon(esquema, valoresConferidosAmazon(projecao, valores, {}));
  const secoes = desenharFichaAmazon({
    ...{ projecao, ficha: { valores, ilegiveis: [] }, calculados: {}, avaliacao, aoVivo },
    comProblema: new Set<string>(),
  });
  const achado = ondeCorrigirAmazon(secoes, lugar, preencher);
  if (!achado) return null;
  expect(achado).toMatchObject({ secao: 'outros', atributo: 'x' });
  return [achado.parte, idDoCampoAmazon(achado.caminho), achado.foco];
}

describe('the part of the page', () => {
  const frase = lista({ value: texto, tipo: texto });
  const linhas = [
    { value: 'a', ...PT },
    { value: 'b', ...EN },
  ];

  it.each<[string, CaminhoFichaAmazon, readonly [string, string, string | null]]>([
    ['the field itself', ['x', 0, 'value'], ['campo', '/x/0/value', '/x/0/value']],
    ['a row', ['x', 0], ['linha', '/x/0', '/x/0/value']],
    ['the list, and not the attribute around it', ['x'], ['lista', '/x', '/x/0/value']],
    ['a kept row: there is nothing to type', ['x', 1], ['mantida', '/x/1', null]],
    ['something in a kept row', ['x', 1, 'value'], ['mantida', '/x/1', null]],
    ['a selector the ERP fills in', ['x', 0, 'language_tag'], ['linha', '/x/0', '/x/0/value']],
    // The page draws a blank row there. It is an extra one, so nothing is wrong in it.
    ['a row that is not in the draft', ['x', 2, 'value'], ['lista', '/x', '/x/0/value']],
  ])('%s', (_caso, lugar, esperado) => {
    expect(onde(frase, linhas, lugar, false)).toEqual(esperado);
  });

  it('an object that is an attribute has no frame of its own', () => {
    const x = { type: 'object', properties: { a: texto, b: texto } };
    expect(onde(x, { b: '1' }, ['x'], false)).toEqual(['atributo', '/x', '/x/b']);
    const dentro = { type: 'object', properties: { g: { ...x, title: 'G' }, c: texto } };
    expect(onde(dentro, { g: { b: '1' } }, ['x', 'g'], false)).toEqual(['grupo', '/x/g', '/x/g/b']);
  });

  it('an object with one field of the same title is that field', () => {
    const g = { title: 'G', type: 'object', properties: { value: { title: 'G', ...texto } } };
    const x = { type: 'object', properties: { g, c: texto } };
    expect(onde(x, { c: '1' }, ['x', 'g'], true)).toEqual(['campo', '/x/g/value', '/x/g/value']);
  });

  it('a name that only starts like another is not inside it', () => {
    const x = lista({ cor: texto, value: texto });
    const linha = ['linha', '/x/0', '/x/0/value'];
    expect(onde(x, [{ cor: 'a', ...PT }], ['x', 0, 'co'], true)).toEqual(linha);
  });

  it('a row and its one field share a path: the field wins', () => {
    const x = { type: 'array', items: texto };
    expect(onde(x, ['a'], ['x', 0], false)).toEqual(['campo', '/x/0', '/x/0']);
  });

  it('the nearest thing around a place that is not drawn', () => {
    const peso = {
      type: 'object',
      properties: { value: { type: 'number' }, unit: { type: 'string', enum: ['g'] } },
    };
    expect(onde(peso, { value: 1 }, ['x', 'unit'], true)).toEqual(['campo', '/x', '/x']);
    // A value that does not fit is one JSON box.
    expect(onde(frase, { a: 1 }, ['x', 0, 'value'], false)).toEqual(['campo', '/x', '/x']);
    const x = { type: 'object', properties: { g: { title: 'G', ...peso }, c: texto } };
    expect(onde(x, { c: '1' }, ['x', 'nada', 'fundo'], false)).toEqual(['atributo', '/x', '/x/c']);
  });

  it('no attribute, no place', () => {
    expect(onde(frase, linhas, ['y'], true)).toBeNull();
    expect(onde(frase, linhas, [], true)).toBeNull();
  });
});

describe('the focus', () => {
  const tres = { type: 'object', properties: { a: texto, b: texto, c: texto } };

  it('to fill in: a required empty field, else an empty one, else the first', () => {
    const exige = { ...tres, required: ['c'] };
    expect(onde(exige, { a: '1' }, ['x'], true)?.[2]).toBe('/x/c');
    expect(onde(tres, { a: '1' }, ['x'], true)?.[2]).toBe('/x/b');
    expect(onde(tres, { a: '1', b: '1', c: '1' }, ['x'], true)?.[2]).toBe('/x/a');
  });

  it('to correct: a field that has a value, else the first', () => {
    expect(onde(tres, { b: '1' }, ['x'], false)?.[2]).toBe('/x/b');
    expect(onde(tres, undefined, ['x'], false)?.[2]).toBe('/x/a');
  });

  it('one more value goes to the blank row, and not to an empty field beside a value', () => {
    const x = { ...lista({ value: texto, tipo: texto }), minItems: 3 };
    expect(onde(x, [{ value: 'a', ...PT }], ['x'], true)).toEqual(['lista', '/x', '/x/1/value']);
    const comBranca = [{ value: 'a', ...PT }, { ...PT }];
    expect(onde(x, comBranca, ['x'], true)?.[2]).toBe('/x/1/value');
    // To remove one, look at what is there.
    expect(onde(x, comBranca, ['x'], false)?.[2]).toBe('/x/0/value');
    // Full: there is no blank row, so any empty field.
    const cheia = { ...x, maxItems: 1 };
    expect(onde(cheia, [{ value: 'a', ...PT }], ['x'], true)?.[2]).toBe('/x/0/tipo');
  });

  it('in a row, the blank row of a list inside it is not first', () => {
    const itens = { type: 'array', title: 'Itens', items: texto };
    const x = { type: 'array', items: { type: 'object', properties: { itens, a: texto } } };
    expect(onde(x, [{ itens: ['b'], a: 'c' }], ['x', 0, 'itens'], true)?.[2]).toBe('/x/0/itens/1');
    expect(onde(x, [{ itens: ['b'] }], ['x', 0], true)?.[2]).toBe('/x/0/a');
  });

  it('never a folded field while there is an open one', () => {
    const properties = { a: { ...texto, hidden: true }, b: texto };
    const x = { type: 'object', properties };
    expect(onde(x, undefined, ['x'], true)?.[2]).toBe('/x/b');
    // Nothing is open when nobody told the drawing about the problem: still the right field.
    const so = { type: 'object', properties: { a: { ...texto, hidden: true } } };
    expect(onde(so, undefined, ['x'], true)?.[2]).toBe('/x/a');
  });

  it('never a field a person cannot change', () => {
    const editable = { editable: false };
    const x = { type: 'object', properties: { a: { ...texto, ...editable }, b: texto } };
    const aoVivo = { x: { a: '1' } };
    expect(onde(x, { a: '1' }, ['x', 'a'], false, { aoVivo })).toEqual(['campo', '/x/a', null]);
    expect(onde(x, { a: '1' }, ['x'], false, { aoVivo })?.[2]).toBe('/x/b');
    const fechado = { ...tres, required: ['sumido'], additionalProperties: false };
    expect(onde(fechado, { a: '1' }, ['x', 'sumido'], false)).toEqual(['campo', '/x/sumido', null]);
    // One to discard can be reached.
    expect(onde(fechado, { velha: '1' }, ['x', 'velha'], false)?.[2]).toBe('/x/velha');
  });
});
