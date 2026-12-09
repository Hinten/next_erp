/**
 * Pure transform for the telefone → E.164 backfill. No Firestore here — see
 * `migrate.ts` for the IO and `tools/migrations/telefone-e164.README.md` for
 * the runbook.
 *
 * Target wire format: digits-only E.164 without the leading `+`
 * (`5511999998888`), the format `@delfrance/core/phone` documents and every
 * lookup in the repo expects. The legacy app wrote raw 10/11-digit BR numbers,
 * so the corpus this pass walks is mixed — that mix is the whole reason the
 * pass exists, and `telefoneQueryShapes` searches both shapes until it has run.
 */

import {
  isValidTelefone,
  normalizeTelefone,
  normalizeTelefoneInternacional,
} from '@delfrance/core/phone';
import { TIPO_CLIENTE } from '@delfrance/schemas';

/**
 * Why a stored value was left alone.
 *
 * Every skip EXCEPT `empty` is written to the `out/` log with its reason.
 * `empty` is deliberately not logged: the migration scans collection groups,
 * where the overwhelming majority of documents carry no phone field at all, so
 * logging those would bury the handful of rows that actually want a human.
 * The summary counts still include them.
 */
export const SKIP_REASON = {
  /** Null, absent, empty, or not a string. Nothing to normalize. */
  empty: 'empty',
  /** Contains `*` — a provider-redacted value. Normalizing would invent digits. */
  masked: 'masked',
  /** `normalizeTelefone` is a no-op: the value is already canonical. */
  alreadyNormalized: 'already-normalized',
  /**
   * Fails `isValidTelefone` after normalization. Writing it would store a value
   * `clienteSchema.telefone`'s refine rejects, so the record would become
   * unsavable from the web form — strictly worse than leaving it alone.
   */
  invalid: 'invalid',
  /**
   * A `+`-prefixed foreign number of 10/11 digits (`+1 415 555 2671`) on a
   * target with NO field that could carry the international context —
   * everything but `clientes`. Normalizing it strips the `+`, and the result
   * (`14155552671`) is byte-for-byte a raw legacy BR number, so the next pass
   * (or any later normalize-on-write) would prefix it with `55`. Left alone
   * with its `+`, logged, for an operator to review by hand.
   */
  ambiguousInternational: 'ambiguous-international',
  /**
   * A bare 10/11-digit value whose numbering no Brazilian phone can have, so
   * prefixing it with `55` would invent a number. The legacy corpus carries
   * such rows: values that already began with the country code and were then
   * cut to 10/11 digits (`55169811084`). Read as DDD `55` + local `169811084`,
   * the old plan wrote `5555169811084`, which passes `isValidTelefone` and is
   * then `already-normalized` forever, so the damage would never surface
   * again. Logged for a human, like `invalid`. See {@link ehNumeracaoBrPlausivel}.
   */
  numeracaoBrInvalida: 'numeracao-br-invalida',
} as const satisfies Record<string, string>;

export type SkipReason = (typeof SKIP_REASON)[keyof typeof SKIP_REASON];

/**
 * Whether a raw 10/11-digit value (digits only, no country code) can be a
 * Brazilian number: a 2-digit DDD with both digits 1–9, then
 *
 *  - 9 local digits starting with `9` (a mobile), or
 *  - 8 local digits starting with 2–9 (a landline, or a pre-2016 8-digit mobile
 *    such as `3186664267`).
 *
 * Deliberately loose on the DDD: it does not check the list of assigned area
 * codes, only the shape. The point is to reject what cannot be a phone at all,
 * not to validate one. Genuine DDD-55 numbers (Rio Grande do Sul) pass:
 * `55982914919` and `5539114078` are real shapes.
 *
 * Lives here, not in `normalizeTelefone`, on purpose: the shared normalizer is
 * on the live write path, and tightening it there needs its own review.
 */
export function ehNumeracaoBrPlausivel(digitos: string): boolean {
  return /^[1-9]{2}(?:9\d{8}|[2-9]\d{7})$/.test(digitos);
}

export type TelefonePlan =
  | { readonly action: 'change'; readonly from: string; readonly to: string }
  | { readonly action: 'skip'; readonly reason: SkipReason; readonly value: unknown };

/**
 * Decide what to do with one stored telefone value.
 *
 * **Idempotent by construction**: a value that is already canonical takes the
 * `already-normalized` branch, so re-running the migration is free. That
 * matters because the legacy app keeps writing the raw shape into the source
 * project until the cutover switches it off — a single early run does not
 * converge the collection; the authoritative run is the one inside the window.
 */
export function planTelefone(
  stored: unknown,
  options: { internacional?: boolean } = {},
): TelefonePlan {
  if (typeof stored !== 'string') {
    return { action: 'skip', reason: SKIP_REASON.empty, value: stored };
  }
  const value = stored.trim();
  if (value === '') {
    return { action: 'skip', reason: SKIP_REASON.empty, value: stored };
  }
  if (value.includes('*')) {
    return { action: 'skip', reason: SKIP_REASON.masked, value: stored };
  }
  // Only where `normalizeTelefone` would prefix `55`: the BR path, no `+`, and
  // 10/11 digits. An international or `+` value keeps its own country code.
  if (!options.internacional && !value.startsWith('+')) {
    const digitos = value.replace(/\D/g, '');
    if ((digitos.length === 10 || digitos.length === 11) && !ehNumeracaoBrPlausivel(digitos)) {
      return { action: 'skip', reason: SKIP_REASON.numeracaoBrInvalida, value: stored };
    }
  }

  const normalized = options.internacional
    ? normalizeTelefoneInternacional(value)
    : normalizeTelefone(value);
  if (normalized === null || !isValidTelefone(normalized)) {
    return { action: 'skip', reason: SKIP_REASON.invalid, value: stored };
  }
  if (normalized === stored) {
    return { action: 'skip', reason: SKIP_REASON.alreadyNormalized, value: stored };
  }
  return { action: 'change', from: stored, to: normalized };
}

/** The `--target` names; `migrate.ts` maps each one to its collection group and field. */
export type TelefoneAlvo = 'clientes' | 'endereco' | 'filial' | 'intFrete' | 'cheque';

/**
 * The document fields, BESIDES the phone itself, that {@link planTelefoneParaAlvo}
 * reads for each target. `migrate.ts` projects every page onto
 * `[phone field, ...CAMPOS_DE_CONTEXTO[alvo]]`, so a field read here but missing
 * from this table would arrive `undefined` and silently change the verdict —
 * for `clientes`, a foreign number would be prefixed with `55`.
 * `migrate.test.ts` pins the projection against the full document.
 */
export const CAMPOS_DE_CONTEXTO = {
  clientes: ['tipo', 'telefoneGerenciado'],
  endereco: [],
  filial: [],
  intFrete: [],
  cheque: [],
} as const satisfies Record<TelefoneAlvo, readonly string[]>;

/** What one document gets: the plan, plus any extra fields a change writes. */
export type TelefonePlanoAlvo =
  | {
      readonly action: 'change';
      readonly from: string;
      readonly to: string;
      /** Written in the SAME guarded update as the phone. */
      readonly extra: Readonly<Record<string, unknown>>;
    }
  | { readonly action: 'skip'; readonly reason: SkipReason; readonly value: unknown };

/** `+` followed by a number whose digits alone look like a raw 10/11-digit BR phone. */
function ehInternacionalAmbiguo(stored: string): boolean {
  if (!stored.trimStart().startsWith('+') || stored.includes('*')) return false;
  const digitos = stored.replace(/\D/g, '').length;
  return digitos === 10 || digitos === 11;
}

/**
 * Decide one document's telefone for a given target. `data` is the (possibly
 * projected) document, `stored` the phone read out of it.
 *
 *  - `clientes` can carry the international context, so it keeps the #1084
 *    rule: an explicit `+`, `tipo == Estrangeiro` or `telefoneGerenciado ==
 *    true` selects the international normalizer, and a change made under it
 *    also writes `telefoneGerenciado: true` — the marker a second pass reads
 *    once the `+` is gone.
 *  - every other target has no such field. A `+`-prefixed 10/11-digit number
 *    there is skipped as `ambiguous-international` and keeps its `+`: removing
 *    it would leave a value indistinguishable from a raw BR number, which the
 *    next pass rewrites to `55…`. Everything else follows the BR assumption of
 *    {@link planTelefone}, including a `+` number of 12+ digits
 *    (`+44 20 7946 0958` → `442079460958`, already a fixed point).
 *
 * **Fixed point** for every target: applying a `change` (phone + `extra`) and
 * planning the result again is never another `change` — `transform.test.ts`
 * checks it over the corpus shapes.
 */
export function planTelefoneParaAlvo(
  alvo: TelefoneAlvo,
  data: Readonly<Record<string, unknown>>,
  stored: unknown,
): TelefonePlanoAlvo {
  if (alvo === 'clientes') {
    const explicitInternational = typeof stored === 'string' && stored.trimStart().startsWith('+');
    const internacional =
      data.tipo === TIPO_CLIENTE.estrangeiro ||
      data.telefoneGerenciado === true ||
      explicitInternational;
    const plan = planTelefone(stored, { internacional });
    if (plan.action === 'skip') return plan;
    return { ...plan, extra: internacional ? { telefoneGerenciado: true } : {} };
  }
  if (typeof stored === 'string' && ehInternacionalAmbiguo(stored)) {
    return { action: 'skip', reason: SKIP_REASON.ambiguousInternational, value: stored };
  }
  const plan = planTelefone(stored, { internacional: false });
  if (plan.action === 'skip') return plan;
  return { ...plan, extra: {} };
}

/**
 * Read a possibly-nested field (`sede.telefone`) out of a document. Returns
 * `undefined` for any missing or non-object segment rather than throwing —
 * these documents predate the schema and are read raw.
 */
export function readNested(data: Record<string, unknown>, path: readonly string[]): unknown {
  let current: unknown = data;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * The dotted-path update for one changed field.
 *
 * A DOTTED key, never a nested object: `update()` REPLACES a nested map, so
 * `{ sede: { telefone } }` would wipe every sibling field of `sede`, while
 * `{ 'sede.telefone': … }` touches exactly the one leaf.
 */
export function buildUpdate(path: readonly string[], to: string): Record<string, unknown> {
  return { [path.join('.')]: to };
}
