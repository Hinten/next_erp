/**
 * From a product type schema to a form, one shape at a time. Every schema here is invented. The
 * control is what a person gets; a JSON box is asserted with its reason, beside the shape next to it
 * that does get a control.
 */
import { describe, expect, it } from 'vitest';
import type { GrupoDefinicaoAmazon } from '../definicaoAmazon';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type ControleFichaAmazon,
  MOTIVO_JSON_FICHA_AMAZON as M,
  type MotivoJsonFichaAmazon,
  type NoFichaAmazon,
  type NoGrupoAmazon,
  idDoCampoAmazon,
  noNoCaminhoAmazon,
  projetarFichaAmazon,
} from './index';
import { NOS_MAXIMOS, motivoJsonFichaAmazonSchema } from './projecao';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const loja = { type: 'string', enum: [BR.marketplace_id] };
const idioma = { type: 'string' };

function projetar(esquema: Objeto, grupos: readonly GrupoDefinicaoAmazon[] = []) {
  // Every schema of Amazon has an `$id` at the root. Only one below it starts another document.
  return projetarFichaAmazon({ $id: 'https://exemplo.com/raiz', ...esquema }, grupos, BR);
}

/** The node of one attribute, `x`. `resto` goes to the root (`$defs`, `required`...). */
function no(x: unknown, resto: Objeto = {}): NoFichaAmazon {
  const achado = projetar({ ...resto, properties: { x } }).atributos.get('x');
  if (!achado) throw new Error('no node');
  return achado;
}

/** The usual attribute: a list whose items are objects. */
function atributo(properties: Objeto, resto: Objeto = {}): Objeto {
  return { type: 'array', items: { type: 'object', properties }, ...resto };
}

function lista(alvo: NoFichaAmazon) {
  if (alvo.tipo !== 'lista') throw new Error(`a ${alvo.tipo}, not a list`);
  return alvo;
}

function grupo(alvo: NoFichaAmazon): NoGrupoAmazon {
  const dentro = alvo.tipo === 'lista' ? alvo.item : alvo;
  if (dentro.tipo !== 'grupo') throw new Error(`a ${dentro.tipo}, not a group`);
  return dentro;
}

function controle(alvo: NoFichaAmazon | null | undefined): ControleFichaAmazon | null {
  return alvo?.tipo === 'folha' || alvo?.tipo === 'grupo' ? alvo.controle : null;
}

const caixa = (motivo: MotivoJsonFichaAmazon) => ({ tipo: 'json', motivo });

/** The control of every field of a group, by key. */
function controles(alvo: NoFichaAmazon): Record<string, unknown> {
  return Object.fromEntries(grupo(alvo).campos.map((campo) => [campo.chave, controle(campo)]));
}

describe('one shape, one control', () => {
  it.each<[string, Objeto, unknown]>([
    [
      'a text',
      { ...texto, maxLength: 9, maxUtf8ByteLength: 12 },
      { tipo: 'texto', formato: null, maxCaracteres: 9, maxBytes: 12 },
    ],
    [
      'a text with a format that has no control',
      { ...texto, format: 'uri' },
      { tipo: 'texto', formato: 'uri', maxCaracteres: null, maxBytes: null },
    ],
    ['a date', { ...texto, format: 'date' }, { tipo: 'data' }],
    [
      'a date, or a date and a time',
      { ...texto, oneOf: [{ format: 'date' }, { format: 'date-time' }] },
      { tipo: 'data' },
    ],
    [
      'only a date and a time',
      { ...texto, anyOf: [{ format: 'date-time' }] },
      { tipo: 'texto', formato: 'date-time', maxCaracteres: null, maxBytes: null },
    ],
    [
      'a closed list',
      { ...texto, enum: ['a', 'b'], enumNames: ['Á', 'B'] },
      { tipo: 'lista', opcoes: { valores: ['a', 'b'], rotulos: ['Á', 'B'], antigos: [] } },
    ],
    ...[['Á'], ['Á', 'B', 'C'], [1, 2], {}].map((enumNames): [string, Objeto, unknown] => [
      `a closed list with labels that do not fit: ${JSON.stringify(enumNames)}`,
      { ...texto, enum: ['a', 'b'], enumNames },
      { tipo: 'lista', opcoes: { valores: ['a', 'b'], rotulos: null, antigos: [] } },
    ]),
    [
      'a closed list beside a choice',
      { ...texto, enum: ['a', 'b'], anyOf: [{ maxLength: 1 }, { minLength: 9 }] },
      { tipo: 'lista', opcoes: { valores: ['a', 'b'], rotulos: null, antigos: [] } },
    ],
    [
      'an empty `enum`, which nobody applies',
      { ...texto, enum: [] },
      { tipo: 'texto', formato: null, maxCaracteres: null, maxBytes: null },
    ],
    [
      'one fixed value: still for the person to choose',
      { const: 'a' },
      { tipo: 'lista', opcoes: { valores: ['a'], rotulos: null, antigos: [] } },
    ],
    [
      'a list with free text; the limits are outside it',
      { maxLength: 5, anyOf: [texto, { ...texto, enum: ['a'], enumNames: ['Á'] }] },
      {
        tipo: 'texto-com-sugestoes',
        opcoes: { valores: ['a'], rotulos: ['Á'], antigos: [] },
        maxCaracteres: 5,
        maxBytes: null,
      },
    ],
    [
      'a list with free text; the limit is of the free text, and the options are longer',
      {
        $lifecycle: { enumDeprecated: ['azul-claro'] },
        maxUtf8ByteLength: 40,
        anyOf: [
          { ...texto, enum: ['azul-claro', 'azul-escuro'], maxLength: 30 },
          { ...texto, maxLength: 5 },
        ],
      },
      {
        tipo: 'texto-com-sugestoes',
        opcoes: { valores: ['azul-claro', 'azul-escuro'], rotulos: null, antigos: ['azul-claro'] },
        maxCaracteres: 5,
        maxBytes: 40,
      },
    ],
    ['yes or no', { type: 'boolean' }, { tipo: 'sim-nao' }],
    ['yes or no, even with one value left', { type: 'boolean', enum: [true] }, { tipo: 'sim-nao' }],
    [
      'yes or no, even with a choice',
      { type: 'boolean', anyOf: [{ enum: [true] }, { enum: [false] }] },
      { tipo: 'sim-nao' },
    ],
    [
      'a number',
      { type: 'number', minimum: 0, maximum: 9.5, multipleOf: 0.5 },
      { tipo: 'numero', inteiro: false, minimo: 0, maximo: 9.5, passo: 0.5 },
    ],
    [
      'an integer',
      { type: 'integer' },
      { tipo: 'numero', inteiro: true, minimo: null, maximo: null, passo: null },
    ],
    [
      'a type list with one type',
      { type: ['integer'] },
      { tipo: 'numero', inteiro: true, minimo: null, maximo: null, passo: null },
    ],
    [
      'a number OR an integer: 1.5 passes. A step of 0 and an exclusive limit are not shown',
      { type: ['number', 'integer'], multipleOf: 0, exclusiveMinimum: 0 },
      { tipo: 'numero', inteiro: false, minimo: null, maximo: null, passo: null },
    ],
  ])('%s', (_caso, x, esperado) => {
    expect(controle(no(x))).toEqual(esperado);
  });

  it.each<[string, unknown, MotivoJsonFichaAmazon]>([
    ['two types', { type: ['string', 'number'] }, M.variosTipos],
    ['two types, in two branches', { anyOf: [texto, { type: 'number' }] }, M.variosTipos],
    ['nothing said', {}, M.semTipo],
    ['a type nobody knows', { type: 'texto' }, M.semTipo],
    ['a schema that is true', true, M.semTipo],
    ['a schema that is false', false, M.semTipo],
    ['a remote reference', { $ref: 'https://exemplo.com/x.json' }, M.referencia],
    ['a reference to nothing', { type: 'string', $ref: '#/$defs/nada' }, M.referencia],
    ['another document', { $id: 'https://exemplo.com/y', ...texto }, M.referencia],
    ['a reference to itself', { $ref: '#/properties/x' }, M.ciclo],
    ['a list with no items', { type: 'array' }, M.itens],
    ['a list with one schema per item', { type: 'array', items: [texto] }, M.itens],
    ['an object with no field', { type: 'object' }, M.semPropriedades],
    [
      'an object with only what the ERP fills in',
      { type: 'object', properties: { marketplace_id: loja } },
      M.semPropriedades,
    ],
    ['two closed lists', { ...texto, anyOf: [{ enum: ['a'] }, { enum: ['b'] }] }, M.alternativas],
    [
      'a list with free text that is a oneOf: a value of the list passes twice',
      { ...texto, oneOf: [{}, { enum: ['a'] }] },
      M.alternativas,
    ],
    ['an open list of numbers', { type: 'number', anyOf: [{}, { enum: [1] }] }, M.alternativas],
    ['a list alone in a choice', { ...texto, anyOf: [{ enum: ['a'] }] }, M.alternativas],
    ['a list beside two texts', { ...texto, anyOf: [{}, {}, { enum: ['a'] }] }, M.alternativas],
    [
      'a list beside a text with a format',
      { ...texto, anyOf: [{ format: 'uri' }, { enum: ['a'] }] },
      M.alternativas,
    ],
    [
      'a list beside another choice',
      { ...texto, anyOf: [{ anyOf: [{}, { enum: ['b'] }] }, { enum: ['a'] }] },
      M.alternativas,
    ],
    [
      'a list beside what cannot be read',
      { ...texto, anyOf: [{ $ref: '#/$defs/nada' }, { enum: ['a'] }] },
      M.referencia,
    ],
    [
      'a date or another format',
      { ...texto, anyOf: [{ format: 'date' }, { format: 'uri' }] },
      M.alternativas,
    ],
    ['a date or any text', { ...texto, anyOf: [{ format: 'date' }, {}] }, M.alternativas],
    [
      'a date from a list, or any date and time',
      { ...texto, anyOf: [{ format: 'date', enum: ['2026-01-01'] }, { format: 'date-time' }] },
      M.alternativas,
    ],
    [
      'a list with two shapes',
      { type: 'array', items: texto, anyOf: [{ maxItems: 1 }, { minItems: 3 }] },
      M.alternativas,
    ],
    [
      'two choices at once',
      { ...texto, anyOf: [{}, { enum: ['a'] }], oneOf: [{ maxLength: 1 }, { minLength: 3 }] },
      M.alternativas,
    ],
    [
      'an object with two shapes',
      { type: 'object', properties: { a: texto }, oneOf: [{ properties: { a: {} } }, {}] },
      M.alternativas,
    ],
  ])('%s: a JSON box, with the reason', (_caso, x, motivo) => {
    expect(controle(no(x))).toEqual(caixa(motivo));
  });

  it('an `anyOf` that only asks for keys is a rule, not a shape', () => {
    const ramos = [
      { required: ['a'] },
      { required: ['b'], title: 'B' },
      { required: ['b'], type: 'object', palavraNova: 1 },
    ];
    const x = { type: 'object', properties: { a: texto, b: texto }, anyOf: ramos };
    expect(grupo(no(x)).campos.map(({ chave }) => chave)).toEqual(['a', 'b']);
    // One key more in one branch, and it says what the object is.
    const outra = { ...x, anyOf: [...ramos, { required: ['a'], maxProperties: 1 }] };
    expect(controle(no(outra))).toEqual(caixa(M.alternativas));
  });

  it.each<[string, Objeto, string]>([
    ['fields', { properties: { a: texto } }, 'grupo'],
    ['items', { items: texto }, 'lista'],
    ['texts to choose from', { anyOf: [texto, { enum: ['a'] }] }, 'texto-com-sugestoes'],
  ])('with no `type`, the %s say what it is', (_caso, x, esperado) => {
    const achado = no(x);
    expect(achado.tipo === 'folha' ? achado.controle.tipo : achado.tipo).toBe(esperado);
  });

  it.each<[string, Objeto]>([
    ['allOf', { allOf: {} }],
    ['anyOf', { anyOf: 'a' }],
    ['properties', { properties: 'ab' }],
    ['required', { required: 'x' }],
    ['if', { if: 3, then: 4, else: null }],
    ['$defs', { $defs: 1 }],
    ['selectors', { selectors: 1, maxUniqueItems: 'a' }],
    ['enumDeprecated', { enumDeprecated: 7, $lifecycle: { enumDeprecated: 7 } }],
  ])('a malformed `%s` says nothing: the control stays', (_palavra, torto) => {
    const lista = { ...texto, enum: ['a'] };
    expect(no({ ...lista, ...torto })).toEqual(no(lista));
    expect([...projetar({ properties: { x: texto }, ...torto }).atributos.keys()]).toEqual(
      'properties' in torto ? [] : ['x'],
    );
  });

  it('every reason has a name', () => {
    expect(Object.values(M).sort()).toEqual([...motivoJsonFichaAmazonSchema.options].sort());
  });
});

describe('objects and lists', () => {
  it('a number and its unit are one control; a text and its unit are two', () => {
    const unit = { ...texto, enum: ['g', 'kg'], enumNames: ['gramas', 'quilos'] };
    const value = { type: 'number', minimum: 0, maximum: 9 };
    const peso = grupo(no(atributo({ value, unit, marketplace_id: loja })));
    expect(peso.controle).toEqual({
      tipo: 'numero-unidade',
      numero: { inteiro: false, minimo: 0, maximo: 9, passo: null },
      unidades: { valores: ['g', 'kg'], rotulos: ['gramas', 'quilos'], antigos: [] },
    });
    expect(grupo(no(atributo({ value: texto, unit }))).controle).toBeNull();
    // One more field, or a unit that takes any text: each field has its own control.
    const maisUm = atributo({ value: { type: 'number' }, unit, tipo: texto });
    expect(grupo(no(maisUm)).controle).toBeNull();
    for (const livre of [texto, { ...texto, anyOf: [{}, { enum: ['g'] }] }]) {
      expect(grupo(no(atributo({ value, unit: livre }))).controle).toBeNull();
    }
  });

  it('what Amazon says of the number or of the unit holds for their one control', () => {
    const peso = (noNumero: Objeto, naUnidade: Objeto, noTodo: Objeto = {}, tipo = 'number') => {
      const value = { type: tipo, ...noNumero };
      const unit = { ...texto, enum: ['g', 'kg'], ...naUnidade };
      const x = grupo(no({ type: 'object', properties: { value, unit }, ...noTodo }));
      return [x.travaDepoisDeCriado, x.oculto, x.ajuda, x.exemplos];
    };
    const preso = { editable: false };
    const some = { hidden: true };
    expect(peso({}, {})).toEqual([false, false, null, []]);
    // One locked part locks both; one part in sight keeps both in sight.
    expect(peso(preso, {})).toEqual([true, false, null, []]);
    expect(peso({}, preso)).toEqual([true, false, null, []]);
    expect(peso(some, {})).toEqual([false, false, null, []]);
    expect(peso(some, some)).toEqual([false, true, null, []]);
    expect(peso({}, {}, { ...preso, ...some })).toEqual([true, true, null, []]);
    // The nearest text: of the whole, then of the number, then of the unit.
    const doNumero = { description: 'número', examples: [12] };
    const daUnidade = { description: 'unidade', examples: ['g'] };
    expect(peso(doNumero, daUnidade)).toEqual([false, false, 'número', ['12']]);
    expect(peso({}, daUnidade)).toEqual([false, false, 'unidade', ['g']]);
    expect(peso(doNumero, {}, { description: 'todo' })).toEqual([false, false, 'todo', ['12']]);
    // Two controls: each part says its own.
    const separados = { ...preso, ...some, ...doNumero };
    expect(peso(separados, separados, {}, 'string')).toEqual([false, false, null, []]);
  });

  it('a nested object is a group; each part keeps its own control', () => {
    const lado = {
      type: 'object',
      properties: { value: { type: 'number' }, unit: { ...texto, enum: ['cm'] } },
    };
    const x = no(atributo({ largura: { ...lado, title: 'Largura' }, altura: lado }));
    expect(controles(x)).toMatchObject({
      largura: { tipo: 'numero-unidade' },
      altura: { tipo: 'numero-unidade' },
    });
    expect(grupo(x).campos.map(({ titulo }) => titulo)).toEqual(['Largura', 'altura']);
  });

  it('a list inside an item, and a list of plain texts', () => {
    const x = no(atributo({ telas: atributo({ value: texto, language_tag: idioma }), cor: texto }));
    const [telas] = grupo(x).campos;
    expect(telas && grupo(telas).automaticos).toEqual([['language_tag', 'pt_BR']]);
    // The item of a required list is not itself required: `chave` and the mark are of the list.
    const nomes = no({ type: 'array', items: texto, title: 'Nomes' }, { required: ['x'] });
    expect(nomes).toMatchObject({ chave: 'x', exigidoPeloPai: true });
    expect(lista(nomes).item).toMatchObject({
      chave: null,
      titulo: 'Nomes',
      exigidoPeloPai: false,
      controle: { tipo: 'texto' },
    });
  });

  it('only the part with the problem is a JSON box, and it keeps its title', () => {
    const errado = { $ref: '#/$defs/nada', title: 'Errado' };
    const x = no(atributo({ certo: texto, errado }));
    expect(controles(x)).toMatchObject({ certo: { tipo: 'texto' }, errado: caixa(M.referencia) });
    expect(grupo(x).campos.map(({ titulo }) => titulo)).toEqual(['certo', 'Errado']);
  });

  it('a loop is cut where it closes, and the fields around it stay', () => {
    const peca = { type: 'object', properties: { nome: texto, dentro: { $ref: '#/$defs/peca' } } };
    const x = no({ $ref: '#/$defs/peca' }, { $defs: { peca } });
    expect(controles(x)).toMatchObject({ nome: { tipo: 'texto' }, dentro: caixa(M.ciclo) });
    const listaSemFim = { type: 'array', items: { $ref: '#/$defs/lista' } };
    const y = no({ $ref: '#/$defs/lista' }, { $defs: { lista: listaSemFim } });
    expect(controle(lista(y).item)).toEqual(caixa(M.ciclo));
  });

  it('a CONDITION that leads back still asks for its names', () => {
    const dentro = {
      type: 'object',
      properties: { nome: texto },
      if: { required: ['nome'] },
      then: { $ref: '#/$defs/peca' },
    };
    const peca = { type: 'object', properties: { dentro }, required: ['codigo'] };
    const x = grupo(no({ $ref: '#/$defs/peca' }, { $defs: { peca } }));
    const [campo] = x.campos;
    expect(campo && controles(campo)).toMatchObject({
      nome: { tipo: 'texto' },
      codigo: caixa(M.semEsquema),
    });
  });

  it('one definition used by an object and by its field is not a loop', () => {
    const comum = { type: 'object', properties: { nome: texto } };
    const x = { $ref: '#/$defs/comum', properties: { dentro: { $ref: '#/$defs/comum' } } };
    const { campos } = grupo(no(x, { $defs: { comum } }));
    expect(campos.map(({ chave, tipo }) => [chave, tipo])).toEqual([
      ['dentro', 'grupo'],
      ['nome', 'folha'],
    ]);
    const duasVezes = { allOf: [{ $ref: '#/$defs/comum' }, { $ref: '#/$defs/comum' }] };
    expect(grupo(no(duasVezes, { $defs: { comum } })).campos).toHaveLength(1);
  });

  it('the fifth object inside an object is a JSON box; the fourth is drawn', () => {
    const aninhar = (vezes: number): Objeto =>
      vezes === 0 ? texto : { type: 'object', properties: { p: aninhar(vezes - 1) } };
    const passos = (vezes: number): string[] => ['x', ...Array.from({ length: vezes }, () => 'p')];
    const quatro = projetar({ properties: { x: aninhar(4) } });
    expect(controle(noNoCaminhoAmazon(quatro, passos(4)))).toMatchObject({ tipo: 'texto' });
    const cinco = projetar({ properties: { x: aninhar(5) } });
    expect(controle(noNoCaminhoAmazon(cinco, passos(4)))).toEqual(caixa(M.profundo));

    // The usual shape has a list around each object. Lists do not count.
    const emLista = (vezes: number): Objeto =>
      vezes === 0 ? texto : atributo({ p: emLista(vezes - 1) });
    const comItem = (vezes: number) => ['x', ...Array.from({ length: vezes }, () => [0, 'p'])];
    const quatroListas = projetar({ properties: { x: emLista(4) } });
    expect(controle(noNoCaminhoAmazon(quatroListas, comItem(4).flat()))).toMatchObject({
      tipo: 'texto',
    });
    const cincoListas = projetar({ properties: { x: emLista(5) } });
    expect(controle(noNoCaminhoAmazon(cincoListas, [...comItem(4).flat(), 0]))).toEqual(
      caixa(M.profundo),
    );
  });

  it('lists inside lists end too, at the depth where the validator stops', () => {
    const emListas = (vezes: number, dentro: unknown): unknown =>
      Array.from({ length: vezes }).reduce((items) => ({ type: 'array', items }), dentro);
    const fundo = (alvo: NoFichaAmazon): NoFichaAmazon =>
      alvo.tipo === 'lista' ? fundo(alvo.item) : alvo;
    expect(controle(fundo(no(emListas(90, texto))))).toMatchObject({ tipo: 'texto' });
    expect(controle(fundo(no(emListas(10_000, texto))))).toEqual(caixa(M.profundo));
  });

  it('one schema that doubles on the SAME value is read once', () => {
    const $defs: Objeto = { d40: texto };
    for (let i = 0; i < 40; i += 1) {
      const proximo = { $ref: `#/$defs/d${i + 1}` };
      $defs[`d${i}`] = { allOf: [proximo, proximo] };
    }
    expect(controle(no({ $ref: '#/$defs/d0' }, { $defs }))).toMatchObject({ tipo: 'texto' });
  });

  it('a schema that is too large is cut, and every attribute is still there', () => {
    const $defs: Objeto = { d3: texto };
    for (const i of [2, 1, 0]) {
      const campos = Array.from({ length: 40 }, (_, n) => [`c${n}`, { $ref: `#/$defs/d${i + 1}` }]);
      $defs[`d${i}`] = { type: 'object', properties: Object.fromEntries(campos) };
    }
    const { atributos, secoes } = projetar({
      $defs,
      properties: { antes: texto, grande: { $ref: '#/$defs/d0' }, depois: texto },
    });
    expect(controle(atributos.get('antes'))).toMatchObject({ tipo: 'texto' });
    expect(controle(atributos.get('depois'))).toEqual(caixa(M.limite));
    expect(secoes.flatMap((secao) => secao.atributos)).toEqual(['antes', 'grande', 'depois']);
    const contar = (alvo: NoFichaAmazon): number =>
      alvo.tipo === 'grupo' ? alvo.campos.reduce((s, c) => s + contar(c), 1) : 1;
    const total = [...atributos.values()].reduce((s, alvo) => s + contar(alvo), 0);
    // The last object entered still lists its own fields.
    expect(total).toBeLessThan(NOS_MAXIMOS + 200);
    expect(total).toBeGreaterThanOrEqual(NOS_MAXIMOS);
    // A name with no schema costs the same as one that has it.
    $defs.d3 = { type: 'object', required: Array.from({ length: 300 }, (_, n) => `r${n}`) };
    const soNomes = projetar({ $defs, properties: { grande: { $ref: '#/$defs/d0' } } });
    const grande = soNomes.atributos.get('grande');
    expect(grande && contar(grande)).toBeLessThan(NOS_MAXIMOS + 500);
  });

  it('a schema with some thousand attributes is not too large', () => {
    const nomes = Array.from({ length: 5000 }, (_, n) => [`a${n}`, atributo({ value: texto })]);
    const { atributos } = projetar({ properties: Object.fromEntries(nomes) });
    const ultimo = atributos.get('a4999');
    expect(ultimo && controles(ultimo)).toMatchObject({ value: { tipo: 'texto' } });
  });
});

describe('several schemas for one value', () => {
  it('a text comes from the nearest schema that has one', () => {
    const $defs = { base: { ...texto, title: 'Da base', description: 'Ajuda da base' } };
    const proprio = no({ $ref: '#/$defs/base', title: 'Próprio' }, { $defs });
    expect(proprio).toMatchObject({ titulo: 'Próprio', ajuda: 'Ajuda da base' });
    expect(no({ $ref: '#/$defs/base' }, { $defs })).toMatchObject({ titulo: 'Da base' });
    // The `allOf` part is one step away, the target of its `$ref` two.
    const dois = { allOf: [{ $ref: '#/$defs/base' }, { title: 'Da parte' }] };
    expect(no(dois, { $defs })).toMatchObject({ titulo: 'Da parte' });
  });

  it('what only the shared definition says holds too', () => {
    const base = { ...texto, format: 'date', hidden: true, examples: ['2026-01-31'] };
    const x = no({ $ref: '#/$defs/base', title: 'Dia' }, { $defs: { base } });
    expect(x).toMatchObject({
      oculto: true,
      exemplos: ['2026-01-31'],
      controle: { tipo: 'data' },
    });
  });

  it('the strictest limit applies', () => {
    const x = {
      ...texto,
      maxLength: 10,
      maxUtf8ByteLength: 10,
      allOf: [{ maxLength: 5, maxUtf8ByteLength: 6 }, { maxLength: 7 }],
    };
    expect(controle(no(x))).toMatchObject({ maxCaracteres: 5, maxBytes: 6 });
    const passo = {
      type: 'number',
      multipleOf: 0.5,
      allOf: [{ multipleOf: 5 }, { multipleOf: 1 }],
    };
    expect(controle(no(passo))).toMatchObject({ passo: 5 });
    const n = { type: 'number', minimum: 1, maximum: 9, allOf: [{ minimum: 3, maximum: 20 }] };
    expect(controle(no(n))).toMatchObject({ minimo: 3, maximo: 9 });
    expect(controle(no({ type: 'number', allOf: [{ type: 'integer' }] }))).toMatchObject({
      inteiro: true,
    });
  });

  it('a list keeps only what every schema accepts, each value with its label', () => {
    const x = {
      ...texto,
      enum: ['a', 'b', 'c'],
      enumNames: ['Á', 'B', 'Cê'],
      allOf: [{ enum: ['c', 'a', 'z'] }],
    };
    const doisRotulos = { valores: ['a', 'c'], rotulos: ['Á', 'Cê'], antigos: [] };
    expect(controle(no(x))).toEqual({ tipo: 'lista', opcoes: doisRotulos });
    const fixo = { enum: [1, 2], enumNames: ['um', 'dois'], const: 2 };
    expect(controle(no(fixo))).toMatchObject({ opcoes: { valores: [2], rotulos: ['dois'] } });
    // The number and the text are two values.
    const doisUns = { enum: [1, '1'], allOf: [{ enum: ['1'] }] };
    expect(controle(no(doisUns))).toMatchObject({ opcoes: { valores: ['1'] } });
  });

  it('the labels may come from another schema than the values', () => {
    const cor = { ...texto, enum: ['a', 'b', 'c'], enumNames: ['Á', 'B', 'Cê'] };
    const $defs = { cor };
    const rotulos = (resto: Objeto) => controle(no({ $ref: '#/$defs/cor', ...resto }, { $defs }));
    expect(rotulos({ enum: ['c', 'a'] })).toMatchObject({
      opcoes: { valores: ['c', 'a'], rotulos: ['Cê', 'Á'] },
    });
    expect(rotulos({ const: 'b' })).toMatchObject({ opcoes: { valores: ['b'], rotulos: ['B'] } });
    // The nearest schema that has labels decides.
    expect(rotulos({ enum: ['a'], enumNames: ['Outro'] })).toMatchObject({
      opcoes: { valores: ['a'], rotulos: ['Outro'] },
    });
  });

  it('old options are read in both places Amazon puts them', () => {
    const x = {
      ...texto,
      enum: ['a', 'b', 'c'],
      enumDeprecated: ['a'],
      allOf: [{ $lifecycle: { enumDeprecated: ['b'] } }],
    };
    expect(controle(no(x))).toMatchObject({ opcoes: { antigos: ['a', 'b'] } });
    const nosDois = {
      ...texto,
      enum: ['a', 'b', 'c'],
      enumDeprecated: ['a'],
      $lifecycle: { enumDeprecated: ['b'] },
    };
    expect(controle(no(nosDois))).toMatchObject({ opcoes: { antigos: ['a', 'b'] } });
  });

  it('nothing else is drawn from a `then`, which may not apply', () => {
    const x = atributo({ a: texto, b: texto }, { maxItems: 5, maxUniqueItems: 5 });
    const comSeletor = { ...x, selectors: ['marketplace_id'], title: 'Meu' };
    const then = {
      title: 'Outro',
      description: 'Outra',
      type: 'number',
      hidden: true,
      editable: false,
      maxItems: 1,
      maxUniqueItems: 1,
      selectors: ['marketplace_id'],
      oneOf: [{ minItems: 1 }, { minItems: 2 }],
      items: { type: 'string', additionalProperties: false, maxLength: 1 },
      $ref: 'https://exemplo.com/x.json',
    };
    expect(no({ ...comSeletor, if: {}, then })).toEqual(no(comSeletor));
  });

  it('fields and required names are the union', () => {
    const x = {
      type: 'object',
      properties: { a: texto, b: { title: 'Bê' } },
      required: ['a'],
      allOf: [{ properties: { b: texto, c: texto }, required: ['c'] }],
    };
    const { campos } = grupo(no(x));
    expect(campos.map(({ chave, exigidoPeloPai }) => [chave, exigidoPeloPai])).toEqual([
      ['a', true],
      ['b', false],
      ['c', true],
    ]);
    expect(campos[1]).toMatchObject({ titulo: 'Bê', controle: { tipo: 'texto' } });
  });

  it('a reference with an escaped pointer is followed', () => {
    const $defs = { 'a/b%': { ...texto, title: 'Certo' } };
    expect(no({ $ref: '#/$defs/a~1b%25' }, { $defs })).toMatchObject({ titulo: 'Certo' });
  });

  it('an attribute declared in a part of the root is an attribute', () => {
    const { atributos } = projetar({ allOf: [{ properties: { frase: texto } }] });
    expect(controle(atributos.get('frase'))).toMatchObject({ tipo: 'texto' });
  });
});

describe('labels, hidden and locked', () => {
  it('a value with no title takes the title of what holds it', () => {
    const x = no(atributo({ value: texto, tipo: texto }, { title: 'Frase' }));
    expect(grupo(x).campos.map(({ titulo }) => titulo)).toEqual(['Frase', 'tipo']);
    expect(grupo(no(atributo({ value: { ...texto, title: 'Texto' } }))).campos[0]).toMatchObject({
      titulo: 'Texto',
    });
    expect(no(texto).titulo).toBe('x');
    expect(projetar({ properties: { value: texto } }).atributos.get('value')?.titulo).toBe('value');
  });

  it('an information keyword of the wrong type counts as absent', () => {
    const x = {
      ...texto,
      title: 3,
      description: ['a'],
      hidden: 'yes',
      examples: 'a',
    };
    expect(no(x)).toMatchObject({ titulo: 'x', ajuda: null, oculto: false, exemplos: [] });
    expect(no({ ...texto, title: ' ' }).titulo).toBe('x');
    expect(no({ ...texto, examples: ['a', 2, null, {}] }).exemplos).toEqual(['a', '2']);
  });

  it('hidden and locked hold for everything inside', () => {
    const { campos, oculto } = grupo(no(atributo({ a: texto }, { hidden: true, editable: false })));
    expect(oculto).toBe(true);
    expect(campos[0]).toMatchObject({ oculto: true, travaDepoisDeCriado: true });
    const soUm = grupo(no(atributo({ a: { ...texto, hidden: true, editable: false }, b: texto })));
    expect(soUm.campos.map((c) => [c.oculto, c.travaDepoisDeCriado])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  it('one `editable: false` locks; for `hidden` the nearest schema decides', () => {
    const $defs = { base: { ...texto, editable: false, hidden: true } };
    const x = no({ $ref: '#/$defs/base', editable: true, hidden: false }, { $defs });
    expect(x).toMatchObject({ travaDepoisDeCriado: true, oculto: false });
  });
});

describe('the selectors the ERP fills in', () => {
  it('a declared selector that accepts our value is not a field', () => {
    const aberta = { ...texto, anyOf: [{}, { enum: ['en_US'] }] };
    const x = no(atributo({ value: texto, marketplace_id: loja, language_tag: aberta }));
    expect(grupo(x).campos.map(({ chave }) => chave)).toEqual(['value']);
    expect(grupo(x).automaticos).toEqual([
      ['marketplace_id', BR.marketplace_id],
      ['language_tag', 'pt_BR'],
    ]);
    const preco = { value: { type: 'number' }, currency: { ...texto, enum: ['USD', 'BRL'] } };
    expect(controles(no(atributo(preco)))).toMatchObject({ value: { tipo: 'numero' } });
    expect(grupo(no(atributo(preco))).automaticos).toEqual([['currency', 'BRL']]);
    // Not declared, not filled in: Amazon would refuse the key.
    expect(grupo(no(atributo({ value: texto }))).automaticos).toEqual([]);
  });

  it.each<[string, Objeto]>([
    ['its list does not have our value', { language_tag: { ...texto, enum: ['en_US'] } }],
    ['it is not a text', { currency: { type: 'object', properties: { a: texto } } }],
    ['its schema cannot be read', { marketplace_id: { $ref: '#/$defs/nada' } }],
    ['it is another selector', { audience: texto }],
    ['it is named like a built-in', { constructor: texto }],
  ])('%s: a field like any other', (_caso, campo) => {
    const x = grupo(no(atributo({ value: texto, ...campo })));
    expect(x.campos.map(({ chave }) => chave)).toEqual(['value', ...Object.keys(campo)]);
    expect(x.automaticos).toEqual([]);
  });

  it('an ATTRIBUTE with the name of a selector is an attribute', () => {
    const { atributos } = projetar({ properties: { currency: texto } });
    expect(controle(atributos.get('currency'))).toMatchObject({ tipo: 'texto' });
  });
});

describe('how many rows a list takes', () => {
  const item = { value: texto, tipo: texto, marketplace_id: loja, language_tag: idioma };
  const maxNossos = (selectors: unknown, properties: Objeto = item, maxUniqueItems: unknown = 2) =>
    lista(no(atributo(properties, { selectors, maxUniqueItems }))).maxNossos;

  it('counts our rows when the ERP fills in every selector', () => {
    expect(maxNossos(['marketplace_id', 'language_tag'])).toBe(2);
    expect(maxNossos(['marketplace_id', 'language_tag'], item, 1)).toBe(1);
    // A selector the item does not declare can never tell two rows apart.
    expect(maxNossos(['marketplace_id', 'language_tag'], { value: texto })).toBe(2);
    const duasPartes = atributo(item, { selectors: ['marketplace_id'], maxUniqueItems: 5 });
    const outra = { selectors: ['language_tag'], maxUniqueItems: 2 };
    expect(lista(no({ ...duasPartes, allOf: [outra] })).maxNossos).toBe(2);
  });

  it.each<[string, unknown, unknown]>([
    ['a selector is a field', ['marketplace_id', 'tipo'], 2],
    ['there is no selector', [], 2],
    ['the only selector has a blank name', [' '], 2],
    ['the selectors are not a list of names', 'marketplace_id', 2],
    ['the number is not a count', ['marketplace_id'], -1],
  ])('says nothing of our rows when %s', (_caso, selectors, maximo) => {
    expect(maxNossos(selectors, item, maximo)).toBeNull();
  });

  it('the selectors and the number must be in the same schema, as in the check', () => {
    const x = atributo(item, { selectors: ['marketplace_id'], allOf: [{ maxUniqueItems: 2 }] });
    expect(lista(no(x)).maxNossos).toBeNull();
  });

  it('a list of plain values has no combination to count', () => {
    const x = { type: 'array', items: texto, selectors: ['marketplace_id'], maxUniqueItems: 1 };
    expect(lista(no(x)).maxNossos).toBeNull();
    expect(lista(no({ ...x, maxItems: 4, allOf: [{ maxItems: 3 }] })).maxItens).toBe(3);
  });
});

describe('a name some `required` asks for, with no schema of its own', () => {
  const pede = { required: ['sumido'] };
  it.each<[string, Objeto, boolean]>([
    ['always', pede, true],
    ['in a part of the root', { allOf: [pede] }, true],
    ['in a definition the root refers to', { $ref: '#/$defs/pede' }, true],
    ['by a condition', { if: { required: ['x'] }, then: pede }, false],
    ['when a condition fails', { allOf: [{ if: {}, else: pede }] }, false],
    ['as one of two', { anyOf: [{ required: ['x'] }, pede] }, false],
    ['as the only one of two', { oneOf: [{ required: ['x'] }, pede] }, false],
    ['in a part of a condition', { if: {}, then: { allOf: [pede] } }, false],
    ['in a definition of a condition', { if: {}, then: { $ref: '#/$defs/pede' } }, false],
    ['by a condition in a condition', { if: {}, else: { if: {}, then: pede } }, false],
    ['as one of two, in a condition', { if: {}, then: { anyOf: [pede, {}] } }, false],
  ])('asked for %s: it has a node, a JSON box', (_caso, regra, sempre) => {
    const { atributos, secoes } = projetar({ $defs: { pede }, properties: { x: texto }, ...regra });
    expect([...atributos.keys()]).toEqual(['x', 'sumido']);
    expect(atributos.get('sumido')).toMatchObject({
      titulo: 'sumido',
      controle: caixa(M.semEsquema),
      semSaida: false,
      exigidoPeloPai: sempre,
    });
    expect(secoes.flatMap((secao) => secao.atributos)).toContain('sumido');
  });

  it.each<[string, Objeto]>([
    ['only read by a condition', { if: { required: ['sumido'] }, then: {} }],
    ['forbidden', { not: { required: ['sumido'] } }],
    ['in a `then` with no `if`, which nobody applies', { then: { required: ['sumido'] } }],
    ['only described by a condition', { if: {}, then: { properties: { sumido: texto } } }],
  ])('%s: no node', (_caso, regra) => {
    expect([...projetar({ properties: { x: texto }, ...regra }).atributos.keys()]).toEqual(['x']);
  });

  it('inside an item, also when a condition of the root asks for it', () => {
    const esquema = {
      properties: { x: atributo({ a: texto }) },
      if: {},
      then: { properties: { x: { items: { required: ['sumido'] } } } },
    };
    const x = projetar(esquema).atributos.get('x');
    expect(x && controles(x)).toMatchObject({ sumido: caixa(M.semEsquema) });
  });

  const contains = { type: 'object', properties: { a: { const: 'b' }, outro: texto }, ...pede };
  it.each<[string, Objeto]>([
    ['the list', { contains }],
    ['a part of the list', { allOf: [{ contains }] }],
    ['a condition', { if: {}, then: { contains } }],
    ['a condition of an item', { contains: { if: {}, then: pede } }],
  ])('asked of ONE item (`contains`) by %s: only its name is taken', (_caso, regra) => {
    const deItens = atributo({ a: texto });
    const sem = grupo(no(deItens));
    const com = grupo(no({ ...deItens, ...regra }));
    expect(com.campos.map(({ chave }) => chave)).toEqual(['a', 'sumido']);
    expect(com.campos[0]).toEqual(sem.campos[0]);
    expect(com.campos[1]).toMatchObject({ controle: caixa(M.semEsquema), exigidoPeloPai: false });
  });

  it('a `contains` never says what the items are', () => {
    expect(no({ type: 'array', contains })).toMatchObject({ controle: caixa(M.itens) });
    const deItens = atributo({ a: texto });
    for (const estranho of [true, false, 3, null, [contains]]) {
      expect(no({ ...deItens, contains: estranho })).toEqual(no(deItens));
    }
  });

  it('two names in one place are two nodes, hidden and locked like what holds them', () => {
    const items = { type: 'object', properties: { a: texto }, required: ['b', 'c'] };
    const x = grupo(no({ type: 'array', items, hidden: true, editable: false }));
    expect(x.campos.map(({ chave }) => chave)).toEqual(['a', 'b', 'c']);
    expect(x.campos[2]).toMatchObject({ oculto: true, travaDepoisDeCriado: true });
  });

  it.each<[string, Objeto, boolean]>([
    ['refuses other keys', { additionalProperties: false }, true],
    ['refuses them in a part', { allOf: [{ additionalProperties: false }] }, true],
    ['refuses them in a condition', { if: {}, then: { additionalProperties: false } }, false],
    ['takes keys by a pattern', { additionalProperties: false, patternProperties: {} }, false],
  ])('whether a value can be right, in an object that %s', (_caso, regra, semSaida) => {
    const { atributos } = projetar({ ...pede, ...regra });
    expect(atributos.get('sumido')).toMatchObject({ semSaida, exigidoPeloPai: true });
  });
});

describe('sections', () => {
  const properties = { a: texto, b: texto, c: texto, d: texto };
  const doGrupo = (id: string, atributos: string[], titulo: string | null = id.toUpperCase()) => ({
    id,
    titulo,
    descricao: null,
    atributos,
  });
  const secoes = (resto: Objeto, ...grupos: GrupoDefinicaoAmazon[]) =>
    projetar({ properties, ...resto }, grupos).secoes.map((s) => [s.titulo, s.atributos]);

  it('the always-required attributes come first, then the order of Amazon', () => {
    expect(secoes({ required: ['b', 'd'] }, doGrupo('g', ['d', 'c', 'b', 'a']))).toEqual([
      ['G', ['d', 'b', 'c', 'a']],
    ]);
    // Required by a condition: it keeps its place, or it would jump while a person types.
    const condicao = { if: { required: ['a'] }, then: { required: ['d'] } };
    expect(secoes(condicao, doGrupo('g', ['a', 'b', 'c', 'd']))).toEqual([
      ['G', ['a', 'b', 'c', 'd']],
    ]);
  });

  it('every attribute is in one section, once', () => {
    const grupos = [
      doGrupo('g', ['b', 'b', 'nada']),
      doGrupo('h', ['b', 'a']),
      doGrupo('i', ['b']),
    ];
    expect(secoes({}, ...grupos)).toEqual([
      ['G', ['b']],
      ['H', ['a']],
      ['Outros', ['c', 'd']],
    ]);
    expect(secoes({})).toEqual([['Outros', ['a', 'b', 'c', 'd']]]);
  });

  it.each([[null], [' ']])('a group with the title %j shows its id', (titulo) => {
    const [primeira] = secoes({}, doGrupo('g', ['a'], titulo));
    expect(primeira).toEqual(['g', ['a']]);
  });

  it('a section has the id and the description of its group', () => {
    const grupo = { ...doGrupo('g', ['a'], 'Título'), descricao: 'Descrição' };
    expect(projetar({ properties: { a: texto } }, [grupo]).secoes).toEqual([
      { id: 'g', titulo: 'Título', descricao: 'Descrição', atributos: ['a'] },
    ]);
  });
});

describe('finding a field by its path', () => {
  const projecao = projetar({
    properties: {
      x: atributo({ value: texto, telas: atributo({ cor: texto }), marketplace_id: loja }),
    },
  });

  it('an index steps into the item of a list, at every depth', () => {
    expect(noNoCaminhoAmazon(projecao, ['x'])?.tipo).toBe('lista');
    expect(noNoCaminhoAmazon(projecao, ['x', 7])?.tipo).toBe('grupo');
    expect(noNoCaminhoAmazon(projecao, ['x', 0, 'telas', 2, 'cor'])?.chave).toBe('cor');
  });

  it.each([
    [['y']],
    [['x', 0, 'nada']],
    [['x', 'value']],
    [['x', 0, 0]],
    [['x', 0, 'value', 'mais']],
    [['x', 0, 'marketplace_id']],
    [[]],
  ])('%j leads to no field', (caminho) => {
    expect(noNoCaminhoAmazon(projecao, caminho)).toBeNull();
  });

  it('two fields of a form never share an id', () => {
    const caminhos = [
      ['a/b', 'c'],
      ['a', 'b/c'],
      ['a', 'b', 'c'],
      ['a~1b', 'c'],
      ['a', 0],
      ['a', 1],
    ];
    expect(new Set(caminhos.map(idDoCampoAmazon)).size).toBe(caminhos.length);
    expect(idDoCampoAmazon(['x', 0, 'value'])).toBe('/x/0/value');
  });
});
