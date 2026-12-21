import {
  ESTADO_PUBLICACAO_ML,
  type ProdutoMercadoLivreLink,
} from '../produto/collection/mercadoLivreLink';
export interface ListingDraftArgs {
  integracaoId: string;
  /** Seeds the listing title; the operator edits it afterwards. */
  produtoNome: string;
  /** What the operator chose in the Tipo de anúncio select, if anything. */
  listingTypeId: string | null;
  nowMs: number;
  /**
   * Which draft this is for the account.
   *
   * `'primeiro'` — the account has no anúncio yet, so the doc id is the
   * integração id and the write is guarded (see {@link draftDocId}).
   *
   * `'adicional'` — the operator asked for ANOTHER anúncio on an account that
   * already has one. "Another one" has no deterministic name, so the id is a
   * fresh auto-id and there is nothing to check for first.
   */
  modo: DraftMode;
}

export type DraftMode = 'primeiro' | 'adicional';

/**
 * The document a "Preparar anúncio" writes.
 *
 * Deliberately the same shape `publishProduto`'s `writeLinkDoc` creates on a
 * first publish — same `contaOuterRef` form, same `title` fallback, same
 * `dataCadastro` — so a draft made here and a doc made there are
 * indistinguishable downstream. The rest of the fields come from the schema's
 * own defaults (`channels: ['marketplace']`, `condition: 'new'`,
 * `site_id: 'MLB'`), which is what the converter fills on write.
 *
 * `estado` is `'r'` (rascunho) and `id` is null: nothing has reached ML yet.
 */
export function buildListingDraft(args: ListingDraftArgs): ProdutoMercadoLivreLink {
  return {
    contaOuterRef: `documents/integracao/${args.integracaoId}`,
    channels: ['marketplace'],
    estado: ESTADO_PUBLICACAO_ML.rascunho,
    status: null,
    sub_status: null,
    id: null,
    sku: null,
    descricao: null,
    site_id: 'MLB',
    title: args.produtoNome.trim(),
    category_id: null,
    condition: 'new',
    listing_type_id: args.listingTypeId,
    crossdocking: null,
    freteGratis: false,
    precoPublicado: null,
    tarifaFrete: null,
    comissao: null,
    isUserProductModel: false,
    video_id: null,
    attributes: null,
    errors: null,
    ultimaModificacao: args.nowMs,
    dataCadastro: args.nowMs,
  } as ProdutoMercadoLivreLink;
}

/**
 * The FIRST draft on an account gets the **integração id** as its document id,
 * not a fresh auto-id.
 *
 * That is tier 0 of the lost-update ladder — the race is made impossible rather
 * than detected. Two operators (or one impatient double-click) both land on the
 * same document, so the second attempt finds the first's draft instead of
 * creating a duplicate listing for the same account. Auto-id documents written
 * by Flutter or by an earlier publish keep their own ids and are found by the
 * `contaOuterRef` filter exactly as before; nothing downstream reads meaning
 * into a link doc's id.
 *
 * ⚠️ It applies to the first draft only. A produto may carry SEVERAL anúncios on
 * one account, and a deliberate second one is intent, not a race — there is
 * nothing for a deterministic id to deduplicate against. Those get auto-ids; see
 * `modo` on {@link ListingDraftArgs}.
 */
export function draftDocId(integracaoId: string): string {
  return integracaoId;
}
