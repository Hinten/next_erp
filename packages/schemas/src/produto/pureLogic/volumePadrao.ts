/**
 * The pedido's default freight Volume — its weight ({@link pesoPedido}) and the single Volume
 * built from it ({@link volumePadrao}) — moved here from
 * `apps/web/app/(app)/pedidos/_components/tabs/frete/pesoPedido.ts` so a server surface can build
 * the SAME Volume the Frete tab builds: the Loja Integrada order importer seeds one on every
 * imported order with a shipment, and an imported paid pedido is edit-locked, so nothing else
 * would ever give it one. Pure and total — no clock, no network, no Firestore — which is what let
 * it move (root `CLAUDE.md`, "Re-implementing a rule that already runs on another surface").
 *
 * The produto READ stays with each surface (`loadMedidasDoPedido`/`fetchMedidasDoPedido` in
 * `apps/web`, `lerMedidasDoPedidoAdmin` in `@delfrance/data/admin/produtos`); what they share
 * from here is which ids to read ({@link idsDosProdutosParaMedidas}, {@link idsPaisParaMedidas},
 * {@link precisaDoPaiNoPedido}) and how a stored produto reads ({@link medidasDoProdutoArmazenado}),
 * so both build their map alike.
 *
 * ⚠️ A KIT line's weight and box are computed from its components on demand (#2358), never read
 * off the kit: the Frete tab's loader runs the map through `medidasEfetivasParaMapa`
 * (`dimensoesKit.ts`), which replaces every kit entry with its computed values (`paiId: null`)
 * before {@link pesoPedido} or `estimarDimensoes` sees it.
 */
import { roundReais } from '@delfrance/core/money';
import type { Volume } from '../../shared/frete';
import {
  DIMENSOES_PADRAO,
  normalizeProdutoId,
  type EstimativaDimensoes,
  type ItemDimensoes,
  type ProdutoMedidas,
} from './dimensoes';

/** The item fields {@link pesoPedido} reads — a pedido item subset. */
export type PesoPedidoItem = ItemDimensoes;

/** `quantidade ?? 1`, with any non-finite or `<= 0` value also coerced to `1`. */
function coerceQuantidade(q: number | null | undefined): number {
  if (q == null || !Number.isFinite(q) || q <= 0) return 1;
  return q;
}

/** The weight on file for one unit, its parent's when it has none. Null when neither has one. */
export function pesoCadastrado(
  produto: ProdutoMedidas,
  produtoPesoById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): number | null {
  const semPeso = (produto.pesoBrutoKg ?? 0) === 0 && (produto.pesoLiquidoKg ?? 0) === 0;
  const fonte = semPeso && produto.paiId ? produtoPesoById[produto.paiId] : produto;
  return fonte?.pesoBrutoKg ?? fonte?.pesoLiquidoKg ?? null;
}

/**
 * Port of `getPesoPedido` (`.old/lib/pedido/providers/cadastroPedidoProvider.dart:1394-1448`,
 * see issue #371's legacy-context comment for the full trace) — the pedido's
 * total weight in **kg**. It backs the Volume seeded when frete is activated
 * (`seedVolumePadrao`), `VolumesEditor`'s "+ Novo volume" button and the Loja
 * Integrada order importer, so none starts from a blind 1kg guess.
 *
 * `itens` must already exclude staged-for-deletion rows (`FlatItem._delete`) —
 * this function has no delete-marker concept of its own. `produtoPesoById` is
 * a pre-batched map keyed by **normalized** produto id (see
 * {@link normalizeProdutoId} — this function normalizes each item's
 * `produtoUid` before looking it up, so the caller may pass either bare ids
 * or legacy full paths); for a produto whose own weights are both null/0 AND
 * carries a `paiId`, the map must ALSO hold that parent's entry (the
 * variation→parent fallback below reads it from the same map, one lookup, no
 * nested fetch — {@link idsPaisParaMedidas} names those parents).
 *
 * - No items → `1` (1kg floor, never 0 — a freight quote must never request a
 *   0kg shipment).
 * - No `produtoUid` on a row → contributes `1 * quantidade` (quantidade
 *   defaults/coerces to `1`).
 * - `produtoUid` set but missing from the map (produto unresolvable) →
 *   contributes `1 * quantidade`.
 * - Otherwise: `pesoBrutoKg ?? pesoLiquidoKg ?? 1` — bruto preferred over
 *   líquido. If BOTH are null-or-zero and the produto has a `paiId`, use the
 *   parent's `pesoBrutoKg ?? pesoLiquidoKg ?? 1` instead (variation→parent,
 *   not BOM/kit expansion: a kit line is ONE item here).
 *
 * ⚠️ A kit's entry must already be its COMPUTED weight and box — the map
 * `medidasEfetivasParaMapa` returns, with `paiId: null` so no parent fallback
 * can reach a kit parent's stale stored copy (#2358). This function reads
 * whatever the map holds; a raw stored kit entry here is the bug.
 * - The sum is **not rounded**. A final `<= 0` total still floors to `1`.
 */
export function pesoPedido(
  itens: readonly PesoPedidoItem[],
  produtoPesoById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): number {
  if (itens.length === 0) return 1;

  let peso = 0;
  for (const item of itens) {
    const quantidade = coerceQuantidade(item.quantidade);
    const produtoId = normalizeProdutoId(item.produtoUid);
    if (!produtoId) {
      peso += 1 * quantidade;
      continue;
    }
    const produto = produtoPesoById[produtoId];
    if (!produto) {
      peso += 1 * quantidade;
      continue;
    }
    peso += (pesoCadastrado(produto, produtoPesoById) ?? 1) * quantidade;
  }
  return peso <= 0 ? 1 : peso;
}

/**
 * Port of `Volume.padrao` (`.old/packages/pedido/lib/src/models.dart:1021-1033`)
 * — a single default Volume built from a pedido weight: 1 unit, 90% of
 * `pesoBruto` as `pesoLiquido` (2 decimals, byte-parity `duasCasasDecimais`
 * rounding — {@link roundReais} despite the money-flavored name, see
 * `@delfrance/core/money`), and the box/bag `estimarDimensoes` estimated
 * (#371). Without an estimate it falls back to {@link DIMENSOES_PADRAO} —
 * still far better than no Volume at all, since an empty volume list makes
 * `buildCalculatePayload` (`@delfrance/integrations-freight-br`) quote a
 * fabricated **20×20×20cm / 1kg** package.
 *
 * `especie` follows the packaging the estimator picked, because it is what the
 * NF-e `<vol><esp>` group carries for this shipment.
 */
export function volumePadrao(pesoBruto = 1, estimativa?: EstimativaDimensoes): Volume {
  return {
    quantidade: 1,
    especie: estimativa?.embalagem === 'saco' ? 'Saco' : 'Pacote',
    marca: null,
    numero: null,
    pesoBruto,
    pesoLiquido: roundReais(pesoBruto * 0.9),
    dimensoes: { ...(estimativa?.dimensoes ?? DIMENSOES_PADRAO) },
    lacres: null,
  };
}

/**
 * The distinct, **normalized**, sorted produto ids behind a pedido's items — the
 * first read wave. Legacy `produtoUid` values can be a full path (see
 * {@link normalizeProdutoId}), so two spellings of one produto are read once.
 */
export function idsDosProdutosParaMedidas(
  produtoUids: readonly (string | null | undefined)[],
): string[] {
  return [
    ...new Set(produtoUids.map(normalizeProdutoId).filter((id): id is string => id != null)),
  ].sort();
}

/** A produto that cannot supply its own weight — {@link pesoPedido} needs the parent. */
const semPesoProprio = (p: ProdutoMedidas) =>
  (p.pesoBrutoKg ?? 0) === 0 && (p.pesoLiquidoKg ?? 0) === 0;

/**
 * A produto that cannot supply its own box — `estimarDimensoes` needs the
 * parent. Any missing or non-positive axis disqualifies the whole set, because
 * a box needs all three.
 */
const semCaixaPropria = (p: ProdutoMedidas) =>
  !((p.alturaCm ?? 0) > 0 && (p.larguraCm ?? 0) > 0 && (p.profundidadeCm ?? 0) > 0);

/**
 * The pedido's variation→parent rule: does this produto need its parent for {@link pesoPedido}
 * (both weights null-or-zero) or for `estimarDimensoes` (any axis missing or `<= 0`)?
 *
 * ⚠️ Not the kit-component rule (`precisaDoPaiNoRollup` in `dimensoesKit.ts`, which falls back on
 * EITHER weight `null`) — the two differ on purpose and each consumer applies its own.
 */
export function precisaDoPaiNoPedido(p: ProdutoMedidas): boolean {
  return semPesoProprio(p) || semCaixaPropria(p);
}

/**
 * The second read wave: the parents of the variations in `medidas` that can supply neither their
 * own weight NOR their own box, and are not in the map yet — sorted and distinct — so both
 * {@link pesoPedido}'s and `estimarDimensoes`'s variation→parent fallbacks resolve from one map.
 *
 * ⚠️ The dimension half of the predicate is load-bearing: a variation very commonly carries a
 * weight but no dimensions, and gating the wave on the weight alone would leave
 * `estimarDimensoes` with no parent to fall back to — silently costing the pedido its real box.
 */
export function idsPaisParaMedidas(
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): string[] {
  const pais = new Set<string>();
  for (const p of Object.values(medidas)) {
    if (p == null || p.paiId == null) continue;
    if (precisaDoPaiNoPedido(p)) pais.add(p.paiId);
  }
  return [...pais].filter((id) => !Object.hasOwn(medidas, id)).sort();
}

function numeroOuNulo(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The {@link ProdutoMedidas} of a produto as STORED — the raw document data a server read returns
 * (a field-masked one included), never parsed by the produto converter. Tolerant by design: a
 * field that is absent, `null` or not a finite number reads `null`, which every consumer already
 * treats as "no value" (the 1kg floor, the parent fallback, {@link DIMENSOES_PADRAO}); `paiId` is
 * normalized like an item's `produtoUid`, so a legacy full path still finds its parent.
 */
export function medidasDoProdutoArmazenado(data: unknown): ProdutoMedidas {
  const d =
    data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  return {
    pesoBrutoKg: numeroOuNulo(d.pesoBrutoKg),
    pesoLiquidoKg: numeroOuNulo(d.pesoLiquidoKg),
    alturaCm: numeroOuNulo(d.alturaCm),
    larguraCm: numeroOuNulo(d.larguraCm),
    profundidadeCm: numeroOuNulo(d.profundidadeCm),
    paiId: typeof d.paiId === 'string' ? normalizeProdutoId(d.paiId) : null,
  };
}

/** The produto fields {@link medidasDoProdutoArmazenado} reads — a server read's field mask. */
export const CAMPOS_MEDIDAS_PRODUTO = [
  'pesoBrutoKg',
  'pesoLiquidoKg',
  'alturaCm',
  'larguraCm',
  'profundidadeCm',
  'paiId',
] as const satisfies readonly (keyof ProdutoMedidas)[];
