/**
 * Pure helpers for reading a `produtoMercadoLivre` link doc — which account it
 * belongs to, which Mercado Livre model it uses, and where the live listing is.
 *
 * Extracted from `MercadoLivreManager` so the listing editor, the status strip
 * and their tests share one implementation instead of three copies.
 */
import {
  ESTADO_PUBLICACAO_ML,
  ESTADO_PUBLICACAO_ML_LABELS,
  type EstadoPublicacaoMl,
  estadoPublicacaoMlSchema,
} from '@delfrance/schemas';

export { refMatchesIntegracao } from '@delfrance/schemas';

/**
 * Soft-parse the 1–2 character estado code. The Flutter app can hold values
 * this schema has never seen, and an unknown code must degrade to "unknown"
 * rather than crash the tab.
 */
export function parseEstado(value: string | null | undefined): EstadoPublicacaoMl | null {
  const parsed = estadoPublicacaoMlSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Human label for an estado code, falling back to the raw code. */
export function estadoLabel(estado: string | null | undefined): string {
  const parsed = parseEstado(estado);
  if (parsed) return ESTADO_PUBLICACAO_ML_LABELS[parsed];
  return estado ?? 'Desconhecido';
}

const ML_STATUS_LABELS: ReadonlyMap<string, string> = new Map([
  ['active', 'Ativo'],
  ['paused', 'Pausado'],
  ['under_review', 'Em revisão'],
  ['closed', 'Encerrado'],
]);

/** Raw ML item status → what an operator reads. Unknown values fall back to the raw. */
export function mlStatusLabel(status: string): string {
  return ML_STATUS_LABELS.get(status) ?? status;
}

/** Which Mercado Livre listing model a link doc uses. */
export type ListingModel = 'user-products' | 'legacy';

/**
 * User Products is mandatory for NEW listings, but legacy multi-variation
 * listings stay editable and are never force-migrated, so both shapes coexist
 * indefinitely and the editor must render either.
 */
export function listingModel(link: { isUserProductModel?: boolean | null }): ListingModel {
  return link.isUserProductModel === true ? 'user-products' : 'legacy';
}

/** Is stock sync latched off for this listing (#781)? */
export function isStockLatched(link: { estado?: string | null; id?: string | null }): boolean {
  return parseEstado(link.estado) === ESTADO_PUBLICACAO_ML.erro && link.id != null;
}

/**
 * Has Mercado Livre REMOVED this listing? (#1226)
 *
 * Reads the derived `estado` rather than the raw `status`/`sub_status` pair,
 * unlike the schemas-level `moderacaoRemoveuAnuncio` the backend maps WITH. That
 * is deliberate and it is the same split `isStockLatched` above already uses:
 * the server decides from ML's answer and stores its verdict; every client
 * surface then reads the one stored value, so the three controls that key on it
 * — the disabled Republicar, the "Descartar" button, the strip's notice — can
 * never disagree with each other or with the backend that refuses the publish.
 *
 * ⚠️ It does NOT require an `id`, and the asymmetry with `isStockLatched` is the
 * point: this estado is only ever written onto a link that HAD one, and the
 * "Descartar" action clears the id while the doc is mid-transition. Requiring it
 * would blink the notice off at exactly the moment it explains what happened.
 */
export function anuncioRemovidoPorModeracao(link: { estado?: string | null }): boolean {
  return parseEstado(link.estado) === ESTADO_PUBLICACAO_ML.removidoPorModeracao;
}

/**
 * The public URL of a published listing.
 *
 * Both models resolve to an **item** page — the only ML level that carries a
 * sale condition, and therefore the only one a buyer can act on:
 *
 *  - **legacy** — `produto.mercadolivre.com.br/MLB-<digits>`; the stored id is
 *    `MLB123`, and the public URL wants the digits with a hyphen. A pure string
 *    transform, no round trip needed.
 *  - **User Products** — the stored id is `familyId ?? itemId`, and a família id
 *    addresses nothing public. When the caller already knows a member's own MLB
 *    item (`firstMemberItemId`, picked by {@link membroParaLink} from the
 *    member links the tab subscribes to anyway), that item's page IS the answer,
 *    with no round trip. Only without one does the answer come from the backend
 *    (`/api/marketplace/mercado-livre/link-anuncio`) — and that path depends on
 *    ML still resolving the stored família id, which it does not always do: a
 *    live família whose lookup came back empty used to read "o anúncio não
 *    existe mais" while every variation's own link opened fine.
 *
 * ⚠️ This deliberately does NOT build `mercadolivre.com.br/up/<user_product_id>`,
 * and neither may anything else. A User Product is a *product*, not an offer, so
 * that page renders **indisponível** whenever the UP's items are paused or
 * closed — the bug this function used to have, on a listing that was live and
 * selling. The server-side ⚠️ in
 * `apps/mercado-livre/lib/marketplace/anuncios/anuncioUrl.ts` carries ML's own
 * wording. The temptation is real and now cheap: the link doc gained a
 * `userProductId` field the day after the original link shipped.
 *
 * Returns null when there is nothing to link to yet.
 */
export function listingPermalink(
  link: { id?: string | null; isUserProductModel?: boolean | null },
  opts: { firstMemberItemId?: string | null } = {},
): string | null {
  if (listingModel(link) === 'user-products') {
    if (opts.firstMemberItemId) return mlbProductUrl(opts.firstMemberItemId);
    return null;
  }
  return link.id ? mlbProductUrl(link.id) : null;
}

/**
 * `produto.mercadolivre.com.br/MLB-<digits>` for ONE item id.
 *
 * Exported for the per-variation table (#1142), where each row already holds a
 * member's own `MLB…` and needs no link-shaped wrapper to turn it into a URL —
 * a User-Products member IS its own item, which is exactly the case
 * {@link listingPermalink} cannot answer from a link doc alone.
 */
export function mlbProductUrl(itemId: string): string | null {
  const digits = itemId.replace(/\D/g, '');
  return digits ? `https://produto.mercadolivre.com.br/MLB-${digits}` : null;
}

/**
 * Which member item the parent's "ver no Mercado Livre" opens, or null when no
 * member link carries one.
 *
 * An `active` member first, then any member — the same preference the backend's
 * `familyItemUrl` applies (`status=active` search, then unfiltered), so the two
 * paths land on the same kind of page. A paused member is still honest to show
 * when nothing is selling; a sibling's `/up/` page is not (see
 * {@link listingPermalink}).
 *
 * Ordered by `itemId` before picking, so the choice does not change with the
 * snapshot's delivery order — the link must not flicker between renders.
 *
 * ⚠️ A member without an `itemId` is a legacy `variations[]` row, not a listing
 * of its own, and is never picked.
 */
export function membroParaLink(
  membros: ReadonlyArray<{ itemId?: string | null; status?: string | null }>,
): string | null {
  const comItem = membros
    .flatMap((m) =>
      typeof m.itemId === 'string' && m.itemId !== ''
        ? [{ itemId: m.itemId, ativo: m.status === 'active' }]
        : [],
    )
    .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  const escolhido = comItem.find((m) => m.ativo) ?? comItem[0];
  return escolhido?.itemId ?? null;
}

/**
 * The success-toast line for a publish (#798).
 *
 * A User-Products family is N ML items, not one, and the operator has no other
 * way to learn how many went out or that a removed variação's listing was
 * closed — the parent link shows a single family id and the child links are not
 * on screen.
 *
 * ⚠️ `itemIds`/`orfaosEncerrados` are optional on the wire: this app calls the
 * DEPLOYED channel backend, so a revision predating #798 answers without them
 * and must still produce the old single-item sentence.
 */
export function publishSummary(result: {
  itemId: string;
  estado: string;
  itemIds?: string[];
  orfaosEncerrados?: string[];
  dadosFiscais?: DadosFiscaisResumo;
}): string {
  const count = result.itemIds?.length ?? 1;
  const head =
    count > 1
      ? `${count} anúncios (1 por variação) — ${estadoLabel(result.estado)}.`
      : `Anúncio ${result.itemId} — ${estadoLabel(result.estado)}.`;
  const closed = result.orfaosEncerrados?.length ?? 0;
  const fiscal = result.dadosFiscais ? ` ${dadosFiscaisSummary(result.dadosFiscais)}` : '';
  if (closed === 0) return `${head}${fiscal}`;
  return `${head} ${closed} ${closed === 1 ? 'anúncio encerrado' : 'anúncios encerrados'} (variação removida).${fiscal}`;
}

/** The per-SKU fiscal registration summary (#745), as the wire carries it. */
export interface DadosFiscaisResumo {
  enviados: number;
  omitidos: ReadonlyArray<{ sku: string | null; motivo: string }>;
  erros: ReadonlyArray<{ sku: string; mensagem: string }>;
}

/**
 * One line for the fiscal data ML's Faturador now holds (#745) — shared by the
 * publish toast and the "Enviar dados fiscais" button.
 *
 * The counts, then the FIRST problem verbatim: a refused or skipped SKU is the
 * one thing the operator has to act on (a missing NCM, a Regime Normal imposto,
 * an ML refusal naming the field), and the full list is on each variação's
 * link. A publish is never failed by this — the listing itself is fine.
 */
export function dadosFiscaisSummary(resumo: DadosFiscaisResumo): string {
  const partes = [`${resumo.enviados} ${resumo.enviados === 1 ? 'SKU enviado' : 'SKUs enviados'}`];
  if (resumo.omitidos.length > 0) partes.push(`${resumo.omitidos.length} omitido(s)`);
  if (resumo.erros.length > 0) partes.push(`${resumo.erros.length} com erro`);
  const primeiroErro = resumo.erros[0];
  const primeiraOmissao = resumo.omitidos[0];
  const detalhe = primeiroErro
    ? ` — ${primeiroErro.sku}: ${primeiroErro.mensagem}`
    : primeiraOmissao
      ? ` — ${primeiraOmissao.sku ?? 'sem SKU'}: ${primeiraOmissao.motivo}`
      : '';
  return `Dados fiscais: ${partes.join(', ')}${detalhe}.`;
}
