/**
 * The five product and photo writes of master-plan step 11, over the write
 * client (`escrita.ts`):
 *
 *  - {@link criarProdutoPaiLi}, {@link criarProdutoFilhoLi} — `POST /v1/produto`:
 *    one parent (`atributo`) or one child (`atributo_opcao`), created hidden;
 *  - {@link alterarProdutoLi} — `PUT /v1/produto/{id}`: edit, show or hide one
 *    product, as a FULL echo;
 *  - {@link criarImagemProdutoLi} — `POST /v1/produto_imagem`: add one photo;
 *  - {@link apagarImagemProdutoLi} — `DELETE /v1/produto_imagem/{id}`: remove
 *    one photo.
 *
 * And the three pure body builders the product writes send through
 * ({@link montarProdutoPaiNovoLi}, {@link montarProdutoFilhoNovoLi},
 * {@link montarProdutoAlteradoLi}), for a caller that diffs or logs a body first.
 *
 * They only build and send: no read, no retry, no decision. Which field an edit
 * takes from the ERP and which from the store, whether a product already exists
 * and what a failure proves are the app's; every error is the write client's,
 * rethrown as-is, with the write's verb in `metodo`.
 *
 * ## The bodies
 *
 * Held by the route table (`rotasEscrita.ts`) for EVERY write this package can
 * send, not only for the functions below: no price, no stock, no image list, no
 * stamp, no `id_externo`, no other undeclared key; a create always hidden
 * (`ativo: false`); never a product sent to the trash. Price and stock have
 * their own writes (`precoEscrita.ts`, `estoqueEscrita.ts`).
 *
 *  - **URIs are built here, from ids.** No input field takes a URI. Every id goes
 *    through the shared path-id reader (`idsDeCaminho.ts`): a bad one is
 *    `LiConfigError('caminho')`, and nothing is built or sent.
 *  - **A builder returns only a body its route sends.** It ends in the request
 *    core's own body check (`corpoConferidoLi`), so a dry run can never report
 *    as sendable a body the real run would refuse (`LiConfigError('corpo')`).
 *  - A builder names every key and never spreads its input. An absent code
 *    (`gtin`, `urlVideoYoutube`, a child's description) adds NO key.
 *
 * ## A create whose answer is lost
 *
 * The API documents no idempotency key. A 2xx whose answer does not give a
 * usable id is the `'incerta'` arm of {@link CriacaoLi}: the product or the
 * photo MAY exist, so it is never read as "created" (there is no id to hold)
 * nor as "not sent". A timeout or a dropped connection before the status throws
 * (`LiTimeoutError`, `LiNetworkError`, `metodo: 'POST'`) and means the same.
 * The caller looks for what it may have created before it ever sends again, and
 * finding nothing does not by itself allow a second `POST`.
 *
 * ## What never leaves
 *
 * A photo's URL carries an access token, and an answer can repeat it, or the
 * description. The answer schemas strip both (`types.ts`), the observer gets no
 * answer text on these routes (`client.ts`), and no error carries a body. The
 * photo's body has no public builder for the same reason: nobody should log it.
 *
 * ## Unproven until the first canary write
 *
 * The path forms (the public document's keys, no trailing slash), whether the
 * `PUT` reads a body as full or partial, and every success status: any 2xx is
 * accepted. No write is made before the cutover.
 */
import { TIPO_PRODUTO_LI } from '@delfrance/schemas';
import { z } from 'zod';

import type {
  AplicacaoEscritaLi,
  LeituraEcoLi,
  LiEscritaClient,
  RespostaEscritaLi,
} from './escrita';
import { idOuRecusa } from './idsDeCaminho';
import type { OpcoesEscritaLi } from './pedidosEscrita';
import {
  CORPO_PRODUTO_FILHO_ALTERADO,
  CORPO_PRODUTO_FILHO_NOVO,
  CORPO_PRODUTO_PAI_ALTERADO,
  CORPO_PRODUTO_PAI_NOVO,
  corpoConferidoLi,
  type CorpoEscritaLi,
} from './rotasEscrita';
import {
  type EcoProdutoLi,
  type ImagemComIdLi,
  liEcoProdutoSchema,
  liImagemComIdSchema,
  liProdutoCriadoSchema,
  type RespostaProdutoCriadoLi,
} from './types';

export type { CorpoEscritaLi, ValorEscritaLi } from './rotasEscrita';

/** The create's path, and the edit's before `/{id}`. No trailing slash, unlike the reads'. */
const CAMINHO_PRODUTO_ESCRITA = '/v1/produto';

/** The photo create's path, and the delete's before `/{id}`. */
const CAMINHO_IMAGEM_ESCRITA = '/v1/produto_imagem';

/** The label of each write that builds a body: it names the call in messages and events. */
const OPERACAO = {
  criarPai: 'criarProdutoPai',
  criarFilho: 'criarProdutoFilho',
  alterar: 'alterarProduto',
} as const;

/* -------------------------------------------------------------------------- */
/*                                 The inputs                                 */
/* -------------------------------------------------------------------------- */

/** A store id: a positive safe integer, as a number or its plain decimal text. */
export type IdLi = number | string;

/** A variation's option: the grade, and the option inside it. */
export interface OpcaoDoFilhoLi {
  readonly gradeId: IdLi;
  readonly opcaoId: IdLi;
}

/** What a new parent and a new child share. */
interface ProdutoNovoBaseLi {
  readonly sku: string;
  readonly nome: string;
  /** The slug. The store may answer another one. */
  readonly apelido: string;
  /** Kilograms, above 0. */
  readonly peso: number;
  /** Whole centimetres, at least 1, as the two below. */
  readonly altura: number;
  readonly largura: number;
  readonly profundidade: number;
  readonly marcaId: IdLi | null;
}

export interface ProdutoPaiNovoLi extends ProdutoNovoBaseLi {
  /** HTML; `''` is allowed. */
  readonly descricaoCompleta: string;
  readonly destaque: boolean;
  readonly usado: boolean;
  /** At least one. */
  readonly gradeIds: readonly IdLi[];
  /** At least one. */
  readonly categoriaIds: readonly IdLi[];
}

export interface ProdutoFilhoNovoLi extends ProdutoNovoBaseLi {
  readonly paiId: IdLi;
  /** One per grade of the parent, at least one. */
  readonly opcoes: readonly OpcaoDoFilhoLi[];
}

/** What an edited parent and an edited child share: the full echo (`rotasEscrita.ts`). */
interface ProdutoAlteradoBaseLi {
  readonly sku: string;
  readonly nome: string;
  readonly apelido: string | null;
  readonly mpn: string | null;
  readonly ncm: string | null;
  readonly ativo: boolean;
  readonly peso: number | null;
  readonly altura: number | null;
  readonly largura: number | null;
  readonly profundidade: number | null;
  readonly marcaId: IdLi | null;
  /** Absent: the key is not sent. Never `''`. */
  readonly gtin?: string;
  /** Absent: the key is not sent. Never `''`. */
  readonly urlVideoYoutube?: string;
}

export interface ProdutoPaiAlteradoLi extends ProdutoAlteradoBaseLi {
  readonly tipo: 'atributo';
  readonly descricaoCompleta: string | null;
  readonly destaque: boolean;
  readonly usado: boolean;
  /** At least one. */
  readonly gradeIds: readonly IdLi[];
  readonly categoriaIds: readonly IdLi[];
}

export interface ProdutoFilhoAlteradoLi extends ProdutoAlteradoBaseLi {
  readonly tipo: 'atributo_opcao';
  readonly paiId: IdLi;
  /** At least one. */
  readonly opcoes: readonly OpcaoDoFilhoLi[];
  /** Absent: the key is not sent. Never `''`. */
  readonly descricaoCompleta?: string;
}

export type ProdutoAlteradoLi = ProdutoPaiAlteradoLi | ProdutoFilhoAlteradoLi;

export interface ImagemNovaLi {
  readonly produtoId: IdLi;
  /** The public `https` URL the store downloads. ⚠️ It carries an access token: never log it. */
  readonly url: string;
  /** The file's own type: a bare lower-case `image/…`, no parameters. The caller normalises it. */
  readonly mime: string;
  /** The main photo: only at `posicao` 0. */
  readonly principal: boolean;
  readonly posicao: number;
}

/* -------------------------------------------------------------------------- */
/*                                The builders                                */
/* -------------------------------------------------------------------------- */

const uriDoProduto = (id: IdLi, op: string) => `/api/v1/produto/${idOuRecusa(id, op)}`;
const uriDaCategoria = (id: IdLi, op: string) => `/api/v1/categoria/${idOuRecusa(id, op)}`;
const uriDaMarca = (id: IdLi, op: string) => `/api/v1/marca/${idOuRecusa(id, op)}`;
/** A parent's grade: the PLURAL `grades`. */
const uriDaGrade = (id: IdLi, op: string) => `/api/v1/grades/${idOuRecusa(id, op)}`;
/** A child's option: the SINGULAR `grade`. */
const uriDaOpcao = (o: OpcaoDoFilhoLi, op: string) =>
  `/api/v1/grade/${idOuRecusa(o.gradeId, op)}/variacao/${idOuRecusa(o.opcaoId, op)}`;

/** The leaves both creates send. The fixed four are never the caller's. */
function camposDoNovo(p: ProdutoNovoBaseLi, operacao: string) {
  return {
    sku: p.sku,
    nome: p.nome,
    apelido: p.apelido,
    mpn: null,
    ncm: null,
    ativo: false,
    removido: false,
    peso: p.peso,
    altura: p.altura,
    largura: p.largura,
    profundidade: p.profundidade,
    marca: p.marcaId === null ? null : uriDaMarca(p.marcaId, operacao),
  };
}

/**
 * The body {@link criarProdutoPaiLi} sends for `p`, checked by its route's own
 * schema: `LiConfigError('corpo')` when the route would refuse it, and
 * `LiConfigError('caminho')` on a bad id. Pure.
 */
export function montarProdutoPaiNovoLi(p: ProdutoPaiNovoLi): CorpoEscritaLi {
  const operacao = OPERACAO.criarPai;
  const corpo = {
    ...camposDoNovo(p, operacao),
    tipo: TIPO_PRODUTO_LI.atributo,
    descricao_completa: p.descricaoCompleta,
    destaque: p.destaque,
    usado: p.usado,
    grades: p.gradeIds.map((id) => uriDaGrade(id, operacao)),
    categorias: p.categoriaIds.map((id) => uriDaCategoria(id, operacao)),
  };
  return corpoConferidoLi(CORPO_PRODUTO_PAI_NOVO, corpo, operacao);
}

/**
 * The body {@link criarProdutoFilhoLi} sends for `p`, checked as
 * {@link montarProdutoPaiNovoLi}'s. Pure.
 *
 * ⚠️ `paiId` is always a real id: there is no placeholder. A dry run whose
 * parent does not exist yet builds with any positive id and replaces `pai` in
 * the copy it LOGS; it never sends that input.
 */
export function montarProdutoFilhoNovoLi(p: ProdutoFilhoNovoLi): CorpoEscritaLi {
  const operacao = OPERACAO.criarFilho;
  const corpo = {
    ...camposDoNovo(p, operacao),
    tipo: TIPO_PRODUTO_LI.atributoOpcao,
    pai: uriDoProduto(p.paiId, operacao),
    variacoes: p.opcoes.map((o) => uriDaOpcao(o, operacao)),
    categorias: null,
  };
  return corpoConferidoLi(CORPO_PRODUTO_FILHO_NOVO, corpo, operacao);
}

/** The leaves both edits send; an absent code adds no key (module header). */
function camposDoAlterado(p: ProdutoAlteradoLi, operacao: string) {
  return {
    sku: p.sku,
    nome: p.nome,
    apelido: p.apelido,
    mpn: p.mpn,
    ncm: p.ncm,
    ativo: p.ativo,
    removido: false,
    peso: p.peso,
    altura: p.altura,
    largura: p.largura,
    profundidade: p.profundidade,
    marca: p.marcaId === null ? null : uriDaMarca(p.marcaId, operacao),
    ...(p.gtin === undefined ? {} : { gtin: p.gtin }),
    ...(p.urlVideoYoutube === undefined ? {} : { url_video_youtube: p.urlVideoYoutube }),
  };
}

/**
 * The body {@link alterarProdutoLi} sends for `p`, checked as
 * {@link montarProdutoPaiNovoLi}'s. Pure.
 *
 * ⚠️ It cannot see what the store holds: never sending `null` or `[]` over a
 * stored value, and never editing a product in the trash, are the caller's rules.
 */
export function montarProdutoAlteradoLi(p: ProdutoAlteradoLi): CorpoEscritaLi {
  const operacao = OPERACAO.alterar;
  if (p.tipo === 'atributo') {
    const corpo = {
      ...camposDoAlterado(p, operacao),
      tipo: p.tipo,
      descricao_completa: p.descricaoCompleta,
      destaque: p.destaque,
      usado: p.usado,
      grades: p.gradeIds.map((id) => uriDaGrade(id, operacao)),
      categorias: p.categoriaIds.map((id) => uriDaCategoria(id, operacao)),
    };
    return corpoConferidoLi(CORPO_PRODUTO_PAI_ALTERADO, corpo, operacao);
  }
  const corpo = {
    ...camposDoAlterado(p, operacao),
    tipo: p.tipo,
    pai: uriDoProduto(p.paiId, operacao),
    variacoes: p.opcoes.map((o) => uriDaOpcao(o, operacao)),
    categorias: null,
    ...(p.descricaoCompleta === undefined ? {} : { descricao_completa: p.descricaoCompleta }),
  };
  return corpoConferidoLi(CORPO_PRODUTO_FILHO_ALTERADO, corpo, operacao);
}

/* -------------------------------------------------------------------------- */
/*                                 The answers                                */
/* -------------------------------------------------------------------------- */

interface RespostaBaseLi {
  /** The 2xx Loja Integrada answered. */
  readonly status: number;
  readonly aplicada: AplicacaoEscritaLi;
  readonly correlationId: string;
  /** The `ref` of the credential THIS write used. */
  readonly refCredencial: string;
}

/**
 * What a 2xx create means (module header): `criada`, with the id, or `incerta`
 * — it MAY exist, and `leitura` says why its answer gave no usable id.
 */
export type CriacaoLi<T> =
  | (RespostaBaseLi & { readonly criacao: 'criada'; readonly dados: T })
  | (RespostaBaseLi & {
      readonly criacao: 'incerta';
      readonly leitura: Exclude<LeituraEcoLi, 'ok'>;
    });

/**
 * What a 2xx delete means: `aceita` — answered with no body, as documented (or a
 * bare JSON `null`), and not a 202; `incerta` — any other 2xx (a 202, an
 * unexpected or cut body), so a fresh read decides.
 */
export type ExclusaoLi = RespostaBaseLi & { readonly exclusao: 'aceita' | 'incerta' };

function baseDaResposta(r: RespostaEscritaLi<unknown>): RespostaBaseLi {
  const { status, aplicada, correlationId, refCredencial } = r;
  return { status, aplicada, correlationId, refCredencial };
}

function criacaoDe<T>(r: RespostaEscritaLi<T>): CriacaoLi<T> {
  const base = baseDaResposta(r);
  if (r.leituraEco !== 'ok') return { ...base, criacao: 'incerta', leitura: r.leituraEco };
  // Only for the compiler: an `ok` create echo is an object with an id. Were it
  // ever `null`, there would be no id, so it is uncertain, never created.
  if (r.eco === null) return { ...base, criacao: 'incerta', leitura: 'formato' };
  return { ...base, criacao: 'criada', dados: r.eco };
}

/* -------------------------------------------------------------------------- */
/*                                 The writes                                 */
/* -------------------------------------------------------------------------- */

/** `POST /v1/produto`: create ONE parent, hidden. */
export async function criarProdutoPaiLi(
  cliente: LiEscritaClient,
  p: ProdutoPaiNovoLi,
  opts: OpcoesEscritaLi = {},
): Promise<CriacaoLi<RespostaProdutoCriadoLi>> {
  const resposta = await cliente.enviarEscritaLi({
    metodo: 'POST',
    operacao: OPERACAO.criarPai,
    caminho: CAMINHO_PRODUTO_ESCRITA,
    corpo: montarProdutoPaiNovoLi(p),
    ecoSchema: liProdutoCriadoSchema,
    sinal: opts.sinal,
  });
  return criacaoDe(resposta);
}

/** `POST /v1/produto`: create ONE child of `p.paiId`, hidden. */
export async function criarProdutoFilhoLi(
  cliente: LiEscritaClient,
  p: ProdutoFilhoNovoLi,
  opts: OpcoesEscritaLi = {},
): Promise<CriacaoLi<RespostaProdutoCriadoLi>> {
  const resposta = await cliente.enviarEscritaLi({
    metodo: 'POST',
    operacao: OPERACAO.criarFilho,
    caminho: CAMINHO_PRODUTO_ESCRITA,
    corpo: montarProdutoFilhoNovoLi(p),
    ecoSchema: liProdutoCriadoSchema,
    sinal: opts.sinal,
  });
  return criacaoDe(resposta);
}

/**
 * `PUT /v1/produto/{produtoId}`: edit ONE product with the full echo `p`
 * describes. The echo is diagnostic: a fresh read says what the store holds.
 */
export async function alterarProdutoLi(
  cliente: LiEscritaClient,
  produtoId: IdLi,
  p: ProdutoAlteradoLi,
  opts: OpcoesEscritaLi = {},
): Promise<RespostaEscritaLi<EcoProdutoLi>> {
  const operacao = OPERACAO.alterar;
  const id = idOuRecusa(produtoId, operacao);
  return cliente.enviarEscritaLi({
    operacao,
    caminho: `${CAMINHO_PRODUTO_ESCRITA}/${id}`,
    corpo: montarProdutoAlteradoLi(p),
    ecoSchema: liEcoProdutoSchema,
    sinal: opts.sinal,
  });
}

/**
 * `POST /v1/produto_imagem`: add ONE photo. The id it answers is the one a later
 * delete takes. The body is built here and nowhere else (module header).
 */
export async function criarImagemProdutoLi(
  cliente: LiEscritaClient,
  p: ImagemNovaLi,
  opts: OpcoesEscritaLi = {},
): Promise<CriacaoLi<ImagemComIdLi>> {
  const operacao = 'criarImagemProduto';
  const resposta = await cliente.enviarEscritaLi({
    metodo: 'POST',
    operacao,
    caminho: CAMINHO_IMAGEM_ESCRITA,
    corpo: {
      imagem_url: p.url,
      produto: uriDoProduto(p.produtoId, operacao),
      mime: p.mime,
      principal: p.principal,
      posicao: p.posicao,
    },
    ecoSchema: liImagemComIdSchema,
    sinal: opts.sinal,
  });
  return criacaoDe(resposta);
}

/**
 * `DELETE /v1/produto_imagem/{imagemId}`: remove ONE photo. `imagemId` is the
 * detail's `imagens[].id` (or the id a create answered), never `imagem_id`. A
 * 404 is the client's `LiNotFoundError`; what an already-missing photo means is
 * the caller's call.
 */
export async function apagarImagemProdutoLi(
  cliente: LiEscritaClient,
  imagemId: IdLi,
  opts: OpcoesEscritaLi = {},
): Promise<ExclusaoLi> {
  const operacao = 'apagarImagemProduto';
  const id = idOuRecusa(imagemId, operacao);
  const resposta = await cliente.enviarEscritaLi({
    metodo: 'DELETE',
    operacao,
    caminho: `${CAMINHO_IMAGEM_ESCRITA}/${id}`,
    corpo: undefined,
    // The ONE write whose documented answer has no body: an empty body parses as
    // `null` (`lerRespostaJson`), and anything else does not fit.
    ecoSchema: z.null(),
    sinal: opts.sinal,
  });
  const aceita = resposta.leituraEco === 'ok' && resposta.aplicada === 'sim';
  return { ...baseDaResposta(resposta), exclusao: aceita ? 'aceita' : 'incerta' };
}
