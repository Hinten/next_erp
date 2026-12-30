import { problemaAnuncioMeta, problemaAnuncioSchema } from '@delfrance/schemas';
import { defineCollection } from '@delfrance/data';

/**
 * `problemasAnuncio` — what the marketplaces hold against each listing.
 * READ-ONLY from the browser (`serverOwned`): "Ignorar" goes through the
 * `ignorarProblemasAnuncio` callable.
 */
export const problemaAnuncioCollection = defineCollection({
  path: problemaAnuncioMeta.collectionPath,
  schema: problemaAnuncioSchema,
});
