import { z } from 'zod';
import { ESTADO_PEDIDO, naoDocId } from '@delfrance/schemas';
import {
  topProductsDateRange,
  type TopProductsDiagnostic,
  type TopProductsFilters,
} from '@/lib/reports/topProducts';

const selection = z.object({
  start: z.string(),
  end: z.string(),
  mode: z.enum(['periodo', 'anterior', 'comparar']),
  accounts: z.array(z.string().refine((id) => !naoDocId(id))),
});
export type SalesSelection = z.infer<typeof selection>;

function calendarDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

/** Same local calendar as the report, inclusive of today even across DST. */
export function lastDays(days: 30 | 60 | 90, today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
  return { start: calendarDay(start), end: calendarDay(today) };
}

function priorYear(day: string) {
  const year = Number(day.slice(0, 4)) - 1;
  // Keep February 29 in February, including for a single-day selection.
  return String(year).padStart(4, '0') + (day.endsWith('-02-29') ? '-02-28' : day.slice(4));
}

export function salesPeriods(input: SalesSelection) {
  const current = topProductsDateRange(input.start, input.end);
  if (!current) return null;
  const previous = { start: priorYear(input.start), end: priorYear(input.end) };
  const prior = topProductsDateRange(previous.start, previous.end);
  if (!prior && input.mode !== 'periodo') return null;
  const filters = (range: NonNullable<typeof current>): TopProductsFilters => ({
    ...range,
    ehSaida: true,
    estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
    accountIds: input.accounts,
  });
  const label = ({ start, end }: typeof previous) =>
    [start, end].map((day) => day.split('-').reverse().join('/')).join(' a ');
  return {
    primary: filters(input.mode === 'anterior' && prior ? prior : current),
    comparison: input.mode === 'comparar' && prior ? filters(prior) : null,
    label:
      input.mode === 'anterior'
        ? label(previous)
        : label(input) + (input.mode === 'comparar' ? ' × ' + label(previous) : ''),
  };
}

export function parseSalesSelection(value: string) {
  try {
    const result = selection.safeParse(JSON.parse(value));
    return result.success && salesPeriods(result.data) ? result.data : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const percent = new Intl.NumberFormat('pt-BR', {
  style: 'percent',
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});
export function salesChange(current: number, previous: number) {
  return previous === 0 ? 'Sem base' : percent.format((current - previous) / previous);
}

/**
 * The diagnostics that can change a row the catalog is able to show. A deleted
 * product, or a line linked to no product, is reported in full on the
 * Relatórios page, but the catalog can never list it and its units never
 * reach another product's row, so warning about it here only reads as a bug.
 */
export function catalogDiagnostics(
  diagnostics: readonly TopProductsDiagnostic[],
): (TopProductsDiagnostic & { produtoId: string })[] {
  return diagnostics.filter(
    (item): item is TopProductsDiagnostic & { produtoId: string } =>
      item.produtoId !== null && item.kind !== 'missing-product' && item.kind !== 'unlinked-items',
  );
}
