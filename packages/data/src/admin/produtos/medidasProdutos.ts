/**
 * The server twin of the pedido Frete tab's produto read (`loadMedidasDoPedido` in `apps/web`):
 * the weight and box of every produto behind a pedido's items, for `pesoPedido` +
 * `estimarDimensoes` + `volumePadrao` (`@delfrance/schemas`). The Loja Integrada order importer
 * builds an imported order's default Volume from it, so a server-built Volume and a Frete-tab one
 * agree for the same items.
 *
 * ## A kit line weighs as its components (#2358)
 *
 * A kit's stored `pesoBrutoKg`/`pesoLiquidoKg`/`alturaCm`/`larguraCm`/`profundidadeCm` are a legacy
 * copy nothing may read. The reads are the shared Admin loader's (`CarregadorDimensoes`, `./dimensoes`):
 * the lines' produtos → their components → the parents either rule consults → sub-kits, each wave
 * one masked `getAll` by id (no query, no index, no scan; one billed read per document, nothing for
 * an empty list). The pedido view over that map — kit entries COMPUTED with `paiId: null`, non-kit
 * entries stored with their `paiId`, refused kits and boxless kits named — is the pure
 * `medidasEfetivasDoPedido` (`@delfrance/schemas`), so the rule lives once.
 *
 * ## Failure
 *
 * A read failure propagates. A missing produto reads `null` (`pesoPedido`'s 1 kg-per-unit fallback,
 * a kit component's 0.3/0.25 kg one), and only a read that SUCCEEDED may say so — a transient
 * failure must never quietly become that fallback and be persisted in a Volume. A kit whose weight
 * cannot be computed is not a failure here: it is reported in `recusas`, and the caller must not
 * build a Volume over it.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  idsDosProdutosParaMedidas,
  medidasEfetivasDoPedido,
  type MedidasEfetivasDoPedido,
} from '@delfrance/schemas';

import { CarregadorDimensoes } from './dimensoes';

/**
 * What a pedido's default Volume needs for the produtos named by `produtoUids` (bare ids or legacy
 * full paths, `null` and repeats welcome) — see the module doc. One loader per call, dropped with
 * it: never cached, because a component's pre-edit weight would be persisted.
 */
export async function lerMedidasDoPedidoAdmin(
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
): Promise<MedidasEfetivasDoPedido> {
  const raizes = idsDosProdutosParaMedidas(produtoUids);
  const carregador = new CarregadorDimensoes(db);
  await carregador.carregar(raizes);
  return medidasEfetivasDoPedido(raizes, carregador.mapa());
}
