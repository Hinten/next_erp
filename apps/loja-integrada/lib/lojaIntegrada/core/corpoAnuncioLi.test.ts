/**
 * A product edit against the store's own detail: what is equal, what refuses the write, and how a
 * value looks on a line. Every refusal has a passing neighbour. Invented values only.
 */
import {
  LiConfigError,
  liProdutoCompletoDetalheSchema,
  type ProdutoAlteradoLi,
  type ProdutoFilhoAlteradoLi,
  type ProdutoPaiAlteradoLi,
} from '@delfrance/integrations-loja-integrada';
import { camposDiferentesLi } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import type { DocData } from '../testing/fakeDb';
import {
  edicaoDoFilhoLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import {
  MAX_TEXTO_NA_LINHA_LI,
  recusasDoCorpoLi,
  valoresDoCorpoLi,
  valoresDoProdutoLi,
  valorParaLinhaLi,
} from './corpoAnuncioLi';

/** A detail as the package hands it over. `semChaves` are missing from the answer. */
function lido(detalhe: DocData, semChaves: readonly string[] = []) {
  const chaves = Object.entries(detalhe).filter(([k]) => !semChaves.includes(k));
  return liProdutoCompletoDetalheSchema.parse(Object.fromEntries(chaves));
}

const diferencas = (p: ProdutoAlteradoLi, detalhe: DocData) =>
  camposDiferentesLi(valoresDoCorpoLi(p), valoresDoProdutoLi(lido(detalhe)));

describe('a body and a detail, through one reader', () => {
  it('a body that repeats the detail differs in nothing, for a main product and a variation', () => {
    expect(diferencas(edicaoDoPaiLi(), paiNaLojaLi())).toEqual([]);
    expect(diferencas(edicaoDoFilhoLi(), filhoNaLojaLi())).toEqual([]);
  });

  it('a variation’s fixed `categorias: null` is not a value, and its body says nothing it does not carry', () => {
    const corpo = valoresDoCorpoLi(edicaoDoFilhoLi());
    expect(Object.keys(corpo).sort()).toEqual(
      [
        'altura',
        'ativo',
        'gtin',
        'largura',
        'marca',
        'mpn',
        'ncm',
        'nome',
        'opcoes',
        'pai',
        'peso',
        'profundidade',
        'sku',
        'video',
      ].sort(),
    );
    // A main product's list is one, empty included.
    expect(valoresDoCorpoLi(edicaoDoPaiLi({ categoriaIds: [] })).categorias).toBeNull();
  });

  it.each<[string, DocData, Partial<ProdutoPaiAlteradoLi>]>([
    ['the weight as text with another number of zeros', { peso: '0.450' }, { peso: 0.45 }],
    ['a brand in the other URI form', { marca: '/v1/marca/1/' }, {}],
    [
      'categories in another order',
      { categorias: ['/api/v1/categoria/2', '/api/v1/categoria/1'] },
      { categoriaIds: [1, 2] },
    ],
    ['a code as a number', { ncm: 12345678 }, { ncm: '12345678' }],
    ['no code and an empty one', { gtin: '', mpn: '' }, {}],
  ])('EQUAL: %s', (_caso, over, edicao) => {
    expect(diferencas(edicaoDoPaiLi(edicao), paiNaLojaLi(over))).toEqual([]);
  });

  it.each<[string, DocData, Partial<ProdutoPaiAlteradoLi>, string]>([
    ['one gram more', { peso: '0.451' }, { peso: 0.45 }, 'peso'],
    ['another brand', { marca: '/api/v1/marca/10' }, {}, 'marca'],
    ['one category less', { categorias: [] }, {}, 'categorias'],
    ['the SKU in another case', { sku: 'sku-a' }, {}, 'sku'],
    ['one space more in the name', { nome: 'Produto 500 ' }, {}, 'nome'],
    ['another code', { ncm: 1234567 }, { ncm: '12345678' }, 'ncm'],
    ['a field the detail does not say', { marca: { id: 1 } }, {}, 'marca'],
  ])('NEAR-MISS: %s', (_caso, over, edicao, campo) => {
    expect(diferencas(edicaoDoPaiLi(edicao), paiNaLojaLi(over))).toEqual([campo]);
  });
});

describe('recusasDoCorpoLi', () => {
  const doPai = (
    over: DocData,
    edicao: Partial<ProdutoPaiAlteradoLi> = {},
    mudaAtivo = false,
    semChaves: readonly string[] = [],
  ) =>
    recusasDoCorpoLi(lido(paiNaLojaLi(over), semChaves), ID_PAI_ANUNCIO_LI, edicaoDoPaiLi(edicao), {
      mudaAtivo,
    }).map((r) => `${r.campo} ${r.motivo}`);
  const doFilho = (
    over: DocData,
    edicao: Partial<ProdutoFilhoAlteradoLi> = {},
    semChaves: readonly string[] = [],
  ) =>
    recusasDoCorpoLi(
      lido(filhoNaLojaLi(over), semChaves),
      ID_FILHO_ANUNCIO_LI,
      edicaoDoFilhoLi(edicao),
      { mudaAtivo: false },
    ).map((r) => `${r.campo} ${r.motivo}`);

  it('an ordinary edit passes: new texts, measures, brand, categories and flags', () => {
    const edicao = {
      nome: 'Outro nome',
      descricaoCompleta: '<p>outro</p>',
      peso: 0.9,
      marcaId: 7,
      categoriaIds: [3, 4],
      destaque: true,
      usado: true,
      ncm: '12345678',
      gtin: '7890000000000',
    };
    expect(doPai({}, edicao)).toEqual([]);
    expect(doFilho({}, { nome: 'Outro', peso: 0.9, descricaoCompleta: '<p>x</p>' })).toEqual([]);
  });

  it('refuses another product, a trashed one and another kind', () => {
    expect(doPai({ id: 999 })).toEqual(['id outro-valor']);
    expect(doPai({ removido: true })).toEqual(['removido outro-valor']);
    // Not said is not "no".
    expect(doPai({ removido: null })).toEqual(['removido desconhecido']);
    expect(doPai({ tipo: 'normal' })).toEqual(['tipo outro-valor']);
  });

  it.each<[string, DocData]>([
    ['sku', { sku: 'sku-a' }],
    ['grades', { grades: ['/api/v1/grades/1'] }],
  ])('a main product never changes its %s', (campo, over) => {
    expect(doPai(over)).toEqual([`${campo} outro-valor`]);
  });

  it.each<[string, DocData]>([
    ['sku', { sku: 'SKU-A-10' }],
    ['pai', { pai: '/api/v1/produto/5000' }],
    ['opcoes', { variacoes: ['/api/v1/grade/8946/variacao/502'] }],
  ])('a variation never changes its %s', (campo, over) => {
    expect(doFilho(over)).toEqual([`${campo} outro-valor`]);
  });

  it('the slug is repeated exactly: `null` is not an empty text, nor an absent key', () => {
    expect(doPai({ apelido: 'outro' })).toEqual(['apelido outro-valor']);
    expect(doPai({ apelido: '' }, { apelido: null })).toEqual(['apelido outro-valor']);
    expect(doPai({}, { apelido: null }, false, ['apelido'])).toEqual(['apelido desconhecido']);
    expect(doPai({ apelido: null }, { apelido: null })).toEqual([]);
  });

  it('only a show or a pause may change `ativo`', () => {
    expect(doPai({ ativo: false }, { ativo: true })).toEqual(['ativo outro-valor']);
    expect(doPai({ ativo: false }, { ativo: true }, true)).toEqual([]);
    expect(doPai({ ativo: false }, { ativo: false })).toEqual([]);
    expect(doPai({ ativo: 'sim' }, {}, true)).toEqual(['ativo desconhecido']);
  });

  it('a field the detail does not say refuses the body that carries it', () => {
    expect(doPai({}, {}, false, ['marca', 'categorias'])).toEqual([
      'categorias desconhecido',
      'marca desconhecido',
    ]);
    expect(doPai({ gtin: { v: 1 } })).toEqual(['gtin desconhecido']);
    // A variation's answer carries no grades, and its body neither.
    expect(doFilho({}, {}, ['grades', 'filhos', 'categorias'])).toEqual([]);
  });

  it.each<[string, DocData, Partial<ProdutoPaiAlteradoLi>]>([
    ['descricao', {}, { descricaoCompleta: '' }],
    ['peso', {}, { peso: null }],
    ['categorias', {}, { categoriaIds: [] }],
    ['marca', {}, { marcaId: null }],
    ['gtin', { gtin: '7890000000000' }, {}],
    ['mpn', { mpn: 'X1' }, {}],
    ['ncm', { ncm: '12345678' }, {}],
    ['video', { url_video_youtube: 'https://video.invalid/1' }, {}],
  ])('never empties the store’s %s', (campo, over, edicao) => {
    expect(doPai(over, edicao)).toEqual([`${campo} apagaria`]);
  });

  it.each<[string, DocData, Partial<ProdutoPaiAlteradoLi>]>([
    ['nome', {}, { nome: ' ' }],
    ['mpn', { mpn: 'ABC' }, { mpn: ' ' }],
    ['ncm', { ncm: '12345678' }, { ncm: '  ' }],
  ])('never blanks the store’s %s', (campo, over, edicao) => {
    expect(doPai(over, edicao)).toEqual([`${campo} apagaria`]);
  });

  it('echoing a blank the store holds passes', () => {
    expect(doPai({ mpn: ' ' }, { mpn: ' ' })).toEqual([]);
  });

  it('sending empty over empty passes', () => {
    expect(
      doPai(
        { descricao_completa: '<p><br/></p>', peso: 0, marca: null, categorias: [] },
        { descricaoCompleta: '', peso: null, marcaId: null, categoriaIds: [] },
      ),
    ).toEqual([]);
  });

  it('a variation’s body with no description: only over a store that says it has none', () => {
    expect(doFilho({ descricao_completa: null })).toEqual([]);
    expect(doFilho({ descricao_completa: '' })).toEqual([]);
    expect(doFilho({ descricao_completa: '<p>da variação</p>' })).toEqual(['descricao apagaria']);
    expect(doFilho({ descricao_completa: 7 })).toEqual(['descricao desconhecido']);
    expect(doFilho({}, {}, ['descricao_completa'])).toEqual(['descricao desconhecido']);
    const descricaoCompleta = '<p>da variação</p>';
    expect(doFilho({ descricao_completa: descricaoCompleta }, { descricaoCompleta })).toEqual([]);
  });

  it('a variation’s own categories and flags are not judged', () => {
    expect(
      doFilho({ categorias: ['/api/v1/categoria/9'], destaque: true, usado: 'sim', imagens: 'x' }),
    ).toEqual([]);
  });

  it('a body no route sends is the package’s own refusal', () => {
    expect(() => doPai({}, { gradeIds: [] })).toThrow(LiConfigError);
    expect(() => doPai({}, { nome: '' })).toThrow(LiConfigError);
  });
});

describe('valorParaLinhaLi', () => {
  const MAX = MAX_TEXTO_NA_LINHA_LI;

  it('cuts a text past the limit and says its full length; at the limit it stays whole', () => {
    expect(valorParaLinhaLi('a'.repeat(MAX))).toBe('a'.repeat(MAX));
    expect(valorParaLinhaLi('a'.repeat(MAX + 1))).toBe(
      `${'a'.repeat(MAX)}<cortado:${String(MAX + 1)}>`,
    );
  });

  it('masks first and cuts second: a token across the limit leaves nothing behind', () => {
    const texto = `${'a'.repeat(MAX - 10)}?token=SEGREDO-1SEGREDO-1`;
    expect(valorParaLinhaLi(texto)).not.toContain('SEG');
    expect(valorParaLinhaLi(`?token=${'S'.repeat(MAX)}&fim=1`)).toBe('?token=<redacted>&fim=1');
  });

  it('reaches every text of an object and a list, and nothing else', () => {
    expect(
      valorParaLinhaLi({ a: ['x?token=abc', 1, null], b: { c: 'token%3Dabc' }, d: undefined }),
    ).toEqual({
      a: ['x?token=<redacted>', 1, null],
      b: { c: 'token%3D<redacted>' },
      d: undefined,
    });
  });
});
