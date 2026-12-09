import { RECURSO_URI_LI } from '@delfrance/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { criarClienteLeituraLi, type LiLeituraClient, URL_BASE_LI } from '../src/client';
import { criarClienteEscritaLi } from '../src/escrita';
import { LiConfigError, LiSchemaError } from '../src/errors';
import * as barril from '../src/index';
import {
  lerIdsDaListaLi,
  lerImagensDaListaLi,
  lerOpcoesDaListaLi,
  lerProdutosPorSkuLi,
} from '../src/produtosPublicacao';
import { liProdutoCompletoDetalheSchema } from '../src/types';
import {
  produtoDetalheExemplo,
  produtoFilhoCriadoExemplo,
  produtoFiltroSkuExemplo,
  produtoPaiCriadoExemplo,
} from './_fixtures/especificacao';
import { json, mockFetch, requisicao, texto, TOKEN, verificarSoGet } from './_helpers/mockFetch';

/**
 * The reads a product publish decides on (`produtosPublicacao.ts`): the SKU
 * search, the full produto detail schema and its list readers. Nothing here
 * reaches Loja Integrada: every client gets a stub `fetch`, the global one
 * throws for the whole file, and the `afterEach` asserts every request was a
 * `GET` with no body.
 *
 * The public document's own examples pin what it shows; every other row is
 * INVENTED.
 */

const fetchGlobal = vi.fn(() => {
  throw new Error('fetch global chamado num teste da busca por SKU');
});

beforeEach(() => {
  fetchGlobal.mockClear();
  vi.stubGlobal('fetch', fetchGlobal);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchGlobal).not.toHaveBeenCalled();
  verificarSoGet();
});

function cliente(fetch: typeof globalThis.fetch): {
  c: LiLeituraClient;
  credenciais: () => number;
} {
  let pedidas = 0;
  const c = criarClienteLeituraLi({
    obterCredencial: () => {
      pedidas += 1;
      return { token: TOKEN, ref: 'ref-A' };
    },
    fetch,
    gerarCorrelationId: () => 'corr-1',
  });
  return { c, credenciais: () => pedidas };
}

const META = { limit: 100, next: null, offset: 0, previous: null, total_count: 1 };
const LINHA = {
  id: 2301,
  sku: 'SKU-1',
  tipo: 'atributo',
  ativo: true,
  bloqueado: false,
  removido: false,
};

/** The search over one answered page. */
function buscar(objects: readonly unknown[], meta: Record<string, unknown> = {}) {
  const f = mockFetch(() =>
    json({ meta: { ...META, total_count: objects.length, ...meta }, objects }),
  );
  return lerProdutosPorSkuLi(cliente(f).c, 'SKU-1');
}

async function falha(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error('esperava uma rejeição');
    },
    (e: unknown) => e,
  );
}

/* -------------------------------------------------------------------------- */
/*                               The SKU search                               */
/* -------------------------------------------------------------------------- */

describe('lerProdutosPorSkuLi — the request', () => {
  it('sends exactly `sku`, URL-encoded, and `limit`: no removido, no offset', async () => {
    const f = mockFetch(() => json({ meta: { ...META, total_count: 0 }, objects: [] }));
    await lerProdutosPorSkuLi(cliente(f).c, 'a b+c/&ç');
    const { url } = requisicao(f);
    expect(url.href).toBe(`${URL_BASE_LI}/v1/produto/?sku=a+b%2Bc%2F%26%C3%A7&limit=100`);
    expect([...url.searchParams]).toEqual([
      ['sku', 'a b+c/&ç'],
      ['limit', '100'],
    ]);
    expect(f).toHaveBeenCalledTimes(1);
  });

  // The last one spells its cedilla as two code points: a normaliser would join them.
  it.each([' A ', '00012', '👕-M', "a'b%20c", 'CALC\u0327A'])(
    '%j is sent verbatim, never trimmed or normalised',
    async (sku) => {
      const f = mockFetch(() => json({ meta: { ...META, total_count: 0 }, objects: [] }));
      await lerProdutosPorSkuLi(cliente(f).c, sku);
      expect(requisicao(f).url.searchParams.get('sku')).toBe(sku);
    },
  );

  it.each<[string, unknown]>([
    ['empty', ''],
    ['blank', '  '],
    ['a tab', '\t'],
    ['a lone high surrogate', 'A\ud83d'],
    ['a lone low surrogate', '\udc55-M'],
    ['a number', 3025],
    ['null', null],
    ['undefined', undefined],
  ])(
    'a SKU that is %s → LiConfigError("sku"); nothing fetched, no credential read',
    async (_c, sku) => {
      const f = mockFetch(() => json({ meta: META, objects: [LINHA] }));
      const { c, credenciais } = cliente(f);
      const err = await falha(lerProdutosPorSkuLi(c, sku as string));
      expect(err).toBeInstanceOf(LiConfigError);
      expect((err as LiConfigError).motivo).toBe('sku');
      expect(f).not.toHaveBeenCalled();
      expect(credenciais()).toBe(0);
    },
  );

  it('the caller’s cancelled signal sends nothing, and its own reason comes back', async () => {
    const f = mockFetch(() => json({ meta: META, objects: [LINHA] }));
    const sinal = AbortSignal.abort(new RangeError('motivo do chamador'));
    expect(await falha(lerProdutosPorSkuLi(cliente(f).c, 'SKU-1', { sinal }))).toBe(sinal.reason);
    expect(f).not.toHaveBeenCalled();
  });

  it('the reads reach the barrel', () => {
    for (const nome of [
      'lerProdutosPorSkuLi',
      'lerIdsDaListaLi',
      'lerOpcoesDaListaLi',
      'lerImagensDaListaLi',
    ]) {
      expect(typeof (barril as Record<string, unknown>)[nome], nome).toBe('function');
    }
  });
});

describe('lerProdutosPorSkuLi — absence needs positive proof', () => {
  it("the document's `sku` example is complete, its row projected", async () => {
    const r = await lerProdutosPorSkuLi(
      cliente(mockFetch(() => json(produtoFiltroSkuExemplo))).c,
      '3025',
    );
    const [exemplo] = produtoFiltroSkuExemplo.objects;
    expect(exemplo).toHaveProperty('descricao_completa');
    expect(r).toEqual({
      busca: 'completa',
      correlationId: 'corr-1',
      refCredencial: 'ref-A',
      linhas: [
        {
          id: exemplo.id,
          sku: '3025',
          tipo: 'atributo',
          ativo: true,
          bloqueado: false,
          removido: false,
        },
      ],
    });
  });

  it.each<[string, readonly unknown[], Record<string, unknown>]>([
    ['no row, total 0', [], { total_count: 0 }],
    ['one row, total 1', [LINHA], { total_count: 1 }],
    ['one row, total "1" as text', [LINHA], { total_count: '1' }],
  ])('%s → completa', async (_caso, objects, meta) => {
    const r = await buscar(objects, meta);
    expect(r.busca).toBe('completa');
    expect(r.linhas).toHaveLength(objects.length);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a next page', { next: '/api/v1/produto?limit=100&offset=100' }],
    ['a next page nobody can follow', { next: 'x' }],
    ['an empty next', { next: '' }],
    ['another offset', { offset: 20 }],
    ['a total above the rows', { total_count: 2 }],
    ['a total below the rows', { total_count: 0 }],
    ['no total', { total_count: undefined }],
    ['a null total', { total_count: null }],
    ['an empty total', { total_count: '' }],
  ])('one row with %s → incompleta, the row kept', async (_caso, meta) => {
    const r = await buscar([LINHA], meta);
    expect(r.busca).toBe('incompleta');
    expect(r.linhas).toEqual([LINHA]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a next page', { next: '/api/v1/produto?limit=100&offset=100' }],
    ['an empty next', { next: '' }],
    ['another offset', { offset: 20 }],
    ['a total of 1', { total_count: 1 }],
    ['no total', { total_count: undefined }],
    ['a null total', { total_count: null }],
    ['an empty total', { total_count: '' }],
  ])('NO row with %s → incompleta: it does not prove absence', async (_caso, meta) => {
    expect(await buscar([], meta)).toMatchObject({ busca: 'incompleta', linhas: [] });
  });

  it.each<[string, unknown, string]>([
    ['no sku key', { id: 2302 }, 'sku'],
    ['a numeric sku', { id: 2302, sku: 3025 }, 'sku'],
    ['no id', { sku: 'SKU-2' }, 'id'],
    ['an id of 0', { id: 0, sku: 'SKU-2' }, 'id'],
  ])(
    'a row with %s → ilegivel, by position and field path, the good rows kept',
    async (_c, ruim, campo) => {
      const outra = { ...LINHA, id: 2303, sku: 'SKU-3' };
      const r = await buscar([LINHA, ruim, outra]);
      expect(r).toMatchObject({ busca: 'ilegivel', linhas: [LINHA, outra] });
      expect(r.busca === 'ilegivel' ? r.ilegiveis : null).toEqual([
        { indice: 1, campos: [expect.stringContaining(campo)] },
      ]);
    },
  );

  it('a row that is not an object → ilegivel, and its text is nowhere in the result', async () => {
    const r = await buscar(['TEXTO-DA-LINHA']);
    expect(r).toMatchObject({ busca: 'ilegivel', linhas: [], ilegiveis: [{ indice: 0 }] });
    expect(JSON.stringify(r)).not.toContain('TEXTO-DA-LINHA');
  });

  it('an unreadable row AND a next page → ilegivel', async () => {
    const r = await buscar([{ id: 2302 }], { next: '/api/v1/produto?limit=100&offset=100' });
    expect(r.busca).toBe('ilegivel');
  });

  it("near-miss: `sku: null` and `sku: ''` are readable, and stay distinct", async () => {
    const r = await buscar([
      { ...LINHA, sku: null },
      { ...LINHA, sku: '' },
    ]);
    expect(r.busca).toBe('completa');
    expect(r.linhas.map((l) => l.sku)).toEqual([null, '']);
  });

  it('a row with ANOTHER SKU is returned as it is: the filter is not trusted', async () => {
    const outras = [
      { ...LINHA, sku: 'SKU-10' },
      { ...LINHA, sku: 'sku-1' },
      { ...LINHA, sku: 'SKU-1 ' },
    ];
    expect((await buscar(outras)).linhas).toEqual(outras);
  });

  it('the flags and the tipo are raw: any type, or none', async () => {
    const r = await buscar([
      { id: 1, sku: 'A', ativo: 'true', bloqueado: 0, removido: null, tipo: 7 },
      { id: 2, sku: 'B' },
    ]);
    expect(r.linhas).toEqual([
      { id: 1, sku: 'A', ativo: 'true', bloqueado: 0, removido: null, tipo: 7 },
      { id: 2, sku: 'B' },
    ]);
  });

  it('a malformed envelope is LiSchemaError, never "no hit"', async () => {
    for (const corpo of [{}, [], { objects: [] }, { meta: META }, { meta: META, objects: null }]) {
      const err = await falha(lerProdutosPorSkuLi(cliente(mockFetch(() => json(corpo))).c, 'A'));
      expect(err, JSON.stringify(corpo)).toBeInstanceOf(LiSchemaError);
    }
    const vazio = await falha(lerProdutosPorSkuLi(cliente(mockFetch(() => texto('', 200))).c, 'A'));
    expect(vazio).toBeInstanceOf(LiSchemaError);
  });

  it('works the same over the WRITE client, through a one-line adapter', async () => {
    const f = mockFetch(() => json({ meta: META, objects: [LINHA] }));
    const escrita = criarClienteEscritaLi({
      obterCredencial: () => ({ token: TOKEN, ref: 'ref-W' }),
      fetch: f,
      gerarCorrelationId: () => 'corr-w',
    });
    const adaptado: LiLeituraClient = { get: (p) => escrita.lerAntesDeEscreverLi(p) };
    expect(await lerProdutosPorSkuLi(adaptado, 'SKU-1')).toEqual({
      busca: 'completa',
      linhas: [LINHA],
      correlationId: 'corr-w',
      refCredencial: 'ref-W',
    });
    expect(requisicao(f).url.search).toBe('?sku=SKU-1&limit=100');
  });
});

/* -------------------------------------------------------------------------- */
/*                               The full detail                              */
/* -------------------------------------------------------------------------- */

describe('liProdutoCompletoDetalheSchema — raw, and absent is not empty', () => {
  const DECISAO = {
    id: 2301,
    tipo: 'atributo',
    ativo: true,
    bloqueado: false,
    removido: false,
    preco_cheio: null,
    preco_promocional: null,
    preco_custo: null,
    preco_sob_consulta: false,
  };
  const ACRESCENTADAS = [
    'sku',
    'nome',
    'apelido',
    'descricao_completa',
    'destaque',
    'usado',
    'peso',
    'altura',
    'largura',
    'profundidade',
    'categorias',
    'marca',
    'grades',
    'variacoes',
    'filhos',
    'pai',
    'imagens',
    'imagem_principal',
    'estoque_gerenciado',
    'estoque_quantidade',
    'gtin',
    'mpn',
    'ncm',
    'url_video_youtube',
    'url',
  ];

  it('the declared leaves are the nine a write decides on and these twenty-five', () => {
    expect(Object.keys(liProdutoCompletoDetalheSchema.shape)).toEqual([
      ...Object.keys(DECISAO),
      ...ACRESCENTADAS,
    ]);
    expect(ACRESCENTADAS).toHaveLength(25);
  });

  it.each(ACRESCENTADAS)(
    '%s: absent, null, empty text, [], {}, 0 and false stay apart',
    (chave) => {
      const semChave = liProdutoCompletoDetalheSchema.parse(DECISAO);
      expect(chave in semChave).toBe(false);
      for (const valor of [null, '', [], {}, 0, false, ' ', 'x']) {
        const lido = liProdutoCompletoDetalheSchema.parse({ ...DECISAO, [chave]: valor });
        expect((lido as Record<string, unknown>)[chave], JSON.stringify(valor)).toStrictEqual(
          valor,
        );
      }
    },
  );

  it.each(Object.keys(DECISAO))('a detail without `%s` is refused', (chave) => {
    const { [chave as 'id']: _fora, ...resto } = DECISAO;
    const lido = liProdutoCompletoDetalheSchema.safeParse(resto);
    expect(lido.success).toBe(false);
    expect(lido.error?.issues.map((i) => i.path)).toEqual([[chave]]);
  });

  it('a weight’s float noise is carried verbatim, as the text it is', () => {
    const { peso } = produtoPaiCriadoExemplo;
    expect(peso).toHaveLength(56);
    expect(liProdutoCompletoDetalheSchema.parse({ ...DECISAO, peso }).peso).toBe(peso);
  });

  it("the document's detail example parses, every leaf as received", () => {
    expect(liProdutoCompletoDetalheSchema.parse(produtoDetalheExemplo)).toEqual(
      produtoDetalheExemplo,
    );
  });
});

describe('the list readers — read whole, or say why not', () => {
  const LEITORES = [
    ['lerIdsDaListaLi', (v: unknown) => lerIdsDaListaLi(v, RECURSO_URI_LI.produto)],
    ['lerOpcoesDaListaLi', lerOpcoesDaListaLi],
    ['lerImagensDaListaLi', lerImagensDaListaLi],
  ] as const;

  it.each(LEITORES)('%s: absent, null, [] and not-a-list are four answers', (_nome, ler) => {
    expect(ler(undefined)).toEqual({ leitura: 'ausente' });
    expect(ler(null)).toEqual({ leitura: 'nulo' });
    expect(ler([])).toEqual({ leitura: 'ok', itens: [] });
    for (const valor of ['', '/api/v1/produto/1', {}, { 0: 'x', length: 1 }, 0, false]) {
      expect(ler(valor), JSON.stringify(valor)).toEqual({ leitura: 'ilegivel' });
    }
  });

  it('ids: both URI spellings and one trailing slash are the same id; order and repeats kept', () => {
    expect(
      lerIdsDaListaLi(
        ['/api/v1/produto/12', '/v1/produto/7', '/api/v1/produto/12/', '/v1/produto/7/'],
        RECURSO_URI_LI.produto,
      ),
    ).toEqual({ leitura: 'ok', itens: [12, 7, 12, 7] });
  });

  it.each<[string, unknown]>([
    ['another resource', '/api/v1/categoria/7'],
    ['a query', '/api/v1/produto/7?id_externo=1'],
    ['a leading zero', '/api/v1/produto/07'],
    ['two trailing slashes', '/api/v1/produto/7//'],
    ['None', '/api/v1/produto/None'],
    ['a bare id', 7],
    ['null', null],
    ['an empty text', ''],
  ])('ids: ONE element that is %s makes the whole list ilegivel', (_caso, ruim) => {
    const boas = ['/api/v1/produto/1', '/api/v1/produto/2'];
    expect(lerIdsDaListaLi(boas, RECURSO_URI_LI.produto).leitura).toBe('ok');
    for (const lista of [[ruim], [ruim, ...boas], [...boas, ruim]]) {
      expect(lerIdsDaListaLi(lista, RECURSO_URI_LI.produto)).toEqual({ leitura: 'ilegivel' });
    }
  });

  it('ids: a parent’s grades are the PLURAL resource, never the singular one', () => {
    const { grades } = RECURSO_URI_LI;
    expect(lerIdsDaListaLi(['/api/v1/grades/31'], grades)).toEqual({ leitura: 'ok', itens: [31] });
    expect(lerIdsDaListaLi(['/api/v1/grade/31'], grades)).toEqual({ leitura: 'ilegivel' });
  });

  it('options: both ids of each URI, in order; one bad element makes the list ilegivel', () => {
    expect(
      lerOpcoesDaListaLi(['/api/v1/grade/31/variacao/41', '/v1/grade/32/variacao/42/']),
    ).toEqual({
      leitura: 'ok',
      itens: [
        { gradeId: 31, opcaoId: 41 },
        { gradeId: 32, opcaoId: 42 },
      ],
    });
    expect(lerOpcoesDaListaLi(produtoFilhoCriadoExemplo.variacoes)).toMatchObject({
      leitura: 'ok',
      itens: { length: 2 },
    });
    for (const ruim of ['/api/v1/grades/31/variacao/41', '/api/v1/grade/31/variacao/041', null]) {
      expect(lerOpcoesDaListaLi(['/api/v1/grade/31/variacao/41', ruim])).toEqual({
        leitura: 'ilegivel',
      });
    }
  });

  it('photos: the own id, and posicao, principal and caminho raw — nothing else', () => {
    expect(
      lerImagensDaListaLi([
        { id: 51, imagem_id: 61, posicao: '0', principal: true, caminho: 'a.jpg', grande: 'x' },
        { id: '52', posicao: null, principal: null, caminho: null },
        { id: 53 },
      ]),
    ).toEqual({
      leitura: 'ok',
      itens: [
        { id: 51, posicao: '0', principal: true, caminho: 'a.jpg' },
        { id: 52, posicao: null, principal: null, caminho: null },
        { id: 53 },
      ],
    });
    expect(lerImagensDaListaLi(produtoDetalheExemplo.imagens)).toMatchObject({
      leitura: 'ok',
      itens: [{ posicao: '0' }, { posicao: null }],
    });
  });

  it.each<[string, unknown]>([
    ['no id', { imagem_id: 61, posicao: '0' }],
    ['a null id', { id: null }],
    ['an id of 0', { id: 0 }],
    ['no object', '/api/v1/produto_imagem/51'],
    ['null', null],
  ])('photos: ONE with %s makes the whole list ilegivel: no photo goes missing', (_caso, ruim) => {
    expect(lerImagensDaListaLi([{ id: 51 }, ruim, { id: 52 }])).toEqual({ leitura: 'ilegivel' });
  });
});
