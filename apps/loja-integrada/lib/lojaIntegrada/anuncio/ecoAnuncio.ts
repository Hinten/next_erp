/**
 * The body that pauses or shows a main product (master plan step 11), built ONLY from the store's
 * own detail: the PUT repeats every value the store holds and changes `ativo` alone. No ERP value is
 * read, so an empty ERP field never erases a store value. Pure.
 *
 * The fence, after the build: the body must clear `recusasDoCorpoLi` with `ativo` free to change, and
 * the shared comparison must find `ativo` different and nothing else. A store value the body cannot
 * carry, a field the body would change, or a body the package refuses is `sem-copia`: nothing is sent.
 */
import {
  LiConfigError,
  type ProdutoCompletoDetalheLi,
  type ProdutoPaiAlteradoLi,
  lerIdsDaListaLi,
} from '@delfrance/integrations-loja-integrada';
import {
  CAMPO_PRODUTO_LI,
  RECURSO_URI_LI,
  type RecursoUriLi,
  TIPO_PRODUTO_LI,
  type ValoresProdutoLi,
  camposDiferentesLi,
  idDoRecursoLi,
} from '@delfrance/schemas';

import { recusasDoCorpoLi, valoresDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';

export interface EcoProntoLi {
  readonly kind: 'eco';
  readonly produto: ProdutoPaiAlteradoLi;
  /** The body's comparable values: by the fence, the store's own for every field but `ativo`. */
  readonly valores: ValoresProdutoLi;
}

/** `campo`: the detail key whose value the body cannot carry, the field it would change, or `corpo`. */
export type EcoDoPaiLi = EcoProntoLi | { readonly kind: 'sem-copia'; readonly campo: string };

// Each reader: `undefined` = the value does not fit the body.

const texto = (v: unknown) => (typeof v === 'string' ? v : undefined);
const textoOuNulo = (v: unknown) => (v === null ? null : texto(v));
const booleano = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

/** A code: absent and `null` are empty, as the shared reader reads them. */
function codigo(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : undefined;
  return texto(v);
}

/** A key the body leaves out when empty (`null`: left out). It never sends `''`. */
function opcional(v: unknown, numero: boolean): string | null | undefined {
  if (v === undefined || v === null || v === '') return null;
  if (numero && typeof v === 'number') return Number.isFinite(v) ? String(v) : undefined;
  return texto(v);
}

function medida(v: unknown): number | null | undefined {
  if (v === null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

function marca(v: unknown): number | null | undefined {
  return v === null ? null : (idDoRecursoLi(v, RECURSO_URI_LI.marca) ?? undefined);
}

function ids(v: unknown, recurso: RecursoUriLi, umAoMenos: boolean) {
  const lista = lerIdsDaListaLi(v, recurso);
  if (lista.leitura === 'ok')
    return umAoMenos && lista.itens.length === 0 ? undefined : lista.itens;
  return lista.leitura === 'nulo' && !umAoMenos ? [] : undefined;
}

type Definidos<T> = { readonly [K in keyof T]: Exclude<T[K], undefined> };

function todosLidos<T extends Readonly<Record<string, unknown>>>(o: T): o is T & Definidos<T> {
  return Object.values(o).every((v) => v !== undefined);
}

/** The echo of `detalhe` (store product `idLi`) with `ativo` set, or why there is none. */
export function ecoDoPaiLi(
  detalhe: ProdutoCompletoDetalheLi,
  idLi: number,
  ativo: boolean,
): EcoDoPaiLi {
  const d = detalhe;
  const lidos = {
    sku: texto(d.sku),
    nome: texto(d.nome),
    apelido: textoOuNulo(d.apelido),
    mpn: codigo(d.mpn),
    ncm: codigo(d.ncm),
    gtin: opcional(d.gtin, true),
    url_video_youtube: opcional(d.url_video_youtube, false),
    peso: medida(d.peso),
    altura: medida(d.altura),
    largura: medida(d.largura),
    profundidade: medida(d.profundidade),
    marca: marca(d.marca),
    descricao_completa: textoOuNulo(d.descricao_completa),
    destaque: booleano(d.destaque),
    usado: booleano(d.usado),
    grades: ids(d.grades, RECURSO_URI_LI.grades, true),
    categorias: ids(d.categorias, RECURSO_URI_LI.categoria, false),
  };
  if (!todosLidos(lidos)) {
    const campo = Object.entries(lidos).find(([, v]) => v === undefined)?.[0] ?? 'corpo';
    return { kind: 'sem-copia', campo };
  }
  const produto: ProdutoPaiAlteradoLi = {
    tipo: TIPO_PRODUTO_LI.atributo,
    sku: lidos.sku,
    nome: lidos.nome,
    apelido: lidos.apelido,
    mpn: lidos.mpn,
    ncm: lidos.ncm,
    ativo,
    peso: lidos.peso,
    altura: lidos.altura,
    largura: lidos.largura,
    profundidade: lidos.profundidade,
    marcaId: lidos.marca,
    descricaoCompleta: lidos.descricao_completa,
    destaque: lidos.destaque,
    usado: lidos.usado,
    gradeIds: lidos.grades,
    categoriaIds: lidos.categorias,
    ...(lidos.gtin === null ? {} : { gtin: lidos.gtin }),
    ...(lidos.url_video_youtube === null ? {} : { urlVideoYoutube: lidos.url_video_youtube }),
  };
  try {
    const recusa = recusasDoCorpoLi(detalhe, idLi, produto, { mudaAtivo: true })[0];
    if (recusa !== undefined) return { kind: 'sem-copia', campo: recusa.campo };
    const valores = valoresDoCorpoLi(produto);
    const diferentes = camposDiferentesLi(valores, valoresDoProdutoLi(detalhe));
    const outro = diferentes.find((campo) => campo !== CAMPO_PRODUTO_LI.ativo);
    if (outro !== undefined) return { kind: 'sem-copia', campo: outro };
    // A body that changes nothing: the step and the echo disagree on the store's state.
    if (diferentes.length === 0) return { kind: 'sem-copia', campo: CAMPO_PRODUTO_LI.ativo };
    return { kind: 'eco', produto, valores };
  } catch (err) {
    if (err instanceof LiConfigError) return { kind: 'sem-copia', campo: 'corpo' };
    throw err;
  }
}
