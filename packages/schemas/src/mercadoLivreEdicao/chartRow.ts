import type { MlSizeChart } from '../tabelaDeMedidasMercadoLivre';
import type { MlAttributeWire } from '../produto/collection/mercadoLivreLink';
import { idFromRefOrNull } from '../shared/outerRef';
export interface SizeChartRowBinding {
  /** FULL ML row id (`'<chartId>:<n>'`) — the `SIZE_GRID_ROW_ID` wire value. */
  rowId: string;
  /** The row's SIZE attribute — replaces the variation's SIZE combination. */
  size: MlAttributeWire | null;
}

export interface ResolvedSizeChart {
  chartId: string;
  /** Child produto id → its matched chart row (unmatched children absent). */
  rowByChildId: Record<string, SizeChartRowBinding>;
}

export function findChartRow(
  chart: MlSizeChart,
  variacoesUid: readonly string[],
): SizeChartRowBinding | null {
  const childVariantIds = new Set(variacoesUid.map(idFromRefOrNull).filter((id) => id !== null));
  for (const row of chart.rows ?? []) {
    if (row.id == null || row.id === '' || row.varianteUid == null) continue;
    const variantId = idFromRefOrNull(row.varianteUid);
    if (variantId !== null && childVariantIds.has(variantId)) {
      // `sizeCalculado` first: ML COMPUTES each row's SIZE from the chart's
      // main attribute, and on a footwear chart (main attribute `EU_SIZE`,
      // `M_US_SIZE`, …) the row carries no SIZE of its own, so ML's computed
      // value is the only one that will match the listing. An apparel chart —
      // and every chart written before the cache existed, Flutter's included —
      // falls through to the row's own SIZE, exactly as before.
      const size = row.sizeCalculado ?? (row.attributes ?? []).find((a) => a.id === 'SIZE') ?? null;
      return { rowId: row.id, size };
    }
  }
  return null;
}
