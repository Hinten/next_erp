import { contaDoLinkLi, vinculoLiConta } from './produto/collection/lojaIntegradaLink';
import { inteiroPositivoCanonicoLi } from './mapaFreteLojaIntegrada';

/**
 * ERP-side readers for Loja Integrada stock sync and its catalog audit. The
 * generic warehouse readers are also shared by the TikTok Shop stock export.
 *
 * PURE: no clock, no network, no Firestore, no environment read.
 */

export {
  caminhoEstoque as caminhoEstoqueLi,
  segmentoDeCaminho as segmentoDeCaminhoLi,
  formasDoDeposito as formasDoDepositoLi,
  depositoDaConta as depositoDaContaLi,
  estoqueNoDeposito as estoqueNoDepositoLi,
  type DocEstoque as DocEstoqueLi,
  type CaminhoEstoque as CaminhoEstoqueLi,
  type EstoqueNoDeposito as EstoqueNoDepositoLi,
} from './produto/pureLogic/estoqueDeposito';

/* -------------------------------------------------------------------------- */
/*                         The conta's links on a produto                      */
/* -------------------------------------------------------------------------- */

/** A plain object in the Firestore sense: not `null`, not an array, not a primitive. */
function ehObjeto(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** An OWN property only: an inherited one is not stored data. */
function proprio(o: Readonly<Record<string, unknown>>, chave: string): unknown {
  return Object.hasOwn(o, chave) ? o[chave] : undefined;
}

/** A parent link: a root whose `grades` is a non-empty list. */
function ehLinkPai(link: Readonly<Record<string, unknown>>): boolean {
  const grades = proprio(link, 'grades');
  return Array.isArray(grades) && grades.length > 0;
}

/** What the conta's links on one produto say, before anything else is read. */
export type VinculoDaContaLi =
  | { readonly tipo: 'sem-vinculo' }
  | { readonly tipo: 'pai' }
  | { readonly tipo: 'nao-suportado' }
  | { readonly tipo: 'vinculo-ambiguo' }
  /** Exactly one store product of the conta, linked as a child. */
  | { readonly tipo: 'vinculado'; readonly idLi: string };

/** The conta's COUNTING links among a produto's own (`contaDoLinkLi` + `vinculoLiConta`). */
function vinculosQueContamLi(
  contaId: string,
  links: readonly unknown[],
): Readonly<Record<string, unknown>>[] {
  return links
    .filter(ehObjeto)
    .filter((link) => contaDoLinkLi(link) === contaId && vinculoLiConta(link));
}

/** The distinct store ids of counting links, as canonical decimal text, sorted. */
function idsDosVinculosQueContamLi(
  daConta: readonly Readonly<Record<string, unknown>>[],
): string[] {
  const ids = new Set<string>();
  for (const link of daConta) {
    const id = inteiroPositivoCanonicoLi(proprio(link, 'id'));
    if (id !== null) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * The store ids the conta's COUNTING links on one produto name — roots and children alike — as
 * canonical decimal text, deduplicated and sorted: the ids {@link vinculoDaContaLi} decides over,
 * through the SAME two steps (one copy of the rule). The daily reconcile keys its snapshot entries
 * of a produto it does not send (`pai`, `nao-suportado`, `vinculo-ambiguo`, which carry no id)
 * by them.
 *
 * Equal: `123` and `'123'` on two links ⇒ `['123']`. Distinct: two ids ⇒ both; another conta's
 * link, one in the trash and `'0123'` ⇒ none.
 */
export function idsDosVinculosDaContaLi(contaId: string, links: readonly unknown[]): string[] {
  return idsDosVinculosQueContamLi(vinculosQueContamLi(contaId, links));
}

/**
 * The first three steps of the stock run's plan for one (conta, produto), from the produto's OWN
 * `produtolojaintegrada` documents (raw, every conta's) alone, in this order:
 *
 *  1. no counting link of the conta (`contaDoLinkLi` + `vinculoLiConta`, the anchor's readers)
 *     ⇒ `sem-vinculo`;
 *  2. the conta's counting links — roots AND children — naming two store ids ⇒ `vinculo-ambiguo`
 *     (two documents of ONE id are one store product: a number and its canonical decimal text);
 *  3. no counting CHILD link (`paiProdutoIntegradaId` set; absent or `null` is a root): only
 *     parent roots (a non-empty `grades`) ⇒ `pai`, any root without grades ⇒ `nao-suportado`;
 *  4. otherwise `vinculado`, with the store id as canonical decimal text.
 *
 * Equal: a child link with `id: 123` and another of the same conta with `id: '123'` ⇒
 * `vinculado` `'123'`. Distinct: two different ids ⇒ `vinculo-ambiguo`; another conta's link,
 * a link in the trash or with `id: '0123'` ⇒ not counted at all.
 */
export function vinculoDaContaLi(contaId: string, links: readonly unknown[]): VinculoDaContaLi {
  const daConta = vinculosQueContamLi(contaId, links);
  if (daConta.length === 0) return { tipo: 'sem-vinculo' };

  const ids = idsDosVinculosQueContamLi(daConta);
  if (ids.length > 1) return { tipo: 'vinculo-ambiguo' };
  const [idLi] = ids;
  // Unreachable: `vinculoLiConta` counts a link only when the same reader reads its id.
  if (idLi === undefined) return { tipo: 'sem-vinculo' };

  if (!daConta.some((link) => proprio(link, 'paiProdutoIntegradaId') != null)) {
    return daConta.every(ehLinkPai) ? { tipo: 'pai' } : { tipo: 'nao-suportado' };
  }
  return { tipo: 'vinculado', idLi };
}
