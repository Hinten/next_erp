import { operacaoMeta } from '@delfrance/schemas';

import { OPERACAO_HISTORY_ROOT } from '../lib/historyRoots';
import {
  makeModificationHistoryTrigger,
  type ModificationHistorySource,
} from '../lib/modificationHistory';

/**
 * `operacao/{operacaoId}` modification-history trigger: the operação DOCUMENT's
 * own entry (`subcolecao: null`). Its `regras` ride `onRegraImpostoChanged` into
 * the same collection, so the whole operação reads as ONE chronological feed.
 *
 * `timestamp` / `ultimaModificacao` are `saveRecord` stamps, never an operator's
 * edit: ignoring them is what makes a save that changed nothing write no row.
 *
 * `requireParentExists: true` also covers the operação's OWN delete. By the time
 * the event arrives the document is gone, so nothing is recorded — on purpose:
 * `onOperacaoDeleted` sweeps the whole subtree, and a row written after that
 * sweep would be orphaned (see {@link OPERACAO_HISTORY_ROOT}).
 *
 * Exported for the emulator suite.
 */
export const operacaoHistorySource: ModificationHistorySource = {
  root: OPERACAO_HISTORY_ROOT,
  subcolecao: null,
  ignoreFields: ['timestamp', 'ultimaModificacao'],
  requireParentExists: true,
  resolve(params) {
    // The wildcard is always present at runtime; the Record index type can't
    // know that (same cast as `onEstoqueDeleted`).
    const { operacaoId } = params as { operacaoId: string };
    return { parentId: operacaoId, docId: operacaoId, path: `operacao/${operacaoId}` };
  },
};

export const onOperacaoChanged = makeModificationHistoryTrigger(
  `${operacaoMeta.collectionPath}/{operacaoId}`,
  operacaoHistorySource,
);
