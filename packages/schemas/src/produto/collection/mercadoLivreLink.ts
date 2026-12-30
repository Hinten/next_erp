import { z } from 'zod';
import { millisSinceEpoch } from '../../shared/datetime';
import { contaIdFromRef, outerRefSchema } from '../../shared/outerRef';

/**
 * Typed write-side schemas for the Mercado Livre listing link docs —
 * `produtos/{id}/produtoMercadoLivre/{docId}` and
 * `produtos/{id}/variacaoMercadoLivre/{docId}` — in the EXACT old Flutter wire
 * shape (`ProdutoMercadoLivre` / `VariacoesML`, models.dart 761–1684 +
 * models.g.dart): the migrated corpus is stored in exactly this shape, so it
 * has to be read and written that way.
 *
 * These are deliberately NOT DomainSchemas and NOT in `ALL_DOMAINS`: the loose
 * pass-through subcollection domains in `subcollections.ts` already cover the
 * Firestore rules (client reads, parent produto permissions); these typed
 * shapes exist for the Admin-SDK writer (apps/mercado-livre publish flow),
 * which bypasses rules but must not drift from the Flutter wire format.
 *
 * Wire notes (from the generated Dart serializers):
 *  - `estado` is a short string code, 1–2 chars (`ESTADO_PUBLICACAO` @JsonValue);
 *  - `channels` is a plain string array (`['marketplace']`, `['mshops']`, or both);
 *  - every `*OuterRef` is a doc-path STRING in the `documents/<col>/<id>`
 *    form (`pathWithDocuments` — what `OuterRefField.toJson` stores AND what
 *    the deployed Flutter backend compares by exact equality in its queries);
 *  - `attributes` are EMBEDDED arrays (the legacy nested `attributesML`
 *    subcollection was dead code — never written);
 *  - dates serialize as int millis; `errors` is written even when null
 *    (`includeIfNull: true`);
 *  - doc ids are Firestore auto-ids (the ML item id lives in the `id` FIELD,
 *    null until the first successful publish).
 */

/**
 * Old `ESTADO_PUBLICACAO` short string codes, 1–2 chars (models.dart 605–695),
 * plus the two this app added for verdicts the legacy app had no word for.
 *
 * ⚠️ `'rm'` is OURS, not one of Flutter's (#1226). That is safe rather than a
 * compatibility risk: root `CLAUDE.md` rule 8 — the two apps never share a
 * document, so no Flutter reader will ever meet it, and the legacy app is
 * switched off at the cutover. What survives the window is legacy DATA, and
 * legacy data simply lacks this code.
 */
export const estadoPublicacaoMlSchema = z.enum([
  'r',
  'a',
  'ep',
  'v',
  'p',
  'pa',
  'c',
  'E',
  'am',
  'rm',
]);
export type EstadoPublicacaoMl = z.infer<typeof estadoPublicacaoMlSchema>;

/**
 * Named members of {@link estadoPublicacaoMlSchema}; names from
 * {@link ESTADO_PUBLICACAO_ML_LABELS}. The wire values are 1–2 char legacy codes
 * — `'p'` is publicado but `'pa'` is pausado, and `'E'` is the only uppercase one
 * — so the constant is the only spelling that survives a second reading.
 *
 * Enforced by the `delfrance/prefer-schema-enum` lint rule, which fires for any
 * Zod enum that has a companion constant like this one.
 *
 * ⚠️ **`removidoPorModeracao` is TERMINAL, and it is not `cancelado`** (#1226).
 * Mercado Livre removed the listing itself — `under_review` + `forbidden`, which
 * ML's own docs call *"Item desativado pelo Mercado Livre. Substitui o status
 * Inactive"* and which returns a REASON with no REMEDY. The item id is dead
 * forever: no edit reactivates it and every `PUT /items/{id}` against it is a
 * doomed call. `cancelado` means the SELLER closed the listing, and conflating
 * the two loses the distinction exactly where the operator needs it — "ML
 * removed this" and "I closed this" call for opposite next steps.
 *
 * Written by whatever last read the listing from ML — the `items` status-sync,
 * publish, "Reverificar anúncio", the stock/price writebacks — all through the
 * one mapper, `estadoFromMlStatus`, which is why that mapper takes `sub_status`.
 * Never written speculatively: only ML saying `forbidden` produces it, and only
 * an operator (never a sweep) acts on it, through the produto's Mercado Livre
 * tab.
 */
export const ESTADO_PUBLICACAO_ML = {
  rascunho: 'r',
  aguardando: 'a',
  emProcessamento: 'ep',
  emRevisao: 'v',
  publicado: 'p',
  pausado: 'pa',
  cancelado: 'c',
  erro: 'E',
  aguardandoMigracao: 'am',
  removidoPorModeracao: 'rm',
} as const satisfies Record<string, EstadoPublicacaoMl>;

export const ESTADO_PUBLICACAO_ML_LABELS: Record<EstadoPublicacaoMl, string> = {
  r: 'Rascunho',
  a: 'Aguardando',
  ep: 'Em processamento',
  v: 'Em revisão',
  p: 'Publicado',
  pa: 'Pausado',
  c: 'Cancelado',
  E: 'Erro',
  am: 'Aguardando migração',
  // Names the AUTHOR of the removal, which is the whole point of the code
  // existing beside `Cancelado`.
  rm: 'Removido pelo Mercado Livre',
};

/** One embedded listing attribute (old `AttributesMLNew` wire shape). */
export const mlAttributeWireSchema = z
  .object({
    id: z.string().min(1),
    value_id: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    value_name: z.string().nullable().optional(),
    attribute_group_id: z.string().nullable().optional(),
    attribute_group_name: z.string().nullable().optional(),
    unit_id: z.string().nullable().optional(),
  })
  .passthrough();
export type MlAttributeWire = z.infer<typeof mlAttributeWireSchema>;

/**
 * Blocking-ness of ONE Mercado Livre validation cause. ML's docs are explicit
 * (`pt_br/validacoes`): `error` aborts the call and needs the seller to change
 * the payload, while `warning` is informative — ML already applied the
 * correction itself and the call may still have succeeded.
 *
 * ⚠️ A single 400 body MIXES both. Honouring the distinction is what keeps the
 * editor from painting a field red for something ML fixed on its own (a
 * normalized attribute value, an auto-added AGE_GROUP, mandatory ME2 adoption).
 */
export const mlCausaTipoSchema = z.enum(['error', 'warning']);
export type MlCausaTipo = z.infer<typeof mlCausaTipoSchema>;

/** Named members of {@link mlCausaTipoSchema} (`delfrance/prefer-schema-enum`). */
export const ML_CAUSA_TIPO = {
  erro: 'error',
  aviso: 'warning',
} as const satisfies Record<string, MlCausaTipo>;

/**
 * One entry of Mercado Livre's `cause[]` on a rejected item write, parsed and
 * already resolved to the control that can fix it.
 *
 * The wire shape is documented — `{department, cause_id, type, code,
 * references[], message}` (ML developers site, *Guia para produtos →
 * Validações*). It is NOT universal: a 403 carries no `cause` at all and other
 * endpoints spell it `causes`, so the parser
 * (`apps/mercado-livre/lib/marketplace/core/publishFalhas.ts`) is deliberately
 * tolerant and this schema keeps every field optional but `mensagem`.
 */
export const mlCausaSchema = z
  .object({
    /** ML `code` — the dotted validation code (`item.attributes.missing_required`). */
    code: z.string().nullable().default(null),
    /** ML `cause_id`. */
    causaId: z.number().int().nullable().default(null),
    tipo: mlCausaTipoSchema.nullable().default(null),
    /** ML `department` — which ML area raised the validation. */
    departamento: z.string().nullable().default(null),
    /** ML `message`, verbatim and untranslated. */
    mensagem: z.string(),
    /** ML `references[]`, verbatim (`item.attributes[0]`, `shipping.modes`). */
    referencias: z.array(z.string()).default([]),
    /**
     * The listing-form controls `referencias` resolved to — see
     * {@link ML_CAUSA_CAMPO} and {@link campoAtributo} for the vocabulary.
     *
     * ⚠️ Resolved on the SERVER, at the moment of failure, because an ML
     * reference can be POSITIONAL (`item.attributes[3]`) and the index counts
     * the payload we sent — which carries the derived attributes (`WEIGHT`,
     * `SELLER_PACKAGE_*`, `SIZE_GRID_ID`, `SELLER_SKU`) that `publishCore`
     * strips before the editor ever sees them. Index 3 in the payload is not
     * index 3 in the form, and only the publisher holds the payload.
     *
     * Empty is the SAFE default, not a failure: a cause nothing maps to is
     * rendered above the form instead of pinned to the wrong control.
     */
    campos: z.array(z.string()).default([]),
  })
  .passthrough();
export type MlCausa = z.infer<typeof mlCausaSchema>;

/**
 * The fixed listing-form keys {@link mlCausaSchema}'s `campos` can carry.
 * Attribute rows are dynamic — see {@link campoAtributo}.
 */
export const ML_CAUSA_CAMPO = {
  title: 'title',
  descricao: 'descricao',
  categoryId: 'category_id',
  listingTypeId: 'listing_type_id',
} as const;

/**
 * An attribute-grid row key. Deliberately the SAME spelling `fieldForPath`
 * already produces in `apps/web/lib/mercado-livre/publishIssues.ts`, so the
 * pre-flight (422) and ML-rejection paths address one control vocabulary.
 */
export function campoAtributo(id: string): string {
  return `attributes.${id}`;
}

/**
 * One active Mercado Livre MODERATION on a listing — why ML paused, penalised or
 * removed it, and what (if anything) fixes it.
 *
 * The wire shape is `GET /moderations/last_moderation/{item_id}-ITM` (ML
 * developers site, *Moderações → Gerenciar moderações*), whose entries carry
 * `{name, id, date_created, evidences[], wordings[]}`. The mapper
 * (`apps/mercado-livre/lib/marketplace/anuncios/moderacoes.ts`) is deliberately tolerant:
 * ML's own docs spell the evidence key BOTH `evidences` and `evidence` on
 * different pages, and several documented responses carry no `wordings` at all.
 *
 * ⚠️ This is NOT {@link mlCausaSchema} and must not be folded into it. A causa is
 * a PAYLOAD validation failure ML answered a write with; a moderação is a POLICY
 * verdict ML reached on its own, it can sit on a listing that is still `active`,
 * and its two texts are addressed to a human rather than to a form control.
 */
export const mlModeracaoSchema = z
  .object({
    /** ML `name` — the filter that fired (`POOR_QUALITY_THUMBNAIL`, `DENYLIST`). */
    nome: z.string().nullable().default(null),
    /**
     * ML `date_created`, VERBATIM.
     *
     * ⚠️ Deliberately a string, never a parsed instant. ML sends TWO formats for
     * this one field — `2021-04-14T10:47:05.270-0400` (offset-bearing) and
     * `2022-10-25 15:57:46.0` (space-separated, NO zone) — so any single parse is
     * wrong for the other, and a zone-less value read on a server whose ambient
     * timezone differs answers hours out (`delfrance/no-lossy-date-parse`,
     * `delfrance/no-ambient-timezone`). Presentation formats it, or does not.
     */
    dataCriacao: z.string().nullable().default(null),
    /**
     * `wordings[type=REASON].value` — WHY the listing was moderated, in the
     * account's language.
     *
     * ⚠️ NULL means "ML moderated this and supplied no text", NOT "no
     * moderation". It is not the same null as {@link mlModeracaoSchema.shape.remedio}:
     * that one says a fix does not exist, this one says the explanation is
     * missing while {@link mlModeracaoSchema.shape.nome} still names the filter
     * that fired. A reader must render the `nome`/`secoes` it does have rather
     * than treat the entry as empty.
     *
     * Nullable rather than required because the alternative was worse: dropping
     * such an entry stores `moderacoes: []`, which on disk is byte-identical to
     * a healthy listing and to ML's 404 — recording "not moderated" about a
     * listing ML just told us IS moderated. That is exactly the state the 404
     * narrow and the transient rethrow exist to prevent, and it must not be
     * reintroduced here. ⚠️ Do NOT fall back to `nome` to fill this: a raw
     * `POOR_QUALITY_THUMBNAIL` shown where the operator expects ML's prose reads
     * as a translated reason and is not one.
     *
     * An entry with NEITHER `motivo` nor `nome` genuinely says nothing and is
     * dropped by the mapper — the schema does not refine that, so the mapper is
     * the gate.
     */
    motivo: z.string().nullable().default(null),
    /**
     * `wordings[type=REMEDY].value` — HOW to fix it.
     *
     * ⚠️ NULL means UNRECOVERABLE, not "unknown". ML's docs are explicit that a
     * removed listing (`under_review` + `forbidden`, e.g. `DENYLIST`) returns a
     * REASON and no REMEDY *because there is no way back*. A reader must not
     * offer a fix here — inventing one sends the operator to edit a listing that
     * can never be reactivated.
     */
    remedio: z.string().nullable().default(null),
    /** `evidences[].section_name` — `pictures` | `title` | `category` | `item`. */
    secoes: z.array(z.string()).default([]),
    /** `evidences[].text_matched` — the offending value (a picture id, a phrase). */
    evidencias: z.array(z.string()).default([]),
  })
  .passthrough();
export type MlModeracao = z.infer<typeof mlModeracaoSchema>;

/**
 * The `sub_status` values that mean "ML has a moderation on this listing".
 *
 * Assembled from the status/substatus/tag table in *Gerenciar moderações* plus
 * the two companion pages, *Moderações com pausa* and *Moderações de imagens*:
 *
 *  | status         | sub_status / tag                      |
 *  |----------------|---------------------------------------|
 *  | `under_review` | waiting_for_patch · forbidden · held  |
 *  |                | pending_documentation · suspended     |
 *  |                | suspended_for_prevention · warning    |
 *  |                | picture_downloading_pending           |
 *  | `paused`       | moderation_penalty                    |
 *  |                | picture_download_pending              |
 *  | `active`       | poor_quality_thumbnail · moderation_penalty |
 *  | `closed`       | moderation_penalty                    |
 *
 * ⚠️ Both `picture_download_pending` and `picture_downloading_pending` are here
 * on purpose. They are not a typo of one another — ML's pages use the first for
 * the `paused` case and the second for the `under_review` one, and normalising
 * them to a single spelling would miss whichever page is right.
 *
 * ⚠️ `active` earns a place in this table, which is what makes moderation a poor
 * fit for `errors`: a `poor_quality_thumbnail` listing is LIVE and sendable, so
 * the stock re-arm gate would have cleared the diagnosis on the same write that
 * produced it.
 *
 * ⚠️ A `ReadonlySet<string>`, deliberately NOT a `z.enum`. `sub_status` is
 * `z.string()` precisely so an ML value we have not catalogued still parses (see
 * the field below), and {@link precisaConsultarModeracao}'s `under_review` arm
 * exists to catch exactly those. An enum here would reject the unknown value on
 * the way in and defeat both.
 */
const MODERATION_SUB_STATUS: ReadonlySet<string> = new Set([
  'moderation_penalty',
  'poor_quality_thumbnail',
  'picture_download_pending',
  'picture_downloading_pending',
  'waiting_for_patch',
  'forbidden',
  'held',
  'pending_documentation',
  'suspended',
  'suspended_for_prevention',
  'warning',
]);

/**
 * Does ML's own reading of this listing say a moderation exists?
 *
 * `under_review` qualifies on the STATUS alone: ML's docs put every one of its
 * substatuses in the moderation table, and a listing under review with a
 * sub_status we have not catalogued is exactly the case where the operator most
 * needs the reason. Everything else has to name a moderation sub_status.
 *
 * ⚠️ **Pure and total — no clock, no network, no Firestore.** That is what lets
 * it live here and be shared, and it is load-bearing in two directions:
 *
 *  - **Server** (`apps/mercado-livre`): being a predicate rather than "always
 *    fetch" is what keeps the `items` stream affordable — it fires for every
 *    change to every listing a seller owns, and a healthy one must keep costing
 *    the single `GET /items/{id}` it costs today. It is also the reason the
 *    CLEARING half of the `moderacoes` invariant is free on every path: a
 *    `false` here means any stored reason is stale, with no ML call to prove it.
 *  - **Client** (`apps/web`): it separates "ML reports a moderation nobody
 *    fetched" (`moderacoes == null` AND this predicate) from a link whose field
 *    was simply never populated — a legacy row, or one a publish/stock/price
 *    send created. Without it, `null` alone would warn on healthy listings.
 *
 * It lived in `apps/mercado-livre/lib/marketplace/anuncios/moderacoes.ts` until
 * apps/web needed it too. It cannot go back: apps/web has no dependency edge to
 * that app, and none is possible — sharing in this repo goes through packages.
 */
export function precisaConsultarModeracao(
  status: string | null | undefined,
  subStatus: readonly string[] | null | undefined,
): boolean {
  if (status === 'under_review') return true;
  return (subStatus ?? []).some((s) => MODERATION_SUB_STATUS.has(s));
}

/**
 * Has Mercado Livre REMOVED this listing for good? (#1226)
 *
 * ⚠️ **`forbidden` alone, and the narrowness is the whole content of this
 * predicate.** ML's status/substatus table (*Gerenciar moderações*) gives
 * `under_review` six substatuses and only this one says the listing is gone:
 * *"Item desativado pelo Mercado Livre. Substitui o status Inactive."* The
 * others describe a listing ML has not finished with, and every one of them is a
 * listing an operator can still save —
 *
 *  - `waiting_for_patch` — ML names the fix; editing reactivates it;
 *  - `held` — *"Inativo. Em revisão pelo Mercado Livre"*, ML is still deciding;
 *  - `pending_documentation` — a Programa de Proteção de Marca report, answered
 *    with documents;
 *  - `suspended` / `suspended_for_prevention` — a fraud-risk suspension;
 *  - `picture_downloading_pending` — transient, resolves itself.
 *
 * Widening this set would mark a recoverable listing terminal, and TERMINAL here
 * is expensive in both directions: it drops the produto out of
 * {@link linkHasLiveListing} (and so out of both ML sweeps) and it tells the
 * operator to throw the anúncio away. The corroboration is ML's own wording
 * rather than the sub_status string: `forbidden` is the case its docs describe
 * as returning a REASON and no REMEDY *because there is no way back* — the same
 * fact {@link mlModeracaoSchema.shape.remedio} records.
 *
 * ⚠️ **Pure and total — no clock, no network, no Firestore**, for exactly the
 * reasons spelled out on {@link precisaConsultarModeracao} above: three surfaces
 * ask this identical question and must never disagree —
 * `estadoFromMlStatus` (the one writer of `estado`), the publish pre-flight
 * that refuses to `PUT` a dead item, and the produto tab that offers the
 * operator a way out. A second copy is the drift root `CLAUDE.md` names.
 *
 * ⚠️ It reads ML's RAW `status`/`sub_status`, never the derived `estado`. The
 * derivation runs through this function, so consulting `estado` here would be
 * circular — and a caller holding a stored link that predates the sync has the
 * raw pair or nothing.
 */
export function moderacaoRemoveuAnuncio(
  status: string | null | undefined,
  subStatus: readonly string[] | null | undefined,
): boolean {
  return status === 'under_review' && (subStatus ?? []).includes('forbidden');
}

/** The `under_review` substatuses ML expects the SELLER to answer. */
const SUB_STATUS_AGUARDA_VENDEDOR: ReadonlySet<string> = new Set([
  'waiting_for_patch',
  'pending_documentation',
]);

/**
 * Has Mercado Livre paused this listing until the SELLER does something?
 *
 * What `problemaDoLinkMl` reads as `parado`, so it is narrow on purpose: that
 * filter lists what a person can fix today. Of the substatuses
 * tabled above, `waiting_for_patch` (edit the listing) and
 * `pending_documentation` (send documents) are the two with an answer only the
 * seller can give. `held`, `suspended*` and `picture_downloading_pending` wait on
 * ML; `forbidden` has no way back ({@link moderacaoRemoveuAnuncio}) and wins when
 * both appear; a penalised `active` or `paused` listing is not down for review.
 *
 * Reads ML's RAW pair, pure and total, like its two siblings.
 */
export function moderacaoAguardaCorrecao(
  status: string | null | undefined,
  subStatus: readonly string[] | null | undefined,
): boolean {
  if (status !== 'under_review' || moderacaoRemoveuAnuncio(status, subStatus)) return false;
  return (subStatus ?? []).some((s) => SUB_STATUS_AGUARDA_VENDEDOR.has(s));
}

/**
 * Is this stored `produtoMercadoLivre.id` a User-Products FAMILY id rather than
 * an ML item id?
 *
 * The shapes do not overlap: a family id is ML's own numeric key
 * (`6264141844942250`), every item id is `MLB` + digits, and a UPtin id is
 * `MLBU` + digits. Under User Products the parent link's `id` is
 * `familyId ?? itemIds[0]` (`publish.ts`), so the SAME field holds either shape
 * and only its form tells them apart.
 *
 * ⚠️ Two endpoints, two failure modes, and both are silent in their own way.
 * Sending an ITEM id to `GET /sites/MLB/user-products-families/{id}` answers
 * **400** (`invalid value for id`) — noisy, recoverable. Sending a FAMILY id to
 * `GET /items/{id}` answers **404**, which every caller in this codebase reads as
 * "the listing is gone" and records as `closed` — on a family that means
 * `estado 'c'`, which fails `linkHasLiveListing`, drops the conta from
 * `produtos.integracoesComProduto` and takes the produto out of BOTH ML sweeps
 * with nothing logged. So this predicate is a REFUSAL, not a routing hint: no
 * caller may hand a family id to an item-level endpoint (#1142).
 *
 * One copy, one definition: `apps/mercado-livre` re-exports it from
 * `core/linkRefs.ts`, and {@link anuncioDoLinkMl} reads it here.
 */
export function isFamilyId(id: string): boolean {
  return /^\d+$/.test(id);
}

/** Which kind of link document: `produtoMercadoLivre` or `variacaoMercadoLivre`. */
export type OrigemLinkMl = 'pai' | 'membro';

/** Where a link document lives. For a `membro`, `produtoId` is the CHILD produto. */
export interface DocumentoLinkMl {
  readonly origem: OrigemLinkMl;
  readonly produtoId: string;
  readonly linkDocId: string;
}

/**
 * The ML item id this link speaks for, or `null`: a draft, a legacy variation
 * row (no `itemId`: it is not a listing), or a parent holding a FAMILY id.
 *
 * ⚠️ A parent also has no say about an item one of its member links holds. That
 * takes a read, so it is the caller's to check.
 */
export function anuncioDoLinkMl(
  origem: OrigemLinkMl,
  link: Readonly<Record<string, unknown>>,
): string | null {
  const id = origem === 'pai' ? link.id : link.itemId;
  return typeof id !== 'string' || id === '' || isFamilyId(id) ? null : id;
}

/**
 * The produto whose screen has the Mercado Livre tab, and the parent link its
 * "Reverificar" takes. A member's are its PARENT's.
 */
export function donoDoLinkMl(
  documento: DocumentoLinkMl,
  link: Readonly<Record<string, unknown>>,
): { produtoId: string; linkDocId: string | null; sku: string | null } {
  const sku = typeof link.sku === 'string' && link.sku !== '' ? link.sku : null;
  if (documento.origem === 'pai') {
    return { produtoId: documento.produtoId, linkDocId: documento.linkDocId, sku };
  }
  const pai = parseProdutoMercadoLivreOuterRef(link.produtoMercadoLivreOuterRef);
  return {
    produtoId: pai?.produtoId ?? documento.produtoId,
    linkDocId: pai?.linkId ?? null,
    sku,
  };
}

/**
 * Outcome of the last per-SKU fiscal registration with ML's Faturador
 * (`items/fiscal_information`, #745): `enviado` (registered and linked),
 * `omitido` (deliberately not sent — the reason says which data is missing),
 * `erro` (ML refused, or the call failed).
 */
export const estadoDadosFiscaisMlSchema = z.enum(['enviado', 'omitido', 'erro']);
export type EstadoDadosFiscaisMl = z.infer<typeof estadoDadosFiscaisMlSchema>;

/** Named members of {@link estadoDadosFiscaisMlSchema}. */
export const ESTADO_DADOS_FISCAIS_ML = {
  enviado: 'enviado',
  omitido: 'omitido',
  erro: 'erro',
} as const satisfies Record<string, EstadoDadosFiscaisMl>;

/**
 * The fiscal-registration record, spread into BOTH link schemas: onto the
 * parent `produtoMercadoLivre` link for a simple item, onto the child's
 * `variacaoMercadoLivre` link for a legacy variation or a User-Products member —
 * one fiscal SKU per ERP produto that carries a `SELLER_SKU`.
 *
 * ⚠️ FLAT scalars on purpose: these are written through `update()`-backed
 * patches and `assertFlatUpdatePatch` throws on a nested object.
 *
 * ⚠️ One writer — `enviarDadosFiscais` in `apps/mercado-livre` — and every value
 * is derived from the calls that same run just made, so there is nothing to
 * lose a race with (root `CLAUDE.md` rule 7, tier 0): a concurrent publish
 * writes its own equally true outcome. `.nullable().optional()` because the
 * client never writes them and every link that predates #745 lacks them.
 *
 * `dadosFiscaisSku` + `dadosFiscaisItemId` + `dadosFiscaisVariationId` record
 * the SKU ↔ item (↔ legacy variation) LINK ML
 * confirmed; while both still match, a re-send skips the link call.
 * `podeFaturar` is ML's own `can_invoice` answer — `null` when never asked or
 * when the read failed, never a guessed `false`.
 */
const dadosFiscaisMlFields = {
  dadosFiscaisEstado: estadoDadosFiscaisMlSchema.nullable().optional(),
  /** pt-BR: why it was `omitido`, or ML's message when it was an `erro`. */
  dadosFiscaisMotivo: z.string().nullable().optional(),
  dadosFiscaisSku: z.string().nullable().optional(),
  dadosFiscaisItemId: z.string().nullable().optional(),
  /**
   * The legacy `variations[].id` the SKU was linked with, as text; `null` for a
   * simple item or a User-Products member. Part of the skip key: a legacy
   * variation ML recreated keeps its SKU and its item but gets a NEW id, and a
   * link left naming the dead one is invisible to every later run.
   */
  dadosFiscaisVariationId: z.string().nullable().optional(),
  dadosFiscaisEm: millisSinceEpoch().nullable().optional(),
  podeFaturar: z.boolean().nullable().optional(),
};

/** `produtos/{id}/produtoMercadoLivre/{docId}` — the listing link doc. */
export const produtoMercadoLivreLinkSchema = z
  .object({
    /** Canonical `documents/integracao/<id>` path to the owning integracao. */
    contaOuterRef: outerRefSchema,
    channels: z.array(z.string()).default(['marketplace']),
    estado: estadoPublicacaoMlSchema.default('r'),

    /**
     * Raw ML listing `status` (`active`/`paused`/`closed`/…) and `sub_status`
     * (`deleted`/`suspended`/`freezed`/`out_of_stock`/…), stamped on import +
     * the `items` status-sync (#440). `estado` is the derived short code; these
     * keep the raw values so a product-maintenance bot can filter by ML status.
     * Additive/nullable: the migrated corpus simply lacks the keys and nothing
     * outside this repo reads these docs. No rules change — the generated
     * ruleset covers this collection through the parent produto's permissions.
     */
    status: z.string().nullable().default(null),
    sub_status: z.array(z.string()).nullable().default(null),

    /**
     * ML item id — null until the first successful publish.
     *
     * ⚠️ Under {@link isUserProductModel} this is `familyId ?? itemId`, NOT
     * reliably a family id. Both writers fall back to the item when ML omits
     * `family_id` (publish, import), and the UPtin takeover sets the flag on an
     * existing link WITHOUT touching this field — so a migrated listing keeps the
     * `MLB…` it already had. A reader that assumes one shape hands the other to
     * the wrong ML endpoint, which answers 400, not 404; `resolveAnuncioUrl` in
     * apps/mercado-livre is the worked example.
     */
    id: z.string().nullable().default(null),

    /**
     * ML's `user_product_id` (`MLBU…`) for this listing — the STOCK identity on
     * a multiorigin (`warehouse_management`) conta, where `PUT /items`
     * `available_quantity` is ignored and stock moves through
     * `PUT /user-products/{id}/stock/type/seller_warehouse` (#706).
     *
     * ⚠️ Distinct from {@link id} above, which is `familyId ?? itemId` under
     * User Products. A User Product describes a product at VARIATION level, so a
     * family's members each have their own — the parent link's value is only
     * meaningful for a listing with no children.
     *
     * Nullable and self-healing: it is stamped wherever the fetched ML item is
     * already in hand (import, publish, the items status-sync), and the stock
     * send resolves it lazily with the `getItem` it already has a seam for, then
     * folds the answer into the writeback it was going to make anyway. So a link
     * predating #706 costs one extra ML read ONCE, and no backfill.
     *
     * ⚠️ Null on every legacy `variations[]` child — ML variation objects carry
     * no `user_product_id`, only UP members (each its own item) do.
     */
    userProductId: z.string().nullable().default(null),
    sku: z.string().nullable().default(null),
    // ML plain-text descriptions run to ~50k; the old 10000 cap was a Flutter
    // FORM validator the deployed backend never enforced, so a re-import/re-publish
    // that spreads a migrated link must not fail strict-write validation on a
    // long stored descricao. Match the real ML limit.
    descricao: z.string().max(50000).nullable().default(null),

    site_id: z.string().default('MLB'),
    title: z.string().min(1),
    /**
     * ML's category for this listing (`MLB…`).
     *
     * ⚠️ CREATE-ONLY on the wire: `buildItemPayload` sends it only on the
     * `POST /items` that creates the listing, never on an update. So before the
     * first publish it is the operator's choice, and from then on it is ML's:
     * Mercado Livre recategorizes listings on its own (automatic
     * recategorization, splits of its category tree) and reports it only as an
     * ordinary `items` notification (#847). Every writer after the create
     * therefore stores ML's own value — publish (ML's echo), the importer, the
     * `items` sync and "Reverificar anúncio", the last two fill-only. A
     * published listing's stored value is what the size-chart binding and a new
     * UP member's `POST /items` read; an operator edit there reaches ML nowhere.
     *
     * Under User Products this is the FAMILY's category, folded from its
     * members' own `category_id` by unanimity — see the member schema below.
     */
    category_id: z.string().nullable().default(null),
    condition: z.enum(['new', 'used']).default('new'),
    listing_type_id: z.string().nullable().default(null),

    crossdocking: z.number().int().min(0).nullable().default(null),
    freteGratis: z.boolean().default(false),
    precoPublicado: z.number().nullable().default(null),
    tarifaFrete: z.number().nullable().default(null),
    comissao: z.number().nullable().default(null),

    isUserProductModel: z.boolean().default(false),
    /** When UPtin splits a legacy listing, each resulting family republishes its own linked members. */
    uptinSomenteMembros: z.boolean().nullable().optional(),
    video_id: z.string().nullable().default(null),
    attributes: z.array(mlAttributeWireSchema).nullable().default(null),

    /** Publish errors — Flutter writes this key even when null. */
    errors: z.array(z.string()).nullable().default(null),

    /**
     * Structured detail behind {@link errors} — ML's `cause[]` parsed and
     * resolved to form controls. Additive and nullable, handled exactly like
     * `status`/`sub_status` above: the migrated corpus carries neither key, so
     * our reader takes the `null` default. `errors` keeps its `string[]` wire
     * type because that is the shape already stored in the corpus.
     *
     * ⚠️ Cleared EVERYWHERE `errors` is cleared (publish success, the stock
     * writeback, `itemsStatusSync`, `reverificarAnuncio`, import). A surviving
     * entry paints a red field on a listing that is already healthy — which is
     * worse than no detail at all, because it is indistinguishable from a real
     * rejection.
     */
    causas: z.array(mlCausaSchema).nullable().default(null),

    /**
     * ML's ACTIVE moderations on this listing — the policy verdict behind a
     * `pausado`/`em revisão` the operator would otherwise see with no
     * explanation at all (#1087). Additive/nullable, invisible to the Flutter
     * reader exactly like `status`/`sub_status`/`causas` above.
     *
     * ⚠️ It does NOT ride the `errors`/`causas` clearing rule, and the difference
     * is the reason it is a separate field. Those two are cleared only once
     * `podeEnviarEstoque(...).enviar` — deliberately, so a `closed`/`under_review`
     * listing KEEPS its diagnosis. A moderação needs the opposite on both sides:
     * it must SURVIVE on a listing ML still calls `active` (that is exactly the
     * `poor_quality_thumbnail` case — live, but losing exposure), and it must
     * VANISH the moment ML stops reporting one, even mid-review. Sharing `errors`
     * would have wiped the first case on the very write that set it.
     *
     * ⚠️ The invariant that replaces that rule: `moderacoes` is written in the
     * SAME patch as the `status`/`sub_status` it explains — never on its own,
     * never left behind by a writer that moved the status. A reason outliving the
     * state it explains is what that prevents, and it matters because a stale
     * moderação on a healthy listing is indistinguishable from a real one.
     *
     * ⚠️ It holds UNCONDITIONALLY in the direction that produces that bug. Every
     * writer can tell from the item's own `status`/`sub_status` whether ML is
     * reporting a moderation at all (`precisaConsultarModeracao`, a pure
     * predicate), so a listing ML calls healthy is written `[]` with no ML call —
     * the stale reason is cleared for free, on every path, including the mass
     * import that deliberately skips the lookup.
     *
     * ⚠️ It is QUALIFIED in the other direction, and the qualification is the
     * third value: `null` means **"never asked"**, distinct from `[]` = "asked,
     * ML reported none". A writer that could not or would not ask about a
     * genuinely moderated listing omits the key rather than inventing `[]`, so
     * the stored value stands. Both cases are the importer's: the mass path
     * (`lerModeracoes: false`) and a `/moderations` call that failed. Both
     * self-heal through the `items` webhook or "Reverificar anúncio". Collapsing
     * `null` into `[]` would record "not moderated" about a listing nobody asked
     * about — on disk byte-identical to a healthy one, which is the exact state
     * the 404-is-data narrow and the transient rethrow exist to prevent.
     * `applyMemberStatusAndFold` relies on the same three-valued contract.
     *
     * ⚠️ **Only ML's own answer may touch this field — never a caller's success.**
     * Two groups qualify (#1252). A writer that ASKED — `itemsStatusSync`,
     * `reverificarAnuncio`, the importer — may write any value. A writer that
     * merely holds a fresh `status`/`sub_status` may write `[]` and nothing
     * else, because {@link precisaConsultarModeracao} is pure: when it reports
     * no moderation, that IS ML's verdict, obtained for free. That is publish,
     * the UP member publish, the stock send — on both its success writeback and
     * its terminal-4xx verification path — and the price send, which otherwise
     * omit the key.
     * It is NOT in `clearFalha()`, and that omission is deliberate: `errors`/`causas` record
     * OUR failed write, which a later success invalidates, but a moderação is
     * ML's verdict and nothing we do lifts it. The stock writeback calls
     * `clearFalha()` after a successful `PUT /items` — and a
     * `poor_quality_thumbnail` listing is `active` and takes stock updates WHILE
     * moderated, so clearing there would erase a live, still-true reason and
     * show a clean listing that is really still penalised. Hiding a real problem
     * is worse than the bug this field fixes.
     *
     * ⚠️ An ARRAY, not a nested object, and not only because ML returns one:
     * `mergeIfExists` is `update()`-backed and `assertFlatUpdatePatch` throws a
     * `TypeError` on a nested plain object in a patch. Arrays pass.
     */
    moderacoes: z.array(mlModeracaoSchema).nullable().default(null),

    ultimaModificacao: millisSinceEpoch().nullable().default(null),
    dataCadastro: millisSinceEpoch().nullable().default(null),

    /** Simple item only — see {@link dadosFiscaisMlFields}. */
    ...dadosFiscaisMlFields,
  })
  .passthrough();
export type ProdutoMercadoLivreLink = z.infer<typeof produtoMercadoLivreLinkSchema>;

/**
 * `produtos/{childId}/variacaoMercadoLivre/{docId}` — a variation link doc,
 * saved UNDER the variation child produto (old `VariacoesML`).
 */
export const variacaoMercadoLivreLinkSchema = z
  .object({
    /** Local stock-send failure only (#1285). Null/absent delegates to ML status.
     * Never a membership signal or an input to the family's lifecycle fold.
     */
    estado: estadoPublicacaoMlSchema.nullable().default(null),
    errors: z.array(z.string()).nullable().default(null),
    causas: z.array(mlCausaSchema).nullable().default(null),
    /** ML variation id (legacy model) — null until published. */
    id: z.number().int().nullable().default(null),
    /** ML item id (User-Products model) — each variation is its own item. */
    itemId: z.string().nullable().default(null),
    /**
     * ML's `user_product_id` (`MLBU…`) for THIS member — the stock identity on a
     * multiorigin (`warehouse_management`) conta (#706). See the parent link's
     * field of the same name for the protocol.
     *
     * ⚠️ Null on a legacy `variations[]` child and it will stay null: an ML
     * variation object carries no `user_product_id`, only a UP member (which is
     * its own item) does — exactly like {@link itemId} beside it. The stock send
     * treats a null as "resolve it from ML, or skip this listing and say so",
     * never as "send zero".
     */
    userProductId: z.string().nullable().default(null),
    /**
     * ML's `category_id` for THIS member's item, as last observed (#847).
     *
     * Under User Products each member is its own item, and Mercado Livre can
     * recategorize items on its own. The FAMILY's category — on the parent link,
     * where the size-chart binding and every new member's `POST /items` read it
     * — is folded from these by unanimity of the LIVE members
     * (`foldFamilyCategoria`), so one member's reading never speaks for the
     * family alone, and an ended member's stale value never vetoes the rest.
     *
     * Written fill-only by the surfaces that read the member's item (the `items`
     * sync, "Reverificar anúncio", the status change): a reading that omitted
     * the field never nulls a stored one. Null on every member link written
     * before #847, which the fold reads as "not learned", never as a vote.
     */
    category_id: z.string().nullable().default(null),
    /**
     * Does THIS member's ML item carry the parent-sku custom characteristic
     * (`ML_ATTR_SKU_PAI_NOME`)? #1400.
     *
     * ⚠️ It records a fact about ONE ML item, not a preference, and it lives on
     * the MEMBER rather than on the família's parent link for two reasons that
     * are really the same reason — the parent link is written once, at the end,
     * from a value read at the beginning:
     *
     *  - a fan-out that fails on member 2 has already created member 1 WITH the
     *    characteristic. `writeMemberLink` persists each member the moment ML
     *    confirms it, so the fact survives the failure and the retry sends the
     *    characteristic to the remaining members instead of creating them
     *    without it beside a sibling that has it — a família SPLIT that no later
     *    publish could repair;
     *  - a parent-level flag would be a read-modify-write across every ML round
     *    trip, so a concurrent publish that read `false` first could store it
     *    over a `true` (root `CLAUDE.md` rule 7). Here the value is decided by
     *    what THIS call just sent for THIS member, so there is nothing to lose a
     *    race with — tier 0, not a guard.
     *
     * ⚠️ Written `true` only; never `false` on an update. The characteristic's
     * NAME feeds ML's family-id hash, so its presence must be uniform across a
     * família and nothing can strip it from an item that has it — the key is
     * OMITTED when this publish did not send it, leaving whatever is stored
     * standing, the same three-valued discipline `moderacoes` uses. A member
     * created without it takes the schema default here.
     */
    skuPaiAtributo: z.boolean().default(false),
    /**
     * Canonical `documents/integracao/<id>` path to the owning integracao —
     * the same denorm the PARENT link has carried all along (#920).
     *
     * NOT in the Flutter wire shape: `VariacoesML` never had it, so the conta
     * was only reachable by dereferencing `produtoMercadoLivreOuterRef` and
     * reading the parent link's own `contaOuterRef`. That hop is a second read
     * on every event and it fails outright once the parent link is gone —
     * `pruneMigratedSource` deletes parent and child links in ONE batch — which
     * makes it unusable as the sole conta source for a link-driven trigger.
     *
     * `.nullable()` because rows imported from the legacy project arrive
     * without it; `tools/migrations/src/2026-08-ml-integracoes-com-produto`
     * backfills them from the parent link, and only then may
     * `onVariacaoMercadoLivreLinkChanged`'s fallback hop be deleted.
     */
    contaOuterRef: outerRefSchema.nullable().default(null),
    /** Canonical `documents/produtos/<childId>` path to the variation child. */
    produtoVariacaoOuterRef: outerRefSchema,
    /** Canonical `documents/produtos/<id>/produtoMercadoLivre/<docId>` path. */
    produtoMercadoLivreOuterRef: outerRefSchema,
    sku: z.string().nullable().default(null),
    attributes: z.array(mlAttributeWireSchema).nullable().default(null),

    /**
     * Raw ML `status` / `sub_status` for THIS member's own item, as last observed
     * by publish, import or the `items` status-sync.
     *
     * Under User Products each member is its own ML item with its own lifecycle,
     * but ML exposes no family-level status — so the family's `estado` on the
     * PARENT link can only be a summary folded from these. Without them the fold
     * would have to `GET /items/{id}` once per member on every notification.
     * Null means never observed, which is NOT the same as closed: a null must
     * never be able to push a family to `cancelado`.
     *
     * These observations and the local stock-error `estado` are deliberately
     * ignored by `variacaoLinkHasListing`: neither changes membership or adds
     * fan-out to `onVariacaoMercadoLivreLinkChanged` (#1285).
     *
     * Additive/nullable, and the generated ruleset covers this collection through
     * the loose pass-through domain in `subcollections.ts` (gated by the parent
     * produto's permissions), so no rules change — same as the parent's pair.
     */
    status: z.string().nullable().default(null),
    sub_status: z.array(z.string()).nullable().default(null),

    /**
     * ML's active moderations on THIS member's own item, recorded beside the
     * raw status they explain and for the same reason (#1087).
     *
     * Under User Products a moderação is per ITEM, so it lands here first and the
     * PARENT link takes the fold's WINNER — the same member whose status won.
     * Storing it per member is what keeps that fold free: `foldFamilyStatus` reads
     * the siblings' stored values and never has to `GET` a moderation per member.
     *
     * ⚠️ Same rule as the parent's copy, third value included: written in the
     * SAME patch as this member's `status`/`sub_status`, never on its own — `[]`
     * when ML was asked and reported none, and `null` ("never asked") omitting
     * the key so whatever was stored stands.
     *
     * ⚠️ A LEGACY `variations[]` member never gets one, exactly as it never gets
     * a `status`. It is not a listing of its own — it has no ML item id, no
     * lifecycle and therefore nothing for ML to moderate — so every writer of a
     * legacy member link (the importer, #707's phantom prune) leaves whatever was
     * stored alone rather than writing `[]`. Only the User-Products branch, where
     * a member IS its own item, ever populates this.
     */
    moderacoes: z.array(mlModeracaoSchema).nullable().default(null),

    /** This child's own fiscal SKU — see {@link dadosFiscaisMlFields}. */
    ...dadosFiscaisMlFields,
  })
  .passthrough();
export type VariacaoMercadoLivreLink = z.infer<typeof variacaoMercadoLivreLinkSchema>;

/**
 * The estados that mean "there is no listing at the other end of this link any
 * more" — the two ways an ML listing ends, and the only two.
 *
 * ⚠️ ONE definition, because the question is asked in three places that must
 * agree: {@link linkHasLiveListing}, which drives
 * `produtos.integracoesComProduto` and therefore both sweeps' coverage. Keeping
 * the fold named prevents callers from treating only bare `'c'` as terminal.
 *
 * They stay DISTINCT estados despite folding together here — see
 * {@link ESTADO_PUBLICACAO_ML}: `cancelado` is the seller closing a listing,
 * `removidoPorModeracao` is ML removing it, and only the second one leaves the
 * operator with a produto to rescue.
 */
const ESTADOS_ENCERRADOS: ReadonlySet<string> = new Set<string>([
  ESTADO_PUBLICACAO_ML.cancelado,
  ESTADO_PUBLICACAO_ML.removidoPorModeracao,
]);

/**
 * Is this stored `estado` one where the ML listing is over? See
 * {@link ESTADOS_ENCERRADOS}. Loose input for the same reason its callers are:
 * they hold raw `snap.data()` payloads, not parsed schemas.
 */
export function estadoEncerraAnuncio(estado: unknown): boolean {
  return typeof estado === 'string' && ESTADOS_ENCERRADOS.has(estado);
}

/**
 * Does this PARENT link doc represent a listing the produto's conta still holds?
 *
 * This is the membership predicate behind `produtos.integracoesComProduto` — the
 * anchor pre-filter both ML sweeps start from (`bulkEstoquePlan.fetchStockFamilies`
 * S1, `precoPlan.fetchPrecoPage`). It reproduces the semantics the old
 * retired legacy binding carried, so moving maintenance into a trigger (#920)
 * is not also a behaviour change: membership starts after publish/import returns
 * an ML item id and ends when the link reaches a terminal state.
 *
 * ⚠️ Cancelling does NOT delete the link doc — `itemsStatusSync` merges
 * `estado: 'c'` and the doc survives with its `id` intact. A trigger keyed on
 * document deletion would therefore never remove anything and the array would go
 * append-only, which is exactly the failure #431's lock 2 describes. Hence the
 * `estado` term. The same is true of a moderation removal (#1226), which merges
 * `estado: 'rm'` and likewise leaves the doc — with its now-dead `id` — in place
 * for the operator to act on.
 *
 * ⚠️ A `false` here is a produto DROPPED from both sweeps, and
 * `integracoesComProduto`'s docblock is explicit that a false negative is a
 * SILENT stock + price outage while a false positive costs one skipped row. So
 * the set stays exactly the two estados that are terminal on ML's side, never
 * anything merely unsendable: `'E'`, `'am'`, `'pa'`, `'v'` all stay live.
 *
 * Deliberately loose input: callers hold raw `event.data.*.data()` payloads and
 * migration snapshots, never parsed schemas.
 */
export function linkHasLiveListing(link: Record<string, unknown> | null | undefined): boolean {
  if (link == null) return false;
  if (typeof link.id !== 'string' || link.id.length === 0) return false;
  return !estadoEncerraAnuncio(link.estado);
}

/**
 * The integração doc id a stored Mercado Livre link belongs to, or `null`: the
 * `integracoesComProduto` anchor's CONTA reader, {@link contaIdFromRef} over the
 * link's OWN `contaOuterRef`, paired with {@link linkHasLiveListing} on a parent
 * link and {@link variacaoLinkHasListing} on a variation link.
 *
 * The app's binding (`apps/mercado-livre/lib/marketplace/anuncios/integracoesComProduto.ts`)
 * hands it to the shared anchor plan. It lives here, beside the two predicates,
 * so a `tools/migrations` script — which cannot import an app — reads the same
 * copy (the Loja Integrada anchor census does).
 *
 * ⚠️ **No parent hop.** A variation link stored without its own `contaOuterRef`
 * reads `null` here. Inside the app, every conta comparison on a variation link
 * goes through `resolverContaRefDaVariacao`, which follows
 * `produtoMercadoLivreOuterRef` to the parent link; this reader never does.
 *
 * ⚠️ `contaOuterRef` is THIS channel's field. Shopee's is
 * `contaProdutoShopeeOuterRef` and Loja Integrada's `contaLojaIntegrada`: one
 * identifier apart, so a doc carrying only one of those reads `null` here.
 *
 * Total and non-throwing over a raw document, because `contaIdFromRef` is.
 *
 * Equal (⇒ `'C1'`): `'documents/integracao/C1'` ≡ `'integracao/C1'` ≡
 * `'/documents/integracao/C1'`. Distinct: another conta's ref reads as THAT
 * conta; another collection's ref, the ref inside an array, and a doc carrying
 * ONLY another channel's conta field ⇒ `null`.
 */
export function contaDoLinkMercadoLivre(link: Record<string, unknown>): string | null {
  return contaIdFromRef(link.contaOuterRef);
}

/** The two directions the operator can move a published listing's status. */
export const ACAO_STATUS_ANUNCIO = {
  pausar: 'pausar',
  reativar: 'reativar',
} as const satisfies Record<string, AcaoStatusAnuncio>;
export type AcaoStatusAnuncio = 'pausar' | 'reativar';

/** ML's `status` for each action's TARGET — what `PUT /items/{id}` receives. */
export const STATUS_ML_DA_ACAO: Record<AcaoStatusAnuncio, 'paused' | 'active'> = {
  pausar: 'paused',
  reativar: 'active',
};

/**
 * Which status action this stored link supports right now — or `null` for none.
 *
 * ⚠️ **Pure and total — no clock, no network, no Firestore**, which is the whole
 * reason it lives here rather than in whichever surface needed it first. Two
 * surfaces ask the identical question and must never disagree:
 *
 *  - **Client** (`apps/web`) — whether the produto's Mercado Livre tab renders
 *    "Pausar anúncio", "Reativar anúncio", or no control at all.
 *  - **Server** (`apps/mercado-livre`) — whether `anuncioStatus.ts` sends a
 *    `PUT /items/{id}` or refuses locally.
 *
 * A second copy would be the failure `precisaConsultarModeracao` (#1239) and
 * `clienteIdentity` (#786) were extracted to avoid: an operator offered a button
 * the backend refuses, or a backend refusing what the UI presents as available.
 *
 * The rungs, in order:
 *
 *  - **Never published** (`id` absent or `''`) → `null`. There is no ML listing
 *    to move. `''` counts as never published, matching the backend's own
 *    `link.id !== ''` test — the schema permits it and the migrated corpus has it.
 *  - **Ended** (`estado 'c'` or `'rm'`) → `null`. `closed` is TERMINAL on ML: a
 *    closed listing cannot be reopened, so both actions would only earn a 400.
 *    A moderation removal (#1226) is terminal in the stronger sense — ML took
 *    the listing down and published no remedy — so the same answer, and for the
 *    same reason, through {@link estadoEncerraAnuncio}.
 *    ⚠️ The `'rm'` half is not redundant with the `under_review` arm below, even
 *    though both answer `null` today. It is what lets `anuncioStatusManual`'s
 *    `motivoRecusaLocal` name the refusal: without it a removed listing falls to
 *    `status-indefinido`, whose message sends the operator to "Reverificar
 *    anúncio" — a button that cannot help, because re-reading a removed listing
 *    only re-confirms it is removed.
 *  - ⚠️ **Mid-UPtin migration** (`estado 'am'`) → `null`, and this rung is
 *    checked from `estado` ABOVE the raw status, not below it. ML is rebuilding
 *    the listing as one item per variation and **404s any change to the source
 *    item** (`publishCore.ts`), and `anuncioStatus.ts`'s 404 branch records
 *    `closed` — which drops the produto out of BOTH ML sweeps for a listing that
 *    was merely migrating. The reason it cannot ride the status arm below:
 *    `stampAguardandoMigracao` writes `estado` and `ultimaModificacao` **alone**
 *    and its three call sites return immediately, so the stored `status` is left
 *    at its previous value — `'active'` for a live listing — and would answer
 *    `pausar` for exactly the population this rung exists to protect. Publish,
 *    the price planner and the stock planner all carry the same rung; this is
 *    the fourth writer, and the only one whose failure mode is a terminal write
 *    rather than a refusal.
 *  - **`status: 'paused'`** → `reativar`; **`status: 'active'`** → `pausar`.
 *  - **`under_review`, `payment_required`, and anything else NAMED** → `null`.
 *    ML is mid-decision on the listing; the operator's route back is the strip's
 *    "Reverificar anúncio", not a status write that races ML's own.
 *  - **No raw status at all** → decided from `estado`, as an **ALLOW-LIST**:
 *    only `publicado` offers `pausar` and only `pausado` offers `reativar`.
 *    ⚠️ The allow-list is the point. This branch serves the migrated corpus,
 *    which carries `estado` (the schema defaults it to `'r'`, and Flutter always
 *    wrote it) and lacks only `status`/`sub_status` — so "published" is exactly
 *    `estado 'p'`, and there is no need to guess. A deny-list here read every
 *    OTHER estado as live: `'am'`, `'v'`, `'ep'`, `'a'`, `'E'` and `'r'` all
 *    answered `pausar`, which is the same defect as the migration rung above
 *    with five more doors into it.
 *
 * Deliberately loose input: callers hold raw `snap.data()` payloads and
 * `useDocSnapshot` values, never parsed schemas.
 */
export function acaoStatusAnuncio(
  link: Record<string, unknown> | null | undefined,
): AcaoStatusAnuncio | null {
  if (link == null) return null;
  if (typeof link.id !== 'string' || link.id.length === 0) return null;
  if (estadoEncerraAnuncio(link.estado)) return null;
  // ⚠️ ABOVE the status arm, deliberately — see the rung list. `estado 'am'` is
  // written on its own, so the `status` sitting beside it is stale by
  // construction and must not be allowed to decide.
  if (link.estado === ESTADO_PUBLICACAO_ML.aguardandoMigracao) return null;

  const status = typeof link.status === 'string' && link.status !== '' ? link.status : null;
  if (status === null) {
    // The migrated corpus: `estado` present, `status`/`sub_status` absent. An
    // ALLOW-LIST, never a fallthrough — every other estado means ML has not
    // settled this listing, and offering an action there earns a 4xx at best.
    if (link.estado === ESTADO_PUBLICACAO_ML.pausado) return ACAO_STATUS_ANUNCIO.reativar;
    if (link.estado === ESTADO_PUBLICACAO_ML.publicado) return ACAO_STATUS_ANUNCIO.pausar;
    return null;
  }
  if (status === 'paused') return ACAO_STATUS_ANUNCIO.reativar;
  if (status === 'active') return ACAO_STATUS_ANUNCIO.pausar;
  // `closed` is caught above via `estado`, but a link whose raw status says
  // closed while `estado` lags must not offer an action either.
  return null;
}

/**
 * Does this VARIATION link doc represent a listing? Existence plus an ML
 * identifier — `id` in the legacy `variations[]` model, `itemId` in the
 * User-Products one, where each member child is its own item.
 *
 * ⚠️ Lifecycle and local stock-error states do not affect this predicate. A
 * parent lifecycle change must not fan out to its children, and a member's
 * stock refusal must not remove a live listing from either sweep (#1285).
 *
 * The legacy `id` is an int, but tolerate a stringified one — Flutter-written
 * rows predate the typed schema.
 */
export function variacaoLinkHasListing(link: Record<string, unknown> | null | undefined): boolean {
  if (link == null) return false;
  if (typeof link.id === 'number' && Number.isFinite(link.id)) return true;
  if (typeof link.id === 'string' && link.id.length > 0) return true;
  return typeof link.itemId === 'string' && link.itemId.length > 0;
}

/**
 * Split a `produtoMercadoLivreOuterRef` into the parent produto + link doc ids.
 * Tolerates both the canonical `documents/produtos/<id>/produtoMercadoLivre/<docId>`
 * and a bare `produtos/...`; returns null for anything else, including a ref
 * whose third segment is not the literal `produtoMercadoLivre` leaf.
 *
 * ⚠️ This is the ANCHOR resolver, and that is what makes it worth sharing.
 * A variation link doc lives under the variation CHILD produto, but every
 * catalog query filters `paiId == null` — so a reader that resolves an ML
 * identifier through `variacaoMercadoLivre` and stops at the doc's own parent
 * has resolved a produto the list will then silently drop. This ref points at
 * the family anchor's link doc, so parsing it yields the anchor with no extra
 * read.
 *
 * ⚠️ `.nullable()` on the field: rows imported from the legacy project arrive
 * without it (`tools/migrations/src/2026-08-ml-integracoes-com-produto`
 * backfills them). A caller that must not miss those needs a `paiId` fallback.
 *
 * ⚠️ It lives HERE, beside the schema, rather than in whichever app needed it
 * first: the readers now span `apps/mercado-livre` (Admin SDK) and `apps/web`
 * (client SDK), and a copy per deployable is exactly how `integracao.cor`
 * drifted into two incompatible encodings (#1264/#1267). `apps/mercado-livre`
 * re-exports it from `core/linkRefs.ts` as `parsePmlOuterRef`.
 */
export function parseProdutoMercadoLivreOuterRef(
  ref: unknown,
): { produtoId: string; linkId: string } | null {
  if (typeof ref !== 'string') return null;
  const segs = ref.split('/').filter(Boolean);
  const i = segs.indexOf('produtos');
  if (i === -1 || i + 3 >= segs.length) return null;
  if (segs[i + 2] !== 'produtoMercadoLivre') return null;
  return { produtoId: segs[i + 1]!, linkId: segs[i + 3]! };
}
