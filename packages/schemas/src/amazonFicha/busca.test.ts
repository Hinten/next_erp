/** The search box: which attributes a text finds. */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  avaliarFichaAmazon,
  buscarNaFichaAmazon,
  desenharFichaAmazon,
  indexarBuscaAmazon,
  projetarFichaAmazon,
} from './index';

const texto = { type: 'string' };
const ESQUEMA = {
  properties: {
    item_weight: {
      title: 'Peso líquido',
      type: 'object',
      properties: {
        value: { type: 'number' },
        unit: {
          ...{ type: 'string', enum: ['g', 'kg'], enumNames: ['Gramas', 'Quilos'] },
          $lifecycle: { enumDeprecated: ['g'] },
        },
      },
    },
    gola: {
      ...{ title: 'Gola', description: 'O formato do pescoço', type: 'array' },
      items: {
        type: 'object',
        properties: {
          estilo: { title: 'Estilo da peça', type: 'string', enum: ['v'], enumNames: ['Em «V»'] },
          detalhe: {
            title: 'Pré-lavado',
            type: 'object',
            properties: { fio: { title: 'Fio', ...texto } },
          },
        },
      },
    },
    medida: {
      ...{ title: 'Medida', type: 'array' },
      items: {
        ...{ title: 'Modelo', type: 'object' },
        properties: { a1: { title: 'Valor', ...texto }, b2: { title: 'Valor', ...texto } },
      },
    },
    lavagem: {
      title: 'Lavagem',
      anyOf: [texto, { type: 'string', enum: ['mao'], enumNames: ['À mão'] }],
    },
  },
};
const projecao = projetarFichaAmazon(ESQUEMA, [], BR);
const indice = indexarBuscaAmazon(projecao);
const valores = { gola: [{ estilo: 'v' }], Antigo_nome: 'secreto' };
const secoes = desenharFichaAmazon({
  ...{ projecao, ficha: { valores, ilegiveis: [] }, calculados: {}, aoVivo: null },
  avaliacao: avaliarFichaAmazon(ESQUEMA, valores),
  comProblema: new Set<string>(),
});
const buscar = (consulta: string) => {
  const achados = buscarNaFichaAmazon(indice, secoes, consulta);
  return achados && [...achados];
};

describe('EQUAL: case, accents, word order and a part of a word', () => {
  it.each([
    ['item_weight', ['item_weight']],
    ['ITEM  weight', ['item_weight']],
    ['weight item', ['item_weight']],
    ['peso liquido', ['item_weight']],
    ['PÊSO', ['item_weight']],
    ['quilo', ['item_weight']],
    // Amazon will retire it, and a stored one still shows its label.
    ['gramas', ['item_weight']],
    ['estilo', ['gola']],
    ['fio', ['gola']],
    ['PRE-LAVADO', ['gola']],
    ['a mao', ['lavagem']],
    // Two words, each in another text of the same attribute.
    ['gola fio', ['gola']],
    // As the page writes them.
    ['Gola (gola) › «Fio»', ['gola']],
    ['Gola›Fio', ['gola']],
    ['Gola, fio', ['gola']],
    ['Medida › item 2 › Valor (b2)', ['medida']],
    ['Medida › outra linha 1', ['medida']],
    ['modelo', ['medida']],
    // Not in the type any more: only its key is known.
    ['antigo', ['Antigo_nome']],
    ['go', ['gola', 'Antigo_nome']],
  ])('%s: %j', (consulta, esperado) => {
    expect(buscar(consulta)).toEqual(esperado);
  });
});

describe('NEAR-MISS: another letter, a hyphen inside a word, or a word of another field', () => {
  it.each([
    ['another letter', 'gole'],
    ['a word with no hyphen', 'prelavado'],
    ['the help text', 'pescoço'],
    ['the value', 'secreto'],
    ['the key of a field inside, which no title shows', 'detalhe'],
    ['a row, typed and not pasted from a title', 'medida item 2'],
    ['a row with no number', 'Medida › item'],
    ['the code of an option that has a label', 'kg'],
    ['two words of two attributes', 'gola lavagem'],
    ['the end of one text and the start of the next', 'golagola'],
  ])('%s', (_caso, consulta) => {
    expect(buscar(consulta)).toEqual([]);
  });

  it('a blank query filters nothing', () => {
    expect(buscar('')).toBeNull();
    expect(buscar('  ')).toBeNull();
    expect(buscar(' › ')).toBeNull();
  });
});
