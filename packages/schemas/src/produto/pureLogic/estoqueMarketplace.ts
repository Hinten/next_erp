import type { ComponentesKit } from '../collection/embedded/kit';
import { kitEstoqueDisponivel } from './kitEstoque';

/** Lowest quantity that can be advertised on a marketplace. */
export const ESTOQUE_MIN = 0;

/**
 * Every tunable the quantity fold depends on, supplied by the CALLER.
 *
 * ⚠️ All three are REQUIRED, and that is the promotion's whole point (C-v). ML
 * read each of them from its own environment inside the arithmetic; Shopee
 * pins one of them and derives another per listing. An optional field with a
 * default here would put one channel's answer in the other channel's path —
 * silently, because both would still typecheck and both would still be green.
 */
export interface OpcoesDeQuantidade {
  /**
   * ADD the produto's own stock to a CONSTRAINED kit min. Ships OFF on every
   * channel today (component-min only, per Lucas). ⚠️ It applies only when the
   * min is non-null: an unconstrained kit already falls back to its own stock,
   * and adding it again would double the number.
   */
  readonly incluirEstoqueProprioDoKit: boolean;
  /**
   * Answer `null` — "do not publish a quantity for this produto at all" — for a
   * virtual kit.
   *
   * ⚠️ Channel-dependent, and NOT a preference. On Mercado Livre it is #1087's
   * escape hatch, shipping OFF (a virtual kit is an ordinary kit on that wire).
   * On Shopee it is PINNED `false`, because "no quantity" is inexpressible
   * there: `seller_stock` is required per model on `init_tier_variation` /
   * `add_model`, and a native Shopee kit is excluded earlier, by a different
   * field.
   */
  readonly pularKitVirtual: boolean;
  /**
   * Upper clamp of the published quantity. `Number.POSITIVE_INFINITY` means no
   * ceiling — use it, never `0`, when a channel has none or has not read one:
   * a `0` ceiling silently zeroes every listing it touches, and zero is a legal
   * quantity on every wire here, so nothing downstream would flag it.
   */
  readonly estoqueMax: number;
}

export interface QuantidadeParaEnvioArgs {
  ehKit: boolean;
  ehKitVirtual: boolean;
  componentesKit: ComponentesKit | null | undefined;
  /** The produto's own `disponivel` (quantidade − reservada) at the depósito. */
  ownDisponivel: number;
  /** Component produto id → its `disponivel` at the same depósito. */
  disponivelByProdutoId: Record<string, number | null | undefined>;
}

/**
 * The quantity to publish for one produto at one depósito. Kits wrap
 * `kitEstoqueDisponivel` (component-min, unrounded, missing component = 0 per
 * #238); a `null` min (no component constrains) falls back to the produto's own
 * stock. The opt-in own-stock hook ADDS `ownDisponivel` to a constrained kit
 * min. Result is floored, then clamped `ESTOQUE_MIN..o.estoqueMax`.
 *
 * PURE: no clock, no network, no environment read. Every tunable arrives in `o`.
 *
 * ⚠️ **A VIRTUAL kit takes the ordinary kit branch (#1087).** The old
 * `if (ehKitVirtual) return null` was Mercado Livre legacy parity resting on a
 * premise this repo had already refuted: it assumed the marketplace derives the
 * quantity from the components, which ML does only for its own Virtual Kits — a
 * User-Products feature this port never creates. So the listing kept advertising
 * its publish-time quantity for ever, and oversold.
 *
 * ⚠️ **The OR is load-bearing on its own**, independently of the `null`. Keying
 * the kit branch on `args.ehKit` alone while still sending virtual kits computes
 * no min at all and falls back to `ownDisponivel` — a WRONG number rather than a
 * refusal, and nothing reports it. Pinned by the near-miss test.
 *
 * `null` survives only as {@link OpcoesDeQuantidade.pularKitVirtual}'s answer,
 * meaning "do not push a stock update for this produto".
 */
export function quantidadeParaEnvioCore(
  args: QuantidadeParaEnvioArgs,
  o: OpcoesDeQuantidade,
): number | null {
  if (args.ehKitVirtual && o.pularKitVirtual) return null;

  let disponivel: number;
  if (args.ehKit || args.ehKitVirtual) {
    const kitMin = kitEstoqueDisponivel(args.componentesKit, args.disponivelByProdutoId);
    if (kitMin == null) {
      disponivel = args.ownDisponivel; // unconstrained kit → own stock stands alone
    } else {
      disponivel = kitMin + (o.incluirEstoqueProprioDoKit ? args.ownDisponivel : 0);
    }
  } else {
    disponivel = args.ownDisponivel;
  }

  return Math.min(Math.max(Math.floor(disponivel), ESTOQUE_MIN), o.estoqueMax);
}
