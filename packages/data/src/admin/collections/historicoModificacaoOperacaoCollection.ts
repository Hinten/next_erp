import { historicoModificacaoOperacaoMeta, historicoModificacaoSchema } from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin-SDK handle for `operacao/{operacaoId}/historicoDeModificacoes`, the
 * operação twin of {@link historicoModificacaoCollection}. Written by
 * `onOperacaoChanged` and `onRegraImpostoChanged` (rows tagged
 * `subcolecao: 'regras'`), one record per CloudEvent (`docId` = `eventId`).
 */
export const historicoModificacaoOperacaoCollection = defineAdminCollection({
  path: historicoModificacaoOperacaoMeta.collectionPath,
  schema: historicoModificacaoSchema,
});
