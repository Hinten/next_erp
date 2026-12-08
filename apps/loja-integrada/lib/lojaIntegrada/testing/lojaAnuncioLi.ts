/**
 * A store that takes products and photos, **for tests only** (the `fakeDb.ts` rule: nothing outside
 * a `*.test.ts` imports this) — master plan step 11. It plugs into the write suites' platform:
 *
 *     criarPlataformaEscritaLi({ produtos, estoque, anuncio: criarLojaAnuncioLi({ … }) })
 *
 * It holds no state of its own about a product: the details and the stock rows are the platform's
 * (`estado.produtos`, `estado.estoque`), so the price and stock routes act on the same products, and
 * the detail shows the stock row as it stands.
 *
 * Every value is invented. What a real store does with a product body is UNPROVEN until the first
 * canary write, so every answer it could give is a switch ({@link OpcoesLojaAnuncioLi}) or a scripted
 * reply ({@link RespostaRoteirizadaLi}), and each default is the store that does what it was asked.
 * One-shot lists are consumed in order, so a test can push to them mid-run. A refused GET is the
 * platform's own `fila`.
 */
import type {
  ProdutoFilhoAlteradoLi,
  ProdutoFilhoNovoLi,
  ProdutoPaiAlteradoLi,
  ProdutoPaiNovoLi,
} from '@delfrance/integrations-loja-integrada';

import { categoriaLi, json, marcaLi, paginaCatalogoLi } from './catalogoLi';
import type { DocData } from './fakeDb';
import { linhaEstoqueLi, respostaJson, type RequisicaoComBuscaLi } from './plataformaEscritaLi';
import { linhaPrecoLi, respostaSetPrecoLi } from './precoLi';
import { detalheLi, filhoLi, paiLi, uriOpcaoLi, uriProdutoLi } from './produtosLi';

/** The invented grade of every product here, and one of its options per child id. */
export const GRADE_ANUNCIO_LI = 8946;

/* -------------------------------------------------------------------------- */
/*                                 The details                                */
/* -------------------------------------------------------------------------- */

/** What every detail of the store carries and an import row does not. No price, no managed stock. */
const FOLHAS_DO_DETALHE: DocData = {
  descricao_completa: null,
  gtin: null,
  mpn: null,
  ncm: null,
  usado: false,
  tags: [],
  seo_title: null,
  seo_description: null,
  production_type: null,
  icms_origin_code: null,
  preco_cheio: null,
  preco_promocional: null,
  preco_custo: null,
  preco_sob_consulta: false,
  estoque_gerenciado: false,
  estoque_quantidade: 0,
  estoque_situacao_em_estoque: 0,
  estoque_situacao_sem_estoque: 0,
};

/** A main product's full detail, claiming `filhos`. */
export function detalhePaiDaLojaLi(
  id: number,
  filhos: readonly number[] = [],
  over: DocData = {},
): DocData {
  return detalheLi(
    paiLi(id, filhos, { grades: [`/api/v1/grades/${String(GRADE_ANUNCIO_LI)}`] }),
    null,
    {
      ...FOLHAS_DO_DETALHE,
      apelido: `produto-${String(id)}`,
      ...over,
    },
  );
}

/** A variation's full detail: no `grades` and no `filhos` key, as the store answers one. */
export function detalheFilhoDaLojaLi(id: number, pai: number, over: DocData = {}): DocData {
  const {
    grades: _grades,
    filhos: _filhos,
    ...linha
  } = filhoLi(id, {
    nome: `Produto ${String(id)}`,
    variacoes: [uriOpcaoLi(GRADE_ANUNCIO_LI, id)],
  });
  return detalheLi(linha, pai, {
    ...FOLHAS_DO_DETALHE,
    apelido: `produto-${String(id)}`,
    ...over,
  });
}

/* -------------------------------------------------------------------------- */
/*                One family: in the store, and as a write's input            */
/* -------------------------------------------------------------------------- */

export const ID_PAI_ANUNCIO_LI = 500;
export const ID_FILHO_ANUNCIO_LI = 501;

/** The main product, with one variation. */
export const paiNaLojaLi = (over: DocData = {}): DocData =>
  detalhePaiDaLojaLi(ID_PAI_ANUNCIO_LI, [ID_FILHO_ANUNCIO_LI], {
    sku: 'SKU-A',
    marca: '/api/v1/marca/1',
    categorias: ['/api/v1/categoria/1'],
    descricao_completa: '<p>texto</p>',
    ...over,
  });

/** Its variation. */
export const filhoNaLojaLi = (over: DocData = {}): DocData =>
  detalheFilhoDaLojaLi(ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI, {
    sku: 'SKU-A-1',
    marca: '/api/v1/marca/1',
    ...over,
  });

const MEDIDAS = { peso: 0.2, altura: 10, largura: 12, profundidade: 14 };

/** The edit that repeats {@link paiNaLojaLi}. */
export const edicaoDoPaiLi = (over: Partial<ProdutoPaiAlteradoLi> = {}): ProdutoPaiAlteradoLi => ({
  tipo: 'atributo',
  sku: 'SKU-A',
  nome: 'Produto 500',
  apelido: 'produto-500',
  mpn: null,
  ncm: null,
  ativo: true,
  ...MEDIDAS,
  marcaId: 1,
  descricaoCompleta: '<p>texto</p>',
  destaque: false,
  usado: false,
  gradeIds: [GRADE_ANUNCIO_LI],
  categoriaIds: [1],
  ...over,
});

/** The edit that repeats {@link filhoNaLojaLi}. */
export const edicaoDoFilhoLi = (
  over: Partial<ProdutoFilhoAlteradoLi> = {},
): ProdutoFilhoAlteradoLi => ({
  tipo: 'atributo_opcao',
  sku: 'SKU-A-1',
  nome: 'Produto 501',
  apelido: 'produto-501',
  mpn: null,
  ncm: null,
  ativo: true,
  ...MEDIDAS,
  marcaId: 1,
  paiId: ID_PAI_ANUNCIO_LI,
  opcoes: [{ gradeId: GRADE_ANUNCIO_LI, opcaoId: ID_FILHO_ANUNCIO_LI }],
  ...over,
});

/** A main product the store does not have. */
export const paiNovoLi = (over: Partial<ProdutoPaiNovoLi> = {}): ProdutoPaiNovoLi => ({
  sku: 'SKU-B',
  nome: 'Produto novo',
  apelido: 'produto-novo',
  ...MEDIDAS,
  marcaId: null,
  descricaoCompleta: '<p>novo</p>',
  destaque: false,
  usado: false,
  gradeIds: [GRADE_ANUNCIO_LI],
  categoriaIds: [1],
  ...over,
});

/** A variation {@link paiNaLojaLi} does not have. */
export const filhoNovoLi = (over: Partial<ProdutoFilhoNovoLi> = {}): ProdutoFilhoNovoLi => ({
  sku: 'SKU-A-2',
  nome: 'Produto novo',
  apelido: 'produto-novo-2',
  ...MEDIDAS,
  marcaId: null,
  paiId: ID_PAI_ANUNCIO_LI,
  opcoes: [{ gradeId: GRADE_ANUNCIO_LI, opcaoId: 9 }],
  ...over,
});

/* -------------------------------------------------------------------------- */
/*                          How a PUT body is stored                          */
/* -------------------------------------------------------------------------- */

/** Every key a product body can carry. Never `imagens`, a price or a stock leaf. */
const CHAVES_DO_CORPO = [
  'tipo',
  'sku',
  'nome',
  'apelido',
  'mpn',
  'ncm',
  'gtin',
  'url_video_youtube',
  'ativo',
  'removido',
  'peso',
  'altura',
  'largura',
  'profundidade',
  'marca',
  'pai',
  'grades',
  'variacoes',
  'categorias',
  'destaque',
  'usado',
  'descricao_completa',
] as const;

/** How a product PUT is stored on the detail. `estoque` is the product's stock row, when it has one. */
export type GravacaoProdutoLi = (
  corpo: DocData,
  detalhe: DocData,
  estoque: DocData | undefined,
) => void;

/** "Nothing", in the shape the leaf has now. */
function vazioComo(atual: unknown): unknown {
  if (Array.isArray(atual)) return [];
  return typeof atual === 'boolean' ? false : null;
}

/** A sent value as the store keeps it: the weight as text, a `null` list as an empty one. */
function comoGuardado(chave: string, valor: unknown, atual: unknown): unknown {
  if (chave === 'peso' && typeof valor === 'number') return String(valor);
  return valor === null && Array.isArray(atual) ? [] : valor;
}

/** Stores only the keys the body sent. */
export const gravarProdutoParcialLi: GravacaoProdutoLi = (corpo, detalhe) => {
  for (const chave of CHAVES_DO_CORPO) {
    if (Object.hasOwn(corpo, chave)) {
      detalhe[chave] = comoGuardado(chave, corpo[chave], detalhe[chave]);
    }
  }
};

/** The default: the body replaces the product. A leaf the detail has and the body omits is emptied. */
export const gravarProdutoInteiroLi: GravacaoProdutoLi = (corpo, detalhe, estoque) => {
  for (const chave of CHAVES_DO_CORPO) {
    if (!Object.hasOwn(corpo, chave) && Object.hasOwn(detalhe, chave)) {
      detalhe[chave] = vazioComo(detalhe[chave]);
    }
  }
  gravarProdutoParcialLi(corpo, detalhe, estoque);
};

/**
 * The default, and then `chaves` of the detail are emptied too, sent or not: what a write may wipe
 * behind our back (`imagens`, `variacoes`, `preco_cheio`, `seo_title`…). Any `estoque_*` key resets
 * the product's stock row.
 */
export function gravarProdutoApagandoLi(chaves: readonly string[]): GravacaoProdutoLi {
  return (corpo, detalhe, estoque) => {
    gravarProdutoInteiroLi(corpo, detalhe, estoque);
    for (const chave of chaves) detalhe[chave] = vazioComo(detalhe[chave]);
    if (estoque !== undefined && chaves.some((c) => c.startsWith('estoque_'))) {
      Object.assign(estoque, linhaEstoqueLi(Number(detalhe.id), { gerenciado: false }));
    }
  };
}

/** The default, with a description TEXT kept as `reescrever` returns it. */
export function gravarProdutoReescrevendoHtmlLi(
  reescrever: (html: string) => string,
): GravacaoProdutoLi {
  return (corpo, detalhe, estoque) => {
    gravarProdutoInteiroLi(corpo, detalhe, estoque);
    const html = detalhe.descricao_completa;
    if (typeof html === 'string') detalhe.descricao_completa = reescrever(html);
  };
}

/* -------------------------------------------------------------------------- */
/*                                The switches                                */
/* -------------------------------------------------------------------------- */

/** A scripted reply to a write. `chegou`: whether the store kept the change. */
export type RespostaRoteirizadaLi =
  /** The connection dropped: no answer at all. */
  | { readonly perdida: true; readonly chegou: boolean }
  /** Answered with this status and an empty JSON object. */
  | { readonly status: number; readonly chegou: boolean }
  /** Kept, and the 2xx names no id (a delete's: a body nobody documented). */
  | 'sem-id'
  /** Kept, and answered 202, with the id of a create. */
  | '202'
  | '202-sem-id'
  /** Kept, and the 2xx body is cut. */
  | 'corpo-cortado';

/** One verb's script: `uma` is consumed in order, then `sempre`, then the store's own answer. */
export interface RoteiroLi {
  readonly uma?: RespostaRoteirizadaLi[];
  readonly sempre?: RespostaRoteirizadaLi;
}

/** How the SKU filter answers. `exata`: every product with that exact SKU, children and trash too. */
export type BuscaSkuRoteirizadaLi =
  | 'exata'
  /** Nothing, whatever the store holds. */
  | 'vazia'
  /** Every SKU that starts with the one asked. */
  | 'prefixo'
  /** The case is ignored. */
  | 'outra-caixa'
  | 'sem-filhos'
  | 'sem-lixeira'
  /** The total is `null`. */
  | 'sem-total'
  /** A next page is announced. */
  | 'mais-paginas'
  /** One more row, with no `sku` key. */
  | 'linha-ilegivel';

export interface OpcoesLojaAnuncioLi {
  readonly postProduto?: RoteiroLi;
  readonly putProduto?: RoteiroLi;
  readonly postImagem?: RoteiroLi;
  readonly deleteImagem?: RoteiroLi;
  /** How a product PUT is stored (default {@link gravarProdutoInteiroLi}). */
  readonly gravacaoProduto?: GravacaoProdutoLi;
  /** A new product is visible, whatever the body says. */
  readonly postIgnoraAtivo?: boolean;
  /** This many detail reads after a product PUT still show the product as it was. */
  readonly leiturasAtrasadas?: number;
  /** A new product's detail answers 404 this many times. */
  readonly novoInvisivelPor?: number;
  /** `uma` is consumed in order, then `sempre` (default `exata`). */
  readonly buscaSku?: {
    readonly uma?: BuscaSkuRoteirizadaLi[];
    readonly sempre?: BuscaSkuRoteirizadaLi;
  };
  /** When a kept photo shows in the detail: at once, never, or after this many detail reads. */
  readonly fotoAceita?: 'mostra' | 'nunca-mostra' | number;
  /** The detail lists at most this many photos. */
  readonly maxImagensNoDetalhe?: number;
  /** The store's categories and brands (default: one of each, id 1). */
  readonly categorias?: readonly DocData[];
  readonly marcas?: readonly DocData[];
  /** The first id a new product or photo takes. */
  readonly proximoId?: number;
}

/* -------------------------------------------------------------------------- */
/*                                  The store                                 */
/* -------------------------------------------------------------------------- */

/** The part of the platform's state this store reads and writes. */
export interface EstadoDaLojaLi {
  readonly produtos: Map<number, DocData>;
  readonly estoque: Map<number, DocData>;
  readonly lista: DocData[];
}

export interface LojaAnuncioLi {
  /** The answer, a dropped connection (an `Error`), or `null` for a route that is not this store's. */
  readonly responder: (r: RequisicaoComBuscaLi, estado: EstadoDaLojaLi) => Response | Error | null;
}

const PRODUTO_LEITURA = /^\/v1\/produto\/([1-9][0-9]*)\/$/;
const PRODUTO_ESCRITA = /^\/v1\/produto\/([1-9][0-9]*)$/;
const IMAGEM_ESCRITA = /^\/v1\/produto_imagem\/([1-9][0-9]*)$/;
const PRECOS_POR_ID = /^\/v1\/produto_preco\/set\/([0-9;]+)$/;

/** The product id at the end of a product URI, or `null`. */
function idDaUri(uri: unknown): number | null {
  const m = typeof uri === 'string' ? /^\/api\/v1\/produto\/([1-9][0-9]*)$/.exec(uri) : null;
  return m === null ? null : Number(m[1]);
}

/** A 2xx whose body breaks while it is read. */
function corpoCortado(status: number): Response {
  const corpo = new ReadableStream({
    start: (c) => {
      c.error(new TypeError('terminated'));
    },
  });
  return new Response(corpo, { status, headers: { 'content-type': 'application/json' } });
}

/**
 * Runs one write by its script. `guardar` keeps the change and returns the store's own answer: its
 * status, its body (`undefined` = none) and the same body without an id.
 */
function porRoteiro(
  roteiro: RoteiroLi | undefined,
  guardar: () => { status: number; corpo: DocData | undefined; semId: DocData },
): Response | Error {
  const passo = roteiro?.uma?.shift() ?? roteiro?.sempre;
  if (typeof passo === 'object') {
    if (passo.chegou) guardar();
    if ('perdida' in passo) return new TypeError('fetch failed');
    const semCorpo = [204, 205, 304].includes(passo.status);
    return semCorpo ? new Response(null, { status: passo.status }) : respostaJson(passo.status, {});
  }
  const { status, corpo, semId } = guardar();
  switch (passo) {
    case 'corpo-cortado':
      return corpoCortado(corpo === undefined ? 200 : status);
    case 'sem-id':
      return respostaJson(corpo === undefined ? 200 : status, semId);
    case '202':
      return respostaJson(202, corpo);
    case '202-sem-id':
      return respostaJson(202, semId);
    case undefined:
      return corpo === undefined ? new Response(null, { status }) : respostaJson(status, corpo);
  }
}

export function criarLojaAnuncioLi(o: OpcoesLojaAnuncioLi = {}): LojaAnuncioLi {
  let proximoId = o.proximoId ?? 70_001;
  const novoId = () => proximoId++;
  const invisiveis = new Map<number, number>();
  const atrasados = new Map<number, { readonly antes: DocData; leituras: number }>();
  const fotosAVir: { readonly produtoId: number; readonly foto: DocData; leituras: number }[] = [];

  const fotosDe = (detalhe: DocData) =>
    Array.isArray(detalhe.imagens) ? (detalhe.imagens as DocData[]) : [];

  function mostrarFoto(detalhe: DocData, foto: DocData): void {
    const outras = fotosDe(detalhe).map((f) =>
      foto.principal === true ? { ...f, principal: false } : f,
    );
    detalhe.imagens = [...outras, foto];
    if (foto.principal === true) detalhe.imagem_principal = foto;
  }

  /** The detail as the store shows it now: the stock row as it stands, the photo list cut. */
  function visto(id: number, detalhe: DocData, estado: EstadoDaLojaLi): DocData {
    const linha = estado.estoque.get(id);
    return {
      ...detalhe,
      ...(linha === undefined
        ? {}
        : {
            estoque_gerenciado: linha.gerenciado,
            estoque_quantidade: linha.quantidade,
            estoque_situacao_em_estoque: linha.situacao_em_estoque,
            estoque_situacao_sem_estoque: linha.situacao_sem_estoque,
          }),
      ...(o.maxImagensNoDetalhe === undefined
        ? {}
        : { imagens: fotosDe(detalhe).slice(0, o.maxImagensNoDetalhe) }),
    };
  }

  function lerDetalhe(id: number, estado: EstadoDaLojaLi): Response {
    const detalhe = estado.produtos.get(id);
    const faltam = invisiveis.get(id) ?? 0;
    if (faltam > 0) invisiveis.set(id, faltam - 1);
    if (detalhe === undefined || faltam > 0) return respostaJson(404, undefined);
    for (const vez of [...fotosAVir]) {
      if (vez.produtoId !== id) continue;
      if (vez.leituras > 0) vez.leituras -= 1;
      else {
        mostrarFoto(detalhe, vez.foto);
        fotosAVir.splice(fotosAVir.indexOf(vez), 1);
      }
    }
    const atraso = atrasados.get(id);
    if (atraso !== undefined && atraso.leituras > 0) {
      atraso.leituras -= 1;
      return respostaJson(200, atraso.antes);
    }
    return respostaJson(200, visto(id, detalhe, estado));
  }

  function buscarPorSku(busca: URLSearchParams, estado: EstadoDaLojaLi): Response | null {
    const sku = busca.get('sku');
    if (sku === null) return null;
    const limite = Number(busca.get('limit') ?? '20');
    const modo = o.buscaSku?.uma?.shift() ?? o.buscaSku?.sempre ?? 'exata';
    const achadas = [...estado.produtos.values()].filter((p) => {
      if (modo === 'vazia' || typeof p.sku !== 'string') return false;
      if (modo === 'sem-filhos' && p.tipo === 'atributo_opcao') return false;
      if (modo === 'sem-lixeira' && p.removido === true) return false;
      if (modo === 'prefixo') return p.sku.startsWith(sku);
      if (modo === 'outra-caixa') return p.sku.toLowerCase() === sku.toLowerCase();
      return p.sku === sku;
    });
    const linhas: DocData[] = achadas.slice(0, limite);
    if (modo === 'linha-ilegivel') linhas.push({ id: 1, tipo: 'normal' });
    const total = achadas.length + (modo === 'linha-ilegivel' ? 1 : 0);
    const temMais = modo === 'mais-paginas' || achadas.length > limite;
    return respostaJson(200, {
      meta: {
        limit: limite,
        offset: 0,
        total_count: modo === 'sem-total' ? null : total,
        previous: null,
        next: temMais
          ? `/api/v1/produto/?limit=${String(limite)}&sku=${encodeURIComponent(sku)}&offset=${String(limite)}`
          : null,
      },
      objects: linhas,
    });
  }

  function criarProduto(corpo: DocData, estado: EstadoDaLojaLi): Response | Error {
    const paiId = corpo.tipo === 'atributo_opcao' ? idDaUri(corpo.pai) : null;
    const pai = paiId === null ? undefined : estado.produtos.get(paiId);
    if (corpo.tipo === 'atributo_opcao' && pai === undefined) return respostaJson(400, {});
    return porRoteiro(o.postProduto, () => {
      const id = novoId();
      const detalhe =
        paiId === null
          ? detalhePaiDaLojaLi(id, [], { categorias: [] })
          : detalheFilhoDaLojaLi(id, paiId, { categorias: [] });
      gravarProdutoInteiroLi(corpo, detalhe, undefined);
      if (o.postIgnoraAtivo === true) detalhe.ativo = true;
      estado.produtos.set(id, detalhe);
      const linha = linhaEstoqueLi(id, { gerenciado: false });
      estado.estoque.set(id, linha);
      estado.lista.push(linha);
      if (pai !== undefined) {
        pai.filhos = [...(Array.isArray(pai.filhos) ? pai.filhos : []), uriProdutoLi(id)];
      }
      if (o.novoInvisivelPor !== undefined) invisiveis.set(id, o.novoInvisivelPor);
      const { id: _id, ...semId } = detalhe;
      return { status: 201, corpo: detalhe, semId };
    });
  }

  function alterarProduto(id: number, corpo: DocData, estado: EstadoDaLojaLi): Response | Error {
    const detalhe = estado.produtos.get(id);
    if (detalhe === undefined) return respostaJson(404, undefined);
    return porRoteiro(o.putProduto, () => {
      if (o.leiturasAtrasadas !== undefined) {
        const antes = structuredClone(visto(id, detalhe, estado));
        atrasados.set(id, { antes, leituras: o.leiturasAtrasadas });
      }
      (o.gravacaoProduto ?? gravarProdutoInteiroLi)(corpo, detalhe, estado.estoque.get(id));
      return { status: 200, corpo: detalhe, semId: {} };
    });
  }

  function criarImagem(corpo: DocData, estado: EstadoDaLojaLi): Response | Error {
    const produtoId = idDaUri(corpo.produto);
    const detalhe = produtoId === null ? undefined : estado.produtos.get(produtoId);
    if (produtoId === null || detalhe === undefined) return respostaJson(404, undefined);
    return porRoteiro(o.postImagem, () => {
      const id = novoId();
      const foto: DocData = {
        caminho: `fotos/${String(id)}.jpg`,
        id,
        imagem_id: id + 1_000_000,
        mime: corpo.mime,
        posicao: String(corpo.posicao),
        principal: corpo.principal,
        produto: corpo.produto,
        resource_uri: `/api/v1/produto_imagem/${String(id)}`,
      };
      const quando = o.fotoAceita ?? 'mostra';
      if (typeof quando === 'number') fotosAVir.push({ produtoId, foto, leituras: quando });
      else if (quando === 'mostra') mostrarFoto(detalhe, foto);
      // The documented answer repeats the URL it was sent.
      const eco: DocData = { ...foto, imagem_url: corpo.imagem_url };
      const { id: _id, ...semId } = eco;
      return { status: 201, corpo: eco, semId };
    });
  }

  function apagarImagem(id: number, estado: EstadoDaLojaLi): Response | Error {
    const dono = [...estado.produtos.values()].find((p) => fotosDe(p).some((f) => f.id === id));
    if (dono === undefined) return respostaJson(404, undefined);
    return porRoteiro(o.deleteImagem, () => {
      dono.imagens = fotosDe(dono).filter((f) => f.id !== id);
      return { status: 204, corpo: undefined, semId: { mensagem: 'ok' } };
    });
  }

  function precosPorId(ids: readonly string[], estado: EstadoDaLojaLi): Response {
    const texto = (v: unknown) => (v === null || v === undefined ? null : String(v));
    const achados = ids.filter((id) => estado.produtos.has(Number(id)));
    const faltam = ids.filter((id) => !estado.produtos.has(Number(id)));
    const linhas = achados.map((id) => {
      const p = estado.produtos.get(Number(id)) ?? {};
      return linhaPrecoLi(Number(id), {
        cheio: texto(p.preco_cheio),
        promocional: texto(p.preco_promocional),
        custo: texto(p.preco_custo),
        sob_consulta: p.preco_sob_consulta === true,
      });
    });
    return respostaJson(200, respostaSetPrecoLi(linhas, faltam.length > 0 ? faltam : undefined));
  }

  function listar(recurso: string, linhas: readonly DocData[], busca: URLSearchParams): Response {
    const offset = Number(busca.get('offset') ?? '0');
    const limite = Number(busca.get('limit') ?? '50');
    return json(
      paginaCatalogoLi(recurso, linhas.slice(offset, offset + limite), {
        offset,
        limite,
        total: linhas.length,
      }),
    );
  }

  const responder: LojaAnuncioLi['responder'] = (r, estado) => {
    const corpo = r.corpo as DocData;
    if (r.metodo === 'POST' && r.caminho === '/v1/produto') return criarProduto(corpo, estado);
    if (r.metodo === 'POST' && r.caminho === '/v1/produto_imagem')
      return criarImagem(corpo, estado);
    const editado = PRODUTO_ESCRITA.exec(r.caminho);
    if (r.metodo === 'PUT' && editado !== null) {
      return alterarProduto(Number(editado[1]), corpo, estado);
    }
    const apagada = IMAGEM_ESCRITA.exec(r.caminho);
    if (r.metodo === 'DELETE' && apagada !== null) return apagarImagem(Number(apagada[1]), estado);
    if (r.metodo !== 'GET') return null;
    const busca = new URLSearchParams(r.busca);
    if (r.caminho === '/v1/produto/') return buscarPorSku(busca, estado);
    if (r.caminho === '/v1/categoria/') {
      return listar('categoria', o.categorias ?? [categoriaLi(1)], busca);
    }
    if (r.caminho === '/v1/marca/') return listar('marca', o.marcas ?? [marcaLi(1)], busca);
    const lido = PRODUTO_LEITURA.exec(r.caminho);
    if (lido !== null) return lerDetalhe(Number(lido[1]), estado);
    const precos = PRECOS_POR_ID.exec(r.caminho);
    return precos === null ? null : precosPorId((precos[1] ?? '').split(';'), estado);
  };

  return { responder };
}
