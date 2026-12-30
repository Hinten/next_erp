import { COLECAO_CONTAGENS_ENVIO_PRECO_LI, contagemEnvioPrecoLiSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin handle for the outcome counter of one Loja Integrada "Atualizar preços" run and conta —
 * `contagensEnvioPrecoLojaIntegrada/{chave}` (`packages/schemas/src/andamentoPrecoLojaIntegrada.ts`).
 * Written by the price queue only, by increments; read by id only, so it needs no index.
 */
export const contagemEnvioPrecoLojaIntegradaCollection = defineAdminCollection({
  path: COLECAO_CONTAGENS_ENVIO_PRECO_LI,
  schema: contagemEnvioPrecoLiSchema,
});
