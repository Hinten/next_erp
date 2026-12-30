import { describe, expect, it } from 'vitest';
import { textoComoCorrigirAmazon } from './index';
import { REGRA_FICHA_AMAZON as R, type RegraFichaAmazon, regraFichaAmazonSchema } from './regras';
import { validarFichaAmazon } from './validar';

/** Rule, schema and value of attribute `v`, and the sentence the person reads. */
const CASOS: readonly (readonly [RegraFichaAmazon, unknown, unknown, string])[] = [
  [R.type, { type: ['integer', 'null'] }, 'a', 'Preencha com um número inteiro ou nada.'],
  [
    R.type,
    { type: ['string', 'number', 'boolean', 'array', 'object'] },
    null,
    'Preencha com um texto ou um número ou sim ou não.',
  ],
  [
    R.type,
    { type: ['array', 'object'] },
    'a',
    'O valor guardado não cabe neste campo. Apague-o e preencha de novo.',
  ],
  [R.type, {}, NaN, 'Este valor não é válido. Preencha de novo.'],
  [R.enum, { enum: ['a'] }, 'b', 'Escolha um valor da lista.'],
  [R.const, { const: 1.5 }, 2, 'O único valor aceito é 1,5.'],
  [R.const, { const: 'BRL' }, 'x', 'O único valor aceito é «BRL».'],
  [R.const, { const: true }, false, 'O único valor aceito é sim.'],
  [R.const, { const: null }, 1, 'O único valor aceito é vazio.'],
  [R.const, { const: [1] }, 2, 'Este valor não é aceito. Exemplo: EX'],
  [R.required, { required: ['x'] }, {}, 'Preencha «Título».'],
  [
    R.additionalProperties,
    { additionalProperties: false },
    { x: 1 },
    'Este campo não é aceito aqui. Apague o valor.',
  ],
  [R.falseSchema, false, 1, 'Apague «Título»: este campo não é aceito aqui.'],
  [R.minItems, { minItems: 2 }, [1], 'Adicione itens: 1 de no mínimo 2.'],
  [R.maxItems, { maxItems: 1 }, [1, 2], 'Remova itens: 2 de no máximo 1.'],
  [R.maxItems, { maxItems: 0 }, [1], 'Apague «Título»: este campo não é aceito aqui.'],
  [R.uniqueItems, { uniqueItems: true }, [1, 1], 'Há itens repetidos. Deixe só um de cada.'],
  [R.contains, { contains: false }, [1], 'Falta nesta lista um item com o valor exigido.'],
  [R.minLength, { minLength: 3 }, 'a', 'Escreva mais: 1 de no mínimo 3 caracteres.'],
  [R.minLength, { minLength: 1 }, '', 'Preencha «Título».'],
  [R.maxLength, { maxLength: 2 }, 'abc', 'Encurte: 3 de 2 caracteres.'],
  [R.maxLength, { maxLength: 1 }, 'abc', 'Encurte: 3 de 1 caractere.'],
  [R.pattern, { pattern: '^x$' }, 'a', 'Formato não aceito. Exemplo: EX'],
  [
    R.format,
    { format: 'date' },
    'a',
    'Use uma data que existe, no formato ano-mês-dia, como 2026-12-31.',
  ],
  [
    R.format,
    { format: 'date-time' },
    'a',
    'Use data e hora com fuso, como 2026-12-31T10:00:00-03:00.',
  ],
  [
    R.format,
    { format: 'uri' },
    'a',
    'Use um endereço completo, como https://exemplo.com/foto.jpg, sem espaços nem acentos.',
  ],
  [R.minimum, { minimum: 0.5 }, 0, 'Use 0,5 ou mais.'],
  [R.maximum, { maximum: 5 }, 9, 'Use 5 ou menos.'],
  [R.exclusiveMinimum, { exclusiveMinimum: 0 }, 0, 'Use um valor maior que 0.'],
  [R.exclusiveMaximum, { exclusiveMaximum: 5 }, 9, 'Use um valor menor que 5.'],
  [R.multipleOf, { multipleOf: 1 }, 1.5, 'Use um número inteiro.'],
  [R.multipleOf, { multipleOf: 0.1 }, 1.05, 'Use no máximo 1 casa decimal.'],
  [R.multipleOf, { multipleOf: 0.01 }, 1.005, 'Use no máximo 2 casas decimais.'],
  [R.multipleOf, { multipleOf: 0.001 }, 1.0005, 'Use no máximo 3 casas decimais.'],
  [R.multipleOf, { multipleOf: 2.5 }, 1, 'Use um múltiplo de 2,5.'],
  [
    R.anyOf,
    { anyOf: [{ required: ['a'] }, { required: ['b', 'c'] }] },
    {},
    'Preencha um destes: «a» ou «b» e «c».',
  ],
  [R.anyOf, { anyOf: [{ required: ['a'] }, { required: ['a', 'b'] }] }, { b: 1 }, 'Preencha «a».'],
  [R.anyOf, { anyOf: [{ const: 1 }] }, 2, 'Este valor não é aceito. Exemplo: EX'],
  [
    R.oneOf,
    { oneOf: [{ required: ['a'] }, { required: ['b'] }] },
    { a: 1, b: 1 },
    'Preencha só um destes: «a» ou «b».',
  ],
  [R.oneOf, { oneOf: [{ minimum: 5 }, { maximum: 9 }] }, 7, 'Este valor não é aceito. Exemplo: EX'],
  // The way Amazon writes a date.
  [
    R.oneOf,
    { oneOf: [{ format: 'date' }, { format: 'date-time' }] },
    '08/12/2026',
    'Use uma data que existe, no formato ano-mês-dia, como 2026-12-31.',
  ],
  [R.not, { not: { enum: [2] } }, 2, 'Este valor não é aceito. Exemplo: EX'],
  [R.not, { not: { required: ['a'] } }, { a: 1 }, 'Apague «a».'],
  [R.not, { not: { required: ['a', 'b'] } }, { a: 1, b: 1 }, 'Não preencha juntos: «a» e «b».'],
  [
    R.minUniqueItems,
    { minUniqueItems: 2 },
    [1],
    'A Amazon pode pedir mais itens diferentes: 1 de 2.',
  ],
  [
    R.maxUniqueItems,
    { maxUniqueItems: 1 },
    [{}, {}],
    'Há mais de um item para a mesma opção. Deixe só um.',
  ],
  [
    R.maxUniqueItems,
    { maxUniqueItems: 2 },
    [{}, {}, {}],
    'Há 3 itens para a mesma opção. O máximo é 2.',
  ],
  [R.minUtf8ByteLength, { minUtf8ByteLength: 3 }, 'ç', 'Escreva mais: 2 de no mínimo 3 bytes.'],
  [
    R.maxUtf8ByteLength,
    { maxUtf8ByteLength: 4 },
    'açã',
    'Encurte: 5 de 4 bytes. Letras com acento contam 2.',
  ],
  [
    R.enumDeprecated,
    { $lifecycle: { enumDeprecated: ['a'] } },
    'a',
    'A Amazon vai retirar este valor da lista. Escolha outro.',
  ],
];

describe('how to fix each error, in Portuguese', () => {
  it.each(CASOS)('%s %j', (regra, esquema, valor, texto) => {
    const { erros } = validarFichaAmazon({ properties: { v: esquema } }, { v: valor });
    expect(erros.map((erro) => erro.regra)).toEqual([regra]);
    for (const erro of erros) {
      expect(textoComoCorrigirAmazon(erro, 'Título', { exemplo: 'EX' })).toBe(texto);
    }
  });

  it('has a sentence for every rule', () => {
    const comCaso = new Set(CASOS.map(([regra]) => regra));
    expect(regraFichaAmazonSchema.options.filter((regra) => !comCaso.has(regra))).toEqual([]);
  });

  /** Every sentence of the draft `{ x: 1 }`, with no example and labels in capitals. */
  const textos = (esquema: Record<string, unknown>): string[] =>
    validarFichaAmazon(esquema, { x: 1 }).erros.map((erro) =>
      textoComoCorrigirAmazon(erro, '', { tituloDe: (nome) => nome.toUpperCase() }),
    );

  it('an error of the whole draft has its own words, with the labels of the fields', () => {
    expect(textos({ anyOf: [{ required: ['a'] }, { required: ['b'] }] })).toEqual([
      'Preencha um destes: «A» ou «B».',
    ]);
    expect(textos({ not: { required: ['x'] } })).toEqual(['Apague «X».']);
    const x2 = { properties: { x: { const: 2 } } };
    const y2 = { required: ['y'], properties: { x: { const: 2 } } };
    for (const [esquema, campos] of [
      [{ if: { required: ['x'] }, then: false }, '«X»'],
      [{ not: { properties: { x: { const: 1 } } } }, '«X»'],
      [{ if: { required: ['x'] }, then: { oneOf: [x2] } }, '«X»'],
      [{ anyOf: [x2, y2] }, '«X», «Y»'],
      [{ if: { not: { required: ['z'] } }, then: { oneOf: [x2] } }, '«X», «Z»'],
    ] as const) {
      const frase = `Esta combinação de valores não é aceita. Confira: ${campos}.`;
      expect(textos(esquema)).toEqual([frase]);
    }
    expect(textos({ not: {} })).toEqual(['Esta combinação de valores não é aceita.']);
    // No example: the sentence stands alone.
    expect(textos({ properties: { x: { not: {} } } })).toEqual(['Este valor não é aceito.']);
  });

  it('an unknown field was removed by Amazon, unless only a condition refuses it', () => {
    const fechado = { additionalProperties: false };
    expect(textos(fechado)).toEqual(['A Amazon removeu este campo. Ele não será enviado.']);
    expect(textos({ if: { required: ['x'] }, then: fechado })).toEqual([
      'Este campo não é aceito aqui. Apague o valor.',
    ]);
  });

  it('a list made shorter by a condition says why, and what is left when it is short', () => {
    const se = { not: { required: ['y'] } };
    const comLista = (lista: unknown[]): string[] =>
      textos({ if: se, then: { properties: { x: { enum: lista } } } });
    const motivo = 'Este valor não combina com «Y».';
    expect(comLista([2])).toEqual([`${motivo} Escolha 2.`]);
    expect(comLista(['a', 'b'])).toEqual([`${motivo} Escolha um destes: «a», «b».`]);
    expect(comLista([2, 3, 4, 5, 6])).toEqual([`${motivo} Escolha um destes: 2, 3, 4, 5, 6.`]);
    for (const lista of [[2, 3, 4, 5, 6, 7], [{ a: 1 }], [null, 2]]) {
      expect(comLista(lista)).toEqual([`${motivo} Escolha outro.`]);
    }
    const x = { enum: [2] };
    expect(
      textos({ if: { properties: { y: true, z: true } }, then: { properties: { x } } }),
    ).toEqual(['Este valor não combina com «Y» e «Z». Escolha 2.']);
    // A condition inside the attribute: its own name would explain nothing.
    const dentro = { if: { type: 'number' }, then: { enum: [2] } };
    expect(textos({ properties: { x: dentro } })).toEqual([
      'Este valor não combina com o resto deste campo. Escolha 2.',
    ]);
  });
});
