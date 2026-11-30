/**
 * Pure transform for the `depositoOuterRef` encoding normalization.
 *
 * The repo's outerRef invariant is that **readers tolerate both forms** —
 * `documents/depositos/<id>` and the bare `depositos/<id>` — while every writer
 * in this codebase emits the first. That tolerance is deliberate and stays; this
 * pass only makes the STORED data match the standard, so the two-form
 * disjunction is carrying a legacy shape rather than an ongoing one.
 *
 * Three collections carry the field; this pass walks two of them:
 *
 * | collection | scope | field | walked |
 * |---|---|---|---|
 * | `estoques` | collection group | required (`outerRefSchema`) | yes |
 * | `integracao` | root collection | nullable — the conta's default depósito | yes |
 * | `historicoEstoque` | collection group | nullable, added by the v2 reshape | **no** |
 *
 * ⚠️ `historicoEstoque` is NOT walked, because no row of it can ever be
 * `normalizado` or `desconhecido`. The legacy Flutter model never stored the
 * field (its `HistoricoEstoque` carries only the balanço flag, the quantities,
 * motivo and timestamp), the v2 reshape (#933) writes it
 * only as `documents/depositos/<one segment>` — from the document PATH, or,
 * under a legacy auto-id estoque, from the parent estoque's ref after
 * validating it as exactly one depósito — and every in-repo writer emits the
 * canonical form. A walk of the whole stock ledger —
 * repeated by the runbook's report → apply → report sequence inside the freeze
 * window — could only ever count `ja-canonico` and `ausente`. The v2 half of
 * that argument is executable: `faixa.test.ts` runs `planHistoricoV2`'s
 * patches through {@link planDepositoOuterRef}.
 *
 * ---- ⚠️ Why this is worth a pass of its own.
 *
 * The Mercado Livre sweep filters estoques on this field and its ledger
 * aggregate GROUPS BY the raw value, so a single `(produto, depósito)` pair
 * stored under both encodings comes back as two groups — handled today by
 * accumulating rather than overwriting, but only because the data forces it.
 * More importantly the field is a **join key**: any consumer that compares it
 * with a single encoding silently misses the rows written in the other one.
 *
 * ---- What this transform will NOT do.
 *
 * A value matching neither accepted form is **reported, never guessed at** — the
 * same discipline the historicoEstoque v2 pass uses for an unrecoverable
 * balanço. Rewriting an unrecognized ref would turn an obvious data problem into
 * a plausible-looking wrong pointer, which is strictly worse.
 *
 * ---- Idempotent: a row already in canonical form is `ja-canonico` and is never
 * written, so a re-run after an interrupted pass touches only what is left. That
 * also makes the second pass the natural verification step — it must report zero
 * `normalizado`.
 */

/** The one form every writer in this repo emits. */
export const PREFIXO_CANONICO = 'documents/depositos/';
/** The bare form the outerRef invariant tolerates on READ. */
export const PREFIXO_BARE = 'depositos/';

/**
 * The ONE field {@link planDepositoOuterRef} reads, and therefore the whole
 * projection every walk fetches (`select(...CAMPOS_LIDOS)`). The decision takes
 * the raw field, so a walk needs nothing else — and a field this list drops
 * reads `undefined`, i.e. `ausente`, silently. `migrate.test.ts` applies the
 * projection in its fake and would see that verdict change.
 */
export const CAMPOS_LIDOS = ['depositoOuterRef'] as const;

/**
 * The smallest string that sorts after every string starting with `prefixo`:
 * the prefix with its last code unit bumped by one (`'depositos/'` →
 * `'depositos0'`, since `'0'` is U+0030, right after `'/'` U+002F). The
 * half-open range `[prefixo, limite)` is then EXACTLY `startsWith(prefixo)`.
 *
 * Exact under Firestore's string order (UTF-8 bytes) too, not only under JS's
 * (UTF-16 code units): the two orders agree on any comparison decided inside an
 * ASCII prefix, and the guard below keeps the bumped unit ASCII.
 */
export function limiteSuperiorDoPrefixo(prefixo: string): string {
  const ultimo = prefixo.charCodeAt(prefixo.length - 1);
  // NaN for '' — an empty prefix has no upper bound. The bumped unit must stay
  // printable ASCII (≤ '~'), so the last unit must be below it.
  if (!(ultimo >= 0x20 && ultimo < 0x7e)) {
    throw new RangeError(`limiteSuperiorDoPrefixo: prefixo fora do ASCII imprimível: ${prefixo}`);
  }
  return prefixo.slice(0, -1) + String.fromCharCode(ultimo + 1);
}

/**
 * Every value {@link planDepositoOuterRef} can turn into `normalizado` — the
 * ONLY verdict that writes — lies in `[de, ate)`, and every canonical value it
 * writes (`documents/…`) lies outside it, after `ate`. So the `--apply` /
 * dry-run pass pages `estoques` by this RANGE on the declared, permanent
 * COLLECTION_GROUP index `estoques (depositoOuterRef ASC, __name__ ASC)`
 * (its permanent reader is `apps/functions` `aplicarBalanco.ts`), and a
 * rewritten row leaves the range instead of being revisited.
 *
 * ⚠️ The range finds what WRITES, not what is `desconhecido`: a non-string, an
 * empty string, another collection's path or a compound canonical id all sit
 * outside it. Those only a full walk can count, which is what `--report-only`
 * still does.
 */
export const FAIXA_BARE = {
  de: PREFIXO_BARE,
  ate: limiteSuperiorDoPrefixo(PREFIXO_BARE),
} as const;

/** What the migration decided about one document's `depositoOuterRef`. */
export type DepositoRefVerdict =
  /** Already `documents/depositos/<id>` — nothing to write. */
  | { kind: 'ja-canonico' }
  /** No `depositoOuterRef` at all (legal on the two nullable collections). */
  | { kind: 'ausente' }
  /** Bare `depositos/<id>` — rewritten to the canonical form. */
  | { kind: 'normalizado'; de: string; para: string }
  /**
   * Present but matching neither accepted encoding — left UNTOUCHED and
   * reported. `motivo` names what was seen; the operator decides.
   */
  | { kind: 'desconhecido'; valor: unknown; motivo: string };

/**
 * A depósito id is **exactly one path segment** after the prefix: `depositos` is
 * a root collection, so `documents/depositos/<id>` has nothing below it.
 *
 * ⚠️ Both encodings are validated through this, and the symmetry is the point.
 * Accepting a nested tail on the canonical branch while rejecting it on the bare
 * one would report `documents/depositos/dep1/sub` as `ja-canonico` — "already
 * fine" — when it is a broken join key that no equality comparison will ever
 * match. Surfacing those is half of what this pass is for.
 */
function ehIdDeDeposito(id: string): boolean {
  return id !== '' && !id.includes('/');
}

/**
 * Classify one document's stored `depositoOuterRef`.
 *
 * Deliberately takes the raw field rather than the document, so the same
 * function serves every collection and the unit tests need no Firestore shape
 * at all.
 */
export function planDepositoOuterRef(valor: unknown): DepositoRefVerdict {
  if (valor === undefined || valor === null) return { kind: 'ausente' };

  if (typeof valor !== 'string') {
    return { kind: 'desconhecido', valor, motivo: `tipo ${typeof valor}, esperado string` };
  }
  if (valor === '') return { kind: 'desconhecido', valor, motivo: 'string vazia' };

  if (valor.startsWith(PREFIXO_CANONICO)) {
    const id = valor.slice(PREFIXO_CANONICO.length);
    if (!ehIdDeDeposito(id)) {
      return { kind: 'desconhecido', valor, motivo: 'forma canônica com id ausente ou composto' };
    }
    return { kind: 'ja-canonico' };
  }

  if (valor.startsWith(PREFIXO_BARE)) {
    const id = valor.slice(PREFIXO_BARE.length);
    if (!ehIdDeDeposito(id)) {
      return { kind: 'desconhecido', valor, motivo: 'forma bare com id ausente ou composto' };
    }
    return { kind: 'normalizado', de: valor, para: `${PREFIXO_CANONICO}${id}` };
  }

  return { kind: 'desconhecido', valor, motivo: 'não aponta para depositos/' };
}
