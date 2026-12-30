import { historicoModificacaoSchema } from './shared/historicoModificacoes';
import type { CollectionMetadata } from './types';

// The fiscal bits of `operacaoMeta` (byte 9): reading an operação's history
// needs the same claim as the operação. Write/delete are required by
// `resolvePermissions` but inert — `serverOwned` denies every client write.
const PERM_FISCAL_READ = 1n << 72n;
const PERM_FISCAL_WRITE = 1n << 73n;
const PERM_FISCAL_DELETE = 1n << 74n;

/**
 * `operacao/{operacaoId}/historicoDeModificacoes` — the operação-rooted instance
 * of the shared entry schema (`./shared/historicoModificacoes`). Written only by
 * `apps/functions`: `onOperacaoChanged` (the operação itself) and
 * `onRegraImpostoChanged` (its `regras`).
 *
 * ⚠️ The `regras` rows are read with the FISCAL claim, not `d_regraImposto`: one
 * feed per root has one read claim, as in pedido (whose history also shows its
 * pagamentos). So a fiscal reader sees rule contents here that they cannot open
 * under `operacao/{id}/regras`.
 *
 * Deleting an operação deletes this history too: `onOperacaoDeleted` sweeps the
 * whole subtree, as for produto and unlike pedido.
 *
 * The produto and pedido twins live in `./produto/collection/` and
 * `./pedido/collection/`; `./shared/historicoModificacoes.meta.test.ts` pins the
 * three metas to each other.
 */
export const historicoModificacaoOperacaoMeta: CollectionMetadata = {
  collectionPath: 'operacao/{operacaoId}/historicoDeModificacoes',
  permissions: {
    read: PERM_FISCAL_READ,
    write: PERM_FISCAL_WRITE,
    delete: PERM_FISCAL_DELETE,
  },
  serverOwned: true,
  // The generator unions the read claims of every collection sharing a leaf name
  // into ONE `{path=**}` block, so every root sharing this leaf must opt out.
  noCollectionGroupRead: true,
  // Same query as the twins, so the existing COLLECTION-scope
  // `historicoDeModificacoes(timestamp desc)` index already covers it.
  defaultQuery: {
    orderBy: [{ field: 'timestamp', direction: 'desc' }],
    limit: 50,
  },
};

export const historicoModificacaoOperacao = {
  schema: historicoModificacaoSchema,
  meta: historicoModificacaoOperacaoMeta,
};
