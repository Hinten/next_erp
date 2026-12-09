/**
 * A product edit against the store's own detail (master plan step 11): what would change, what makes
 * the write refuse, and how both look on a log line. Pure: no clock, no client, no Firestore.
 *
 * A body the package builds has the leaf names of the detail, so ONE reader gives both sides their
 * canonical texts ({@link valoresDoProdutoLi}).
 */
import {
  type ProdutoAlteradoLi,
  type ProdutoCompletoDetalheLi,
  lerIdsDaListaLi,
  lerImagensDaListaLi,
  lerOpcoesDaListaLi,
  montarProdutoAlteradoLi,
} from '@delfrance/integrations-loja-integrada';
import {
  CAMPO_PRODUTO_LI,
  type CampoProdutoLi,
  type DetalheComparavelLi,
  RECURSO_URI_LI,
  TIPO_PRODUTO_LI,
  type ValoresProdutoLi,
  campoProdutoLiSchema,
  lerProdutoComparavelLi,
} from '@delfrance/schemas';

import { mascararTokensDeUrlLi } from './redacao';

/** A product detail, or a body built by the package: the leaves a comparison reads, raw. */
export type FonteDoProdutoLi = DetalheComparavelLi & {
  readonly categorias?: unknown;
  readonly grades?: unknown;
  readonly variacoes?: unknown;
  readonly imagens?: unknown;
};

/** A product detail, or a body built by the package, as comparable texts. */
export function valoresDoProdutoLi(fonte: FonteDoProdutoLi): ValoresProdutoLi {
  return lerProdutoComparavelLi(fonte, {
    categorias: lerIdsDaListaLi(fonte.categorias, RECURSO_URI_LI.categoria),
    grades: lerIdsDaListaLi(fonte.grades, RECURSO_URI_LI.grades),
    opcoes: lerOpcoesDaListaLi(fonte.variacoes),
    imagens: lerImagensDaListaLi(fonte.imagens),
  });
}

/**
 * What an edit's body says, as comparable texts, without a child's fixed `categorias: null` (always
 * sent, so it says nothing). Builds the body: a bad input is the package's `LiConfigError`.
 */
export function valoresDoCorpoLi(p: ProdutoAlteradoLi): ValoresProdutoLi {
  const { categorias, ...resto } = valoresDoProdutoLi(montarProdutoAlteradoLi(p));
  return p.tipo === TIPO_PRODUTO_LI.atributo && categorias !== undefined
    ? { ...resto, categorias }
    : resto;
}

/** Why a body may not be sent over the detail that was read. */
export interface RecusaDoCorpoLi {
  readonly campo: CampoProdutoLi | 'id' | 'tipo' | 'removido' | 'apelido';
  /**
   * `outro-valor`: an edit never changes this one. `desconhecido`: the detail does not say what the
   * store holds. `apagaria`: the store holds something and the body would leave it empty or blank.
   */
  readonly motivo: 'outro-valor' | 'desconhecido' | 'apagaria';
}

/** What an edit repeats and never changes. `ativo` joins them unless the write is a show or a pause. */
const CAMPOS_FIXOS_LI: readonly CampoProdutoLi[] = [
  CAMPO_PRODUTO_LI.sku,
  CAMPO_PRODUTO_LI.grades,
  CAMPO_PRODUTO_LI.opcoes,
  CAMPO_PRODUTO_LI.pai,
];

/**
 * Everything that stops `p` from being sent to product `idLi`, whose detail is `detalhe`. Empty: it
 * may go. With `mudaAtivo: false` the body must repeat the detail's `ativo`, so an ordinary edit
 * never shows a hidden product.
 *
 * Not judged: a child's `categorias`, always sent as `null` (its own list may be cleared; the
 * restore line keeps it), its `destaque` and `usado`, never sent, and the photos, which no body holds.
 * Builds the body, like {@link valoresDoCorpoLi}.
 */
export function recusasDoCorpoLi(
  detalhe: ProdutoCompletoDetalheLi,
  idLi: number,
  p: ProdutoAlteradoLi,
  o: { readonly mudaAtivo: boolean },
): RecusaDoCorpoLi[] {
  const corpo = valoresDoCorpoLi(p);
  const naLoja = valoresDoProdutoLi(detalhe);
  const recusas: RecusaDoCorpoLi[] = [];
  if (detalhe.id !== idLi) recusas.push({ campo: 'id', motivo: 'outro-valor' });
  if (detalhe.tipo !== p.tipo) recusas.push({ campo: 'tipo', motivo: 'outro-valor' });
  if (detalhe.removido !== false) {
    const motivo = detalhe.removido === true ? 'outro-valor' : 'desconhecido';
    recusas.push({ campo: 'removido', motivo });
  }
  // Exact: the slug is the product's public address, and an absent one is not `null`.
  if (!Object.is(detalhe.apelido, p.apelido)) {
    const motivo = detalhe.apelido === undefined ? 'desconhecido' : 'outro-valor';
    recusas.push({ campo: 'apelido', motivo });
  }
  for (const campo of campoProdutoLiSchema.options) {
    const nosso = corpo[campo];
    if (nosso === undefined) continue;
    const fixo =
      CAMPOS_FIXOS_LI.includes(campo) || (campo === CAMPO_PRODUTO_LI.ativo && !o.mudaAtivo);
    if (naLoja[campo] === undefined) recusas.push({ campo, motivo: 'desconhecido' });
    else if (fixo && nosso !== naLoja[campo]) recusas.push({ campo, motivo: 'outro-valor' });
    // Empty or blank over a stored text; echoing the store's own blank passes.
    else if ((nosso ?? '').trim() === '' && naLoja[campo] !== null && nosso !== naLoja[campo]) {
      recusas.push({ campo, motivo: 'apagaria' });
    }
  }
  // A child's body with no description key: a store that reads a PUT whole would empty it.
  if (
    p.tipo === TIPO_PRODUTO_LI.atributoOpcao &&
    p.descricaoCompleta === undefined &&
    naLoja.descricao !== null
  ) {
    const motivo = naLoja.descricao === undefined ? 'desconhecido' : 'apagaria';
    recusas.push({ campo: CAMPO_PRODUTO_LI.descricao, motivo });
  }
  return recusas;
}

/** `campos` of `valores`, for a line. One with no answer shows as absent. */
export function escolherCamposLi(
  valores: ValoresProdutoLi,
  campos: readonly CampoProdutoLi[],
): Readonly<Record<string, string | null | undefined>> {
  return Object.fromEntries(campos.map((campo) => [campo, valores[campo]]));
}

/** The longest text a `diff` or `deriva` line carries whole: those lines have no size cap. */
export const MAX_TEXTO_NA_LINHA_LI = 20_000;

/** A value for a `diff` or `deriva` line: every text with its URL tokens masked, THEN cut. */
export function valorParaLinhaLi(valor: unknown): unknown {
  if (typeof valor === 'string') {
    const { texto } = mascararTokensDeUrlLi(valor);
    return texto.length > MAX_TEXTO_NA_LINHA_LI
      ? `${texto.slice(0, MAX_TEXTO_NA_LINHA_LI)}<cortado:${String(valor.length)}>`
      : texto;
  }
  if (Array.isArray(valor)) return valor.map(valorParaLinhaLi);
  if (typeof valor !== 'object' || valor === null) return valor;
  return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, valorParaLinhaLi(v)]));
}
