/**
 * The figures both listings flows read (step 13), written ONCE: Amazon's
 * visibility lag, the SKU bound of a task payload, the grammar of Amazon's
 * `submissionId` as a task carries it, and how many refs one `getAll` names.
 * Each flow keeps its own name for each figure as a thin BINDING of the one
 * here, so a per-flow divergence has to unbind explicitly.
 *
 * ⚠️ LIGHT on purpose: it imports nothing, so a PURE module of `estoque/` or
 * `preco/` may bind it without loading a shared rule.
 */

/**
 * Amazon's DOCUMENTED visibility lag for a backend update, 15 minutes (the
 * typical `getListingsItem` lag is shorter, 1 to 5 minutes; the rules use the
 * documented bound, not the typical one).
 */
export const JANELA_VISIBILIDADE_LISTING_AMAZON_MS = 900_000;

/** The most UTF-16 code units a payload's SKU holds: 40 code points of two units each. */
export const MAX_UNIDADES_SKU_TAREFA_LISTING_AMAZON = 80;

/**
 * Amazon's `submissionId`: visible ASCII without `:`, so it can never shift a
 * name's field. No flag: one shared object, and `test` keeps no state.
 */
export const REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX = /^[\x21-\x39\x3B-\x7E]{1,128}$/;

/** The most refs one `getAll` of a listings read names. */
export const MAX_REFS_GETALL_LISTING_AMAZON = 300;
