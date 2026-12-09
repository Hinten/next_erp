import { describe, expect, it } from 'vitest';
import {
  CAMPO_PRODUTO_LI,
  camposDiferentesLi,
  campoProdutoLiSchema,
  chaveDeOpcoesLi,
  lerProdutoComparavelLi,
  nomeParaALojaLi,
  valoresDoErpLi,
  type CampoProdutoLi,
  type DetalheComparavelLi,
  type ListaDoDetalheLi,
  type ListasComparaveisLi,
  type ValoresProdutoLi,
} from './comparacaoProdutoLojaIntegrada';

const AUSENTE = { leitura: 'ausente' } as const;
const NULO = { leitura: 'nulo' } as const;
const ILEGIVEL = { leitura: 'ilegivel' } as const;
const ok = <T>(...itens: T[]): ListaDoDetalheLi<T> => ({ leitura: 'ok', itens });
const SEM_LISTAS: ListasComparaveisLi = {
  categorias: AUSENTE,
  grades: AUSENTE,
  opcoes: AUSENTE,
  imagens: AUSENTE,
};
const ler = (d: DetalheComparavelLi, l: Partial<ListasComparaveisLi> = {}) =>
  lerProdutoComparavelLi(d, { ...SEM_LISTAS, ...l });
/** What an answer with no key at all says: the four codes are empty, the rest is unknown. */
const CODIGOS_VAZIOS = { gtin: null, mpn: null, ncm: null, video: null };
const SEM_MEDIDAS = { peso: null, altura: null, largura: null, profundidade: null };

describe('campoProdutoLiSchema', () => {
  it('names every member', () => {
    expect(Object.values(CAMPO_PRODUTO_LI)).toEqual(campoProdutoLiSchema.options);
  });
});

describe('lerProdutoComparavelLi', () => {
  it('reads a whole parent detail', () => {
    const detalhe = {
      nome: 'Camiseta',
      sku: 'SKU-A',
      descricao_completa: '<p>a</p>',
      peso: '0.450000000000000011',
      altura: 2,
      largura: '20',
      profundidade: 30.2,
      destaque: false,
      usado: true,
      ativo: true,
      gtin: 7890000000017,
      mpn: 'MPN-X',
      ncm: '61091000',
      url_video_youtube: 'v',
      url: 'https://loja.example/camiseta',
      marca: '/api/v1/marca/5',
      pai: null,
    };
    const lidas = ler(detalhe, {
      categorias: ok(10, 9, 10),
      grades: ok(7),
      opcoes: ok<{ gradeId: number; opcaoId: number }>(),
      imagens: ok({ id: 12 }, { id: 3 }),
    });
    expect(lidas).toEqual({
      nome: 'Camiseta',
      sku: 'SKU-A',
      descricao: '<p>a</p>',
      peso: '450',
      altura: '2',
      largura: '20',
      profundidade: '31',
      destaque: 'false',
      usado: 'true',
      ativo: 'true',
      gtin: '7890000000017',
      mpn: 'MPN-X',
      ncm: '61091000',
      video: 'v',
      url: 'https://loja.example/camiseta',
      marca: '5',
      pai: null,
      categorias: '9,10',
      grades: '7',
      opcoes: null,
      imagens: '3,12',
    });
    expect(Object.keys(lidas)).toEqual(campoProdutoLiSchema.options);
  });

  it('reads a whole child detail: its parent, its options by the one key, codes as numbers', () => {
    const A = { gradeId: 9, opcaoId: 20 };
    const B = { gradeId: 10, opcaoId: 3 };
    const detalhe = { pai: '/api/v1/produto/1001', mpn: 12, ncm: 61091000 };
    const filho = ler(detalhe, { opcoes: ok(B, A) });
    expect(filho).toEqual({
      ...CODIGOS_VAZIOS,
      pai: '1001',
      mpn: '12',
      ncm: '61091000',
      opcoes: '9:20,10:3',
    });
    expect(filho.opcoes).toBe(chaveDeOpcoesLi([A, B]));
    // NEAR-MISS: another parent, and the same option id in another grade.
    expect(ler({ pai: '/api/v1/produto/10010' }).pai).toBe('10010');
    expect(ler({}, { opcoes: ok({ ...A, gradeId: 8 }, B) }).opcoes).toBe('8:20,10:3');
  });

  it('every image of the list is in its key', () => {
    expect(ler({}, { imagens: ok({ id: 12 }, { id: 3 }, { id: 7 }) }).imagens).toBe('3,7,12');
  });

  it('a key that is not there is UNKNOWN, but for the four codes', () => {
    expect(ler({})).toEqual(CODIGOS_VAZIOS);
    expect(ler({ nome: undefined, gtin: undefined })).toEqual(CODIGOS_VAZIOS);
  });

  it.each<[CampoProdutoLi, keyof DetalheComparavelLi, unknown[], unknown[]]>([
    ['nome', 'nome', [null, ''], [5, {}, true]],
    ['sku', 'sku', [null, ''], [5, []]],
    ['url', 'url', [null, ''], [5]],
    ['descricao', 'descricao_completa', [null, '', '<p><br/></p>', '<p>&nbsp;</p>', ' '], [5, {}]],
    ['peso', 'peso', [null, '', 0, -0, '0', '0.000'], ['0,5', -1, '-1', '1e3', {}, Number.NaN]],
    ['altura', 'altura', [null, '', 0, '0'], ['x', ' ', true]],
    ['marca', 'marca', [null, ''], ['/api/v1/categoria/5', 5, '/api/v1/marca/05', {}]],
    ['pai', 'pai', [null, ''], ['/api/v1/marca/5', 'None']],
    ['destaque', 'destaque', [null], ['true', 1, '']],
    ['usado', 'usado', [null], ['false', 0]],
    ['ativo', 'ativo', [null], ['true', 1]],
    ['gtin', 'gtin', [null, '', undefined], [{}, Number.NaN, true]],
    ['video', 'url_video_youtube', [null, '', undefined], [5, {}]],
  ])('%s: empty and unreadable are two answers', (campo, chave, vazios, ilegiveis) => {
    for (const v of vazios)
      expect(ler({ [chave]: v }), JSON.stringify(v)).toHaveProperty(campo, null);
    for (const v of ilegiveis) {
      expect(ler({ [chave]: v }), JSON.stringify(v)).not.toHaveProperty(campo);
    }
  });

  it('a list: null and [] are empty, absent and unreadable are unknown', () => {
    for (const campo of ['categorias', 'grades', 'opcoes', 'imagens'] as const) {
      expect(ler({}, { [campo]: NULO })).toHaveProperty(campo, null);
      expect(ler({}, { [campo]: ok() })).toHaveProperty(campo, null);
      expect(ler({}, { [campo]: AUSENTE })).not.toHaveProperty(campo);
      expect(ler({}, { [campo]: ILEGIVEL })).not.toHaveProperty(campo);
    }
  });

  it.each<[string, DetalheComparavelLi, DetalheComparavelLi]>([
    ['weight', { peso: 0.45 }, { peso: '0.450' }],
    ['weight with float noise', { peso: 0.45 }, { peso: '0.450000000000000011' }],
    ['size', { altura: 10 }, { altura: '10.0' }],
    ['brand', { marca: '/v1/marca/5' }, { marca: '/api/v1/marca/5/' }],
    ['code', { gtin: 12 }, { gtin: '12' }],
    ['blank description', { descricao_completa: '' }, { descricao_completa: '<p><br/></p>' }],
  ])('EQUAL: %s', (_caso, a, b) => {
    expect(ler(a)).toEqual(ler(b));
  });

  it.each<[string, DetalheComparavelLi, DetalheComparavelLi]>([
    ['weight', { peso: 0.45 }, { peso: 0.451 }],
    ['size', { altura: 10 }, { altura: 10.1 }],
    ['brand', { marca: '/v1/marca/5' }, { marca: '/v1/marca/50' }],
    ['code', { gtin: '012' }, { gtin: '12' }],
    ['SKU case', { sku: 'abc' }, { sku: 'ABC' }],
    ['SKU space', { sku: 'SKU-A' }, { sku: 'SKU-A ' }],
    ['name space', { nome: 'SKU-A' }, { nome: 'SKU-A ' }],
    ['description', { descricao_completa: 'a<br/>' }, { descricao_completa: 'a<br />' }],
    ['visible dot', { descricao_completa: '' }, { descricao_completa: '<p>.</p>' }],
    ['only an image', { descricao_completa: '' }, { descricao_completa: '<p><img src="x"></p>' }],
  ])('NEAR-MISS: %s', (_caso, a, b) => {
    expect(ler(a)).not.toEqual(ler(b));
  });
});

describe('chaveDeOpcoesLi', () => {
  const A = { gradeId: 9, opcaoId: 20 };
  const B = { gradeId: 10, opcaoId: 3 };

  it('EQUAL: any order and a repeat, sorted as numbers', () => {
    expect(chaveDeOpcoesLi([A, B])).toBe('9:20,10:3');
    expect(chaveDeOpcoesLi([B, A, B])).toBe('9:20,10:3');
    expect(chaveDeOpcoesLi([A, { gradeId: 9, opcaoId: 3 }])).toBe('9:3,9:20');
  });

  it('NEAR-MISS: one option different, one less, or none', () => {
    expect(chaveDeOpcoesLi([A, { ...B, opcaoId: 4 }])).not.toBe('9:20,10:3');
    expect(chaveDeOpcoesLi([A])).toBe('9:20');
    expect(chaveDeOpcoesLi([])).toBeNull();
  });
});

describe('valoresDoErpLi and camposDiferentesLi', () => {
  it('everything empty in the ERP is left out', () => {
    for (const nome of ['', '  ']) {
      expect(
        valoresDoErpLi({
          nome,
          medidas: SEM_MEDIDAS,
          marcaId: null,
          categoriaIds: [],
          destaque: null,
          usado: null,
        }),
      ).toEqual({});
      expect(valoresDoErpLi({ nome, medidas: SEM_MEDIDAS, marcaId: null })).toEqual({});
    }
  });

  it('the ERP name is exact: its outer spaces stay', () => {
    expect(valoresDoErpLi({ nome: ' Camiseta ', medidas: SEM_MEDIDAS, marcaId: null })).toEqual({
      nome: ' Camiseta ',
    });
  });

  it('a full ERP product equals what the store answers for it', () => {
    const erp = valoresDoErpLi({
      nome: 'Camiseta',
      medidas: { peso: 0.45, altura: 2, largura: 20, profundidade: 31 },
      marcaId: 5,
      categoriaIds: [9, 10],
      destaque: false,
      usado: true,
    });
    const detalhe = {
      nome: 'Camiseta',
      peso: '0.450',
      altura: 2,
      largura: 20,
      profundidade: 31,
      marca: '/v1/marca/5',
      destaque: false,
      usado: true,
    };
    const loja = ler(detalhe, { categorias: ok(10, 9) });
    expect(Object.keys(erp)).toHaveLength(9);
    expect(camposDiferentesLi(erp, loja)).toEqual([]);
    // One near-miss per field, in the enum's order.
    const outra = ler(
      {
        nome: 'camiseta',
        peso: 0.451,
        altura: 3,
        largura: 21,
        profundidade: 30,
        marca: '/v1/marca/50',
        destaque: null,
        usado: false,
      },
      { categorias: ok(9) },
    );
    expect(camposDiferentesLi(erp, outra)).toEqual(
      campoProdutoLiSchema.options.filter((campo) => campo in erp),
    );
  });

  it('every whole gram is the same on both sides', () => {
    for (let g = 1; g <= 30_000; g += 1) {
      const medidas = { ...SEM_MEDIDAS, peso: g / 1000 };
      const { peso } = valoresDoErpLi({ nome: '', medidas, marcaId: null });
      if (peso !== String(g) || ler({ peso: (g / 1000).toFixed(3) }).peso !== peso) {
        throw new Error(`${g} g`);
      }
    }
  });

  it('a wanted value differs from an empty and from an unknown one; no opinion never differs', () => {
    const { marca, categorias } = CAMPO_PRODUTO_LI;
    const desejado: ValoresProdutoLi = { marca: '5', categorias: '9' };
    expect(camposDiferentesLi(desejado, { marca: null, categorias: null })).toEqual([
      categorias,
      marca,
    ]);
    expect(camposDiferentesLi(desejado, {})).toEqual([categorias, marca]);
    expect(camposDiferentesLi({}, { marca: '5', nome: 'a' })).toEqual([]);
    expect(camposDiferentesLi({ marca: undefined }, { marca: '5' })).toEqual([]);
    expect(camposDiferentesLi({ gtin: null }, {})).toEqual([CAMPO_PRODUTO_LI.gtin]);
  });
});

describe('nomeParaALojaLi', () => {
  const letras = (n: number) => 'abcdefghij'.repeat(12).slice(0, n);

  it('100 letters the longer store name starts with: the store name stays', () => {
    for (const naLoja of [letras(120), letras(101)]) {
      expect(nomeParaALojaLi(letras(100), naLoja)).toEqual({ nome: naLoja, cortadoNoErp: true });
    }
  });

  it.each([
    ['99 letters', letras(99), letras(120)],
    ['101 letters', letras(101), letras(120)],
    ['one letter different', `X${letras(120).slice(1, 100)}`, letras(120)],
    ['a store name of exactly 100', letras(100), letras(100)],
    ['a shorter store name', letras(100), letras(50)],
    ['no store name', letras(100), null],
    ['a store name that is no text', letras(100), 5],
  ])('NEAR-MISS: %s: the ERP name goes', (_caso, erp, naLoja) => {
    expect(nomeParaALojaLi(erp, naLoja)).toEqual({ nome: erp, cortadoNoErp: false });
  });
});
