import {
  and,
  equalAny,
  field,
  greaterThanOrEqual,
  lessThan,
  or,
} from 'firebase/firestore/pipelines';
import { limitesTimestampPedido } from '@delfrance/schemas';

export interface PedidoReportDateRange {
  startUs: number;
  endExclusiveUs: number;
}

/** Seek both numeric timestamp units without overlapping the stored ranges. */
export function pedidoReportTimestamp({ startUs, endExclusiveUs }: PedidoReportDateRange) {
  const { inicioUs, fimUs, inicioMs, fimMs } = limitesTimestampPedido(startUs, endExclusiveUs);
  return or(
    and(greaterThanOrEqual(field('timestamp'), inicioUs), lessThan(field('timestamp'), fimUs)),
    and(greaterThanOrEqual(field('timestamp'), inicioMs), lessThan(field('timestamp'), fimMs)),
  );
}

/** Called only for a nonempty selection. Match current and legacy reference formats. */
export function pedidoReportAccounts(accountIds: readonly string[]) {
  return equalAny(
    field('integracaoPedidoOuterRef'),
    accountIds.flatMap((id) => ['documents/integracao/' + id, 'integracao/' + id]),
  );
}
