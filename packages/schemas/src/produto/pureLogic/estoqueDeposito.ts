import { toOuterRef, toOuterRefOrNull } from '../../shared/outerRef';
import { makeEstoqueUid } from '../collection/estoque';

/**
 * One stock record as a read hands it over: its full document path
 * (`produtos/{produtoId}/estoques/{estoqueId}`) and its raw data.
 */
export interface DocEstoque {
  readonly caminho: string;
  readonly dados: Readonly<Record<string, unknown>>;
}

/** A stock record's path, split. */
export interface CaminhoEstoque {
  readonly produtoId: string;
  readonly estoqueId: string;
}

const CAMINHO_ESTOQUE = /^produtos\/([^/]+)\/estoques\/([^/]+)$/;

/**
 * The owner and the id of a stock record from its path, or `null` when the text is not exactly
 * `produtos/{produtoId}/estoques/{estoqueId}` (a leading slash, a `documents/` prefix, another
 * collection, an empty segment — an Admin SDK path is never any of those).
 *
 * Equal: `produtos/p1/estoques/e1` ⇒ `{ produtoId: 'p1', estoqueId: 'e1' }`.
 * Distinct (`null`): `/produtos/p1/estoques/e1`, `documents/produtos/p1/estoques/e1`,
 * `produtos/p1/historicoEstoque/e1`, `produtos//estoques/e1`, a record one level deeper.
 */
export function caminhoEstoque(caminho: string): CaminhoEstoque | null {
  const m = CAMINHO_ESTOQUE.exec(caminho);
  if (m === null) return null;
  const [, produtoId, estoqueId] = m;
  if (produtoId === undefined || estoqueId === undefined) return null;
  return { produtoId, estoqueId };
}

/** A document id that can sit in one path segment: not empty, no `/`. */
export function segmentoDeCaminho(id: string): boolean {
  return id !== '' && !id.includes('/');
}

/**
 * Both stored forms of a depósito ref: `documents/depositos/<id>`, then `depositos/<id>`.
 * Firestore equality is exact, so every query and every in-code check names both; a spelling
 * neither form matches (a leading slash, a case change) is not found by them.
 */
export function formasDoDeposito(depositoId: string): readonly [string, string] {
  return [toOuterRef(`depositos/${depositoId}`), `depositos/${depositoId}`];
}

/**
 * The conta's depósito as a BARE document id, or `null` when its `depositoOuterRef` does not name
 * exactly one `depositos` document (absent, `null`, another collection, a nested path, junk).
 * Either stored form is read.
 *
 * Equal (⇒ `'D1'`): `'documents/depositos/D1'` ≡ `'depositos/D1'` ≡ `'/documents/depositos/D1'`.
 * Distinct: `'documents/depositos/D2'` ⇒ `'D2'`; `'documents/filiais/D1'`,
 * `'documents/depositos/D1/sub/x'`, `'D1'`, `null`, a number ⇒ `null`.
 */
export function depositoDaConta(conta: { readonly depositoOuterRef?: unknown }): string | null {
  const ref = toOuterRefOrNull(conta.depositoOuterRef);
  if (ref === null) return null;
  const partes = ref.split('/');
  const id = partes[2];
  if (partes.length !== 3 || partes[1] !== 'depositos' || id === undefined) return null;
  return segmentoDeCaminho(id) ? id : null;
}

/** The produto's own stock records at the conta's depósito, resolved to at most one. */
export type EstoqueNoDeposito =
  | { readonly tipo: 'nenhum' }
  | { readonly tipo: 'um'; readonly registro: DocEstoque }
  /** Two or more, none of them the canonical id: which one to read is not ours to guess. */
  | { readonly tipo: 'ambiguo' };

/**
 * One produto's records at the conta's depósito (the caller's query already filtered the
 * depósito) → the one to read: none; the only one; the canonical `est-<produto>-<depósito>`
 * (`makeEstoqueUid`) among several, since a legacy auto-id record may sit beside it; else
 * `ambiguo`. The same path read twice counts once.
 *
 * `depositoId` is the depósito's BARE document id, never its ref (`documents/depositos/<id>` or
 * `depositos/<id>`): a ref would build a canonical id no document can have, and every pair of a
 * canonical and a legacy record would read `ambiguo` — the produto held for good.
 *
 * Throws `RangeError` on a path that does not parse, a record of another produto, or a
 * `produtoId` / `depositoId` that is not one path segment (all three are bugs).
 */
export function estoqueNoDeposito(args: {
  readonly produtoId: string;
  readonly depositoId: string;
  readonly registros: readonly DocEstoque[];
}): EstoqueNoDeposito {
  if (!segmentoDeCaminho(args.produtoId) || !segmentoDeCaminho(args.depositoId)) {
    throw new RangeError('estoqueNoDeposito: produto e depósito são ids, nunca refs');
  }
  const porId = new Map<string, DocEstoque>();
  for (const registro of args.registros) {
    const partes = caminhoEstoque(registro.caminho);
    if (partes === null || partes.produtoId !== args.produtoId) {
      throw new RangeError('estoqueNoDeposito: registro de outro produto ou caminho inválido');
    }
    porId.set(partes.estoqueId, registro);
  }
  const unicos = [...porId.values()];
  const [primeiro] = unicos;
  if (primeiro === undefined) return { tipo: 'nenhum' };
  if (unicos.length === 1) return { tipo: 'um', registro: primeiro };
  const canonico = porId.get(makeEstoqueUid(args.produtoId, args.depositoId));
  return canonico === undefined ? { tipo: 'ambiguo' } : { tipo: 'um', registro: canonico };
}
