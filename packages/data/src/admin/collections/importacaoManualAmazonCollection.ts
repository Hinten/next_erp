import { importacaoManualAmazonSchema } from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

export const importacaoManualAmazonCollection = defineAdminCollection({
  path: 'importacoesManuaisAmazon',
  schema: importacaoManualAmazonSchema,
});
