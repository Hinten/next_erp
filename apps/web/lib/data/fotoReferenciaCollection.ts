import { defineCollection } from '@delfrance/data';
import { fotoReferenciaSchema } from '@delfrance/schemas';

/**
 * `produtos/{produtoId}/fotosReferencia/{arquivoId}` — photos that left the
 * gallery and are kept. ⚠️ The doc id must be the arquivo id: that is what the
 * orphan sweep reads before deleting a file (`fotoReferenciaSchema`).
 */
export const fotoReferenciaCollection = defineCollection({
  path: 'produtos/{produtoId}/fotosReferencia',
  schema: fotoReferenciaSchema,
});
