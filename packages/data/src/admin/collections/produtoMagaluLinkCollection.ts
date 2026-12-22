import { produtoMagalu } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/** Legacy listing identities still bind a member even without a live Magalu backend. */
export const produtoMagaluLinkCollection = defineAdminCollection({
  path: produtoMagalu.meta.collectionPath,
  schema: produtoMagalu.schema,
});
