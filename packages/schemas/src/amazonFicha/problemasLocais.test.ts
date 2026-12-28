/** What the validator and the stored values give as rows: where, what to do, and where a click leads. */
import { describe, expect, it } from 'vitest';
import {
  CALCULO_AMAZON,
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CalculadosFichaAmazon,
  NIVEL_FICHA_AMAZON as N,
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  avaliarFichaAmazon,
  juntarProblemasAmazon,
  pendentesDoEnvioAmazon,
  problemasLocaisAmazon,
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
const lista = (properties: Objeto, resto: Objeto = {}, doItem: Objeto = {}) => ({
  type: 'array',
  items: { type: 'object', properties, ...doItem },
  ...resto,
});
const UMA = { selectors: ['marketplace_id', 'language_tag'], maxUniqueItems: 1 };
const topico = (value: Objeto, resto: Objeto = {}) =>
  lista({ value: { title: 'Tópico', ...value }, ...seletores }, { title: 'Tópico', ...resto });

interface Pedido {
  readonly valores?: Objeto;
  readonly ilegiveis?: readonly string[];
  readonly calculados?: CalculadosFichaAmazon;
  readonly noServidor?: boolean;
  readonly chave?: string;
  readonly grupos?: Parameters<typeof projetarFichaAmazon>[1];
}

function linhas(esquema: Objeto, pedido: Pedido = {}): readonly ProblemaFichaAmazon[] {
  const { calculados = {}, chave = 'f1', grupos = [], ilegiveis = [], valores = {} } = pedido;
  const projecao = projetarFichaAmazon(esquema, grupos, BR);
  const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
  const pendentes = pedido.noServidor ? undefined : pendentesDoEnvioAmazon(calculados);
  const avaliacao = avaliarFichaAmazon(esquema, conferidos, pendentes);
  const ficha = {
    valores,
    ilegiveis: ilegiveis.map((atributo) => ({ atributo, motivo: null, bruto: '{' })),
  };
  return problemasLocaisAmazon({ chave, projecao, ficha, avaliacao });
}

/** The only row there is. */
function linha(esquema: Objeto, pedido: Pedido = {}): ProblemaFichaAmazon {
  const [uma, ...outras] = linhas(esquema, pedido);
  if (!uma || outras.length > 0) throw new Error(`${outras.length + (uma ? 1 : 0)} rows`);
  return uma;
}
const titulo = (esquema: Objeto, valores: Objeto) => linha(esquema, { valores }).titulo;

const manga = {
  title: 'Manga',
  properties: { tipo: { title: 'Tipo', type: 'string' }, cor: { title: 'Cor', type: 'string' } },
};

describe('one row of the validator', () => {
  it('says which listing, section and field, what to do, and where to go', () => {
    const esquema = { properties: { manga: { ...manga, required: ['tipo'] } } };
    const grupos = [{ id: 'detalhes', titulo: 'Detalhes', descricao: null, atributos: ['manga'] }];
    expect(linha(esquema, { valores: { manga: { cor: 'azul' } }, grupos })).toEqual({
      id: '["f1","regra","/manga/tipo"]',
      ...{ chave: 'f1', chaves: ['f1'], tipo: T.regra, nivel: 'erro', falta: true },
      ...{ atributos: ['manga'], ordem: 0, secao: { id: 'detalhes', titulo: 'Detalhes' } },
      titulo: 'Manga › Tipo',
      destino: { tipo: 'campo', lugares: [['manga', 'tipo']], preencher: true },
      comoCorrigir: 'Preencha «Tipo».',
      ...{ amazon: [], superado: false },
    });
  });

  it.each<[string, Objeto, Objeto, Partial<ProblemaFichaAmazon>]>([
    [
      'a wrong value is not a missing one',
      { properties: { x: { title: 'X', maxLength: 2 } } },
      { x: 'abc' },
      {
        ...{ falta: false, comoCorrigir: 'Encurte: 3 de 2 caracteres.' },
        destino: { tipo: 'campo', lugares: [['x']], preencher: false },
      },
    ],
    [
      'neither is a short one',
      { properties: { x: { type: 'string', minLength: 2 } } },
      { x: 'a' },
      { falta: false, comoCorrigir: 'Escreva mais: 1 de no mínimo 2 caracteres.' },
    ],
    [
      'a list with too few items asks for one more, and something is there already',
      { properties: { x: { type: 'array', items: texto, minItems: 2 } } },
      { x: ['a'] },
      { falta: false, destino: { tipo: 'campo', lugares: [['x']], preencher: true } },
    ],
    [
      'a warning stays a warning',
      { properties: { x: { type: 'string', $lifecycle: { enumDeprecated: ['a'] } } } },
      { x: 'a' },
      { nivel: N.aviso, falta: false },
    ],
    [
      'an open choice is missing, on every attribute of it',
      { properties: { x: texto, y: texto }, anyOf: [{ required: ['y'] }, { required: ['x'] }] },
      {},
      {
        // In page order, whatever the order in the rule.
        ...{ falta: true, atributos: ['x', 'y'], titulo: 'x, y' },
        destino: { tipo: 'campo', lugares: [['x'], ['y']], preencher: true },
      },
    ],
    [
      'two answers to one choice are a mistake',
      { properties: { x: texto, y: texto }, oneOf: [{ required: ['y'] }, { required: ['x'] }] },
      { x: 'a', y: 'a' },
      {
        falta: false,
        destino: { tipo: 'campo', lugares: [['x'], ['y']], preencher: false },
      },
    ],
    [
      'a rule on the whole draft with no name leads to the listing',
      { properties: { x: texto }, not: {} },
      { x: 'a' },
      {
        ...{ falta: false, atributos: [], ordem: -1, secao: null, titulo: 'Anúncio' },
        ...{ destino: { tipo: 'anuncio' } },
        comoCorrigir: 'Esta combinação de valores não é aceita.',
      },
    ],
  ])('%s', (_caso, esquema, valores, esperado) => {
    expect(linhas(esquema, { valores })[0]).toMatchObject(esperado);
  });

  it('a field Amazon asks for and does not describe', () => {
    const pede = { properties: { x: texto }, required: ['extra'] };
    // An open object takes a value there.
    expect(linha(pede)).toMatchObject({ tipo: T.regra, falta: true, titulo: 'extra' });
    expect(linha({ ...pede, additionalProperties: false })).toMatchObject({
      ...{ tipo: T.semCampo, nivel: 'erro', falta: false },
      destino: { tipo: 'campo', lugares: [['extra']], preencher: false },
      comoCorrigir:
        'A Amazon pede um campo que ela não descreve: «extra». Valide na Amazon e veja a resposta.',
    });
    // Stored, and still there: the rule that refuses it is the one to follow.
    const x = { title: 'X', type: 'object', properties: { a: texto }, additionalProperties: false };
    const pedido = { type: 'object', if: { required: ['a'] }, then: { required: ['extra'] } };
    const esquema = { properties: { x: { ...x, ...pedido } } };
    expect(linha(esquema, { valores: { x: { a: '1', extra: 'b' } } })).toMatchObject({
      ...{ tipo: T.regra, titulo: 'X › extra' },
      comoCorrigir: 'Este campo não é aceito aqui. Apague o valor.',
    });
  });

  it('a choice between fields: only the ones a person can answer', () => {
    const fechado = { properties: { x: texto, y: texto }, additionalProperties: false };
    const escolher = (...alternativas: readonly string[][]) =>
      linha({ ...fechado, anyOf: alternativas.map((required) => ({ required })) });
    expect(escolher(['foo'], ['bar'])).toMatchObject({
      ...{ tipo: T.semCampo, falta: false, atributos: ['foo', 'bar'], titulo: 'foo, bar' },
      destino: { tipo: 'campo', lugares: [['foo'], ['bar']], preencher: false },
      comoCorrigir:
        'A Amazon pede campos que ela não descreve: «foo», «bar». ' +
        'Valide na Amazon e veja a resposta.',
    });
    // Filling in `x` would change nothing.
    expect(escolher(['x', 'foo'], ['bar'])).toMatchObject({
      ...{ tipo: T.semCampo, falta: false, atributos: ['foo', 'bar'] },
    });
    expect(escolher(['foo'], ['y'], ['x', 'bar'])).toMatchObject({
      ...{ tipo: T.regra, falta: true, atributos: ['y'], titulo: 'y' },
      ...{ destino: { lugares: [['y']] }, comoCorrigir: 'Preencha «y».' },
    });
  });

  it.each([
    { minLength: 1 },
    { minUtf8ByteLength: 1 },
    { minLength: 1, pattern: '^a$', enum: ['a'] },
  ])('a blank item in a list of texts is not filled in yet: %j', (regras) => {
    const x = { title: 'X', type: 'array', items: { type: 'string', ...regras } };
    expect(linha({ properties: { x } }, { valores: { x: ['a', ''] } })).toMatchObject({
      ...{ titulo: 'X › item 2', comoCorrigir: 'Preencha «X».', falta: true },
      destino: { lugares: [['x', 1]], preencher: true },
    });
  });

  it('two different sentences about one place are two rows', () => {
    const x = { title: 'X', type: 'string', maxLength: 2, allOf: [{ maxLength: 3 }] };
    const delas = linhas({ properties: { x } }, { valores: { x: 'abcd' } });
    expect(delas.map(({ comoCorrigir }) => comoCorrigir)).toEqual([
      'Encurte: 4 de 2 caracteres.',
      'Encurte: 4 de 3 caracteres.',
    ]);
    expect(new Set(delas.map(({ id }) => id)).size).toBe(2);
  });

  it.each([{ contains: { const: 'b' } }, { minUniqueItems: 2, uniqueItems: true }])(
    'one more item is wanted: %j',
    (regra) => {
      const x = { type: 'array', items: texto, selectors: [], ...regra };
      const [dela] = linhas({ properties: { x } }, { valores: { x: ['a'] } });
      expect(dela).toMatchObject({ falta: false, destino: { lugares: [['x']], preencher: true } });
    },
  );

  it('two rules that ask for the same thing in the same place are one row', () => {
    const y = { const: 'z' };
    const anyOf = [{ required: ['x'] }, { properties: { y } }];
    const esquema = { properties: { x: { title: 'X' }, y: texto }, required: ['x'], anyOf };
    expect(linha(esquema, { valores: { y: 'a' } })).toMatchObject({
      ...{ falta: true, comoCorrigir: 'Preencha «X».' },
    });
  });

  it('a number and its unit are one field', () => {
    const peso = {
      ...{ title: 'Peso', type: 'object', required: ['value', 'unit'] },
      properties: {
        value: { title: 'Valor', type: 'number' },
        unit: { title: 'Unidade', type: 'string', enum: ['g', 'kg'] },
      },
    };
    const esquema = { properties: { peso } };
    expect(linha(esquema, { valores: { peso: { value: 2 } } })).toMatchObject({
      ...{ titulo: 'Peso', comoCorrigir: 'Escolha a unidade de «Peso».', falta: true },
    });
    const semNumero = { properties: { peso }, required: ['peso'] };
    expect(linha(semNumero)).toMatchObject({ titulo: 'Peso', comoCorrigir: 'Preencha «Peso».' });
    // A number stored as a text: two fields on the page, each with its own name.
    const [unidade, numero] = linhas(esquema, { valores: { peso: { value: '2' } } });
    expect([numero?.titulo, unidade?.titulo]).toEqual(['Peso › Valor', 'Peso › Unidade']);
    expect(unidade?.comoCorrigir).toBe('Preencha «Unidade».');
    // A wrong unit too: the title is the one of the number.
    const antigas = { $lifecycle: { enumDeprecated: ['g'] } };
    const { properties, ...oResto } = peso;
    const unit = { ...properties.unit, ...antigas };
    const comAntiga = { properties: { peso: { ...oResto, properties: { ...properties, unit } } } };
    const daUnidade = (valor: unknown) =>
      linha(comAntiga, { valores: { peso: { value: 2, unit: valor } } });
    expect(daUnidade('lb').comoCorrigir).toBe('Escolha a unidade de «Peso».');
    expect(daUnidade('g')).toMatchObject({
      ...{ titulo: 'Peso', nivel: 'aviso' },
      comoCorrigir: 'A Amazon vai retirar esta unidade da lista. Escolha outra.',
    });
    // A condition can refuse the unit: never "delete the weight".
    const seLb = (regra: unknown, resto: Objeto = {}) => ({
      ...{ properties: { x: { title: 'X' }, peso }, if: { required: ['x'] } },
      then: { properties: { peso: { properties: { unit: regra } } }, ...resto },
    });
    const comX = { valores: { x: 'a', peso: { value: 2, unit: 'g' } } };
    expect(linha(seLb({ enum: ['kg'] }), comX).comoCorrigir).toBe(
      'Este valor não combina com «X». Escolha «kg».',
    );
    expect(linha(seLb(false), comX)).toMatchObject({
      ...{
        titulo: 'Peso',
        comoCorrigir: 'Apague «unidade de Peso»: este campo não é aceito aqui.',
      },
    });
    // Two places, one control: its title once.
    const juntos = { properties: { peso: { ...peso, not: { required: ['value', 'unit'] } } } };
    expect(linha(juntos, { valores: { peso: comX.valores.peso } }).titulo).toBe('Peso');
    const doNumero = { valores: { peso: { value: -1, unit: 'kg' } } };
    const positivo = { ...properties, value: { ...properties.value, minimum: 0 } };
    const comMinimo = { properties: { peso: { ...oResto, properties: positivo } } };
    expect(linha(comMinimo, doNumero).comoCorrigir).toBe('Use 0 ou mais.');
  });

  it('one wrong value is one row: the one that says what to choose', () => {
    const properties = {
      fio: { title: 'Sem fio', type: 'string' },
      plugue: { title: 'Plugue', type: 'string', enum: ['a', 'b', 'c'] },
      quantos: { title: 'Quantos', type: 'integer', enum: [1, 2] },
      outro: { title: 'Outro', type: 'string', enum: ['a'], maxLength: 1, pattern: '^a$' },
      fixo: { title: 'Fixo', type: 'string', const: 'a' },
      velho: { type: 'string', enum: ['a', 'b'], $lifecycle: { enumDeprecated: ['a'] } },
      eco: { type: 'string', anyOf: [{ type: 'string', maxLength: 1 }, { enum: ['bb'] }] },
      inteiro: { const: { a: 1 }, required: ['a'] },
      curto: { type: 'string', maxLength: 2, pattern: '^a' },
    };
    const dele = { plugue: { enum: ['b', 'c'] }, velho: { enum: ['b'] }, fixo: false };
    const esquema = { properties, if: { required: ['fio'] }, then: { properties: dele } };
    const textos = (valores: Objeto) =>
      linhas(esquema, { valores }).map(({ comoCorrigir }) => comoCorrigir);
    expect(textos({ fio: 'x', plugue: 'z' })).toEqual([
      'Este valor não combina com «Sem fio». Escolha um destes: «b», «c».',
    ]);
    expect(textos({ plugue: 'z' })).toEqual(['Escolha um valor da lista.']);
    expect(textos({ quantos: '2' })).toEqual(['Escolha um valor da lista.']);
    expect(textos({ outro: 'bb' })).toEqual(['Escolha um valor da lista.']);
    expect(textos({ fixo: 5 })).toEqual(['O único valor aceito é «a».']);
    expect(textos({ fio: 'x', velho: 'a' })).toEqual([
      'Este valor não combina com «Sem fio». Escolha «b».',
    ]);
    expect(textos({ eco: 5 })).toEqual(['Preencha com um texto.']);
    expect(textos({ fio: 'x', fixo: 'b' })).toEqual([
      'Apague «Fixo»: este campo não é aceito aqui.',
    ]);
    // What an object lacks is another thing to do.
    expect(textos({ inteiro: { b: 1 } })).toContain('Preencha «a».');
    // Two things to do, or two values: two rows.
    expect(textos({ curto: 'bbb' })).toEqual([
      'Encurte: 3 de 2 caracteres.',
      'Formato não aceito.',
    ]);
    expect(textos({ plugue: 'z', quantos: 'z' })).toHaveLength(2);
  });

  it('names fields and values as the screen does', () => {
    const cor = { type: 'string', enum: ['c1', 'c2'], enumNames: ['Azul', 'Verde'] };
    const properties = { tema: { title: 'Tema', type: 'string' }, cor: { title: 'Cor', ...cor } };
    const regra = { if: { required: ['tema'] }, then: { properties: { cor: { enum: ['c2'] } } } };
    const valores = { tema: 'a', cor: 'c1' };
    expect(linha({ properties, ...regra }, { valores }).comoCorrigir).toBe(
      'Este valor não combina com «Tema». Escolha «Verde».',
    );
    const fixo = { ...regra, then: { properties: { cor: { const: 'c2' } } } };
    expect(linha({ properties, ...fixo }, { valores }).comoCorrigir).toBe(
      'O único valor aceito é «Verde».',
    );
    // Inside an object, its own fields; about the whole draft, the attributes.
    const escolha = { anyOf: [{ required: ['tipo'] }, { required: ['cor'] }] };
    const dentro = { properties: { ...properties, manga: { ...manga, ...escolha } } };
    const { comoCorrigir } = linha(dentro, { valores: { manga: { velha: 1 } } });
    expect(comoCorrigir).toBe('Preencha um destes: «Tipo» ou «Cor».');
    const fora = { properties, anyOf: [{ required: ['tema'] }, { required: ['cor'] }] };
    expect(linha(fora).comoCorrigir).toBe('Preencha um destes: «Tema» ou «Cor».');
    // A key of a JSON box is not the attribute that has the same name.
    const caixa = { title: 'Caixa', type: ['object', 'string'], ...escolha };
    expect(
      linha({ properties: { ...properties, caixa } }, { valores: { caixa: { a: 1 } } }),
    ).toMatchObject({
      titulo: 'Caixa › tipo, Caixa › cor',
      comoCorrigir: 'Preencha um destes: «tipo» ou «cor».',
    });
    // Without a label, a yes and a decimal are written as in the other sentences.
    const semRotulo = (esperado: unknown, valor: unknown) =>
      linha(
        { properties: { v: { enum: [esperado, valor], const: esperado } } },
        { valores: { v: valor } },
      ).comoCorrigir;
    expect(semRotulo(true, false)).toBe('O único valor aceito é sim.');
    expect(semRotulo(1.5, 0.5)).toBe('O único valor aceito é 1,5.');
  });

  it('a refused combination hides no other rule about the whole draft', () => {
    const nomes = ['a', 'b', 'c', 'd'];
    const properties = Object.fromEntries(nomes.map((nome) => [nome, texto]));
    const quando = { properties: { a: { const: 'x' }, b: { const: 'y' } }, required: ['a', 'b'] };
    const textos = (outra: Objeto, mais: Objeto = {}) =>
      linhas(
        { properties, allOf: [{ if: quando, then: false }, outra] },
        { valores: { a: 'x', b: 'y', ...mais } },
      ).map(({ comoCorrigir }) => comoCorrigir);
    const combinacao = 'Esta combinação de valores não é aceita. Confira: «a», «b».';
    const [c, d] = [{ required: ['c'] }, { required: ['d'] }];
    const ambos = { c: 'x', d: 'x' };
    expect(textos({ anyOf: [c, d] })).toEqual([combinacao, 'Preencha um destes: «c» ou «d».']);
    expect(textos({ oneOf: [c, d] }, ambos)).toEqual([
      ...[combinacao, 'Preencha só um destes: «c» ou «d».'],
    ]);
    expect(textos({ not: { required: ['c', 'd'] } }, ambos)).toEqual([
      ...[combinacao, 'Não preencha juntos: «c» e «d».'],
    ]);
    expect(textos({ if: c, then: false }, ambos)).toEqual([
      ...[combinacao, 'Esta combinação de valores não é aceita. Confira: «c».'],
    ]);
    // Of one attribute, `false` says to clear it: then nothing else in it is left to do.
    const doCampo = { properties: { c: { anyOf: [{ maxLength: 0 }, { const: 'z' }] } } };
    const limpar = { if: { required: ['a'] }, then: { properties: { c: false } } };
    const delas = linhas({ properties, allOf: [limpar, doCampo] }, { valores: { a: 'x', c: 'x' } });
    expect(delas.map(({ comoCorrigir }) => comoCorrigir)).toEqual([
      'Apague «c»: este campo não é aceito aqui.',
    ]);
  });

  it('gives the example of the field that is wrong', () => {
    const x = { title: 'X', type: 'string', pattern: '^[0-9]+$', examples: ['123'] };
    expect(linha({ properties: { x } }, { valores: { x: 'a' } }).comoCorrigir).toBe(
      'Formato não aceito. Exemplo: 123',
    );
  });
});

describe('the title of a row', () => {
  const curto = { type: 'string', maxLength: 2 };

  it('has the row number only where there can be several rows, and counts only ours', () => {
    const valores = {
      x: [
        { value: 'ok', ...PT },
        { value: 'x', ...EN },
        { value: 'abc', ...PT },
      ],
    };
    expect(titulo({ properties: { x: topico(curto) } }, valores)).toBe('Tópico › item 2');
    const uma = { x: [{ value: 'abc', ...PT }] };
    expect(titulo({ properties: { x: topico(curto) } }, uma)).toBe('Tópico › item 1');
    expect(titulo({ properties: { x: topico(curto, UMA) } }, uma)).toBe('Tópico');
    expect(titulo({ properties: { x: topico(curto, { maxItems: 1 }) } }, uma)).toBe('Tópico');
    // Two rows where one is allowed: without the number, they would read the same.
    const duas = {
      x: [
        { value: 'a', ...PT },
        { value: 'abc', ...PT },
      ],
    };
    const titulos = linhas({ properties: { x: topico(curto, UMA) } }, { valores: duas });
    expect(titulos.map((dela) => dela.titulo).sort()).toEqual(['Tópico', 'Tópico › item 2']);
    // One of ours beside a foreign one is still the only one of ours.
    const comOutra = { x: [{ value: 'x', ...EN }, ...uma.x] };
    expect(titulo({ properties: { x: topico(curto, UMA) } }, comOutra)).toBe('Tópico');
  });

  it('has the key too when two fields of one object have the same title', () => {
    const cor = { title: 'Cor', ...curto };
    const x = {
      title: 'Peça',
      properties: { value: cor, code: cor, tipo: { ...cor, title: 'Tipo' } },
    };
    expect(titulo({ properties: { x } }, { x: { code: 'abc' } })).toBe('Peça › Cor (code)');
    expect(titulo({ properties: { x } }, { x: { tipo: 'abc' } })).toBe('Peça › Tipo');
    expect(titulo({ properties: { a: cor, b: cor } }, { b: 'abc' })).toBe('Cor (b)');
    // The object has the title of two of its fields: neither can be left out.
    const igual = { ...x, title: 'Cor' };
    expect(titulo({ properties: { x: igual } }, { x: { value: 'abc' } })).toBe('Cor › Cor (value)');
  });

  it('leaves out a last field that only repeats the title right before it', () => {
    const so = (title: string) => ({ title, properties: { value: { ...curto, title } } });
    // The key is of the attribute, and its one field still repeats the title.
    const duas = { properties: { a: so('Cor'), b: so('Cor') } };
    expect(titulo(duas, { a: { value: 'abc' } })).toBe('Cor (a)');
    const g = {
      title: 'G',
      properties: { g: { ...curto, title: 'G' }, x: { ...curto, title: 'X' } },
    };
    const esquema = { properties: { x: { title: 'X', properties: { g } } } };
    expect(titulo(esquema, { x: { g: { g: 'abc' } } })).toBe('X › G');
    expect(titulo(esquema, { x: { g: { x: 'abc' } } })).toBe('X › G › X');
  });

  it('inside a value shown as JSON, has the keys', () => {
    const x = {
      title: 'X',
      type: ['object', 'string'],
      properties: { a: { title: 'A', ...curto } },
    };
    const [dela] = linhas({ properties: { x } }, { valores: { x: { a: 'abc' } } });
    expect(dela?.titulo).toBe('X › a');
    const comLista = { ...x, properties: { a: { type: 'array', items: curto } } };
    const doItem = linhas({ properties: { x: comLista } }, { valores: { x: { a: ['b', 'abc'] } } });
    expect(doItem[0]?.titulo).toBe('X › a › item 2');
    // An object of another language is a box too, also when no list holds it.
    const frase = { title: 'X', properties: { value: { title: 'Texto', ...curto }, ...seletores } };
    const delas = linhas({ properties: { x: frase } }, { valores: { x: { value: 'abc', ...EN } } });
    expect(delas.map((linhaDela) => linhaDela.titulo)).toContain('X › value');
  });

  it('a name nobody describes is shown as it is', () => {
    const x = { title: 'X', properties: { a: texto }, additionalProperties: false };
    expect(titulo({ properties: { x } }, { x: { a: 'b', velha: 1 } })).toBe('X › velha');
  });
});

describe('a row of another language, store or currency', () => {
  const esquema = {
    properties: { x: topico({ type: 'string', maxLength: 2 }, {}) },
  };

  it('is one thing to remove, whatever is wrong in it', () => {
    const doItem = { required: ['value'], anyOf: [{ required: ['a'] }, { required: ['b'] }] };
    const x = lista({ value: texto, ...seletores }, { title: 'Tópico' }, doItem);
    const valores = { x: [{ value: 'a', a: 1, ...PT }, { ...EN }] };
    expect(linha({ properties: { x } }, { valores })).toMatchObject({
      ...{ tipo: T.regra, nivel: 'erro', falta: false, titulo: 'Tópico › outra linha 1' },
      destino: { tipo: 'campo', lugares: [['x', 1]], preencher: false },
      comoCorrigir: 'Esta linha é de outro idioma, loja ou moeda. Remova a linha.',
    });
  });

  it('two of them are two rows', () => {
    const valores = {
      x: [
        { value: 'abc', ...EN },
        { value: 'ok', ...PT },
        { value: 'abc', ...EN },
      ],
    };
    const delas = linhas(esquema, { valores });
    expect(delas.map((dela) => dela.titulo)).toEqual([
      'Tópico › outra linha 1',
      'Tópico › outra linha 2',
    ]);
    expect(new Set(delas.map(({ id }) => id)).size).toBe(2);
  });

  it('keeps the highest level of what is wrong in it', () => {
    const value = { type: 'string', maxLength: 2, $lifecycle: { enumDeprecated: ['abc', 'a'] } };
    const x = { properties: { x: topico(value) } };
    const nivel = (valor: string) => linha(x, { valores: { x: [{ value: valor, ...EN }] } }).nivel;
    expect([nivel('abc'), nivel('a')]).toEqual(['erro', 'aviso']);
  });
});

describe('what the ERP computes', () => {
  const pai = lista({ parent_sku: { title: 'SKU', type: 'string', maxLength: 3 } });
  const properties = {
    x: texto,
    item_package_weight: { title: 'Peso', type: 'array', items: { required: ['value'] } },
    variation_theme: lista({ name: { title: 'Tema', type: 'string', enum: ['A'] } }),
    child_parent_sku_relationship: pai,
  };

  it('is corrected in the produto, and it is never "fill in"', () => {
    const esquema = { properties, required: ['item_package_weight'] };
    expect(linhas(esquema)).toEqual([]);
    expect(linha(esquema, { noServidor: true })).toMatchObject({
      ...{ tipo: T.calculoAusente, falta: false },
      ...{ atributos: ['item_package_weight'], titulo: 'Peso' },
      destino: { tipo: 'produto', calculo: CALCULO_AMAZON.pacote, produtoIds: [] },
      comoCorrigir: 'Este valor vem do produto. Corrija no produto.',
    });
    // Whatever is wrong in it, and whatever the draft still has under its name.
    const value = { type: 'number', minimum: 1, multipleOf: 0.01 };
    const peso = lista(
      { value, unit: texto, ...seletores },
      { title: 'Peso' },
      { required: ['unit'] },
    );
    const errado = {
      calculados: { item_package_weight: [{ value: 0.005, ...PT }] },
      valores: { item_package_weight: [{ value: 2, ...EN }] },
    };
    const delas = linhas({ properties: { item_package_weight: peso } }, errado);
    expect(delas.map(({ tipo, titulo: t }) => [tipo, t])).toEqual([
      [T.regra, 'Peso'],
      [T.naoEnviado, 'Peso'],
    ]);
  });

  it('one missing value is one row, whatever else the type says of it', () => {
    const nome = 'item_package_weight';
    const semEle = { if: { not: { required: [nome] } }, then: false };
    const esquema = { properties, required: [nome], ...semEle };
    const tipos = (mudancas: Parameters<typeof linhas>[1]) =>
      linhas(esquema, mudancas).map(({ atributos, tipo }) => [tipo, ...atributos]);
    expect(tipos({ noServidor: true })).toEqual([[T.calculoAusente, nome]]);
    // It is there, and a part of it is not.
    const semNumero = { noServidor: true, calculados: { [nome]: [{ unit: 'kg' }] } };
    expect(tipos(semNumero)).toEqual([[T.regra, nome]]);
    // Beside one that is missing, another that is there and wrong keeps its own kind.
    const comFoto = { ...properties, main_product_image_locator: { type: 'array', maxItems: 0 } };
    const calculados = { main_product_image_locator: ['x'] };
    const delas = linhas(
      { properties: comFoto, required: [nome] },
      { noServidor: true, calculados },
    );
    expect(new Set(delas.map(({ atributos, tipo }) => `${tipo} ${atributos.join()}`))).toEqual(
      new Set([`${T.calculoAusente} ${nome}`, `${T.regra} main_product_image_locator`]),
    );
  });

  it('a theme the type refuses is one row for the whole family', () => {
    const calculados = { variation_theme: [{ name: 'B' }] };
    const deles = ['f1', 'f2'].map((chave) => linhas({ properties }, { chave, calculados }));
    expect(juntarProblemasAmazon(...deles)).toMatchObject([
      {
        ...{ chave: null, chaves: ['f1', 'f2'], titulo: 'Tema da variação', falta: false },
        destino: { tipo: 'cabecalho', campo: 'tema' },
        comoCorrigir: 'Escolha um valor da lista.',
      },
    ]);
  });

  it('two children that refuse it for two reasons are two rows', () => {
    const name = { type: 'string', enum: ['A', 'B', 'C'] };
    const so = (quando: string, tema: string) => ({
      if: { required: [quando] },
      then: {
        properties: { variation_theme: { items: { properties: { name: { const: tema } } } } },
      },
    });
    const esquema = {
      properties: { x: texto, y: texto, variation_theme: lista({ name }) },
      allOf: [so('x', 'A'), so('y', 'B')],
    };
    const calculados = { variation_theme: [{ name: 'C' }] };
    const deles = ['x', 'y', 'x'].map((dele, i) =>
      linhas(esquema, { chave: `f${i}`, calculados, valores: { [dele]: 'a' } }),
    );
    expect(juntarProblemasAmazon(...deles).map(({ chaves }) => chaves)).toEqual([
      ['f0', 'f2'],
      ['f1'],
    ]);
  });

  it('a wrong SKU of the parent leads to that SKU, and a wrong kind of relationship to the theme', () => {
    const destino = (dela: Objeto) =>
      linha({ properties }, { calculados: { child_parent_sku_relationship: [dela] } });
    expect(destino({ parent_sku: 'ABCD' })).toMatchObject({
      ...{ tipo: T.regra, chave: null, titulo: 'SKU do anúncio pai' },
      destino: { tipo: 'cabecalho', campo: 'sku-pai' },
    });
    const tipo = { child_parent_sku_relationship: lista({ tipo: { enum: ['a'] } }) };
    const calculados = { child_parent_sku_relationship: [{ tipo: 'b' }] };
    expect(linha({ properties: tipo }, { calculados }).destino).toEqual({
      ...{ tipo: 'cabecalho', campo: 'tema' },
    });
  });

  it('a parent or a theme that is missing is asked for in the words of the page', () => {
    const pedir = (nome: string) => linha({ properties, required: [nome] }, { noServidor: true });
    expect(pedir('child_parent_sku_relationship')).toMatchObject({
      ...{ tipo: T.calculoAusente, chave: null, titulo: 'SKU do anúncio pai', falta: false },
      destino: { tipo: 'cabecalho', campo: 'sku-pai' },
      comoCorrigir: 'Informe o SKU do anúncio pai.',
    });
    // Amazon's "missing" about it is this same fault.
    const semPai = pedir('child_parent_sku_relationship');
    const amazon = [{ mensagem: 'invented', codigo: null, nivel: N.erro }];
    const dela = { ...semPai, id: 'a', tipo: T.amazonFalta, chave: 'f1', amazon };
    expect(juntarProblemasAmazon([semPai], [dela])).toEqual([{ ...semPai, amazon }]);
    for (const nome of ['variation_theme', 'parentage_level']) {
      expect(pedir(nome)).toMatchObject({
        ...{ id: '[null,"tema-ausente"]', tipo: T.temaAusente, titulo: 'Tema da variação' },
        ...{ destino: { tipo: 'cabecalho', campo: 'tema' } },
        comoCorrigir: 'Escolha o tema da variação.',
      });
    }
  });

  it('one row for the theme and the level, and it marks what is missing', () => {
    const comNivel = { ...properties, parentage_level: texto };
    const semTema = (required: readonly string[]) =>
      linha({ properties: comNivel, required }, { noServidor: true });
    const ambos = ['parentage_level', 'variation_theme'];
    const amazon = [{ mensagem: 'invented', codigo: null, nivel: N.erro }];
    for (const pedidos of [ambos, ['parentage_level'], ['variation_theme']]) {
      const nossa = semTema(pedidos);
      expect(new Set(nossa.atributos)).toEqual(new Set(pedidos));
      // Amazon's "missing" about either is this same fault, and one about the parent's SKU is not.
      const daAmazon = (...atributos: string[]): ProblemaFichaAmazon => ({
        ...{ ...nossa, id: atributos.join(), tipo: T.amazonFalta, chave: 'f1' },
        ...{ atributos, amazon },
      });
      for (const nomes of [...ambos.map((nome) => [nome]), ambos]) {
        const dela = daAmazon(...nomes);
        expect(juntarProblemasAmazon([nossa], [dela])).toEqual([{ ...nossa, amazon }]);
      }
      const doPai = 'child_parent_sku_relationship';
      expect(juntarProblemasAmazon([nossa], [daAmazon(doPai)])).toHaveLength(2);
      expect(juntarProblemasAmazon([nossa], [daAmazon('variation_theme', doPai)])).toHaveLength(2);
      // Another empty field says nothing of the theme.
      const doCampo = linha({ properties, required: ['x'] });
      expect(juntarProblemasAmazon([doCampo], [daAmazon('variation_theme')])).toHaveLength(2);
    }
  });

  it('a second error with the same thing to do adds its marks, and hides none', () => {
    const [peso, foto] = ['item_package_weight', 'main_product_image_locator'];
    const juntos = { not: { required: [peso, foto] } };
    const calculados = { [peso]: 'longo', [foto]: 'x' };
    const marcados = (maxLength: number) => {
      const dele = { [peso]: { title: 'Peso', type: 'string', maxLength }, [foto]: texto };
      return linhas({ properties: dele, ...juntos }, { noServidor: true, calculados }).map(
        ({ atributos }) => new Set(atributos),
      );
    };
    expect(marcados(9)).toEqual([new Set([peso, foto])]);
    expect(marcados(2)).toEqual([new Set([peso, foto])]);
  });

  it('of a choice, a person answers what is theirs', () => {
    const anyOf = [{ required: ['item_package_weight'] }, { required: ['x'] }];
    expect(linha({ properties, anyOf }, { noServidor: true })).toMatchObject({
      ...{ falta: true, atributos: ['x'], titulo: 'x' },
      destino: { tipo: 'campo', lugares: [['x']], preencher: true },
    });
    // The other one is not described: what the produto can answer comes first.
    const comFoo = { anyOf: [{ required: ['foo'] }, { required: ['item_package_weight'] }] };
    const fechado = { properties, additionalProperties: false, ...comFoo };
    expect(linha(fechado, { noServidor: true })).toMatchObject({
      ...{ atributos: ['item_package_weight'], destino: { tipo: 'produto' } },
    });
    // Both given: the text names the two, and the click goes to the one a person can clear.
    const so = { properties, oneOf: anyOf };
    const calculados = { item_package_weight: [{ value: 1 }] };
    expect(linha(so, { calculados, valores: { x: 'a' } })).toMatchObject({
      ...{ atributos: ['x'], comoCorrigir: 'Preencha só um destes: «Peso» ou «x».' },
    });
  });
});

describe('stored values', () => {
  const properties = { x: { title: 'X', type: 'string' }, purchasable_offer: { title: 'Preço' } };

  it('one nobody can read is an error, or something to discard when it is never sent', () => {
    const delas = linhas({ properties }, { ilegiveis: ['x', 'purchasable_offer', 'velho'] });
    expect(delas.map((d) => [d.tipo, d.titulo, d.nivel, d.falta, d.comoCorrigir])).toEqual([
      [T.ilegivel, 'X', 'erro', false, 'O valor guardado não pode ser lido. Preencha de novo.'],
      [T.naoEnviado, 'Preço', 'aviso', false, 'O valor guardado não pode ser lido. Descarte-o.'],
      [T.naoEnviado, 'velho', 'aviso', false, 'O valor guardado não pode ser lido. Descarte-o.'],
    ]);
    expect(delas.map(({ destino }) => destino)).toEqual([
      { tipo: 'campo', lugares: [['x']], preencher: true },
      { tipo: 'campo', lugares: [['purchasable_offer']], preencher: false },
      { tipo: 'campo', lugares: [['velho']], preencher: false },
    ]);
  });

  it('one that is never sent hides no error about that name', () => {
    const esquema = { properties, additionalProperties: false, anyOf: [{ required: ['velho'] }] };
    const delas = juntarProblemasAmazon(linhas(esquema, { ilegiveis: ['velho'] }));
    expect(delas.map(({ nivel, tipo }) => [tipo, nivel])).toEqual([
      [T.semCampo, 'erro'],
      [T.naoEnviado, 'aviso'],
    ]);
  });

  it('one that is never sent gives a warning, and one that is sent gives nothing', () => {
    const fechado = { properties, additionalProperties: false, if: { required: ['sumido'] } };
    const pede = { ...fechado, then: { required: ['sumido'] } };
    const valores = { x: 'a', purchasable_offer: 'b', velho: 'c', sumido: 'd' };
    const delas = linhas(pede, { valores });
    expect(delas.map(({ tipo, titulo: t, nivel }) => [tipo, t, nivel])).toEqual([
      [T.naoEnviado, 'Preço', 'aviso'],
      [T.naoEnviado, 'velho', 'aviso'],
      [T.naoEnviado, 'sumido', 'aviso'],
    ]);
    expect(delas[1]).toMatchObject({
      // After every attribute of the type, in the last section, as it is drawn.
      ...{ ordem: 3, secao: { id: 'outros', titulo: 'Outros' } },
      comoCorrigir: 'O valor guardado não será enviado. Descarte-o.',
    });
  });
});
