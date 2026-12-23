import { limitesTimestampPedido } from '../shared/vendasPeriodo';
import {
  normalizeOrderReportFilters,
  type OrderReportFilters,
  type PedidoReportDateRange,
} from './filtros';

/**
 * The part of the Pipelines API the sales reports use, as both SDKs expose it:
 * `firebase/firestore/pipelines` in the browser and
 * `@google-cloud/firestore/pipelines` on the server. The caller passes its own
 * functions, so this package imports neither and the query exists only once.
 *
 * ⚠️ Method signatures on purpose. Under `strictFunctionTypes` a property typed
 * as a function would reject the SDKs' narrower parameter types.
 */
export interface PipelineExpr {
  as(name: string): unknown;
  ifAbsent(value: unknown): PipelineExpr;
  ifNull(value: unknown): PipelineExpr;
}
export interface PipelineOps {
  field(name: string): PipelineExpr;
  constant(value: number): PipelineExpr;
  and(first: unknown, second: unknown, ...more: unknown[]): PipelineExpr;
  or(first: unknown, second: unknown, ...more: unknown[]): PipelineExpr;
  equal(left: unknown, right: unknown): PipelineExpr;
  equalAny(left: unknown, right: unknown[]): PipelineExpr;
  greaterThanOrEqual(left: unknown, right: unknown): PipelineExpr;
  lessThan(left: unknown, right: unknown): PipelineExpr;
  lessThanOrEqual(left: unknown, right: unknown): PipelineExpr;
  conditional(condition: unknown, yes: unknown, no: unknown): PipelineExpr;
  isType(value: unknown, type: 'map' | 'array' | 'number'): PipelineExpr;
  array(value: unknown[]): PipelineExpr;
  map(value: Record<string, unknown>): PipelineExpr;
  mapEntries(value: unknown): PipelineExpr;
  sum(value: unknown): { as(name: string): unknown };
  descending(value: unknown): unknown;
}

/** The stages used here. Each SDK's `Pipeline` satisfies it. */
export interface PipelineStages {
  where(condition: unknown): PipelineStages;
  sort(ordering: unknown): PipelineStages;
  select(selection: unknown): PipelineStages;
  unnest(selection: unknown): PipelineStages;
  aggregate(options: unknown): PipelineStages;
}

/** Seek both numeric timestamp units without overlapping the stored ranges. */
export function pedidoReportTimestamp(
  p: PipelineOps,
  { startUs, endExclusiveUs }: PedidoReportDateRange,
) {
  const { inicioUs, fimUs, inicioMs, fimMs } = limitesTimestampPedido(startUs, endExclusiveUs);
  return p.or(
    p.and(
      p.greaterThanOrEqual(p.field('timestamp'), inicioUs),
      p.lessThan(p.field('timestamp'), fimUs),
    ),
    p.and(
      p.greaterThanOrEqual(p.field('timestamp'), inicioMs),
      p.lessThan(p.field('timestamp'), fimMs),
    ),
  );
}

/** Called only for a nonempty selection. Match current and legacy reference formats. */
export function pedidoReportAccounts(p: PipelineOps, accountIds: readonly string[]) {
  return p.equalAny(
    p.field('integracaoPedidoOuterRef'),
    accountIds.flatMap((id) => ['documents/integracao/' + id, 'integracao/' + id]),
  );
}

export function orderReportPredicate(p: PipelineOps, input: OrderReportFilters) {
  const filters = normalizeOrderReportFilters(input);
  return p.and(
    p.equal(p.field('ehSaida'), filters.ehSaida),
    pedidoReportTimestamp(p, filters),
    p.equalAny(p.field('estado'), [...filters.estados]),
    ...(filters.accountIds.length > 0 ? [pedidoReportAccounts(p, filters.accountIds)] : []),
  );
}

/** `source` is the caller's `db.pipeline().collection('pedidos')`. */
export function buildSalesOrdersPipeline<P extends PipelineStages>(
  source: P,
  p: PipelineOps,
  input: OrderReportFilters,
) {
  // A malformed legacy bucket is represented by one invalid line, so it is
  // visible in diagnostics instead of disappearing behind unnest/sum semantics.
  const items = p.field('itens').ifAbsent({}).ifNull(false);
  // Without a sort, the planner may answer the estado filter from an index
  // whose date is not a key (the sales report saw estado/numero on staging) and
  // then walk every pago/finalizado order ever made. The timestamp sort lets the
  // (ehSaida, [integracaoPedidoOuterRef,] estado, timestamp DESC) composite
  // bound the scan by date. Aggregation ignores the order.
  return {
    pipeline: source
      .where(orderReportPredicate(p, input))
      .sort(p.descending(p.field('timestamp'))) as P,
    groups: p.mapEntries(p.conditional(p.isType(items, 'map'), items, p.map({ NONE: [{}] }))),
  };
}

/** Return grouped SKU totals after filtering the orders and expanding their items. */
export function buildTopProductsPipeline<P extends PipelineStages>(
  source: P,
  p: PipelineOps,
  input: OrderReportFilters,
): P {
  const { pipeline: orders, groups } = buildSalesOrdersPipeline(source, p, input);
  // isType on absent/null values can itself be absent/error. Give it a
  // defined, non-null operand, then compare only the numeric projection.
  const rawQuantity = p.field('item.quantidade').ifAbsent(false).ifNull(false);
  const quantity = p.conditional(p.isType(rawQuantity, 'number'), rawQuantity, p.constant(-1));
  const groupItems = p.field('itemGroups.v').ifAbsent(false).ifNull(false);
  const validQuantity = p.and(
    p.greaterThanOrEqual(quantity, 0),
    p.lessThanOrEqual(quantity, Number.MAX_VALUE),
  );
  return orders
    .select(groups.as('itemGroups'))
    .unnest(p.field('itemGroups'))
    .unnest(p.conditional(p.isType(groupItems, 'array'), groupItems, p.array([{}])).as('item'))
    .aggregate({
      groups: [p.field('itemGroups.k').as('produtoId')],
      accumulators: [
        p.sum(p.conditional(validQuantity, quantity, p.constant(0))).as('quantidade'),
        p.sum(p.conditional(validQuantity, p.constant(0), p.constant(1))).as('invalidLines'),
      ],
    }) as P;
}
