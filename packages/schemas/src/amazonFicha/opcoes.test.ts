/** The options of a list, and the value behind a label. */
import { describe, expect, it } from 'vitest';
import { type OpcoesFichaAmazon, opcoesDaFichaAmazon, valorDoRotuloAmazon } from './index';

const cores: OpcoesFichaAmazon = {
  valores: ['blue', 'red', 'navy', 7],
  rotulos: ['Azul', 'Vermelho', 'Marinho', 'Sete'],
  antigos: ['navy'],
};

const rotulos = (opcoes: OpcoesFichaAmazon, atual?: unknown) =>
  opcoesDaFichaAmazon(opcoes, atual).map(({ rotulo }) => rotulo);

describe('the options of a list', () => {
  it('come in the order of Amazon, without the old ones', () => {
    expect(rotulos(cores)).toEqual(['Azul', 'Vermelho', 'Sete']);
    expect(opcoesDaFichaAmazon(cores, undefined)[0]).toEqual({
      chave: '"blue"',
      valor: 'blue',
      rotulo: 'Azul',
      antiga: false,
      foraDaLista: false,
    });
  });

  it('the old one is there for the field that has it, and is told apart', () => {
    expect(rotulos(cores, 'navy')).toEqual(['Azul', 'Vermelho', 'Marinho', 'Sete']);
    const marinho = opcoesDaFichaAmazon(cores, 'navy').find(({ valor }) => valor === 'navy');
    expect(marinho).toMatchObject({ antiga: true, foraDaLista: false });
  });

  it.each([
    ['another code', 'pink', 'pink'],
    ['the label, not the code', 'Azul', 'Azul'],
    ['a text where the list has a number', '7', '7'],
    ['an object', { a: 1 }, '{"a":1}'],
    ['zero', 0, '0'],
    ['no', false, 'false'],
  ])('a value out of the list is shown last: %s', (_caso, atual, rotulo) => {
    const opcoes = opcoesDaFichaAmazon(cores, atual);
    expect(opcoes).toHaveLength(4);
    expect(opcoes.at(-1)).toMatchObject({ valor: atual, rotulo, foraDaLista: true, antiga: false });
  });

  it.each([[undefined], [null], [''], [' ']])('an empty field adds nothing: %j', (atual) => {
    expect(rotulos(cores, atual)).toEqual(['Azul', 'Vermelho', 'Sete']);
  });

  it('a value out of the list can be an old one too', () => {
    const opcoes = { valores: ['a'], rotulos: null, antigos: ['z'] };
    expect(opcoesDaFichaAmazon(opcoes, 'z').at(-1)).toMatchObject({
      antiga: true,
      foraDaLista: true,
    });
  });

  it('one option per value: the number and its text are two, a repeated value is one', () => {
    const chaves = (valores: unknown[], atual: unknown) =>
      opcoesDaFichaAmazon({ valores, rotulos: null, antigos: [] }, atual).map((o) => o.chave);
    expect(chaves([1, '1'], 1)).toEqual(['1', '"1"']);
    expect(chaves(['a', 'b', 'a'], undefined)).toEqual(['"a"', '"b"']);
    // The same object, whatever the order of its keys.
    expect(chaves([{ a: 1, b: 2 }], { b: 2, a: 1 })).toEqual(['{"a":1,"b":2}']);
  });

  it('a value JSON cannot carry does not throw', () => {
    expect(rotulos(cores, { toString: 'a', b: Number.NaN })).toHaveLength(4);
  });

  it('with no label, or a blank one, the value is shown', () => {
    expect(rotulos({ valores: ['a', 2, true], rotulos: null, antigos: [] })).toEqual([
      'a',
      '2',
      'true',
    ]);
    expect(rotulos({ valores: ['a', 'b'], rotulos: [' ', 'Bê'], antigos: [] })).toEqual([
      'a',
      'Bê',
    ]);
  });
});

describe('the value behind a label', () => {
  it('an exact label gives its value', () => {
    expect(valorDoRotuloAmazon(cores, 'Azul')).toEqual({ valor: 'blue' });
    expect(valorDoRotuloAmazon(cores, 'Sete')).toEqual({ valor: 7 });
  });

  it.each([
    ['another case', 'azul'],
    ['a space', 'Azul '],
    ['the code', 'blue'],
    ['no such label', 'Rosa'],
    ['the label of an old option', 'Marinho'],
  ])('%s gives none', (_caso, rotulo) => {
    expect(valorDoRotuloAmazon(cores, rotulo)).toBeNull();
  });

  it('a label two values share gives none; one value listed twice is one', () => {
    const duas = { valores: ['a', 'b'], rotulos: ['Azul', 'Azul'], antigos: [] };
    expect(valorDoRotuloAmazon(duas, 'Azul')).toBeNull();
    expect(valorDoRotuloAmazon({ ...duas, valores: ['a', 'a'] }, 'Azul')).toEqual({ valor: 'a' });
    // One of the two is leaving the list: the other is the answer.
    expect(valorDoRotuloAmazon({ ...duas, antigos: ['a'] }, 'Azul')).toEqual({ valor: 'b' });
  });
});
