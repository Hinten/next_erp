/**
 * One issue of Amazon about a listing: how serious it is, and whether it is about our store. The price
 * push (`apps/amazon`) and the listing editor (`@delfrance/schemas/amazon-ficha`) both decide with
 * these.
 *
 * Words are compared as they came: no trim, no case fold. Pure and total.
 */

/** The categories that make an issue a price issue. */
export const CATEGORIAS_ISSUE_PRECO_AMAZON: readonly string[] = ['INVALID_PRICE', 'MISSING_PRICE'];

/** The severities that block nothing. */
const SEVERIDADES_SEM_BLOQUEIO: readonly string[] = ['WARNING', 'INFO'];

/** `aviso` for exactly `WARNING` or `INFO`. Any other severity, or none, blocks. */
export function nivelDaIssueAmazon(severidade: unknown): 'erro' | 'aviso' {
  return typeof severidade === 'string' && SEVERIDADES_SEM_BLOQUEIO.includes(severidade)
    ? 'aviso'
    : 'erro';
}

/**
 * Does the issue name the stores it is for, and not this one? One that names no store, or names them
 * in a shape nobody can read, is kept.
 */
export function issueDeOutraLojaAmazon(marketplaceIds: unknown, loja: string): boolean {
  const lojas = Array.isArray(marketplaceIds)
    ? marketplaceIds.filter((id): id is string => typeof id === 'string')
    : [];
  return lojas.length > 0 && !lojas.includes(loja);
}
