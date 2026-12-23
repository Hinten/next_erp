/** Amazon's stored answers as rows: which attribute, where a click leads, and what counts. */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  avaliarFichaAmazon,
  contarProblemasAmazon,
  juntarProblemasAmazon,
  problemasDaAmazon,
  problemasDoErpAmazon,
  problemasLocaisAmazon,
  projetarFichaAmazon,
} from './index';

type Objeto = Record<string, unknown>;
type Entrada = Parameters<typeof problemasDaAmazon>[0];

const texto = { type: 'string' };
const lista = (title: string, properties: Objeto) => ({
  ...{ title, type: 'array' },
  items: {
    type: 'object',
    properties: { ...properties, marketplace_id: { enum: [BR.marketplace_id] } },
  },
});
const ESQUEMA = {
  properties: {
    cor: lista('Cor', { value: texto }),
    tecido: lista('Tecido', {
      value: texto,
      trama: { title: 'Trama', type: 'string' },
      cor: texto,
    }),
    forro: lista('Forro', { value: texto, fio: { title: 'Fio', type: 'string' } }),
    manga: lista('Manga', { fio: { title: 'Fio', type: 'string' } }),
    punho: lista('Punho', { dobra: lista('Dobra', { value: texto, dobra: texto, fecho: texto }) }),
    altura: {
      ...{ title: 'Altura', type: 'object' },
      properties: { value: { type: 'number' }, unit: { type: 'string', enum: ['cm'] } },
    },
    purchasable_offer: lista('Oferta', { our_price: lista('Preço', { value: texto }) }),
    main_product_image_locator: lista('Foto', { value: texto }),
    variation_theme: lista('Tema', { name: texto }),
    child_parent_sku_relationship: lista('Relação', { parent_sku: texto }),
  },
};
const projecao = projetarFichaAmazon(ESQUEMA, [], BR);
const de = (value: string) => [{ value }];

const ler = (
  issues: readonly unknown[],
  mudancas: Partial<Entrada> & { valores?: Objeto } = {},
) => {
  const { valores = {}, ...resto } = mudancas;
  return problemasDaAmazon({
    ...{ chave: 's1', produtoId: 'p1', principalId: null, donos: { preco: null, foto: null } },
    ...{ projecao, ficha: { valores, ilegiveis: [] }, issues },
    ...{ mudados: new Set<string>(), respostaAntiga: false, ...resto },
  });
};
const issue = (attributeNames: readonly string[], categories: readonly string[], outros = {}) => ({
  ...{ code: '1', message: 'Text of Amazon', severity: 'ERROR', attributeNames, categories },
  ...outros,
});
/** `title | text | where` of each row. */
const linhas = (...parametros: Parameters<typeof ler>) =>
  ler(...parametros).map(({ comoCorrigir, destino, titulo }) => {
    const onde = destino.tipo === 'campo' ? destino.lugares.map((lugar) => lugar.join('/')) : [];
    const campo = destino.tipo === 'cabecalho' ? [destino.campo] : onde;
    const oQue = destino.tipo === 'produto' ? [destino.calculo] : campo;
    return [titulo, comoCorrigir, [destino.tipo, ...oQue].join(' ')].join(' | ');
  });

it('a whole row', () => {
  expect(ler([issue(['tecido'], ['INVALID_ATTRIBUTE'])], { valores: { tecido: de('x') } })).toEqual(
    [
      {
        ...{
          id: '["s1","amazon","1","Text of Amazon","campo","","tecido"]',
          chave: 's1',
          chaves: ['s1'],
        },
        tipo: 'amazon',
        ...{ nivel: 'erro', falta: false, superado: false, atributos: ['tecido'], ordem: 1 },
        secao: { id: 'outros', titulo: 'Outros' },
        titulo: 'Tecido',
        destino: { tipo: 'campo', lugares: [['tecido']], preencher: false },
        comoCorrigir: 'Confira o valor de «Tecido».',
        amazon: [{ mensagem: 'Text of Amazon', codigo: '1', nivel: 'erro' }],
      },
    ],
  );
});

describe('which attribute', () => {
  it.each<[string, readonly string[], string]>([
    ['an attribute', ['tecido'], 'Tecido | Confira o valor de «Tecido». | campo tecido'],
    [
      'a field that one attribute has',
      ['trama'],
      'Tecido | Confira o valor de «Tecido». | campo tecido',
    ],
    ['a field deeper in it', ['our_price'], 'Oferta | Corrija o preço no produto. | produto preco'],
    ['twice in the same one', ['dobra'], 'Punho | Confira o valor de «Punho». | campo punho'],
    ['deeper still', ['fecho'], 'Punho | Confira o valor de «Punho». | campo punho'],
    ['in one control', ['unit'], 'Altura | Confira o valor de «Altura». | campo altura'],
    [
      'an attribute, and a field of another one',
      ['cor'],
      'Cor | Confira o valor de «Cor». | campo cor',
    ],
    ['a field that two attributes have', ['fio'], 'fio | null | nao-localizado'],
    ['a name nobody knows', ['sumido'], 'sumido | null | nao-localizado'],
    ['another case is another name', ['Tecido'], 'Tecido | null | nao-localizado'],
    ['a selector', ['marketplace_id'], 'marketplace_id | null | nao-localizado'],
    [
      'names of every object',
      ['constructor', '__proto__'],
      'constructor, __proto__ | null | nao-localizado',
    ],
    [
      'two, and one unknown',
      ['cor', 'sumido', 'trama'],
      'Cor, Tecido, sumido | Confira o valor de «Cor» e «Tecido». | campo cor tecido',
    ],
    [
      'the attribute and a field of it',
      ['tecido', 'trama'],
      'Tecido | Confira o valor de «Tecido». | campo tecido',
    ],
  ])('%s', (_caso, nomes, esperado) => {
    const [linha = ''] = linhas([issue(nomes, ['INVALID_ATTRIBUTE'])]);
    expect(linha.replace(' |  | ', ' | null | ')).toBe(esperado);
  });

  it('a selector that one attribute shows as a field and others do not is of nobody', () => {
    const lingua = { language_tag: { type: 'string', enum: ['en_US'] }, value: texto };
    const properties = { ...ESQUEMA.properties, manual: lista('Manual', lingua) };
    const nome = lista('Nome', { value: texto, language_tag: { enum: ['pt_BR'] } });
    const dono = (esquema: Objeto) =>
      ler([issue(['language_tag'], [])], { projecao: projetarFichaAmazon(esquema, [], BR) })[0]
        ?.atributos;
    expect(dono({ properties })).toEqual(['manual']);
    expect(dono({ properties: { ...properties, nome } })).toEqual([]);
  });

  it('two, in the order of the page and not of Amazon: the title, the section and the click agree', () => {
    const grupo = (id: string, atributo: string) => ({
      ...{ id, titulo: id, descricao: null, atributos: [atributo] },
    });
    const grupos = [grupo('g1', 'tecido'), grupo('g2', 'cor')];
    const [linha] = ler([issue(['cor', 'tecido'], ['MISSING_ATTRIBUTE'])], {
      projecao: projetarFichaAmazon(ESQUEMA, grupos, BR),
    });
    expect(linha).toMatchObject({
      ...{ titulo: 'Tecido, Cor', secao: { id: 'g1' }, atributos: ['tecido', 'cor'] },
      ...{ comoCorrigir: 'Preencha «Tecido» e «Cor».' },
      destino: { lugares: [['tecido'], ['cor']] },
    });
  });

  it('one that is stored and not in the type, also one nobody can read', () => {
    const antigo = [issue(['antigo'], ['INVALID_ATTRIBUTE'])];
    expect(linhas(antigo, { valores: { antigo: 1 } })).toEqual([
      'antigo | O valor guardado não será enviado. Descarte-o. | campo antigo',
    ]);
    const ilegiveis = [{ atributo: 'antigo', motivo: null, bruto: 1 }];
    const ilegivel = ler(antigo, { ficha: { valores: {}, ilegiveis } });
    expect(ilegivel[0]).toMatchObject({
      ...{ atributos: ['antigo'], comoCorrigir: 'O valor guardado não será enviado. Descarte-o.' },
    });
    // A field of the type has the same name: what is stored is meant.
    expect(ler([issue(['trama'], [])], { valores: { trama: 1 } })[0]?.atributos).toEqual(['trama']);
  });

  it('a person can only answer what a person fills in; the other name is in the title', () => {
    const misto = [issue(['purchasable_offer', 'cor'], ['INVALID_ATTRIBUTE'])];
    expect(linhas(misto)).toEqual(['Cor, Oferta | Confira o valor de «Cor». | campo cor']);
  });

  it('also the single name of a feed report', () => {
    const doFeed = { code: '1', attributeName: 'cor', categories: ['INVALID_ATTRIBUTE'] };
    expect(linhas([doFeed])).toEqual(['Cor | Confira o valor de «Cor». | campo cor']);
    expect(ler([{ ...doFeed, attributeNames: ['cor'] }])[0]?.atributos).toEqual(['cor']);
    expect(ler([{ ...doFeed, attributeNames: [] }])[0]?.atributos).toEqual(['cor']);
  });

  it('without the schema: what is stored, and what the ERP computes', () => {
    const issues = [issue(['purchasable_offer'], []), issue(['cor'], []), issue(['our_price'], [])];
    expect(linhas(issues, { projecao: null, valores: { cor: de('Azul') } })).toEqual([
      'purchasable_offer | Corrija o preço no produto. | produto preco',
      'cor | Confira «cor». | campo cor',
      'our_price |  | nao-localizado',
    ]);
    const [comCor] = ler([issue(['cor'], [])], { projecao: null, valores: { cor: 1 } });
    expect(comCor).toMatchObject({ atributos: ['cor'], ordem: -1, secao: null });
  });
});

describe('with no name, the category', () => {
  const DUPLICADO =
    'A Amazon acha que este produto pode já existir no catálogo. Confira o código de barras (GTIN/EAN).';
  it.each<[readonly string[], string]>([
    [
      ['QUALIFICATION_REQUIRED'],
      'Seller Central | Peça a aprovação no Seller Central. | seller-central',
    ],
    [
      ['QUALIFICATION_REQUIRED', 'INVALID_PRICE'],
      'Seller Central | Peça a aprovação no Seller Central. | seller-central',
    ],
    [['LISTING', 'INVALID_IMAGE'], 'Fotos | Corrija a foto no produto. | produto foto'],
    [['MISSING_IMAGE'], 'Fotos | Corrija a foto no produto. | produto foto'],
    [['INVALID_PRICE'], 'Preço | Corrija o preço no produto. | produto preco'],
    [['MISSING_PRICE'], 'Preço | Corrija o preço no produto. | produto preco'],
    [['INVALID_PRICE', 'INVALID_IMAGE'], 'Fotos | Corrija a foto no produto. | produto foto'],
    [['DUPLICATE'], `Anúncio | ${DUPLICADO} | anuncio`],
    [['LISTING'], 'Anúncio |  | anuncio'],
    [['PRODUCT'], 'Não localizado |  | nao-localizado'],
    [['MISSING_ATTRIBUTE'], 'Não localizado |  | nao-localizado'],
    [['invalid_price', 'NOVA'], 'Não localizado |  | nao-localizado'],
    [[], 'Não localizado |  | nao-localizado'],
  ])('%j', (categorias, esperado) => {
    expect(linhas([issue([], categorias)])).toEqual([esperado]);
  });

  it('also when nobody knows the name; and two answers with one text are two rows', () => {
    const [aprovar, preco] = [['QUALIFICATION_REQUIRED'], ['INVALID_PRICE']];
    expect(ler([issue(['sumido'], aprovar), issue(['sumido'], preco)])).toMatchObject([
      { titulo: 'sumido', destino: { tipo: 'seller-central' } },
      { titulo: 'sumido', destino: { tipo: 'produto', calculo: 'preco', produtoIds: [] } },
    ]);
    const quantas = (...issues: readonly Objeto[]) => juntarProblemasAmazon(ler(issues)).length;
    expect(quantas(issue([], preco), issue([], ['INVALID_IMAGE']))).toBe(2);
    expect(quantas(issue([], preco), issue([], aprovar))).toBe(2);
    expect(quantas(issue(['um'], []), issue(['dois'], []))).toBe(2);
    expect(quantas(issue([], preco), issue([], preco))).toBe(1);
  });

  it.each<[readonly string[], readonly string[], Objeto, string]>([
    [['our_price'], ['QUALIFICATION_REQUIRED'], {}, 'Corrija o preço no produto.'],
    [
      ['cor'],
      ['MISSING_ATTRIBUTE', 'QUALIFICATION_REQUIRED'],
      {},
      'Peça a aprovação no Seller Central.',
    ],
    [
      ['cor'],
      ['INVALID_ATTRIBUTE', 'MISSING_ATTRIBUTE'],
      { cor: de('x') },
      'A Amazon pede mais em «Cor». Confira cada parte.',
    ],
    [['cor'], ['DUPLICATE', 'INVALID_ATTRIBUTE'], { cor: de('x') }, 'Confira o valor de «Cor».'],
    [[], ['INVALID_IMAGE', 'QUALIFICATION_REQUIRED'], {}, 'Peça a aprovação no Seller Central.'],
  ])('two reasons, one text: %j %j', (nomes, categorias, valores, texto) => {
    expect(ler([issue(nomes, categorias)], { valores })[0]?.comoCorrigir).toBe(texto);
  });

  it('with a name, only the text follows it', () => {
    const valores = { cor: de('Azul') };
    const comNome = (...categorias: readonly string[]) =>
      linhas([issue(['cor'], categorias)], { valores });
    const diz = (oQue: string) => [`Cor | ${oQue} | campo cor`];
    expect(comNome('INVALID_PRICE')).toEqual(diz('Confira «Cor».'));
    expect(comNome('INVALID_IMAGE')).toEqual(diz('Confira «Cor».'));
    expect(comNome('LISTING', 'INVALID_ATTRIBUTE')).toEqual(diz('Confira o valor de «Cor».'));
    expect(comNome('DUPLICATE')).toEqual(diz(DUPLICADO));
  });

  it('an approval is asked in Seller Central, also when Amazon names the field', () => {
    const aprovacao = [issue(['cor'], ['INVALID_ATTRIBUTE', 'QUALIFICATION_REQUIRED'])];
    expect(ler(aprovacao, { valores: { cor: de('Azul') } })).toMatchObject([
      {
        ...{ titulo: 'Cor', atributos: ['cor'], destino: { tipo: 'seller-central' } },
        comoCorrigir: 'Peça a aprovação no Seller Central.',
      },
    ]);
    // The price of the produto is not in Seller Central.
    expect(linhas([issue(['our_price'], ['QUALIFICATION_REQUIRED'])])).toEqual([
      'Oferta | Corrija o preço no produto. | produto preco',
    ]);
  });

  it('one entry can have several: a price Amazon refuses is corrected in the produto', () => {
    const doPreco = issue(['our_price'], ['INVALID_ATTRIBUTE', 'INVALID_PRICE']);
    expect(linhas([doPreco])).toEqual(['Oferta | Corrija o preço no produto. | produto preco']);
    // The name decides, and not the category.
    const doPeso = issue(['item_package_weight'], ['INVALID_IMAGE']);
    expect(linhas([doPeso])).toEqual([
      'item_package_weight | Corrija o peso e as medidas no produto. | produto pacote',
    ]);
  });

  it('what ties the family together leads to its field above the form', () => {
    const da = (...nomes: readonly string[]) => linhas([issue(nomes, ['INVALID_ATTRIBUTE'])]);
    const TEMA = 'Tema da variação | Confira o tema da variação. | cabecalho tema';
    const PAI = 'SKU do anúncio pai | Confira o SKU do anúncio pai. | cabecalho sku';
    expect(da('variation_theme')).toEqual([TEMA]);
    expect(da('parentage_level', 'variation_theme')).toEqual([TEMA]);
    expect(da('child_parent_sku_relationship')).toEqual([PAI]);
    expect(da('parent_sku')).toEqual([PAI]);
  });

  it('two things the ERP computes: both are said, and the click goes to the first on the page', () => {
    const [linha] = ler([issue(['item_package_weight', 'purchasable_offer'], [])]);
    expect(linha).toMatchObject({
      comoCorrigir: 'Corrija o preço no produto. Corrija o peso e as medidas no produto.',
      destino: { tipo: 'produto', calculo: 'preco' },
      // The type has no weight, so it is drawn nowhere.
      atributos: ['purchasable_offer'],
    });
    const semEsquema = ler([issue(['item_package_weight'], [])], { projecao: null });
    expect(semEsquema[0]?.atributos).toEqual(['item_package_weight']);
  });
});

describe('whose produto', () => {
  const todas = [
    ...[issue(['our_price'], []), issue(['main_product_image_locator'], [])],
    ...[issue(['item_package_weight'], []), issue(['fulfillment_availability'], [])],
    issue([], ['INVALID_IMAGE']),
  ];
  const onde = (mudancas: Partial<Entrada>) =>
    ler(todas, mudancas).map(({ comoCorrigir, destino }) => [
      comoCorrigir,
      ...(destino.tipo === 'produto' ? destino.produtoIds : ['?']),
    ]);

  it('a variation with the price and the photos of the main one', () => {
    const donos = { preco: 'pai', foto: 'pai' };
    expect(onde({ principalId: 'pai', donos })).toEqual([
      ['Corrija o preço no produto principal.', 'pai'],
      ['Corrija a foto no produto principal.', 'pai'],
      ['Corrija o peso e as medidas no produto principal, ou nesta variação.'],
      ['Corrija o estoque no produto.'],
      ['Corrija a foto no produto principal.', 'pai'],
    ]);
  });

  it('a variation with its own, or before anybody loaded whose they are', () => {
    const seus = [
      ['Corrija o preço no produto.'],
      ['Corrija a foto no produto.'],
      ['Corrija o peso e as medidas no produto principal, ou nesta variação.'],
      ['Corrija o estoque no produto.'],
      ['Corrija a foto no produto.'],
    ];
    expect(onde({ principalId: 'pai', donos: { preco: 'p1', foto: 'p1' } })).toEqual(seus);
    expect(onde({ principalId: 'pai', donos: { preco: null, foto: null } })).toEqual(seus);
    const [preco, foto] = onde({ principalId: 'pai', donos: { preco: 'pai', foto: 'p1' } });
    expect([preco, foto]).toEqual([['Corrija o preço no produto principal.', 'pai'], seus[1]]);
  });

  it('the main one, and one with no variations', () => {
    expect(onde({ principalId: 'p1' })).toEqual([
      ['Corrija o preço no produto principal.'],
      ['Corrija a foto no produto principal.'],
      ['Corrija o peso e as medidas no produto principal.'],
      ['Corrija o estoque no produto.'],
      ['Corrija a foto no produto principal.'],
    ]);
    expect(onde({})[2]).toEqual(['Corrija o peso e as medidas no produto.']);
  });
});

describe('something is missing', () => {
  const falta = (...nomes: readonly string[]) => [issue(nomes, ['MISSING_ATTRIBUTE'])];

  it('leads to the empty ones', () => {
    const [linha] = ler(falta('cor', 'tecido'), { valores: { cor: de('x') } });
    expect(linha).toMatchObject({
      ...{ tipo: 'amazon-falta', falta: true, atributos: ['tecido'], titulo: 'Tecido' },
      destino: { tipo: 'campo', lugares: [['tecido']], preencher: true },
      comoCorrigir: 'Preencha «Tecido».',
    });
    expect(ler(falta('cor'), { valores: { cor: de(' ') } })[0]?.falta).toBe(true);
  });

  it('is any category of that kind, also a new one', () => {
    const tipo = (categoria: string) => ler([issue([], [categoria])])[0]?.tipo;
    expect(['MISSING_PRICE', 'MISSING_NEW'].map(tipo)).toEqual(['amazon-falta', 'amazon-falta']);
    expect(['NOT_MISSING_', 'missing_price'].map(tipo)).toEqual(['amazon', 'amazon']);
  });

  it('without the schema: what is stored is not missing, and what nobody can read is', () => {
    const vazio = (mudancas: Parameters<typeof ler>[1]) =>
      ler(falta('velho'), { projecao: null, ...mudancas })[0]?.falta;
    expect(vazio({ valores: { velho: 'x' } })).toBe(false);
    expect(vazio({ valores: { velho: null } })).toBe(true);
    const ilegiveis = [{ atributo: 'velho', motivo: null, bruto: 1 }];
    expect(vazio({ ficha: { valores: {}, ilegiveis } })).toBe(true);
  });

  it('then to what the ERP computes, then to the filled ones, which are wrong and not empty', () => {
    const valores = { cor: de('x') };
    expect(linhas(falta('cor', 'purchasable_offer'), { valores })).toEqual([
      'Oferta | Corrija o preço no produto. | produto preco',
    ]);
    const [preenchida] = ler(falta('cor'), { valores });
    expect(preenchida).toMatchObject({
      ...{ falta: false, destino: { tipo: 'campo', preencher: false } },
      comoCorrigir: 'A Amazon pede mais em «Cor». Confira cada parte.',
    });
  });

  it('what Amazon does not describe has nowhere to type', () => {
    const fechado = {
      ...{ properties: { cor: texto }, additionalProperties: false },
      allOf: [{ if: { required: ['cor'] }, then: { required: ['selo', 'lacre'] } }],
    };
    const dele = { projecao: projetarFichaAmazon(fechado, [], BR) };
    const [um] = ler(falta('selo'), dele);
    expect(um).toMatchObject({
      ...{ falta: false, superado: false, destino: { tipo: 'campo', preencher: false } },
      comoCorrigir: 'A Amazon fala de um campo que ela não descreve: «selo». Veja a resposta dela.',
    });
    expect(ler(falta('selo', 'lacre'), dele)[0]?.comoCorrigir).toBe(
      'A Amazon fala de campos que ela não descreve: «selo» e «lacre». Veja a resposta dela.',
    );
    // What a person can fill in comes first, and an old answer about the other is still one.
    expect(linhas(falta('selo', 'cor'), dele)).toEqual(['cor, selo | Preencha «cor». | campo cor']);
    expect(ler(falta('selo'), { ...dele, respostaAntiga: true })[0]?.superado).toBe(false);
    const guardado = { ...dele, valores: { selo: 'x' } };
    expect(ler(falta('selo'), guardado)[0]?.comoCorrigir).toBe(
      'O valor guardado não será enviado. Descarte-o.',
    );
  });

  it('is one row with the one the ERP already has, with both texts', () => {
    const obrigatoria = { ...ESQUEMA, required: ['cor'] };
    const ficha = { valores: {}, ilegiveis: [] };
    const avaliacao = avaliarFichaAmazon(obrigatoria, {});
    const daqui = problemasLocaisAmazon({ chave: 's1', projecao, ficha, avaliacao });
    const juntos = juntarProblemasAmazon(daqui, ler(falta('cor')));
    expect(juntos).toMatchObject([
      { tipo: 'regra', comoCorrigir: 'Preencha «Cor».', amazon: [{ codigo: '1' }] },
    ]);
    // A second name nobody covers keeps the row.
    expect(juntarProblemasAmazon(daqui, ler(falta('cor', 'tecido')))).toHaveLength(2);
    // Nor does one that names the price, or something nobody knows: that row would not say it.
    for (const outro of ['purchasable_offer', 'fio']) {
      const comOutro = ler(falta('cor', outro));
      expect(comOutro).toMatchObject([{ tipo: 'amazon', falta: true, atributos: ['cor'] }]);
      const [umaVez, soA] = [juntarProblemasAmazon(daqui, comOutro), ler(falta('cor'))];
      expect(umaVez).toHaveLength(2);
      expect(juntarProblemasAmazon(umaVez)).toEqual(umaVez);
      // It is an answer of Amazon, so no other answer goes into it.
      expect(juntarProblemasAmazon(comOutro, soA)).toHaveLength(2);
    }
    // Without a name, by what the ERP computes.
    const semFoto = problemasDoErpAmazon({
      ...{ chave: 's1', produtoId: 'p1', principalId: null, projecao, aoVivo: false },
      ...{ preco: null, pacote: null, fotos: { produtoId: 'p1', lista: [] } },
    });
    for (const nomes of [[], ['sumido']]) {
      const daFoto = ler([issue(nomes, ['MISSING_IMAGE'])]);
      expect(juntarProblemasAmazon(semFoto, daFoto)).toMatchObject([
        { tipo: 'sem-foto', amazon: [{ codigo: '1' }] },
      ]);
    }
    expect(juntarProblemasAmazon(semFoto, ler([issue([], ['INVALID_IMAGE'])]))).toHaveLength(2);
  });

  it('of a value nobody can read: into that row, unless it names something else too', () => {
    const ficha = { valores: {}, ilegiveis: [{ atributo: 'cor', motivo: null, bruto: 1 }] };
    const avaliacao = avaliarFichaAmazon(ESQUEMA, {});
    const daqui = problemasLocaisAmazon({ chave: 's1', projecao, ficha, avaliacao });
    const tipos = (...nomes: readonly string[]) =>
      juntarProblemasAmazon(daqui, ler(falta(...nomes), { ficha })).map(({ tipo }) => tipo);
    expect(tipos('cor')).toEqual(['ilegivel']);
    expect(tipos('cor', 'fio')).toEqual(['ilegivel', 'amazon']);
  });

  it('of the weight, in a type that does not have it: into the row of the produto', () => {
    const semPeso = problemasDoErpAmazon({
      ...{ chave: 's1', produtoId: 'p1', principalId: null, projecao, aoVivo: false },
      ...{ preco: null, fotos: null },
      pacote: { faltas: { semPeso: ['p1'], semMedidas: [], semCalculo: null }, nomes: {} },
    });
    const doPeso = ler(falta('item_package_weight'));
    expect(doPeso[0]?.atributos).toEqual([]);
    expect(juntarProblemasAmazon(semPeso, doPeso)).toMatchObject([
      { tipo: 'sem-peso', amazon: [{ codigo: '1' }] },
    ]);
  });

  it('a field Amazon asks for and does not describe: its answer goes into that row', () => {
    const fechado = { ...ESQUEMA, required: ['selo'], additionalProperties: false };
    const dele = projetarFichaAmazon(fechado, [], BR);
    const ficha = { valores: {}, ilegiveis: [] };
    const avaliacao = avaliarFichaAmazon(fechado, {});
    const daqui = problemasLocaisAmazon({ chave: 's1', projecao: dele, ficha, avaliacao });
    const juntos = juntarProblemasAmazon(daqui, ler(falta('selo'), { projecao: dele }));
    expect(juntos).toMatchObject([{ tipo: 'sem-campo', falta: false, amazon: [{ codigo: '1' }] }]);
  });
});

describe('an answer that may be old', () => {
  const VALIDE = 'Esta resposta da Amazon é anterior à última mudança. Valide de novo.';
  const errada = [issue(['cor', 'tecido'], ['INVALID_ATTRIBUTE'])];

  it('is superseded when all its fields changed, and then it is in no number', () => {
    const uma = ler(errada, { mudados: new Set(['cor']) });
    expect(uma[0]?.superado).toBe(false);
    const ambas = ler(errada, { mudados: new Set(['tecido', 'cor', 'manga']) });
    expect(ambas).toMatchObject([
      { superado: true, comoCorrigir: VALIDE, atributos: ['cor', 'tecido'], nivel: 'erro' },
    ]);
    expect(contarProblemasAmazon(uma, 's1')).toEqual({ faltando: 0, erros: 1, avisos: 0 });
    expect(contarProblemasAmazon(ambas, 's1')).toEqual({ faltando: 0, erros: 0, avisos: 0 });
    // A row that marks nothing is not superseded by nothing.
    expect(ler([issue([], [])], { mudados: new Set(['cor']) })[0]?.superado).toBe(false);
  });

  it('"missing" of two, and one had a value: old as soon as the empty one is filled in', () => {
    const falta = [issue(['cor', 'tecido'], ['MISSING_ATTRIBUTE'])];
    const so = (...nomes: readonly string[]) => ({
      ...{ mudados: new Set(nomes), valores: { cor: de('Azul'), tecido: de('Lã') } },
    });
    expect(linhas(falta, { valores: { cor: de('Azul') } })[0]).toContain('Preencha «Tecido».');
    expect(ler(falta, so('tecido'))[0]).toMatchObject({ superado: true, comoCorrigir: VALIDE });
    expect(ler(falta, so())[0]?.superado).toBe(false);
    expect(ler(falta, so('manga'))[0]?.superado).toBe(false);
    // A wrong value of two is one of them: nobody knows which.
    const errada = [issue(['cor', 'tecido'], ['INVALID_ATTRIBUTE'])];
    expect(ler(errada, so('tecido'))[0]?.superado).toBe(false);

    // Of one a person fills in and the price: nothing says that the price is wrong.
    const mista = [issue(['cor', 'purchasable_offer'], ['MISSING_ATTRIBUTE'])];
    expect(ler(mista, so('cor'))[0]).toMatchObject({ superado: true, comoCorrigir: VALIDE });
    expect(ler(mista, { ...so(), respostaAntiga: true })[0]?.superado).toBe(true);
    expect(ler(mista, so())[0]?.superado).toBe(false);
  });

  it('about the price: when the produto has another one, also with no name in the answer', () => {
    const doPreco = [issue(['our_price'], []), issue([], ['INVALID_PRICE'])];
    const velhas = (mudado: string) =>
      ler(doPreco, { mudados: new Set([mudado]) }).map(({ superado }) => superado);
    expect(velhas('purchasable_offer')).toEqual([true, true]);
    expect(velhas('item_package_weight')).toEqual([false, false]);
    expect(velhas('cor')).toEqual([false, false]);
  });

  it('about the theme: the same text as any other', () => {
    const doTema = [issue(['variation_theme'], [])];
    expect(ler(doTema, { mudados: new Set(['variation_theme']) })).toMatchObject([
      { superado: true, comoCorrigir: VALIDE, destino: { tipo: 'cabecalho', campo: 'tema' } },
    ]);
  });

  it('about a field that is gone: when the person discarded it', () => {
    const antigo = [issue(['antigo'], ['INVALID_ATTRIBUTE'])];
    const aposDescartar = ler(antigo, { mudados: new Set(['antigo']) });
    expect(aposDescartar).toMatchObject([
      { superado: true, titulo: 'antigo', destino: { tipo: 'nao-localizado' } },
    ]);
    const dois = [issue(['antigo', 'outro'], ['INVALID_ATTRIBUTE'])];
    expect(ler(dois, { mudados: new Set(['antigo']) })[0]?.superado).toBe(false);
  });

  it('of an older draft: only "missing" on what has a value now', () => {
    const falta = [issue(['cor'], ['MISSING_ATTRIBUTE'])];
    const antiga = { respostaAntiga: true };
    const cheia = { ...antiga, valores: { cor: de('Azul') } };
    expect(ler(falta, cheia)).toMatchObject([{ superado: true, comoCorrigir: VALIDE }]);
    expect(ler(falta, antiga)).toMatchObject([{ superado: false, falta: true }]);
    expect(ler(falta, { valores: cheia.valores })).toMatchObject([{ superado: false }]);
    expect(ler([issue(['cor'], ['INVALID_ATTRIBUTE'])], cheia)[0]?.superado).toBe(false);
    expect(ler([issue(['purchasable_offer'], ['MISSING_PRICE'])], cheia)[0]?.superado).toBe(false);
  });

  it('a field that changed and is empty again: the answer is old, and the rule still asks', () => {
    const falta = [issue(['cor'], ['MISSING_ATTRIBUTE'])];
    expect(ler(falta, { mudados: new Set(['cor']) })).toMatchObject([
      { superado: true, falta: false, destino: { preencher: true } },
    ]);
  });
});

describe('what is an answer', () => {
  it('every entry is a row, also one nobody can read', () => {
    const CALADA = 'A Amazon apontou um problema sem dizer qual. Valide de novo.';
    const quebrada = `Não localizado | ${CALADA} | nao-localizado`;
    const estranhas = ['texto', null, 7, [], {}, { code: 7, message: ' ', attributeNames: 'cor' }];
    expect(linhas(estranhas)).toEqual(estranhas.map(() => quebrada));
    expect(linhas([{ code: '9' }])).toEqual(['Não localizado |  | nao-localizado']);
    expect(linhas([])).toEqual([]);
    expect(ler([{ attributeNames: ['sumido'] }])[0]?.comoCorrigir).toBe(CALADA);
  });

  it('its text is kept as it came', () => {
    const partes = { severity: 'WARNING', attributeNames: [7], categories: [null] };
    expect(ler([{ code: ' 9 ', message: ' Text ', ...partes }])).toMatchObject([
      { comoCorrigir: null, amazon: [{ codigo: ' 9 ', mensagem: ' Text ', nivel: 'aviso' }] },
    ]);
    expect(ler([{ message: 'Text' }])[0]?.comoCorrigir).toBeNull();
  });

  it('of another store: none', () => {
    const da = (...marketplaceIds: readonly string[]) => issue(['cor'], [], { marketplaceIds });
    expect(ler([da('OUTRA')])).toEqual([]);
    expect(ler([da('OUTRA', BR.marketplace_id), da()])).toHaveLength(2);
  });

  it('the level, and equal answers once', () => {
    const niveis = ['WARNING', 'INFO', 'ERROR', 'warning', null].map((severity) =>
      issue([], [], { severity }),
    );
    expect(ler(niveis).map(({ nivel }) => nivel)).toEqual([
      'aviso',
      'aviso',
      'erro',
      'erro',
      'erro',
    ]);
    const outraMensagem = issue([], [], { message: 'Another' });
    const juntos = juntarProblemasAmazon(ler([issue([], []), issue([], []), outraMensagem]));
    expect(juntos.map(({ amazon }) => amazon.length)).toEqual([1, 1]);
    const emOutraOrdem = [issue(['cor', 'tecido'], []), issue(['tecido', 'cor'], [])];
    expect(juntarProblemasAmazon(ler(emOutraOrdem))).toHaveLength(1);
  });
});
