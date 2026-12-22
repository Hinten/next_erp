import { counterMeta, counterSchema } from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin-SDK handle for the `counters` collection — the global pedido sequence
 * (`counters/pedido`). Server flows that create a pedido with an ERP número
 * read it inside their transaction and write it back with the value
 * `mintNumeros` (`@delfrance/data/pedido`) returns, exactly as the browser's
 * `createPedidoWithNumero` does, so both share one gap-free sequence. Today
 * the one server minter is apps/nfe's "Desvincular NF-e" copy pedido.
 */
export const counterCollection = defineAdminCollection({
  path: counterMeta.collectionPath,
  schema: counterSchema,
});
