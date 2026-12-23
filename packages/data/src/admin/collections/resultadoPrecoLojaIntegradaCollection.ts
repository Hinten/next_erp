import { COLECAO_RESULTADOS_PRECO_LI, resultadoPrecoLiSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin handle for the saved result of one Loja Integrada price send —
 * `resultadosPrecoLojaIntegrada/{chave}`, the doc id being the send's own Cloud Tasks id
 * (`packages/schemas/src/resultadoPrecoLojaIntegrada.ts`). Written by the price queue only, read by
 * id only (never queried, so it needs no index), and expired by its `expiraEm` TTL policy.
 */
export const resultadoPrecoLojaIntegradaCollection = defineAdminCollection({
  path: COLECAO_RESULTADOS_PRECO_LI,
  schema: resultadoPrecoLiSchema,
});
