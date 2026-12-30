import { marcaShopeeArmazenadaSchema } from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

/**
 * `integracao/{integracaoId}/brandshopee`: the brands an operator registered for one
 * Shopee conta. Read the rows through `marcasDaContaShopee` (`@delfrance/schemas`), which
 * also accepts the legacy ones. The browser is the only writer.
 */
export const marcaShopeeCollection = defineAdminCollection({
  path: 'integracao/{integracaoId}/brandshopee',
  schema: marcaShopeeArmazenadaSchema,
});
