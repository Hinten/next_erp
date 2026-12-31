import { defineCollection } from '@delfrance/data';
import { conversaSchema, mensagemSchema, turnoIaSchema } from '@delfrance/schemas';

export const conversaCollection = defineCollection({
  path: 'chat',
  schema: conversaSchema,
});

/**
 * Subcollection: `chat/{conversaId}/mensagem`. Pass `{ conversaId }` to
 * the path context.
 */
export const mensagemCollection = defineCollection({
  path: 'chat/{conversaId}/mensagem',
  schema: mensagemSchema,
});

/** What the AI wrote in one conversa. Read only: every change goes through `apps/whatsapp`. */
export const turnoIaCollection = defineCollection({
  path: 'chat/{conversaId}/turnosIa',
  schema: turnoIaSchema,
});
