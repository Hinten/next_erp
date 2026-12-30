import { regraImpostoMeta } from '@delfrance/schemas';

import { OPERACAO_HISTORY_ROOT } from '../lib/historyRoots';
import {
  makeModificationHistoryTrigger,
  type ModificationHistorySource,
} from '../lib/modificationHistory';

/**
 * `operacao/{operacaoId}/regras/{docId}` modification-history trigger. Rows land
 * in the OPERAÇÃO's `historicoDeModificacoes`, tagged `subcolecao: 'regras'`.
 *
 * `id` mirrors the document id, never a meaningful edit (same as
 * `impostoHistorySource`). `dataCadastro` is NOT ignored: `MacrosTab` keeps it
 * verbatim on every edit, so it never moves on its own.
 *
 * `requireParentExists: true`: deleting an operação makes `onOperacaoDeleted`
 * delete every regra, and each of those deletes fires this trigger with the
 * operação already gone. Recording them would leave orphaned rows.
 *
 * Exported for the emulator suite.
 */
export const regraImpostoHistorySource: ModificationHistorySource = {
  root: OPERACAO_HISTORY_ROOT,
  subcolecao: 'regras',
  ignoreFields: ['id'],
  requireParentExists: true,
  resolve(params) {
    // Both wildcards are always present at runtime; the Record index type
    // can't know that (same cast as `onEstoqueDeleted`).
    const { operacaoId, docId } = params as { operacaoId: string; docId: string };
    return { parentId: operacaoId, docId, path: `operacao/${operacaoId}/regras/${docId}` };
  },
};

export const onRegraImpostoChanged = makeModificationHistoryTrigger(
  `${regraImpostoMeta.collectionPath}/{docId}`,
  regraImpostoHistorySource,
);
