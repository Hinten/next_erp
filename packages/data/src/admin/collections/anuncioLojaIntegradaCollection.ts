import { COLECAO_ANUNCIO_LI, anuncioLojaIntegradaSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin handle of the Loja Integrada listing document `anunciosLojaIntegrada/{contaId}:{produtoId}`
 * (master plan step 11): one document per conta and ROOT produto, for the listing job, the card and
 * the facts the next job needs. Its id is `idAnuncioLi(contaId, produtoId)`.
 *
 * ⚠️ Every stamp is MILLISECONDS (`atualizadoEm`, `iniciadoEm`, `fichaEm`, the facts' `em`).
 *
 * Read by id only: no query, so no index, and no TTL. Writers are the listing start and the listing
 * dispatch, every write a native precondition — `create`, or
 * `update(handle.parseMerge(patch), { lastUpdateTime })` on the writer's own read — with no
 * multi-document atomic read-and-write, so nothing for the transaction inventory to classify (said
 * without the API's identifier on purpose: the inventory guard greps every source file for it).
 * A map is written WHOLE with a raw `update()` field: an ERP id may hold a dot, which a field path
 * would split.
 *
 * Admin-only / default-deny (the schema is in neither `ALL_DOMAINS` nor a Meta), so there is no
 * client access and no generated rules block: the rulesets regenerate with a zero diff.
 */
export const anuncioLojaIntegradaCollection = defineAdminCollection({
  path: COLECAO_ANUNCIO_LI,
  schema: anuncioLojaIntegradaSchema,
});
