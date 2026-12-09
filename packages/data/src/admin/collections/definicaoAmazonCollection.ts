import { definicaoAmazonGuardadaSchema } from '@delfrance/schemas';
import { defineAdminCollection } from '../defineAdminCollection';

/**
 * Admin handle for the TOP-LEVEL `definicoesAmazon`: one product type's JSON schema for one
 * Amazon conta and one parentage level (master plan step 10), gzipped, doc id =
 * `idDefinicaoAmazon(parentesco, productType, contaId)`. Always read by id, so it needs no
 * index; it carries no TTL stamp, since a copy is replaced, never piled up.
 *
 * Root rule 7: the document is a CACHE of what Amazon answers. A downloaded schema is a full
 * `set` with no guard, on purpose: every field comes from one request, stamped with the clock
 * before it, so a losing write leaves a whole copy at most one version old, and the next
 * request re-checks it against Amazon's checksum. A confirmation is a partial `update` under
 * the read's update time, so it never lands on a copy another writer replaced. `conteudo` and
 * `checksum` are always written together.
 *
 * Its one writer and reader is the Amazon app's store,
 * `apps/amazon/lib/amazon/definicoes/armazemDefinicoes.ts`.
 *
 * Admin-only / default-deny (the schema is not in `ALL_DOMAINS` and has no Meta), so there is
 * no client access and no generated rules block: the schemas hold the seller's own values.
 */
export const definicaoAmazonCollection = defineAdminCollection({
  path: 'definicoesAmazon',
  schema: definicaoAmazonGuardadaSchema,
});
