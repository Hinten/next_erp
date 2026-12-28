import { z } from 'zod';
import {
  lastDaysDates,
  naoDocId,
  salesPeriods,
  type SalesSelection as SharedSelection,
  type TopProductsDiagnostic,
} from '@delfrance/schemas';

export { salesPeriods } from '@delfrance/schemas';

const selection = z.object({
  start: z.string(),
  end: z.string(),
  mode: z.enum(['periodo', 'anterior', 'comparar']),
  accounts: z.array(z.string().refine((id) => !naoDocId(id))),
}) satisfies z.ZodType<SharedSelection>;
export type SalesSelection = z.infer<typeof selection>;

/** Same fiscal calendar as the report, today included. */
export function lastDays(days: 30 | 60 | 90, now = Date.now()) {
  return lastDaysDates(days, now);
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
