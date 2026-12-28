/** The proposed SKU: the exact reason of each refusal, beside a near-miss that is accepted. */
import { describe, expect, it } from 'vitest';
import {
  MOTIVO_SKU_RECUSADO_AMAZON as M,
  type MotivoSkuRecusadoAmazon,
  conferirSkuPropostoAmazon,
  skusRepetidosNaFamiliaAmazon,
  textoSkuRecusadoAmazon,
} from './index';
import { motivoSkuRecusadoAmazonSchema } from './skuProposto';

const EMOJI = '\u{1F600}';

describe('one proposed SKU', () => {
  it.each([
    'A',
    '0',
    'A-1',
    'a b',
    'a.b',
    '.a',
    'a.',
    '%',
    'a?b#c',
    "x'(y)*~!",
    'A,B',
    '*',
    '%2e%2e',
    'A%2FB',
    'X'.repeat(40),
    'ç'.repeat(20),
    EMOJI.repeat(10),
  ])('%s is accepted', (sku) => {
    expect(conferirSkuPropostoAmazon(sku)).toBeNull();
  });

  it.each<[string, string, MotivoSkuRecusadoAmazon]>([
    ['empty', '', M.vazio],
    ['41 letters', 'X'.repeat(41), M.longoDemais],
    ['40 characters that are 41 bytes', `${'X'.repeat(39)}ç`, M.longoDemais],
    ['21 letters with an accent', 'ç'.repeat(21), M.longoDemais],
    ['11 emoji', EMOJI.repeat(11), M.longoDemais],
    ['a space first', ' A', M.espacoNaPonta],
    ['a space last', 'A ', M.espacoNaPonta],
    ['only a space', ' ', M.espacoNaPonta],
    ['a tab', '\tA', M.caractereInvalido],
    ['a line break', 'A\n', M.caractereInvalido],
    ['a null character', 'A\u0000B', M.caractereInvalido],
    ['DEL', 'A\u007FB', M.caractereInvalido],
    ['half of a pair', 'A\uD800B', M.caractereInvalido],
    ['a zero-width space', 'A\u200BB', M.caractereInvalido],
    ['a soft hyphen', 'A\u00ADB', M.caractereInvalido],
    ['a byte-order mark first', '\uFEFFA', M.caractereInvalido],
    ['a no-break space, which looks like a space', 'A\u00A0B', M.caractereInvalido],
    ['a line separator', 'A\u2028B', M.caractereInvalido],
    ['a letter that is drawn as nothing', 'A\u3164B', M.caractereInvalido],
    ['a blank Braille pattern', 'A\u2800', M.caractereInvalido],
    ['a format character that Unicode does draw', 'A\uFFF9B', M.caractereInvalido],
    ['a slash', 'A/B', M.semCaminho],
    ['a backslash', 'A\\B', M.semCaminho],
    ['two dots', 'A..B', M.semCaminho],
    ['only a dot', '.', M.semCaminho],
    ['three dots', '...', M.semCaminho],
  ])('%s is refused', (_caso, sku, motivo) => {
    expect(conferirSkuPropostoAmazon(sku)).toBe(motivo);
  });

  it('with two things wrong, the first in the order is the one told', () => {
    expect(conferirSkuPropostoAmazon(` ${'X'.repeat(41)}`)).toBe(M.espacoNaPonta);
    expect(conferirSkuPropostoAmazon(` A\u200B`)).toBe(M.caractereInvalido);
    expect(conferirSkuPropostoAmazon(' /')).toBe(M.espacoNaPonta);
    expect(conferirSkuPropostoAmazon(`/${'X'.repeat(41)}`)).toBe(M.semCaminho);
  });

  it('every reason has a name', () => {
    expect(Object.values(M).sort()).toEqual([...motivoSkuRecusadoAmazonSchema.options].sort());
  });
});

describe('what the person reads', () => {
  it.each<[string, string]>([
    ['', 'Informe o SKU.'],
    [' A', 'Tire o espaço do começo ou do fim do SKU.'],
    ['A/B', 'O SKU não pode ter /, \\ ou .. nem ser só um ponto.'],
    ['ç'.repeat(21), 'Encurte o SKU: 42 de 40 bytes. Letras com acento contam 2.'],
    [
      'ABCD\u200BE',
      'Há um caractere invisível na posição 5 (U+200B). Apague tudo e digite o SKU de novo, sem colar.',
    ],
    [
      // An emoji is two UTF-16 units and one position.
      `${EMOJI}\u00ADA`,
      'Há um caractere invisível na posição 2 (U+00AD). Apague tudo e digite o SKU de novo, sem colar.',
    ],
    [
      'A\uD800',
      'Há um caractere invisível na posição 2 (U+D800). Apague tudo e digite o SKU de novo, sem colar.',
    ],
  ])('case %#', (sku, texto) => {
    const motivo = conferirSkuPropostoAmazon(sku);
    expect(motivo).not.toBeNull();
    expect(textoSkuRecusadoAmazon(sku, motivo as MotivoSkuRecusadoAmazon)).toBe(texto);
  });
});

describe('unique in the family', () => {
  const repetidos = (...skus: (string | null)[]) =>
    Object.fromEntries(
      skusRepetidosNaFamiliaAmazon(skus.map((sku, i) => ({ chave: `m${i}`, sku }))),
    );

  it('names every listing that shares a SKU, in the order given', () => {
    expect(repetidos('A', 'B', 'A', 'A')).toEqual({ A: ['m0', 'm2', 'm3'] });
    expect(repetidos('A', 'B', 'B', 'A')).toEqual({ A: ['m0', 'm3'], B: ['m1', 'm2'] });
  });

  it.each<[string, (string | null)[]]>([
    ['different SKUs', ['A', 'B']],
    ['another case', ['ABC', 'abc']],
    ['a space at the end', ['A', 'A ']],
    ['an accent written in two ways', ['CAF\u00C9', 'CAFE\u0301']],
    ['two listings with no SKU yet', [null, null]],
    ['two empty ones', ['', '']],
  ])('%s are not a repetition', (_caso, skus) => {
    expect(repetidos(...skus)).toEqual({});
  });
});
