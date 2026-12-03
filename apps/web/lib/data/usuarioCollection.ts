import { usuarioSchema } from '@delfrance/schemas';
import { defineCollection } from '@delfrance/data';

/**
 * Singleton handle for the `usuarios` Firestore collection. Document IDs are
 * Firebase Auth UIDs. User CREATION and edits go through the access callables
 * (`criarUsuarioAcesso` / `comandarAcesso`, apps/functions/src/access/accessApi.ts;
 * Admin SDK required to mint Auth users + set custom claims); the web app
 * reads the doc directly.
 */
export const usuarioCollection = defineCollection({
  path: 'usuarios',
  schema: usuarioSchema,
});
