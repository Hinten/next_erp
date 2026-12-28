import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type ChamadaLi, type OpcoesClienteLi, URL_BASE_LI } from '../src/client';
import { criarClienteEscritaLi, type LiEscritaClient } from '../src/escrita';
import {
  LiConfigError,
  LiError,
  LiHttpError,
  LiNetworkError,
  LiNotFoundError,
  LiThrottleError,
  LiTimeoutError,
  type MetodoEscritaLi,
} from '../src/errors';
import * as barril from '../src/index';
import type { OpcoesEscritaLi } from '../src/pedidosEscrita';
import { PRAZO_LI_MS } from '../src/prazos';
import {
  alterarProdutoLi,
  apagarImagemProdutoLi,
  criarImagemProdutoLi,
  criarProdutoFilhoLi,
  criarProdutoPaiLi,
  type ImagemNovaLi,
  montarProdutoAlteradoLi,
  montarProdutoFilhoNovoLi,
  montarProdutoPaiNovoLi,
  type ProdutoFilhoAlteradoLi,
  type ProdutoFilhoNovoLi,
  type ProdutoPaiAlteradoLi,
  type ProdutoPaiNovoLi,
} from '../src/produtosEscrita';
import * as rotas from '../src/rotasEscrita';
import {
  corpo429Loja,
  imagemCriadaExemplo,
  imagemPostCorpoExemplo,
  produtoFilhoCriadoExemplo,
  produtoFilhoPostCorpoExemplo,
  produtoPaiCriadoExemplo,
  produtoPaiPostCorpoExemplo,
} from './_fixtures/especificacao';
import {
  fetchQueNuncaResponde,
  json,
  mensagensDaCadeia,
  mockFetch,
  observar,
  requisicao,
  texto,
  TOKEN,
  verificarMetodos,
} from './_helpers/mockFetch';

/**
 * The product and photo writes (`produtosEscrita.ts`) and their four routes
 * (`rotasEscrita.ts`), over `mockFetch` only. Nothing here reaches Loja
 * Integrada: every client gets a stub `fetch`, the global one throws for the
 * whole file, and the `afterEach` asserts the exact shape of every request.
 *
 * Every id, SKU, name and URL is INVENTED; the document's examples
 * (`_fixtures/especificacao.ts`) lend their shapes.
 */

const fetchGlobal = vi.fn(() => {
  throw new Error('fetch global chamado num teste de produto');
});

beforeEach(() => {
  fetchGlobal.mockClear();
  vi.stubGlobal('fetch', fetchGlobal);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchGlobal).not.toHaveBeenCalled();
  verificarMetodos(['GET', 'POST', 'PUT', 'DELETE'])();
});

const CAMINHO_PRODUTO = '/v1/produto';
const CAMINHO_PRODUTO_ID = '/v1/produto/2301';
const CAMINHO_IMAGEM = '/v1/produto_imagem';
const CAMINHO_IMAGEM_ID = '/v1/produto_imagem/5101';

const PAI: ProdutoPaiNovoLi = {
  sku: 'SKU-1',
  nome: 'Produto Teste',
  apelido: 'produto-teste',
  peso: 0.3,
  altura: 4,
  largura: 20,
  profundidade: 25,
  marcaId: 4201,
  descricaoCompleta: '<p>Texto do produto</p>',
  destaque: true,
  usado: false,
  gradeIds: [3101, '3102'],
  categoriaIds: [4101],
};

const FILHO: ProdutoFilhoNovoLi = {
  sku: 'SKU-1-M',
  nome: 'Produto Teste M',
  apelido: 'produto-teste-m',
  peso: 0.3,
  altura: 4,
  largura: 20,
  profundidade: 25,
  marcaId: 4202,
  paiId: 2301,
  opcoes: [
    { gradeId: 3101, opcaoId: 3201 },
    { gradeId: '3102', opcaoId: '3301' },
  ],
};

const PAI_ALTERADO: ProdutoPaiAlteradoLi = {
  tipo: 'atributo',
  sku: 'SKU-1',
  nome: 'Produto Teste',
  apelido: 'produto-teste',
  mpn: null,
  ncm: '00000000',
  ativo: true,
  peso: 0.3,
  altura: 4,
  largura: 20,
  profundidade: 25,
  marcaId: 4201,
  descricaoCompleta: '<p>Texto do produto</p>',
  destaque: true,
  usado: false,
  gradeIds: [3101],
  categoriaIds: [4101, 4102],
};

const FILHO_ALTERADO: ProdutoFilhoAlteradoLi = {
  tipo: 'atributo_opcao',
  sku: 'SKU-1-M',
  nome: 'Produto Teste M',
  apelido: '',
  mpn: null,
  ncm: null,
  ativo: false,
  peso: 0.3,
  altura: 4,
  largura: 20,
  profundidade: 25,
  marcaId: 4202,
  paiId: 2301,
  opcoes: [{ gradeId: 3101, opcaoId: 3201 }],
};

const FOTO: ImagemNovaLi = {
  produtoId: 2301,
  url: 'https://fotos.invalid/a.jpg?alt=media',
  mime: 'image/jpeg',
  principal: true,
  posicao: 0,
};

type CorpoLivre = Record<string, unknown>;

/*
 * The exact text each body leaves as, written out by hand: the oracle of every
 * body test below, so a builder is never checked against itself.
 */
const TEXTO_PAI =
  '{"sku":"SKU-1","nome":"Produto Teste","apelido":"produto-teste","mpn":null,"ncm":null,' +
  '"ativo":false,"removido":false,"peso":0.3,"altura":4,"largura":20,"profundidade":25,' +
  '"marca":"/api/v1/marca/4201","tipo":"atributo","descricao_completa":"<p>Texto do produto</p>",' +
  '"destaque":true,"usado":false,"grades":["/api/v1/grades/3101","/api/v1/grades/3102"],' +
  '"categorias":["/api/v1/categoria/4101"]}';
const TEXTO_FILHO =
  '{"sku":"SKU-1-M","nome":"Produto Teste M","apelido":"produto-teste-m","mpn":null,"ncm":null,' +
  '"ativo":false,"removido":false,"peso":0.3,"altura":4,"largura":20,"profundidade":25,' +
  '"marca":"/api/v1/marca/4202","tipo":"atributo_opcao","pai":"/api/v1/produto/2301",' +
  '"variacoes":["/api/v1/grade/3101/variacao/3201","/api/v1/grade/3102/variacao/3301"],' +
  '"categorias":null}';
const TEXTO_PAI_ALTERADO =
  '{"sku":"SKU-1","nome":"Produto Teste","apelido":"produto-teste","mpn":null,"ncm":"00000000",' +
  '"ativo":true,"removido":false,"peso":0.3,"altura":4,"largura":20,"profundidade":25,' +
  '"marca":"/api/v1/marca/4201","tipo":"atributo","descricao_completa":"<p>Texto do produto</p>",' +
  '"destaque":true,"usado":false,"grades":["/api/v1/grades/3101"],' +
  '"categorias":["/api/v1/categoria/4101","/api/v1/categoria/4102"]}';
const TEXTO_FOTO =
  '{"imagem_url":"https://fotos.invalid/a.jpg?alt=media","produto":"/api/v1/produto/2301",' +
  '"mime":"image/jpeg","principal":true,"posicao":0}';
const TEXTO_FILHO_ALTERADO =
  '{"sku":"SKU-1-M","nome":"Produto Teste M","apelido":"","mpn":null,"ncm":null,' +
  '"ativo":false,"removido":false,"peso":0.3,"altura":4,"largura":20,"profundidade":25,' +
  '"marca":"/api/v1/marca/4202","tipo":"atributo_opcao","pai":"/api/v1/produto/2301",' +
  '"variacoes":["/api/v1/grade/3101/variacao/3201"],"categorias":null}';

const corpoDe = (texto: string) => JSON.parse(texto) as CorpoLivre;

const CORPO_FOTO_PRINCIPAL = corpoDe(TEXTO_FOTO);
const CORPO_FOTO_COMUM: CorpoLivre = { ...CORPO_FOTO_PRINCIPAL, principal: false, posicao: 3 };

interface Forma {
  readonly metodo: MetodoEscritaLi;
  readonly caminho: string;
  /** A valid body with every REQUIRED key and no optional one. */
  readonly corpo: CorpoLivre;
  /** How many keys that is: a pinned count, so a table derived from it is never empty. */
  readonly obrigatorias: number;
}

const FORMA = {
  paiNovo: {
    metodo: 'POST',
    caminho: CAMINHO_PRODUTO,
    corpo: corpoDe(TEXTO_PAI),
    obrigatorias: 18,
  },
  filhoNovo: {
    metodo: 'POST',
    caminho: CAMINHO_PRODUTO,
    corpo: corpoDe(TEXTO_FILHO),
    obrigatorias: 16,
  },
  paiAlterado: {
    metodo: 'PUT',
    caminho: CAMINHO_PRODUTO_ID,
    corpo: corpoDe(TEXTO_PAI_ALTERADO),
    obrigatorias: 18,
  },
  filhoAlterado: {
    metodo: 'PUT',
    caminho: CAMINHO_PRODUTO_ID,
    corpo: corpoDe(TEXTO_FILHO_ALTERADO),
    obrigatorias: 16,
  },
  fotoPrincipal: {
    metodo: 'POST',
    caminho: CAMINHO_IMAGEM,
    corpo: CORPO_FOTO_PRINCIPAL,
    obrigatorias: 5,
  },
  fotoComum: {
    metodo: 'POST',
    caminho: CAMINHO_IMAGEM,
    corpo: CORPO_FOTO_COMUM,
    obrigatorias: 5,
  },
} as const satisfies Record<string, Forma>;

type NomeForma = keyof typeof FORMA;
const NOMES_FORMA = Object.keys(FORMA) as NomeForma[];
const PRODUTOS: readonly NomeForma[] = ['paiNovo', 'filhoNovo', 'paiAlterado', 'filhoAlterado'];

function sem(corpo: CorpoLivre, chave: string): CorpoLivre {
  const { [chave]: _fora, ...resto } = corpo;
  return resto;
}

function cliente(
  fetch: typeof globalThis.fetch,
  extra: Partial<OpcoesClienteLi> = {},
): { c: LiEscritaClient; eventos: ChamadaLi[]; credenciais: () => number } {
  let pedidas = 0;
  const eventos: ChamadaLi[] = [];
  const c = criarClienteEscritaLi({
    obterCredencial: () => {
      pedidas += 1;
      return { token: TOKEN, ref: 'ref-A' };
    },
    fetch,
    gerarCorrelationId: () => 'corr-1',
    agora: () => 1_000,
    onChamada: (e) => eventos.push(e),
    ...extra,
  });
  return { c, eventos, credenciais: () => pedidas };
}

async function falha(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error('esperava uma rejeição');
    },
    (e: unknown) => e,
  );
}

const qualquerEco = z.unknown();

/** Refused with `motivo`: nothing fetched, no credential read, no event. */
async function esperaRecusa(
  metodo: MetodoEscritaLi,
  caminho: string,
  corpo: unknown,
  motivo: 'corpo' | 'rota-nao-permitida',
): Promise<LiConfigError> {
  const f = mockFetch(() => texto('', 204));
  const { c, eventos, credenciais } = cliente(f);
  const err = await falha(
    c.enviarEscritaLi({ metodo, operacao: 'direto', caminho, corpo, ecoSchema: qualquerEco }),
  );
  expect(err).toBeInstanceOf(LiConfigError);
  expect((err as LiConfigError).motivo).toBe(motivo);
  expect(f).not.toHaveBeenCalled();
  expect(credenciais()).toBe(0);
  expect(eventos).toEqual([]);
  return err as LiConfigError;
}

/** Sent once, with that verb, path and body; returns the body TEXT. */
async function esperaEnvio(
  metodo: MetodoEscritaLi,
  caminho: string,
  corpo: unknown,
): Promise<string> {
  const f = mockFetch(() => texto('', 204));
  await cliente(f).c.enviarEscritaLi({
    metodo,
    operacao: 'direto',
    caminho,
    corpo,
    ecoSchema: qualquerEco,
  });
  expect(f).toHaveBeenCalledTimes(1);
  const { url, init } = requisicao(f);
  expect(init.method).toBe(metodo);
  expect(url.href).toBe(`${URL_BASE_LI}${caminho}`);
  return init.body as string;
}

/** `forma`'s valid body with `troca` over it, refused by its route. */
function recusaCom(forma: NomeForma, troca: CorpoLivre): Promise<LiConfigError> {
  const { metodo, caminho, corpo } = FORMA[forma];
  return esperaRecusa(metodo, caminho, { ...corpo, ...troca }, 'corpo');
}

/** `forma`'s valid body with `troca` over it, sent; the parsed body that left. */
async function envioCom(forma: NomeForma, troca: CorpoLivre): Promise<CorpoLivre> {
  const { metodo, caminho, corpo } = FORMA[forma];
  return JSON.parse(await esperaEnvio(metodo, caminho, { ...corpo, ...troca })) as CorpoLivre;
}

/** A response whose body stream fails with `erro` after the headers arrived. */
function corpoQueQuebra(status: number, erro: unknown) {
  return mockFetch(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(erro);
          },
        }),
        { status },
      ),
  );
}

/** Headers with `status`, then a stall mid-body until the deadline aborts it. */
function travaNoCorpo(status: number) {
  return mockFetch((_input, init) => {
    const signal = init?.signal;
    const corpo = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    });
    return new Response(corpo, { status });
  });
}

/** The five writes, each with its verb, its path and its documented answer. */
const ESCRITAS = [
  {
    nome: 'criarProdutoPaiLi',
    operacao: 'criarProdutoPai',
    metodo: 'POST',
    caminho: CAMINHO_PRODUTO,
    enviar: (c: LiEscritaClient, o?: OpcoesEscritaLi) => criarProdutoPaiLi(c, PAI, o),
  },
  {
    nome: 'criarProdutoFilhoLi',
    operacao: 'criarProdutoFilho',
    metodo: 'POST',
    caminho: CAMINHO_PRODUTO,
    enviar: (c: LiEscritaClient, o?: OpcoesEscritaLi) => criarProdutoFilhoLi(c, FILHO, o),
  },
  {
    nome: 'alterarProdutoLi',
    operacao: 'alterarProduto',
    metodo: 'PUT',
    caminho: CAMINHO_PRODUTO_ID,
    enviar: (c: LiEscritaClient, o?: OpcoesEscritaLi) => alterarProdutoLi(c, 2301, PAI_ALTERADO, o),
  },
  {
    nome: 'criarImagemProdutoLi',
    operacao: 'criarImagemProduto',
    metodo: 'POST',
    caminho: CAMINHO_IMAGEM,
    enviar: (c: LiEscritaClient, o?: OpcoesEscritaLi) => criarImagemProdutoLi(c, FOTO, o),
  },
  {
    nome: 'apagarImagemProdutoLi',
    operacao: 'apagarImagemProduto',
    metodo: 'DELETE',
    caminho: CAMINHO_IMAGEM_ID,
    enviar: (c: LiEscritaClient, o?: OpcoesEscritaLi) => apagarImagemProdutoLi(c, 5101, o),
  },
] as const;

/* -------------------------------------------------------------------------- */
/*                                The requests                                */
/* -------------------------------------------------------------------------- */

describe('each write — its exact request', () => {
  const TEXTO = [TEXTO_PAI, TEXTO_FILHO, TEXTO_PAI_ALTERADO, TEXTO_FOTO, undefined];

  it.each(ESCRITAS.map((e, i) => ({ ...e, corpo: TEXTO[i] })))(
    '$nome is one $metodo $caminho, with its exact headers and body text',
    async ({ enviar, metodo, caminho, operacao, corpo }) => {
      const f = mockFetch(() => texto('', 204));
      const { c, eventos } = cliente(f);
      await enviar(c);
      expect(f).toHaveBeenCalledTimes(1);
      const { url, init, headers } = requisicao(f);
      expect(init.method).toBe(metodo);
      expect(url.href).toBe(`${URL_BASE_LI}${caminho}`);
      expect(init.redirect).toBe('manual');
      expect(init.body ?? undefined).toBe(corpo);
      expect([...headers.keys()].sort()).toEqual(
        corpo === undefined
          ? ['accept', 'authorization', 'x-correlation-id']
          : ['accept', 'authorization', 'content-type', 'x-correlation-id'],
      );
      expect(eventos).toHaveLength(1);
      expect(eventos[0]).toMatchObject({ operacao, metodo, caminho, query: [], status: 204 });
    },
  );

  it('the DELETE carries no body at all: no `body` key, no Content-Type', async () => {
    const f = mockFetch(() => texto('', 204));
    await apagarImagemProdutoLi(cliente(f).c, '5101');
    const { init, headers } = requisicao(f);
    expect(init.body).toBeUndefined();
    expect(headers.has('content-type')).toBe(false);
  });

  it('an edited child is sent with its pai and options, and no key it does not own', async () => {
    const f = mockFetch(() => texto('', 204));
    await alterarProdutoLi(cliente(f).c, 2302, FILHO_ALTERADO);
    expect(requisicao(f).url.pathname).toBe('/v1/produto/2302');
    expect(requisicao(f).init.body).toBe(TEXTO_FILHO_ALTERADO);
  });

  it('a photo that is not the main one is sent with its own type, flag and position', async () => {
    const f = mockFetch(() => texto('', 204));
    const { c } = cliente(f);
    await criarImagemProdutoLi(c, { ...FOTO, mime: 'image/png', principal: false, posicao: 3 });
    expect(requisicao(f).init.body).toBe(
      '{"imagem_url":"https://fotos.invalid/a.jpg?alt=media","produto":"/api/v1/produto/2301",' +
        '"mime":"image/png","principal":false,"posicao":3}',
    );
    // Near-miss: a main photo anywhere but first is refused, never moved to 0.
    const err = await falha(criarImagemProdutoLi(c, { ...FOTO, principal: true, posicao: 1 }));
    expect(err).toBeInstanceOf(LiConfigError);
    expect((err as LiConfigError).motivo).toBe('corpo');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('the five writes and the three builders reach the barrel; the route helpers do not', () => {
    for (const nome of [
      ...ESCRITAS.map((e) => e.nome),
      'montarProdutoPaiNovoLi',
      'montarProdutoFilhoNovoLi',
      'montarProdutoAlteradoLi',
    ]) {
      expect(typeof (barril as Record<string, unknown>)[nome], nome).toBe('function');
    }
    for (const interno of ['corpoConferidoLi', 'CORPO_PRODUTO_PAI_NOVO', 'rotaDeEscritaLi']) {
      expect(Object.keys(rotas), interno).toContain(interno);
      expect(Object.keys(barril), interno).not.toContain(interno);
    }
  });
});

describe("the public document's examples, through the builders", () => {
  it('the parent: the example minus id_externo, canonical URIs, created hidden, our apelido', () => {
    const { id_externo: _fora, ...exemplo } = produtoPaiPostCorpoExemplo;
    expect(
      montarProdutoPaiNovoLi({
        sku: exemplo.sku,
        nome: exemplo.nome,
        apelido: exemplo.apelido,
        peso: exemplo.peso,
        altura: exemplo.altura,
        largura: exemplo.largura,
        profundidade: exemplo.profundidade,
        marcaId: 4201,
        descricaoCompleta: exemplo.descricao_completa,
        destaque: exemplo.destaque,
        usado: exemplo.usado,
        gradeIds: [3101, 3102],
        categoriaIds: [4101],
      }),
    ).toEqual({
      ...exemplo,
      ativo: false,
      categorias: ['/api/v1/categoria/4101'],
      marca: '/api/v1/marca/4201',
    });
  });

  it('the child: the example minus id_externo, created hidden, plus the keys we always send', () => {
    const { id_externo: _fora, ...exemplo } = produtoFilhoPostCorpoExemplo;
    expect(
      montarProdutoFilhoNovoLi({
        sku: exemplo.sku,
        nome: exemplo.nome,
        apelido: 'produto-exemplo-23',
        peso: exemplo.peso,
        altura: exemplo.altura,
        largura: exemplo.largura,
        profundidade: exemplo.profundidade,
        marcaId: null,
        paiId: 2301,
        opcoes: [
          { gradeId: 3101, opcaoId: 3201 },
          { gradeId: 3102, opcaoId: 3301 },
        ],
      }),
    ).toEqual({
      ...exemplo,
      ativo: false,
      apelido: 'produto-exemplo-23',
      removido: false,
      marca: null,
      categorias: null,
    });
  });

  it('the photo: the example body is exactly what the create sends', async () => {
    const f = mockFetch(() => json(imagemCriadaExemplo, 201));
    await criarImagemProdutoLi(cliente(f).c, {
      produtoId: 2301,
      url: imagemPostCorpoExemplo.imagem_url,
      mime: imagemPostCorpoExemplo.mime,
      principal: true,
      posicao: 0,
    });
    expect(JSON.parse(requisicao(f).init.body as string)).toEqual(imagemPostCorpoExemplo);
  });

  it('near-miss: the raw examples are refused as they stand', async () => {
    await esperaRecusa('POST', CAMINHO_PRODUTO, produtoPaiPostCorpoExemplo, 'corpo');
    await esperaRecusa('POST', CAMINHO_PRODUTO, produtoFilhoPostCorpoExemplo, 'corpo');
  });

  it('the three 201 answers read: the id and the raw leaves, nothing else', async () => {
    const pai = await criarProdutoPaiLi(
      cliente(mockFetch(() => json(produtoPaiCriadoExemplo, 201))).c,
      PAI,
    );
    expect(pai).toEqual({
      criacao: 'criada',
      status: 201,
      aplicada: 'sim',
      correlationId: 'corr-1',
      refCredencial: 'ref-A',
      dados: {
        id: 2301,
        sku: 'SKU-PAI-EXEMPLO',
        tipo: 'atributo',
        ativo: true,
        pai: null,
        grades: ['/api/v1/grades/3101', '/api/v1/grades/3102'],
        variacoes: [],
        apelido: 'produto-exemplo-22',
        url: 'https://loja.example/produto/produto-exemplo-22.html',
      },
    });
    const filho = await criarProdutoFilhoLi(
      cliente(mockFetch(() => json(produtoFilhoCriadoExemplo, 201))).c,
      FILHO,
    );
    expect(filho).toMatchObject({
      criacao: 'criada',
      dados: { id: produtoFilhoCriadoExemplo.id, pai: produtoFilhoCriadoExemplo.pai },
    });
    const foto = await criarImagemProdutoLi(
      cliente(mockFetch(() => json(imagemCriadaExemplo, 201))).c,
      FOTO,
    );
    // `id`, never `imagem_id`: the id a later delete takes.
    expect(foto).toMatchObject({ criacao: 'criada', status: 201 });
    expect(foto.criacao === 'criada' ? foto.dados : null).toEqual({
      id: 5101,
      caminho: '1000/1000001/produto/imagem-exemplo-3.jpg',
      posicao: '0',
      principal: true,
    });
  });

  it.each([123, '123'])('an answered id of %j reads as 123', async (id) => {
    const r = await criarProdutoPaiLi(cliente(mockFetch(() => json({ id }, 201))).c, PAI);
    expect(r).toMatchObject({ criacao: 'criada', dados: { id: 123 } });
  });
});

/* -------------------------------------------------------------------------- */
/*                     The bodies any write client can send                   */
/* -------------------------------------------------------------------------- */

describe('the product and photo bodies — strict, whoever sends them', () => {
  const EXTRAS: CorpoLivre = {
    preco_cheio: 10,
    preco_custo: null,
    estoque_quantidade: 5,
    estoque_gerenciado: true,
    imagens: [],
    imagem_principal: null,
    data_criacao: '2026-01-01T00:00:00',
    data_modificacao: null,
    bloqueado: false,
    id_externo: null,
  };

  it.each(NOMES_FORMA)(
    '%s: a stray key is refused, and the same body without it is sent',
    async (nome) => {
      const { metodo, caminho, corpo } = FORMA[nome];
      expect(Object.keys(EXTRAS)).toHaveLength(10);
      for (const [chave, valor] of Object.entries(EXTRAS)) {
        expect(corpo, chave).not.toHaveProperty(chave);
        await recusaCom(nome, { [chave]: valor });
      }
      expect(JSON.parse(await esperaEnvio(metodo, caminho, corpo))).toEqual(corpo);
    },
  );

  describe('a body accepts exactly these keys: one more is a deliberate edit of this table', () => {
    const NOVO =
      'altura apelido ativo categorias largura marca mpn ncm nome peso profundidade removido sku tipo';
    const ALTERADO = `${NOVO} gtin url_video_youtube`;
    const SO_DO_PAI = 'descricao_completa destaque grades usado';
    const DA_FOTO = 'imagem_url mime posicao principal produto';

    it.each<[MetodoEscritaLi, string, readonly string[]]>([
      ['POST', CAMINHO_PRODUTO, [`${NOVO} ${SO_DO_PAI}`, `${NOVO} pai variacoes`]],
      [
        'PUT',
        CAMINHO_PRODUTO_ID,
        [`${ALTERADO} ${SO_DO_PAI}`, `${ALTERADO} descricao_completa pai variacoes`],
      ],
      ['POST', CAMINHO_IMAGEM, [DA_FOTO, DA_FOTO]],
    ])('%s %s', (metodo, caminho, formas) => {
      const corpo = rotas.rotaDeEscritaLi(caminho, metodo)?.corpo;
      const { options } = corpo as unknown as z.ZodUnion<z.ZodObject[]>;
      expect(options.map((forma) => Object.keys(forma.shape).sort())).toEqual(
        formas.map((chaves) => chaves.split(' ').sort()),
      );
    });
  });

  it.each(NOMES_FORMA)('%s: every required key, removed one by one, is refused', async (nome) => {
    const { metodo, caminho, corpo, obrigatorias } = FORMA[nome];
    const chaves = Object.keys(corpo);
    expect(chaves).toHaveLength(obrigatorias);
    for (const chave of chaves) await esperaRecusa(metodo, caminho, sem(corpo, chave), 'corpo');
  });

  it.each(PRODUTOS)(
    '%s: a weight or a size that is not a finite JSON number is refused',
    async (nome) => {
      for (const peso of ['0.45', Number.NaN, Number.POSITIVE_INFINITY, -0.1]) {
        await recusaCom(nome, { peso });
      }
      for (const medida of ['altura', 'largura', 'profundidade']) {
        for (const valor of ['4', 1.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
          await recusaCom(nome, { [medida]: valor });
        }
      }
      // The decimal neighbour: a weight may have a fraction, a size may not.
      expect(await envioCom(nome, { peso: 1.5, altura: 2 })).toMatchObject({
        peso: 1.5,
        altura: 2,
      });
    },
  );

  it('a CREATE needs a weight and sizes; an EDIT sends back the 0 or null the store holds', async () => {
    for (const nome of ['paiNovo', 'filhoNovo'] as const) {
      for (const valor of [0, null]) {
        for (const chave of ['peso', 'altura', 'largura', 'profundidade']) {
          await recusaCom(nome, { [chave]: valor });
        }
      }
    }
    for (const nome of ['paiAlterado', 'filhoAlterado'] as const) {
      for (const valor of [0, null]) {
        const troca = { peso: valor, altura: valor, largura: valor, profundidade: valor };
        expect(await envioCom(nome, troca)).toMatchObject(troca);
      }
    }
  });

  it('a create is always hidden; an edit may show or hide', async () => {
    for (const nome of ['paiNovo', 'filhoNovo'] as const) await recusaCom(nome, { ativo: true });
    for (const nome of ['paiAlterado', 'filhoAlterado'] as const) {
      for (const ativo of [true, false])
        expect((await envioCom(nome, { ativo })).ativo).toBe(ativo);
      for (const ativo of [null, 'false']) await recusaCom(nome, { ativo });
    }
  });

  it('a parent’s destaque and usado are booleans, never their text', async () => {
    for (const nome of ['paiNovo', 'paiAlterado'] as const) {
      for (const chave of ['destaque', 'usado']) {
        for (const valor of ['false', null]) await recusaCom(nome, { [chave]: valor });
        for (const valor of [true, false]) {
          expect((await envioCom(nome, { [chave]: valor }))[chave]).toBe(valor);
        }
      }
    }
  });

  it.each(PRODUTOS)(
    '%s: `removido: true` is refused: no write can send one to the trash',
    async (nome) => {
      await recusaCom(nome, { removido: true });
      expect((await envioCom(nome, { removido: false })).removido).toBe(false);
    },
  );

  it('apelido: an edit sends the empty or null one a live variation holds; a create needs one', async () => {
    for (const nome of ['paiAlterado', 'filhoAlterado'] as const) {
      for (const apelido of ['', null, 'outro-apelido']) {
        expect((await envioCom(nome, { apelido })).apelido).toBe(apelido);
      }
      await recusaCom(nome, { apelido: 7 });
    }
    for (const nome of ['paiNovo', 'filhoNovo'] as const) {
      for (const apelido of ['', null]) await recusaCom(nome, { apelido });
    }
  });

  it.each(PRODUTOS)(
    '%s: an empty sku or nome is refused; any other goes verbatim, never trimmed',
    async (nome) => {
      for (const chave of ['sku', 'nome']) {
        for (const valor of ['', null]) await recusaCom(nome, { [chave]: valor });
        expect((await envioCom(nome, { [chave]: ' A ' }))[chave]).toBe(' A ');
      }
    },
  );

  it('mpn and ncm: always null on a create, echoed on an edit', async () => {
    for (const nome of ['paiNovo', 'filhoNovo'] as const) {
      for (const chave of ['mpn', 'ncm']) await recusaCom(nome, { [chave]: '00000000' });
    }
    for (const nome of ['paiAlterado', 'filhoAlterado'] as const) {
      for (const valor of ['', null, '00000000']) {
        expect(await envioCom(nome, { mpn: valor, ncm: valor })).toMatchObject({
          mpn: valor,
          ncm: valor,
        });
      }
      for (const chave of ['mpn', 'ncm']) {
        for (const valor of [7, false]) await recusaCom(nome, { [chave]: valor });
      }
    }
  });

  it('gtin and the video URL: a text or no key on an edit, never null or empty; no key on a create', async () => {
    for (const chave of ['gtin', 'url_video_youtube']) {
      for (const nome of ['paiAlterado', 'filhoAlterado'] as const) {
        for (const valor of [null, '']) await recusaCom(nome, { [chave]: valor });
        expect((await envioCom(nome, { [chave]: 'valor-teste' }))[chave]).toBe('valor-teste');
        expect(await envioCom(nome, {})).not.toHaveProperty(chave);
      }
      for (const nome of ['paiNovo', 'filhoNovo'] as const) {
        await recusaCom(nome, { [chave]: 'valor-teste' });
      }
    }
  });

  it('descricao_completa: text (or null, on an edit) on a parent; absent or non-empty on an edited child', async () => {
    expect((await envioCom('paiNovo', { descricao_completa: '' })).descricao_completa).toBe('');
    await recusaCom('paiNovo', { descricao_completa: null });
    for (const valor of ['', null]) {
      const enviado = await envioCom('paiAlterado', { descricao_completa: valor });
      expect(enviado.descricao_completa).toBe(valor);
      await recusaCom('filhoAlterado', { descricao_completa: valor });
    }
    const enviado = await envioCom('filhoAlterado', { descricao_completa: 'x' });
    expect(enviado.descricao_completa).toBe('x');
    await recusaCom('filhoNovo', { descricao_completa: 'x' });
  });

  it('a list is never empty where an empty one would cost the family', async () => {
    for (const nome of ['paiNovo', 'paiAlterado'] as const) {
      await recusaCom(nome, { grades: [] });
      await recusaCom(nome, { grades: null });
    }
    for (const nome of ['filhoNovo', 'filhoAlterado'] as const) {
      await recusaCom(nome, { variacoes: [] });
      await recusaCom(nome, { variacoes: null });
    }
    await recusaCom('paiNovo', { categorias: [] });
    // The one empty list an edit may send back: a live parent in no category.
    expect((await envioCom('paiAlterado', { categorias: [] })).categorias).toEqual([]);
  });

  it('a parent has no pai or options; a child has no grades, flags or category list', async () => {
    for (const nome of ['paiNovo', 'paiAlterado'] as const) {
      await recusaCom(nome, { pai: '/api/v1/produto/2301' });
      await recusaCom(nome, { pai: null });
      await recusaCom(nome, { variacoes: ['/api/v1/grade/3101/variacao/3201'] });
      await recusaCom(nome, { categorias: null });
    }
    for (const nome of ['filhoNovo', 'filhoAlterado'] as const) {
      await recusaCom(nome, { grades: ['/api/v1/grades/3101'] });
      await recusaCom(nome, { destaque: false });
      await recusaCom(nome, { usado: false });
      await recusaCom(nome, { categorias: [] });
      await recusaCom(nome, { pai: null });
    }
  });

  it.each(PRODUTOS)('%s: no other tipo, and not the other shape’s', async (nome) => {
    const { tipo } = FORMA[nome].corpo;
    for (const outro of ['normal', 'kit', 'atributo', 'atributo_opcao'].filter((t) => t !== tipo)) {
      await recusaCom(nome, { tipo: outro });
    }
  });

  describe('a URI goes out in ONE form', () => {
    /** The ways the URI `certa` is NOT sent. */
    const formasErradas = (certa: string): string[] => [
      `${certa}/`,
      `${certa}?id_externo=1`,
      certa.replace('/api/v1/', '/v1/'),
      certa.replace(/([0-9]+)$/, '0$1'),
      certa.replace(/([0-9]+)$/, '0'),
      `https://api.invalid${certa}`,
      `${certa}\n`,
      certa.replace(/([0-9]+)$/, 'None'),
    ];

    it.each([
      ['marca', '/api/v1/marca/2301', 'texto', PRODUTOS],
      ['categorias', '/api/v1/categoria/2301', 'lista', ['paiNovo', 'paiAlterado']],
      ['grades', '/api/v1/grades/2301', 'lista', ['paiNovo', 'paiAlterado']],
      ['pai', '/api/v1/produto/2301', 'texto', ['filhoNovo', 'filhoAlterado']],
      ['variacoes', '/api/v1/grade/3101/variacao/2301', 'lista', ['filhoNovo', 'filhoAlterado']],
      ['produto', '/api/v1/produto/2301', 'texto', ['fotoPrincipal', 'fotoComum']],
    ] as const)('%s', async (chave, certa, tipo, nomes) => {
      const valor = (uri: string) => (tipo === 'lista' ? [certa, uri] : uri);
      for (const nome of nomes) {
        for (const errada of formasErradas(certa)) {
          expect(errada).not.toBe(certa);
          await recusaCom(nome, { [chave]: valor(errada) });
        }
        expect((await envioCom(nome, { [chave]: valor(certa) }))[chave]).toEqual(valor(certa));
      }
    });

    it('a grade is PLURAL on a parent and SINGULAR in an option, never the other way', async () => {
      for (const nome of ['paiNovo', 'paiAlterado'] as const) {
        await recusaCom(nome, { grades: ['/api/v1/grade/3101'] });
      }
      for (const nome of ['filhoNovo', 'filhoAlterado'] as const) {
        await recusaCom(nome, { variacoes: ['/api/v1/grades/3101/variacao/3201'] });
      }
    });

    it('the grade INSIDE an option URI is held to the same form as the option', async () => {
      for (const nome of ['filhoNovo', 'filhoAlterado'] as const) {
        for (const grade of ['grade/03101', 'grade/0', 'grade/None', 'GRADE/3101']) {
          await recusaCom(nome, { variacoes: [`/api/v1/${grade}/variacao/3201`] });
        }
        const variacoes = ['/api/v1/grade/3101/variacao/3201'];
        expect((await envioCom(nome, { variacoes })).variacoes).toEqual(variacoes);
      }
    });

    it('another resource is refused in each field', async () => {
      await recusaCom('paiNovo', { marca: '/api/v1/categoria/4201' });
      await recusaCom('paiNovo', { categorias: ['/api/v1/marca/4101'] });
      await recusaCom('paiNovo', { grades: ['/api/v1/categoria/3101'] });
      await recusaCom('filhoNovo', { pai: '/api/v1/marca/2301' });
      await recusaCom('fotoComum', { produto: '/api/v1/marca/2301' });
    });
  });

  describe('a photo', () => {
    it('the main one goes at position 0 and no other; any other photo goes anywhere', async () => {
      await recusaCom('fotoPrincipal', { posicao: 1 });
      expect(await envioCom('fotoPrincipal', { posicao: 0 })).toMatchObject({ posicao: 0 });
      for (const posicao of [0, 1, 9]) {
        expect(await envioCom('fotoComum', { posicao })).toMatchObject({
          principal: false,
          posicao,
        });
      }
      for (const posicao of ['0', 1.5, -1, null]) await recusaCom('fotoComum', { posicao });
    });

    it('the URL is https and visible ASCII', async () => {
      for (const imagem_url of [
        'http://fotos.invalid/a.jpg',
        'https://fotos.invalid/a b.jpg',
        'https://fotos.invalid/ação.jpg',
        'https://fotos.invalid/a.jpg\n',
        ' https://fotos.invalid/a.jpg',
        'https://',
        'HTTPS://fotos.invalid/a.jpg',
        'data:image/png;base64,AAAA',
        '',
        null,
      ]) {
        await recusaCom('fotoPrincipal', { imagem_url });
      }
      const certa = 'https://fotos.invalid/a%20b.jpg?alt=media&token=x';
      expect((await envioCom('fotoPrincipal', { imagem_url: certa })).imagem_url).toBe(certa);
    });

    it('the address rule has one home, reached from the barrel: the route refuses what it refuses', async () => {
      const recusadas = [
        'http://fotos.invalid/a.jpg',
        'https://fotos.invalid/a b.jpg',
        'https://fotos.invalid/ação.jpg',
        'https://fotos.invalid/a\u0001.jpg',
        'https://fotos.invalid/a\u007f.jpg',
        'https://',
        '',
      ];
      for (const url of recusadas) {
        expect(barril.urlDeImagemAceitaLi(url), url).toBe(false);
        await recusaCom('fotoPrincipal', { imagem_url: url });
      }
      const certa = 'https://fotos.invalid/a%20b.jpg?alt=media&token=x';
      expect(barril.urlDeImagemAceitaLi(certa)).toBe(true);
      expect((await envioCom('fotoPrincipal', { imagem_url: certa })).imagem_url).toBe(certa);
    });

    it('the type is any bare lower-case image type, sent verbatim', async () => {
      for (const mime of [
        'IMAGE/PNG',
        'image/',
        'image/*',
        'image/png; charset=x',
        'image/png ',
        'image/png\n',
        ' image/png',
        'text/html',
        '',
        null,
      ]) {
        await recusaCom('fotoComum', { mime });
      }
      for (const mime of [
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/gif',
        'image/jpg',
        'image/x-ms-bmp',
      ]) {
        for (const nome of ['fotoPrincipal', 'fotoComum'] as const) {
          expect((await envioCom(nome, { mime })).mime).toBe(mime);
        }
      }
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                 The routes                                 */
/* -------------------------------------------------------------------------- */

describe('the write routes match the verb AND the path', () => {
  const CORPO_DA_ROTA: Record<string, unknown> = {
    [CAMINHO_PRODUTO]: FORMA.paiNovo.corpo,
    [CAMINHO_PRODUTO_ID]: FORMA.paiAlterado.corpo,
    [CAMINHO_IMAGEM]: CORPO_FOTO_PRINCIPAL,
    [CAMINHO_IMAGEM_ID]: undefined,
  };

  it.each([
    ['POST', CAMINHO_PRODUTO],
    ['PUT', CAMINHO_PRODUTO_ID],
    ['POST', CAMINHO_IMAGEM],
    ['DELETE', CAMINHO_IMAGEM_ID],
  ] as const)('%s %s is sent; every other verb on that path is not', async (certo, caminho) => {
    for (const metodo of ['PUT', 'POST', 'DELETE'] as const) {
      if (metodo === certo) {
        await esperaEnvio(metodo, caminho, CORPO_DA_ROTA[caminho]);
        continue;
      }
      // Whatever the body: its own, and none at all.
      await esperaRecusa(metodo, caminho, CORPO_DA_ROTA[caminho], 'rota-nao-permitida');
      await esperaRecusa(metodo, caminho, undefined, 'rota-nao-permitida');
    }
  });

  it.each<[string, unknown]>([
    ['/v1/pedido_envio/6001', { objeto: 'AA000000000BR' }],
    ['/v1/situacao/pedido/165', { codigo: 'pedido_enviado' }],
    ['/v1/produto_estoque/2301', { ...rotas.ESTOQUE_FIXO_ESCRITA_LI, quantidade: 3 }],
    ['/v1/produto_preco/2301', { cheio: 10, promocional: null, sob_consulta: false }],
  ])('%s stays a PUT: a POST or a DELETE there is refused', async (caminho, corpo) => {
    for (const metodo of ['POST', 'DELETE'] as const) {
      await esperaRecusa(metodo, caminho, corpo, 'rota-nao-permitida');
      await esperaRecusa(metodo, caminho, undefined, 'rota-nao-permitida');
    }
    expect(JSON.parse(await esperaEnvio('PUT', caminho, corpo))).toEqual(corpo);
  });

  it.each<[MetodoEscritaLi, string]>([
    ['POST', '/v1/produto/'],
    ['POST', '/v1/produto/2301'],
    ['POST', '/v1/produtos'],
    ['POST', '/v1/produto_imagem/'],
    ['POST', '/v1/produto_imagem/5101'],
    ['POST', '/v1/produto/2301/alias'],
    ['POST', '/v1/produto/2301/grade_variacao/3101'],
    ['PUT', '/v1/produto/'],
    ['PUT', '/v1/produto'],
    ['PUT', '/v1/produto/2301/'],
    ['PUT', '/v1/produto/02301'],
    ['PUT', '/v1/produto/0'],
    ['PUT', '/v1/produto/abc'],
    ['PUT', '/v1/produto/2301/alias'],
    ['PUT', '/v1/produto/2301/grade_variacao/3101'],
    ['DELETE', '/v1/produto_imagem'],
    ['DELETE', '/v1/produto_imagem/'],
    ['DELETE', '/v1/produto_imagem/5101/'],
    ['DELETE', '/v1/produto_imagem/05101'],
    ['DELETE', '/v1/produto_imagem/5101/extra'],
    ['DELETE', '/v1/produto/2301'],
    ['DELETE', '/v1/produto/2301/grade_variacao/3101'],
    // Anchored at the START too, and case-sensitive.
    ['POST', '/v1/x/v1/produto'],
    ['PUT', '/v1/x/v1/produto/2301'],
    ['POST', '/v1/x/v1/produto_imagem'],
    ['DELETE', '/v1/x/v1/produto_imagem/5101'],
    ['POST', '/v1/PRODUTO'],
  ])('near-miss: %s %s is not a route', async (metodo, caminho) => {
    const corpo = metodo === 'DELETE' ? undefined : FORMA.paiNovo.corpo;
    await esperaRecusa(metodo, caminho, corpo, 'rota-nao-permitida');
  });

  it.each([{}, null, '', { id: 5101 }])(
    'a DELETE with the body %j is refused, never dropped',
    async (corpo) => {
      await esperaRecusa('DELETE', CAMINHO_IMAGEM_ID, corpo, 'corpo');
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                 The answers                                */
/* -------------------------------------------------------------------------- */

describe('what a 2xx means', () => {
  const HTML = { 'content-type': 'text/html' };
  const CRIACOES = [
    { nome: 'a product create', enviar: (c: LiEscritaClient) => criarProdutoPaiLi(c, PAI) },
    { nome: 'a variation create', enviar: (c: LiEscritaClient) => criarProdutoFilhoLi(c, FILHO) },
    { nome: 'a photo create', enviar: (c: LiEscritaClient) => criarImagemProdutoLi(c, FOTO) },
  ];

  describe.each(CRIACOES)('$nome', ({ enviar }) => {
    it.each([200, 201, 202, 203])('HTTP %i with a usable id → criada', async (status) => {
      const r = await enviar(cliente(mockFetch(() => json({ id: 77 }, status))).c);
      expect(r).toEqual({
        criacao: 'criada',
        status,
        aplicada: status === 202 ? 'pendente' : 'sim',
        correlationId: 'corr-1',
        refCredencial: 'ref-A',
        dados: { id: 77 },
      });
    });

    it.each<[string, () => Response, string, string]>([
      ['a 204', () => texto('', 204), 'vazio', 'sim'],
      ['an empty 201', () => texto('', 201), 'vazio', 'sim'],
      ['an empty 202', () => texto('', 202), 'vazio', 'pendente'],
      ['HTML', () => texto('<html>ok</html>', 200, HTML), 'nao-json', 'sim'],
      ['broken JSON', () => texto('{"id": 7', 201), 'nao-json', 'sim'],
      ['no id', () => json({ sku: 'SKU-1' }, 201), 'formato', 'sim'],
      ['a list', () => json([{ id: 77 }], 201), 'formato', 'sim'],
      ['a JSON null', () => json(null, 201), 'formato', 'sim'],
      ['an id of 0', () => json({ id: 0 }, 201), 'formato', 'sim'],
      ['a negative id', () => json({ id: -1 }, 201), 'formato', 'sim'],
      ['a fractional id', () => json({ id: 1.5 }, 201), 'formato', 'sim'],
      ['a null id', () => json({ id: null }, 201), 'formato', 'sim'],
      ['an empty id', () => json({ id: '' }, 201), 'formato', 'sim'],
    ])(
      '%s → incerta, never an error and never an id',
      async (_caso, resposta, leitura, aplicada) => {
        const f = mockFetch(resposta);
        const r = await enviar(cliente(f).c);
        expect(r).toMatchObject({ criacao: 'incerta', leitura, aplicada });
        expect(r).not.toHaveProperty('dados');
        expect(f).toHaveBeenCalledTimes(1);
      },
    );

    it('a body cut by a dropped connection → incerta, "falhou"', async () => {
      const r = await enviar(cliente(corpoQueQuebra(201, new TypeError('terminated'))).c);
      expect(r).toMatchObject({ criacao: 'incerta', leitura: 'falhou', status: 201 });
    });

    it('a body cut by the deadline → incerta, "falhou"', async () => {
      vi.useFakeTimers();
      try {
        const { estado, pronto } = observar(enviar(cliente(travaNoCorpo(201)).c));
        await vi.advanceTimersByTimeAsync(PRAZO_LI_MS.escrita);
        await pronto;
        expect(estado.valor).toMatchObject({ criacao: 'incerta', leitura: 'falhou', status: 201 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('near-miss: a NON-2xx cut the same way throws, naming the POST', async () => {
      const err = await falha(enviar(cliente(corpoQueQuebra(500, new TypeError('terminated'))).c));
      expect(err).toBeInstanceOf(LiNetworkError);
      expect((err as LiNetworkError).metodo).toBe('POST');
    });
  });

  it.each<[string, () => Response]>([
    ['a 204', () => texto('', 204)],
    ['an empty 200', () => texto('', 200)],
    ['a bare JSON null', () => json(null, 200)],
  ])('the delete: %s → aceita', async (_caso, resposta) => {
    const r = await apagarImagemProdutoLi(cliente(mockFetch(resposta)).c, 5101);
    expect(r).toMatchObject({ exclusao: 'aceita', aplicada: 'sim', refCredencial: 'ref-A' });
  });

  it.each<[string, () => Response]>([
    ['an empty 202', () => texto('', 202)],
    ['HTML', () => texto('<html>ok</html>', 200, HTML)],
    ['a JSON object', () => json({ id: 5101 }, 200)],
    ['a JSON list', () => json([], 200)],
    ['a JSON false', () => json(false, 200)],
  ])('the delete: %s → incerta', async (_caso, resposta) => {
    const r = await apagarImagemProdutoLi(cliente(mockFetch(resposta)).c, 5101);
    expect(r.exclusao).toBe('incerta');
  });

  it('the delete: a 2xx whose body is cut → incerta', async () => {
    const r = await apagarImagemProdutoLi(
      cliente(corpoQueQuebra(200, new TypeError('terminated'))).c,
      5101,
    );
    expect(r).toMatchObject({ exclusao: 'incerta', status: 200 });
  });

  it('the delete: a 404 is LiNotFoundError, for the caller to read', async () => {
    const err = await falha(
      apagarImagemProdutoLi(cliente(mockFetch(() => texto('', 404))).c, 5101),
    );
    expect(err).toBeInstanceOf(LiNotFoundError);
    expect((err as LiNotFoundError).metodo).toBe('DELETE');
  });

  it.each<[string, () => Response, string, string]>([
    ['a JSON echo', () => json(produtoPaiCriadoExemplo), 'ok', 'sim'],
    ['a 204', () => texto('', 204), 'vazio', 'sim'],
    ['an empty 202', () => texto('', 202), 'vazio', 'pendente'],
    ['HTML', () => texto('<html>ok</html>', 200, HTML), 'nao-json', 'sim'],
    ['a list', () => json([1], 200), 'formato', 'sim'],
  ])(
    'the edit: %s resolves, with its echo reported',
    async (_caso, resposta, leituraEco, aplicada) => {
      const r = await alterarProdutoLi(cliente(mockFetch(resposta)).c, 2301, PAI_ALTERADO);
      expect(r).toMatchObject({ leituraEco, aplicada });
      expect(r.eco === null).toBe(leituraEco !== 'ok');
    },
  );

  it('the edit: a 2xx whose body is cut resolves "falhou"', async () => {
    const r = await alterarProdutoLi(
      cliente(corpoQueQuebra(200, new TypeError('terminated'))).c,
      2301,
      PAI_ALTERADO,
    );
    expect(r).toMatchObject({ status: 200, eco: null, leituraEco: 'falhou' });
  });
});

/* -------------------------------------------------------------------------- */
/*                         Failures: one request, never two                   */
/* -------------------------------------------------------------------------- */

describe.each(ESCRITAS)(
  '$nome — a failure is thrown after ONE request',
  ({ enviar, metodo, caminho }) => {
    it.each<[number, new (...a: never[]) => LiHttpError]>([
      [302, LiHttpError],
      [409, LiHttpError],
      [429, LiThrottleError],
      [500, LiHttpError],
      [503, LiHttpError],
    ])('HTTP %i', async (status, classe) => {
      const f = mockFetch(() =>
        texto(status === 429 ? corpo429Loja : '', status, {
          'retry-after': '1',
          ...(status === 302 ? { location: 'https://outro.invalid/v1/x' } : {}),
        }),
      );
      const err = await falha(enviar(cliente(f).c));
      expect(err).toBeInstanceOf(classe);
      expect(err).toMatchObject({ status, metodo, caminho });
      expect(f).toHaveBeenCalledTimes(1);
    });

    it('a dropped connection', async () => {
      const f = mockFetch(() => {
        throw new TypeError('fetch failed');
      });
      const err = await falha(enviar(cliente(f).c));
      expect(err).toBeInstanceOf(LiNetworkError);
      expect(err).toMatchObject({ metodo, caminho });
      expect(f).toHaveBeenCalledTimes(1);
    });

    it('no answer at all', async () => {
      vi.useFakeTimers();
      try {
        const f = fetchQueNuncaResponde();
        const { estado, pronto } = observar(enviar(cliente(f).c));
        await vi.advanceTimersByTimeAsync(PRAZO_LI_MS.escrita);
        await pronto;
        expect(estado.valor).toBeInstanceOf(LiTimeoutError);
        expect(estado.valor).toMatchObject({ metodo, caminho });
        // Long after: nothing is sent a second time.
        await vi.advanceTimersByTimeAsync(10 * PRAZO_LI_MS.escrita);
        expect(f).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('the caller’s cancel in flight, rethrown as its own reason', async () => {
      vi.useFakeTimers();
      try {
        const f = fetchQueNuncaResponde();
        const controle = new AbortController();
        const { estado, pronto } = observar(enviar(cliente(f).c, { sinal: controle.signal }));
        await vi.advanceTimersByTimeAsync(10);
        expect(f).toHaveBeenCalledTimes(1);
        expect(estado.settled).toBe(false);
        controle.abort(new RangeError('motivo do chamador'));
        await vi.advanceTimersByTimeAsync(0);
        expect(estado.settled).toBe(true);
        await pronto;
        expect(estado.valor).toBe(controle.signal.reason);
        expect(f).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  },
);

describe('every write verb waits on the WRITE budget', () => {
  // Both budgets are equal today, so they are set apart for each test, and
  // restored (as in `escrita.test.ts`).
  const ORIGINAL = { ...PRAZO_LI_MS };
  const mutavel = PRAZO_LI_MS as { leitura: number; escrita: number };

  beforeEach(() => {
    vi.useFakeTimers();
    mutavel.leitura = 9_000;
    mutavel.escrita = 4_000;
  });
  afterEach(() => {
    mutavel.leitura = ORIGINAL.leitura;
    mutavel.escrita = ORIGINAL.escrita;
    vi.useRealTimers();
  });

  it.each(ESCRITAS)('$nome ($metodo)', async ({ enviar }) => {
    const { estado, pronto } = observar(enviar(cliente(fetchQueNuncaResponde()).c));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(estado.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(estado.settled).toBe(true);
    await pronto;
    expect((estado.valor as LiTimeoutError).prazoMs).toBe(4_000);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  Redaction                                 */
/* -------------------------------------------------------------------------- */

describe('the photo URL and the description never leave through an answer', () => {
  const URL_SENTINELA = 'https://fotos.invalid/sentinela.jpg?token=SENTINELA-DA-URL';
  const DESCRICAO_SENTINELA = 'SENTINELA-DA-DESCRICAO';
  /** Both, as a refusal's text might repeat them. */
  const ECO = `recusado: ${URL_SENTINELA} ${DESCRICAO_SENTINELA}`;
  const RESPOSTA_2XX = {
    id: 77,
    descricao_completa: DESCRICAO_SENTINELA,
    imagem_url: URL_SENTINELA,
  };

  function esperaLimpo(valor: unknown, onde: string): void {
    const bruto = JSON.stringify(valor);
    expect(bruto, onde).not.toContain('SENTINELA');
  }

  const ROTAS_NOVAS = [
    {
      nome: 'POST /v1/produto (a parent)',
      ok: 201,
      enviar: (c: LiEscritaClient) =>
        criarProdutoPaiLi(c, { ...PAI, descricaoCompleta: DESCRICAO_SENTINELA }),
    },
    {
      // It sends no description of its own; the answer repeats one all the same.
      nome: 'POST /v1/produto (a variation)',
      ok: 201,
      enviar: (c: LiEscritaClient) => criarProdutoFilhoLi(c, FILHO),
    },
    {
      nome: 'PUT /v1/produto/{id}',
      ok: 200,
      enviar: (c: LiEscritaClient) =>
        alterarProdutoLi(c, 2301, { ...PAI_ALTERADO, descricaoCompleta: DESCRICAO_SENTINELA }),
    },
    {
      nome: 'POST /v1/produto_imagem',
      ok: 201,
      enviar: (c: LiEscritaClient) => criarImagemProdutoLi(c, { ...FOTO, url: URL_SENTINELA }),
    },
    {
      nome: 'DELETE /v1/produto_imagem/{id}',
      ok: 200,
      enviar: (c: LiEscritaClient) => apagarImagemProdutoLi(c, 5101),
    },
  ];

  describe.each(ROTAS_NOVAS)('$nome', ({ enviar, ok }) => {
    it('a 2xx: not in the returned value, and the event has no answer text', async () => {
      // Anti-vacuity: the answer does repeat both.
      expect(JSON.stringify(RESPOSTA_2XX).match(/SENTINELA/g)).toHaveLength(2);
      const { c, eventos } = cliente(mockFetch(() => json(RESPOSTA_2XX, ok)));
      esperaLimpo(await enviar(c), 'valor devolvido');
      esperaLimpo(eventos, 'evento');
      expect(eventos).toHaveLength(1);
      expect(eventos[0]).toMatchObject({ status: ok, resultado: 'ok', corpo: null });
    });

    it.each<[string, number, string]>([
      ['a 400 HTML', 400, `<html><body>${ECO}</body></html>`],
      ['a 400 bare JSON string', 400, JSON.stringify(ECO)],
      ['a 403', 403, ECO],
      ['a 429', 429, `${corpo429Loja} ${ECO}`],
      ['a 500', 500, `<html>${ECO}</html>`],
    ])('%s: not in the error, and the event has no answer text', async (_caso, status, corpo) => {
      expect(corpo).toContain('SENTINELA-DA-URL');
      expect(corpo).toContain(DESCRICAO_SENTINELA);
      const { c, eventos } = cliente(mockFetch(() => texto(corpo, status)));
      const err = await falha(enviar(c));
      expect(err).toBeInstanceOf(LiHttpError);
      esperaLimpo(mensagensDaCadeia(err), 'mensagens');
      esperaLimpo(err, 'erro');
      esperaLimpo(eventos, 'evento');
      expect(eventos).toHaveLength(1);
      // The status and the limit code are read before the text is withheld.
      expect(eventos[0]).toMatchObject({
        status,
        corpo: null,
        codigoLimite: status === 429 ? 633 : null,
      });
    });
  });

  it('control: a shipped PUT’s event still carries its answer, on a 2xx and on a refusal', async () => {
    const envio = {
      operacao: 'direto',
      caminho: '/v1/pedido_envio/6001',
      corpo: { objeto: 'AA000000000BR' },
      ecoSchema: qualquerEco,
    };
    const ok = cliente(mockFetch(() => json({ prazo: 7 })));
    await ok.c.enviarEscritaLi(envio);
    expect(ok.eventos[0]?.corpo).toBe('{"prazo":7}');
    const recusado = cliente(mockFetch(() => texto('motivo', 400)));
    await falha(recusado.c.enviarEscritaLi(envio));
    expect(recusado.eventos[0]?.corpo).toBe('motivo');
  });

  it('a body refusal never echoes a value', async () => {
    const err = await recusaCom('fotoPrincipal', { imagem_url: `http://x ${ECO}`, SENTINELA: ECO });
    esperaLimpo(mensagensDaCadeia(err), 'mensagens');
    esperaLimpo(err, 'erro');
  });
});

describe('the store’s token never rides a product or a photo', () => {
  it.each<[string, (c: LiEscritaClient) => Promise<unknown>]>([
    [
      'a description',
      (c) => criarProdutoPaiLi(c, { ...PAI, descricaoCompleta: `<p>${TOKEN}</p>` }),
    ],
    [
      'a photo URL',
      (c) => criarImagemProdutoLi(c, { ...FOTO, url: `https://fotos.invalid/a?t=${TOKEN}` }),
    ],
  ])('inside %s → LiConfigError("token-no-corpo"), nothing sent', async (_onde, enviar) => {
    const f = mockFetch(() => texto('', 204));
    const { c, eventos } = cliente(f);
    const err = await falha(enviar(c));
    expect(err).toBeInstanceOf(LiConfigError);
    expect((err as LiConfigError).motivo).toBe('token-no-corpo');
    expect(JSON.stringify(err)).not.toContain(TOKEN);
    expect(f).not.toHaveBeenCalled();
    expect(eventos).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                The builders                                */
/* -------------------------------------------------------------------------- */

describe('a builder returns only a body its route sends', () => {
  const MARCADOR = 'MARCADOR-DO-NOME';

  const CASOS = [
    {
      nome: 'a new parent',
      montar: (troca: object) => montarProdutoPaiNovoLi({ ...PAI, nome: MARCADOR, ...troca }),
      enviar: (c: LiEscritaClient) => criarProdutoPaiLi(c, { ...PAI, nome: MARCADOR }),
      recusados: [
        { gradeIds: [] },
        { categoriaIds: [] },
        { altura: 1.5 },
        { peso: 0 },
        { apelido: '' },
      ],
      idsRuins: [{ gradeIds: [0] }, { categoriaIds: ['01'] }, { marcaId: 0 }],
    },
    {
      nome: 'a new child',
      montar: (troca: object) => montarProdutoFilhoNovoLi({ ...FILHO, nome: MARCADOR, ...troca }),
      enviar: (c: LiEscritaClient) => criarProdutoFilhoLi(c, { ...FILHO, nome: MARCADOR }),
      recusados: [{ opcoes: [] }, { largura: 0 }, { peso: -1 }, { sku: '' }],
      idsRuins: [
        { paiId: 0 },
        { paiId: '/api/v1/produto/2301' },
        { opcoes: [{ gradeId: '01', opcaoId: 3201 }] },
        { opcoes: [{ gradeId: 3101, opcaoId: 0 }] },
        { marcaId: '01' },
      ],
    },
    {
      nome: 'an edited parent',
      montar: (troca: object) =>
        montarProdutoAlteradoLi({ ...PAI_ALTERADO, nome: MARCADOR, ...troca }),
      enviar: (c: LiEscritaClient) =>
        alterarProdutoLi(c, 2301, { ...PAI_ALTERADO, nome: MARCADOR }),
      recusados: [{ gradeIds: [] }, { altura: 1.5 }, { gtin: '' }, { sku: '' }],
      idsRuins: [{ gradeIds: ['01'] }, { categoriaIds: [0] }, { marcaId: 0 }],
    },
    {
      nome: 'an edited child',
      montar: (troca: object) =>
        montarProdutoAlteradoLi({ ...FILHO_ALTERADO, nome: MARCADOR, ...troca }),
      enviar: (c: LiEscritaClient) =>
        alterarProdutoLi(c, 2301, { ...FILHO_ALTERADO, nome: MARCADOR }),
      recusados: [{ opcoes: [] }, { descricaoCompleta: '' }, { urlVideoYoutube: '' }],
      idsRuins: [{ paiId: '01' }, { opcoes: [{ gradeId: 0, opcaoId: 1 }] }],
    },
  ];

  it.each(CASOS)('$nome: what the route refuses, the builder refuses', ({ montar, recusados }) => {
    for (const troca of recusados) {
      let erro: unknown = null;
      try {
        montar(troca);
      } catch (err) {
        if (!(err instanceof LiConfigError)) throw err;
        erro = err;
      }
      expect(erro, JSON.stringify(troca)).toBeInstanceOf(LiConfigError);
      expect((erro as LiConfigError).motivo).toBe('corpo');
      expect((erro as LiConfigError).message).not.toContain(MARCADOR);
      expect(JSON.stringify(erro)).not.toContain(MARCADOR);
    }
  });

  it.each(CASOS)(
    '$nome: a valid input’s body is, to the byte, what the write sends',
    async ({ montar, enviar }) => {
      const f = mockFetch(() => texto('', 204));
      await enviar(cliente(f).c);
      expect(requisicao(f).init.body).toBe(JSON.stringify(montar({})));
      expect(requisicao(f).init.body).toContain(MARCADOR);
    },
  );

  it.each(CASOS)(
    '$nome: a bad id is LiConfigError("caminho"), never a URI',
    ({ montar, idsRuins }) => {
      for (const troca of idsRuins) {
        expect(() => montar(troca), JSON.stringify(troca)).toThrow(
          expect.objectContaining({ name: 'LiConfigError', motivo: 'caminho' }),
        );
      }
    },
  );

  it('a key the input carries beyond its type is never copied into the body', () => {
    const extra = { preco_cheio: 10, ativo: true, removido: true, mpn: 'x' };
    expect(montarProdutoPaiNovoLi({ ...PAI, ...extra })).toEqual(FORMA.paiNovo.corpo);
    expect(montarProdutoFilhoNovoLi({ ...FILHO, ...extra })).toEqual(FORMA.filhoNovo.corpo);
    const { ativo: _a, mpn: _m, ...soEstranhas } = extra;
    expect(montarProdutoAlteradoLi({ ...PAI_ALTERADO, ...soEstranhas })).toEqual(
      FORMA.paiAlterado.corpo,
    );
  });

  it.each([
    [true, false],
    [false, true],
  ])('a parent’s own flags are sent: destaque %j, usado %j', (destaque, usado) => {
    const flags = { destaque, usado };
    expect(montarProdutoPaiNovoLi({ ...PAI, ...flags })).toMatchObject(flags);
    expect(montarProdutoAlteradoLi({ ...PAI_ALTERADO, ...flags })).toMatchObject(flags);
  });

  it('an edit sends the codes and the brand it was given, each in its own key', () => {
    for (const p of [PAI_ALTERADO, FILHO_ALTERADO]) {
      const codigos = { mpn: 'MPN-1', ncm: '11111111' };
      expect(montarProdutoAlteradoLi({ ...p, ...codigos, marcaId: 4203 })).toMatchObject({
        ...codigos,
        marca: '/api/v1/marca/4203',
      });
      // Near-miss: no brand is `null`, never a URI and never a missing key.
      expect(montarProdutoAlteradoLi({ ...p, marcaId: null }).marca).toBeNull();
    }
  });

  it("an edit echoes '', 0 and null apart, never one for the other", () => {
    for (const vazio of ['', null]) {
      const { apelido, mpn, ncm, descricao_completa } = montarProdutoAlteradoLi({
        ...PAI_ALTERADO,
        apelido: vazio,
        mpn: vazio,
        ncm: vazio,
        descricaoCompleta: vazio,
      });
      expect([apelido, mpn, ncm, descricao_completa]).toEqual([vazio, vazio, vazio, vazio]);
    }
    for (const valor of [0, null]) {
      const medidas = { peso: valor, altura: valor, largura: valor, profundidade: valor };
      expect(montarProdutoAlteradoLi({ ...PAI_ALTERADO, ...medidas })).toMatchObject(medidas);
    }
  });

  it('an absent code adds NO key; a present one is sent', () => {
    const CODIGOS = ['gtin', 'url_video_youtube'];
    for (const p of [PAI_ALTERADO, FILHO_ALTERADO]) {
      const semCodigo = montarProdutoAlteradoLi(p);
      // `undefined` written out is absent too: no key with an undefined value.
      const comUndefined = montarProdutoAlteradoLi({
        ...p,
        gtin: undefined,
        urlVideoYoutube: undefined,
      });
      for (const chave of CODIGOS) {
        expect(chave in semCodigo, chave).toBe(false);
        expect(chave in comUndefined, chave).toBe(false);
      }
      expect(
        montarProdutoAlteradoLi({
          ...p,
          gtin: '0000000000000',
          urlVideoYoutube: 'https://v.invalid',
        }),
      ).toEqual({ ...semCodigo, gtin: '0000000000000', url_video_youtube: 'https://v.invalid' });
    }
    expect('descricao_completa' in montarProdutoAlteradoLi(FILHO_ALTERADO)).toBe(false);
    expect(montarProdutoAlteradoLi({ ...FILHO_ALTERADO, descricaoCompleta: 'x' })).toMatchObject({
      descricao_completa: 'x',
    });
  });

  it('a bad id in the PATH of an edit or a delete is refused before anything is sent', async () => {
    const f = mockFetch(() => texto('', 204));
    const { c, credenciais } = cliente(f);
    for (const id of [0, -1, 1.5, '01', '', ' 5', '5/6']) {
      for (const p of [alterarProdutoLi(c, id, PAI_ALTERADO), apagarImagemProdutoLi(c, id)]) {
        const err = await falha(p);
        expect(err).toBeInstanceOf(LiError);
        expect((err as LiConfigError).motivo, JSON.stringify(id)).toBe('caminho');
      }
    }
    expect(f).not.toHaveBeenCalled();
    expect(credenciais()).toBe(0);
  });

  it('a photo for a bad product id, or the caller’s cancelled signal, sends nothing', async () => {
    const f = mockFetch(() => texto('', 204));
    const { c } = cliente(f);
    const err = await falha(criarImagemProdutoLi(c, { ...FOTO, produtoId: '01' }));
    expect((err as LiConfigError).motivo).toBe('caminho');
    const controller = new AbortController();
    controller.abort(new RangeError('motivo do chamador'));
    for (const { nome, enviar } of ESCRITAS) {
      const cancelada = await falha(enviar(c, { sinal: controller.signal }));
      expect(cancelada, nome).toBe(controller.signal.reason);
    }
    expect(f).not.toHaveBeenCalled();
  });
});
