/**
 * The price VALVE of the Mercado Livre channel — the three env switches that
 * decide whether a price may reach ML at all, and how far a single write may
 * LOWER it. Read on BOTH surfaces that send prices:
 *
 *  - the account-wide job (`precoSync.ts`, the `processMercadoLivrePriceSync`
 *    Cloud Function → the functions codebase env), and
 *  - the manual push (`precoManual.ts`, the `enviar-precos` route → the App
 *    Hosting backend env), whose start route `atualizar-precos` also lives on
 *    App Hosting.
 *
 * ⚠️ So every variable here is set on BOTH surfaces, alike. A backend at `on`
 * with functions at `off` answers 202 to "Atualizar preços" and the job then
 * fails on its first dispatch; the reverse refuses the click with a 503.
 *
 * Why it exists (2026-12-18): the price stack shipped with NO valve. The two
 * buttons were live from the cutover on, a click wrote every listing of the
 * conta at once, and nothing bounded a write but the opt-in decrease guard. A
 * wrong price costs money on every sale, so switching prices on now goes
 * `off` → `dry-run` → `on` with a canary list → `on` with `*`, like the other
 * channels' price valves (`LOJA_INTEGRADA_MODO_PRECO`, `AMAZON_MODO_PRECO`).
 *
 * `MERCADO_LIVRE_MODO_PRECO`:
 *  - `off` — unset, blank, or anything that is not exactly one of the two
 *    values below (a typo warns once per read): both routes answer 503
 *    `ML_PRECO_DESLIGADO` before any read, and a running job fails on its next
 *    dispatch. Nothing reaches ML.
 *  - `dry-run` — the whole decision runs (fresh `GET /items`, skip-if-equal,
 *    status gate, decrease guard, the max-decrease guard), then the would-be
 *    write is recorded as `SIMULADO` instead of sent. Reads ML, writes nothing
 *    to ML and nothing to the link docs. The canary list is ignored: a dry run
 *    is a census of the whole conta.
 *  - `on` — writes, but only to the drafts the canary list admits; the others
 *    skip `FORA_DO_CANARIO` BEFORE the GET, so an accidental account-wide click
 *    during the canary costs no ML call per foreign listing.
 *
 * `MERCADO_LIVRE_CANARIO_PRECO`: unset or blank = nothing; exactly `*` = every
 * draft; otherwise a comma-separated list where each entry is an ML item id
 * (`MLB…`, the listing OR a User-Products member) or an ERP produto id (the
 * family anchor, or a variation child) — whichever the operator has at hand.
 *
 * `MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT`: the largest DECREASE, in percent of the
 * listing's CURRENT ML price, that one write may make (default
 * {@link VARIACAO_MAX_PCT_PADRAO}). A larger one is refused `VARIACAO_SUSPEITA`
 * and nothing is sent — a mistyped tabela entry (49,90 → 4,99) is the failure it
 * exists for. To send a genuine big decrease, raise it for that run and lower it
 * back. There is deliberately no "off" value: a positive integer replaces the
 * default, anything else keeps it.
 *
 * ⚠️ A RISE has no limit (Lucas, 2026-12-23): 49,90 → 499,00 is sent. Until then
 * the bound applied to both directions, and the name still says "variação"
 * because the env var, the `VARIACAO_SUSPEITA` code and the `variacaoMaxPct` log
 * field are deployed and stored.
 *
 * Read lazily (call time, never module load) through `envInt`, like every other
 * tunable of this app, so a test can flip it per case.
 */
// The SUBPATH, never the package root (see `precoDraftSend.ts`).
import { logger } from 'firebase-functions/logger';
import { centavosDeReais } from '@delfrance/core/money';
import { envInt } from '../estoque/bulkEstoquePlan';

export const MODO_PRECO_ENV = 'MERCADO_LIVRE_MODO_PRECO';
export const CANARIO_PRECO_ENV = 'MERCADO_LIVRE_CANARIO_PRECO';
export const VARIACAO_MAX_PCT_ENV = 'MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT';

/** The default max-decrease bound, in percent — see the module doc. */
export const VARIACAO_MAX_PCT_PADRAO = 30;

export const MODO_PRECO = {
  off: 'off',
  dryRun: 'dry-run',
  on: 'on',
} as const;
export type ModoPreco = (typeof MODO_PRECO)[keyof typeof MODO_PRECO];

/** `todos` = `*`; otherwise exactly the ids listed (possibly none). */
export type CanarioPreco = { todos: true } | { todos: false; ids: ReadonlySet<string> };

export interface ValvulaPreco {
  modo: ModoPreco;
  canario: CanarioPreco;
  /** Max DECREASE per write, in percent of the current ML price. Always ≥ 1. */
  variacaoMaxPct: number;
}

/** The mode: only the two exact values open the valve; everything else is `off`. */
export function modoPreco(): ModoPreco {
  const raw = process.env[MODO_PRECO_ENV];
  if (raw === MODO_PRECO.on) return MODO_PRECO.on;
  if (raw === MODO_PRECO.dryRun) return MODO_PRECO.dryRun;
  if (raw != null && raw.trim() !== '') {
    // The structured logger, never `console.warn(msg, obj)`: Cloud Run files
    // each line of an inspected object as its own textPayload entry, so the
    // object form arrives split and unfilterable. `logger` writes ONE JSON line.
    logger.warn('[mercado-livre] preco: valor desconhecido na válvula — tratado como off', {
      variavel: MODO_PRECO_ENV,
      valor: raw,
    });
  }
  return MODO_PRECO.off;
}

/** The canary list — see the module doc for the accepted forms. */
export function canarioPreco(): CanarioPreco {
  const raw = (process.env[CANARIO_PRECO_ENV] ?? '').trim();
  if (raw === '*') return { todos: true };
  const ids = new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== ''),
  );
  return { todos: false, ids };
}

/** The max-decrease bound — a positive integer replaces the default. */
export function variacaoMaxPct(): number {
  const n = envInt(VARIACAO_MAX_PCT_ENV, VARIACAO_MAX_PCT_PADRAO);
  return n >= 1 ? n : VARIACAO_MAX_PCT_PADRAO;
}

/** All three, read together — one read per dispatch / request. */
export function lerValvulaPreco(): ValvulaPreco {
  return { modo: modoPreco(), canario: canarioPreco(), variacaoMaxPct: variacaoMaxPct() };
}

/**
 * Does the canary admit this draft? Matches the draft's ML item id, its family
 * anchor's produto id, or its variation child's produto id.
 */
export function canarioAdmite(
  canario: CanarioPreco,
  draft: { itemId: string; produtoId: string; variacaoProdutoId: string | null },
): boolean {
  if (canario.todos) return true;
  return (
    canario.ids.has(draft.itemId) ||
    canario.ids.has(draft.produtoId) ||
    (draft.variacaoProdutoId != null && canario.ids.has(draft.variacaoProdutoId))
  );
}

/**
 * The signed move from `atual` to `alvo`, in percent of `atual`, to one decimal
 * — for the decision log and the guard's message. Not money: a ratio.
 */
export function variacaoPct(atual: number, alvo: number): number {
  return Math.round(((alvo - atual) / atual) * 1000) / 10;
}

/**
 * The max-decrease guard: refuses a write that would lower ANY current price by
 * more than `maxPct`. A rise of any size passes.
 *
 * `referencias` are the listing's current positive prices — the item's, plus
 * every fresh legacy variation's, since a uniform `variations[]` body moves all
 * of them to `alvo` at once. The HIGHEST one decides: it always takes the deepest
 * drop, so a big rise on a cheaper variation can neither hide that drop nor be
 * mistaken for it. `pior` is that price's signed move (positive when every price
 * rises).
 *
 * Refused as well, because neither can be judged as a rise or a drop:
 *  - an empty list — ML reported no usable price at all;
 *  - a target that is not a positive, finite price. The planner never builds one
 *    (`precoDaTabela`); this is the backstop, now that a rise has no upper bound.
 */
export function avaliarVariacao(
  referencias: readonly number[],
  alvo: number,
  maxPct: number,
):
  | { ok: true; pior: number | null }
  | { ok: false; code: 'VARIACAO_SUSPEITA' | 'PRECO_ATUAL_DESCONHECIDO'; pior: number | null } {
  const validas = referencias.filter((p) => Number.isFinite(p) && p > 0);
  if (validas.length === 0) return { ok: false, code: 'PRECO_ATUAL_DESCONHECIDO', pior: null };
  if (!Number.isFinite(alvo) || centavosDeReais(alvo) <= 0) {
    return { ok: false, code: 'VARIACAO_SUSPEITA', pior: null };
  }
  const maior = Math.max(...validas);
  const pior = variacaoPct(maior, alvo);
  // Never compare the ROUNDED percent: 30.04 % would pass a 30 % bound. And
  // compare in whole centavos: in floats, 1,00 → 0,70 is a drop of
  // 30.000000000000004 %, which would refuse a drop exactly at the bound.
  const maiorCentavos = centavosDeReais(maior);
  const quedaCentavos = maiorCentavos - centavosDeReais(alvo);
  return quedaCentavos * 100 > maxPct * maiorCentavos
    ? { ok: false, code: 'VARIACAO_SUSPEITA', pior }
    : { ok: true, pior };
}
