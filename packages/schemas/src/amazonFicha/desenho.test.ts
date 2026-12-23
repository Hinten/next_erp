/** A draft over its form: every field is there, shown as stored, with what a person may do with it. */
import { describe, expect, it } from 'vitest';
import type { GrupoDefinicaoAmazon } from '../definicaoAmazon';
import {
  type AtributoDesenhadoAmazon,
  CALCULO_AMAZON,
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CalculadosFichaAmazon,
  type CampoFichaAmazon,
  type LinhaDesenhadaAmazon,
  type ListaDesenhadaAmazon,
  MOTIVO_JSON_FICHA_AMAZON as M,
  MOTIVO_TEXTO_JSON_AMAZON,
  SITUACAO_CAMPO_AMAZON as S,
  avaliarFichaAmazon,
  camposDoDesenhoAmazon,
  comValorDoCampoAmazon,
  desenharFichaAmazon,
  pendentesDoEnvioAmazon,
  projetarFichaAmazon,
  semItemAmazon,
  valoresConferidosAmazon,
} from './index';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const loja = { type: 'string', enum: [BR.marketplace_id] };
const L = { marketplace_id: BR.marketplace_id };
const PT = { language_tag: 'pt_BR', ...L };
const EN = { language_tag: 'en_US', ...L };

const lista = (properties: Objeto, resto: Objeto = {}, doItem: Objeto = {}) => ({
  type: 'array',
  items: { type: 'object', properties, ...doItem },
  ...resto,
});
const frase = (resto: Objeto = {}, doItem: Objeto = {}) =>
  lista({ value: texto, language_tag: texto, marketplace_id: loja }, resto, doItem);
const UMA = { selectors: ['marketplace_id', 'language_tag'], maxUniqueItems: 1 };

interface Pedido {
  readonly valores?: Objeto;
  readonly ilegiveis?: Parameters<typeof desenharFichaAmazon>[0]['ficha']['ilegiveis'];
  readonly calculados?: CalculadosFichaAmazon;
  readonly aoVivo?: Objeto | null;
  readonly comProblema?: readonly string[];
  readonly grupos?: readonly GrupoDefinicaoAmazon[];
  /** The server waits for nothing: a computed value nobody gave is missing. */
  readonly noServidor?: boolean;
}

/** The calls of the page, in order. */
function desenhar(esquema: Objeto, pedido: Pedido = {}) {
  const { valores = {}, ilegiveis = [], calculados = {}, aoVivo = null } = pedido;
  const projecao = projetarFichaAmazon(esquema, pedido.grupos ?? [], BR);
  const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
  const pendentes = pedido.noServidor ? undefined : pendentesDoEnvioAmazon(calculados);
  const avaliacao = avaliarFichaAmazon(esquema, conferidos, pendentes);
  const comProblema = new Set(pedido.comProblema);
  const ficha = { valores, ilegiveis };
  return desenharFichaAmazon({ projecao, ficha, calculados, avaliacao, aoVivo, comProblema });
}

function atributos(esquema: Objeto, pedido?: Pedido): Record<string, AtributoDesenhadoAmazon> {
  const todos = desenhar(esquema, pedido).flatMap((secao) => secao.atributos);
  return Object.fromEntries(todos.map((dele) => [dele.atributo, dele]));
}

/** The attribute `x` of a schema that has only it. */
function x(esquemaDele: unknown, valor?: unknown, resto: Objeto = {}, pedido: Pedido = {}) {
  const valores = valor === undefined ? {} : { x: valor };
  const { x: dele } = atributos(
    { ...resto, properties: { x: esquemaDele } },
    { valores, ...pedido },
  );
  if (!dele) throw new Error('not drawn');
  return dele;
}

const campos = (dele: AtributoDesenhadoAmazon | undefined) =>
  camposDoDesenhoAmazon(dele?.pecas ?? []);

function unico(dele: AtributoDesenhadoAmazon | undefined): CampoFichaAmazon {
  const [campo, outro] = campos(dele);
  if (!campo || outro) throw new Error('not one field');
  return campo;
}

function aLista(dele: AtributoDesenhadoAmazon): ListaDesenhadaAmazon {
  const [peca] = dele.pecas;
  if (peca?.tipo !== 'lista') throw new Error('not a list');
  return peca;
}

const quais = (linhas: readonly LinhaDesenhadaAmazon[]) =>
  linhas.map(({ caminho, nova }) => `${caminho.join('/')}${nova ? ' nova' : ''}`);
const caixa = (motivo: string) => ({ tipo: 'json', motivo });

describe('one field', () => {
  it('has all the page needs, and its value as stored', () => {
    const value = { ...texto, title: 'Texto', description: 'Curto', examples: ['Algodão'] };
    const rotulo = { title: 'Frase', description: 'De capa' };
    const dele = x(lista({ value }, rotulo, { required: ['value'] }), [{ value: ' oi' }]);
    expect(dele).toMatchObject({
      titulo: 'Frase',
      ajuda: 'De capa',
      calculo: null,
      ilegivel: null,
    });
    expect(aLista(dele)).toMatchObject({ titulo: 'Frase', caminho: ['x'] });
    expect(unico(dele)).toEqual({
      tipo: 'campo',
      id: '/x/0/value',
      atributo: 'x',
      caminho: ['x', 0, 'value'],
      titulo: 'Texto',
      ajuda: 'Curto',
      exemplos: ['Algodão'],
      controle: { tipo: 'texto', formato: null, maxCaracteres: null, maxBytes: null },
      valor: ' oi',
      vazio: false,
      obrigatorio: true,
      recolhido: false,
      travaDepoisDeCriado: false,
      situacao: S.editavel,
    });
  });

  it('a number and its unit are one field; with a number that is a text, they are two', () => {
    const unit = { ...texto, enum: ['g'] };
    const peso = lista({ value: { type: 'number' }, unit, marketplace_id: loja });
    expect(unico(x(peso, [{ value: 1, unit: 'g', ...L }]))).toMatchObject({
      caminho: ['x', 0],
      controle: { tipo: 'numero-unidade' },
      valor: { value: 1, unit: 'g' },
    });
    expect(unico(x(peso)).valor).toBeUndefined();
    // As stored: `null` is not turned into "no value".
    expect(unico(x(peso, [null]))).toMatchObject({
      controle: { tipo: 'numero-unidade' },
      valor: null,
    });
    const semNumero = { value: null, unit: 'g' };
    expect(unico(x(peso, [semNumero]))).toMatchObject({
      controle: { tipo: 'numero-unidade' },
      valor: semNumero,
    });
    expect(campos(x(peso, [{ velha: 1 }]))[0]?.valor).toBeUndefined();
    const torto = campos(x(peso, [{ value: '1', unit: 'g' }]));
    expect(torto.map(({ id, controle, valor }) => [id, controle.tipo, valor])).toEqual([
      ['/x/0/value', 'json', '1'],
      ['/x/0/unit', 'lista', 'g'],
    ]);
  });

  it('a nested object has a frame; one with a single field of its title has none', () => {
    const lado = { type: 'object', title: 'Lado', properties: { value: { type: 'number' } } };
    const caixote = { type: 'object', title: 'Caixa', properties: { a: texto, b: texto } };
    const largura = { type: 'number', title: 'Largura' };
    const outro = { type: 'object', title: 'Outro', properties: { largura } };
    const { pecas } = aLista(x(lista({ lado, outro, caixote }))).linhas[0] ?? { pecas: [] };
    expect(pecas).toMatchObject([
      { tipo: 'campo', titulo: 'Lado' },
      { tipo: 'grupo', titulo: 'Outro', pecas: [{ titulo: 'Largura' }] },
      { tipo: 'grupo', titulo: 'Caixa', pecas: [{ titulo: 'a' }, { titulo: 'b' }] },
    ]);
    expect(pecas[2]).toMatchObject({ caminho: ['x', 0, 'caixote'], obrigatorio: false });
  });
});

describe('a stored value that does not fit is shown, never converted', () => {
  it.each<[string, Objeto, unknown, unknown]>([
    ['a text in a number', { type: 'number' }, '1', caixa(M.valorNaoEncaixa)],
    ['a number in a text', texto, 1, caixa(M.valorNaoEncaixa)],
    ['a text in a yes or no', { type: 'boolean' }, 'true', caixa(M.valorNaoEncaixa)],
    ['a number in a date', { ...texto, format: 'date' }, 20, caixa(M.valorNaoEncaixa)],
    ['a list where there is none', texto, ['a'], caixa(M.valorNaoEncaixa)],
    [
      'a text where an object belongs',
      { type: 'object', properties: { a: texto, b: texto } },
      'a',
      caixa(M.valorNaoEncaixa),
    ],
    ['a text where a list belongs', frase(), 'a', caixa(M.valorNaoEncaixa)],
    ['a number where a list belongs', frase(), 7, caixa(M.valorNaoEncaixa)],
    [
      'a number in a list with free text',
      { anyOf: [texto, { ...texto, enum: ['a'] }] },
      1,
      caixa(M.valorNaoEncaixa),
    ],
    [
      'a text that is not a day',
      { ...texto, format: 'date' },
      '2026-02-30',
      { tipo: 'texto', formato: 'date', maxCaracteres: null, maxBytes: null },
    ],
  ])('%s', (_caso, esquema, valor, controle) => {
    expect(unico(x(esquema, valor))).toMatchObject({ controle, valor, vazio: false });
  });

  it.each<[string, Objeto, unknown, string]>([
    ['a real day', { ...texto, format: 'date' }, '2028-02-29', 'data'],
    ['a value out of the list: the list shows it apart', { ...texto, enum: ['a'] }, 'b', 'lista'],
    ['no answer', { type: 'boolean' }, null, 'sim-nao'],
    ['no', { type: 'boolean' }, false, 'sim-nao'],
  ])('near-miss: %s', (_caso, esquema, valor, controle) => {
    expect(unico(x(esquema, valor))).toMatchObject({ controle: { tipo: controle }, valor });
  });

  it('only the row with the problem is a JSON box', () => {
    const [certa, torta] = campos(x(frase(), [{ value: 'a' }, 'solta']));
    expect(certa).toMatchObject({ caminho: ['x', 0, 'value'], controle: { tipo: 'texto' } });
    expect(torta).toMatchObject({ caminho: ['x', 1], controle: caixa(M.valorNaoEncaixa) });
  });

  it('a nested object of another language is one box, with its selector in sight', () => {
    const tipo = { type: 'object', properties: { value: texto, language_tag: texto } };
    const valor = { value: 'Count', language_tag: 'en_US' };
    const daqui = (dele: unknown) =>
      campos(x(lista({ a: texto, tipo }), [{ a: 'x', tipo: dele }]))[1];
    expect(daqui(valor)).toMatchObject({
      ...{ caminho: ['x', 0, 'tipo'], valor, situacao: S.editavel },
      controle: caixa(M.valorNaoEncaixa),
    });
    expect(daqui({ ...valor, language_tag: 'pt_BR' })?.id).toBe('/x/0/tipo/value');
  });

  it('an unknown key is one small box beside the fields, which keep their controls', () => {
    const nomes = ['a', 'b', 'c', 'd'];
    const properties = Object.fromEntries(nomes.map((nome) => [nome, texto]));
    const dele = campos(x(lista(properties), [{ a: 'x', velha: { z: 1 } }]));
    expect(dele.map(({ controle }) => controle.tipo)).toEqual([
      ...nomes.map(() => 'texto'),
      'json',
    ]);
    expect(dele.at(-1)).toMatchObject({
      caminho: ['x', 0, 'velha'],
      controle: caixa(M.chaveDesconhecida),
      valor: { z: 1 },
      situacao: S.removido,
    });
  });
});

describe('the rows of a list', () => {
  it('one blank row to start, and one more after a row with a value', () => {
    expect(quais(aLista(x(frase())).linhas)).toEqual(['x/0']);
    expect(quais(aLista(x(frase(), [{ value: 'a' }])).linhas)).toEqual(['x/0', 'x/1 nova']);
    // The last row is still blank: a second blank one says nothing.
    expect(quais(aLista(x(frase(), [{ value: 'a' }, PT])).linhas)).toEqual(['x/0', 'x/1']);
  });

  it('the blank row is not one of the fields to fill in', () => {
    const dele = x(frase({}, { required: ['value'] }), [{ value: 'a' }]);
    expect(campos(dele).map(({ id }) => id)).toEqual(['/x/0/value']);
    const nova = aLista(dele).linhas[1]?.pecas[0];
    expect(nova).toMatchObject({ caminho: ['x', 1, 'value'], obrigatorio: false });
  });

  it('a list for one row has no frame and no other row', () => {
    const dela = aLista(x(frase(UMA), [{ value: 'a' }]));
    expect(dela).toMatchObject({ repetida: false, limite: 1 });
    expect(quais(dela.linhas)).toEqual(['x/0']);
    expect(aLista(x(frase({ maxItems: 1 }))).repetida).toBe(false);
    expect(aLista(x(frase({ ...UMA, maxUniqueItems: 2 }))).repetida).toBe(true);
    expect(aLista(x(frase()))).toMatchObject({ repetida: true, limite: null });
  });

  it('the smaller limit counts', () => {
    const limites = (maxUniqueItems: number, maxItems: number) =>
      aLista(x(frase({ ...UMA, maxUniqueItems, maxItems }))).limite;
    expect([limites(2, 1), limites(1, 2)]).toEqual([1, 1]);
  });

  it('two rows stored where one fits: both are drawn, so one can be removed', () => {
    const dela = aLista(x(frase(UMA), [{ value: 'a' }, { value: 'b' }]));
    expect(dela.repetida).toBe(true);
    expect(quais(dela.linhas)).toEqual(['x/0', 'x/1']);
  });

  it('a row of another language is kept apart, and takes a place in the whole list only', () => {
    const valor = [{ value: 'hi', ...EN }];
    const semVaga = aLista(x(frase({ maxItems: 1 }), valor));
    // No room, and still a row to type in: then the walk asks to remove one.
    expect(quais(semVaga.linhas)).toEqual(['x/1']);
    expect(semVaga).toMatchObject({
      limite: 0,
      mantidas: [{ caminho: ['x', 0], valor: valor[0] }],
    });
    expect(aLista(x(frase(UMA), valor)).limite).toBe(1);
    expect(aLista(x(frase({ maxItems: 1 }), [...valor, EN])).limite).toBe(0);
    // Two rows fit, and one is taken: still a list.
    expect(aLista(x(frase({ maxItems: 2 }), valor))).toMatchObject({ repetida: true, limite: 1 });

    const cheia = [...valor, { value: 'oi', ...PT }];
    const linhas = quais(aLista(x(frase({ maxItems: 3 }), cheia)).linhas);
    expect(linhas).toEqual(['x/1', 'x/2 nova']);
    expect(quais(aLista(x(frase({ maxItems: 2 }), cheia)).linhas)).toEqual(['x/1']);
  });

  it('and so is one of another store or of another currency', () => {
    const outraLoja = { value: 'a', language_tag: 'pt_BR', marketplace_id: 'OUTRA' };
    expect(aLista(x(frase(), [outraLoja])).mantidas).toEqual([
      { caminho: ['x', 0], valor: outraLoja },
    ]);
    const preco = lista({ value: { type: 'number' }, currency: { ...texto, enum: [BR.currency] } });
    const emDolar = { value: 1, currency: 'USD' };
    expect(aLista(x(preco, [emDolar])).mantidas).toEqual([{ caminho: ['x', 0], valor: emDolar }]);
  });
});

describe('what is required', () => {
  const exige = { required: ['value'] };
  const exigeX = { required: ['x'] };
  const marcados = (dele: AtributoDesenhadoAmazon) =>
    campos(dele).flatMap(({ id, obrigatorio }) => (obrigatorio ? [id] : []));

  it('one value is enough: in the row that has it, or in the first when none has', () => {
    const um = frase();
    expect(marcados(x(um, undefined, exigeX))).toEqual(['/x/0/value']);
    expect(marcados(x(um, [{ value: 'a' }], exigeX))).toEqual(['/x/0/value']);
    expect(marcados(x(um, [{ value: 'a' }, PT], exigeX))).toEqual(['/x/0/value']);
    expect(marcados(x(um, [PT, { value: 'a' }], exigeX))).toEqual(['/x/1/value']);
    expect(marcados(x(um, [{ value: 'hi', ...EN }, { value: 'a' }], exigeX))).toEqual([
      '/x/1/value',
    ]);
    // Amazon has an answer already, in another language: a mark would ask for a row too many.
    expect(marcados(x(frase({ maxItems: 1 }, exige), [{ value: 'hi', ...EN }], exigeX))).toEqual(
      [],
    );
    // Nobody asks for it.
    expect(marcados(x(um, [{ value: 'a' }]))).toEqual([]);
    expect(marcados(x(frase({}, exige)))).toEqual([]);
  });

  it('a list inside a required object, the same', () => {
    const item = lista({ a: lista({ value: texto }), b: texto }, {}, { required: ['a'] });
    expect(marcados(x(item, undefined, exigeX))).toEqual(['/x/0/a/0/value']);
    expect(marcados(x(item, [{ a: [{ value: 'v' }, {}] }], exigeX))).toEqual(['/x/0/a/0/value']);
  });

  it('the first row of a required attribute, and any row with something in it', () => {
    const duas = lista({ value: texto, tom: texto }, {}, exige);
    expect(marcados(x(duas, undefined, { required: ['x'] }))).toEqual(['/x/0/value']);
    // Optional and empty: nobody has to fill it in.
    expect(marcados(x(duas))).toEqual([]);
    // A stored blank row between others is sent as it is, so the walk asks for its value too.
    expect(marcados(x(duas, [{ tom: 'a' }, {}]))).toEqual(['/x/0/value', '/x/1/value']);
    expect(marcados(x(duas, [{ value: 'a' }, { tom: 'b' }]))).toEqual(['/x/0/value', '/x/1/value']);
  });

  it('goes down only through what is required too', () => {
    const dentro = { type: 'object', properties: { a: texto, b: texto }, required: ['a'] };
    const item = lista({ certo: dentro, talvez: dentro }, {}, { required: ['certo'] });
    const dele = campos(x(item, undefined, { required: ['x'] }));
    expect(dele.map(({ id, obrigatorio }) => [id, obrigatorio])).toEqual([
      ['/x/0/certo/a', true],
      ['/x/0/certo/b', false],
      ['/x/0/talvez/a', false],
      ['/x/0/talvez/b', false],
    ]);
  });

  it('the only field of a required object is required, also when Amazon does not say so', () => {
    expect(unico(x(frase(), undefined, { required: ['x'] })).obrigatorio).toBe(true);
    expect(unico(x(frase())).obrigatorio).toBe(false);
    // Only wrong, or one of several answers: not required.
    const comErrado = { type: 'object', properties: { a: { ...texto, maxLength: 1 }, b: texto } };
    expect(marcados(x(comErrado, { a: 'ab' }))).toEqual([]);
    const escolha = { ...comErrado, anyOf: [{ required: ['a'] }, { required: ['b'] }] };
    expect(marcados(x(escolha, {}))).toEqual([]);
    // A name only a condition asks for is not a second way to fill it in.
    const seValue = { if: { required: ['value'] }, then: { required: ['extra'] } };
    const comExtra = lista({ value: texto }, {}, seValue);
    expect(marcados(x(comExtra, undefined, exigeX))).toEqual(['/x/0/value']);
    expect(marcados(x(comExtra))).toEqual([]);
  });

  it('an object or a list with only optional fields has the mark itself', () => {
    const medidas = { type: 'object', properties: { a: texto, b: texto } };
    const item = { tom: texto, medidas, telas: lista({ a: texto, b: texto }) };
    const marcas = (exigidos: string[], valor?: unknown) => {
      const dele = x(lista(item, {}, { required: exigidos }), valor);
      const [linha] = aLista(dele).linhas;
      expect(marcados(dele)).toEqual([]);
      return linha?.pecas.map((peca) => peca.obrigatorio);
    };
    const comTom = [{ tom: 'v' }];
    expect(marcas(['medidas', 'telas'], comTom)).toEqual([false, true, true]);
    expect(marcas(['medidas'], comTom)).toEqual([false, true, false]);
    // Filled in, it is still required; in an optional and empty row, nothing is.
    expect(marcas(['medidas'], [{ medidas: { a: 'v' } }])).toEqual([false, true, false]);
    expect(marcas(['medidas', 'telas'])).toEqual([false, false, false]);
  });

  it('a condition inside the item, and one at the root that reaches inside', () => {
    const seTom = { if: { required: ['tom'] }, then: { required: ['value'] } };
    const dentro = campos(x(lista({ value: texto, tom: texto }, {}, seTom), [{ tom: 'a' }]));
    expect(dentro.map(({ obrigatorio }) => obrigatorio)).toEqual([true, false]);

    const daRaiz = {
      if: { required: ['y'] },
      then: { properties: { x: { items: { required: ['value'] } } } },
      properties: { x: lista({ value: texto, tom: texto }), y: texto },
    };
    const valores = { x: [{ tom: 'a' }], y: 'b' };
    expect(campos(atributos(daRaiz, { valores }).x)[0]?.obrigatorio).toBe(true);
    const semY = { valores: { x: valores.x } };
    expect(campos(atributos(daRaiz, semY).x)[0]?.obrigatorio).toBe(false);
  });

  it('a number with no unit: the one control for the two is required', () => {
    const peso = lista(
      { value: { type: 'number' }, unit: { ...texto, enum: ['g'] } },
      {},
      { required: ['value', 'unit'] },
    );
    expect(unico(x(peso, [{ value: 1 }])).obrigatorio).toBe(true);
    expect(unico(x(peso)).obrigatorio).toBe(false);
  });

  it('the attribute says why', () => {
    const condicao = { if: { required: ['y'] }, then: { required: ['x'] } };
    const { x: dele } = atributos(
      { ...condicao, properties: { x: texto, y: texto } },
      { valores: { y: 'a' } },
    );
    expect(dele?.obrigatorio).toEqual({ motivo: 'condicao', porCausaDe: ['y'] });
    expect(x(texto).obrigatorio).toBeNull();
  });
});

describe('what Amazon hides is folded, never left out', () => {
  const oculto = { ...texto, hidden: true };
  const estado = (dele: AtributoDesenhadoAmazon | undefined) => [
    dele?.recolhido,
    campos(dele).map(({ recolhido }) => recolhido),
  ];

  it('optional and empty: folded', () => {
    expect(estado(x(oculto))).toEqual([true, [true]]);
    expect(estado(x(texto))).toEqual([false, [false]]);
    expect(estado(x(lista({ value: oculto })))).toEqual([true, [true]]);
  });

  it.each<[string, () => AtributoDesenhadoAmazon]>([
    ['required', () => x(oculto, undefined, { required: ['x'] })],
    ['filled in', () => x(oculto, 'a')],
    ['filled in with no', () => x({ type: 'boolean', hidden: true }, false)],
    ['wrong', () => x({ ...oculto, maxLength: 1 }, 'ab')],
    [
      'named by one of the issues Amazon sent',
      () => x(oculto, undefined, {}, { comProblema: ['x'] }),
    ],
    [
      'one of the names an error offers',
      () => x(oculto, undefined, { anyOf: [{ required: ['x'] }, { required: ['y'] }] }),
    ],
    [
      'stored as a text that cannot be read',
      () => {
        const ilegivel = { atributo: 'x', motivo: MOTIVO_TEXTO_JSON_AMAZON.sintaxe, bruto: '{' };
        return x(oculto, undefined, {}, { ilegiveis: [ilegivel] });
      },
    ],
  ])('%s: open', (_caso, dele) => {
    expect(estado(dele())).toEqual([false, [false]]);
  });

  it('it opens when a condition starts to ask for it, and folds again when it stops', () => {
    const esquema = {
      properties: { x: oculto, y: texto },
      if: { required: ['y'] },
      then: { required: ['x'] },
    };
    expect(atributos(esquema, { valores: { y: 'a' } }).x?.recolhido).toBe(false);
    expect(atributos(esquema).x?.recolhido).toBe(true);
  });

  it('a list that needs one more item has an open blank row, also when Amazon hides it', () => {
    const itens = { type: 'object', properties: { value: texto } };
    const lista = { type: 'array', hidden: true, items: itens };
    const linhas = (resto: Objeto, valor: readonly unknown[]) =>
      aLista(x({ ...lista, ...resto }, valor)).linhas.map(({ nova, pecas }) => [
        nova,
        ...camposDoDesenhoAmazon(pecas).map(({ recolhido }) => recolhido),
      ]);
    const um = [{ value: 'a' }];
    expect(linhas({ minItems: 2 }, um)).toEqual([
      [false, false],
      [true, false],
    ]);
    // A blank row that is in the draft already.
    expect(linhas({ contains: { required: ['value'], const: 1 } }, [...um, {}])).toEqual([
      [false, false],
      [false, false],
    ]);
    // Nothing asks for more: folded.
    expect(linhas({}, um)).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  it('a locked field, or one nobody describes, is no place to type: the hidden ones open', () => {
    const a = { ...texto, hidden: true };
    const recolhidos = (dele: AtributoDesenhadoAmazon) =>
      campos(dele).flatMap(({ id, recolhido }) => (recolhido ? [id] : []));
    const fechado = { type: 'object', properties: { a, b: a }, additionalProperties: false };
    const g = { ...fechado, required: ['sumido'] };
    const pede = { type: 'object', required: ['g'], properties: { g, c: texto } };
    expect(recolhidos(x(pede, { c: 'b' }))).toEqual([]);
    expect(recolhidos(x(pede))).toEqual(['/x/g/a', '/x/g/b']);
    // One row too many, and both are on Amazon already: their values cannot change.
    const travado = { ...texto, editable: false };
    const linha = { type: 'object', properties: { value: travado, a } };
    const valor = [{ value: 'b' }, { value: 'c' }];
    const naAmazon = { aoVivo: { x: valor } };
    const daLista = { type: 'array', items: linha };
    expect(recolhidos(x(daLista, valor, {}, naAmazon))).toContain('/x/0/a');
    const aMais = x({ ...daLista, maxItems: 1 }, valor, {}, naAmazon);
    expect(recolhidos(aMais)).toEqual([]);
    // Still locked, after it was drawn again.
    const situacoes = campos(aMais).map(({ id, situacao }) => [id, situacao]);
    expect(situacoes.filter(([id]) => id?.endsWith('/value'))).toEqual([
      ['/x/0/value', 'travado'],
      ['/x/1/value', 'travado'],
    ]);
  });

  it('a required value that is locked stays locked', () => {
    const travado = { ...texto, editable: false };
    const situacoes = (no: Objeto, valor: unknown) =>
      campos(x(no, valor, { required: ['x'] }, { aoVivo: { x: valor } })).map(
        ({ situacao }) => situacao,
      );
    expect(situacoes(travado, 'a')).toEqual(['travado']);
    expect(situacoes(lista({ value: travado }), [{ value: 'a' }])).toEqual(['travado']);
    // Nothing is missing, so what Amazon hides beside it stays folded.
    const comOculto = lista({ value: travado, b: { ...texto, hidden: true } });
    const valor = [{ value: 'a' }];
    const dele = x(comOculto, valor, { required: ['x'] }, { aoVivo: { x: valor } });
    expect(estado(dele)).toEqual([false, [false, true]]);
  });

  it('in the blank row of a list that needs one more item, one open field is enough', () => {
    const itens = { type: 'object', properties: { a: texto, b: { ...texto, hidden: true } } };
    const { linhas } = aLista(x({ type: 'array', minItems: 2, items: itens }, [{ a: 'v' }]));
    const [, nova] = linhas.map(({ pecas }) =>
      camposDoDesenhoAmazon(pecas).map(({ recolhido }) => recolhido),
    );
    expect(nova).toEqual([false, true]);
    // One nobody describes is no place to type: the hidden one opens.
    const g = {
      type: 'object',
      properties: { b: itens.properties.b },
      additionalProperties: false,
    };
    const pede = { ...g, if: { required: ['z'] }, then: { required: ['sumido'] } };
    const [, outra] = aLista(x({ type: 'array', minItems: 2, items: pede }, [{ b: 'v' }])).linhas;
    expect(camposDoDesenhoAmazon(outra?.pecas ?? []).map((c) => [c.situacao, c.recolhido])).toEqual(
      [
        ['editavel', false],
        ['indisponivel', false],
      ],
    );
  });

  it('inside an open attribute, only the hidden and empty fields are folded', () => {
    const item = lista({ a: texto, b: oculto, c: oculto });
    expect(estado(x(item, [{ c: 'x' }]))).toEqual([false, [false, true, false]]);
    const seA = { if: { required: ['a'] }, then: { required: ['b'] } };
    const pedido = x(lista({ a: texto, b: oculto }, {}, seA), [{ a: 'x' }]);
    expect(estado(pedido)).toEqual([false, [false, false]]);
  });

  it('an object, a list or a row that is asked for or wrong is open, with a visible field beside it', () => {
    const medidas = { type: 'object', hidden: true, properties: { a: texto, b: texto } };
    const tipos = { type: 'array', hidden: true, items: texto };
    const doItem = (resto: Objeto) => lista({ tom: texto, medidas, tipos }, {}, resto);
    const abertos = (dele: AtributoDesenhadoAmazon) =>
      campos(dele).flatMap(({ id, recolhido }) => (recolhido ? [] : [id]));
    const soTom = [{ tom: 'v' }];
    expect(abertos(x(doItem({}), soTom))).toEqual(['/x/0/tom']);
    const dasMedidas = ['/x/0/tom', '/x/0/medidas/a', '/x/0/medidas/b'];
    expect(abertos(x(doItem({ required: ['medidas'] }), soTom))).toEqual(dasMedidas);
    const seTom = { if: { required: ['tom'] }, then: { required: ['medidas'] } };
    expect(abertos(x(doItem(seTom), soTom))).toEqual(dasMedidas);
    const vazio = x(doItem({ required: ['medidas'] }), undefined, { required: ['x'] });
    expect(abertos(vazio)).toEqual(dasMedidas);
    const dosTipos = ['/x/0/tom', '/x/0/tipos/0'];
    expect(abertos(x(doItem({ required: ['tipos'] }), soTom))).toEqual(dosTipos);
    // A row an error names, with nothing in sight in it.
    const oculta = lista({ a: oculto, b: oculto }, {}, { enum: [{ a: 'v' }] });
    expect(abertos(x(oculta, [{ a: 'v' }, {}]))).toEqual(['/x/0/a', '/x/1/a', '/x/1/b']);
    expect(abertos(x(lista({ a: oculto, b: oculto }), [{ a: 'v' }, {}]))).toEqual(['/x/0/a']);
  });

  it('an issue of Amazon opens every field of its attribute', () => {
    const item = lista({ a: texto, b: oculto });
    expect(estado(x(item, [{ a: 'x' }]))).toEqual([false, [false, true]]);
    const comProblema = { comProblema: ['x'] };
    expect(estado(x(item, [{ a: 'x' }], {}, comProblema))).toEqual([false, [false, false]]);
  });

  it('an open attribute is never a title with everything under it folded', () => {
    const item = lista({ a: oculto, b: oculto }, { minItems: 1 });
    expect(estado(x(item, undefined, { required: ['x'] }))).toEqual([false, [false, false]]);
  });

  it('an error with no value to point at opens every attribute it names', () => {
    const escondido = { ...texto, hidden: true };
    const properties = { a: escondido, b: escondido, c: escondido };
    const semB = { properties, if: { not: { required: ['b'] } }, then: { not: {} } };
    const recolhidos = (esquema: Objeto) =>
      Object.values(atributos(esquema, { valores: { a: '1' } }))
        .filter(({ recolhido }) => recolhido)
        .map(({ atributo }) => atributo);
    // `b` is empty and only its condition speaks of it: it is where the person can act.
    expect(recolhidos(semB)).toEqual(['c']);
    expect(recolhidos({ properties })).toEqual(['b', 'c']);
  });

  it('one way of two, inside an item: every key of both is open', () => {
    const um = { anyOf: [{ required: ['a', 'e'] }, { required: ['b'] }] };
    const item = lista({ a: oculto, b: oculto, c: oculto, d: texto, e: oculto }, {}, um);
    expect(estado(x(item, [{ d: 'x' }]))).toEqual([false, [false, false, true, false, false]]);
  });
});

describe('what is drawn', () => {
  const grupo = { id: 'g', titulo: 'Grupo', descricao: 'Uma ajuda', atributos: ['a'] };
  const secoes = (esquema: Objeto, pedido: Pedido = {}) =>
    desenhar(esquema, { grupos: [grupo], ...pedido }).map((secao) => [
      secao.id,
      secao.atributos.map(({ atributo }) => atributo),
    ]);

  it('the sections of the form, then what the product type does not have', () => {
    const esquema = { properties: { a: texto, b: texto } };
    expect(secoes(esquema)).toEqual([
      ['g', ['a']],
      ['outros', ['b']],
    ]);
    expect(secoes(esquema, { valores: { velho: 1 } })).toEqual([
      ['g', ['a']],
      ['outros', ['b', 'velho']],
    ]);
    // `Outros` is made when the form has none.
    const soA = { properties: { a: texto } };
    expect(secoes(soA)).toEqual([['g', ['a']]]);
    expect(secoes(soA, { valores: { velho: 1 } })).toEqual([
      ['g', ['a']],
      ['outros', ['velho']],
    ]);
    expect(desenhar(esquema, { grupos: [grupo] })[0]).toMatchObject({
      titulo: 'Grupo',
      descricao: 'Uma ajuda',
    });
  });

  it('a stored attribute the type does not have: read only, to discard', () => {
    const { velho } = atributos({ properties: {} }, { valores: { velho: [{ a: 1 }] } });
    expect(unico(velho)).toMatchObject({
      controle: caixa(M.semEsquema),
      valor: [{ a: 1 }],
      situacao: S.removido,
    });
    const ilegivel = { atributo: 'torto', motivo: MOTIVO_TEXTO_JSON_AMAZON.sintaxe, bruto: '{' };
    const { torto } = atributos({ properties: {} }, { ilegiveis: [ilegivel] });
    expect(torto).toMatchObject({ ilegivel, recolhido: false });
    expect(unico(torto).situacao).toBe(S.removido);
  });

  it('a text that cannot be read: an empty field to fill in again', () => {
    const ilegivel = { atributo: 'x', motivo: MOTIVO_TEXTO_JSON_AMAZON.naoCanonico, bruto: '{ }' };
    const dele = x(texto, undefined, {}, { ilegiveis: [ilegivel] });
    expect(dele.ilegivel).toBe(ilegivel);
    expect(unico(dele)).toMatchObject({ valor: undefined, vazio: true, situacao: S.editavel });
  });

  it('a name with no schema is there only while something speaks of it', () => {
    const seB = { properties: { b: texto }, if: { required: ['b'] }, then: { required: ['s'] } };
    expect(Object.keys(atributos(seB))).toEqual(['b']);
    const pedida = atributos(seB, { valores: { b: 'x' } }).s;
    expect(unico(pedida)).toMatchObject({
      controle: caixa(M.semEsquema),
      situacao: S.editavel,
      obrigatorio: true,
    });
    const guardada = atributos(seB, { valores: { s: 1 } }).s;
    expect(unico(guardada)).toMatchObject({ valor: 1, situacao: S.editavel, obrigatorio: false });
    // Named by an error, or by one of the issues Amazon sent.
    const umDos = { anyOf: [{ required: ['s'] }, { required: ['t'] }] };
    expect(Object.keys(atributos(umDos))).toEqual(['s', 't']);
    expect(Object.keys(atributos(seB, { comProblema: ['s'] }))).toEqual(['b', 's']);
    // The near-miss: an issue about a name this form knows nothing of. Its text says it.
    expect(Object.keys(atributos(seB, { comProblema: ['nada'] }))).toEqual(['b']);
  });

  it('a JSON box for any other reason is always there, and can be the only field', () => {
    for (const [torto, motivo] of [
      [{}, M.semTipo],
      [{ type: ['string', 'number'] }, M.variosTipos],
      [{ $ref: '#/$defs/nada' }, M.referencia],
    ] as const) {
      expect(unico(x(torto))).toMatchObject({ controle: caixa(motivo), situacao: S.editavel });
      const soEle = x(lista({ value: torto }), undefined, { required: ['x'] });
      expect(unico(soEle)).toMatchObject({ controle: caixa(motivo), obrigatorio: true });
    }
  });

  it('a name that only a rule reads: nothing to fill in, and nothing to discard', () => {
    const umDos = {
      anyOf: [{ properties: { y: { const: 1 } }, required: ['x'] }, { required: ['z'] }],
    };
    const { y } = atributos({ ...umDos, properties: { x: texto } });
    expect(unico(y)).toMatchObject({ valor: undefined, situacao: S.indisponivel });
  });

  it('the same where the object is closed: a notice, and a stored value can be discarded', () => {
    const fechado = { required: ['s'], additionalProperties: false };
    expect(unico(atributos(fechado).s)).toMatchObject({
      situacao: S.indisponivel,
      obrigatorio: true,
    });
    expect(unico(atributos(fechado, { valores: { s: 1 } }).s).situacao).toBe(S.removido);
    const linha = lista({ a: texto }, {}, fechado);
    expect(campos(x(linha, [{ a: 'x' }]))[1]).toMatchObject({
      ...{ id: '/x/0/s', situacao: S.indisponivel, obrigatorio: true },
    });
    expect(campos(x(linha, [{ a: 'x', s: 1 }]))[1]?.situacao).toBe(S.removido);
  });
});

describe('what the ERP computes', () => {
  const properties = {
    item_package_weight: lista({ value: { type: 'number' } }),
    parentage_level: frase(),
  };

  it('is read only, with the value when it is known', () => {
    const calculados = { parentage_level: [{ value: 'child', ...PT }] };
    const digitado = { parentage_level: 'digitado', item_package_weight: [{ value: 1 }] };
    const daqui = atributos({ properties }, { valores: digitado, calculados });
    expect(daqui.parentage_level?.calculo).toBe(CALCULO_AMAZON.parentesco);
    expect(unico(daqui.parentage_level)).toMatchObject({ valor: 'child', situacao: S.calculado });
    expect(aLista(daqui.parentage_level as AtributoDesenhadoAmazon).linhas).toHaveLength(1);
    // The typed one is never sent, so it is not shown as if it were.
    expect(unico(daqui.item_package_weight)).toMatchObject({
      ...{ valor: undefined, vazio: true, situacao: S.calculado },
    });
  });

  it('says when something is stored under its name, readable or not', () => {
    const sobra = (pedido: Pedido) => atributos({ properties }, pedido).item_package_weight?.sobra;
    expect(sobra({})).toBe(false);
    expect(sobra({ valores: { item_package_weight: 1 } })).toBe(true);
    const motivo = MOTIVO_TEXTO_JSON_AMAZON.sintaxe;
    const ilegivel = { atributo: 'item_package_weight', motivo, bruto: '{' };
    expect(sobra({ ilegiveis: [ilegivel] })).toBe(true);
    expect(x(texto, 'a').sobra).toBe(false);
  });

  it('is open while something is stored under a hidden name, so it can be discarded', () => {
    const escondido = { properties: { item_package_weight: { ...frase(), hidden: true } } };
    const dele = (valores: Objeto) => atributos(escondido, { valores }).item_package_weight;
    expect(dele({})).toMatchObject({ sobra: false, recolhido: true });
    expect(dele({ item_package_weight: [{ value: 'a' }] })).toMatchObject({
      ...{ sobra: true, recolhido: false },
    });
    expect(unico(dele({ item_package_weight: [{ value: 'a' }] })).recolhido).toBe(false);
  });

  it('is asked of nobody on the page, and is missing on the server', () => {
    const esquema = { properties, required: ['item_package_weight', 'purchasable_offer'] };
    const naPagina = atributos(esquema);
    expect(naPagina.item_package_weight).toMatchObject({ obrigatorio: null, recolhido: false });
    // Not described and not asked for: nothing to draw.
    expect(naPagina.purchasable_offer).toBeUndefined();
    const noServidor = atributos(esquema, { noServidor: true });
    for (const nome of esquema.required) {
      expect(unico(noServidor[nome])).toMatchObject({ situacao: S.calculado, obrigatorio: true });
    }
  });
});

describe('what Amazon does not let change', () => {
  const fixo = frase({ editable: false });
  const situacoes = (valor: unknown, aoVivo: Objeto | null) =>
    campos(x(fixo, valor, {}, { aoVivo })).map(({ situacao }) => situacao);
  const vivo = { x: [{ value: 'A', ...PT }] };

  it('is locked only when this very value is already there', () => {
    expect(situacoes([{ value: 'A' }], vivo)).toEqual([S.travado]);
    expect(situacoes([{ value: 'B' }], vivo)).toEqual([S.editavel]);
    expect(situacoes([{ value: 'a' }], vivo)).toEqual([S.editavel]);
    expect(situacoes(undefined, vivo)).toEqual([S.editavel]);
    expect(situacoes([{ value: 'A' }], { x: [] })).toEqual([S.editavel]);
    expect(situacoes([{ value: 'A' }], {})).toEqual([S.editavel]);
    expect(situacoes([{ value: 'A' }], null)).toEqual([S.editavel]);
    expect(situacoes([{ value: 'A' }], { x: [{ value: 'A', ...EN }] })).toEqual([S.editavel]);
    const livre = x(frase(), [{ value: 'A' }], {}, { aoVivo: vivo });
    expect(unico(livre)).toMatchObject({ travaDepoisDeCriado: false, situacao: S.editavel });
    // Before the listing exists, the page can already say what will lock.
    expect(unico(x(fixo, [{ value: 'A' }])).travaDepoisDeCriado).toBe(true);
  });

  it('a number with its unit is one value', () => {
    const unit = { ...texto, enum: ['g', 'kg'] };
    const peso = lista({ value: { type: 'number' }, unit }, { editable: false });
    const situacao = (valor: unknown) =>
      unico(x(peso, [valor], {}, { aoVivo: { x: [{ value: 1, unit: 'g' }] } })).situacao;
    expect(situacao({ unit: 'g', value: 1 })).toBe(S.travado);
    expect(situacao({ value: 1, unit: 'kg' })).toBe(S.editavel);
    // Also when Amazon says it of the number alone.
    const soNumero = lista({ value: { type: 'number', editable: false }, unit });
    const igual = [{ value: 1, unit: 'g' }];
    expect(unico(x(soNumero, igual, {}, { aoVivo: { x: igual } })).situacao).toBe(S.travado);
  });

  it('a computed value stays computed', () => {
    const variation_theme = 'COLOR';
    const daqui = atributos(
      { properties: { variation_theme: { ...texto, editable: false } } },
      { calculados: { variation_theme }, aoVivo: { variation_theme } },
    );
    expect(unico(daqui.variation_theme).situacao).toBe(S.calculado);
  });

  it('a row removed above does not unlock it, and a second equal row is not locked', () => {
    const dois = { x: [{ value: 'Z' }, { value: 'A' }] };
    expect(situacoes([{ value: 'A' }], dois)).toEqual([S.travado]);
    expect(situacoes([{ value: 'A' }, { value: 'A' }], vivo)).toEqual([S.travado, S.editavel]);
    expect(situacoes([{ value: 'Z' }, { value: 'A' }], dois)).toEqual([S.travado, S.travado]);
  });

  it('the same text in another field is another value', () => {
    const item = lista({ a: { ...texto, editable: false }, b: { ...texto, editable: false } });
    const dele = x(item, [{ a: 'X', b: 'X' }], {}, { aoVivo: { x: [{ b: 'X' }] } });
    expect(campos(dele).map(({ situacao }) => situacao)).toEqual([S.editavel, S.travado]);
    const lado = { type: 'object', properties: { value: { ...texto, editable: false } } };
    const dois = [{ a: { value: 'X' }, b: { value: 'X' } }];
    const aoVivo = { x: [{ b: { value: 'X' } }] };
    const lados = campos(x(lista({ a: lado, b: lado }), dois, {}, { aoVivo }));
    expect(lados.map(({ situacao }) => situacao)).toEqual([S.editavel, S.travado]);
  });
});

describe('from the page and back', () => {
  it.each<[string, Objeto]>([
    ['maxItems', { maxItems: 1 }],
    ['maxUniqueItems', { selectors: ['marketplace_id'], maxUniqueItems: 1 }],
  ])(
    'one `en_US` row where one fits (%s): type, see the error, remove it, no error',
    (regra, um) => {
      const esquema = { properties: { x: frase(um) } };
      const projecao = projetarFichaAmazon(esquema, [], BR);
      const erros = (valor: unknown) =>
        avaliarFichaAmazon(esquema, { x: valor }).erros.map((erro) => erro.regra);
      const guardado = [{ value: 'hi', ...EN }];

      const [campo] = campos(x(esquema.properties.x, guardado));
      const digitado = comValorDoCampoAmazon(projecao, guardado, campo?.caminho ?? [], 'oi');
      expect(digitado).toEqual([...guardado, { value: 'oi', ...PT }]);
      expect(erros(digitado)).toEqual([regra]);

      const [mantida] = aLista(x(esquema.properties.x, digitado)).mantidas;
      const depois = semItemAmazon(projecao, digitado, mantida?.caminho ?? []);
      expect(depois).toEqual([{ value: 'oi', ...PT }]);
      expect(erros(depois)).toEqual([]);
    },
  );
});
