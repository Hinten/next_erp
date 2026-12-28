import type { BooleanExpression } from 'firebase/firestore/pipelines';
import {
  currentMonthDates,
  orderReportPredicate as sharedPredicate,
  type OrderReportFilters,
} from '@delfrance/schemas';
import { pipelineOps } from './pedidoReportPredicates';

export {
  normalizeOrderReportFilters,
  reportDateRange as orderReportDateRange,
  type OrderReportFilters,
} from '@delfrance/schemas';

export function defaultOrderReportDates(): [string, string] {
  const { start, end } = currentMonthDates(Date.now());
  return [start, end];
}

export function orderReportPredicate(filters: OrderReportFilters) {
  return sharedPredicate(pipelineOps, filters) as BooleanExpression;
}
