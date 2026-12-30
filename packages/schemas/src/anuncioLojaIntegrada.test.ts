import { describe, expect, it } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  COLECAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  MAX_DESCRICAO_FICHA_LI,
  anuncioLojaIntegradaSchema,
  cabecalhoAnuncioLiSchema,
  camposDiferentesFichaLi,
  etapaAnuncioLiSchema,
  fichaAnuncioLiSchema,
  fichaDesatualizadaLi,
  fichaInicialLi,
  idAnuncioLi,
  mesmaFichaLi,
  textoDoLinkLi,
  type FichaAnuncioLi,
} from './anuncioLojaIntegrada';
import { CAMPO_PRODUTO_LI } from './comparacaoProdutoLojaIntegrada';
import { FASE_FOTOS_LI } from './fotosLojaIntegrada';
import { ALL_DOMAINS } from './registry';
import { bytesDoDocumentoFirestore } from './shared/bytesFirestore';

const MINIMO = {
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  acao: ACAO_ANUNCIO_LI.enviar,
  estado: ESTADO_ANUNCIO_LI.rascunho,
};
const AGORA = 1_790_000_000_000;

describe('idAnuncioLi', () => {
  it('joins the conta and the produto', () => {
    expect(idAnuncioLi('conta-1', 'prod-pai')).toBe('conta-1:prod-pai');
    expect(idAnuncioLi('conta-1', 'a.b:c')).toBe('conta-1:a.b:c');
  });

  it.each([
    ['a conta with a colon', 'conta:1', 'prod-pai'],
    ['an empty produto', 'conta-1', ''],
    ['a path as produto', 'conta-1', 'produtos/prod-pai'],
    ['a reserved result', '__conta', 'prod__'],
    ['a result over 1,500 bytes', 'conta-1', 'p'.repeat(1495)],
  ])('refuses %s', (_r, contaId, produtoId) => {
    expect(() => idAnuncioLi(contaId, produtoId)).toThrow(RangeError);
  });

  it('takes a result of exactly 1,500 bytes', () => {
    expect(idAnuncioLi('conta-1', 'p'.repeat(1492))).toHaveLength(1500);
  });
});

describe('anuncioLojaIntegradaSchema', () => {
  it('a document saved by a click alone has every default', () => {
    expect(anuncioLojaIntegradaSchema.parse(MINIMO)).toEqual({
      ...MINIMO,
      execucao: null,
      seq: 0,
      pausas: 0,
      despacho: null,
      passo: null,
      membros: [],
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
      cadastro: null,
      gate: null,
      orfaos: null,
      ficha: null,
      fichaEm: null,
      fichaEnviadaEm: null,
      pausado: false,
      ocultos: {},
      intencao: null,
      emEscrita: {},
      descricaoNaLoja: null,
      fotos: null,
      progresso: null,
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
      avisos: [],
      url: null,
      urlDe: null,
      iniciadoEm: null,
      atualizadoEm: null,
    });
  });

  it('a code this build does not know still parses', () => {
    const doc = anuncioLojaIntegradaSchema.parse({
      ...MINIMO,
      codigo: 'codigo-de-amanha',
      problemas: [{ produtoId: null, codigo: 'outro', mensagem: 'x' }],
      avisos: [{ codigo: 'mais-um', mensagem: 'x' }],
    });
    expect(doc.codigo).toBe('codigo-de-amanha');
    expect(doc.avisos).toEqual([{ codigo: 'mais-um', caso: null, mensagem: 'x', itens: [] }]);
  });

  it('a note keeps what it was built from, for the task that adds to it', () => {
    const aviso = { codigo: 'na-fila', caso: 'preco', mensagem: 'x', itens: ['SKU-A', 'SKU-B'] };
    expect(anuncioLojaIntegradaSchema.parse({ ...MINIMO, avisos: [aviso] }).avisos).toEqual([
      aviso,
    ]);
  });

  it('a new step starts with no short wait of its own', () => {
    const passo = { produtoId: 'prod-pai', etapa: ETAPA_ANUNCIO_LI.conferirFotos };
    const lido = (p: object) =>
      anuncioLojaIntegradaSchema.parse({ ...MINIMO, pausas: 7, passo: p });
    expect(lido(passo)).toMatchObject({ pausas: 7, passo: { pausas: 0 } });
    expect(lido({ ...passo, pausas: 2 }).passo?.pausas).toBe(2);
  });

  it('a store variation nobody read yet is not one without options', () => {
    const lida = { sku: null, removido: false, opcoes: [] };
    const orfaos = { '1003': null, '1004': lida };
    expect(anuncioLojaIntegradaSchema.parse({ ...MINIMO, orfaos }).orfaos).toEqual(orfaos);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a step below zero', { seq: -1 }],
    ['a produto path in `ocultos`', { ocultos: { 'produtos/prod-a': 1001 } }],
    ['a key of `orfaos` that is no store id', { orfaos: { 'prod-a': null } }],
  ])('refuses %s', (_r, mudanca) => {
    expect(anuncioLojaIntegradaSchema.safeParse({ ...MINIMO, ...mudanca }).success).toBe(false);
  });

  it.each<[string, number, unknown]>([
    ['membros', 51, { produtoId: 'prod-a', idLi: null, feito: false, pular: [] }],
    ['problemas', 51, { produtoId: null, codigo: 'x', mensagem: 'x' }],
    ['avisos', 20, { codigo: 'x', mensagem: 'x' }],
  ])('`%s` holds %i, not one more', (campo, max, item) => {
    const cabe = (n: number) =>
      anuncioLojaIntegradaSchema.safeParse({
        ...MINIMO,
        [campo]: Array.from({ length: n }, () => item),
      }).success;
    expect([cabe(max), cabe(max + 1)]).toEqual([true, false]);
  });

  it('a stamp is in milliseconds, and a date text reads as its milliseconds', () => {
    const lido = (fichaEm: unknown) => anuncioLojaIntegradaSchema.parse({ ...MINIMO, fichaEm });
    expect(lido(AGORA).fichaEm).toBe(AGORA);
    expect(lido(new Date(AGORA).toISOString()).fichaEm).toBe(AGORA);
  });

  it('a pause reads a document whose step and photo phase are newer than this build', () => {
    const novo = {
      ...MINIMO,
      estado: ESTADO_ANUNCIO_LI.executando,
      passo: { produtoId: 'prod-pai', etapa: 'etapa-de-amanha' },
      fotos: { idLi: 1000, fase: 'fase-de-amanha' },
      ocultos: { 'prod-a': 1001 },
    };
    expect(anuncioLojaIntegradaSchema.safeParse(novo).success).toBe(false);
    expect(cabecalhoAnuncioLiSchema.parse(novo)).toEqual({
      ...MINIMO,
      estado: ESTADO_ANUNCIO_LI.executando,
      execucao: null,
      seq: 0,
      pausado: false,
      ocultos: { 'prod-a': 1001 },
      atualizadoEm: null,
    });
  });

  it('is admin-only: no domain, so no rule opens it', () => {
    for (const { schema, meta } of ALL_DOMAINS) {
      expect(schema).not.toBe(anuncioLojaIntegradaSchema);
      expect(meta.collectionPath.split('/')).not.toContain(COLECAO_ANUNCIO_LI);
    }
  });

  it('the largest job fits one document', () => {
    const id = (n: number) => `produto-com-id-comprido-${String(n).padStart(4, '0')}`;
    const ids = Array.from({ length: 51 }, (_, i) => id(i));
    const fotos = Array.from({ length: 20 }, (_, i) => `arquivo-com-id-comprido-${String(i)}`);
    const hash = 'a'.repeat(64);
    const campos = Object.values(CAMPO_PRODUTO_LI);
    const idsLi = Array.from({ length: 60 }, (_, i) => 100_000_000 + i);
    const skus = ids.map((produtoId) => produtoId.padEnd(255, 's'));
    const doc = anuncioLojaIntegradaSchema.parse({
      ...MINIMO,
      execucao: 'e'.repeat(100),
      despacho: hash,
      passo: { produtoId: id(0), etapa: ETAPA_ANUNCIO_LI.conferirCadastro },
      membros: ids.map((produtoId, i) => ({
        produtoId,
        idLi: idsLi[i],
        feito: true,
        pular: etapaAnuncioLiSchema.options,
      })),
      cadastro: {
        categorias: idsLi.map((n) => ({ id: n, nome: 'n'.repeat(255) })),
        marcas: idsLi.map((n) => ({ id: n, nome: 'n'.repeat(255) })),
      },
      gate: { ids: idsLi, aConferir: idsLi, voltas: 3 },
      orfaos: Object.fromEntries(
        idsLi.map((n) => [
          String(n),
          {
            sku: 's'.repeat(255),
            removido: false,
            opcoes: [1, 2, 3].map((g) => ({ gradeId: g, opcaoId: g })),
          },
        ]),
      ),
      ficha: {
        categorias: idsLi.slice(0, 50),
        marca: 5,
        destaque: true,
        usado: false,
        // Three bytes a character.
        descricao: '€'.repeat(MAX_DESCRICAO_FICHA_LI),
      },
      fichaEm: AGORA,
      ocultos: Object.fromEntries(ids.map((produtoId, i) => [produtoId, idsLi[i]])),
      emEscrita: Object.fromEntries(
        ids.map((produtoId, i) => [
          produtoId,
          {
            idLi: idsLi[i],
            resumo: {
              // A field is in one of the two, and this one is the larger.
              ecoados: {},
              enviados: Object.fromEntries(campos.map((c) => [c, { antes: hash, enviado: hash }])),
              tinhaPreco: true,
              estoqueGerenciado: true,
            },
            vezes: 2,
            despacho: hash,
            em: AGORA,
          },
        ]),
      ),
      fotos: {
        idLi: 100_000_000,
        fase: FASE_FOTOS_LI.enviando,
        totalFotos: 20,
        lista: fotos.map((arquivoId) => ({ arquivoId, tabela: false })),
        novas: fotos.map((arquivoId, i) => ({ arquivoId, idLi: 1 + i, tabela: false })),
        recusadas: fotos,
        antigas: idsLi.slice(0, 50),
        emEnvio: { arquivoId: 'arquivo-1', vistas: idsLi.slice(0, 50), em: AGORA },
        naLoja: fotos.map((arquivoId, i) => ({
          arquivoId,
          idLi: 1 + i,
          tabela: false,
          posicao: i,
          principal: false,
        })),
        em: AGORA,
      },
      problemas: ids.map((produtoId) => ({
        produtoId,
        codigo: 'sku-diferente',
        mensagem: 'm'.repeat(1000),
      })),
      avisos: ids.slice(0, 20).map((_, i) => ({
        codigo: 'nome-cortado',
        caso: 'estoque',
        mensagem: 'm'.repeat(1000),
        itens: i < 3 ? skus : [],
      })),
    });
    expect(
      bytesDoDocumentoFirestore(`${COLECAO_ANUNCIO_LI}/${idAnuncioLi('conta-1', id(0))}`, doc),
    ).toBeLessThan(1024 * 1024);
  });
});

const VAZIA: FichaAnuncioLi = {
  categorias: null,
  marca: null,
  destaque: null,
  usado: null,
  descricao: null,
};
const CHEIA: FichaAnuncioLi = {
  categorias: [1, 2],
  marca: 5,
  destaque: true,
  usado: false,
  descricao: 'Texto',
};

describe('fichaAnuncioLiSchema', () => {
  it('an empty card is all null, and a full one is kept', () => {
    expect(fichaAnuncioLiSchema.parse({})).toEqual(VAZIA);
    expect(fichaAnuncioLiSchema.parse(CHEIA)).toEqual(CHEIA);
  });

  it.each([
    ['no category in the list', { categorias: [] }],
    ['51 categories', { categorias: Array.from({ length: 51 }, (_, i) => i + 1) }],
    ['a text id', { marca: '5' }],
    ['the brand 0', { marca: 0 }],
    ['a brand below zero', { marca: -5 }],
    ['half a category', { categorias: [1.5] }],
    ['a text over the limit', { descricao: 'x'.repeat(MAX_DESCRICAO_FICHA_LI + 1) }],
  ])('refuses %s', (_r, ficha) => {
    expect(fichaAnuncioLiSchema.safeParse(ficha).success).toBe(false);
  });
});

describe('mesmaFichaLi', () => {
  it('EQUAL: the same values, and a description null or empty', () => {
    expect(mesmaFichaLi(CHEIA, structuredClone(CHEIA))).toBe(true);
    expect(mesmaFichaLi(VAZIA, { ...VAZIA, descricao: '' })).toBe(true);
  });

  it.each<[string, Partial<FichaAnuncioLi>]>([
    ['the categories in another order', { categorias: [2, 1] }],
    ['one category more', { categorias: [1, 2, 3] }],
    ['no category', { categorias: null }],
    ['another brand', { marca: 6 }],
    ['destaque not set', { destaque: null }],
    ['usado not set', { usado: null }],
    ['one space more in the text', { descricao: 'Texto ' }],
  ])('NEAR-MISS: %s', (_r, mudanca) => {
    expect(mesmaFichaLi(CHEIA, { ...CHEIA, ...mudanca })).toBe(false);
  });

  it('NEAR-MISS: "no" is an answer, "not set" is not', () => {
    expect(mesmaFichaLi({ ...CHEIA, destaque: false }, { ...CHEIA, destaque: null })).toBe(false);
    expect(mesmaFichaLi({ ...CHEIA, usado: false }, { ...CHEIA, usado: null })).toBe(false);
  });
});

describe('camposDiferentesFichaLi', () => {
  it.each<[string, Partial<FichaAnuncioLi>, (keyof FichaAnuncioLi)[]]>([
    ['the categories in another order', { categorias: [2, 1] }, ['categorias']],
    ['one category more', { categorias: [1, 2, 3] }, ['categorias']],
    ['one category less', { categorias: [1] }, ['categorias']],
    ['another brand', { marca: 6 }, ['marca']],
    ['destaque not set', { destaque: null }, ['destaque']],
    ['usado not set, which is not "no"', { usado: null }, ['usado']],
    ['one space more in the text', { descricao: 'Texto ' }, ['descricao']],
    [
      'every field, in the card’s order',
      { descricao: null, usado: true, destaque: false, marca: null, categorias: null },
      ['categorias', 'marca', 'destaque', 'usado', 'descricao'],
    ],
  ])('NEAR-MISS: %s', (_r, mudanca, campos) => {
    const outra = { ...CHEIA, ...mudanca };
    expect(camposDiferentesFichaLi(CHEIA, outra)).toEqual(campos);
    expect(camposDiferentesFichaLi(outra, CHEIA)).toEqual(campos);
  });

  it('EQUAL: the same values, and a description null or empty', () => {
    expect(camposDiferentesFichaLi(CHEIA, structuredClone(CHEIA))).toEqual([]);
    expect(camposDiferentesFichaLi(VAZIA, { ...VAZIA, descricao: '' })).toEqual([]);
  });
});

describe('fichaDesatualizadaLi: an old tab, never a repeated click', () => {
  const outra = { ...CHEIA, marca: 6 };
  it.each([
    ['the page is up to date', 7, 7, CHEIA, outra, false],
    ['the first save', null, null, null, CHEIA, false],
    ['an old tab with other values', 6, 7, CHEIA, outra, true],
    ['an old tab from before the first save', null, 7, CHEIA, outra, true],
    ['a repeated click after a lost answer', 6, 7, CHEIA, CHEIA, false],
    ['the saved card is gone', 6, null, null, CHEIA, true],
  ])('%s', (_r, vistaEm, guardadaEm, guardada, enviada, esperado) => {
    expect(fichaDesatualizadaLi({ vistaEm, guardadaEm, guardada, enviada })).toBe(esperado);
  });
});

describe('textoDoLinkLi: the text typed on a link', () => {
  const NO_LIMITE = 'x'.repeat(MAX_DESCRICAO_FICHA_LI);

  it.each([
    ['a text', '<p>minha</p>', true],
    ['a blank one is a text too', ' ', true],
    ['of the exact limit', NO_LIMITE, true],
    ['one character over it', `${NO_LIMITE}x`, false],
  ])('%s: whole, and whether a card holds it', (_r, texto, cabe) => {
    expect(textoDoLinkLi({ descricao_html: texto })).toEqual({ texto, cabe });
    expect(fichaAnuncioLiSchema.safeParse({ descricao: texto }).success).toBe(cabe);
  });

  it.each([
    ['no field', {}],
    ['an empty text', { descricao_html: '' }],
    ['null', { descricao_html: null }],
    ['not a text', { descricao_html: 7 }],
    ['an inherited one', Object.create({ descricao_html: 'herdada' }) as Record<string, unknown>],
  ])('none: %s', (_r, link) => {
    expect(textoDoLinkLi(link)).toBeNull();
  });
});

describe('fichaInicialLi: the card before its first save', () => {
  const link = (extra: Record<string, unknown>, conta = 'conta-1') => ({
    contaLojaIntegrada: `documents/integracao/${conta}`,
    ...extra,
  });
  const categoria = (n: number) => `/api/v1/categoria/${String(n)}`;
  const VALORES = {
    categorias: [categoria(1), '/v1/categoria/2/'],
    marca: '/api/v1/marca/5',
    destaque: true,
    usado: false,
    descricao_html: 'Texto',
  };
  /** Every answer is a card the schema takes. */
  const inicial = (links: readonly unknown[], ehUsado: boolean | null = null) => {
    const ficha = fichaInicialLi({ contaId: 'conta-1', links, ehUsado });
    expect(fichaAnuncioLiSchema.parse(ficha)).toEqual(ficha);
    return ficha;
  };

  it('a linked product: its own link, and nothing from the produto', () => {
    expect(inicial([link({ id: 1000, ...VALORES })], true)).toEqual(CHEIA);
    expect(inicial([link({ id: 1000 })], true)).toEqual(VAZIA);
  });

  it('two documents of one link: the first value of each field', () => {
    expect(
      inicial([
        link({ id: 1000, marca: null, destaque: false, descricao_html: '' }),
        link({ id: 1000, ...VALORES }),
      ]),
    ).toEqual({ ...CHEIA, destaque: false });
  });

  it('NEAR-MISS: a draft, or another store product, never fills a gap of the link', () => {
    expect(
      inicial([
        link({ id: null, ...VALORES }),
        link({ id: 1001, removido: true, ...VALORES }),
        link({ id: 1000, marca: '/api/v1/marca/7' }),
      ]),
    ).toEqual({ ...VAZIA, marca: 7 });
  });

  it('not linked yet: the old draft, and "usado" from the produto when the draft does not say', () => {
    expect(inicial([link({ id: null, ...VALORES })], true)).toEqual(CHEIA);
    expect(inicial([link({ descricao_html: 'Texto' })], true)).toEqual({
      ...VAZIA,
      usado: true,
      descricao: 'Texto',
    });
  });

  it('no document of this conta: empty, with the produto’s "usado"', () => {
    expect(inicial([], true)).toEqual({ ...VAZIA, usado: true });
    expect(inicial([link({ id: 1000, ...VALORES }, 'conta-2'), null], false)).toEqual({
      ...VAZIA,
      usado: false,
    });
  });

  it('a link that must be undone keeps its text: the first id, never a mix of two', () => {
    expect(inicial([link({ id: '1000', ...VALORES })])).toEqual(CHEIA);
    expect(
      inicial([
        link({ id: 1000, descricao_html: 'Primeiro' }),
        link({ id: 1001, ...VALORES }),
        link({ id: null, ...VALORES }),
      ]),
    ).toEqual({ ...VAZIA, descricao: 'Primeiro' });
  });

  it('a link that must be undone: nothing from the produto, and an id in the trash is an id', () => {
    const dois = [
      link({ id: null, descricao_html: 'Rascunho' }),
      link({ id: 1000, removido: true, descricao_html: 'Primeiro' }),
      link({ id: 1001, removido: true }),
    ];
    expect(inicial(dois, true)).toEqual({ ...VAZIA, descricao: 'Primeiro' });
  });

  it('50 categories are kept', () => {
    const categorias = Array.from({ length: 50 }, (_, i) => categoria(i + 1));
    expect(inicial([link({ id: 1000, categorias })]).categorias).toHaveLength(50);
  });

  it.each([
    ['an empty list', [], null],
    ['one that does not read: never a shorter path', [categoria(1), 'Vestuário'], null],
    ['another resource', ['/api/v1/marca/1'], null],
    ['a text instead of a list', categoria(1), null],
    ['51 of them', Array.from({ length: 51 }, (_, i) => categoria(i + 1)), null],
    ['a repeated one', [categoria(2), categoria(1), categoria(2)], [2, 1]],
  ])('categories: %s', (_r, categorias, esperado) => {
    expect(inicial([link({ id: 1000, categorias })]).categorias).toEqual(esperado);
  });

  it('a bad list does not hide the good one of the next document', () => {
    expect(
      inicial([link({ id: 1000, categorias: [] }), link({ id: 1000, categorias: [categoria(3)] })])
        .categorias,
    ).toEqual([3]);
  });

  it('a text over the limit is left out; one of the exact length stays', () => {
    const texto = 'x'.repeat(MAX_DESCRICAO_FICHA_LI);
    expect(inicial([link({ id: 1000, descricao_html: texto })]).descricao).toBe(texto);
    expect(inicial([link({ id: 1000, descricao_html: `${texto}x` })]).descricao).toBeNull();
  });
});
