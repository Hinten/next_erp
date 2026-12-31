import { defineCollection } from '@delfrance/data';
import { configAtendimentoIaSchema, versaoPromptIaSchema } from '@delfrance/schemas';

/**
 * Settings of the WhatsApp AI attendant and its published prompts. Read only here: the
 * `apps/whatsapp` backend writes both.
 */
export const configAtendimentoIaCollection = defineCollection({
  path: 'configAtendimentoIa',
  schema: configAtendimentoIaSchema,
});

export const versaoPromptIaCollection = defineCollection({
  path: 'configAtendimentoIa/{agenteId}/versoes',
  schema: versaoPromptIaSchema,
});
