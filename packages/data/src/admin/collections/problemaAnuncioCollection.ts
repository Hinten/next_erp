import { problemaAnuncioMeta, problemaAnuncioSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * `problemasAnuncio` — one row per listing with a marketplace problem. The
 * ruleset denies every client write (`serverOwned`).
 *
 * Write through `@delfrance/data/admin/problemas-anuncio`, never directly: it
 * holds the open / ignore / resolve transitions and their concurrency guard.
 */
export const problemaAnuncioCollection = defineAdminCollection({
  path: problemaAnuncioMeta.collectionPath,
  schema: problemaAnuncioSchema,
});
