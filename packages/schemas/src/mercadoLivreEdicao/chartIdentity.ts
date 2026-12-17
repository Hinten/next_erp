import type { MlSizeChart } from '../tabelaDeMedidasMercadoLivre';
export const CHART_NAME_MAX = 60;
export function duplicateChart(chart: MlSizeChart): MlSizeChart {
  const prefix = '(Cópia) ';
  const base = (chart.nome ?? '').trim();
  return {
    ...chart,
    id: null,
    main_attribute_id: chart.main_attribute_id ?? null,
    nome: `${prefix}${base}`.slice(0, CHART_NAME_MAX).trim(),
    exclusaoSolicitadaEm: null,
    rows: (chart.rows ?? []).map((r) => ({
      varianteUid: r.varianteUid ?? null,
      id: null,
      attributes: r.attributes ?? [],
      sizeCalculado: null,
    })),
  };
}

export function validateChartName(nome: string): string | null {
  const trimmed = nome.trim();
  if (trimmed.length === 0) return 'Informe o nome da guia.';
  if (trimmed.length > CHART_NAME_MAX) {
    return `O nome deve ter no máximo ${String(CHART_NAME_MAX)} caracteres.`;
  }
  if (/[^\p{L}\p{N} ]/u.test(trimmed)) {
    return 'O Mercado Livre aceita apenas letras, números e espaços no nome da guia.';
  }
  return null;
}
