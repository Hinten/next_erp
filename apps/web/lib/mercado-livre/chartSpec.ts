import type { ChartMeasureType } from '@delfrance/schemas/mercado-livre';

export {
  type ChartSpecValue,
  type GridTemplateAttribute,
  type ChartCellKind,
  type ChartColumnPart,
  type ChartColumn,
  type ChartMeasureType,
  toSpecValues,
  extractGridTemplates,
  draftChartAttributeValue,
  resolveChartAttributeValue,
  extractChartAttributes,
  chartLevelAttributes,
  detectMeasureTypes,
  mainAttributeCandidates,
  maxRows,
  extractColumns,
  columnAttributeIds,
} from '@delfrance/schemas/mercado-livre';

const MEASURE_LABELS: Record<string, string> = {
  BODY_MEASURE: 'Medidas do corpo',
  CLOTHING_MEASURE: 'Medidas da peça',
} satisfies Record<ChartMeasureType, string>;

/** ML's `measure_type` in Portuguese; one we do not know keeps its code. */
export function measureTypeLabel(tipo: string): string {
  return Object.hasOwn(MEASURE_LABELS, tipo) ? MEASURE_LABELS[tipo]! : tipo;
}
