/** The stored text of a draft value: what the reader takes, what it refuses, and the round trip. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BYTES_TEXTO_JSON_FICHA_AMAZON } from '../produto/collection/amazonLinkFicha';
import {
  MOTIVO_TEXTO_JSON_AMAZON as M,
  type MotivoTextoJsonAmazon,
  lerTextoJsonAmazon,
  textoJsonAmazon,
} from './index';
import { motivoTextoJsonAmazonSchema } from './textoJson';

afterEach(() => {
  vi.restoreAllMocks();
});

/** `niveis` lists, one inside the other, around `centro`. */
function aninhar(niveis: number, centro: string): string {
  return '['.repeat(niveis) + centro + ']'.repeat(niveis);
}

function textoDe(valor: unknown): string {
  const escrita = textoJsonAmazon(valor);
  if (escrita.tipo !== 'texto') throw new Error(`no text: ${JSON.stringify(escrita)}`);
  return escrita.texto;
}

/** A text of exactly `bytes` bytes: a JSON string of one-byte letters. */
const comBytes = (bytes: number): string => JSON.stringify('a'.repeat(bytes - 2));

describe('reading a stored text', () => {
  it.each<[string, unknown]>([
    ['{"a":1}', { a: 1 }],
    ['[{"language_tag":"pt_BR","value":"Olá"}]', [{ language_tag: 'pt_BR', value: 'Olá' }]],
    ['"null"', 'null'],
    ['[null]', [null]],
    ['""', ''],
    ['false', false],
    ['0', 0],
    ['1.5', 1.5],
    ['9007199254740991', 9007199254740991],
  ])('%s is a value, with its own text', (texto, valor) => {
    expect(lerTextoJsonAmazon(texto)).toEqual({ tipo: 'valor', valor, canonico: texto });
  });

  it('a field that is null, or not there, is absent', () => {
    expect(lerTextoJsonAmazon(null)).toEqual({ tipo: 'ausente' });
    expect(lerTextoJsonAmazon(undefined)).toEqual({ tipo: 'ausente' });
  });

  it.each<[string, unknown, MotivoTextoJsonAmazon]>([
    ['a number, not a text', 1, M.naoTexto],
    ['a value stored raw', { a: 1 }, M.naoTexto],
    ['an empty text', '', M.vazio],
    ['a cut text', '{', M.sintaxe],
    ['only a space', ' ', M.sintaxe],
    ['the text null', 'null', M.nulo],
    ['the text null, with a space', ' null', M.nulo],
    ['two equal keys', '{"a":1,"a":1}', M.naoCanonico],
    ['a space inside', '{ "a":1}', M.naoCanonico],
    ['keys out of order', '{"b":2,"a":1}', M.naoCanonico],
    ['a zero at the end', '1.50', M.naoCanonico],
    ['a decimal that was rounded', '1.0000000000000001', M.naoCanonico],
    ['minus zero', '-0', M.naoCanonico],
    ['an integer that was rounded', '9007199254740993', M.numeroImpreciso],
    ['the same, deep inside', '{"a":[{"b":9007199254740993}]}', M.numeroImpreciso],
    ['a number too large', '1e400', M.numeroImpreciso],
  ])('%s is malformed', (_caso, texto, motivo) => {
    expect(lerTextoJsonAmazon(texto)).toEqual({ tipo: 'malformado', motivo });
  });

  it('the size is counted in bytes, and before the text is parsed', () => {
    const noLimite = comBytes(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON);
    expect(lerTextoJsonAmazon(noLimite)).toMatchObject({ tipo: 'valor', canonico: noLimite });

    const analisar = vi.spyOn(JSON, 'parse');
    const grande = { tipo: 'malformado', motivo: M.grandeDemais };
    expect(lerTextoJsonAmazon(comBytes(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON + 1))).toEqual(grande);
    // Half as many letters, two bytes each: too large, although the length is far below the limit.
    const comAcento = JSON.stringify('ç'.repeat(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON / 2));
    expect(lerTextoJsonAmazon(comAcento)).toEqual(grande);
    expect(analisar).not.toHaveBeenCalled();
  });

  it('only what a parse can throw is a reason; any other error goes up', () => {
    const analisar = vi.spyOn(JSON, 'parse');
    analisar.mockImplementationOnce(() => {
      throw new RangeError('stack');
    });
    expect(lerTextoJsonAmazon('1')).toEqual({ tipo: 'malformado', motivo: M.profundo });
    analisar.mockImplementationOnce(() => {
      throw new TypeError('a bug');
    });
    expect(() => lerTextoJsonAmazon('1')).toThrow(TypeError);
  });

  it('a key named like a built-in is a plain key', () => {
    const texto = '{"__proto__":{"a":1},"constructor":2}';
    expect(lerTextoJsonAmazon(texto)).toMatchObject({ tipo: 'valor', canonico: texto });
    const escondido = '{"__proto__":{"a":9007199254740993}}';
    expect(lerTextoJsonAmazon(escondido)).toEqual({
      tipo: 'malformado',
      motivo: M.numeroImpreciso,
    });
  });
});

describe('writing a value', () => {
  it('null is the field null, never the text', () => {
    expect(textoJsonAmazon(null)).toEqual({ tipo: 'nulo' });
    expect(textoDe('null')).toBe('"null"');
    expect(textoDe({})).toBe('{}');
  });

  it.each<[string, unknown, unknown]>([
    ['keys in another order', { b: 1, a: 2 }, { a: 2, b: 1 }],
    ['one number written in two ways', 1.5, Number('1.50')],
    ['a key that holds nothing', { a: undefined }, {}],
    ['minus zero', -0, 0],
  ])('one text: %s', (_caso, a, b) => {
    expect(textoDe(a)).toBe(textoDe(b));
  });

  it.each<[string, unknown, unknown]>([
    ['a zero at the end of a text', '1,5', '1,50'],
    ['case', 'A', 'a'],
    ['a space at the start', ' a', 'a'],
    ['another order in a list', [1, 2], [2, 1]],
    ['a number and its text', 1, '1'],
    ['false and nothing', { a: false }, {}],
    ['null inside, and nothing', { a: null }, {}],
  ])('two texts: %s', (_caso, a, b) => {
    expect(textoDe(a)).not.toBe(textoDe(b));
  });

  const volta: Record<string, unknown> = {};
  volta.eu = volta;
  it.each<[string, unknown, MotivoTextoJsonAmazon]>([
    ['nothing', undefined, M.naoJson],
    ['a function', () => 1, M.naoJson],
    ['a date', { quando: new Date(0) }, M.naoJson],
    ['NaN', [NaN], M.numeroImpreciso],
    ['an integer JavaScript rounds', 2 ** 53, M.numeroImpreciso],
    ['the same, below zero', -(2 ** 53), M.numeroImpreciso],
    ['an object that holds itself', volta, M.profundo],
    ['a text over the limit', 'a'.repeat(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON - 1), M.grandeDemais],
    ['the same in bytes', 'ç'.repeat(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON / 2), M.grandeDemais],
    ['a very long list', new Array(400_000).fill(0), M.grandeDemais],
  ])('%s is refused, by name', (_caso, valor, motivo) => {
    expect(textoJsonAmazon(valor)).toEqual({ tipo: 'recusado', motivo });
  });

  it('a list with a gap has null there, as JSON sends it', () => {
    expect(textoDe([1, undefined, 3])).toBe('[1,null,3]');
  });
});

describe('the reader and the writer agree', () => {
  it.each([
    ['100 lists around a number', aninhar(100, '1')],
    ['101 lists, the last one empty', aninhar(101, '')],
    ['the largest text', comBytes(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON)],
    ['a nested value', '{"a":[{"b":null},[1,[2]]],"c":"\\ud800"}'],
  ])('%s: written and read back, the text is the same', (_caso, texto) => {
    expect(textoDe(JSON.parse(texto))).toBe(texto);
    expect(lerTextoJsonAmazon(texto)).toMatchObject({ tipo: 'valor', canonico: texto });
  });

  it.each([
    ['101 lists around a number', aninhar(101, '1')],
    ['20,000 lists', aninhar(20_000, '')],
  ])('%s: too deep for both', (_caso, texto) => {
    expect(lerTextoJsonAmazon(texto)).toEqual({ tipo: 'malformado', motivo: M.profundo });
    expect(textoJsonAmazon(JSON.parse(texto))).toEqual({ tipo: 'recusado', motivo: M.profundo });
  });

  it('every reason has a name', () => {
    expect(Object.values(M).sort()).toEqual([...motivoTextoJsonAmazonSchema.options].sort());
  });
});
