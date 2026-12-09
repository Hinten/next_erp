import { z } from 'zod';
import {
  RECURSO_URI_LI,
  idDoRecursoLi,
  type OpcaoDoRecursoLi,
  type RecursoUriLi,
} from './catalogoLojaIntegrada';
import { textoEmBrancoLi } from './descricaoLojaIntegrada';
import type { MedidasLi } from './medidasLojaIntegrada';
import { MAX_NOME_PRODUTO } from './produto/collection/produto';
import { centimetrosDoPacote, gramasDoPacote } from './produto/pureLogic/dimensoes';
import { medidaPositivaLi } from './produtoImportacaoLi';

/**
 * One canonical TEXT per field of a Loja Integrada product (master plan step 11). An edit compares
 * the ERP's texts with the store's, and the check after a write compares the store's with themselves.
 *
 * ## Empty and unknown are two answers
 * "The store holds nothing" (`null`) and "the answer did not say" (NO key) lead to opposite decisions.
 * An absent key, an absent list and a value we cannot read are unknown. One exception: for the four
 * codes (`gtin`, `mpn`, `ncm`, `video`) an absent key is empty.
 *
 * Three rules for a caller:
 *
 *  1. a wanted value always differs from an unknown one;
 *  2. a PUT is built only when every field ITS body carries is known. A child's body has no `grades`,
 *     so a child's answer without them stops nothing; a parent's answer without its description, brand
 *     or categories stops the PUT;
 *  3. a check after a write keeps only known fields. Known before and unknown now means "look again":
 *     never equal, never lost.
 *
 * Pure and total: no input throws.
 */

/* -------------------------------------------------------------------------- */
/*                                  The fields                                 */
/* -------------------------------------------------------------------------- */

export const campoProdutoLiSchema = z.enum([
  'nome',
  'descricao',
  'peso',
  'altura',
  'largura',
  'profundidade',
  'categorias',
  'marca',
  'destaque',
  'usado',
  'sku',
  'ativo',
  'pai',
  'grades',
  'opcoes',
  'gtin',
  'mpn',
  'ncm',
  'video',
  'url',
  'imagens',
]);
export type CampoProdutoLi = z.infer<typeof campoProdutoLiSchema>;

/** Named members of {@link campoProdutoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const CAMPO_PRODUTO_LI = {
  nome: 'nome',
  descricao: 'descricao',
  peso: 'peso',
  altura: 'altura',
  largura: 'largura',
  profundidade: 'profundidade',
  categorias: 'categorias',
  marca: 'marca',
  destaque: 'destaque',
  usado: 'usado',
  sku: 'sku',
  ativo: 'ativo',
  pai: 'pai',
  grades: 'grades',
  opcoes: 'opcoes',
  gtin: 'gtin',
  mpn: 'mpn',
  ncm: 'ncm',
  video: 'video',
  url: 'url',
  imagens: 'imagens',
} as const satisfies Record<string, CampoProdutoLi>;

/** `null`: empty. No key: UNKNOWN in the store's values, "no opinion" in the ERP's. */
export type ValoresProdutoLi = Readonly<Partial<Record<CampoProdutoLi, string | null>>>;

/** A field as read: its text, `null` for empty, `undefined` for unknown. */
type Lido = string | null | undefined;

/** Only the fields that have an answer get a key. */
function comResposta(lidos: Readonly<Partial<Record<CampoProdutoLi, Lido>>>): ValoresProdutoLi {
  const valores: Partial<Record<CampoProdutoLi, string | null>> = {};
  for (const campo of campoProdutoLiSchema.options) {
    const lido = lidos[campo];
    if (lido !== undefined) valores[campo] = lido;
  }
  return valores;
}

/* -------------------------------------------------------------------------- */
/*                              The store's values                             */
/* -------------------------------------------------------------------------- */

/** A list of the product detail, read whole or not at all (the wire package's own answer). */
export type ListaDoDetalheLi<T> =
  | { readonly leitura: 'ok'; readonly itens: readonly T[] }
  | { readonly leitura: 'ausente' }
  | { readonly leitura: 'nulo' }
  | { readonly leitura: 'ilegivel' };

/** The leaves of the product detail a comparison reads, RAW. */
export interface DetalheComparavelLi {
  readonly nome?: unknown;
  readonly sku?: unknown;
  readonly descricao_completa?: unknown;
  readonly peso?: unknown;
  readonly altura?: unknown;
  readonly largura?: unknown;
  readonly profundidade?: unknown;
  readonly destaque?: unknown;
  readonly usado?: unknown;
  readonly ativo?: unknown;
  readonly gtin?: unknown;
  readonly mpn?: unknown;
  readonly ncm?: unknown;
  readonly url_video_youtube?: unknown;
  readonly url?: unknown;
  readonly marca?: unknown;
  readonly pai?: unknown;
}

/** The lists of the same detail. `opcoes` is its `variacoes`. */
export interface ListasComparaveisLi {
  readonly categorias: ListaDoDetalheLi<number>;
  readonly grades: ListaDoDetalheLi<number>;
  readonly opcoes: ListaDoDetalheLi<OpcaoDoRecursoLi>;
  readonly imagens: ListaDoDetalheLi<{ readonly id: number }>;
}

const vazio = (v: unknown) => v === null || v === '';

/** Text is exact: no trim, no case. */
function texto(v: unknown): Lido {
  if (vazio(v)) return null;
  return typeof v === 'string' ? v : undefined;
}

/** A code: a number reads as its digits, and an absent key is empty. */
function codigo(v: unknown): Lido {
  if (v === undefined) return null;
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : texto(v);
}

/** A blank description (`<p><br/></p>`) is empty. Any other one is its exact text. */
function descricao(v: unknown): Lido {
  const lida = texto(v);
  return typeof lida === 'string' && textoEmBrancoLi(lida) ? null : lida;
}

/** A measure in whole package units. Zero, as a number or a text, is empty. */
function medida(v: unknown, inteiro: (n: number) => number): Lido {
  if (vazio(v) || v === 0 || (typeof v === 'string' && /^0+(?:\.0+)?$/.test(v))) return null;
  const n = medidaPositivaLi(v);
  return n === null ? undefined : String(inteiro(n));
}

function recurso(v: unknown, tipo: RecursoUriLi): Lido {
  if (vazio(v)) return null;
  const id = idDoRecursoLi(v, tipo);
  return id === null ? undefined : String(id);
}

function booleano(v: unknown): Lido {
  if (v === null) return null;
  return typeof v === 'boolean' ? String(v) : undefined;
}

function lista<T>(l: ListaDoDetalheLi<T>, chave: (itens: readonly T[]) => string | null): Lido {
  if (l.leitura === 'ok') return chave(l.itens);
  return l.leitura === 'nulo' ? null : undefined;
}

/** Distinct ids, sorted as numbers. An empty list: `null`. */
function chaveDeIds(ids: readonly number[]): string | null {
  return ids.length === 0 ? null : [...new Set(ids)].sort((a, b) => a - b).join(',');
}

/**
 * THE key of a set of options, for the store's side and the ERP's: distinct `grade:option` pairs,
 * sorted by grade, then option, AS NUMBERS. An empty list: `null`.
 */
export function chaveDeOpcoesLi(opcoes: readonly OpcaoDoRecursoLi[]): string | null {
  if (opcoes.length === 0) return null;
  const ordenadas = [...opcoes].sort((a, b) => a.gradeId - b.gradeId || a.opcaoId - b.opcaoId);
  return [...new Set(ordenadas.map((o) => `${o.gradeId}:${o.opcaoId}`))].join(',');
}

/**
 * The store's product detail as canonical texts (module header: empty, and unknown).
 *
 * Equal: a weight `0.45`, `'0.450'` and its float noise; `/v1/marca/5` and `/api/v1/marca/5/`; lists
 * in any order. Distinct: `0.451`; `/v1/marca/50`; a SKU or a name with another case or one space more.
 */
export function lerProdutoComparavelLi(
  d: DetalheComparavelLi,
  l: ListasComparaveisLi,
): ValoresProdutoLi {
  // A full record: a field added to the enum has to be read here.
  const lidos: Record<CampoProdutoLi, Lido> = {
    nome: texto(d.nome),
    descricao: descricao(d.descricao_completa),
    peso: medida(d.peso, gramasDoPacote),
    altura: medida(d.altura, centimetrosDoPacote),
    largura: medida(d.largura, centimetrosDoPacote),
    profundidade: medida(d.profundidade, centimetrosDoPacote),
    categorias: lista(l.categorias, chaveDeIds),
    marca: recurso(d.marca, RECURSO_URI_LI.marca),
    destaque: booleano(d.destaque),
    usado: booleano(d.usado),
    sku: texto(d.sku),
    ativo: booleano(d.ativo),
    pai: recurso(d.pai, RECURSO_URI_LI.produto),
    grades: lista(l.grades, chaveDeIds),
    opcoes: lista(l.opcoes, chaveDeOpcoesLi),
    gtin: codigo(d.gtin),
    mpn: codigo(d.mpn),
    ncm: codigo(d.ncm),
    video: d.url_video_youtube === undefined ? null : texto(d.url_video_youtube),
    url: texto(d.url),
    imagens: lista(l.imagens, (imagens) => chaveDeIds(imagens.map((i) => i.id))),
  };
  return comResposta(lidos);
}

/* -------------------------------------------------------------------------- */
/*                               The ERP's values                              */
/* -------------------------------------------------------------------------- */

/**
 * What the ERP wants in the store, in the same canonical texts. Everything EMPTY is left out (a blank
 * name, a missing measure, no brand, an empty category list, an unset flag): an empty ERP value never
 * erases the store's. The description is not here: the description module compares it, with a memory.
 */
export function valoresDoErpLi(e: {
  readonly nome: string;
  readonly medidas: MedidasLi;
  readonly marcaId: number | null;
  readonly categoriaIds?: readonly number[] | null;
  readonly destaque?: boolean | null;
  readonly usado?: boolean | null;
}): ValoresProdutoLi {
  const { peso, altura, largura, profundidade } = e.medidas;
  const centimetros = (cm: number | null) => (cm === null ? undefined : centimetrosDoPacote(cm));
  const seHouver = (v: number | boolean | string | null | undefined) =>
    v === null || v === undefined ? undefined : String(v);
  return comResposta({
    nome: e.nome.trim() === '' ? undefined : e.nome,
    peso: seHouver(peso === null ? null : gramasDoPacote(peso)),
    altura: seHouver(centimetros(altura)),
    largura: seHouver(centimetros(largura)),
    profundidade: seHouver(centimetros(profundidade)),
    categorias: seHouver(chaveDeIds(e.categoriaIds ?? [])),
    marca: seHouver(e.marcaId),
    destaque: seHouver(e.destaque),
    usado: seHouver(e.usado),
  });
}

/** The wanted fields the store does not hold (unknown included), in the enum's order. */
export function camposDiferentesLi(
  desejado: ValoresProdutoLi,
  naLoja: ValoresProdutoLi,
): CampoProdutoLi[] {
  return campoProdutoLiSchema.options.filter(
    (campo) => desejado[campo] !== undefined && desejado[campo] !== naLoja[campo],
  );
}

/**
 * The name an edit sends. The ERP's, with one exception: an ERP name of exactly
 * {@link MAX_NOME_PRODUTO} characters that the store's LONGER name starts with is a cut, nobody chose
 * it, so the store's name stays.
 */
export function nomeParaALojaLi(
  erp: string,
  naLoja: unknown,
): { readonly nome: string; readonly cortadoNoErp: boolean } {
  const cortado =
    erp.length === MAX_NOME_PRODUTO &&
    typeof naLoja === 'string' &&
    naLoja.length > erp.length &&
    naLoja.startsWith(erp);
  return cortado ? { nome: naLoja, cortadoNoErp: true } : { nome: erp, cortadoNoErp: false };
}
