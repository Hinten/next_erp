import { coerceToMicros, coerceToMillis, millisToMicros } from '@delfrance/core/datetime';

/**
 * Pure decision for the `lastMarketplaceUpdate` backfill. No Firestore here:
 * `backfill.ts` does the I/O and `tools/migrations/ml-lastmarketplaceupdate.README.md`
 * is the runbook.
 *
 * The decision is the same one the script always made; what moved here is only
 * WHERE it lives, so the part that can be wrong is the part `vitest` reaches,
 * and so the outside pre-decision and the in-transaction re-derivation in
 * `backfill.ts` cannot drift apart: both call {@link decidir}.
 */

/** The pedido field this script corrects (µs since epoch). */
export const CAMPO_PEDIDO = 'lastMarketplaceUpdate';

/** The mirror field it is seeded from — `orderMLCollection` declares it MILLISECONDS. */
export const CAMPO_ESPELHO = 'last_updated';

/** The mirror subcollection, under `pedidos/{id}`. */
export const COLECAO_ESPELHO = 'orderML';

/**
 * Every pedido field {@link decidir} reads. Both pedido reads in `backfill.ts`
 * (`getAll` outside, `tx.getAll` inside) project to exactly this, so a field
 * the decision starts reading must be added here or it reads `undefined` —
 * which `transform.test.ts` pins with a recording reader.
 */
export const PROJECAO_PEDIDO = [CAMPO_PEDIDO] as const;

/** Every mirror field {@link decidir} reads; the walk and the in-transaction query select exactly this. */
export const PROJECAO_ESPELHO = [CAMPO_ESPELHO] as const;

/** The one method of a Firestore snapshot the decision needs. */
export interface LeitorDeCampos {
  get(campo: string): unknown;
}

/**
 * The max `orderML.last_updated` across a pedido's mirrors, in MICROSECONDS.
 *
 * The mirror schema declares MILLISECONDS, so read with `coerceToMillis` and
 * scale — reading it as µs directly would be wrong by 1000x. A mirror whose
 * clock is absent or unreadable is ignored; `null` when no mirror has one (not
 * an ML pedido, or one imported before the mirror existed): nothing to seed
 * from, so the pedido is left untouched.
 */
export function relogioDosEspelhosUs(espelhos: readonly LeitorDeCampos[]): number | null {
  let maiorMs: number | null = null;
  for (const espelho of espelhos) {
    const ms = coerceToMillis(espelho.get(CAMPO_ESPELHO));
    if (ms == null) continue;
    if (maiorMs == null || ms > maiorMs) maiorMs = ms;
  }
  return maiorMs == null ? null : millisToMicros(maiorMs);
}

/**
 * - `pedido-ausente` — the mirror's parent pedido does not exist (`orderML` has
 *   no enforced cascade, so a deleted pedido leaves its mirrors behind). Logged,
 *   never written: an `update` on it would fail.
 * - `sem-espelho` — no mirror carries a readable clock. Left alone, silently.
 * - `igual` — already holds the max of its mirrors: the idempotence. Silent.
 * - `mais-antigo` — stored is BELOW the true clock. That is not the pollution
 *   this fixes (a wall clock runs ahead), so raising it could hide a genuinely
 *   stale payload: logged as a skip, never written.
 * - `gravar` — stored is ABOVE the true clock (the wall-clock pollution), or
 *   absent/unreadable: write `alvoUs`.
 */
export type Decisao =
  | { readonly kind: 'pedido-ausente' }
  | { readonly kind: 'sem-espelho'; readonly armazenadoUs: number | null }
  | { readonly kind: 'igual'; readonly armazenadoUs: number; readonly alvoUs: number }
  | { readonly kind: 'mais-antigo'; readonly armazenadoUs: number; readonly alvoUs: number }
  | { readonly kind: 'gravar'; readonly armazenadoUs: number | null; readonly alvoUs: number };

/**
 * The verdict for one pedido, from its (projected) snapshot — `null` when it
 * does not exist — and ALL of its mirrors.
 *
 * Both sides are compared in MICROSECONDS: the stored value through
 * `coerceToMicros` (which also reads a legacy millisecond number correctly) and
 * the mirrors through {@link relogioDosEspelhosUs}. Equality is exact — a value
 * one microsecond either side is a different verdict.
 */
export function decidir(
  pedido: LeitorDeCampos | null,
  espelhos: readonly LeitorDeCampos[],
): Decisao {
  if (pedido == null) return { kind: 'pedido-ausente' };
  const armazenadoUs = coerceToMicros(pedido.get(CAMPO_PEDIDO));
  const alvoUs = relogioDosEspelhosUs(espelhos);
  if (alvoUs == null) return { kind: 'sem-espelho', armazenadoUs };
  if (armazenadoUs === alvoUs) return { kind: 'igual', armazenadoUs, alvoUs };
  if (armazenadoUs != null && armazenadoUs < alvoUs) {
    return { kind: 'mais-antigo', armazenadoUs, alvoUs };
  }
  return { kind: 'gravar', armazenadoUs, alvoUs };
}

/**
 * The pedido a mirror belongs to — `pedidos/{id}` for a document at exactly
 * `pedidos/{id}/orderML/{orderId}` — or `null` for anything else a
 * collection-group walk reaches (an `orderML` under another parent, or nested
 * deeper). The pre-rewrite script walked the ROOT `pedidos` collection only, so
 * this keeps exactly that population.
 */
export function pedidoDoEspelho(caminho: string): string | null {
  const s = caminho.split('/');
  if (s.length !== 4) return null;
  const [raiz, pedidoId, colecao, espelhoId] = s;
  if (raiz !== 'pedidos' || colecao !== COLECAO_ESPELHO) return null;
  if (!pedidoId || !espelhoId) return null;
  return `pedidos/${pedidoId}`;
}

/**
 * The smallest collection id that sorts after `orderML` and after every id
 * that merely starts with it (`orderML`, `orderML_x`, …): bump the last
 * character, `L` → `M`.
 */
const COLECAO_APOS_ESPELHO = 'orderMM';

/**
 * Document-key bounds `[inicio, fim)` that contain every
 * `{pedidoPath}/orderML/{id}` and no other pedido's mirror, for a
 * `collectionGroup('orderML')` query ordered by document key.
 *
 * Why a collection-group key RANGE and not the pedido's own `orderML`
 * subcollection query:
 * the group query rides the DECLARED `orderML(__name__ ASC)` COLLECTION_GROUP
 * index the walk already uses (#1895), while no COLLECTION-scope `orderML`
 * index exists, and on Enterprise nothing proves a per-parent query is bounded
 * to its parent without one. Document keys order segment by segment, so:
 *  - `inicio` = the pedido's own key, which sorts before all of its descendants
 *    (and is not an `orderML` document, so the group query never returns it);
 *  - `fim` = `{pedidoPath}/orderMM/_`, whose third segment sorts after
 *    `orderML`, so every mirror of this pedido is below it, and every other
 *    pedido's key differs in the second segment and falls outside.
 * Both are even-segment document paths, which a collection-group cursor
 * requires. The caller still filters the result with {@link pedidoDoEspelho}:
 * an `orderML` nested deeper under the same pedido would be inside the range.
 */
export function faixaDosEspelhos(pedidoPath: string): { inicio: string; fim: string } {
  return { inicio: pedidoPath, fim: `${pedidoPath}/${COLECAO_APOS_ESPELHO}/_` };
}

/** One pedido and the mirrors the walk found for it. */
export interface GrupoDeEspelhos<E> {
  readonly pedidoPath: string;
  readonly espelhos: E[];
}

/**
 * Groups a key-ordered stream of mirrors by pedido, across page boundaries.
 *
 * A walk in document-key order visits a pedido's mirrors contiguously (they
 * share the `pedidos/{id}/orderML/` prefix, and nothing of another pedido sorts
 * between two of them), but a page can end in the middle of one pedido's set.
 * So a group is only COMPLETE when a different pedido shows up, and the last
 * one only at {@link AgrupadorPorPedido.encerrar} — closing a group at a page
 * boundary would decide a pack pedido from half of its mirrors.
 *
 * Mirrors the caller skips (not under a root pedido) are simply never added,
 * so they never close the pending group.
 */
export class AgrupadorPorPedido<E> {
  private pendente: { pedidoPath: string; espelhos: E[] } | null = null;

  /** Add a mirror; returns the PREVIOUS pedido's group when this one starts a new pedido. */
  adicionar(pedidoPath: string, espelho: E): GrupoDeEspelhos<E> | null {
    if (this.pendente?.pedidoPath === pedidoPath) {
      this.pendente.espelhos.push(espelho);
      return null;
    }
    const completo = this.pendente;
    this.pendente = { pedidoPath, espelhos: [espelho] };
    return completo;
  }

  /** The last pending group, once the walk is over (or `null`). */
  encerrar(): GrupoDeEspelhos<E> | null {
    const ultimo = this.pendente;
    this.pendente = null;
    return ultimo;
  }
}
