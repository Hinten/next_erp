/**
 * The CHANGE GUARD of one price send (added 2026-12-18, before the price valve first goes `on`):
 * a send that would LOWER what the store shows by MORE than a set percentage is refused, whatever
 * the task's `baixar` says. A price that is too low costs money on every sale until someone notices,
 * so a large drop needs a person to look first: they set it in the store's panel, or raise the bound
 * (`LOJA_INTEGRADA_PRECO_VARIACAO_MAX_PCT`, `configPrecoLi.ts`) for the send.
 *
 * A RISE of any size passes (decided by the owner, 2026-12-23; until then the bound held both
 * directions). So a target typed too HIGH is not caught here.
 *
 * Two leaves, each against the deciding read:
 *
 *  - `cheio`: the full price the send sets, against the store's full price;
 *  - `efetivo`: what the buyer pays after the send (the lower positive of the full price and the
 *    promotion, the shared `efetivoPrecoLi`), against what the buyer pays now. So a new or deeper
 *    promotion is judged too.
 *
 * A leaf is suspicious when `(atual − novo) × 100 > atual × limite`: exactly the bound passes. Each
 * leaf is judged alone, so a rise on one never hides a large drop on the other (a higher full price
 * beside a new deep promotion is refused on `efetivo`). No price can fall by 100 %, so a bound of
 * 100 or more refuses no drop.
 *
 * A store leaf with NO price (empty, or 0) gives nothing to compare with, and the leaf PASSES: a
 * product the store shows without a price takes its first one (decided by the owner, 2026-12-21:
 * going from no price to a price is a rise, and a send from a click is what the operator asked
 * for). An UNREADABLE store leaf, or a target with no positive price, is suspicious (`pct: null`)
 * — fail closed. Neither reaches here in practice: the plan answers `atual-ilegivel` first, and a
 * target with no price is held as `sem-preco` before any store call.
 *
 * Every value is integer centavos read through the shared fold (`valorPrecoLi`,
 * `efetivoPrecoLi`, `@delfrance/schemas`); the comparison is exact integer arithmetic (BigInt,
 * so no product can lose precision), and nothing is rounded. `pct`, for the log line only, is the
 * largest drop in whole percent, cut toward zero.
 *
 * PURE and TOTAL: no clock, no network, no Firestore, no environment; never throws.
 */
import {
  type EnvioPrecoLi,
  type ValorPrecoLi,
  efetivoPrecoLi,
  valorDosCentavosSnapshotLi,
  valorPrecoLi,
} from '@delfrance/schemas';

/** A price the guard judges: the full price, or what the buyer pays. */
export type FolhaVariacaoPrecoLi = 'cheio' | 'efetivo';

/** The guard's answer for one send (module header). */
export type VariacaoPrecoLi =
  | { readonly tipo: 'dentro' }
  | {
      readonly tipo: 'suspeita';
      /** The leaves past the bound, in the order `cheio`, `efetivo`. */
      readonly folhas: readonly FolhaVariacaoPrecoLi[];
      /**
       * The largest drop among those leaves, in whole percent cut toward zero; `null` when a
       * leaf could not be compared at all (an unreadable store value, a target with no price).
       */
      readonly pct: number | null;
    };

/** The positive centavos of a read value, or `null` (empty, zero or unreadable). */
function positivo(v: ValorPrecoLi): number | null {
  return typeof v !== 'string' && v.centavos > 0 ? v.centavos : null;
}

/** What the store holds for one leaf, as the guard compares it. */
type BaseDaLoja = number | 'sem-preco' | 'ilegivel';

/**
 * A store leaf: its positive centavos; `'sem-preco'` for empty or 0 (nothing to bound, the leaf
 * passes); `'ilegivel'` for a value that cannot be read (fail closed).
 */
function baseDaLoja(v: ValorPrecoLi): BaseDaLoja {
  if (v === 'ilegivel') return 'ilegivel';
  return positivo(v) ?? 'sem-preco';
}

/**
 * One leaf: `null` = no drop, a drop within the bound, or no store price to bound it; else the drop
 * in whole percent, `null` when the leaf cannot be compared at all.
 */
function cairDemais(
  novo: number | null,
  atual: BaseDaLoja,
  limitePct: number,
): { readonly pct: number | null } | null {
  if (novo === null || atual === 'ilegivel') return { pct: null };
  if (atual === 'sem-preco' || novo >= atual) return null;
  const queda = BigInt(atual - novo) * 100n;
  if (queda <= BigInt(atual) * BigInt(limitePct)) return null;
  return { pct: Number(queda / BigInt(atual)) };
}

/**
 * The guard (module header). `alvo` is the send's target in integer centavos; `atual` the
 * deciding read's RAW `preco_cheio` and `preco_promocional`; `limitePct` the bound, a positive
 * integer (`lerVariacaoMaxPrecoLi`).
 */
export function variacaoPrecoLi(a: {
  readonly alvo: EnvioPrecoLi;
  readonly atual: { readonly cheio: unknown; readonly promocional: unknown };
  readonly limitePct: number;
}): VariacaoPrecoLi {
  const { alvo, atual, limitePct } = a;
  const novoEfetivo = positivo(
    efetivoPrecoLi(
      valorDosCentavosSnapshotLi(alvo.cheioCentavos),
      alvo.promo === 'limpar' ? null : valorDosCentavosSnapshotLi(alvo.promo.centavos),
    ),
  );
  const pares: readonly [FolhaVariacaoPrecoLi, number | null, BaseDaLoja][] = [
    [
      'cheio',
      alvo.cheioCentavos > 0 ? alvo.cheioCentavos : null,
      baseDaLoja(valorPrecoLi(atual.cheio)),
    ],
    ['efetivo', novoEfetivo, baseDaLoja(efetivoPrecoLi(atual.cheio, atual.promocional))],
  ];

  const folhas: FolhaVariacaoPrecoLi[] = [];
  let pct: number | null = 0;
  for (const [folha, novo, velho] of pares) {
    const queda = cairDemais(novo, velho, limitePct);
    if (queda === null) continue;
    folhas.push(folha);
    pct = pct === null || queda.pct === null ? null : Math.max(pct, queda.pct);
  }
  return folhas.length === 0 ? { tipo: 'dentro' } : { tipo: 'suspeita', folhas, pct };
}
