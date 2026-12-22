import {
  DIMENSOES_PADRAO,
  normalizeProdutoId,
  pesoPedido,
  volumePadrao,
  type DimensoesCm,
  type EstimativaDimensoes,
  type PesoPedidoItem,
  type ProdutoMedidas,
} from '@delfrance/schemas';
import type { VolumeFormState } from '../../types';

/**
 * The Frete tab's one local import surface for the pedido weight and the default
 * Volume. Both halves now live in `@delfrance/schemas`: the box/bag estimator and
 * its value types (`produto/pureLogic/dimensoes`, shared with the on-demand kit
 * computation `dimensoesDoKit`, #1152/#2358), and `pesoPedido` + `volumePadrao`
 * (`produto/pureLogic/volumePadrao`, so the Loja Integrada order importer builds
 * the SAME Volume this tab builds). Only the seed decision and the line label
 * below are the tab's own.
 *
 * ⚠️ A kit line is NOT expanded here: its weight and box arrive already COMPUTED
 * from its components in the map (`loadMedidasDoPedido`, #2358), never the kit's
 * stored copy, so `pesoPedido` and `estimarDimensoes` treat it as one item.
 */
export {
  DIMENSOES_PADRAO,
  normalizeProdutoId,
  pesoPedido,
  volumePadrao,
  type DimensoesCm,
  type EstimativaDimensoes,
  type PesoPedidoItem,
  type ProdutoMedidas,
};

/**
 * Whether the Frete tab should seed a default Volume right now — pure, so the
 * decision is testable without mounting the form.
 *
 * The caller only invokes this from a real `temFrete` false→true transition in
 * `onModalidadeChange` (a user gesture), so there is deliberately no
 * "activation latch" parameter here: the earlier mount-effect version needed
 * one and it was the source of both suppressed review findings on #1093 (a
 * latch that was never cleared re-seeded a volume the operator had deleted,
 * and a latch held in a `useRef` was lost whenever the tab unmounted — the
 * pedido form's Tabs use `keepMounted={false}`).
 *
 * - `marketplaceOwned` — a marketplace-imported freteInicial is owned entirely
 *   by the order importer (`MarketplaceReadOnly` renders no editor at all);
 *   never inject a locally-fabricated Volume into it.
 * - a non-empty `volumes` is left strictly alone.
 */
export function shouldSeedVolume(input: {
  marketplaceOwned: boolean;
  volumes: readonly VolumeFormState[] | null | undefined;
}): boolean {
  if (input.marketplaceOwned) return false;
  return !input.volumes || input.volumes.length === 0;
}

/**
 * How the operator recognises a pedido line in a warning: its `nomeDeVenda`, else
 * its SKU, else the produto id. Pure — the freight warnings name a kit by the
 * line the operator is looking at, not by an opaque Firestore id.
 */
export function rotuloDaLinha(
  itens: readonly (PesoPedidoItem & { nomeDeVenda?: string | null; sku?: string | null })[],
  produtoId: string,
): string {
  const item = itens.find((i) => normalizeProdutoId(i.produtoUid) === produtoId);
  return item?.nomeDeVenda?.trim() || item?.sku?.trim() || produtoId;
}
