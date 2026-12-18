/**
 * The CHANGE GUARD of one price send (added 2026-12-18, before the price valve first goes `on`):
 * a send that would move what the store shows by MORE than a set percentage is refused, whatever
 * the task's `baixar` says. A wrong price costs money on every sale until someone notices, so a
 * large move — up or down — needs a person to look first: they set it in the store's panel, or
 * raise the bound (`LOJA_INTEGRADA_PRECO_VARIACAO_MAX_PCT`, `configPrecoLi.ts`) for the send.
 *
 * Two leaves, each against the deciding read:
 *
 *  - `cheio`: the full price the send sets, against the store's full price;
 *  - `efetivo`: what the buyer pays after the send (the lower positive of the full price and the
 *    promotion, the shared `efetivoPrecoLi`), against what the buyer pays now. So a new or deeper
 *    promotion, and a promotion cleared (the buyer price rises), are judged too.
 *
 * A leaf is suspicious when `|novo − atual| × 100 > atual × limite`: exactly the bound passes.
 * A store leaf with no positive price (empty, 0, or unreadable) gives the guard nothing to compare
 * with, so the leaf is suspicious too (`pct: null`) — fail CLOSED. An unreadable store price never
 * reaches here in practice: the plan answers `atual-ilegivel` first.
 *
 * Every value is integer centavos read through the shared fold (`valorPrecoLi`,
 * `efetivoPrecoLi`, `@delfrance/schemas`); the comparison is exact integer arithmetic (BigInt,
 * so no product can lose precision), and nothing is rounded. `pct`, for the log line only, is the
 * largest move in whole percent, cut toward zero.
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
       * The largest move among those leaves, in whole percent cut toward zero; `null` when a
       * leaf had no store price to compare with.
       */
      readonly pct: number | null;
    };

/** The positive centavos of a read value, or `null` (empty, zero or unreadable). */
function positivo(v: ValorPrecoLi): number | null {
  return typeof v !== 'string' && v.centavos > 0 ? v.centavos : null;
}

/** One leaf: `null` = within the bound; else the move in whole percent, `null` with no base. */
function moverDemais(
  novo: number | null,
  atual: number | null,
  limitePct: number,
): { readonly pct: number | null } | null {
  if (novo === null || atual === null) return { pct: null };
  const distancia = BigInt(Math.abs(novo - atual)) * 100n;
  if (distancia <= BigInt(atual) * BigInt(limitePct)) return null;
  return { pct: Number(distancia / BigInt(atual)) };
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
  const pares: readonly [FolhaVariacaoPrecoLi, number | null, number | null][] = [
    [
      'cheio',
      alvo.cheioCentavos > 0 ? alvo.cheioCentavos : null,
      positivo(valorPrecoLi(atual.cheio)),
    ],
    ['efetivo', novoEfetivo, positivo(efetivoPrecoLi(atual.cheio, atual.promocional))],
  ];

  const folhas: FolhaVariacaoPrecoLi[] = [];
  let pct: number | null = 0;
  for (const [folha, novo, velho] of pares) {
    const movido = moverDemais(novo, velho, limitePct);
    if (movido === null) continue;
    folhas.push(folha);
    pct = pct === null || movido.pct === null ? null : Math.max(pct, movido.pct);
  }
  return folhas.length === 0 ? { tipo: 'dentro' } : { tipo: 'suspeita', folhas, pct };
}
