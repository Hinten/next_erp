import { incidenteMeta } from '@delfrance/schemas';

import { PEDIDO_HISTORY_ROOT } from '../lib/historyRoots';
import {
  makeModificationHistoryTrigger,
  type ModificationHistorySource,
} from '../lib/modificationHistory';

/**
 * `pedidos/{pedidoId}/incidentes/{docId}` modification-history trigger — troca
 * and devolução incidents. Rows land in the PEDIDO's history tagged
 * `subcolecao: 'incidentes'`, so an incident shows up in the same chronology as
 * the pedido edit that caused it.
 *
 * `resolucao` is a small nested object compared wholesale; that is intended,
 * because its movement carries money (`resolucao.valor`).
 *
 * Worth knowing, and a feature rather than churn: `sincronizarEstoquePedido`
 * CREATES an incidente inside its own transaction (the legacy-reconstruction
 * path). That produces a legitimate `kind: 'create'` row with
 * `usuarioOuterRef: null` → "Sistema", which is precisely the record that
 * explains an otherwise-unexplained stock movement.
 *
 * `requireParentExists` is deliberately OFF — see {@link PEDIDO_HISTORY_ROOT}.
 *
 * Exported for the offline + emulator suites; `makeModificationHistoryTrigger`
 * targets the NAMED `default` database (gotcha #8).
 */
export const incidenteHistorySource: ModificationHistorySource = {
  root: PEDIDO_HISTORY_ROOT,
  subcolecao: 'incidentes',
  /**
   * `saveIncidente` stamps `ultimaModificacao` on EVERY write, including a save
   * that changed nothing else, and `incidenteDataFromForm` spreads the existing
   * doc first (specifically so out-of-band fields survive), which round-trips
   * `timestamp` on every edit. Neither is ever an operator edit.
   *
   * `relogioProvedorUs` is the marketplace importers' watermark — Shopee's
   * returns (step 17, #1525) and Mercado Livre's claims (#1772), the pagamento
   * source's `lastProviderUpdate` precedent: a newer delivery with identical
   * content advances ONLY it (and `ultimaModificacao`), and that must file no
   * row. A real content change still files one, through the fields it moves.
   *
   * `auditoriaDevolucao` is the "Auditar devolução no marketplace" block
   * (`@delfrance/schemas` `auditoriaDevolucao.ts`): the channel sweep re-checks
   * a pending audit on a backoff for up to 60 days, and EVERY check moves its
   * clocks (`conferidoEmUs`, `proximaConferenciaEm`, `tentativas`) whether or
   * not the verdict changed. The block is its own record of the audit (and a
   * verdict with an impact raises a `devolucaoComImpacto` aviso), so it files
   * no history row; the audit incidente's CREATE still files one.
   *
   * `codigosDevolucao` is the search key the claim importer stamps so a return
   * label finds its sale. Nobody edits it, and it lands in a write of its own.
   */
  ignoreFields: [
    'timestamp',
    'ultimaModificacao',
    'relogioProvedorUs',
    'auditoriaDevolucao',
    'codigosDevolucao',
  ],
  resolve(params) {
    // Both wildcards are always present at runtime; the Record index type
    // can't know that (same cast as `onEstoqueDeleted`).
    const { pedidoId, docId } = params as { pedidoId: string; docId: string };
    return { parentId: pedidoId, docId, path: `pedidos/${pedidoId}/incidentes/${docId}` };
  },
};

export const onIncidenteChanged = makeModificationHistoryTrigger(
  `${incidenteMeta.collectionPath}/{docId}`,
  incidenteHistorySource,
);
