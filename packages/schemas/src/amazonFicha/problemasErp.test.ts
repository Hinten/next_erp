/** What the produto lacks, whose fault it is, and one row for what a family shares. */
import { describe, expect, it } from 'vitest';
import { TIPO_FAIXA_PRECO_AMAZON as F } from '../precoAmazon';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  SITUACAO_FOTO_FICHA_AMAZON as SF,
  avaliarFichaAmazon,
  juntarProblemasAmazon,
  problemasDoErpAmazon,
  problemasLocaisAmazon,
  projetarFichaAmazon,
} from './index';
import { situacaoFotoFichaAmazonSchema } from './problemasErp';

const COMPUTADOS = [
  ...['purchasable_offer', 'item_package_weight', 'item_package_dimensions'],
  'main_product_image_locator',
];
const projecao = projetarFichaAmazon(
  { properties: Object.fromEntries(COMPUTADOS.map((nome) => [nome, {}])) },
  [{ id: 'oferta', titulo: 'Oferta', descricao: null, atributos: ['purchasable_offer'] }],
  BR,
);
type Entrada = Parameters<typeof problemasDoErpAmazon>[0];

const conferir = (mudancas: Partial<Entrada>) =>
  problemasDoErpAmazon({
    ...{ chave: 'f1', produtoId: 'p1', principalId: 'raiz', projecao, aoVivo: false },
    ...{ preco: null, pacote: null, fotos: null, ...mudancas },
  });
const textos = (mudancas: Partial<Entrada>) =>
  conferir(mudancas).map(({ chave, comoCorrigir, tipo }) => [chave, tipo, comoCorrigir]);
const NADA = { semPeso: [], semMedidas: [], semCalculo: null };

it('nothing asked, or nothing wrong: no row', () => {
  const faixa = { base: 10, minimo: 9, maximo: 10 };
  expect(conferir({})).toEqual([]);
  expect(
    conferir({
      preco: { resultado: { tipo: F.faixa, faixa }, produtoId: 'p1' },
      pacote: { faltas: NADA, nomes: {} },
      fotos: {
        produtoId: 'p1',
        lista: [
          { posicaoNoDono: 1, situacao: SF.pronta },
          { posicaoNoDono: 2, situacao: SF.naoConferida },
        ],
      },
    }),
  ).toEqual([]);
  expect(Object.values(SF).sort()).toEqual([...situacaoFotoFichaAmazonSchema.options].sort());
});

describe('the price', () => {
  const invertida = { tipo: F.faixaInvertida, base: 9, minimo: 10 } as const;

  it('leads to the produto, and marks the price of the listing', () => {
    expect(conferir({ preco: { resultado: { tipo: F.semPreco }, produtoId: 'p1' } })).toEqual([
      {
        ...{ id: '["f1","sem-preco"]', chave: 'f1', chaves: ['f1'], tipo: 'sem-preco' },
        ...{
          nivel: 'erro',
          falta: false,
          atributos: ['purchasable_offer'],
          ordem: 0,
          titulo: 'Preço',
        },
        secao: { id: 'oferta', titulo: 'Oferta' },
        destino: { tipo: 'produto', calculo: 'preco', produtoIds: [] },
        comoCorrigir: 'Informe o preço do produto na «Tabela de preços» desta conta.',
        ...{ amazon: [], superado: false },
      },
    ]);
  });

  it('of the parent is one row for the family', () => {
    const preco = { resultado: invertida, produtoId: 'raiz' };
    const doisFilhos = ['f1', 'f2'].map((chave) => conferir({ chave, preco }));
    expect(juntarProblemasAmazon(...doisFilhos)).toMatchObject([
      {
        ...{ chave: null, chaves: ['f1', 'f2'], tipo: 'preco-invertido' },
        destino: { produtoIds: ['raiz'] },
        comoCorrigir: 'Baixe o preço promocional do produto principal ou suba o normal.',
      },
    ]);
    const deCadaUm = ['f1', 'f2'].map((chave) =>
      conferir({ chave, preco: { ...preco, produtoId: 'p1' } }),
    );
    expect(juntarProblemasAmazon(...deCadaUm)).toHaveLength(2);
    expect(deCadaUm[0]?.[0]?.comoCorrigir).toBe(
      'Baixe o preço promocional do produto ou suba o normal.',
    );
  });

  it('with no price table, leads to the account, once', () => {
    const preco = { resultado: { tipo: F.semTabelaNormal }, produtoId: 'p1' };
    const [linha, ...outras] = juntarProblemasAmazon(
      conferir({ preco, aoVivo: true }),
      conferir({ preco, chave: 'f2' }),
    );
    expect(outras).toEqual([]);
    expect(linha).toMatchObject({
      ...{ chave: null, tipo: 'sem-tabela-preco', nivel: 'erro', destino: { tipo: 'conta' } },
      atributos: ['purchasable_offer'],
      comoCorrigir: 'Escolha a «Tabela de preços» da conta Amazon, em Canais de venda.',
    });
    expect(conferir({ preco, aoVivo: true })[0]?.nivel).toBe('aviso');
  });
});

it('the main produto, with everything wrong: what each row marks, and where it leads', () => {
  const invertida = { tipo: F.faixaInvertida, base: 9, minimo: 10 } as const;
  const faltas = { ...NADA, semPeso: ['raiz', 'c1'], semMedidas: ['c1', 'c2'] };
  const dela = { produtoId: 'raiz', pacote: { faltas, nomes: { c1: 'Caneca' } } };
  const deTudo = [
    ...conferir({ ...dela, preco: { resultado: { tipo: F.semPreco }, produtoId: 'raiz' } }),
    ...conferir({ ...dela, pacote: null, preco: { resultado: invertida, produtoId: 'raiz' } }),
    ...conferir({
      pacote: { faltas: { ...NADA, semCalculo: { kitId: 'p1', motivo: 'ciclo' } }, nomes: {} },
    }),
    ...conferir({ fotos: { produtoId: 'raiz', lista: [] } }),
    ...conferir({
      fotos: { produtoId: 'raiz', lista: [{ posicaoNoDono: 4, situacao: SF.semArquivo }] },
    }),
  ];
  const [preco, pacote, foto] = ['preco', 'pacote', 'foto'];
  const medidas = 'Informe altura, largura e profundidade de';
  expect(
    deTudo.map(({ atributos, comoCorrigir, destino, tipo }) => [
      ...[tipo, destino.tipo === 'produto' && [destino.calculo, ...destino.produtoIds]],
      ...[atributos.length, comoCorrigir],
    ]),
  ).toEqual([
    [
      ...['sem-preco', [preco, 'raiz'], 1],
      'Informe o preço do produto principal na «Tabela de preços» desta conta.',
    ],
    ['sem-peso', [pacote, 'raiz'], 1, 'Informe o peso no produto principal.'],
    [...['sem-peso', [pacote, 'c1'], 1], 'Informe o peso bruto de «Caneca», um componente do kit.'],
    ['sem-medidas', [pacote, 'c1'], 1, `${medidas} «Caneca», um componente do kit.`],
    ['sem-medidas', [pacote, 'c2'], 1, `${medidas} «c2», um componente do kit.`],
    [
      ...['preco-invertido', [preco, 'raiz'], 1],
      'Baixe o preço promocional do produto principal ou suba o normal.',
    ],
    [
      ...['kit-sem-calculo', [pacote], 2],
      'Tire do kit o componente que fecha o ciclo: há um kit que contém a si mesmo.',
    ],
    ['sem-foto', [foto, 'raiz'], 1, 'Adicione uma foto ao produto principal.'],
    [
      ...['foto-sem-arquivo', [foto, 'raiz'], 1],
      'Envie de novo a foto 4 do produto principal: ela não tem um arquivo que a Amazon aceite.',
    ],
  ]);
});

describe('the package', () => {
  const faltas = { ...NADA, semPeso: ['p1'], semMedidas: ['p1'] };

  it('of the produto itself', () => {
    const linhas = conferir({ principalId: null, pacote: { faltas, nomes: {} } });
    expect(linhas).toMatchObject([
      {
        ...{ chave: 'f1', tipo: 'sem-peso', titulo: 'Peso', atributos: ['item_package_weight'] },
        destino: { tipo: 'produto', calculo: 'pacote', produtoIds: [] },
        comoCorrigir: 'Informe o peso no produto.',
      },
      {
        ...{ tipo: 'sem-medidas', titulo: 'Medidas', atributos: ['item_package_dimensions'] },
        comoCorrigir: 'Informe altura, largura e profundidade no produto.',
      },
    ]);
  });

  it('of twelve variations is one row each for the weight and the box: the main one fixes all', () => {
    const doze = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const listas = ['raiz', ...doze].map((id) =>
      conferir({
        ...{ chave: id, produtoId: id },
        pacote: { faltas: { ...NADA, semPeso: [id], semMedidas: [id] }, nomes: {} },
      }),
    );
    expect(juntarProblemasAmazon(...listas)).toMatchObject([
      {
        ...{ chave: null, tipo: 'sem-peso', chaves: ['raiz', ...doze] },
        comoCorrigir: 'Informe o peso no produto principal.',
        destino: { produtoIds: ['raiz'] },
      },
      {
        tipo: 'sem-medidas',
        comoCorrigir: 'Informe altura, largura e profundidade no produto principal.',
      },
    ]);
  });

  it('of a kit names the component, and every kit with it shares the row', () => {
    const pacote = { faltas: { ...NADA, semPeso: ['c1', 'c2'] }, nomes: { c1: 'Caneca' } };
    // A component's net weight does not count, so the text says which one it wants.
    expect(textos({ pacote })).toEqual([
      [null, 'sem-peso', 'Informe o peso bruto de «Caneca», um componente do kit.'],
      [null, 'sem-peso', 'Informe o peso bruto de «c2», um componente do kit.'],
    ]);
    const kits = ['f1', 'f2'].map((chave) => conferir({ chave, produtoId: chave, pacote }));
    expect(juntarProblemasAmazon(...kits).map(({ destino }) => destino)).toMatchObject([
      { produtoIds: ['c1'] },
      { produtoIds: ['c2'] },
    ]);
  });

  it.each([
    ['ciclo', 'Tire do kit o componente que fecha o ciclo: há um kit que contém a si mesmo.'],
    ['profundidade', 'Use componentes que não sejam kits: há níveis demais de kit dentro de kit.'],
    ['inexistente', 'Tire do kit o componente que não existe mais.'],
  ] as const)('of a kit nobody can compute: %s', (motivo, texto) => {
    const pacote = { faltas: { ...NADA, semCalculo: { kitId: 'p1', motivo } }, nomes: {} };
    expect(textos({ pacote })).toEqual([['f1', 'kit-sem-calculo', texto]]);
    const [linha] = conferir({ pacote });
    expect(linha).toMatchObject({ titulo: 'Peso e medidas', destino: { produtoIds: [] } });
    expect(linha?.atributos).toHaveLength(2);
  });

  it('of the kit they are variations of: one row, and it leads to that kit', () => {
    const semCalculo = { kitId: 'raiz', motivo: 'inexistente' } as const;
    const pacote = { faltas: { ...NADA, semCalculo }, nomes: {} };
    const filhos = ['raiz', 'f1', 'f2'].map((id) => conferir({ chave: id, produtoId: id, pacote }));
    expect(juntarProblemasAmazon(...filhos)).toMatchObject([
      {
        ...{ chave: null, chaves: ['raiz', 'f1', 'f2'], tipo: 'kit-sem-calculo' },
        destino: { produtoIds: ['raiz'] },
      },
    ]);
  });
});

describe('the photos', () => {
  const lista = [
    { posicaoNoDono: 1, situacao: SF.pronta },
    { posicaoNoDono: 2, situacao: SF.semArquivo },
    { posicaoNoDono: 3, situacao: SF.semArquivo },
  ];

  it('none, and one that Amazon would refuse', () => {
    expect(conferir({ fotos: { produtoId: 'p1', lista: [] } })[0]?.titulo).toBe('Fotos');
    expect(textos({ fotos: { produtoId: 'p1', lista: [] } })).toEqual([
      ['f1', 'sem-foto', 'Adicione uma foto ao produto.'],
    ]);
    expect(conferir({ fotos: { produtoId: 'p1', lista } })).toMatchObject([
      {
        ...{ chave: 'f1', titulo: 'Foto 2', atributos: ['main_product_image_locator'] },
        comoCorrigir: 'Envie de novo a foto 2: ela não tem um arquivo que a Amazon aceite.',
      },
      { titulo: 'Foto 3' },
    ]);
  });

  it('of the parent: one row for each photo, however many show it, its own listing too', () => {
    const filhos = ['raiz', 'f1', 'f2', 'f3'].map((chave) =>
      conferir({ chave, produtoId: chave, fotos: { produtoId: 'raiz', lista } }),
    );
    expect(juntarProblemasAmazon(...filhos).map(({ comoCorrigir }) => comoCorrigir)).toEqual([
      'Envie de novo a foto 2 do produto principal: ela não tem um arquivo que a Amazon aceite.',
      'Envie de novo a foto 3 do produto principal: ela não tem um arquivo que a Amazon aceite.',
    ]);
    // Each variation shows other photos of the parent.
    const azul = [{ posicaoNoDono: 1, situacao: SF.semArquivo }];
    const rosa = [{ posicaoNoDono: 3, situacao: SF.semArquivo }];
    const mostram = [azul, rosa].map((deles, i) =>
      conferir({ chave: `f${i}`, fotos: { produtoId: 'raiz', lista: deles } }),
    );
    expect(juntarProblemasAmazon(...mostram).map(({ titulo }) => titulo)).toEqual([
      ...['Foto 1', 'Foto 3'],
    ]);
    const semFoto = { produtoId: 'raiz', lista: [] };
    expect(textos({ fotos: semFoto })).toEqual([
      [null, 'sem-foto', 'Adicione uma foto ao produto principal.'],
    ]);
    // With no family there is no main produto.
    const sozinho = { principalId: null, produtoId: 'raiz', fotos: semFoto };
    expect(textos(sozinho)).toEqual([['f1', 'sem-foto', 'Adicione uma foto ao produto.']]);
  });
});

describe('a photo with no file, beside what the validator says of the main one', () => {
  const nome = 'main_product_image_locator';
  const media_location = { type: 'string', maxLength: 5 };
  const foto = { type: 'array', items: { type: 'object', properties: { media_location } } };
  const esquema = { properties: { [nome]: foto }, required: [nome] };
  const recusada = [{ media_location: 'longo demais' }];
  const daRegra = (chave: string, principal: unknown) => {
    const avaliacao = avaliarFichaAmazon(esquema, principal ? { [nome]: principal } : {});
    const ficha = { valores: {}, ilegiveis: [] };
    return problemasLocaisAmazon({ chave, projecao, ficha, avaliacao });
  };
  const semArquivo = { posicaoNoDono: 3, situacao: SF.semArquivo };
  const fotos = (...lista: NonNullable<Entrada['fotos']>['lista']) => ({
    ...{ fotos: { produtoId: 'raiz', lista }, aoVivo: true },
  });
  const resumo = (...listas: ReturnType<typeof conferir>[]) =>
    juntarProblemasAmazon(...listas).map(({ chaves, nivel, tipo }) => [tipo, nivel, ...chaves]);

  it('there is no main photo: the row of that photo says why', () => {
    expect(daRegra('f1', null)).toHaveLength(1);
    expect(resumo(daRegra('f1', null), conferir(fotos(semArquivo)))).toEqual([
      ['foto-sem-arquivo', 'aviso', 'f1'],
    ]);
    // Nobody says why: the error is the only row there is.
    const pronta = { posicaoNoDono: 1, situacao: SF.pronta };
    expect(resumo(daRegra('f1', null), conferir(fotos(pronta)))).toHaveLength(1);
  });

  it('there is one, and it is refused: a bad photo further on says nothing of that', () => {
    const lista = [{ posicaoNoDono: 1, situacao: SF.pronta }, semArquivo];
    const doAnuncio = (chave: string) => conferir({ chave, ...fotos(...lista) });
    // In a part of it, or in the whole of it.
    for (const principal of [recusada, 'texto']) {
      expect(resumo(daRegra('f1', principal), doAnuncio('f1'))).toEqual([
        ['regra', 'erro', 'f1'],
        ['foto-sem-arquivo', 'aviso', 'f1'],
      ]);
    }
    // Two variations show that photo, and only for one of them it is the main one.
    const soEla = conferir({ chave: 'f1', ...fotos(semArquivo) });
    const listas = [daRegra('f1', null), daRegra('f2', recusada), soEla, doAnuncio('f2')];
    expect(resumo(...listas)).toEqual([
      ['regra', 'erro', 'f2'],
      ['foto-sem-arquivo', 'aviso', 'f1', 'f2'],
    ]);
  });
});

describe('the listing', () => {
  const pacote = { faltas: { ...NADA, semPeso: ['p1'] }, nomes: {} };

  it('at the send: the validator misses the weight too, and it is one row', () => {
    const esquema = { properties: { item_package_weight: {} }, required: ['item_package_weight'] };
    const ficha = { valores: {}, ilegiveis: [] };
    const avaliacao = avaliarFichaAmazon(esquema, {});
    const daRegra = problemasLocaisAmazon({ chave: 'f1', projecao, ficha, avaliacao });
    expect(daRegra).toHaveLength(1);
    expect(juntarProblemasAmazon(daRegra, conferir({ pacote }))).toMatchObject([
      { tipo: 'sem-peso', chaves: ['f1'] },
    ]);
  });

  it('that is live is only warned', () => {
    expect(conferir({ pacote, aoVivo: true })[0]?.nivel).toBe('aviso');
  });

  it('of a type that does not have the attribute: the row stays, and marks nothing', () => {
    const semNada = projetarFichaAmazon({ properties: {} }, [], BR);
    expect(conferir({ pacote, projecao: semNada })).toMatchObject([
      { atributos: [], ordem: -1, secao: null, tipo: 'sem-peso' },
    ]);
    // Not loaded is another thing: the answer of Amazon still finds the row by the name.
    expect(conferir({ pacote, projecao: null })).toMatchObject([
      { atributos: ['item_package_weight'], ordem: -1, secao: null },
    ]);
  });

  it('the parent is of such a type and comes first: the variation keeps its marks', () => {
    const semNada = projetarFichaAmazon({ properties: {} }, [], BR);
    const doPai = conferir({
      ...{ chave: 'pai', produtoId: 'raiz', projecao: semNada },
      pacote: { faltas: { ...NADA, semPeso: ['raiz'] }, nomes: {} },
    });
    const doFilho = conferir({ pacote });
    const marcas = { atributos: ['item_package_weight'], secao: { id: 'outros' } };
    for (const listas of [
      [doPai, doFilho],
      [doFilho, doPai],
    ]) {
      const juntos = juntarProblemasAmazon(...listas);
      expect(juntos).toMatchObject([{ tipo: 'sem-peso', ordem: 1, ...marcas }]);
    }
  });

  it('the schema of the parent is not loaded: the variation still knows the section', () => {
    const faltas = { ...NADA, semCalculo: { kitId: 'raiz', motivo: 'ciclo' } } as const;
    const doPai = conferir({
      ...{ chave: 'pai', produtoId: 'raiz', projecao: null, pacote: { faltas, nomes: {} } },
    });
    const filho = (nomes: readonly string[]) => {
      const properties = Object.fromEntries(nomes.map((nome) => [nome, {}]));
      const grupos = [{ id: 'envio', titulo: 'Envio', descricao: null, atributos: [...nomes] }];
      const dele = projetarFichaAmazon({ properties }, grupos, BR);
      return conferir({ projecao: dele, pacote: { faltas, nomes: {} } });
    };
    const ambos = ['item_package_weight', 'item_package_dimensions'];
    for (const nomes of [ambos, ['item_package_weight']]) {
      for (const listas of [
        [doPai, filho(nomes)],
        [filho(nomes), doPai],
      ]) {
        const [linha, ...outras] = juntarProblemasAmazon(...listas);
        expect(outras).toEqual([]);
        // What the parent marks is not lost either, when its own type may have it.
        expect(linha).toMatchObject({ ordem: 0, secao: { id: 'envio' } });
        expect(new Set(linha?.atributos)).toEqual(new Set(ambos));
      }
    }
  });
});
