/**
 * Pure assembly for the product-publish flow: turns the loaded Firestore graph
 * (produto + extraData + estoque + link docs + variation children) into the
 * `buildItemPayload` input from `@delfrance/integrations-mercado-livre`.
 * No IO here — `publish.ts` loads the graph and calls the ML API; this module
 * holds the decisions (ported from the old Flutter `toMercadoLivre` call sites):
 *
 *  - price comes from `produto.precos[<tabelaNormal list id>]`, read through
 *    `precoDaTabela` and — for a User-Products member — `precoDoFilhoNaTabela`
 *    (`@delfrance/schemas`, the rules the price sync binds too) — NO fallback:
 *    a missing price is a validation error naming the produto (repo rule:
 *    no magic defaults on user data);
 *  - condition: the link doc's persisted `condition` wins (edits keep it),
 *    else `ehUsado` / `extraData.condicao != 1` → 'used';
 *  - parent attributes = the link doc's custom attributes + SELLER_SKU +
 *    WEIGHT + SELLER_PACKAGE_* dimensions (combination ids pruned later by the
 *    mapper);
 *  - variation combinations map the child's `variacoesUid` through the
 *    grupoDeVariacoes docs — see {@link combinationForVariante} for the id
 *    rules, and {@link mergeStoredCombinations} for the ones a Flutter user
 *    configured that no grupo can rebuild.
 *
 * {@link resolveListingModel} and {@link publishModeIssues} sit apart from that
 * pipeline: they are the PRE-FLIGHT decisions `publish.ts` makes before it
 * uploads a single picture (#798).
 */
import {
  ML_PRODUTO_DERIVED_ATTRIBUTE_IDS,
  ML_PRODUTO_HERDADO_ATTRIBUTE_IDS,
  type BuildItemPayloadInput,
  type ItemVariationInput,
  type MlAttribute,
  type MlItem,
  type MlShippingMode,
  attrBrand,
  attrPackageDimensions,
  attrSizeGridId,
  attrSizeGridRowId,
  attrSku,
  attrSkuPai,
  attrWeightKg,
} from '@delfrance/integrations-mercado-livre';
import { roundReais } from '@delfrance/core/money';
import {
  ESTADO_PUBLICACAO_ML,
  MARCA_ATTRIBUTE_ID,
  dimensoesDoPacote,
  marcaArmazenadaDe,
  parseFakePath,
  precoDaTabela,
  precoDoFilhoNaTabela,
  propagaPrecoAosFilhos,
  resolveCondicaoAnuncio,
  resolveMarcaAnuncio,
} from '@delfrance/schemas';

import {
  type VariacaoPublicada,
  alinharVariacaoNova,
  mesmaCombinacao,
  problemaDeTamanhoVivo,
} from './combinacoesVivas';
import { isFamilyId } from '../core/linkRefs';
import type { ResolvedSizeChart } from '../size-charts/sizeChart';

/** Publish blocked by missing/invalid produto data — maps to HTTP 422. */
export class MercadoLivrePublishError extends Error {
  constructor(readonly issues: string[]) {
    super(`Publicação bloqueada: ${issues.join('; ')}`);
    this.name = 'MercadoLivrePublishError';
  }
}

/** The produto fields the assembly consumes (parent or variation child). */
export interface PublishProduto {
  id: string;
  nome: string;
  sku: string | null;
  ehUsado: boolean;
  /*
   * ⚠️ The five weight/box fields are the EFFECTIVE values (#2358), never a
   * kit's stored copy: `publish.ts` fills them through `planejarDimensoesPublicacao`
   * — a kit's are computed from its components, a non-kit's are its own.
   */
  pesoLiquidoKg: number | null;
  pesoBrutoKg: number | null;
  alturaCm: number | null;
  larguraCm: number | null;
  profundidadeCm: number | null;
  precos: Record<string, { valor: number }> | null;
  ordem?: number | null;
  /**
   * Parent only, raw. Folded by `propagaPrecoAosFilhos` in
   * {@link resolveMemberPrice}: only a stored literal `false` prices each
   * User-Products member from its OWN `precos` entry instead of the anchor's;
   * anything else (the schema default) propagates. Meaningless under the legacy
   * model, where ML requires one uniform price for the whole family.
   */
  propagatePriceToChildren?: boolean | null;
}

/** The subset of the `produtoMercadoLivre` link doc the assembly reads. */
export interface PublishLink {
  docId: string;
  id: string | null;
  /** Operator-authored listing title. Blank/absent falls back to `produto.nome`. */
  title?: string | null;
  condition?: 'new' | 'used' | null;
  listing_type_id?: string | null;
  category_id?: string | null;
  isUserProductModel?: boolean | null;
  attributes?: MlAttribute[] | null;
  video_id?: string | null;
  /**
   * `estadoPublicacaoMl` wire code. Two values are read here, both refusals:
   * `'am'` (mid-UPtin) and `'rm'` (removed by ML moderation, #1226).
   */
  estado?: string | null;
}

/** A grupoDeVariacoes doc slice for combination mapping. */
export interface PublishGrupoVariacao {
  grupoId: string;
  nome: string;
  /** 0/null = outros, 1 = tamanho, 2 = cor. */
  tipo: number | null;
  variacoes: Array<{
    id: string;
    nome: string;
    /**
     * This variante's ML `value_id`, when ML is the one that minted it. The IO
     * layer resolves it from `externalVariacaoLinks` and passes null whenever
     * the link's `externalId` is a value *name* rather than an id — see
     * `resolveMlValueId` in `publish.ts`.
     */
    mlValueId?: string | null;
  }>;
}

export interface PublishVariationChild {
  produto: PublishProduto;
  /** The child's `variacoesUid` fake paths (define its combination). */
  variacoesUid: string[];
  availableQuantity: number;
  /** Existing ML variation id from the child's `variacaoMercadoLivre` link. */
  mlVariationId: number | string | null;
  pictureIds?: string[];
  /**
   * `attribute_combinations` already stored on the child's `variacaoMercadoLivre`
   * link doc (written by the importer). Merged UNDER the grupo-derived ones so a
   * VOLTAGE/FLAVOR/MODEL a Flutter user configured survives a republish.
   */
  storedCombinations?: MlAttribute[];
  /**
   * The combination this variation carries on ML right NOW. Present exactly when
   * a legacy listing being republished already has it (`vincularVariacoesVivas`),
   * and then it WINS over everything the ERP would build: ML refuses to change
   * the combination of a variation that sold.
   */
  combinacoesVivas?: MlAttribute[];
  /**
   * User Products only (#2358): this member is a kit computed from its OWN
   * components, so it ships its own `WEIGHT` + `SELLER_PACKAGE_*` (from
   * `produto`) instead of inheriting the família's. Member attributes override
   * família ones by id (`userProductMemberAttributes`), so this is all it takes.
   * Ignored by the legacy `variations[]` branch, which carries ONE item-level
   * package — publish puts the heaviest member's there instead.
   */
  pesoEPacoteProprios?: boolean;
}

/**
 * Why the produto's tabela de medidas did — or did not — bind a chart.
 *
 * ⚠️ This exists because `loadTabelaBinding`'s four `{resolved: null}` exits
 * were INDISTINGUISHABLE to every caller (#1087). Publish then omitted
 * SIZE_GRID_ID and let ML answer `Attribute [SIZE_GRID_ID] is missing`, a
 * message naming neither the tabela's domain nor the category's — so the one
 * sentence that would have fixed it was never said, though the ERP held both
 * values.
 *
 * ⚠️ Nine codes for four exits, because two of the exits are themselves
 * conflations: `charts.length === 0 || !categoryId` mixes "no guia in this
 * conta" with "the anúncio has no category", and `resolveSizeChart`'s null
 * mixed a domain mismatch with a never-sent guia and with a scoring miss.
 * Collapsing them would reproduce the conflation this is fixing.
 *
 * It lives HERE, not beside `loadTabelaBinding` in `publish.ts`, because
 * `publish.ts` already imports this module — declaring it there would make the
 * two files import each other.
 */
export type TabelaBindingMotivo =
  | { codigo: 'vinculada'; chartId: string }
  | { codigo: 'produto-sem-tabela' }
  | { codigo: 'tabela-inexistente'; tabMediId: string }
  | { codigo: 'tabela-sem-guias-nesta-conta'; tabMediId: string; nome: string }
  | { codigo: 'anuncio-sem-categoria'; tabMediId: string }
  | { codigo: 'categoria-sem-dominio'; categoryId: string }
  | { codigo: 'guias-nao-enviadas'; categoryId: string; dominioDaCategoria: string; nome: string }
  | {
      codigo: 'dominio-divergente';
      categoryId: string;
      nome: string;
      dominiosDaTabela: string[];
      dominioDaCategoria: string;
    }
  | {
      codigo: 'sem-atributos-correspondentes';
      categoryId: string;
      dominioDaCategoria: string;
      nome: string;
    };

/**
 * Every motivo, and whether it may BLOCK a publish.
 *
 * ⚠️ `Record<Union, …>` rather than `Record<string, …>` — the key type is the
 * union itself, so a tenth `codigo` is a **compile error** here rather than a
 * silent omission. Same structural guarantee as `FREIGHT_TIPO_CAPS`.
 *
 * ⚠️ It exists because a refusal message that could never fire shipped once
 * already: the exits hard-coded `categoriaUsaGuia: null`, the gate bails on
 * `!== true`, and the unit tests hand-built the motivo so nothing noticed. This
 * constant is what a test can enumerate at RUNTIME to prove every reason is
 * reachable and every refusable one actually refuses.
 */
export const TABELA_BINDING_RECUSA = {
  // Nothing to report: a chart bound, or the produto never asked for one.
  vinculada: false,
  'produto-sem-tabela': false,
  // `assemblePublishInput` already raises `categoria … não definida`, and with
  // no category there are no attributes to have judged `categoriaUsaGuia` from.
  'anuncio-sem-categoria': false,
  'tabela-inexistente': true,
  'tabela-sem-guias-nesta-conta': true,
  'categoria-sem-dominio': true,
  'guias-nao-enviadas': true,
  'dominio-divergente': true,
  'sem-atributos-correspondentes': true,
} as const satisfies Record<TabelaBindingMotivo['codigo'], boolean>;

export interface AssemblePublishArgs {
  produto: PublishProduto;
  /** `extraData.condicao` (1 novo / 2 usado / 3 recondicionado) or null. */
  condicao: number | null;
  /**
   * `extraData.marca`, or null when the singleton is absent. Passed beside
   * `condicao` for the same reason: both live on the extraData singleton rather
   * than the produto doc, so `toPublishProduto` cannot reach either.
   */
  marca: string | null;
  /** Price-list id resolved from the integração's `tabelaNormalOuterRef`. */
  priceListId: string | null;
  /**
   * The price list's `nome`, when the IO layer could resolve one — null when
   * `priceListId` itself is null, or the lookup found nothing (deleted
   * table). This module stays pure/no-IO; only `publish.ts` may fetch it
   * (`listaDePrecosCache.ts`).
   */
  priceListNome: string | null;
  /** Parent stock (ignored when legacy variations exist). */
  availableQuantity: number;
  /** ML picture ids, already uploaded/cached by the IO layer. */
  pictures: Array<{ id: string }>;
  variations: PublishVariationChild[];
  grupos: PublishGrupoVariacao[];
  /** Existing link doc for this integração (null on first publish). */
  link: PublishLink | null;
  /** The link doc id chosen for `seller_custom_field` (new or existing). */
  linkDocId: string;
  categoryId: string | null;
  listingTypeId: string | null;
  isUserProductSeller: boolean;
  /**
   * The família parent's sku, to ride every member as a custom characteristic
   * (#1400) — or null to send nothing.
   *
   * ⚠️ Decided by {@link resolveSkuPaiAtributo} in the IO layer, never here:
   * the answer depends on whether ML's família already carries the attribute,
   * which is a stored fact about the listing rather than anything derivable
   * from this produto. Passing a value for a família that lacks it splits it.
   *
   * ⚠️ OPTIONAL, unlike the neighbouring `marca`, and the polarity is the whole
   * reason: forgetting `marca` publishes a stale brand, while forgetting this
   * one sends nothing — which is the outcome that can never split a live
   * família. The dangerous direction is supplying it, so it must be supplied
   * deliberately rather than be impossible to omit.
   */
  skuPai?: string | null;
  /**
   * Resolved size-chart binding (null = no chart; SIZE_GRID_* omitted, legacy
   * parity — ML itself rejects chart-required domains).
   */
  sizeChart?: ResolvedSizeChart | null;
  /**
   * Why {@link sizeChart} is what it is — see {@link sizeChartIssue}. Absent on
   * a caller that does not resolve charts at all (nothing is refused then).
   */
  sizeChartMotivo?: TabelaBindingMotivo | null;
  /**
   * Does the category carry a `grid_id` attribute? `null` = never asked, which
   * refuses nothing — a third value, deliberately distinct from `false`.
   */
  categoriaUsaGuia?: boolean | null;
  /**
   * The conta's `shipping.mode`, straight from the integração doc. Passed
   * through untouched and deliberately NOT validated here: whether a mode is
   * available to this seller is an account/category fact only ML holds, and it
   * already answers with a readable `shipping.me2_adoption_mandatory` cause that
   * `publishFalhas.ts` parses. A local guess would only be a second, staler
   * copy of that answer.
   */
  shippingMode?: MlShippingMode | null;
}

/* ------------------------- publishing model + guards ------------------------ */

/**
 * Which of ML's two coexisting publishing models a listing must use.
 *
 * `'legacy'` sends `title` + a `variations[]` array; `'user-products'` sends
 * `family_name`, no title, and one ML ITEM PER VARIATION.
 */
export type ListingModel = 'user-products' | 'legacy';

/**
 * Pick the model for this listing.
 *
 * Once a seller carries the `user_product_seller` tag, **new** items must go out
 * in the User-Products shape or ML answers 400 — but items already published
 * under the legacy model and not yet migrated stay editable with the legacy
 * payload for the whole migration. So the two inputs are not interchangeable and
 * their precedence is load-bearing (legacy parity —
 * `.old/lib/canaisDeVenda/mercadoLivre/exportarProdutos.dart:149-151` branches on
 * the persisted flag, never on the account tag):
 *
 *  - **already published** (`link.id != null`) → the link's persisted
 *    `isUserProductModel` wins. It is set by the importer (`family_name != null`)
 *    and flipped by the UPtin takeover; publish only ever echoes it back.
 *  - **never published** (`link.id == null`) → the ACCOUNT tag decides, because
 *    there is no listing yet whose shape could constrain us.
 *
 * ⚠️ Reading only the link — which is what publish did before #798 — means every
 * first publish on a tagged account resolves to `'legacy'`, since a draft link
 * doc is created with `isUserProductModel: false`.
 */
export function resolveListingModel(
  link: PublishLink | null,
  sellerIsUserProduct: boolean,
): ListingModel {
  if (link?.id != null) return link.isUserProductModel === true ? 'user-products' : 'legacy';
  return sellerIsUserProduct ? 'user-products' : 'legacy';
}

/**
 * Pre-flight blocks, raised BEFORE any ML call and before the picture uploads —
 * unlike {@link assemblePublishInput}'s issues, which are only reached after the
 * whole graph (and every picture) has been resolved.
 *
 * Returns the issues rather than throwing so the caller aggregates them the same
 * way the assembly does.
 */
export function publishModeIssues(args: {
  /** The link doc's `estado`, or null on a first publish. */
  estado: string | null;
  /** The resolved model — a family id is only possible under User Products. */
  model: ListingModel;
  /** The link doc's `id`, or null when the listing was never published. */
  linkId: string | null;
  /** How many variation children this produto owns. */
  childrenCount: number;
}): string[] {
  const issues: string[] = [];

  // Mid-UPtin: ML is mid-flight creating one item per variation and rejects any
  // change to the source item (404 while migrating). The stock planner and the
  // price planner carry the same rung; publish was the only writer without it.
  // ⚠️ The items status-sync does NOT read `'am'` — it WRITES it. It is the only
  // component that observes ML's migration tags on its own schedule (it holds the
  // fetched item), so it stamps the verdict and these three gate on it without a
  // fetch of their own. `'am'` has no other producer: it used to arrive only from
  // the Flutter app, which is switched off at the cutover (#1087). Legacy blocked
  // the whole export here, above the UP/legacy fork
  // (`exportarProdutos.dart:141-147`).
  if (args.estado === 'am') {
    issues.push(
      'anúncio em migração para o modelo User Products (UPtin) — aguarde a conclusão antes de publicar',
    );
  }

  // ⚠️ THE refusal #1226 exists for, and the one that stops the damage rather
  // than describing it. `assemblePublishInput` derives `isUpdate` from
  // `link.id != null`, so a listing Mercado Livre REMOVED keeps its dead item id
  // and every republish goes out as `PUT /items/<id ML deleted>` — a call that
  // cannot succeed, on a produto with no other way back into the catalogue.
  // Nothing cleared `link.id`, so the operator's only recourse was editing
  // Firestore by hand.
  //
  // Refusing here (rather than clearing the id automatically) is the decision on
  // the issue: the two ways out — "Descartar anúncio removido", which keeps the
  // form and drops the dead identity, and "Excluir anúncio" — are OPERATOR
  // actions on the produto's Mercado Livre tab, so the message names them
  // instead of doing either silently.
  if (args.estado === ESTADO_PUBLICACAO_ML.removidoPorModeracao) {
    issues.push(
      'anúncio removido pelo Mercado Livre e não pode ser reativado — use "Descartar anúncio ' +
        'removido" para publicar um novo com os mesmos dados, ou exclua o anúncio',
    );
  }

  // A User-Products family whose variations were ALL deleted — the one childless
  // UP state publish must REFUSE rather than repair. `link.id` holds a FAMILY id,
  // so there is no item to PUT and no member to derive one from: inventing a sole
  // member here would POST a NEW item into a family that already has live ones,
  // and `sweepRemovedMembers` would then confirm and CLOSE every sibling that was
  // selling. The other two childless states are repairable and handled by
  // {@link classificarMembroUnico}; this is the one that is not.
  //
  // ⚠️ Evaluated against the ORIGINAL `childrenCount`, before any sole-member
  // materialisation runs. Materialise first and `childrenCount` is 1, so this
  // guard silently stops firing — which is exactly the destructive case.
  const membroUnico = classificarMembroUnico(args);
  if (membroUnico === 'recusar-familia') {
    issues.push(
      'este anúncio é uma família User Products (o vínculo aponta para a família, não para um ' +
        'anúncio) e o produto não tem mais variações — recadastre as variações ou encerre os ' +
        'anúncios da família no Mercado Livre',
    );
  }

  // ⚠️ #1398: publish no longer INVENTS the missing member. It used to mint one
  // here — above every later throw site — so a publish the operator saw FAIL had
  // still reshaped the produto and moved its stock onto a child, with no message
  // saying so. Every produto created since #1424 is born as a family and #1434
  // stops it losing its last child, so what reaches this arm is a legacy produto
  // the conversion has not touched yet: refusing it is a repair the operator can
  // make in ten seconds, and it doubles as the sensor that says the conversion
  // missed one.
  if (membroUnico === 'recusar-sem-membro') {
    issues.push(
      'produto sem item vendável: o Mercado Livre publica sempre uma família, então o produto ' +
        'precisa de ao menos uma variação. Abra a aba "Variações", adicione uma variante e ' +
        'salve antes de publicar',
    );
  }

  return issues;
}

/**
 * What a childless User-Products produto needs before it can publish (#1087).
 *
 * ML auto-generates a family for EVERY user product, so a "UP single" is really a
 * family of one — which is the shape the importer writes (parent + one child) and
 * the shape publish did NOT write, storing a root produto instead. The two sides
 * disagreed for exactly this case, so a produto could not survive
 * delete → re-import. Publish now converges on the importer's shape, and this
 * classifier is the whole dispatch.
 *
 * ⚠️ The three cases are told apart by the SHAPE of `link.id`, never by
 * `childrenCount` alone — all three have zero children:
 *
 *  - `'nenhum'`             – not a childless UP produto; nothing to do.
 *  - `'recusar-sem-membro'` – never published (`linkId == null`). ⚠️ This USED to be
 *                `'criar'`, and publish minted the member here. See below.
 *  - `'adotar'`             – published under the OLD convention, so `link.id` is a
 *                real item id (`MLB…`). Mint the sole member **carrying that item
 *                id** so the fan-out PUTs the existing listing. ⛔ Minting it
 *                WITHOUT the id makes the fan-out POST a second item, after which
 *                `sweepRemovedMembers` confirms the original as an orphan and
 *                pauses-then-closes it — a live listing, its sales history and its
 *                ranking, gone.
 *  - `'recusar-familia'`    – `link.id` is a FAMILY id (all digits), so the ERP's
 *                variations were deleted out from under a family that may still
 *                have live members. Not repairable from here.
 *
 * ## ⚠️ Why `'criar'` became a refusal, and `'adotar'` did NOT (#1398)
 *
 * The materialisation sits ABOVE every later throw site — the assembly's issue
 * list, the picture uploads, every ML 4xx — so a publish the operator saw **fail**
 * had still converted the produto into a family of one and moved its stock onto
 * the child, with nothing on screen saying the shape had changed.
 *
 * For `'criar'` that repair now costs more than it buys: every produto created
 * since #1424 is born a family and #1434 stops one losing its last child, so the
 * only produtos left in this state are legacy ones the conversion has not reached.
 * Refusing them is a ten-second fix for the operator, and a sensor for the
 * conversion.
 *
 * ⛔ `'adotar'` is the opposite trade and is deliberately KEPT. There is a live,
 * selling listing behind it, and the member link must be seeded with that item id
 * or the fan-out POSTs a duplicate and the sweep closes the original. Refusing
 * would not leave the operator where they started — it would leave them able to
 * create a member BY HAND, without the item id, which is exactly the destructive
 * path. It goes away when the conversion script owns it, not before.
 */
export function classificarMembroUnico(args: {
  model: ListingModel;
  linkId: string | null;
  childrenCount: number;
}): 'nenhum' | 'adotar' | 'recusar-familia' | 'recusar-sem-membro' {
  if (args.model !== 'user-products' || args.childrenCount > 0) return 'nenhum';
  if (args.linkId == null || args.linkId === '') return 'recusar-sem-membro';
  return isFamilyId(args.linkId) ? 'recusar-familia' : 'adotar';
}

/**
 * Resolve the selling price from the integração's tabela normal — or fail,
 * naming the price list by BOTH its `nome` (when resolved) and its raw
 * Firestore id, never one in place of the other: the id is what an operator
 * can look up directly in Firestore, the nome is what they recognise on
 * sight. `nome` is null when `id` itself is null, or when the IO layer's
 * cached lookup could not resolve one — in that case the message is
 * IDENTICAL to what it always was, id-only.
 *
 * The value is `precoDaTabela`'s (`@delfrance/schemas`) — the reader the price
 * sync binds too — so it is `roundReais`'d, and positivity is checked AFTER
 * rounding: a stored `7.891` publishes as `7.89`, and a stored `0.004` is "no
 * price" (this issue), never a `0.004` listing.
 *
 * `exigePreco: false` reads the price without making its absence an issue —
 * see {@link precoDoPaiExigido} for the one arm that passes it. A missing price
 * LIST still is one either way: {@link resolveMemberPrice} stays silent on it
 * and relies on this one issue, so it must never depend on the flag.
 */
export function resolvePrice(
  produto: PublishProduto,
  priceList: { id: string | null; nome: string | null },
  issues: string[],
  { exigePreco = true }: { exigePreco?: boolean } = {},
): number | null {
  if (!priceList.id) {
    issues.push('integração sem tabela de preços (tabelaNormalOuterRef)');
    return null;
  }
  const valor = precoDaTabela(produto.precos, priceList.id);
  if (valor == null) {
    if (exigePreco) issues.push(semPrecoIssue(produto, { id: priceList.id, nome: priceList.nome }));
    return null;
  }
  return valor;
}

/**
 * The price a live legacy listing carries on ML right now, for a variation being
 * ADDED to it on a republish. The siblings' own price first, because ML wants the
 * same one on every variation; the HIGHEST when they disagree, so the addition
 * never undercuts the listing. The item root answers for a listing that has no
 * variation yet. Null when ML reports no usable price: the caller refuses then,
 * and never falls back to the ERP price, which only the price flow may send.
 */
export function precoVivoDoAnuncio(item: MlItem): number | null {
  const usavel = (p: unknown): p is number =>
    typeof p === 'number' && Number.isFinite(p) && roundReais(p) > 0;
  const dasVariacoes = (item.variations ?? []).map((v) => v.price).filter(usavel);
  if (dasVariacoes.length > 0) return roundReais(Math.max(...dasVariacoes));
  const daRaiz = item.base_price ?? item.price;
  return usavel(daRaiz) ? roundReais(daRaiz) : null;
}

/**
 * Whether the ANCHOR's own price gates the publish (#1698).
 *
 * It does everywhere a body we send carries it: a legacy family (ML takes ONE
 * price for every variation, the anchor's), a propagating User-Products family
 * (every member carries the anchor's price), and a childless listing.
 *
 * It does NOT on a User-Products family whose parent stores a literal `false`:
 * each member is POSTed by `buildUserProductItemPayload` with its OWN price
 * ({@link resolveMemberPrice}, which never reads the anchor on that arm), and a
 * family stamps no `precoPublicado`. Requiring it there refused a family the
 * price sync prices — `buildPrecoDrafts` never asked for it — and it was a port
 * artefact, not a rule: the Flutter User-Products export priced each member from
 * its own entry and never read the parent's; Shopee's publish takes the price
 * from the children; and Shopee's importer WRITES this exact shape (an unpriced
 * parent + `false`) whenever a listing's models are priced differently.
 *
 * A member with no price still refuses, naming the MEMBER — including the sole
 * member of a family of one, which `garantirMembroUnico` gives a copy of the
 * parent's `precos`.
 */
export function precoDoPaiExigido(args: {
  isUserProductSeller: boolean;
  membros: number;
  propagatePriceToChildren: boolean | null | undefined;
}): boolean {
  return (
    !args.isUserProductSeller ||
    args.membros === 0 ||
    propagaPrecoAosFilhos(args.propagatePriceToChildren)
  );
}

/**
 * A User-Products member's price — `precoDoFilhoNaTabela`, the ONE child-price
 * rule `precoPlan.buildPrecoDrafts` and Shopee's publish and price sync bind, so
 * publish and the price sync cannot disagree about what a member costs. The
 * PARENT's raw flag is folded by `propagaPrecoAosFilhos`: propagating (the
 * default), the member carries the anchor's price and its own map is never a
 * fallback; a stored literal `false` gives it its own entry and never reads the
 * anchor.
 *
 * A `null` raises an issue only on the member's OWN arm, naming the member. On
 * the propagating arm the anchor's {@link resolvePrice} has already named the
 * parent, and a missing price list likewise — one issue each, not one per member.
 */
export function resolveMemberPrice(
  family: { pai: PublishProduto; membro: PublishProduto },
  priceList: { id: string | null; nome: string | null },
  issues: string[],
): number | null {
  if (!priceList.id) return null;
  const propagaPreco = propagaPrecoAosFilhos(family.pai.propagatePriceToChildren);
  const valor = precoDoFilhoNaTabela(
    { precosDoPai: family.pai.precos, propagaPreco, precosDoFilho: family.membro.precos },
    priceList.id,
  );
  if (valor == null && !propagaPreco) {
    issues.push(semPrecoIssue(family.membro, { id: priceList.id, nome: priceList.nome }));
  }
  return valor;
}

function semPrecoIssue(
  produto: PublishProduto,
  priceList: { id: string; nome: string | null },
): string {
  // `nome` is read through a soft-parse cache (listaDePrecosCache.ts) that
  // returns RAW data on schema mismatch (packages/data/src/zodParse.ts's
  // `parseSoftRead`) — so despite the declared type, a legacy/malformed doc
  // can hand back a blank, whitespace-only, or even non-string `nome`.
  // Treat anything but a genuinely usable label as unresolved, so the
  // message truly falls back to the id-only pre-fix form instead of
  // showing `tabela "" (id)`.
  const nome = typeof priceList.nome === 'string' ? priceList.nome.trim() : '';
  const tabela = nome !== '' ? `"${nome}" (${priceList.id})` : priceList.id;
  return `produto "${produto.nome}" sem preço na tabela ${tabela}`;
}

/**
 * The listing's `condition`, decided by the **produto**.
 *
 * ⚠️ The precedence used to start at `link.condition`, and that made every other
 * branch dead code: `produtoMercadoLivreLinkSchema` declares
 * `condition: z.enum(['new','used']).default('new')`, so a link doc ALWAYS has a
 * truthy `condition` and the first test always won. A produto marked "usado"
 * still published as `new` unless someone had also set the listing's own copy.
 *
 * The produto now wins, which is what the field means: whether a product is used
 * is a fact about the product, not about one of its listings. `link.condition`
 * survives as the last resort — an imported listing writes it
 * (`importItem.ts`), so it is the best available answer for a produto whose own
 * flags were never set.
 *
 * `condicao != 1` stays as the secondary branch: `extraData.condicao` is a
 * three-value field (1 novo, 2 usado, 3 recondicionado) and dropping it would
 * silently start publishing recondicionado stock as new.
 *
 * ⚠️ The precedence itself lives in `@delfrance/schemas` because the produto
 * editor has to SHOW the operator what this will send. A second copy over there
 * mirrored only `ehUsado`, so a produto marked recondicionado displayed "Novo"
 * and published `used` — a disagreement nothing could catch, because one side is
 * a screen and the other a payload.
 */
export function resolveCondition(
  link: PublishLink | null,
  produto: PublishProduto,
  condicao: number | null,
): 'new' | 'used' {
  return resolveCondicaoAnuncio({
    ehUsado: produto.ehUsado === true,
    condicao,
    condicaoAnuncio: link?.condition ?? null,
  }).condition;
}

/**
 * Attribute ids `buildParentAttributes` DERIVES from the produto on every run.
 *
 * Publish persists the assembled parent attributes back onto the link doc
 * (#799 bug 7) so a produto published from scratch stops carrying
 * `attributes: null` forever. These ids must be excluded from that write: they
 * are appended unconditionally below, so storing them would duplicate them on
 * the next publish. `SIZE_GRID_ID` is deliberately NOT here — the link doc is
 * where the chart binding lives between publishes, and a fresh resolution
 * replaces it rather than adding a second one.
 *
 * The membership itself is {@link ML_PRODUTO_DERIVED_ATTRIBUTE_IDS}, shared with
 * the import stripper and the editor's projection: this list and the editor's
 * used to be independent literals in two workspaces, and they disagreed —
 * `PACKAGE_*` there against the `SELLER_PACKAGE_*` here, which are different ML
 * attributes. A `Set` rather than the array because the hot path is
 * `.has()` per stored attribute.
 */
export const ML_DERIVED_ATTRIBUTE_IDS: ReadonlySet<string> = new Set(
  ML_PRODUTO_DERIVED_ATTRIBUTE_IDS,
);

/**
 * The produto-FILLED ids whose stored copy publish must leave alone — the
 * counterpart set to {@link ML_DERIVED_ATTRIBUTE_IDS}, kept separate because
 * the two get opposite treatment on the write-back. See
 * {@link linkAttributesAfterPublish}.
 */
export const ML_HERDADO_ATTRIBUTE_IDS: ReadonlySet<string> = new Set(
  ML_PRODUTO_HERDADO_ATTRIBUTE_IDS,
);
/**
 * The `attributes` array to STORE on the link doc after a successful publish
 * (#799 bug 7) — what was sent, minus the ids publish does not own.
 *
 * ⚠️ The two exclusions are NOT the same exclusion, and collapsing them
 * reintroduces a bug in one direction or the other.
 *
 *  - A **derived** id (`SELLER_SKU`, `WEIGHT`, `SELLER_PACKAGE_*`) is rebuilt
 *    from the produto every run, so storing it duplicates it on the next one.
 *    Dropping it loses nothing.
 *  - A **herdado** id (`BRAND`) is the FALLBACK publish reads when the produto
 *    has no Marca, and it belongs to the operator or the importer — so publish
 *    must neither add one nor remove one. Persisting the derived value would
 *    latch it: the produto's Marca becomes its own fallback, and clearing Marca
 *    could then never clear the listing's brand. Dropping the stored one on a
 *    publish that USED it would delete the only copy in existence.
 *
 * Hence: strip both from what was sent, then carry the STORED herdado entries
 * back verbatim, `value_id` and all.
 */
export function linkAttributesAfterPublish(
  sent: ReadonlyArray<MlAttribute> | null | undefined,
  stored: ReadonlyArray<MlAttribute> | null | undefined,
): Array<MlAttribute & { id: string }> {
  // `id` is optional on MlAttribute for ML's id-less custom characteristic,
  // which only ever appears in a variation's combinations — never here. The link
  // doc's wire schema requires an id, so drop any that lacks one.
  const enviados = (sent ?? []).filter(
    (a): a is MlAttribute & { id: string } =>
      a.id != null && !ML_DERIVED_ATTRIBUTE_IDS.has(a.id) && !ML_HERDADO_ATTRIBUTE_IDS.has(a.id),
  );
  const herdadas = (stored ?? []).filter(
    (a): a is MlAttribute & { id: string } => a.id != null && ML_HERDADO_ATTRIBUTE_IDS.has(a.id),
  );
  return [...enviados, ...herdadas];
}

/**
 * Parent-level attributes (mapper prunes any combination ids from these).
 *
 * `includeSku: false` only when the payload will actually EMIT variations, each
 * of which carries its own `SELLER_SKU` that ML must not see duplicated at the
 * parent. The mapper strips it defensively too, but suppressing it here keeps
 * the assembled input honest — publish persists these attributes onto the link
 * doc (#799 bug 7).
 *
 * ⚠️ "has children" is NOT the same condition. `buildItemPayload` drops the
 * variations array entirely for a User-Products seller, so a UP produto with
 * children emits no per-variation SKUs at all — suppressing the parent's too
 * would ship a payload with NO SKU anywhere. The caller must mirror the
 * mapper's own test, not the child count.
 */
/** One prospective família member, as {@link resolveSkuPaiAtributo} judges it. */
export interface MembroSkuPai {
  /** Its existing ML item id; non-null means ML already has this member. */
  itemId: string | null;
  /** Its `variacaoMercadoLivre.skuPaiAtributo` — does its ML item carry the characteristic? */
  skuPaiAtributo: boolean;
}

/**
 * Does THIS publish send the família parent's sku as a custom characteristic?
 * (#1400)
 *
 * Sent for every família this app CREATES, unconditionally — there is no env
 * flag. What remains is not a rollout gate but the uniformity rule below, and
 * the consequence of having no switch is that backing the feature out is a code
 * change: the characteristic cannot be removed from an item that already
 * carries it, which is also why `skuPaiAtributo` is write-`true`-only.
 *
 * ⚠️ That irreversibility used to be justified by the characteristic being
 * public. It is not — measured 2026-09-03 on `MLB5183026663`, ML does not render
 * it to buyers — but the irreversibility itself is unchanged, because it follows
 * from the family hash rather than from visibility.
 *
 * The whole difficulty is that ML derives a família from `family_name`,
 * `domain_id`, `user_id` and the attributes, and a custom attribute contributes
 * its NAME to that hash while its VALUE is free to vary. So presence must be
 * UNIFORM across a família, which makes this a per-família fact rather than a
 * per-publish choice:
 *
 *  - if ANY member's item already carries it, every member must — dropping it
 *    would re-hash the ones that have it, and creating a sibling without it
 *    would hash that sibling into a família of its own;
 *  - ⛔ a família whose members all lack it never gains it, for the mirror
 *    reason. That is the case "add one more variation to an existing produto"
 *    walks into, which is why the test is every member's `itemId` and not the
 *    parent link's `id` alone.
 *
 * ⚠️ **The evidence is the MEMBERS, never a parent-link flag**, and that is what
 * makes a partially-failed fan-out recoverable. `publishUserProductMembers`
 * persists each member the instant ML confirms it, while the parent link is
 * written once at the end — so a run that created member 1 and then died on
 * member 2 leaves member 1's item carrying the characteristic. Asking the
 * members means the retry sees it and finishes the família uniformly; asking a
 * parent flag that the failure path never wrote would create members 2 and 3
 * WITHOUT it, splitting the família beyond repair.
 *
 * ⚠️ Reading the members also removes the read-modify-write a parent flag would
 * need (root `CLAUDE.md` rule 7): each member's value is decided by what this
 * call just sent for that member, so a concurrent publish has nothing to
 * clobber — tier 0, not a guard.
 */
export function resolveSkuPaiAtributo(args: {
  isUserProductSeller: boolean;
  /** `link.id` — null means this família has never been published. */
  linkId: string | null;
  membros: ReadonlyArray<MembroSkuPai>;
  produtoSku: string | null;
}): { skuPai: string | null } {
  // The legacy `variations[]` model has a real parent item carrying a real
  // `SELLER_SKU`, so it needs none of this.
  if (!args.isUserProductSeller) return { skuPai: null };

  const algumCarrega = args.membros.some((m) => m.skuPaiAtributo);
  const familiaNova = args.linkId == null && args.membros.every((m) => m.itemId == null);
  // ⛔ `familiaNova` is NOT the leftover of a rollout switch — do not "simplify"
  // it away now that the env flag is gone. It is the correctness half, and ML
  // names the two failures it prevents: adding a custom attribute to some but
  // not all members is refused as `user_products.miss_match_attribute`
  // ("é obrigatório enviá-la para todos os membros"), and a member whose
  // resulting configuration matches another família is dropped as
  // `family_id.collision`. Sending unconditionally would split live listings.
  //
  // Every família we create, including a plain SINGLE-PRODUCT UP listing —
  // `publish.ts` materialises the sole member before this runs, so a childless
  // UP produto is `familiaNova` too. Settled by measurement (#1418): ML does not
  // render the characteristic to buyers, so there is no exposure to weigh
  // against, and restricting it by member count would only cost the import a
  // rung for no gain.
  const deveEnviar = algumCarrega || familiaNova;
  const sku = args.produtoSku?.trim();
  return { skuPai: deveEnviar && sku ? sku : null };
}

export function buildParentAttributes(
  produto: PublishProduto,
  link: PublishLink | null,
  sizeChartId: string | null,
  // ⚠️ REQUIRED, both the object and `marca` inside it, so a new call site that
  // forgets the produto's Marca fails to compile instead of quietly publishing
  // the stale stored brand. Every other produto-derived value here arrives
  // through `produto`; this is the one input that could go missing unnoticed.
  options: { includeSku?: boolean; skuPai?: string | null; marca: string | null },
): MlAttribute[] {
  // ⚠️ `BRAND` is HERDADO, not derived, so it takes the OPPOSITE default to every
  // id above: the stored entry is dropped only when the produto actually decided
  // the value, and otherwise survives verbatim. Rebuilding it through
  // `attrBrand` on the fallback branch would discard the `value_id` an
  // enumerated ML brand carries — and dropping it outright, the way a stale
  // `WEIGHT` is dropped, would publish no brand at all for the many produtos
  // whose Marca is still empty. See `ML_PRODUTO_HERDADO_ATTRIBUTE_IDS` in
  // `@delfrance/integrations-mercado-livre`, which carries the full contract.
  // The SAME two calls the produto's Mercado Livre tab makes, so the screen and
  // the payload cannot disagree — the display↔payload trap
  // `resolveCondicaoAnuncio` and `dimensoesDoPacote` both exist to close.
  const armazenada = marcaArmazenadaDe(link?.attributes);
  const { marca, fonte } = resolveMarcaAnuncio({
    marca: options.marca,
    marcaAnuncio: armazenada.marca,
    anuncioNaoSeAplica: armazenada.naoSeAplica,
  });
  // ⚠️ Only the `extraData` verdict is consumed here, and the fallback is
  // expressed as the ABSENCE of a filter below rather than as a value — the
  // stored entry simply survives. Do NOT "finish the job" by pushing
  // `attrBrand(marca)` on the `anuncio` branch: that rebuilds the entry from its
  // name alone and discards the `value_id` an enumerated ML brand carries, which
  // is the bug `attrBrand`'s own doc comment warns against.
  const marcaResolvida = fonte === 'extraData' ? marca : null;

  // ⚠️ …and when the produto's Marca says exactly what the listing ALREADY
  // stores, take the same absence branch (#1087). Since the importer began
  // backfilling `extraData.marca` from the listing's own `BRAND`, the common case
  // is a produto whose Marca was COPIED from the entry sitting on the link — so
  // rebuilding it through `attrBrand` would strip the `value_id` ML had already
  // matched, on every listing the import touched, to send back a value_name ML
  // has to resolve again. The stored entry is the strictly richer copy of an
  // identical answer, so keep it.
  //
  // Compared on the trimmed name because that is the only field both sides have:
  // `marcaArmazenadaDe` returns `value_name`, and `resolveMarcaAnuncio` already
  // trims. An exact match is deliberately the ONLY thing that skips the rebuild —
  // a differing Marca (the operator retyped it) must still win, and a
  // case-insensitive or fuzzy test would silently keep a stale brand.
  const marcaDoProduto =
    marcaResolvida != null && armazenada.marca?.trim() === marcaResolvida ? null : marcaResolvida;

  // ⚠️ Derived ids are dropped from the STORED list before anything is appended,
  // or a link doc carrying a stale copy ships the attribute twice — once with
  // the operator's old value and once with the produto's. The write-back has
  // excluded them since #799 and the editor now withholds them entirely, but
  // neither reaches a doc written before that: `attributesForSave` can only
  // prune an id the CATEGORY lists, so a stored `WEIGHT` in a category whose
  // attribute list omits it survives every save. This is the boundary where the
  // rule is unconditional — publish owns these ids, whatever is on disk.
  const attrs: MlAttribute[] = (link?.attributes ?? []).filter(
    (a) =>
      !(a.id != null && ML_DERIVED_ATTRIBUTE_IDS.has(a.id)) &&
      // ⚠️ The REMOVE half of a remove-then-add pair whose add half is
      // `attrBrand` below, so it must name the same id that half does — via the
      // one constant, never a fourth spelling of the literal. It stays
      // MARCA-specific rather than iterating `ML_HERDADO_ATTRIBUTE_IDS`: a
      // second herdado id would own its own pair, and removing every herdado id
      // here while re-adding only the brand would drop the others outright.
      !(marcaDoProduto != null && a.id === MARCA_ATTRIBUTE_ID) &&
      // A freshly resolved chart REPLACES any stale SIZE_GRID_ID the link doc
      // carries (legacy toMercadoLivre: remove-then-add); with no resolution the
      // link's existing binding is left untouched.
      !(sizeChartId != null && a.id === 'SIZE_GRID_ID'),
  );
  if (marcaDoProduto != null) attrs.push(attrBrand(marcaDoProduto));
  if (sizeChartId != null) attrs.push(attrSizeGridId(sizeChartId));
  if (produto.sku && (options.includeSku ?? true)) attrs.push(attrSku(produto.sku));
  // #1400 — the FAMILY parent's own sku, as an id-less custom characteristic.
  // ⚠️ The caller decides, and only `publishUserProduct.ts` ever passes a value:
  // presence is part of ML's family hash, so it is a per-família fact recorded on
  // the link (`skuPaiAtributo`), never a per-publish choice. Passing it from a new
  // call site can split a live família — see `attrSkuPai`.
  if (options.skuPai) attrs.push(attrSkuPai(options.skuPai));
  attrs.push(...atributosDePesoEPacote(produto));
  return attrs;
}

/**
 * `WEIGHT` + `SELLER_PACKAGE_*` from a produto's (effective) five values — the
 * ONE builder, used for the família/item level and for a User-Products kit
 * member's own override.
 */
export function atributosDePesoEPacote(
  produto: Pick<
    PublishProduto,
    'pesoLiquidoKg' | 'pesoBrutoKg' | 'alturaCm' | 'larguraCm' | 'profundidadeCm'
  >,
): MlAttribute[] {
  const attrs: MlAttribute[] = [];
  if (produto.pesoLiquidoKg != null) attrs.push(attrWeightKg(produto.pesoLiquidoKg));
  // ⚠️ `dimensoesDoPacote` is the ONE implementation of "which fields, all four
  // or nothing, rounded how" — shared with the produto's Mercado Livre tab,
  // which shows the operator these exact numbers. Re-deriving them here is how a
  // screen ends up promising 10cm while the payload ships 11.
  const pacote = dimensoesDoPacote(produto);
  if (pacote) attrs.push(...attrPackageDimensions(pacote));
  return attrs;
}

/**
 * Does this grupo's doc id double as a Mercado Livre attribute id?
 *
 * The taxonomy importer NAMES an ML-derived grupo after the ML attribute itself
 * (`FLAVOR`, `VOLTAGE`, `MAIN_COLOR` — `taxonomiaCore.ts:251`), falling back to
 * `n-<slug>` only when ML sent a name and no id. A grupo created in the ERP
 * carries a Firestore auto-id instead. ML attribute ids are UPPER_SNAKE, so
 * that shape is the test.
 *
 * ⚠️ A heuristic, deliberately biased: a 20-char Firestore auto-id that happens
 * to be all upper-case and digits would match (~1e-5), and the cost is one
 * publish rejected by ML naming the bad attribute. Guessing the other way is
 * what #797 E8 reports — an INVENTED id (`SABOR`) shipped to a live listing.
 */
const ML_ATTRIBUTE_ID = /^[A-Z][A-Z0-9_]*$/;

/**
 * The `attribute_combinations` entry for one variante of one grupo.
 *
 *  - tipo 1 (tamanho) → `SIZE`, tipo 2 (cor) → `COLOR` — the legacy conventions;
 *  - an ML-derived grupo → its own doc id, which IS the ML attribute id;
 *  - anything else → a **custom characteristic**: `name` + `value_name` and NO
 *    `id`, which is the only shape ML documents for an attribute outside its
 *    taxonomy. The `name` is what buyers see on the VIP. The old port sent
 *    `{ id: NOME_DO_GRUPO }` here (`'Sabor'` → `{id:'SABOR'}`), an id that
 *    exists nowhere in ML (#797 E8).
 *
 * `value_id` rides along only when ML minted the variante — see
 * `PublishGrupoVariacao.variacoes[].mlValueId`.
 */
export function combinationForVariante(
  grupo: PublishGrupoVariacao,
  variante: { id: string; nome: string; mlValueId?: string | null },
): MlAttribute {
  const id =
    grupo.tipo === 1
      ? 'SIZE'
      : grupo.tipo === 2
        ? 'COLOR'
        : ML_ATTRIBUTE_ID.test(grupo.grupoId)
          ? grupo.grupoId
          : null;
  if (id == null) return { name: grupo.nome, value_name: variante.nome };
  return {
    id,
    ...(variante.mlValueId != null ? { value_id: variante.mlValueId } : {}),
    value_name: variante.nome,
  };
}

/**
 * Map a child's `variacoesUid` fake paths to combination attributes via the
 * grupo docs. Unknown paths/variants are validation issues (never silently
 * dropped — a missing combination would publish a wrong listing).
 */
export function combinationsFromVariacoes(
  variacoesUid: string[],
  grupos: PublishGrupoVariacao[],
  childNome: string,
  issues: string[],
): MlAttribute[] {
  const out: MlAttribute[] = [];
  for (const uid of variacoesUid) {
    const parsed = parseFakePath(uid);
    if (!parsed) {
      issues.push(`variação "${childNome}": caminho de variação inválido (${uid})`);
      continue;
    }
    const grupo = grupos.find((g) => g.grupoId === parsed.grupoId);
    const variante = grupo?.variacoes.find((v) => v.id === parsed.varianteId);
    if (!grupo || !variante) {
      issues.push(`variação "${childNome}": grupo/variante não encontrado (${uid})`);
      continue;
    }
    out.push(combinationForVariante(grupo, variante));
  }
  return out;
}

/** Identity of a combination entry: the ML attribute id, else its custom name. */
function combinationKey(attr: MlAttribute): string | null {
  return attr.id ?? attr.name ?? null;
}

/** A stored entry is only worth sending if it actually carries a value. */
function storedIsValued(attr: MlAttribute): boolean {
  return attr.value_id != null || attr.value_name != null;
}

/**
 * Which stored combination keys may be merged WITHOUT breaking uniformity.
 *
 * ⚠️ ML requires every variation of an item to combine the SAME attributes
 * ("você deve carregar o mesmo para todas as variações" — the Variações guide),
 * and it rejects the whole item when they diverge. `storedCombinations` exists
 * only for a child that already has a `variacaoMercadoLivre` link, so a child
 * added in the ERP after the listing was published has none — merging per-child
 * would hand ML `[SIZE, VOLTAGE]` for one sibling and `[SIZE]` for the next.
 *
 * So an attribute survives the republish only when EVERY child can supply a
 * value for it. Dropping it otherwise restores the pre-#797 behaviour for that
 * one attribute — the listing loses it, as before — which is strictly better
 * than a rejection that takes the whole item down with it.
 */
export function mergeableStoredKeys(variations: PublishVariationChild[]): Set<string> {
  if (variations.length === 0) return new Set();
  const perChild = variations.map(
    (c) =>
      new Set(
        (c.storedCombinations ?? [])
          .filter(storedIsValued)
          .map(combinationKey)
          .filter((k): k is string => k != null),
      ),
  );
  const [first, ...rest] = perChild;
  return new Set([...first!].filter((key) => rest.every((s) => s.has(key))));
}

/**
 * Fold the combinations stored on the child's `variacaoMercadoLivre` link doc in
 * UNDER the grupo-derived ones.
 *
 * The grupos only ever rebuild SIZE/COLOR plus whatever the taxonomy importer
 * mapped, so a variation attribute a Flutter user configured by hand (VOLTAGE,
 * FLAVOR, MODEL) had nothing to regenerate it and vanished on the first
 * republish (#797 E8). The stored entries are the record of it.
 *
 * The grupo wins every collision — it reflects what the ERP believes NOW, and a
 * duplicated combination id is an outright ML rejection. Stored entries with no
 * id cannot occur (the importer drops those, `importCore.ts:456`), but they are
 * keyed by `name` anyway so the dedupe holds if that ever changes.
 *
 * `allowedKeys` comes from {@link mergeableStoredKeys} and is what keeps the
 * merge item-wide-uniform; pass `null` only when there is genuinely one child.
 */
export function mergeStoredCombinations(
  derived: MlAttribute[],
  stored: MlAttribute[] | undefined,
  allowedKeys: ReadonlySet<string> | null = null,
): MlAttribute[] {
  if (!stored?.length) return derived;
  const seen = new Set(derived.map(combinationKey).filter((k): k is string => k != null));
  const out = [...derived];
  for (const attr of stored) {
    const key = combinationKey(attr);
    if (key == null || seen.has(key)) continue;
    if (allowedKeys != null && !allowedKeys.has(key)) continue;
    if (!storedIsValued(attr)) continue; // valueless: nothing to send
    seen.add(key);
    out.push(attr);
  }
  return out;
}

/**
 * The two things ML judges about `attribute_combinations` ACROSS variations, and
 * which no per-child check can see (#797 E8 review):
 *
 *  1. every variation must expose the same set of combination keys — a divergent
 *     sibling rejects the whole item;
 *  2. at most ONE id-less custom characteristic may drive the product, counted
 *     over the union. Two children each varying by a different single custom
 *     ("Sabor" here, "Estampa" there) pass any per-child count while the item
 *     varies by two.
 *
 * Raises at most one issue per rule, naming the divergence — a per-child message
 * would repeat itself once per variation on a six-colour produto.
 */
export function validateCombinationsAcrossChildren(
  variations: ReadonlyArray<{ nome: string; combos: MlAttribute[] }>,
  issues: string[],
): void {
  if (variations.length === 0) return;

  const keySets = variations.map((v) => ({
    nome: v.nome,
    keys: [...new Set(v.combos.map(combinationKey).filter((k): k is string => k != null))].sort(),
  }));
  const reference = keySets[0]!;
  const divergent = keySets.filter((k) => k.keys.join('|') !== reference.keys.join('|'));
  if (divergent.length > 0) {
    const fmt = (k: (typeof keySets)[number]) => `"${k.nome}" [${k.keys.join(', ') || '—'}]`;
    issues.push(
      `as variações não combinam os MESMOS atributos, e o Mercado Livre rejeita o anúncio ` +
        `inteiro nesse caso: ${fmt(reference)} vs ${divergent.map(fmt).join(', ')}. ` +
        `Preencha o atributo que falta em todas as variações.`,
    );
  }

  const customNames = [
    ...new Set(
      variations.flatMap((v) => v.combos.filter((c) => c.id == null).map((c) => c.name ?? '?')),
    ),
  ];
  if (customNames.length > 1) {
    issues.push(
      `o Mercado Livre aceita apenas UMA característica personalizada por produto, e este ` +
        `varia por ${customNames.length} (${customNames.map((n) => `"${n}"`).join(', ')}). ` +
        `Vincule os grupos a atributos do ML ou reduza a um só.`,
    );
  }
}

/**
 * The blocking issue for a tabela de medidas that bound no chart — or `null`
 * when there is nothing to say.
 *
 * ⚠️ **Gated on `categoriaUsaGuia === true`, and that gate is the whole safety
 * argument.** A produto naming a tabela whose guias cannot bind is an operator
 * error worth refusing, but only where a chart is meaningful: in a category
 * with no `grid_id` attribute, ML accepts the listing without one and refusing
 * would block a publish that works today. `null` (never asked) refuses nothing.
 *
 * ⚠️ `produto-sem-tabela` is silent by construction — a produto that names no
 * tabela is not asking for a chart, and shouting at every fashion listing that
 * has not got one would bury the message that matters. `anuncio-sem-categoria`
 * is silent too: `assemblePublishInput` already raises its own
 * `categoria … não definida` issue, and without a category there are no
 * attributes to have judged `categoriaUsaGuia` from anyway.
 *
 * ⚠️ Every message names what the operator must GO AND CHANGE. The
 * `dominio-divergente` one must carry BOTH domain strings: that sentence is the
 * entire fix for the operator, and the ERP already holds both values — ML's own
 * rejection (`Attribute [SIZE_GRID_ID] is missing`) names neither, which is why
 * this exists at all (#1087).
 */
export function sizeChartIssue(
  motivo: TabelaBindingMotivo | null | undefined,
  categoriaUsaGuia: boolean | null | undefined,
): string | null {
  if (motivo == null || categoriaUsaGuia !== true) return null;
  switch (motivo.codigo) {
    case 'vinculada':
    case 'produto-sem-tabela':
    case 'anuncio-sem-categoria':
      return null;
    case 'tabela-inexistente':
      return (
        `a tabela de medidas vinculada a este produto não existe mais ` +
        `(${motivo.tabMediId}) — vincule outra em Dados gerais do produto`
      );
    case 'tabela-sem-guias-nesta-conta':
      return (
        `a tabela de medidas "${motivo.nome}" não tem nenhuma guia nesta conta do ` +
        `Mercado Livre — crie a guia em Medidas › Mercado Livre`
      );
    case 'categoria-sem-dominio':
      return (
        `esta categoria (${motivo.categoryId}) exige guia de tamanhos, mas o Mercado Livre ` +
        `não informa o domínio dela — escolha outra categoria`
      );
    case 'guias-nao-enviadas':
      return (
        `a tabela de medidas "${motivo.nome}" tem guia no domínio ${motivo.dominioDaCategoria}, ` +
        `mas ela nunca foi enviada ao Mercado Livre — envie a guia em Medidas › Mercado Livre`
      );
    case 'dominio-divergente': {
      // ⚠️ The list can legitimately be EMPTY — a legacy guia may carry no
      // `domain_id` at all (the read schema allows null). Naming a domain we do
      // not have would be the same lie this whole change exists to stop, so that
      // case says only what is true.
      const daTabela = motivo.dominiosDaTabela;
      if (daTabela.length === 0) {
        return (
          `a tabela de medidas "${motivo.nome}" não tem nenhuma guia no domínio ` +
          `${motivo.dominioDaCategoria}, que é o exigido por esta categoria ` +
          `(${motivo.categoryId}) — crie uma guia nesse domínio na tabela de medidas`
        );
      }
      return (
        `a tabela de medidas "${motivo.nome}" está no domínio ${daTabela.join(', ')}, mas esta ` +
        `categoria (${motivo.categoryId}) exige ${motivo.dominioDaCategoria} — crie uma guia em ` +
        `${motivo.dominioDaCategoria} na tabela de medidas, ou escolha uma categoria de ` +
        `${daTabela[0]}`
      );
    }
    case 'sem-atributos-correspondentes':
      return (
        `nenhuma guia da tabela de medidas "${motivo.nome}" no domínio ` +
        `${motivo.dominioDaCategoria} corresponde aos atributos deste anúncio (marca, gênero) — ` +
        `ajuste o atributo no anúncio ou na guia`
      );
  }
}

/**
 * Assemble the full `buildItemPayload` input — or throw
 * `MercadoLivrePublishError` listing every blocking issue at once.
 */
export function assemblePublishInput(args: AssemblePublishArgs): BuildItemPayloadInput {
  const issues: string[] = [];

  if (!args.produto.nome?.trim()) issues.push('produto sem nome');
  const price = resolvePrice(
    args.produto,
    { id: args.priceListId, nome: args.priceListNome },
    issues,
    {
      exigePreco: precoDoPaiExigido({
        isUserProductSeller: args.isUserProductSeller,
        membros: args.variations.length,
        propagatePriceToChildren: args.produto.propagatePriceToChildren,
      }),
    },
  );
  const isUpdate = args.link?.id != null;
  // ⚠️ A User-Products FAMILY needs both unconditionally, however published the
  // listing already is: `isUpdate` there says the FAMILY exists, and a family
  // that gains a variation still POSTs that member as a brand-new item. Letting
  // the create-only rule stand would send that POST with no category and earn a
  // 400 the operator cannot read. (Both are written back on every publish, so
  // for an established family this costs nothing.)
  const memberCreatePossible = args.isUserProductSeller && args.variations.length > 0;
  if ((!isUpdate || memberCreatePossible) && !args.categoryId) {
    issues.push('categoria do Mercado Livre não definida (category_id)');
  }
  if ((!isUpdate || memberCreatePossible) && !args.listingTypeId) {
    issues.push('tipo de anúncio não definido (listing_type_id)');
  }
  if (args.pictures.length === 0) issues.push('produto sem fotos');
  // The size-chart binding's own verdict, raised BEFORE the ML call rather than
  // waiting for `Attribute [SIZE_GRID_ID] is missing` to come back naming
  // neither domain (#1087). Silent unless the category actually uses a guia.
  const chartIssue = sizeChartIssue(args.sizeChartMotivo, args.categoriaUsaGuia);
  if (chartIssue != null) issues.push(chartIssue);

  // Only stored attributes EVERY child can supply may be merged, or the
  // republish hands ML variations with divergent combination sets.
  const mergeable = mergeableStoredKeys(args.variations);

  /** The variations ML already has, for aligning the ones being added. */
  const publicadas: VariacaoPublicada[] = [];

  const variations: ItemVariationInput[] = args.variations.map((child) => {
    const vivas = child.combinacoesVivas ?? null;
    const combos = mergeStoredCombinations(
      combinationsFromVariacoes(
        child.variacoesUid,
        args.grupos,
        child.produto.nome,
        // A published variation does not send the ERP's combination, so a fault
        // in it is no reason to refuse the publish.
        vivas ? [] : issues,
      ),
      child.storedCombinations,
      mergeable,
    );
    // ⚠️ A User-Products family of EXACTLY ONE member has nothing to vary, so it
    // legitimately carries no combination — ML identifies the sole member by its
    // own item id, not by an attribute. That is the shape the IMPORTER already
    // writes for a UP single (`mapUpMemberToImport` over an empty
    // `attribute_combinations` yields `combos: []`), and publish has to produce
    // the same one. With TWO OR MORE members it stays a blocking issue: ML cannot
    // tell siblings apart without a combination, so they would collapse together.
    if (
      vivas == null &&
      combos.length === 0 &&
      !(args.isUserProductSeller && args.variations.length === 1)
    ) {
      issues.push(`variação "${child.produto.nome}" sem atributos de combinação`);
    }
    const attrs: MlAttribute[] = [];
    if (child.produto.sku) attrs.push(attrSku(child.produto.sku));
    // #2358: a User-Products kit member weighs and boxes as ITS OWN components.
    if (args.isUserProductSeller && child.pesoEPacoteProprios === true) {
      attrs.push(...atributosDePesoEPacote(child.produto));
    }
    // Size-chart row binding: SIZE_GRID_ROW_ID rides the variation ATTRIBUTES
    // (never the combinations), and the chart row's SIZE label REPLACES the
    // variante's nome in the combinations — ML flags a SIZE/row mismatch
    // (cause 2615). Legacy `get_attribute_combinations` did a removeWhere on
    // EVERY SIZE entry before adding the chart's, so a child spanning two
    // tamanho groups still sends exactly ONE SIZE (a duplicated combination
    // id is an ML rejection).
    let finalCombos = combos;
    const rowBinding = args.sizeChart?.rowByChildId[child.produto.id] ?? null;
    if (rowBinding) {
      attrs.push(attrSizeGridRowId(rowBinding.rowId));
      const rowSize = rowBinding.size;
      if (rowSize && (rowSize.value_id != null || rowSize.value_name != null)) {
        finalCombos = combos.filter((c) => c.id !== 'SIZE');
        finalCombos.push({
          id: 'SIZE',
          ...(rowSize.value_id != null ? { value_id: rowSize.value_id } : {}),
          ...(rowSize.value_name != null ? { value_name: rowSize.value_name } : {}),
        });
        const divergente = vivas && problemaDeTamanhoVivo(child.produto.nome, vivas, rowSize);
        if (divergente) issues.push(divergente);
      }
    }
    if (vivas) publicadas.push({ nome: child.produto.nome, doErp: finalCombos, vivas });
    return {
      mlVariationId: child.mlVariationId,
      produtoId: child.produto.id,
      order: child.produto.ordem ?? null,
      availableQuantity: child.availableQuantity,
      // User-Products only (the legacy branch ignores it and copies the
      // anchor's price down — ML requires a uniform family price there).
      // Resolved only in the branch that uses it: a child with no own `precos`
      // entry is a blocking issue there and irrelevant everywhere else.
      price: args.isUserProductSeller
        ? resolveMemberPrice(
            { pai: args.produto, membro: child.produto },
            { id: args.priceListId, nome: args.priceListNome },
            issues,
          )
        : null,
      pictureIds: child.pictureIds,
      attributeCombinations: vivas ?? finalCombos,
      attributes: attrs,
    };
  });

  // A variation being ADDED to a published listing combines what the live ones
  // combine, spelled as ML spells it — see `alinharVariacaoNova`.
  const semAlinhamento = new Set<number>();
  if (publicadas.length > 0) {
    const ocupadas = publicadas.map((p) => ({ nome: p.nome, combos: p.vivas }));
    args.variations.forEach((child, i) => {
      if (child.combinacoesVivas) return;
      const nome = child.produto.nome;
      const combos = alinharVariacaoNova(
        { nome, combos: variations[i]!.attributeCombinations },
        publicadas,
        issues,
      );
      if (combos == null) {
        semAlinhamento.add(i);
        return;
      }
      const repetida = ocupadas.find((o) => mesmaCombinacao(combos, o.combos));
      if (repetida) {
        issues.push(
          `a nova variação "${nome}" ficaria igual à variação "${repetida.nome}" no Mercado ` +
            `Livre (${combos.map((c) => c.value_name ?? c.value_id).join(', ')}), e ele não ` +
            `aceita duas variações iguais no mesmo anúncio`,
        );
      }
      ocupadas.push({ nome, combos });
      variations[i] = { ...variations[i]!, attributeCombinations: combos };
    });
  }

  // On what ML will actually hold: live combinations for the published ones. A
  // variation `alinharVariacaoNova` refused already has its own, clearer issue.
  validateCombinationsAcrossChildren(
    variations.flatMap((v, i) =>
      semAlinhamento.has(i)
        ? []
        : [{ nome: args.variations[i]!.produto.nome, combos: [...v.attributeCombinations] }],
    ),
    issues,
  );

  if (issues.length > 0) throw new MercadoLivrePublishError(issues);

  // #799 bug 4a: the link doc's own `title` wins. It used to be ignored here
  // entirely — and then clobbered with `produto.nome` on the way back — so an
  // operator could never give the listing an ML-optimised name of its own.
  // Blank means absent, the same rule `descricao` already follows.
  const linkTitle = args.link?.title?.trim() ?? '';

  return {
    isUpdate,
    isUserProductSeller: args.isUserProductSeller,
    title: linkTitle.length > 0 ? linkTitle : args.produto.nome,
    condition: resolveCondition(args.link, args.produto, args.condicao),
    sellerCustomField: args.linkDocId,
    categoryId: args.categoryId,
    listingTypeId: args.listingTypeId,
    price,
    availableQuantity: args.availableQuantity,
    pictures: args.pictures,
    videoId: args.link?.video_id ?? null,
    attributes: buildParentAttributes(args.produto, args.link, args.sizeChart?.chartId ?? null, {
      marca: args.marca,
      // Mirrors buildItemPayload's own `hasVariations`, which is
      // `!isUserProductSeller && variations.length > 0` — a UP seller emits no
      // variations array, so its parent SKU is the only one there is.
      includeSku: args.isUserProductSeller || variations.length === 0,
      skuPai: args.skuPai ?? null,
    }),
    variations,
    shippingMode: args.shippingMode ?? null,
  };
}
