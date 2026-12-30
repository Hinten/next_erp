import {
  CONTROLE_IA_COLLECTION_PATH,
  configAtendimentoIaMeta,
  configAtendimentoIaSchema,
  controleIaSchema,
  LIMITE_IA_COLLECTION_PATH,
  limiteIaSchema,
  turnoIaMeta,
  turnoIaSchema,
  versaoPromptIaMeta,
  versaoPromptIaSchema,
} from '@delfrance/schemas';

import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin-SDK handles of the WhatsApp AI attendant (ADR 0017). The server is the
 * only writer of all five.
 *
 * ⚠️ Read the settings with `lerConfigAtendimentoIa(snap.data())`, never with
 * this handle's `parseRead`: that returns the raw document when a field is
 * broken, and a broken document has to mean "off".
 */
export const configAtendimentoIaCollection = defineAdminCollection({
  path: configAtendimentoIaMeta.collectionPath,
  schema: configAtendimentoIaSchema,
});

export const versaoPromptIaCollection = defineAdminCollection({
  path: versaoPromptIaMeta.collectionPath,
  schema: versaoPromptIaSchema,
});

export const turnoIaCollection = defineAdminCollection({
  path: turnoIaMeta.collectionPath,
  schema: turnoIaSchema,
});

/** One document per conversa, `CONTROLE_IA_DOC_ID`. */
export const controleIaCollection = defineAdminCollection({
  path: CONTROLE_IA_COLLECTION_PATH,
  schema: controleIaSchema,
});

/** Usage counters, one document per limit and window. */
export const limiteIaCollection = defineAdminCollection({
  path: LIMITE_IA_COLLECTION_PATH,
  schema: limiteIaSchema,
});
