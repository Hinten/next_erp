import { ESTADO_FRETE, INTEGRACAO_FRETE, type EstadoFrete } from './shared/frete';

/* -------------------------------------------------------------------------- */
/*            The checkout's retirada phase: one rule, two callers             */
/* -------------------------------------------------------------------------- */

/**
 * Whether a pedido's freight moves on to `aguardandoRetirada` — the pickup hand-off the checkout's
 * second phase applies, and the state the Loja Integrada status write-back turns into "pronto para
 * retirada" (master plan steps 7 and 15).
 *
 * `true` exactly when the target the pedido is dispatched through is a pickup (`tipoAlvo ===
 * 'retiradaNaLoja'`) AND the freight estado is `checkFinalizado` — the estado the checkout's first
 * phase writes. From any other estado it stays put: a freight already moved forward (delivered, or
 * handled by a marketplace shipment) must never be dragged back to `aguardandoRetirada`, and a
 * pedido not checked out yet has nothing to hand off.
 *
 * Written as the ONE copy for two callers (#1369, master plan step 15): the checkout's phase 2 in
 * `apps/web`, inside its transaction, and the Loja Integrada label routing route, when it
 * re-points a pedido at a pickup target after its checkout. `apps/loja-integrada` cannot import `apps/web`, so the rule lives here or twice.
 *
 * Pure and total: both arguments are RAW values compared exactly (no trim, no case fold); anything
 * else answers `false`.
 *
 * ⚠️ A NEW file on purpose, outside `pedido/**` and `shared/frete.ts`: both sit on the NF-e live
 * lane's path list, so every push touching them would cost a SEFAZ homologação emission.
 */
export function avancaParaRetirada(estadoFrete: unknown, tipoAlvo: unknown): boolean {
  return (
    tipoAlvo === INTEGRACAO_FRETE.retiradaNaLoja && estadoFrete === ESTADO_FRETE.checkFinalizado
  );
}

/* -------------------------------------------------------------------------- */
/*              Checkout done: one set, the dashboard and the label            */
/* -------------------------------------------------------------------------- */

/**
 * The freight estados that say the pedido's checkout was SAVED: `checkFinalizado`, which the
 * checkout's first phase writes, and `aguardandoRetirada`, which only its second phase writes, from
 * `checkFinalizado` ({@link avancaParaRetirada}).
 *
 * The invariant that makes this set mean something: **no label write moves a pedido out of it back
 * to `aguardandoPostagem`.** A label bought AFTER the checkout leaves the estado where it is, and
 * only a carrier event moves it forward (`postado`, …). Shopee and Amazon get that from their
 * forward-only ladders. Melhor Envio has no ladder: it takes it from this set
 * (`resolverEstadoFinalCompraEtiqueta`, `apps/melhor-envio`). Without it, every Loja Integrada
 * order whose label was bought after its checkout went back to `aguardandoPostagem` and counted as
 * pending again.
 *
 * Two callers, so one copy: the `/inicio` dispatch counters (`despachados`, `shared/inicio.ts`)
 * and that Melhor Envio guard. If one changed without the other, a checked-out order would quietly
 * fall back into "Faltam".
 *
 * ⚠️ `aguardandoPostagem` is deliberately NOT here: a label bought BEFORE the checkout sits there
 * too, so it says nothing about the checkout.
 */
export const ESTADOS_FRETE_CHECKOUT_CONCLUIDO: ReadonlySet<EstadoFrete> = new Set<EstadoFrete>([
  ESTADO_FRETE.checkFinalizado,
  ESTADO_FRETE.aguardandoRetirada,
]);

/**
 * Whether a RAW freight estado is in {@link ESTADOS_FRETE_CHECKOUT_CONCLUIDO}. Pure and total:
 * compared exactly (no trim, no case fold), anything else answers `false`.
 */
export function freteComCheckoutConcluido(estadoFrete: unknown): estadoFrete is EstadoFrete {
  return (ESTADOS_FRETE_CHECKOUT_CONCLUIDO as ReadonlySet<unknown>).has(estadoFrete);
}
