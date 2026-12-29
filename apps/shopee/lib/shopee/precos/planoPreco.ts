/**
 * **The PURE price planner** (#1521, step 13) — one discovered family ⇒ the
 * listings a price push will read and send (IDENTITIES only), plus one
 * observable line for every listing it will NOT send; then, separately, the
 * price each planned model should carry.
 *
 * Nothing here reads Firestore, reads the clock or calls Shopee. The discovery
 * (`./descobertaPreco`) owns the reads, the sender owns the wire, and this
 * module owns WHICH listings and models are addressed and WHERE each price
 * comes from. A listing or a model that disappears silently disappears here,
 * which is why the whole thing is a function a test can interrogate with a
 * plain fixture.
 *
 * ## Two halves, on purpose (reconcile C-d)
 *
 * {@link montarItensDePreco} plans IDENTITIES — anchor, `prodshopee`, `item_id`,
 * the models of that listing — and carries no price at all.
 * {@link precificarItem} prices one planned item from the per-produto price
 * inputs ({@link PrecosDoProduto}) handed in by the caller. The manual push
 * calls the two back to back over the family it just read; the account-wide
 * job (the second PR) plans a page, parks it, and
 * prices each item seconds before sending it, so a job held across a daily
 * quota pause never sends a day-old tabela value. A planned item that carried
 * its price would have made that second reading impossible.
 *
 * ## Why the row shapes live HERE
 *
 * `./descobertaPreco` produces {@link FamiliaDePreco} and this module consumes
 * it, so one of the two declares it. It is this one — step 12's
 * `estoque/planoEstoque.ts` rule — because the planner's tests need the shapes
 * and because declaring them on the producing side would make the discovery
 * the module everybody imports for a type.
 *
 * ## The plan-time ladder (reconcile §2.6), per `prodshopee`, in order
 *
 * | # | condition | outcome |
 * |---|---|---|
 * | 0 | the link's conta is not this integração, or the link is a DRAFT (`ehRascunhoShopee`, #1911) | ignored, in SILENCE (another conta's business / no listing yet) |
 * | 0b | the family has no non-draft link of this conta | ONE `sem-link` |
 * | 1 | no `linkDocId` (projection drift, defensive) | `sem-link` for that link |
 * | 2 | `item_id` not a positive integer — a corrupt id, or a `kitNativo: true` residue with none (a draft never gets here) | `sem-item-id` |
 * | 3 | the link says native Shopee kit (`kitNativo === true`) | native kit ⇒ planned; transport `update_kit_item` chosen at G9 |
 * | 4 | stored lifecycle says DELETED | `anuncio-removido` |
 * | 5 | a child carries > 1 usable model of THIS listing | `forma-de-modelo-divergente` |
 * | 6 | model links name this listing, none usable | `sem-modelos` |
 * | 7 | more usable models than a Shopee listing can have (`MODELOS_POR_ANUNCIO_MAXIMO`) | `modelos-excedem-limite` |
 * | 8 | otherwise | ONE planned item (a native kit with NO model link ⇒ `sem-modelos`) |
 *
 * Rungs 1–4 cost nothing and happen BEFORE the models are folded, so their
 * lines carry no model list; rung 7's line carries every model it refused.
 * Everything that needs a FRESH reading of the listing — banned, in review,
 * gone since the last sync, a changed variation structure — is the sender's,
 * never guessed here from a stored field.
 *
 * ⚠️ **Rung 7 is the LISTING's ceiling, not one call's.** A listing with more
 * models than one `update_price` takes (50) is planned like any other, as ONE
 * item: the decision judges all its models together and splits only the BODY
 * (`repartirCorpoDePreco`). Until 2026-12 this rung refused everything above 50
 * on the belief that no listing could hold more, and live listings of 75 to 100
 * models never received a price from the ERP.
 *
 * ⚠️ **Rung 3 no longer skips anything (step 19, L5).** A NATIVE Shopee kit is
 * priced like any has-model listing: rung 4 and the model binding apply to it
 * unchanged, and the plan, `ItemPlanejadoPreco` and the job's persisted queue
 * entry carry no kit flag at all. The transport is the SENDER's choice, made
 * at G9 from the fresh base row's `tag.kit` (`LeituraDePreco.kit`), so a kit
 * price goes out through `update_kit_item` (`./enviarPrecoKit`) and an ordinary
 * one through `update_price`. The price slug `kit-derivado` is RETIRED with
 * this rung (R-13); the STOCK sync keeps its own, because Shopee derives a
 * kit's stock and the ERP never sends one.
 *
 * The rung keeps ONE consequence, and it reads the LINK: a `kitNativo` link
 * whose listing no model link names is `sem-modelos`, never rung 8's no-model
 * item. A kit is always `has_model` on Shopee, so the anchor's price sent at
 * model `0` could never land — the binding is what is missing, and the slug's
 * remedy (a re-import) is the one that fixes it. Only the literal `true`
 * counts, exactly as the stored flag is read everywhere else. An ERP kit
 * (`ehKit`, a produto assembled from `componentesKit`) with an ORDINARY
 * listing is untouched by any of this: the family shape carries no produto
 * kit flag, so "an ERP kit is skipped" stays structurally unwritable here.
 *
 * ⚠️ **Rung 4 has TWO stored spellings of one fact, and both refuse.** The
 * frozen rung reads the raw `item_status` (`SELLER_DELETE` / `SHOPEE_DELETE`,
 * which the migrated corpus carries); step 12's stock gate reads the ERP's
 * folded `estadoAnuncio` (`removido`, which this app's own re-reads write). A
 * listing either spelling calls deleted is terminal, and refusing it here only
 * saves it a slot in the sender's batched read — the fresh read would refuse
 * it anyway. No other stored status is judged here.
 *
 * ## ⚠️ What "a model of this listing" means — the three folds are SHARED
 *
 * Which conta owns a `prodshopee`, which listing a `variashopee` belongs to and
 * which `model_id` readings are usable are `../core/vinculosShopee`'s three
 * folds, the SAME functions the stock planner calls — promoted rather than
 * copied, because two planners attributing a model to a listing through two
 * spellings is the drift root `CLAUDE.md` names (#1369). That module's header
 * states what each fold treats as equal and what it keeps distinct.
 *
 * On top of them this planner adds exactly two rules of its own:
 *
 * - **A model with no `varLinkDocId` is not usable here.** The price write-back
 *   stamps the `variashopee` document by that id; a model this ERP could send
 *   but never record is dropped with the other unusable rows. The discovery
 *   always projects the document id, so the arm is defensive.
 * - **A child may carry at most ONE usable model of a listing** (reconcile
 *   C-o). The shared report row is keyed by the CHILD produto, not by the
 *   model, so a child carrying two models of one listing would write two rows
 *   under one key and the second would overwrite the first. Neither the import
 *   nor the publish produces that shape, so it is a drifted listing, and the
 *   whole listing is refused with the slug whose remedy is a re-import. Its
 *   line deliberately carries NO model list, for the same key reason.
 *
 * "Model links name this listing" (rung 6 vs a no-model item) is decided on
 * the RAW attributed rows, before the usable-model fold — the stock planner's
 * reading, kept identical: a listing whose only model link carries
 * `model_id: 0` is a has-model listing with nothing usable (`sem-modelos`), and
 * never a no-model listing that would send the ANCHOR's price at model `0`.
 */
import {
  ESTADO_ANUNCIO_SHOPEE,
  SHOPEE_ITEM_STATUS,
  ehRascunhoShopee,
  precoDaTabela,
  precoDoFilhoNaTabela,
  propagaPrecoAosFilhos,
} from '@delfrance/schemas';

import {
  type VarLinkShopeeCru,
  idDoRef,
  modelosUtilizaveis,
  varLinksDoAnuncio,
} from '../core/vinculosShopee';
import { MODELOS_POR_ANUNCIO_MAXIMO, SHOPEE_PRECO_MODEL_ID_SEM_MODELO } from './constantesPreco';
import { type MotivoPrecoShopee, MOTIVO_PRECO_SHOPEE } from './errosPreco';

/* -------------------------------------------------------------------------- */
/*                               THE ROW SHAPES                               */
/* -------------------------------------------------------------------------- */

/**
 * One `prodshopee` document as the discovery projects it — unvalidated, every
 * field `unknown`, read with `typeof` narrows only.
 */
export interface LinkPrecoCru {
  /** Which conta owns this listing. Either stored ref encoding (fold 1). */
  contaProdutoShopeeOuterRef?: unknown;
  /** Shopee's item id. A NUMBER; a stringified id reads as absent. */
  item_id?: unknown;
  /** Shopee's raw lifecycle status, as last stored. Rung 4 reads the two DELETE values. */
  item_status?: unknown;
  /** The ERP's FOLDED lifecycle state (step 11/12's `estadoAnuncio`). Rung 4 reads `removido`. */
  estadoAnuncio?: unknown;
  /**
   * Shopee's native-kit flag (`tag.kit`), three-valued. Rung 3 reads `=== true`,
   * and only to refuse a kit no model link names (`sem-modelos`).
   */
  kitNativo?: unknown;
  /** The `prodshopee` document's own id, projected by the discovery. */
  linkDocId?: unknown;
  [k: string]: unknown;
}

/**
 * A variation child: its OWN `precos` and its own model links. It carries no
 * propagation flag: a child's own `propagatePriceToChildren` is never
 * consulted — only the ANCHOR's decides (D-9) — so the shape cannot offer it.
 */
export interface FilhoDePreco {
  readonly produtoId: string;
  /** The child's `precos` map, RAW — a model's price when the ANCHOR does not propagate. */
  readonly precos: unknown;
  readonly varLinks: readonly VarLinkShopeeCru[];
}

/** One discovered family, price-shaped. */
export interface FamiliaDePreco {
  /** The family anchor — the produto that owns the `prodshopee` links. */
  readonly anchorId: string;
  /**
   * The anchor's `precos` map, RAW — a NO-MODEL listing's price, and every
   * model's price when the anchor propagates.
   */
  readonly precos: unknown;
  /**
   * The anchor's stored `propagatePriceToChildren`, RAW — ABSENT when the
   * document has no such field (the projection copies only present keys).
   * Never read here as a value: {@link precificarItem} folds it through
   * `propagaPrecoAosFilhos`, where only a literal `false` turns propagation
   * off, so an absent field PROPAGATES — the schema's own default.
   */
  readonly propagatePriceToChildren?: unknown;
  /** Every `prodshopee` of the anchor, EVERY conta — the conta is compared here. */
  readonly links: readonly LinkPrecoCru[];
  readonly children: readonly FilhoDePreco[];
}

/**
 * One produto's price inputs, RAW — the value of the map
 * {@link precificarItem} prices from, produced by the send-time reader
 * (`lerPrecosDosProdutos`) and by {@link precosDaFamilia}. Nothing here is
 * folded: `precos` is read by `precoDaTabela` and the flag by
 * `propagaPrecoAosFilhos`, both in `@delfrance/schemas`.
 *
 * ⚠️ Presence in the map is EXISTENCE — a produto that does not exist is
 * absent from it; a produto that exists without `precos` is present with an
 * `undefined` `precos`.
 */
export interface PrecosDoProduto {
  /** The stored `precos` map, RAW; `undefined` when the document has none. */
  readonly precos: unknown;
  /**
   * The stored `propagatePriceToChildren`, RAW; ABSENT when the document has
   * none. Consulted ONLY on the family ANCHOR's entry — a child's entry may
   * carry its own, and nothing reads it.
   */
  readonly propagatePriceToChildren?: unknown;
}

/** One model a planned item addresses. */
export interface ModeloPlanejadoPreco {
  /** A positive integer — a no-model item has NO models, never a `0` entry here. */
  readonly modelId: number;
  /**
   * The CHILD produto this model belongs to — the row key. Its `precos` price
   * the model only when the anchor does NOT propagate ({@link precificarItem}).
   */
  readonly produtoId: string;
  /** The `variashopee` document the per-model write-back stamps. */
  readonly varLinkDocId: string;
}

/**
 * One listing the push will read and, if the sender agrees, write — IDENTITIES
 * only. The second PR's job stores exactly this shape in its queue; a type
 * test there pins the two together.
 */
export interface ItemPlanejadoPreco {
  /** The family ANCHOR — the produto that owns the `prodshopee` link. */
  readonly produtoId: string;
  /** The `prodshopee` document id — the write-back target, never re-resolved. */
  readonly linkDocId: string;
  /** ⚠️ A NUMBER. A stringified id matches nothing, silently. */
  readonly itemId: number;
  /** `[]` ⇔ a NO-MODEL listing (one write, the anchor's price). */
  readonly modelos: readonly ModeloPlanejadoPreco[];
}

/** One observable line for a listing (or family) this plan will NOT send. */
export interface PuloDePlano {
  /** The family anchor — every plan line is listing-level. */
  readonly produtoId: string;
  readonly linkDocId: string | null;
  readonly itemId: number | null;
  readonly motivo: MotivoPrecoShopee;
  /**
   * The models this line is about, when the rung that wrote it had folded
   * them — today only `modelos-excedem-limite`. `[]` everywhere else: rungs
   * 1–4 decide before any model is read, `sem-modelos` has none, and
   * `forma-de-modelo-divergente` must NOT list them (a child would repeat, and
   * the report row key is the child).
   */
  readonly modelos: readonly ModeloPlanejadoPreco[];
}

/** The plan for ONE family. */
export interface PlanoDePreco {
  readonly itens: readonly ItemPlanejadoPreco[];
  readonly pulos: readonly PuloDePlano[];
}

/** One model of a priced item, as the sender reads it. */
export interface AlvoDeModelo {
  /**
   * ⚠️ `SHOPEE_PRECO_MODEL_ID_SEM_MODELO` (`0`) on a NO-MODEL item's single
   * alvo, a positive integer otherwise. Never tested for truthiness.
   */
  readonly modelId: number;
  /**
   * The produto this alvo belongs to — the CHILD (whichever map priced it:
   * the anchor's under propagation), or the anchor at a no-model item.
   */
  readonly produtoId: string;
  /** `null` exactly on a no-model item's single alvo. */
  readonly varLinkDocId: string | null;
  /** `precoDaTabela`'s answer: rounded to the centavo and positive, or `null` (no price). */
  readonly precoAlvo: number | null;
}

/** One planned item with its prices — the sender's input. */
export interface ItemDePreco {
  readonly produtoId: string;
  readonly linkDocId: string;
  readonly itemId: number;
  /** `true` ⇔ the planned item had no models ⇔ ONE alvo at the no-model id. */
  readonly semModelos: boolean;
  readonly alvos: readonly AlvoDeModelo[];
}

/* -------------------------------------------------------------------------- */
/*                              SMALL TOTAL READERS                           */
/* -------------------------------------------------------------------------- */

/** A non-empty string, or null. */
function textoNaoVazio(bruto: unknown): string | null {
  return typeof bruto === 'string' && bruto !== '' ? bruto : null;
}

/**
 * A positive INTEGER, or null. ⚠️ `typeof === 'number'`, so a STRINGIFIED id
 * reads as absent — the field is a typed number and nothing in this repo
 * writes it as a string; a corpus row that did takes the refusing direction.
 */
function inteiroPositivo(bruto: unknown): number | null {
  return typeof bruto === 'number' && Number.isInteger(bruto) && bruto > 0 ? bruto : null;
}

/**
 * Rung 4: does the STORED link say the listing is deleted? Exact matches only
 * — a status spelled any other way is not guessed at here, it SENDS and the
 * sender's fresh read decides.
 */
function removidoNoVinculo(link: LinkPrecoCru): boolean {
  return (
    link.item_status === SHOPEE_ITEM_STATUS.sellerDelete ||
    link.item_status === SHOPEE_ITEM_STATUS.shopeeDelete ||
    link.estadoAnuncio === ESTADO_ANUNCIO_SHOPEE.removido
  );
}

/**
 * The models of ONE listing this ERP can both SEND and RECORD: the shared
 * folds, then a document id for the write-back. Discovery order kept.
 */
function modelosPlanejaveis(
  atribuidos: Parameters<typeof modelosUtilizaveis>[0],
): ModeloPlanejadoPreco[] {
  const saida: ModeloPlanejadoPreco[] = [];
  for (const candidato of modelosUtilizaveis(atribuidos)) {
    if (candidato.varLinkDocId === null) continue;
    saida.push({
      modelId: candidato.modelId,
      produtoId: candidato.produtoId,
      varLinkDocId: candidato.varLinkDocId,
    });
  }
  return saida;
}

/** True when some child carries more than one of the given models (reconcile C-o). */
function filhoComDoisModelos(modelos: readonly ModeloPlanejadoPreco[]): boolean {
  const vistos = new Set<string>();
  for (const modelo of modelos) {
    if (vistos.has(modelo.produtoId)) return true;
    vistos.add(modelo.produtoId);
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/*                                 THE PLANNER                                */
/* -------------------------------------------------------------------------- */

/**
 * **The planner.** One family ⇒ the listings to send and the lines to record.
 *
 * One item per `prodshopee` of this conta — two listings under one anchor are
 * legal and each gets its OWN item with its OWN models (fold 2). One listing's
 * refusal never touches another's. Pure and zero-call: every outcome here is
 * decided without Shopee, which is what lets the job plan a whole page before
 * spending any quota.
 */
export function montarItensDePreco(f: FamiliaDePreco, integracaoId: string): PlanoDePreco {
  const itens: ItemPlanejadoPreco[] = [];
  const pulos: PuloDePlano[] = [];

  const pular = (
    motivo: MotivoPrecoShopee,
    alvo: {
      readonly linkDocId?: string | null;
      readonly itemId?: number | null;
      readonly modelos?: readonly ModeloPlanejadoPreco[];
    } = {},
  ): void => {
    pulos.push({
      produtoId: f.anchorId,
      linkDocId: alvo.linkDocId ?? null,
      itemId: alvo.itemId ?? null,
      motivo,
      modelos: alvo.modelos ?? [],
    });
  };

  // Rung 0 — another conta's listing is not this push's business, and a line
  // for it would be noise on every run for every multi-conta produto. ⚠️ Nor is
  // a DRAFT (#1911 D3, `ehRascunhoShopee` — the ONE shared predicate, read off
  // the projected `item_id` + `kitNativo`): a listing Shopee never created has
  // no price to receive, so it is dropped in the same SILENCE rather than
  // answering rung 2's `sem-item-id` ("reimporte o anúncio") beside a live
  // listing. A produto holding ONLY drafts answers rung 0b's `sem-link`.
  // NEAR-MISS kept: a CORRUPT `item_id` (`0`, `-1`, `'123'`) is not a draft and
  // still reaches rung 2.
  const daConta = f.links.filter(
    (link) => idDoRef(link.contaProdutoShopeeOuterRef) === integracaoId && !ehRascunhoShopee(link),
  );
  if (daConta.length === 0) {
    pular(MOTIVO_PRECO_SHOPEE.semLink);
    return { itens, pulos };
  }

  for (const link of daConta) {
    // Rung 1 — defensive: the discovery projects the document id, so an absent
    // one is drift in the query rather than in the corpus.
    const linkDocId = textoNaoVazio(link.linkDocId);
    if (linkDocId === null) {
      pular(MOTIVO_PRECO_SHOPEE.semLink);
      continue;
    }

    // Rung 2.
    const itemId = inteiroPositivo(link.item_id);
    if (itemId === null) {
      pular(MOTIVO_PRECO_SHOPEE.semItemId, { linkDocId });
      continue;
    }

    // Rung 3 — a native kit CONTINUES (step 19, L5): it is planned like any
    // has-model listing, and the sender picks `update_kit_item` at G9 from the
    // fresh read. The LINK is still the authority for what follows: no produto
    // flag reaches this function, so none can leak into the decision.
    const kitNativo = link.kitNativo === true;

    // Rung 4.
    if (removidoNoVinculo(link)) {
      pular(MOTIVO_PRECO_SHOPEE.anuncioRemovido, { linkDocId, itemId });
      continue;
    }

    // Rungs 5–7 — the models of THIS listing (fold 2), never of the produto.
    const atribuidos = varLinksDoAnuncio(f.children, linkDocId);
    if (atribuidos.length === 0) {
      // ⚠️ A native kit is ALWAYS `has_model`: with no model link it is an
      // unbound kit, never a no-model listing priced at model `0`.
      if (kitNativo) {
        pular(MOTIVO_PRECO_SHOPEE.semModelos, { linkDocId, itemId });
        continue;
      }
      // Rung 8, no-model: one write carrying the ANCHOR's price.
      itens.push({ produtoId: f.anchorId, linkDocId, itemId, modelos: [] });
      continue;
    }

    const modelos = modelosPlanejaveis(atribuidos);
    if (filhoComDoisModelos(modelos)) {
      pular(MOTIVO_PRECO_SHOPEE.formaDeModeloDivergente, { linkDocId, itemId });
      continue;
    }
    if (modelos.length === 0) {
      pular(MOTIVO_PRECO_SHOPEE.semModelos, { linkDocId, itemId });
      continue;
    }
    if (modelos.length > MODELOS_POR_ANUNCIO_MAXIMO) {
      // More models than a listing can have ⇒ drifted link data. A listing that
      // only needs more than one CALL is not refused and not split here: the
      // item stays the unit of the ratio check, so the decision sees it whole.
      pular(MOTIVO_PRECO_SHOPEE.modelosExcedemLimite, { linkDocId, itemId, modelos });
      continue;
    }

    itens.push({ produtoId: f.anchorId, linkDocId, itemId, modelos });
  }

  return { itens, pulos };
}

/* -------------------------------------------------------------------------- */
/*                                 THE PRICES                                 */
/* -------------------------------------------------------------------------- */

/**
 * Every produto of the family, keyed by the produto that owns it — the anchor
 * (its `precos` AND its propagation flag, the flag only when stored) and each
 * child under its OWN id (its `precos` only). The plan-time twin of the
 * send-time reader's map, so the CLI's dry run prices through the same
 * {@link precificarItem}.
 */
export function precosDaFamilia(f: FamiliaDePreco): ReadonlyMap<string, PrecosDoProduto> {
  const doAnchor: PrecosDoProduto = Object.hasOwn(f, 'propagatePriceToChildren')
    ? { precos: f.precos, propagatePriceToChildren: f.propagatePriceToChildren }
    : { precos: f.precos };
  const mapa = new Map<string, PrecosDoProduto>([[f.anchorId, doAnchor]]);
  for (const filho of f.children) mapa.set(filho.produtoId, { precos: filho.precos });
  return mapa;
}

/**
 * The produtos whose price inputs a planned item needs — exactly
 * {@link precificarItem}'s sources: the ANCHOR alone for a no-model listing;
 * the ANCHOR and every model's CHILD otherwise. The anchor is read for a
 * has-model listing because its `propagatePriceToChildren` decides whether a
 * model carries the anchor's price or its child's own (D-9), and an anchor
 * that is not in the answer prices every model `null`.
 *
 * The send-time price read of BOTH surfaces — the manual push per item, the
 * account-wide job per drained item — asks for exactly these ids, so a read
 * and the pricing that consumes it cannot disagree about which produto a
 * price comes from.
 */
export function produtosQuePrecificam(item: ItemPlanejadoPreco): string[] {
  return item.modelos.length === 0
    ? [item.produtoId]
    : [item.produtoId, ...item.modelos.map((m) => m.produtoId)];
}

/**
 * **One planned item, priced.** A no-model item's single price is the
 * ANCHOR's own `precos[tabelaId]`. A model's price is decided by the ANCHOR's
 * `propagatePriceToChildren` (D-9), through `precoDoFilhoNaTabela` — the ONE
 * rule Mercado Livre's price plan and step 11's publish call too:
 *
 * - the anchor propagates (anything but a stored literal `false`, absent
 *   included) ⇒ EVERY model carries the anchor's price, and no child's own
 *   map is read — not even as a fallback when the anchor has none;
 * - it does not ⇒ each model carries its CHILD's own price, and the anchor's
 *   map is never read for a model.
 *
 * ⚠️ Why the child's map is not trusted under propagation: the produto
 * trigger copies the parent's `precos` into the children only when the
 * PARENT's prices change (or propagation is re-enabled), so a child created
 * after the last parent edit (a model step 9's re-import adds to an existing
 * propagating family carries its OWN model price), trigger lag and legacy rows
 * all leave a child with a stale or missing map under a propagating parent.
 * With the price options on and at least one model priced, step 9 leaves no
 * family it FORMS propagating a missing price: it decides the parent's price
 * and flag from the models. The web treats the parent as the
 * truth there (it flags divergence and refuses a per-child edit), and so do
 * publish and sync now — they agree because both call the one helper, not
 * because a trigger happened to run.
 *
 * ⚠️ **Presence is existence, on BOTH sides of a model.** An ANCHOR absent
 * from the map (deleted between the plan and this read) prices EVERY model
 * `null` — its flag is unknown, and a guessed propagation would send a price
 * nobody vouches for. A CHILD absent from the map prices its own model `null`
 * even under propagation: the model's ERP produto is gone, and the pre-D-9
 * answer (`preco-nao-encontrado`, never a throw) stands.
 *
 * Every price goes through `precoDaTabela`, which rounds to the centavo and
 * checks positivity AFTER rounding — a stored `0.004` is "no price", never a
 * zero price. A missing price is NOT decided here: the alvo carries `null`
 * and the sender decides whether the item still sends (its ratio check needs
 * every model in view).
 */
export function precificarItem(
  item: ItemPlanejadoPreco,
  precosPorProduto: ReadonlyMap<string, PrecosDoProduto>,
  tabelaId: string,
): ItemDePreco {
  const anchor = precosPorProduto.get(item.produtoId);
  const precoDoModelo = (produtoId: string): number | null => {
    const filho = precosPorProduto.get(produtoId);
    if (anchor === undefined || filho === undefined) return null;
    return precoDoFilhoNaTabela(
      {
        precosDoPai: anchor.precos,
        propagaPreco: propagaPrecoAosFilhos(anchor.propagatePriceToChildren),
        precosDoFilho: filho.precos,
      },
      tabelaId,
    );
  };

  if (item.modelos.length === 0) {
    return {
      produtoId: item.produtoId,
      linkDocId: item.linkDocId,
      itemId: item.itemId,
      semModelos: true,
      alvos: [
        {
          modelId: SHOPEE_PRECO_MODEL_ID_SEM_MODELO,
          produtoId: item.produtoId,
          varLinkDocId: null,
          precoAlvo: precoDaTabela(anchor?.precos, tabelaId),
        },
      ],
    };
  }

  return {
    produtoId: item.produtoId,
    linkDocId: item.linkDocId,
    itemId: item.itemId,
    semModelos: false,
    alvos: item.modelos.map((modelo) => ({
      modelId: modelo.modelId,
      produtoId: modelo.produtoId,
      varLinkDocId: modelo.varLinkDocId,
      precoAlvo: precoDoModelo(modelo.produtoId),
    })),
  };
}
