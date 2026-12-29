import { COLECAO_ATUALIZACOES_PRECO_LI, atualizacaoPrecoLiSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin handle for the progress of one Loja Integrada "Atualizar preços" request —
 * `atualizacoesPrecoLojaIntegrada/{execucaoId}` (`packages/schemas/src/andamentoPrecoLojaIntegrada.ts`).
 * Written field by field by the request route and by the reconcile slice that holds the run's lease;
 * read by id and, for a conta's newest one, through the `(contaId ASC, pedidoEmMs DESC)` index.
 */
export const atualizacaoPrecoLojaIntegradaCollection = defineAdminCollection({
  path: COLECAO_ATUALIZACOES_PRECO_LI,
  schema: atualizacaoPrecoLiSchema,
});
