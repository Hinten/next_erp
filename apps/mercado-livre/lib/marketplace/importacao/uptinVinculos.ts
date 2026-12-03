/**
 * The UPtin takeover's DECISIONS and LINK BUILDERS, with no I/O — shared by the
 * live handler (`importMigration.ts`, #441) and the one-time repair of links
 * the legacy app left behind (`reparo-uptin/`, #2094).
 *
 * Why one module: the repair has to write exactly the links the handler would
 * have written, and decide "is this mapping exact?" exactly the way the handler
 * decides it. Two copies of those rules would drift toward plausible while
 * disagreeing (root `CLAUDE.md`, "Re-implementing a rule…"), and the repair's
 * output is read by every consumer the handler's output feeds.
 *
 * Every refusal is DATA here — a {@link RecusaUptin} — and `MENSAGEM_UPTIN`
 * holds the operator-facing text. The handler turns a refusal into its
 * `UptinError` with the identical message (pinned by
 * `importMigration.golden.test.ts`); the repair turns it into a census outcome.
 * Nothing in this file reads the clock, the network or Firestore.
 */
import { toOuterRef, type MigracaoUptinVariacao as Variation } from '@delfrance/schemas';
import {
  estadoFromMlStatus,
  skuFromAttributes,
  skuPaiFromAttributes,
  UPTIN_DESTINATION_TAG,
  UPTIN_PENDING_TAG,
  type MlItem,
  type MlMigrationLiveListing,
} from '@delfrance/integrations-mercado-livre';

import { refMatchesIntegracao } from '../core/linkRefs';
import { foldFamilyCategoria, foldFamilyStatus } from '../anuncios/upFamilyStatus';

type Raw = Record<string, unknown>;

/** A legacy listing id — the only shape a UPtin source or destination may take. */
export const UPTIN_ITEM_ID = /^MLB\d+$/;

/** Doc id the handler gives a family link it creates under the source produto. */
export function idDocFamiliaUptin(familyId: string): string {
  return `100000000000000000${familyId}`;
}

/* --------------------------------- refusals -------------------------------- */

export type RecusaUptin =
  | { codigo: 'vendedor-diferente' }
  | { codigo: 'lista-de-origem-invalida' }
  | { codigo: 'variacao-sem-vinculo-unico'; variacao: string | null }
  | { codigo: 'variacoes-no-mesmo-produto' }
  | { codigo: 'produtos-mudaram' }
  | { codigo: 'origem-duplicada' }
  | { codigo: 'substituicoes-invalidas' }
  | { codigo: 'sem-substituicoes' }
  | { codigo: 'destino-nao-confirmado'; itemId: string }
  | { codigo: 'familia-em-outro-anuncio'; familyId: string }
  | { codigo: 'conflito-familia'; familyId: string }
  | { codigo: 'membro-incompativel'; itemId: string }
  | { codigo: 'conflito-membro'; itemId: string }
  | { codigo: 'familia-sem-estado'; familyId: string };

/** The handler's exact operator-facing text for each refusal. */
export function mensagemUptin(recusa: RecusaUptin): string {
  switch (recusa.codigo) {
    case 'vendedor-diferente':
      return 'O anúncio não pertence ao vendedor conectado a esta conta.';
    case 'lista-de-origem-invalida':
      return 'O Mercado Livre não informou uma lista válida de variações de origem.';
    case 'variacao-sem-vinculo-unico':
      return `Vincule a variação ${recusa.variacao ?? 'sem identificador'} a um único produto no ERP.`;
    case 'variacoes-no-mesmo-produto':
      return 'Há mais de uma variação do anúncio vinculada ao mesmo produto no ERP.';
    case 'produtos-mudaram':
      return 'Os produtos vinculados às variações mudaram. Revise os vínculos do anúncio.';
    case 'origem-duplicada':
      return 'O anúncio de origem tem mais de um vínculo nesta conta. Revise os vínculos no ERP.';
    case 'substituicoes-invalidas':
      return 'O Mercado Livre retornou vínculos de migração incompletos ou duplicados.';
    case 'sem-substituicoes':
      return 'O Mercado Livre ainda não informou os novos anúncios.';
    case 'destino-nao-confirmado':
      return `O Mercado Livre ainda não confirmou a família do anúncio ${recusa.itemId}.`;
    case 'familia-em-outro-anuncio':
      return `A família ${recusa.familyId} já está vinculada a outro anúncio no ERP.`;
    case 'conflito-familia':
      return `Conflito no vínculo da família ${recusa.familyId}.`;
    case 'membro-incompativel':
      return `O novo anúncio ${recusa.itemId} já possui um vínculo incompatível no ERP.`;
    case 'conflito-membro':
      return `Conflito no vínculo da variação ${recusa.itemId}.`;
    case 'familia-sem-estado':
      return `O Mercado Livre ainda não confirmou o estado da família ${recusa.familyId}.`;
  }
}

/* ------------------------------ identity checks ----------------------------- */

/** The source parent link is still this conta's legacy listing of `itemId`. */
export function ownedLegacy(raw: Raw | undefined, integracaoId: string, itemId: string): boolean {
  return (
    raw?.id === itemId &&
    raw.isUserProductModel !== true &&
    refMatchesIntegracao(raw.contaOuterRef, integracaoId)
  );
}

/** A legacy numeric variation id, normalised to its decimal string; else null. */
export function variationId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : null;
}

/** ML says `item` is `itemId` and belongs to the seller connected to the conta. */
export function vendedorConfere(
  item: MlItem,
  itemId: string,
  sellerUserId: number | null,
): boolean {
  return item.id === itemId && sellerUserId != null && item.seller_id === sellerUserId;
}

/* --------------------------------- mapping --------------------------------- */

/** A variation link as the mapping reads it — a snapshot reduced to three facts. */
export interface VinculoDeOrigem {
  /** The link doc id. */
  docId: string;
  /** The produto that owns the link (the variation CHILD), when resolvable. */
  produtoId: string | null | undefined;
  data: Raw | undefined;
}

/**
 * Index the source listing's variation links by their legacy numeric id,
 * keeping only links that can testify for this conta: a numeric `id`, no
 * `itemId` (already a User-Products member), and a conta that is absent (legacy
 * rows) or this one.
 */
export function indexarVariacoesDeOrigem(
  links: readonly VinculoDeOrigem[],
  integracaoId: string,
): Map<string, Variation[]> {
  const byId = new Map<string, Variation[]>();
  for (const link of links) {
    const raw = link.data;
    const id = variationId(raw?.id);
    const produtoId = link.produtoId;
    if (
      id == null ||
      !produtoId ||
      raw?.itemId ||
      (raw?.contaOuterRef != null && !refMatchesIntegracao(raw.contaOuterRef, integracaoId))
    )
      continue;
    const candidates = byId.get(id) ?? [];
    candidates.push({ id, produtoId, linkDocId: link.docId });
    byId.set(id, candidates);
  }
  return byId;
}

/**
 * Map each expected variation id to EXACTLY ONE ERP link, each on its own
 * produto — the rule that makes the takeover safe, and the one the legacy
 * Flutter code lacked (it took the first link anywhere with that numeric id).
 */
export function mapearVariacoesExatas(
  ids: readonly (string | null)[],
  byId: ReadonlyMap<string, Variation[]>,
): { ok: true; mapped: Variation[] } | { ok: false; recusa: RecusaUptin } {
  if (ids.length === 0 || new Set(ids).size !== ids.length) {
    return { ok: false, recusa: { codigo: 'lista-de-origem-invalida' } };
  }
  const mapped: Variation[] = [];
  for (const id of ids) {
    const candidates = id == null ? undefined : byId.get(id);
    if (candidates?.length !== 1) {
      return { ok: false, recusa: { codigo: 'variacao-sem-vinculo-unico', variacao: id } };
    }
    mapped.push(candidates[0]!);
  }
  if (new Set(mapped.map((row) => row.produtoId)).size !== mapped.length) {
    return { ok: false, recusa: { codigo: 'variacoes-no-mesmo-produto' } };
  }
  return { ok: true, mapped };
}

/** Another link of this conta also claims to be the source listing. */
export function fonteDuplicada(
  matches: readonly { path: string; contaOuterRef: unknown }[],
  path: string,
  integracaoId: string,
): boolean {
  return matches.some(
    (doc) => doc.path !== path && refMatchesIntegracao(doc.contaOuterRef, integracaoId),
  );
}

/**
 * The parent produto exists and is a root, and every mapped child still names
 * it as `paiId`. `children` is in the order of the mapped rows.
 */
export function produtosConsistentes(
  parent: { exists: boolean; paiId: unknown } | undefined,
  children: readonly (Readonly<Record<string, unknown>> | undefined)[],
  parentId: string,
): boolean {
  return !(!parent?.exists || parent.paiId || children.some((child) => child?.paiId !== parentId));
}

/* ------------------------------ provider report ----------------------------- */

/**
 * ML's `migration_live_listing` report → `old variation id → new item id`,
 * refusing anything malformed, self-referencing or duplicated in either
 * direction.
 */
export function parseUptinReplacements(
  report: MlMigrationLiveListing,
  itemId: string,
):
  | { ok: true; replacements: Map<string, string>; newIds: string[] }
  | { ok: false; recusa: RecusaUptin } {
  const replacements = new Map<string, string>();
  const newIds = new Set<string>();
  for (const row of report.new_items) {
    const oldId = variationId(row.variation_id);
    const newId = row.new_item_id;
    if (
      oldId == null ||
      typeof newId !== 'string' ||
      !UPTIN_ITEM_ID.test(newId) ||
      newId === itemId ||
      replacements.has(oldId) ||
      newIds.has(newId)
    ) {
      return { ok: false, recusa: { codigo: 'substituicoes-invalidas' } };
    }
    replacements.set(oldId, newId);
    newIds.add(newId);
  }
  if (!newIds.size) return { ok: false, recusa: { codigo: 'sem-substituicoes' } };
  return { ok: true, replacements, newIds: [...newIds] };
}

/**
 * A new item ML reported is a finished UPtin destination of this seller: same
 * seller, a family name, a user product, a status, the destination tag and no
 * pending tag, and a numeric family id when it has one.
 */
export function destinoUptinConfirmado(
  member: MlItem,
  sellerUserId: number | null,
): RecusaUptin | null {
  if (!vendedorConfere(member, member.id, sellerUserId)) return { codigo: 'vendedor-diferente' };
  if (
    !member.family_name ||
    !member.user_product_id ||
    !member.status ||
    !member.tags?.includes(UPTIN_DESTINATION_TAG) ||
    member.tags.includes(UPTIN_PENDING_TAG) ||
    (member.family_id != null && !/^\d+$/.test(String(member.family_id)))
  ) {
    return { codigo: 'destino-nao-confirmado', itemId: member.id };
  }
  return null;
}

/** The family a destination belongs to — its `family_id`, or its own id when ML omitted one. */
export function familiaDoMembro(member: MlItem): string {
  return String(member.family_id ?? member.id);
}

/** Group the mapped rows by destination family, in mapping order. */
export function agruparPorFamilia(
  mapped: readonly Variation[],
  replacements: ReadonlyMap<string, string>,
  items: ReadonlyMap<string, MlItem>,
): Map<string, { member: MlItem; row: Variation }[]> {
  const families = new Map<string, { member: MlItem; row: Variation }[]>();
  for (const row of mapped) {
    const member = items.get(replacements.get(row.id)!)!;
    const familyId = familiaDoMembro(member);
    const members = families.get(familyId) ?? [];
    members.push({ member, row });
    families.set(familyId, members);
  }
  return families;
}

/* ------------------------------ link decisions ------------------------------ */

/**
 * A family link of this conta already exists somewhere the takeover cannot
 * adopt: more than one, or one under another produto, or one that is not a
 * User-Products link.
 */
export function familiaEmOutroAnuncio(
  matches: readonly { produtoId: string | undefined; isUserProductModel: unknown }[],
  produtoId: string,
): boolean {
  const existing = matches[0];
  return (
    matches.length > 1 ||
    (existing != null && (existing.produtoId !== produtoId || existing.isUserProductModel !== true))
  );
}

/** A destination's existing member link, reduced to what the check reads. */
export interface VinculoDeMembro {
  path: string;
  produtoId: string | undefined;
  contaOuterRef: unknown;
}

/**
 * The destination item already has a link the takeover cannot adopt: more than
 * one, or one outside the family link it is joining, of another conta, or on
 * another child — or the child already holds a DIFFERENT member of the family.
 */
export function membroIncompativel(args: {
  matches: readonly VinculoDeMembro[];
  existingPaths: ReadonlySet<string>;
  allMembers: readonly { path: string; produtoId: string | undefined }[];
  produtoId: string;
  integracaoId: string;
}): boolean {
  const { matches, existingPaths, allMembers, produtoId, integracaoId } = args;
  const memberLink = matches[0];
  return (
    matches.length > 1 ||
    (memberLink != null &&
      (!existingPaths.has(memberLink.path) ||
        (memberLink.contaOuterRef != null &&
          !refMatchesIntegracao(memberLink.contaOuterRef, integracaoId)) ||
        memberLink.produtoId !== produtoId)) ||
    allMembers.some((doc) => doc.produtoId === produtoId && doc.path !== memberLink?.path)
  );
}

/* ------------------------------- link builders ------------------------------ */

/**
 * The member link the takeover writes for one destination item.
 *
 * Spread order is load-bearing: the OLD variation link first (so the operator's
 * fields survive the move), then any existing member link, then the provider's
 * identity and state on top.
 */
export function montarVinculoMembroUptin(args: {
  old: Raw | undefined;
  existente: Raw | undefined;
  member: MlItem;
  integracaoId: string;
  parentPath: string;
  produtoId: string;
  moderacoes: unknown;
}): Raw {
  const { old, existente, member, integracaoId, parentPath, produtoId, moderacoes } = args;
  return {
    ...old,
    ...existente,
    id: null,
    itemId: member.id,
    userProductId: member.user_product_id,
    contaOuterRef: toOuterRef(`integracao/${integracaoId}`),
    produtoMercadoLivreOuterRef: toOuterRef(parentPath),
    produtoVariacaoOuterRef: toOuterRef(`produtos/${produtoId}`),
    sku: skuFromAttributes(member.attributes) ?? (old?.sku as string | undefined) ?? null,
    skuPaiAtributo: skuPaiFromAttributes(member.attributes) != null,
    attributes: member.attribute_combinations ?? old?.attributes ?? null,
    category_id: member.category_id ?? null,
    status: member.status ?? null,
    sub_status: member.sub_status ?? null,
    moderacoes: moderacoes ?? null,
    estado: null,
    errors: null,
    causas: null,
  };
}

/** One member's facts as the family folds read them. */
function fatoDoMembro(fact: Raw) {
  return {
    status: (fact.status as string | null | undefined) ?? null,
    subStatus: (fact.sub_status as string[] | null | undefined) ?? null,
    moderacoes:
      (fact.moderacoes as Parameters<typeof foldFamilyStatus>[0][number]['moderacoes']) ?? null,
    categoria: (fact.category_id as string | null | undefined) ?? null,
  };
}

/**
 * The family link the takeover writes: the source link's operator fields,
 * then any existing family link, then the family identity and the FOLD of its
 * members' status, moderation and category (`upFamilyStatus.ts`).
 *
 * `facts` is every member of the family as it will stand after the write — the
 * untouched siblings' stored data and the member links being written. A fold
 * that cannot conclude refuses: writing a guessed estado would feed
 * `integracoesComProduto` a status ML never reported.
 */
export function montarVinculoFamiliaUptin(args: {
  raw: Raw;
  existente: Raw | undefined;
  integracaoId: string;
  familyId: string;
  familyName: string | null | undefined;
  facts: readonly Raw[];
  dividida: boolean;
  now: number;
}): { ok: true; data: Raw } | { ok: false; recusa: RecusaUptin } {
  const { raw, existente, integracaoId, familyId, familyName, facts, dividida, now } = args;
  const lidos = facts.map(fatoDoMembro);
  const folded = foldFamilyStatus(
    lidos.map(({ status, subStatus, moderacoes }) => ({ status, subStatus, moderacoes })),
  );
  const category = foldFamilyCategoria(
    lidos.map(({ status, subStatus, categoria }) => ({ status, subStatus, categoria })),
  );
  if (!folded) return { ok: false, recusa: { codigo: 'familia-sem-estado', familyId } };
  return {
    ok: true,
    data: {
      ...raw,
      ...existente,
      contaOuterRef: toOuterRef(`integracao/${integracaoId}`),
      id: familyId,
      title: familyName,
      category_id: category ?? existente?.category_id ?? raw.category_id ?? null,
      isUserProductModel: true,
      ...(dividida ? { uptinSomenteMembros: true } : {}),
      userProductId: null,
      precoPublicado: null,
      estado: estadoFromMlStatus(folded.status, folded.subStatus),
      status: folded.status,
      sub_status: folded.subStatus,
      moderacoes: folded.moderacoes,
      errors: null,
      causas: null,
      ultimaModificacao: now,
    },
  };
}

/**
 * The completed receipt (`migracoesUptinMercadoLivre`). Once it exists, the
 * live handler answers `concluida` for this source without reading anything
 * else, and publish refuses to republish the source item (`hasUptinOperation`).
 */
export function montarReciboUptinConcluido(args: {
  produtoId: string;
  linkDocId: string;
  sellerUserId: number | null;
  claim: { attempt: string; claimedAt: number } | null;
  now: number;
}): Raw {
  const { produtoId, linkDocId, sellerUserId, claim, now } = args;
  return {
    produtoId,
    linkDocId,
    sellerUserId,
    previousState: null,
    attempt: claim?.attempt ?? '',
    claimedAt: claim?.claimedAt ?? now,
    dispatching: true,
    completed: true,
    variations: [],
  };
}
