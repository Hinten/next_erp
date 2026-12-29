import {
  and,
  array,
  conditional,
  constant,
  descending,
  equal,
  equalAny,
  field,
  greaterThanOrEqual,
  isType,
  lessThan,
  lessThanOrEqual,
  map,
  mapEntries,
  or,
  sum,
  type BooleanExpression,
} from 'firebase/firestore/pipelines';
import {
  pedidoReportAccounts as sharedAccounts,
  pedidoReportTimestamp as sharedTimestamp,
  type PedidoReportDateRange,
  type PipelineOps,
} from '@delfrance/schemas';

export type { PedidoReportDateRange } from '@delfrance/schemas';

/**
 * The browser SDK's side of the shared report query. Named imports rather than
 * the module namespace, so the bundler can still drop the rest of the SDK.
 */
export const pipelineOps: PipelineOps = {
  and,
  array,
  conditional,
  constant,
  descending,
  equal,
  equalAny,
  field,
  greaterThanOrEqual,
  isType,
  lessThan,
  lessThanOrEqual,
  map,
  mapEntries,
  or,
  sum,
};

// The shared predicates are built by the functions above, so what they return
// is this SDK's own boolean expression.
export function pedidoReportTimestamp(range: PedidoReportDateRange) {
  return sharedTimestamp(pipelineOps, range) as BooleanExpression;
}

export function pedidoReportAccounts(accountIds: readonly string[]) {
  return sharedAccounts(pipelineOps, accountIds) as BooleanExpression;
}
