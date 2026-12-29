/**
 * The price sync's ONE setting read from the environment an entry point passes in (master plan
 * step 13, PR 13-d): how a price send spells the promotion's CLEAR on the wire, the forma of
 * `formaPromoLimpaLiSchema` (`@delfrance/schemas`) — `nulo` (JSON `null`, the default), `zero`
 * (JSON `0`) or `igual-cheio` (the full price itself).
 *
 * A LEAF: it imports `@delfrance/schemas` and one type, so the reconcile's price arm (PR 13-f1)
 * reads the same value — what counts as a landed clear must be what a send sent — without
 * pulling the send run's module, and with it the write context, into its closure.
 *
 * ⚠️ `igual-cheio` is a window-only fallback a PERSON chooses, tried only if the first canary write
 * refuses both other formas. It is never the default, and nothing here ever picks it.
 *
 * The values are spelled like the schema enum, never as a JS literal: `null` or `0` in an
 * environment file reads to a person as "unset" or "false", so neither is accepted.
 *
 * Pure: no clock, no network, no Firestore; the environment is a parameter (`estrutura.test.ts`).
 * Nothing is trimmed or case-folded, as with the valves (`core/valvulas.ts`) and the stock cap
 * (`estoque/configEstoqueLi.ts`).
 */
import {
  FORMA_PROMO_LIMPA_PADRAO_LI,
  type FormaPromoLimpaLi,
  formaPromoLimpaLiSchema,
} from '@delfrance/schemas';

import type { AmbienteLi } from '../core/valvulas';

/** The variable that names the clear's forma (module header). */
export const FORMA_PROMO_LIMPA_ENV_LI = 'LOJA_INTEGRADA_PRECO_PROMO_LIMPO';

/**
 * The clear's forma, as a send run applies it: unset or EXACTLY blank (`''`, nothing trimmed) ⇒
 * {@link FORMA_PROMO_LIMPA_PADRAO_LI} (`nulo`); an EXACT member of `formaPromoLimpaLiSchema` ⇒
 * itself; anything else (`' nulo'`, `'NULO'`, `'null'`, `'0'`, `'igual_cheio'`) ⇒ `null`, and
 * the run REFUSES — the stock cap's rule: a setting nobody can read is never guessed.
 */
export function lerFormaPromoLimpaLi(ambiente: AmbienteLi): FormaPromoLimpaLi | null {
  const valor = ambiente[FORMA_PROMO_LIMPA_ENV_LI];
  if (valor === undefined || valor === '') return FORMA_PROMO_LIMPA_PADRAO_LI;
  const lida = formaPromoLimpaLiSchema.safeParse(valor);
  return lida.success ? lida.data : null;
}

/**
 * The variable that bounds how far ONE send may LOWER a price the store shows, in whole percent
 * (the change guard, `variacaoPrecoLi.ts`). Read by the send run only: the nightly sends nothing,
 * and an "Atualizar preços" send is a send run like any other.
 */
export const VARIACAO_MAX_PCT_ENV_LI = 'LOJA_INTEGRADA_PRECO_VARIACAO_MAX_PCT';

/**
 * The bound when the variable is unset or blank: a send that lowers the full price or the price
 * the buyer pays by MORE than 30 % of what the store shows is refused. Exactly 30 % passes, and so
 * does a rise of any size.
 */
export const VARIACAO_MAX_PCT_PADRAO_LI = 30;

/** 1 to 999, in canonical decimal: no sign, no leading zero, no space, no fraction. */
const VARIACAO_MAX_PCT_REGEX = /^[1-9]\d{0,2}$/;

/**
 * The change guard's bound, in whole percent, as a send run applies it: unset or EXACTLY blank ⇒
 * {@link VARIACAO_MAX_PCT_PADRAO_LI}; an integer from 1 to 999 in canonical decimal ⇒ itself;
 * anything else (`'0'`, `'030'`, `' 30'`, `'30%'`, `'30.5'`, `'-30'`, `'1000'`, `'off'`) ⇒
 * `null`, and the run REFUSES, as for the clear's forma: a bound nobody can read is never
 * guessed. ⚠️ No price can fall by 100 %, so from 100 up the guard refuses no drop.
 */
export function lerVariacaoMaxPrecoLi(ambiente: AmbienteLi): number | null {
  const valor = ambiente[VARIACAO_MAX_PCT_ENV_LI];
  if (valor === undefined || valor === '') return VARIACAO_MAX_PCT_PADRAO_LI;
  return VARIACAO_MAX_PCT_REGEX.test(valor) ? Number(valor) : null;
}
