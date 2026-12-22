import { COLECAO_PEDIDOS_MANUAIS_LI, pedidoManualLiSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

export const pedidoManualLojaIntegradaCollection = defineAdminCollection({
  path: COLECAO_PEDIDOS_MANUAIS_LI,
  schema: pedidoManualLiSchema,
});
