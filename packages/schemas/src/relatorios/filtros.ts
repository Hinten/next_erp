import {
  dataCivilNoFuso,
  microsDeDataHoraNoFuso,
  somarDiasCivis,
  type MillisSinceEpoch,
} from '@delfrance/core/datetime';
import { ESTADO_PEDIDO, estadoPedidoSchema, type EstadoPedido } from '../pedido/collection/pedido';
import { naoDocId } from '../shared/outerRef';
import { FUSO_FISCAL } from '../simplesNacional/competencia';

/** A half-open range in the pedido timestamp's µs unit. */
export interface PedidoReportDateRange {
  startUs: number;
  endExclusiveUs: number;
}

export interface OrderReportFilters extends PedidoReportDateRange {
  estados: readonly EstadoPedido[];
  /** Integration document IDs. An empty selection includes every account. */
  accountIds: readonly string[];
  ehSaida: boolean;
}

/** Civil dates (`YYYY-MM-DD`), both inclusive. */
export interface ReportDates {
  start: string;
  end: string;
}

/**
 * Both calendar days inclusive, in the FISCAL zone. A browser or a server in
 * another zone must ask about the same orders, so nothing here reads the
 * ambient zone or the clock.
 */
export function reportDateRange(
  start: string | null,
  end: string | null,
): PedidoReportDateRange | null {
  if (!start || !end || start > end) return null;
  const nextDay = somarDiasCivis(end, 1);
  if (!nextDay) return null;
  const startUs = microsDeDataHoraNoFuso(start + 'T00:00:00', FUSO_FISCAL);
  const endExclusiveUs = microsDeDataHoraNoFuso(nextDay + 'T00:00:00', FUSO_FISCAL);
  return startUs !== null && endExclusiveUs !== null && startUs < endExclusiveUs
    ? { startUs, endExclusiveUs }
    : null;
}

/** From the first day of the current fiscal month to today. */
export function currentMonthDates(now: MillisSinceEpoch): ReportDates {
  const end = dataCivilNoFuso(now, FUSO_FISCAL);
  return { start: end.slice(0, 7) + '-01', end };
}

/** The last `days` fiscal days, today included. */
export function lastDaysDates(days: number, now: MillisSinceEpoch): ReportDates {
  const end = dataCivilNoFuso(now, FUSO_FISCAL);
  const start = somarDiasCivis(end, 1 - days);
  if (!start) throw new RangeError('Selecione um período válido para o relatório.');
  return { start, end };
}

export function normalizeOrderReportFilters(filters: OrderReportFilters): OrderReportFilters {
  if (
    !Number.isSafeInteger(filters.startUs) ||
    !Number.isSafeInteger(filters.endExclusiveUs) ||
    filters.startUs >= filters.endExclusiveUs ||
    typeof filters.ehSaida !== 'boolean'
  ) {
    throw new RangeError('Selecione um período válido para o relatório.');
  }
  if (filters.estados.length === 0) {
    throw new RangeError('Selecione pelo menos um estado de pedido.');
  }
  for (const state of filters.estados) {
    if (!estadoPedidoSchema.safeParse(state).success) {
      throw new RangeError('Estado de pedido inválido.');
    }
  }
  if (filters.accountIds.some(naoDocId)) {
    throw new RangeError('Conta de marketplace inválida.');
  }
  return {
    ...filters,
    estados: [...new Set(filters.estados)].sort(),
    accountIds: [...new Set(filters.accountIds)].sort(),
  };
}

export interface SalesSelection extends ReportDates {
  mode: 'periodo' | 'anterior' | 'comparar';
  accounts: readonly string[];
}

function priorYear(day: string) {
  const year = Number(day.slice(0, 4)) - 1;
  // Keep February 29 in February, including for a single-day selection.
  return String(year).padStart(4, '0') + (day.endsWith('-02-29') ? '-02-28' : day.slice(4));
}

/**
 * What "mais vendidos" counts: outgoing orders, paid or completed, by creation
 * date. The product list and the catalog MCP both go through here, so a period
 * means the same orders in both.
 */
export function salesPeriods(input: SalesSelection) {
  const current = reportDateRange(input.start, input.end);
  if (!current) return null;
  const dates = { start: input.start, end: input.end };
  const previous = { start: priorYear(input.start), end: priorYear(input.end) };
  const prior = reportDateRange(previous.start, previous.end);
  if (!prior && input.mode !== 'periodo') return null;
  const filters = (range: PedidoReportDateRange): OrderReportFilters => ({
    ...range,
    ehSaida: true,
    estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
    accountIds: input.accounts,
  });
  const label = ({ start, end }: ReportDates) =>
    [start, end].map((day) => day.split('-').reverse().join('/')).join(' a ');
  const onlyPrior = input.mode === 'anterior' && prior !== null;
  const comparison = input.mode === 'comparar' && prior !== null;
  return {
    primary: filters(onlyPrior ? prior : current),
    primaryDates: onlyPrior ? previous : dates,
    comparison: comparison ? filters(prior) : null,
    comparisonDates: comparison ? previous : null,
    label:
      input.mode === 'anterior'
        ? label(previous)
        : label(input) + (input.mode === 'comparar' ? ' × ' + label(previous) : ''),
  };
}
