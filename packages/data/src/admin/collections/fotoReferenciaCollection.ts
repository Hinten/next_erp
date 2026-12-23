import { fotoReferenciaMeta, fotoReferenciaSchema } from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin-SDK handle for `produtos/{produtoId}/fotosReferencia` — photos kept
 * after leaving the gallery. The doc id is the arquivo id, so the arquivo
 * orphan sweep checks one photo with one point read.
 */
export const fotoReferenciaCollection = defineAdminCollection({
  path: fotoReferenciaMeta.collectionPath,
  schema: fotoReferenciaSchema,
});
