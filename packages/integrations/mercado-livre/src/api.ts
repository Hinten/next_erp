import { z } from 'zod';
import { wireInt } from '@delfrance/core/wire';
import { type MlClaimSearchParams, validateClaimSearchParams } from './claimSearch';
import {
  MercadoLivreError,
  MercadoLivreHttpError,
  MercadoLivreLabelUnavailableError,
  MercadoLivreNetworkError,
  MercadoLivrePathParamError,
  MercadoLivreReauthRequiredError,
  MercadoLivreValidationError,
} from './errors';
import { DEFAULT_API_BASE_URL } from './oauth';
import { registrarFormatoDoEnvio } from './shipmentFields';
import {
  type MlActiveChartDomains,
  type MlBillingInfo,
  type MlCatalogDomain,
  type MlCategory,
  type MlCategoryAttribute,
  type MlCategoryListingType,
  type MlClaim,
  type MlAnswerResult,
  type MlPackMessages,
  type MlQuestion,
  type MlClaimMessage,
  type MlClaimAttachmentUpload,
  type MlExpectedResolution,
  type MlPartialRefundOffers,
  type MlClaimReason,
  type MlClaimSearch,
  type MlClaimAffectsReputation,
  type MlClaimReturn,
  type MlClaimReturnCost,
  type MlBillingOrderDetail,
  type MlDomainDiscovery,
  type MlItem,
  type MlItemsMultiget,
  type MlItemDescription,
  type MlCanInvoice,
  type MlFiscalInformation,
  type MlFiscalInformationBody,
  type MlFiscalInformationLink,
  type MlItemPrices,
  type MlListingPrices,
  type MlMigrationLiveListing,
  type MlUptinEligibility,
  type MlMissedFeeds,
  type MlModeration,
  type MlOrder,
  type MlOrderSearch,
  type MlFreeShippingOptions,
  type MlPack,
  type MlPayment,
  type MlPictureUpload,
  type MlSellerItemsScan,
  type MlSellerShippingSchedule,
  type MlShipment,
  type MlShipmentCarrier,
  type MlShipmentCosts,
  type MlShipmentInvoice,
  type MlShipmentOrder,
  type MlShipmentPayment,
  type MlShipmentSla,
  type MlSiteCategory,
  type MlSizeChartApi,
  type MlSizeChartDeleteResponse,
  type MlTechnicalSpecs,
  type MlTestUser,
  type MlUser,
  type MlUserProductFamily,
  type MlUserProductFamilyDetail,
  type MlUserProductItemsSearch,
  type MlUserProductStock,
  STOCK_LOCATION_TYPE,
  activeChartDomainsSchema,
  catalogDomainSchema,
  categoryAttributesSchema,
  categoryListingTypesSchema,
  categorySchema,
  domainDiscoverySchema,
  itemDescriptionSchema,
  mlCanInvoiceSchema,
  mlFiscalInformationLinkSchema,
  mlFiscalInformationSchema,
  itemPricesSchema,
  itemSchema,
  ML_MULTIGET_MAX_IDS,
  itemsMultigetBodySchema,
  itemsMultigetSchema,
  listingPricesSchema,
  migrationLiveListingSchema,
  uptinEligibilitySchema,
  mlBillingInfoSchema,
  mlClaimMessagesSchema,
  mlClaimAttachmentUploadSchema,
  mlExpectedResolutionsSchema,
  mlModerationsSchema,
  mlPartialRefundOffersSchema,
  mlClaimReasonSchema,
  mlClaimSchema,
  mlAnswerResultSchema,
  mlPackMessagesSchema,
  mlQuestionSchema,
  mlClaimSearchSchema,
  mlClaimAffectsReputationSchema,
  mlClaimReturnSchema,
  mlClaimReturnCostSchema,
  mlBillingOrderDetailsSchema,
  ML_BILLING_ORDER_DETAILS_MAX_IDS,
  mlMissedFeedsSchema,
  mlFreeShippingOptionsSchema,
  mlPaymentSchema,
  mlSellerShippingScheduleSchema,
  mlShipmentCostsSchema,
  mlShipmentCarrierSchema,
  mlShipmentInvoiceSchema,
  mlShipmentOrdersSchema,
  mlShipmentPaymentsSchema,
  mlShipmentSchema,
  mlShipmentSlaSchema,
  orderSchema,
  orderSearchSchema,
  packSchema,
  pictureUploadSchema,
  sellerItemsScanSchema,
  siteCategoriesSchema,
  sizeChartApiSchema,
  sizeChartDeleteResponseSchema,
  technicalSpecsSchema,
  testUserSchema,
  tokenErrorSchema,
  userProductFamilyDetailSchema,
  userProductFamilySchema,
  userProductItemsSearchSchema,
  userProductStockSchema,
  userSchema,
} from './types';

/**
 * The only characters an identifier may carry into a request PATH: ASCII
 * letters, digits, `_`, `-` and `:`.
 *
 * Every id Mercado Livre issues fits — `MLB1234`, `MLBU123`, `MLB123-ITM`,
 * `MLB-T_SHIRTS`, a size-chart row's `<chartId>:<n>`, `PDD9939`, and the
 * all-digit order / shipment / claim / family keys. None of the characters
 * that mean something to a URL parser does: `/`, `\`, `.`, `?`, `#`, `%`,
 * whitespace.
 */
const SEGMENTO_DE_CAMINHO = /^[A-Za-z0-9_:-]+$/;

/**
 * `valor` as ONE path segment, or a {@link MercadoLivrePathParamError}.
 *
 * `buildUrl` hands the path to `new URL(path, baseUrl)`, which RESOLVES it, so
 * an identifier is only a segment while it holds nothing the parser reads as
 * structure. This decides it for identifiers; free text (a SKU, a file name,
 * a message id) goes through {@link segmentoCodificado} instead —
 * `packages/config-eslint/rules/mercado-livre-path-params.test.js` reads this
 * file and fails on an interpolation that does neither.
 *
 * ⚠️ An allow-list, not an encoder. Encoding would turn a malformed id into a
 * well-formed request for some OTHER resource name; refusing keeps the failure
 * here, typed, before a token is read or a request is sent.
 *
 * ⚠️ A number goes through the same test as text, so `NaN`, `Infinity`, a
 * fraction and anything `String()` renders in exponent form are refused too.
 */
function segmento(valor: string | number, nome: string): string {
  if (typeof valor === 'number' ? !Number.isFinite(valor) : typeof valor !== 'string') {
    throw new MercadoLivrePathParamError(nome);
  }
  const texto = String(valor);
  if (!SEGMENTO_DE_CAMINHO.test(texto)) throw new MercadoLivrePathParamError(nome);
  return texto;
}

/**
 * Free text as ONE path segment: percent-encoded, or a
 * {@link MercadoLivrePathParamError} when no encoding can make it one.
 *
 * For values whose characters are not ours to restrict — a seller-typed SKU,
 * a file name, a message id. Encoding keeps every character inside the
 * segment, with three exceptions it leaves exactly as they are: the empty
 * string, `.` and `..`. None of them names a resource, and each changes which
 * path the request is for, so they are refused here rather than sent.
 *
 * ⚠️ Only the two literal dot forms need naming. A `%` is itself encoded, so
 * `%2e` goes out as `%252e` and stays an ordinary name.
 */
function segmentoCodificado(valor: string, nome: string): string {
  if (typeof valor !== 'string' || valor === '' || valor === '.' || valor === '..') {
    throw new MercadoLivrePathParamError(nome);
  }
  return encodeURIComponent(valor);
}

const DEFAULT_USER_AGENT = '@delfrance/erp-next';
const DEFAULT_MAX_RETRIES = 3;
/**
 * How many `GET /items/{id}` reads `getItemsByIds` keeps in flight. It replaced ML's
 * retired Multiget, so a 20-id chunk is now 20 requests: bounded, so a family
 * re-check cannot burst the application's rate limit.
 */
export const ITEMS_LEITURA_PARALELA = 4;

export interface MercadoLivreApiConfig {
  /**
   * Returns a live (non-expired) access token. Token refresh is the caller's
   * concern (the app-side token store) — this client just sends what it's given.
   */
  readonly getAccessToken: () => Promise<string>;
  /**
   * Evict this exact access token when ML answers 401 with `invalid_token`.
   * Permission/identity failures do not trigger it; the request is never replayed.
   */
  readonly onAccessTokenRejected?: (accessToken: string) => void;
  readonly baseUrl?: string;
  readonly userAgent?: string;
  readonly fetch?: typeof globalThis.fetch;
  /** Extra attempts on a **network** failure (fetch throw). Default 3. */
  readonly maxRetries?: number;
  /** Backoff (ms) before a network retry (attempt N, 1-based). Default 2^N·250ms; tests pass `() => 0`. */
  readonly retryDelayMs?: (attempt: number) => number;
}

interface RequestOpts {
  readonly query?: Record<string, string | number | undefined>;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly retryNetwork?: false;
}

/** Image bytes for `uploadPicture` (the server fetches them from Storage). */
export interface PictureFile {
  readonly filename: string;
  readonly contentType: string;
  readonly data: Uint8Array;
}

/** Raw label bytes from `getShipmentLabels` (a ZIP for both pdf and zpl2). */
export interface MlShipmentLabelResult {
  readonly bytes: Uint8Array;
  readonly contentType: string | null;
}

/**
 * Raw file bytes from either attachment endpoint — `downloadClaimAttachment`
 * (claims) or `downloadPostSaleAttachment` (post-sale messages).
 */
export interface MlAttachmentDownload {
  readonly bytes: Uint8Array;
  readonly contentType: string | null;
}

/**
 * A `GET /orders/{id}` answer plus whether ML returned a COMPLETE
 * representation (HTTP 200) or a partial one (HTTP 206 Partial Content).
 * `complete: false` also covers any other 2xx we can't positively call
 * complete — the flag is only ever trusted in the affirmative.
 */
export interface MlOrderResponse {
  order: MlOrder;
  complete: boolean;
}

export interface MercadoLivreApi {
  getMe(): Promise<MlUser>;
  getUser(id: number | string): Promise<MlUser>;
  /**
   * `POST /users/test_user` — mint a Mercado Livre **test user** on `siteId`.
   *
   * ML has no sandbox; this is the substitute. The caller's token must belong to
   * the real account that owns the ML application, and that account is capped at
   * **10 test users** with no endpoint that lists them and no password recovery.
   *
   * ⚠️ The response contains a **password shown exactly once**. This method
   * deliberately bypasses the shared `parseOk` so no failure path can echo it —
   * see {@link testUserSchema}. Persist the result before doing anything else.
   */
  criarUsuarioTeste(siteId: string): Promise<MlTestUser>;
  getItem(id: string): Promise<MlItem>;
  /**
   * Up to {@link ML_MULTIGET_MAX_IDS} items in ML's **Multiget** shape — one
   * `{ code, body }` entry per id, in request order (see
   * {@link itemsMultigetSchema} for why `code` must be read).
   *
   * ⚠️ No longer ONE request: ML retired `GET /items?ids=` for this application
   * (403 `ResourceDeprecated` / 429 `local_rate_limited`, 2026-12-21), so each id
   * is read with `GET /items/{id}?attributes=…` ({@link ITEMS_LEITURA_PARALELA} at
   * a time). A 404 stays a per-entry `code: 404`; any other failure throws.
   *
   * `attributes` trims the response to the named fields. Omit it for whole items
   * — but prefer naming them: this exists to make a bulk check affordable, and an
   * unfiltered multiget of 20 full listings is a large body for two fields.
   *
   * ⚠️ Passing more than {@link ML_MULTIGET_MAX_IDS} ids throws `MercadoLivreError`
   * BEFORE the request. ML itself does not error on an over-long multiget — it
   * TRUNCATES, so the answer silently describes a prefix — and a caller deciding
   * what to close or delete from that difference would act on a set it only
   * partly verified. "Chunk at the call site" was a convention held in this
   * comment; the refusal makes it a property of the seam. Chunk at
   * {@link ML_MULTIGET_MAX_IDS}.
   */
  getItemsByIds(ids: readonly string[], attributes?: readonly string[]): Promise<MlItemsMultiget>;
  /**
   * `GET /moderations/last_moderation/{referenceId}` — the ACTIVE moderation(s)
   * on one element, with ML's own REASON and REMEDY texts (#1087).
   *
   * ⚠️ `referenceId` is `{element_id}-{element_type}`, NOT a bare item id — for a
   * listing that is `` `${itemId}-ITM` `` ({@link ML_MODERATION_ELEMENT}). The ML
   * docs derive it straight from an `/items` notification, which is what makes
   * this callable from the status-sync with no extra lookup. Passing a bare item
   * id is a silent miss, not an error.
   *
   * ⚠️ A **404 means "not moderated"** — the ordinary answer for a healthy
   * listing, and data rather than a failure. Callers must narrow it
   * (`err instanceof MercadoLivreHttpError && err.status === 404`) and treat it
   * as an empty result; anything else is transient and must rethrow.
   */
  getLastModeration(referenceId: string): Promise<MlModeration[]>;
  /** `GET /items/{id}/prices` — the listing's price set, consulted on the `items_prices` webhook topic (Step 11). */
  getPrices(itemId: string): Promise<MlItemPrices>;
  getOrder(id: number | string): Promise<MlOrder>;
  /**
   * `GET /orders/{id}` with the response's completeness exposed. ML answers
   * **`206 Partial Content`** for an order it can only partly materialize, and a
   * partial body simply OMITS fields rather than nulling them. Only a caller
   * that must tell "ML said this field is null" from "ML didn't say" needs this
   * — today that is the `orderML` mirror refresh (#793); everything else should
   * use the plain `getOrder`.
   */
  getOrderResponse(id: number | string): Promise<MlOrderResponse>;
  getPack(id: number | string): Promise<MlPack>;
  searchOrders(params: {
    seller: number | string;
    [key: string]: string | number | undefined;
  }): Promise<MlOrderSearch>;

  /** `GET /collections/{paymentId}` — a Mercado Pago payment tied to an ML order (order import, Step 9). */
  getPayment(paymentId: number | string): Promise<MlPayment>;
  /** `GET /shipments/{shipmentId}` — a shipment tied to an ML order (order import, Step 9). */
  getShipment(shipmentId: number | string): Promise<MlShipment>;
  /** Resolve the carrier's public tracking page for one shipment. */
  getShipmentCarrier(shipmentId: number | string): Promise<MlShipmentCarrier>;
  /**
   * `GET /shipments/{shipmentId}/payments` — the shipping-cost payments for a
   * shipment. **The endpoint returns a bare JSON array**, not a `results`
   * envelope (order import, Step 9).
   */
  getShipmentPayments(shipmentId: number | string): Promise<MlShipmentPayment[]>;
  /**
   * `GET /shipments/{shipmentId}/costs` — what each party actually pays for the
   * shipment (order import, Step 9). **The authoritative source for the SELLER's
   * freight cost**, which the `x-format-new` body stopped carrying when it
   * dropped `base_cost` (#957).
   *
   * ⚠️ `senders` is a LIST — one shipment may cover products from several
   * sellers — so the caller must match on its own `user_id`, never take
   * `senders[0]`. `resolveShipmentSellerCost` in `apps/mercado-livre` is the one
   * reader and does exactly that.
   *
   * Unlike `/payments`, this resource does NOT require the shipment to be tied to
   * a `pack_id`.
   */
  getShipmentCosts(shipmentId: number | string): Promise<MlShipmentCosts>;
  /**
   * `GET /shipments/{shipmentId}/orders` — the orders covered by a shipment and,
   * per (order, listing, variation) row, the units the buyer requested.
   * **Returns a bare JSON array**, not a `results` envelope, and requires the
   * `X-New-Domain: true` header.
   *
   * Feeds the shipment↔pedido item cross-check (`applyFreteStep`, #669); see
   * `mlShipmentOrderSchema` for why this resource rather than the legacy
   * `/shipments/{id}/items`. A documented `204 No Content` parses to `[]`, which
   * callers must read as "ML told us nothing", NOT as "the shipment is empty".
   */
  getShipmentOrders(shipmentId: number | string): Promise<MlShipmentOrder[]>;
  /**
   * `GET /shipments/{shipmentId}/sla` — the dispatch deadline for a shipment
   * (order import, Step 9). Deliberately does NOT send `x-format-new` (#957):
   * ML's documented example for this resource omits it and the response is
   * unchanged by it, so sending it would be speculative.
   */
  getShipmentSla(shipmentId: number | string): Promise<MlShipmentSla>;
  /**
   * `POST /shipments/{shipmentId}/invoice_data?siteId=MLB` — uploads the signed
   * `nfeProc` XML raw (Content-Type `application/xml`, Authorization Bearer
   * header — NOT the legacy query-string token). Unlocks the label: substatus
   * `invoice_pending` → `ready_to_print` (Step 12, issue #739).
   */
  sendShipmentInvoiceData(shipmentId: number | string, xml: string): Promise<MlShipmentInvoice>;
  /** `GET /shipments/{shipmentId}/invoice_data?siteId=MLB` — the saved invoice for a shipment (diagnosis/smoke). */
  getShipmentInvoiceData(shipmentId: number | string): Promise<MlShipmentInvoice>;
  /**
   * `GET /shipment_labels?shipment_ids=&response_type=` — the shipment label
   * as raw ZIP bytes (both formats come zipped: pdf → a PDF inside, zpl2 → a
   * `.txt` of ZPL). A 400 with a `failed_shipments` body throws
   * `MercadoLivreLabelUnavailableError` carrying the ML message so the caller
   * can react to `invoice_pending` (upload the NF-e first).
   */
  getShipmentLabels(shipmentId: string, format: 'pdf' | 'zpl2'): Promise<MlShipmentLabelResult>;
  /**
   * `GET /users/{sellerId}/shipping/schedule/{logisticType}` — the seller's
   * weekly dispatch-window schedule, used to compute the next valid dispatch
   * slot when the shipment SLA call fails (order import, Step 9).
   */
  getSellerShippingSchedule(
    sellerId: number | string,
    logisticType: string,
  ): Promise<MlSellerShippingSchedule>;
  /**
   * `GET /users/{sellerId}/shipping_options/free` — ML's shipping-cost estimate
   * for one item, and the weight it BILLS for
   * (`coverage.all_country.billable_weight`, in grams).
   *
   * The importer's only use is that weight, as the last resort for a listing ML
   * carries no `WEIGHT`/`SELLER_PACKAGE_WEIGHT` on. ML documents this as working
   * only for items live on the marketplace, so a paused/closed listing answering
   * 4xx is EXPECTED — callers degrade, they do not fail.
   */
  getFreeShippingOptions(
    sellerId: number | string,
    params: { itemId: string; freeShipping?: boolean },
  ): Promise<MlFreeShippingOptions>;
  /**
   * `GET /orders/{orderId}/billing_info` — buyer fiscal data for NF-e
   * emission. Sent with header `x-version: 2` (order import, Step 9).
   */
  getOrderBillingInfo(orderId: number | string): Promise<MlBillingInfo>;

  /**
   * `GET /sites/MLB/user-products-families/{familyId}` — sibling User-Product
   * ids of a family (User-Products model family fan-out, #521).
   */
  getUserProductFamily(familyId: string): Promise<MlUserProductFamily>;
  /**
   * `GET /user-products-families/{familyId}` — the família's OWN record: its
   * PARENT_PK attributes, `child_attributes_ids` and `custom_attributes_names`,
   * i.e. which attributes are "de agrupamento". ⚠️ A different resource from
   * {@link getUserProductFamily} (no `/sites/MLB` prefix, a different body).
   * The publish fan-out reads it before it edits any member: from 21/12/2026
   * `PUT /items/{id}` refuses those attributes on a User-Products listing.
   */
  getUserProductFamilyDetail(familyId: string): Promise<MlUserProductFamilyDetail>;
  /**
   * `GET /users/{sellerId}/items/search?user_product_id=<csv>` — resolves a
   * batch of User-Product ids to their MLB item ids (#521 family fan-out).
   *
   * ⚠️ Without `page` this returns ML's DEFAULT first page, and the response
   * gives no way to tell that from a complete answer unless you read
   * `paging.total`. A caller that needs completeness — the publish orphan sweep
   * decides what to CLOSE from this — must pass an explicit `limit`/`offset` and
   * check `paging` (see `resolveFamilyItemIds`).
   *
   * `status` is ML's own listing-state filter on this endpoint (*Busca de itens*
   * → "Por estado"), narrowing the answer to e.g. the `active` members of a
   * family. ⚠️ A caller must still tolerate an EMPTY result when it passes one:
   * ML combining two filters is not something this repo can exercise (no
   * sandbox), so a filtered search that comes back empty means "no such member
   * OR the filter was not honoured", and the only safe reading is to retry
   * unfiltered (`resolveAnuncioUrl`).
   */
  searchItemsByUserProduct(
    sellerId: number,
    userProductIds: readonly string[],
    page?: { limit?: number; offset?: number; status?: string },
  ): Promise<MlUserProductItemsSearch>;
  /**
   * `GET /user-products/{userProductId}/stock` — the per-location stock of a
   * User Product, **plus the `x-version` header** (#706).
   *
   * ⚠️ The header is not an optimisation, it is the write protocol: a
   * `PUT …/stock/type/{type}` without `x-version` is a **400**, and with a stale
   * one a **409**. That is why this is the only reader in the client that
   * returns headers — the version is half the answer.
   *
   * `version` is `null` only if ML omits the header, which the docs say cannot
   * happen; the caller must treat that as "cannot write", never as "no version
   * needed".
   *
   * ⚠️ A UP with no initialised stock answers `stock-locations not found`
   * (a `MercadoLivreHttpError`), NOT an empty `locations` array.
   */
  getUserProductStock(
    userProductId: string,
  ): Promise<{ stock: MlUserProductStock; version: string | null }>;
  /**
   * `PUT /user-products/{userProductId}/stock/type/seller_warehouse` — the ONLY
   * way to move stock on a multiorigin (`warehouse_management`) account (#706).
   * `PUT /items` `available_quantity` is silently ignored there, frequently
   * answering 200 OK.
   *
   * `version` is the `x-version` from {@link getUserProductStock}; a stale one
   * raises `MercadoLivreHttpError` **409**, which the caller answers by
   * re-reading and retrying — see `isVersionConflict`.
   *
   * ⚠️ `locations` REPLACES the `seller_warehouse` set, so a caller must echo
   * back every location the read returned, changing only the quantities it
   * owns. Sending a subset is how you zero a warehouse you did not mean to
   * touch.
   *
   * ⚠️ A seller holding `warehouse_management` WITHOUT `multiwarehouse` manages
   * exactly one depósito, and ML answers 400 ("seller with a single warehouse
   * cannot update stock across multiple network nodes") to a request spanning
   * more than one `network_node_id`.
   *
   * Returns the response `x-version` like {@link getUserProductStock} does. A
   * successful write earns a NEW version, and handing it back is what lets a
   * caller write the same UP twice without paying a second `GET` on a
   * rate-limited endpoint family. `version` is null if ML omits the header.
   *
   * ⚠️ `stock` is **nullable**, and that is not defensiveness for its own sake:
   * `parseOk` feeds the schema `null` when the body is empty, so parsing this
   * response as a bare object would turn a bare-ack answer (204, or 200 with no
   * body) into a `MercadoLivreValidationError` — reporting a write that LANDED
   * as a failure. Whether ML echoes the resource here is not documented, and the
   * wrong guess is expensive: the caller would latch the listing with a
   * `lastError` that never clears while the quantity on ML is in fact correct.
   */
  putUserProductSellerWarehouseStock(
    userProductId: string,
    version: string,
    locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
  ): Promise<{ stock: MlUserProductStock | null; version: string | null }>;
  /**
   * `GET /items/{id}/migration_live_listing` — the new User-Products items a
   * legacy `variations[]` listing was migrated to (User-Products migration,
   * #441).
   */
  getMigrationLiveListing(itemId: string): Promise<MlMigrationLiveListing>;
  validateUptin(itemId: string): Promise<MlUptinEligibility>;
  startUptin(itemId: string): Promise<void>;
  /**
   * `GET /users/{sellerId}/items/search?search_type=scan[&scroll_id=]` — one
   * page of the seller's full listing set (mass import scan, #621). Pass the
   * previous page's `scroll_id` to continue; omit/`null` to start a new scan.
   */
  scanSellerItems(sellerId: number, scrollId?: string | null): Promise<MlSellerItemsScan>;

  /** `POST /items` — first publish. Build the body with `buildItemPayload`. */
  createItem(payload: Record<string, unknown>): Promise<MlItem>;
  /** `PUT /items/{id}` — update / status transitions (`{ status: 'paused' }`…). */
  updateItem(id: string, payload: Record<string, unknown>): Promise<MlItem>;
  getItemDescription(id: string): Promise<MlItemDescription>;
  /**
   * `POST /items/{id}/description` (create) or, with `replace`, the
   * `PUT …/description?api_version=2` variant that swaps an existing one.
   */
  setItemDescription(
    id: string,
    plainText: string,
    opts?: { replace?: boolean },
  ): Promise<MlItemDescription>;
  /**
   * `POST /items/fiscal_information` — register ONE fiscal SKU with ML's
   * Faturador (#745). The SKU is seller-scoped: a second POST for the same SKU
   * is refused, so a caller that may be re-sending goes through
   * {@link MercadoLivreApi.updateFiscalInformation} first.
   */
  createFiscalInformation(body: MlFiscalInformationBody): Promise<MlFiscalInformation>;
  /**
   * `PUT /items/fiscal_information/{sku}` — a FULL replace of a registered SKU
   * (the POST body without `sku`). An unknown SKU is an `MercadoLivreHttpError`
   * — which status ML answers it with is a settle-live item (`LIVE-TEST.md`).
   */
  updateFiscalInformation(
    sku: string,
    body: Omit<MlFiscalInformationBody, 'sku'>,
  ): Promise<MlFiscalInformation>;
  /**
   * `POST /items/fiscal_information/items` — link a registered SKU to a
   * listing. `variationId` only for a legacy `variations[]` item; `null` omits
   * the key, which ML documents as the no-variation shape. Under User Products
   * ML replicates the link to the item's siblings of the SAME user product.
   */
  linkFiscalInformationItem(link: {
    sku: string;
    itemId: string;
    variationId: string | number | null;
  }): Promise<MlFiscalInformationLink>;
  /** `GET /can_invoice/items/{id}[/variations/{vid}]` — can the Faturador invoice it? */
  getCanInvoice(itemId: string, variationId?: string | number | null): Promise<MlCanInvoice>;
  /** `GET /sites/MLB/domain_discovery/search?q=` — category suggestion. */
  suggestCategories(query: string, limit?: number): Promise<MlDomainDiscovery>;
  getCategory(id: string): Promise<MlCategory>;
  getCategoryAttributes(id: string): Promise<MlCategoryAttribute[]>;
  /** `GET /sites/MLB/categories` — the roots of the category tree. */
  listSiteCategories(): Promise<MlSiteCategory[]>;
  /**
   * `GET /categories/{id}/listing_types` — the types available for a LEAF
   * category. ML serves nothing useful for a non-leaf, so callers gate on
   * `children_categories` being empty first.
   */
  getCategoryListingTypes(categoryId: string): Promise<MlCategoryListingType[]>;
  /**
   * `GET /sites/MLB/listing_prices` — fee preview for a price + listing type,
   * the source of the link doc's `comissao`.
   */
  getListingPrices(input: {
    price: number;
    listingTypeId: string;
    categoryId?: string | null;
  }): Promise<MlListingPrices>;
  /** `POST /pictures/items/upload` (multipart) — returns the ML picture id. */
  uploadPicture(file: PictureFile): Promise<MlPictureUpload>;

  /** `GET /domains/{id}/technical_specs` — full domain spec (grids incluídas). */
  getDomainTechnicalSpecs(domainId: string): Promise<MlTechnicalSpecs>;
  /**
   * `POST /domains/{id}/technical_specs?section=grids` — the concrete grid
   * columns for the chosen template attributes (GENDER/BRAND/filters). The
   * body mirrors the old app: `{ attributes: [...] }`.
   */
  getGridTechnicalSpecs(
    domainId: string,
    attributes: Array<Record<string, unknown>>,
  ): Promise<MlTechnicalSpecs>;
  /** `POST /catalog/charts` — create a seller size chart (full chart back). */
  createSizeChart(payload: Record<string, unknown>): Promise<MlSizeChartApi>;
  /** `GET /catalog/charts/{id}` — one chart, incl. `chart_status` while a deletion is pending. */
  getSizeChart(chartId: string): Promise<MlSizeChartApi>;
  /** Search by account and domain. Suggestions still need seller verification. */
  searchSizeCharts(input: {
    sellerId: number;
    domainId: string;
    attributes: Array<Record<string, unknown>>;
    offset: number;
    limit: number;
  }): Promise<{ charts: MlSizeChartApi[]; paging?: { total: number } }>;
  /**
   * `DELETE /catalog/charts/{id}` — REQUEST the chart's removal. ML acks 200 and
   * then checks asynchronously (up to 24h) that no listing still links it;
   * a chart still in use is silently kept. Poll `getSizeChart` for the verdict.
   */
  deleteSizeChart(chartId: string): Promise<MlSizeChartDeleteResponse>;
  /** `PUT /catalog/charts/{id}` — rename (`{names: {MLB: nome}}`). */
  updateSizeChartName(chartId: string, names: Record<string, string>): Promise<MlSizeChartApi>;
  /** `POST /catalog/charts/{id}/rows` — add a row (full chart back). */
  addSizeChartRow(chartId: string, row: Record<string, unknown>): Promise<MlSizeChartApi>;
  /** `PUT /catalog/charts/{id}/rows/{rowId}` — update a row (FULL row id `'<chart>:<n>'`). */
  updateSizeChartRow(
    chartId: string,
    rowId: string,
    row: Record<string, unknown>,
  ): Promise<MlSizeChartApi>;
  /** `GET /catalog/charts/{site}/configurations/active_domains` — server-side only. */
  getActiveChartDomains(): Promise<MlActiveChartDomains>;
  /** `GET /catalog_domains/{id}` — domain label for pickers. */
  getCatalogDomain(domainId: string): Promise<MlCatalogDomain>;

  /**
   * `GET /questions/{questionId}?api_version=4` — one pre-sale question (#532).
   *
   * `api_version=4` is NOT optional: without it ML returns the legacy shape,
   * which omits `buyer_id` and nests the asker differently. The importer keys
   * the contact on that id, so the older shape would silently lose it.
   */
  getQuestion(questionId: number): Promise<MlQuestion>;

  /**
   * `POST /answers` — answer a question (#533). Body `{ question_id, text }`.
   *
   * ⚠️ SINGLE-SHOT and PUBLIC. Once it lands the question flips to `ANSWERED`
   * and the answer is visible on the listing; there is no edit and no retract.
   * Callers must re-check the status against LIVE ML immediately before
   * calling, never against a stored copy.
   *
   * ML caps an answer at 2000 characters.
   */
  answerQuestion(questionId: number, text: string): Promise<MlAnswerResult>;

  /** `DELETE /questions/{id}` — remove a question from the listing (#533). */
  deleteQuestion(questionId: number): Promise<void>;

  /**
   * `POST /users/{sellerId}/questions_blacklist` — stop a buyer from asking
   * further questions on this seller's listings (#533).
   */
  blockUserFromQuestions(sellerId: number, buyerId: number): Promise<void>;

  /**
   * `POST /messages/packs/{packId}/sellers/{sellerId}?tag=post_sale` — reply on
   * a post-sale thread (#533).
   *
   * ⚠️ `to.user_id` is the thread’s **counterparty**, which is the site’s
   * messaging AGENT on a thread ML has migrated to the 02/02/2026 architecture
   * and the **real buyer id** on one it has not. The rollout is progressive, so
   * neither is right unconditionally — the caller derives it from the thread
   * (`postSaleRecipientUserId`). Getting it wrong fails asymmetrically: the agent
   * on a legacy thread is a hard `400 … does not belong to pack`, the buyer on a
   * migrated one is a **200** that reaches nobody.
   *
   * ML also caps the body at the thread’s own `seller_max_message_length`, which
   * the caller reads from a prior GET.
   */
  sendPackMessage(
    packId: string,
    sellerId: string,
    body: { text: string; toUserId: number; attachments?: readonly string[] },
  ): Promise<void>;

  /**
   * `GET /messages/{messageId}?tag=post_sale` — ONE post-sale message, used to
   * resolve a `messages` notification's bare id to the pack it belongs to
   * (#532).
   *
   * ⚠️ `mark_as_read=false` is deliberate. The plain GET MARKS THE THREAD READ
   * as a side effect, and an importer must not silently clear the buyer's
   * unread state — that is an operator decision, and ML surfaces unread
   * counts the seller relies on.
   */
  getMessage(messageId: string): Promise<MlPackMessages>;

  /**
   * `GET /messages/packs/{packId}/sellers/{sellerId}?tag=post_sale` — a pack's
   * whole thread, WITH the `conversation_status` that says whether we can
   * still reply (#532). Same `mark_as_read=false` reasoning as above.
   *
   * When a pack id is absent ML accepts the ORDER id in the same position,
   * keeping the `/packs/` path — that fallback is the caller's to apply.
   */
  /**
   * `GET /messages/packs/{packId}/sellers/{sellerId}?tag=post_sale&mark_as_read=false`
   * — ONE page of a post-sale thread, plus `conversation_status` and the live
   * `seller_max_message_length`.
   *
   * ⚠️ **Paginated, with a default page of 10.** Callers that need the whole
   * thread must loop on `paging.total`; a bare call returns the first ten
   * messages and nothing says so.
   *
   * ⚠️ `mark_as_read=false` is not optional. The plain GET marks the thread
   * read as a side effect, and an importer must not clear the unread state the
   * seller relies on.
   */
  getPackMessages(
    packId: string,
    sellerId: string,
    paginacao?: { limit?: number; offset?: number },
  ): Promise<MlPackMessages>;

  /** `GET /post-purchase/v1/claims/{claimId}` — one claim (claims import, Step 14). */
  getClaim(claimId: number): Promise<MlClaim>;
  /**
   * `GET /post-purchase/v1/claims/{claimId}/messages` — the claim's message
   * thread. **The endpoint returns a bare JSON array**, not a `results`
   * envelope (claims import, Step 14).
   */
  getClaimMessages(claimId: number): Promise<MlClaimMessage[]>;
  /**
   * `GET /post-purchase/v1/claims/reasons/{reasonId}` — the human-readable
   * claim reason. The legacy client needed a token-in-header special case for
   * exactly this endpoint (api.dart:1501 `tokenOnHeader: true`) — moot here
   * because `request()` ALWAYS sends the Bearer header.
   */
  getClaimReason(reasonId: string): Promise<MlClaimReason>;

  /* ---------------------- Claim respond + resolve (#768) ---------------- */

  /**
   * `POST /post-purchase/v1/claims/{id}/actions/send-message`.
   *
   * ⚠️ `receiverRole` is not cosmetic. Once a mediation is open ML routes the
   * seller's messages through the mediator and a message aimed at the
   * complainant is refused — derive it from the available action rather than
   * guessing (`receiverRoleDaAcao`).
   *
   * ⚠️ `attachments` must be OMITTED, not empty: ML validates the keys it is
   * given, so `[]` invites a 422 for nothing.
   */
  sendClaimMessage(
    claimId: number,
    body: { receiverRole: string; message: string; attachments?: readonly string[] },
  ): Promise<void>;

  /**
   * `POST /post-purchase/v1/claims/{id}/attachments` — multipart, returns the
   * key a message then references.
   *
   * ⚠️ 5 MB, JPG/PNG/PDF, filename ≤125 chars of `[a-zA-Z0-9_\-.]` — and the
   * key EXPIRES in 48h if no message claims it (see `ML_CLAIM_ANEXO`).
   */
  uploadClaimAttachment(
    claimId: number,
    file: { data: Uint8Array; filename: string; contentType: string },
  ): Promise<MlClaimAttachmentUpload>;

  /** `POST …/actions/open-dispute` — escalate to a Mercado Livre mediator. */
  openClaimDispute(claimId: number): Promise<MlClaim>;

  /** `POST …/expected-resolutions/refund` — refund the buyer in full; closes the claim. */
  refundClaim(claimId: number): Promise<MlExpectedResolution[]>;

  /** `POST …/expected-resolutions/allow-return` — accept the product back. */
  allowClaimReturn(claimId: number): Promise<MlExpectedResolution[]>;

  /**
   * `GET …/partial-refund/available-offers` — the ONLY percentages ML accepts.
   * Read this before offering one; see {@link partialRefundClaim}.
   */
  getClaimPartialRefundOffers(claimId: number): Promise<MlPartialRefundOffers>;

  /**
   * `POST …/expected-resolutions/partial-refund` with `{ percentage }`.
   *
   * ⚠️ The percentage MUST come from `getClaimPartialRefundOffers`. ML answers
   * `400 "Percentage not found 35.0"` for anything else, refuses 100% here
   * (that is the full-refund endpoint), and silently defaults to 50% if none
   * is sent at all — which would refund half the order by omission.
   */
  partialRefundClaim(claimId: number, percentage: number): Promise<MlExpectedResolution[]>;
  /**
   * `GET …/claims/{id}/expected-resolutions` — what each party WANTS out of the
   * claim, and whether it is `pending` / `accepted` / `rejected`.
   *
   * ⚠️ Read-side counterpart of the four resolution POSTs, and the one an
   * operator needs FIRST: choosing between refund, partial refund and
   * allow-return without knowing what the buyer asked for is guessing. The
   * POSTs already return this same array as their write result.
   */
  getClaimExpectedResolutions(claimId: number): Promise<MlExpectedResolution[]>;

  /**
   * `GET /post-purchase/v1/claims/search` — paged claims; only provided params
   * are sent.
   *
   * ⚠️ **The query is validated locally first** and an invalid one throws
   * `MercadoLivreClaimSearchParamsError` without a round trip. ML requires at
   * least one real FILTER (`offset`/`limit`/`sort`/`range` do not count) and
   * imposes several pairwise dependencies; see `claimSearch.ts` for the whole
   * set and where each rule comes from.
   *
   * ⚠️ This signature used to accept `status | stage | limit | offset` only,
   * which could not express a single one of ML's recommended filters. Its base
   * recommendation is `players.user_id` + `players.role`.
   */
  searchClaims(params: MlClaimSearchParams): Promise<MlClaimSearch>;
  /**
   * `GET /post-purchase/v1/claims/{claimId}/attachments/{filename}/download` —
   * a claim-message attachment as raw bytes (legacy `getAttachment`,
   * api.dart:1533-1539). The `filename` ML issues is the download key.
   */
  downloadClaimAttachment(claimId: number, filename: string): Promise<MlAttachmentDownload>;

  /* ------------------ Devolução audit reads ("auditoria") ------------------ */

  /**
   * `GET /post-purchase/v1/claims/{id}/affects-reputation` — whether this claim
   * counts against the seller's reputation (`affected` · `not_affected` ·
   * `not_applies`). Errors propagate as usual; the caller decides what a 401/403
   * means (a missing permission, never "not affected").
   */
  getClaimAffectsReputation(claimId: number): Promise<MlClaimAffectsReputation>;
  /**
   * `GET /post-purchase/v2/claims/{id}/returns` — the claim's return, or `null`
   * when ML answers **404** (the claim has no return).
   */
  getClaimReturns(claimId: number): Promise<MlClaimReturn | null>;
  /**
   * `GET /post-purchase/v1/claims/{id}/charges/return-cost` — the return's
   * shipping cost, or `null` on a **404**. ⚠️ Unconfirmed for MLB, so `null` means
   * "not offered here", never "costs nothing".
   */
  getClaimReturnCost(claimId: number): Promise<MlClaimReturnCost | null>;
  /**
   * `GET /billing/integration/group/ML/order/details?order_ids=…` — the billed
   * charges and credits per order. 1 to {@link ML_BILLING_ORDER_DETAILS_MAX_IDS}
   * ids, else a `RangeError` before any request. Needs the ML app's
   * **"Faturamento"** functional permission: without it ML answers 401/403, which
   * surfaces as `MercadoLivreReauthRequiredError` (401) / `MercadoLivreHttpError`
   * (403) — the caller must read both as "sem permissão", never as "no charges".
   */
  getBillingOrderDetails(orderIds: readonly (string | number)[]): Promise<MlBillingOrderDetail[]>;
  /**
   * `GET /messages/attachments/{id}?tag=post_sale&site_id=MLB` — a post-sale
   * message attachment as raw bytes.
   *
   * ⚠️ NOT symmetric with the claims endpoint, in three ways that each cost a
   * round trip to discover:
   *  - `site_id` is a REQUIRED query param here (omitting it is a documented
   *    400, `Invalid site_id`); the claims endpoint has no such param.
   *  - the id is the attachment's opaque `filename` from
   *    `message_attachments[]` (`<userId>_<uuid>.<ext>`), never
   *    `original_filename`.
   *  - ML documents NO 404 for this route — only 400 and 500 — so a
   *    permanently missing file arrives as a 500. The caller classifies any
   *    non-2xx as deterministic and skips; see `orderMessageAttachments.ts`.
   */
  downloadPostSaleAttachment(attachmentId: string): Promise<MlAttachmentDownload>;

  /**
   * `GET /missed_feeds?app_id=&limit=&offset=[&topic=]` (#812) — the
   * notifications Mercado Livre gave up delivering to our callback. An entry is
   * filed only after ML's **8th retry (~1h)** failed to get a 200, and is
   * retained **2 days**.
   *
   * ⚠️ There is **no time filter** and **no consume/ack**: reading does not
   * remove an entry, so the same one reappears until it expires. The caller
   * must therefore be idempotent, and must NOT keep a `sent`-based cursor —
   * an entry filed after a run would sit permanently below such a cursor.
   *
   * `items` requires `siteId`; query each site separately. Other topics can
   * use the app-wide feed or the documented `topic` filter.
   */
  getMissedFeeds(params: {
    appId: string;
    /** Required by ML for topic=items. */
    siteId?: string;
    topic?: string;
    limit?: number;
    offset?: number;
  }): Promise<MlMissedFeeds>;
}

export function createMercadoLivreApi(config: MercadoLivreApiConfig): MercadoLivreApi {
  const baseUrl = config.baseUrl ?? DEFAULT_API_BASE_URL;
  const userAgent = config.userAgent ?? DEFAULT_USER_AGENT;
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  const backoff = config.retryDelayMs ?? ((attempt: number) => 2 ** attempt * 250);

  function buildUrl(path: string, query?: RequestOpts['query']): string {
    const url = new URL(path, baseUrl);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  /**
   * Fetch with the network-retry policy shared by EVERY endpoint (JSON and
   * multipart alike): only a fetch throw (no response — genuine network
   * failure) retries, with backoff; any HTTP response, 429/5xx included, is
   * returned as-is — retrying a non-idempotent write could double-execute.
   * Re-sending the same body object across attempts is safe for both string
   * and FormData bodies (fetch serializes per request).
   */
  async function fetchWithNetworkRetry(
    url: string,
    init: RequestInit,
    networkMessage: string,
    retries = maxRetries,
  ): Promise<Response> {
    let attempt = 0;
    for (;;) {
      try {
        return await fetchImpl(url, init);
      } catch (err) {
        if (attempt < retries) {
          attempt += 1;
          await sleep(backoff(attempt));
          continue;
        }
        throw new MercadoLivreNetworkError(
          `${networkMessage}: ${err instanceof Error ? err.message : 'fetch falhou'}`,
          err,
        );
      }
    }
  }

  function responseError(
    res: Response,
    request: { method: string; url: string },
    accessToken: string,
  ): Promise<Error> {
    return toHttpError(res, request, () => config.onAccessTokenRejected?.(accessToken));
  }

  async function requestWithStatus<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    opts: RequestOpts = {},
  ): Promise<{ data: T; status: number; headers: Headers }> {
    const url = buildUrl(path, opts.query);
    // Fetch the token once; it stays valid across the (few, quick) retries.
    const token = await config.getAccessToken();

    const res = await fetchWithNetworkRetry(
      url,
      {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      },
      'Falha de rede ao contatar o Mercado Livre',
      opts.retryNetwork === false ? 0 : maxRetries,
    );

    // 2xx (incl. 206 Partial Content, valid for orders) → parse + validate.
    if (res.ok)
      return { data: await parseOk(res, schema), status: res.status, headers: res.headers };
    throw await responseError(res, { method, url }, token);
  }

  /** `requestWithStatus` for the (overwhelming) majority of callers, which only
   * ever need the body. Reach for `requestWithStatus` when 200-vs-206 changes
   * what the caller does (the order mirror, `getOrderResponse`) or when a
   * RESPONSE HEADER is part of the answer (`x-version`, `getUserProductStock`). */
  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    opts: RequestOpts = {},
  ): Promise<T> {
    const { data } = await requestWithStatus(method, path, schema, opts);
    return data;
  }

  /**
   * A write whose RESPONSE BODY carries nothing the caller needs — ML answers
   * these with a bare 200/201, an empty body, or a confirmation string.
   *
   * Still goes through the full auth/retry/error mapping: a 401 becomes a
   * reauth error and a non-2xx becomes `MercadoLivreHttpError`, which is what
   * lets the routes tell an operator WHY a send was refused.
   */
  async function requestVoid(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<void> {
    await requestWithStatus(method, path, z.unknown(), body === undefined ? {} : { body });
  }

  /**
   * Multipart upload — same auth/retry/error mapping as `request`, no JSON body.
   *
   * Generic over the endpoint because claims upload attachments through the
   * identical machinery at a different path (#768).
   */
  async function uploadMultipart<T>(
    path: string,
    file: { data: Uint8Array; filename: string; contentType: string },
    schema: z.ZodType<T>,
    mensagemDeRede: string,
  ): Promise<T> {
    const token = await config.getAccessToken();
    const form = new FormData();
    // Uint8Array → ArrayBuffer slice so the Blob owns plain bytes.
    const bytes = file.data.buffer.slice(
      file.data.byteOffset,
      file.data.byteOffset + file.data.byteLength,
    ) as ArrayBuffer;
    form.append('file', new Blob([bytes], { type: file.contentType }), file.filename);

    const url = buildUrl(path);
    const res = await fetchWithNetworkRetry(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
          // NOTE: no Content-Type — fetch sets the multipart boundary itself.
        },
        body: form,
      },
      mensagemDeRede,
    );
    if (res.ok) return parseOk(res, schema);
    throw await responseError(res, { method: 'POST', url }, token);
  }

  function uploadPicture(file: PictureFile): Promise<MlPictureUpload> {
    return uploadMultipart(
      '/pictures/items/upload',
      file,
      pictureUploadSchema,
      'Falha de rede ao enviar imagem ao Mercado Livre',
    );
  }

  /**
   * Raw-XML upload — same auth/retry/error mapping as `request`, but the body
   * bypasses it on purpose: `request` JSON-stringifies every body, and this
   * endpoint takes the signed XML verbatim.
   */
  async function sendShipmentInvoiceData(
    shipmentId: number | string,
    xml: string,
  ): Promise<MlShipmentInvoice> {
    // The URL first: a refused id must not cost a token read.
    const url = buildUrl(`/shipments/${segmento(shipmentId, 'shipmentId')}/invoice_data`, {
      siteId: 'MLB',
    });
    const token = await config.getAccessToken();
    const res = await fetchWithNetworkRetry(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
          'Content-Type': 'application/xml',
        },
        body: xml,
      },
      'Falha de rede ao enviar a NF-e ao Mercado Livre',
    );
    if (res.ok) return parseOk(res, mlShipmentInvoiceSchema);
    throw await responseError(res, { method: 'POST', url }, token);
  }

  /**
   * Binary download — same auth/retry mapping as `request`, but the 2xx body
   * is raw bytes, not JSON. The token rides the Bearer header — NEVER the
   * legacy `access_token` query param (deprecated by ML). A 400 whose body is
   * not the `failed_shipments` shape falls through to the standard HTTP error.
   */
  async function getShipmentLabels(
    shipmentId: string,
    format: 'pdf' | 'zpl2',
  ): Promise<MlShipmentLabelResult> {
    const token = await config.getAccessToken();
    const url = buildUrl('/shipment_labels', { shipment_ids: shipmentId, response_type: format });
    const res = await fetchWithNetworkRetry(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
        },
      },
      'Falha de rede ao obter a etiqueta do Mercado Livre',
    );
    if (!res.ok) {
      if (res.status === 400) {
        const text = await res.text();
        const mlMessage = extractFailedShipmentMessage(text);
        if (mlMessage !== null) {
          throw new MercadoLivreLabelUnavailableError(
            `Etiqueta indisponível no Mercado Livre: ${mlMessage}`,
            mlMessage,
          );
        }
        throw httpErrorFromBody(res, text, { method: 'GET', url });
      }
      throw await responseError(res, { method: 'GET', url }, token);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    // Legacy guard: ML has returned 2xx with an empty body — that is a failed
    // label, not a printable one.
    if (bytes.length === 0) {
      throw new MercadoLivreLabelUnavailableError(
        'O Mercado Livre retornou uma etiqueta vazia.',
        '',
      );
    }
    return { bytes, contentType: res.headers.get('content-type') };
  }

  /**
   * Binary download — same auth/retry/error mapping as `getShipmentLabels`,
   * for claim-message attachments. The token rides the Bearer header — NEVER
   * the legacy `access_token` query param. Mirrors the label empty-body guard:
   * a 2xx with no bytes is thrown as an HTTP error (carrying the 2xx status so
   * the caller can tell "empty body" from a genuine non-2xx) instead of handing
   * the importer a zero-byte file to upload.
   */
  /**
   * The shared half of both attachment downloads: Bearer auth, network retry,
   * error mapping and the empty-body guard. ONE implementation on purpose —
   * the guard is the part most easily got wrong, and a 2xx-with-no-bytes is
   * thrown as an HTTP error CARRYING the 2xx status so the caller can tell
   * "empty body" from a genuine non-2xx, instead of being handed a zero-byte
   * file to upload.
   */
  async function downloadAnexo(url: string): Promise<MlAttachmentDownload> {
    const token = await config.getAccessToken();
    const res = await fetchWithNetworkRetry(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
        },
      },
      'Falha de rede ao baixar o anexo do Mercado Livre',
    );
    if (!res.ok) throw await responseError(res, { method: 'GET', url }, token);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) {
      throw new MercadoLivreHttpError(
        'O Mercado Livre retornou um anexo vazio.',
        res.status,
        null,
        null,
        {
          method: 'GET',
          url,
        },
      );
    }
    return { bytes, contentType: res.headers.get('content-type') };
  }

  /**
   * Binary download for claim-message attachments. The token rides the Bearer
   * header — NEVER the legacy `access_token` query param.
   */
  // `async` so a refused `claimId` REJECTS rather than throwing at the call
  // site — the same reason every path-taking method below is `async`.
  async function downloadClaimAttachment(
    claimId: number,
    filename: string,
  ): Promise<MlAttachmentDownload> {
    return downloadAnexo(
      buildUrl(
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/attachments/${segmentoCodificado(filename, 'filename')}/download`,
      ),
    );
  }

  /**
   * Binary download for post-sale MESSAGE attachments.
   *
   * ⚠️ `site_id` is REQUIRED — ML answers a documented 400 (`Invalid site_id`)
   * without it. `MLB` is hardcoded to match the two `siteId: 'MLB'` call sites
   * above; this backend serves one site.
   */
  async function downloadPostSaleAttachment(attachmentId: string): Promise<MlAttachmentDownload> {
    return downloadAnexo(
      buildUrl(`/messages/attachments/${segmentoCodificado(attachmentId, 'attachmentId')}`, {
        tag: 'post_sale',
        site_id: 'MLB',
      }),
    );
  }

  return {
    getMe: () => request('GET', '/users/me', userSchema),
    criarUsuarioTeste: async (siteId: string) => {
      // Same auth + network-retry policy as `request`, but the success branch
      // never reaches `parseOk`: see `parseTestUser` below.
      const token = await config.getAccessToken();
      const url = buildUrl('/users/test_user');
      const res = await fetchWithNetworkRetry(
        url,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': userAgent,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ site_id: siteId }),
        },
        'Falha de rede ao criar usuário de teste no Mercado Livre',
      );
      // A FAILED mint carries no password, so the shared error mapping is safe
      // here — it is only the 2xx body that must never be echoed.
      if (!res.ok) throw await responseError(res, { method: 'POST', url }, token);
      return parseTestUser(await res.text());
    },
    getUser: async (id) => request('GET', `/users/${segmento(id, 'userId')}`, userSchema),
    getItem: async (id) =>
      request('GET', `/items/${segmento(id, 'itemId')}`, itemSchema, {
        query: { include_attributes: 'all' },
      }),
    // `-L` in ML's documented curl: this resource REDIRECTS, and `fetch` follows
    // redirects by default, so nothing extra is needed here — noted because the
    // docs make a point of the flag and its absence looks like an omission.
    getLastModeration: async (referenceId) =>
      request(
        'GET',
        `/moderations/last_moderation/${segmento(referenceId, 'referenceId')}`,
        mlModerationsSchema,
      ),
    // `async` so the refusal below REJECTS rather than throwing synchronously:
    // the signature promises a `Promise`, and a caller writing
    // `getItemsByIds(x).catch(…)` would otherwise take an uncaught exception at
    // the call site instead. The one caller `await`s inside a `try`, which hides
    // the difference — which is exactly why it is worth not depending on.
    getItemsByIds: async (ids, attributes) => {
      // Refuse locally rather than let ML answer for a prefix. A silent prefix is
      // the failure nobody notices, and the one caller reads this to decide what
      // to CLOSE — see `sweepRemovedMembers`.
      if (ids.length > ML_MULTIGET_MAX_IDS) {
        throw new MercadoLivreError(
          `multiget aceita no máximo ${String(ML_MULTIGET_MAX_IDS)} ids (recebeu ${String(ids.length)})`,
        );
      }
      // EVERY id before ANY read. The workers below start in parallel, so a
      // check made per read would let a valid sibling's request leave before
      // the refusal of a malformed one is seen.
      const idsSeguros = ids.map((id) => segmento(id, 'itemId'));
      // ML retired `GET /items?ids=` for this application (2026-12-21: every
      // call answered 403 ResourceDeprecated or 429 local_rate_limited, while
      // `GET /items/{id}` kept answering 200). Read each id on its own and
      // rebuild the verbose envelope, so no caller changes what it reads.
      const opts: RequestOpts =
        attributes != null && attributes.length > 0
          ? { query: { attributes: attributes.join(',') } }
          : {};
      const lerUm = async (id: string): Promise<MlItemsMultiget[number]> => {
        try {
          return {
            code: 200,
            body: await request(
              'GET',
              `/items/${segmento(id, 'itemId')}`,
              itemsMultigetBodySchema,
              opts,
            ),
          };
        } catch (err) {
          // A missing item was a per-entry 404 inside the Multiget; keep it one.
          // Anything else (401/403/429/5xx/network) fails the whole read, as a
          // failed Multiget request did — never an entry a caller could skip.
          if (err instanceof MercadoLivreHttpError && err.status === 404) {
            return { code: 404, body: null };
          }
          throw err;
        }
      };
      const out = new Array<MlItemsMultiget[number]>(ids.length);
      let proximo = 0;
      // One failure ends the whole read, so no worker may START another request
      // after it: the typical failure is a 429, and every read sent after ML said
      // `local_rate_limited` only digs the hole deeper (reads already in flight
      // finish and are discarded).
      let falhou = false;
      const trabalhador = async () => {
        while (!falhou && proximo < ids.length) {
          const indice = proximo++;
          try {
            out[indice] = await lerUm(idsSeguros[indice]!);
          } catch (err) {
            falhou = true;
            throw err;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(ITEMS_LEITURA_PARALELA, ids.length) }, trabalhador),
      );
      return out;
    },
    getPrices: async (itemId) =>
      request('GET', `/items/${segmento(itemId, 'itemId')}/prices`, itemPricesSchema),
    getOrder: async (id) => request('GET', `/orders/${segmento(id, 'orderId')}`, orderSchema),
    getOrderResponse: async (id) => {
      const { data, status } = await requestWithStatus(
        'GET',
        `/orders/${segmento(id, 'orderId')}`,
        orderSchema,
      );
      return { order: data, complete: status === 200 };
    },
    getPack: async (id) => request('GET', `/packs/${segmento(id, 'packId')}`, packSchema),
    searchOrders: (params) =>
      request('GET', '/orders/search', orderSearchSchema, { query: params }),

    getPayment: async (paymentId) =>
      request('GET', `/collections/${segmento(paymentId, 'paymentId')}`, mlPaymentSchema),
    getShipment: async (shipmentId) => {
      const shipment = await request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}`,
        mlShipmentSchema,
        {
          // Mandatory on shipments requests as of 2025-10-12, and it selects the
          // body `mlShipmentSchema` types — see that schema for what moved (#957).
          headers: { 'x-format-new': 'true' },
        },
      );
      // The single choke point every shipment passes through, so this is where
      // the "is ML still serving the legacy body?" observation belongs. It is
      // what lets the compat fallbacks be deleted on evidence rather than on a
      // guess — see `registrarFormatoDoEnvio`.
      registrarFormatoDoEnvio(shipment);
      return shipment;
    },
    getShipmentCarrier: async (shipmentId) =>
      request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}/carrier`,
        mlShipmentCarrierSchema,
        {
          headers: { 'x-format-new': 'true' },
        },
      ),
    getShipmentPayments: async (shipmentId) =>
      request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}/payments`,
        mlShipmentPaymentsSchema,
        {
          // Same mandate; this resource's body is unchanged by it (ML's own curl
          // example for it carries the header).
          headers: { 'x-format-new': 'true' },
        },
      ),
    getShipmentCosts: async (shipmentId) =>
      request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}/costs`,
        mlShipmentCostsSchema,
        {
          // ML's own curl for this resource carries it. NOT `X-Costos-New: true` —
          // that is legacy's 2018-era header (`api.dart:1649`) and appears nowhere
          // in the current docs (#957).
          headers: { 'x-format-new': 'true' },
        },
      ),
    getShipmentOrders: async (shipmentId) =>
      request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}/orders`,
        mlShipmentOrdersSchema,
        {
          // Mandatory on this resource per the ML docs — without it the call 404s.
          headers: { 'X-New-Domain': 'true' },
        },
      ),
    getShipmentSla: async (shipmentId) =>
      request('GET', `/shipments/${segmento(shipmentId, 'shipmentId')}/sla`, mlShipmentSlaSchema),
    sendShipmentInvoiceData,
    getShipmentInvoiceData: async (shipmentId) =>
      request(
        'GET',
        `/shipments/${segmento(shipmentId, 'shipmentId')}/invoice_data`,
        mlShipmentInvoiceSchema,
        {
          query: { siteId: 'MLB' },
        },
      ),
    getShipmentLabels,
    getSellerShippingSchedule: async (sellerId, logisticType) =>
      request(
        'GET',
        `/users/${segmento(sellerId, 'sellerId')}/shipping/schedule/${segmento(logisticType, 'logisticType')}`,
        mlSellerShippingScheduleSchema,
      ),
    getFreeShippingOptions: async (sellerId, params) =>
      request(
        'GET',
        `/users/${segmento(sellerId, 'sellerId')}/shipping_options/free`,
        mlFreeShippingOptionsSchema,
        {
          query: {
            item_id: params.itemId,
            // `verbose` is what makes ML report the discount breakdown; it costs
            // nothing and keeps the body self-describing when a human reads a log.
            verbose: 'true',
            // ML's own note says to send this explicitly, because the cost differs
            // by who pays. It does not move `billable_weight` — the only field the
            // importer reads — but omitting it makes the COST half meaningless.
            free_shipping: params.freeShipping === false ? 'false' : 'true',
          },
        },
      ),
    getOrderBillingInfo: async (orderId) =>
      request('GET', `/orders/${segmento(orderId, 'orderId')}/billing_info`, mlBillingInfoSchema, {
        headers: { 'x-version': '2' },
      }),

    getUserProductFamily: async (familyId) =>
      request(
        'GET',
        `/sites/MLB/user-products-families/${segmento(familyId, 'familyId')}`,
        userProductFamilySchema,
      ),
    getUserProductFamilyDetail: async (familyId) =>
      request(
        'GET',
        `/user-products-families/${segmentoCodificado(familyId, 'familyId')}`,
        userProductFamilyDetailSchema,
      ),
    searchItemsByUserProduct: async (sellerId, userProductIds, page) =>
      request(
        'GET',
        `/users/${segmento(sellerId, 'sellerId')}/items/search`,
        userProductItemsSearchSchema,
        {
          query: {
            user_product_id: userProductIds.join(','),
            // Explicit, so a caller that needs COMPLETENESS can tell a short page
            // from ML's silent default (`resolveFamilyItemIds`). Omitted entirely
            // when the caller does not care, keeping the legacy request shape.
            ...(page?.limit != null ? { limit: String(page.limit) } : {}),
            ...(page?.offset != null ? { offset: String(page.offset) } : {}),
            // Same rule: absent unless asked for, so the existing callers'
            // request shape is byte-identical.
            ...(page?.status != null ? { status: page.status } : {}),
          },
        },
      ),
    getUserProductStock: async (userProductId) => {
      const { data, headers } = await requestWithStatus(
        'GET',
        `/user-products/${segmento(userProductId, 'userProductId')}/stock`,
        userProductStockSchema,
      );
      return { stock: data, version: headers.get('x-version') };
    },
    putUserProductSellerWarehouseStock: async (userProductId, version, locations) => {
      const { data, headers } = await requestWithStatus(
        'PUT',
        `/user-products/${segmento(userProductId, 'userProductId')}/stock/type/${STOCK_LOCATION_TYPE.sellerWarehouse}`,
        // `.nullable()`, NOT the bare object: `parseOk` feeds the schema `null`
        // for an empty body, so a bare-ack answer would raise
        // `MercadoLivreValidationError` for a write that LANDED — see the
        // interface docblock.
        userProductStockSchema.nullable(),
        { headers: { 'x-version': version }, body: { locations } },
      );
      return { stock: data, version: headers.get('x-version') };
    },
    getMigrationLiveListing: async (itemId) =>
      request(
        'GET',
        `/items/${segmento(itemId, 'itemId')}/migration_live_listing`,
        migrationLiveListingSchema,
      ),
    validateUptin: async (itemId) =>
      request(
        'GET',
        `/items/${segmento(itemId, 'itemId')}/user_product_listings/validate`,
        uptinEligibilitySchema,
      ),
    startUptin: async (itemId) => {
      await request('POST', '/sites/MLB/items/user_product_listings', z.unknown(), {
        body: { item_id: itemId },
        retryNetwork: false,
      });
    },
    scanSellerItems: async (sellerId, scrollId) =>
      request(
        'GET',
        `/users/${segmento(sellerId, 'sellerId')}/items/search`,
        sellerItemsScanSchema,
        {
          query: { search_type: 'scan', ...(scrollId ? { scroll_id: scrollId } : {}) },
        },
      ),

    createItem: (payload) => request('POST', '/items', itemSchema, { body: payload }),
    updateItem: async (id, payload) =>
      request('PUT', `/items/${segmento(id, 'itemId')}`, itemSchema, { body: payload }),
    getItemDescription: async (id) =>
      request('GET', `/items/${segmento(id, 'itemId')}/description`, itemDescriptionSchema),
    setItemDescription: async (id, plainText, opts) =>
      opts?.replace
        ? request('PUT', `/items/${segmento(id, 'itemId')}/description`, itemDescriptionSchema, {
            body: { plain_text: plainText },
            query: { api_version: 2 },
          })
        : request('POST', `/items/${segmento(id, 'itemId')}/description`, itemDescriptionSchema, {
            body: { plain_text: plainText },
          }),
    createFiscalInformation: (body) =>
      request('POST', '/items/fiscal_information', mlFiscalInformationSchema, { body }),
    // The SKU is seller-typed free text — it is a path SEGMENT here, so it is
    // encoded; a `/` or `?` in a SKU must not re-route the call.
    updateFiscalInformation: async (sku, body) =>
      request(
        'PUT',
        `/items/fiscal_information/${segmentoCodificado(sku, 'sku')}`,
        mlFiscalInformationSchema,
        { body },
      ),
    linkFiscalInformationItem: ({ sku, itemId, variationId }) =>
      request('POST', '/items/fiscal_information/items', mlFiscalInformationLinkSchema, {
        body: {
          sku,
          item_id: itemId,
          ...(variationId != null ? { variation_id: variationId } : {}),
        },
      }),
    getCanInvoice: async (itemId, variationId) =>
      request(
        'GET',
        variationId != null
          ? `/can_invoice/items/${segmento(itemId, 'itemId')}/variations/${segmento(variationId, 'variationId')}`
          : `/can_invoice/items/${segmento(itemId, 'itemId')}`,
        mlCanInvoiceSchema,
      ),
    suggestCategories: (query, limit) =>
      request('GET', '/sites/MLB/domain_discovery/search', domainDiscoverySchema, {
        query: { q: query, limit },
      }),
    getCategory: async (id) =>
      request('GET', `/categories/${segmento(id, 'categoryId')}`, categorySchema),
    getCategoryAttributes: async (id) =>
      request(
        'GET',
        `/categories/${segmento(id, 'categoryId')}/attributes`,
        categoryAttributesSchema,
      ),
    listSiteCategories: () => request('GET', '/sites/MLB/categories', siteCategoriesSchema),
    getCategoryListingTypes: async (categoryId) =>
      request(
        'GET',
        `/categories/${segmento(categoryId, 'categoryId')}/listing_types`,
        categoryListingTypesSchema,
      ),
    getListingPrices: (input) =>
      request('GET', '/sites/MLB/listing_prices', listingPricesSchema, {
        query: {
          price: input.price,
          listing_type_id: input.listingTypeId,
          ...(input.categoryId != null ? { category_id: input.categoryId } : {}),
        },
      }),
    uploadPicture,

    getDomainTechnicalSpecs: async (domainId) =>
      request(
        'GET',
        `/domains/${segmento(domainId, 'domainId')}/technical_specs`,
        technicalSpecsSchema,
      ),
    getGridTechnicalSpecs: async (domainId, attributes) =>
      request(
        'POST',
        `/domains/${segmento(domainId, 'domainId')}/technical_specs`,
        technicalSpecsSchema,
        {
          query: { section: 'grids' },
          body: { attributes },
        },
      ),
    createSizeChart: (payload) =>
      request('POST', '/catalog/charts', sizeChartApiSchema, { body: payload }),
    getSizeChart: async (chartId) =>
      request('GET', `/catalog/charts/${segmento(chartId, 'chartId')}`, sizeChartApiSchema),
    searchSizeCharts: ({ sellerId, domainId, attributes, offset, limit }) =>
      request(
        'POST',
        '/catalog/charts/search',
        z.object({
          charts: z.array(sizeChartApiSchema),
          paging: z.object({ total: wireInt().refine((total) => total >= 0) }).optional(),
        }),
        {
          query: { offset, limit },
          headers: { 'x-caller-id': String(sellerId) },
          body: {
            seller_id: sellerId,
            site_id: 'MLB',
            domain_id: domainId.replace(/^MLB-/, ''),
            attributes,
            type: 'SPECIFIC',
          },
        },
      ),
    deleteSizeChart: async (chartId) =>
      request(
        'DELETE',
        `/catalog/charts/${segmento(chartId, 'chartId')}`,
        sizeChartDeleteResponseSchema,
      ),
    updateSizeChartName: async (chartId, names) =>
      request('PUT', `/catalog/charts/${segmento(chartId, 'chartId')}`, sizeChartApiSchema, {
        body: { names },
      }),
    addSizeChartRow: async (chartId, row) =>
      request('POST', `/catalog/charts/${segmento(chartId, 'chartId')}/rows`, sizeChartApiSchema, {
        body: row,
      }),
    updateSizeChartRow: async (chartId, rowId, row) =>
      request(
        'PUT',
        `/catalog/charts/${segmento(chartId, 'chartId')}/rows/${segmento(rowId, 'rowId')}`,
        sizeChartApiSchema,
        {
          body: row,
        },
      ),
    getActiveChartDomains: () =>
      request('GET', '/catalog/charts/MLB/configurations/active_domains', activeChartDomainsSchema),
    getCatalogDomain: async (domainId) =>
      request('GET', `/catalog_domains/${segmento(domainId, 'domainId')}`, catalogDomainSchema),

    getMessage: async (messageId) =>
      request(
        'GET',
        `/messages/${segmentoCodificado(messageId, 'messageId')}?tag=post_sale&mark_as_read=false`,
        mlPackMessagesSchema,
      ),
    getPackMessages: async (packId, sellerId, paginacao) => {
      // ML rejects a non-positive `limit` with a 400, so only send what the
      // caller actually asked for.
      const extra =
        (paginacao?.limit != null && paginacao.limit > 0
          ? `&limit=${String(paginacao.limit)}`
          : '') +
        (paginacao?.offset != null && paginacao.offset > 0
          ? `&offset=${String(paginacao.offset)}`
          : '');
      return request(
        'GET',
        `/messages/packs/${segmentoCodificado(packId, 'packId')}/sellers/${segmentoCodificado(sellerId, 'sellerId')}` +
          '?tag=post_sale&mark_as_read=false' +
          extra,
        mlPackMessagesSchema,
      );
    },
    answerQuestion: (questionId, text) =>
      request('POST', '/answers', mlAnswerResultSchema, {
        body: { question_id: questionId, text },
      }),
    deleteQuestion: async (questionId) => {
      await requestVoid('DELETE', `/questions/${segmento(questionId, 'questionId')}`);
    },
    blockUserFromQuestions: async (sellerId, buyerId) => {
      await requestVoid('POST', `/users/${segmento(sellerId, 'sellerId')}/questions_blacklist`, {
        user_id: buyerId,
      });
    },
    sendPackMessage: async (packId, sellerId, body) => {
      await requestVoid(
        'POST',
        `/messages/packs/${segmentoCodificado(packId, 'packId')}/sellers/${segmentoCodificado(sellerId, 'sellerId')}` +
          '?tag=post_sale',
        {
          // ⚠️ BOTH ids go out as STRINGS, matching ML's own documented body.
          // The agent id is the one that must not be mistyped — sending it as a
          // number has been observed to work, but the reference is explicit and
          // this is not a place to be clever.
          from: { user_id: sellerId },
          to: { user_id: String(body.toUserId) },
          text: body.text,
          ...(body.attachments && body.attachments.length > 0
            ? { attachments: [...body.attachments] }
            : {}),
        },
      );
    },
    getQuestion: async (questionId) =>
      request(
        'GET',
        `/questions/${segmento(questionId, 'questionId')}?api_version=4`,
        mlQuestionSchema,
      ),
    getClaim: async (claimId) =>
      request('GET', `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}`, mlClaimSchema),
    getClaimMessages: async (claimId) =>
      request(
        'GET',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/messages`,
        mlClaimMessagesSchema,
      ),
    sendClaimMessage: async (claimId, body) => {
      await requestVoid(
        'POST',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/actions/send-message`,
        {
          receiver_role: body.receiverRole,
          message: body.message,
          // Omitted when empty — ML validates the keys it is handed.
          ...(body.attachments && body.attachments.length > 0
            ? { attachments: [...body.attachments] }
            : {}),
        },
      );
    },
    uploadClaimAttachment: async (claimId, file) =>
      uploadMultipart(
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/attachments`,
        file,
        mlClaimAttachmentUploadSchema,
        'Falha de rede ao enviar anexo da reclamação ao Mercado Livre',
      ),
    openClaimDispute: async (claimId) =>
      request(
        'POST',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/actions/open-dispute`,
        mlClaimSchema,
        {
          body: {},
        },
      ),
    refundClaim: async (claimId) =>
      request(
        'POST',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/expected-resolutions/refund`,
        mlExpectedResolutionsSchema,
        { body: {} },
      ),
    allowClaimReturn: async (claimId) =>
      request(
        'POST',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/expected-resolutions/allow-return`,
        mlExpectedResolutionsSchema,
        { body: {} },
      ),
    getClaimPartialRefundOffers: async (claimId) =>
      request(
        'GET',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/partial-refund/available-offers`,
        mlPartialRefundOffersSchema,
      ),
    partialRefundClaim: async (claimId, percentage) =>
      request(
        'POST',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/expected-resolutions/partial-refund`,
        mlExpectedResolutionsSchema,
        { body: { percentage } },
      ),
    getClaimExpectedResolutions: async (claimId) =>
      request(
        'GET',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/expected-resolutions`,
        mlExpectedResolutionsSchema,
      ),
    getClaimReason: async (reasonId) =>
      request(
        'GET',
        `/post-purchase/v1/claims/reasons/${segmento(reasonId, 'reasonId')}`,
        mlClaimReasonSchema,
      ),
    searchClaims: (params) => {
      // ⚠️ BEFORE the request. Every rule here is one ML answers 400 to, so a
      // round trip would only confirm what is already knowable — and an HTTP
      // error invites a retry of a query that can never succeed.
      validateClaimSearchParams(params);
      return request('GET', '/post-purchase/v1/claims/search', mlClaimSearchSchema, {
        query: params,
      });
    },
    downloadClaimAttachment,
    downloadPostSaleAttachment,

    getClaimAffectsReputation: async (claimId) =>
      request(
        'GET',
        `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/affects-reputation`,
        mlClaimAffectsReputationSchema,
      ),
    getClaimReturns: async (claimId) =>
      nullOn404(
        request(
          'GET',
          `/post-purchase/v2/claims/${segmento(claimId, 'claimId')}/returns`,
          mlClaimReturnSchema,
        ),
      ),
    getClaimReturnCost: async (claimId) =>
      nullOn404(
        request(
          'GET',
          `/post-purchase/v1/claims/${segmento(claimId, 'claimId')}/charges/return-cost`,
          mlClaimReturnCostSchema,
        ),
      ),
    getBillingOrderDetails: async (orderIds) => {
      // ⚠️ BEFORE the request: an empty list would ask ML for nothing and read
      // back as "nothing billed"; more than the cap is a documented refusal.
      if (orderIds.length === 0 || orderIds.length > ML_BILLING_ORDER_DETAILS_MAX_IDS) {
        throw new RangeError(
          `getBillingOrderDetails aceita de 1 a ${ML_BILLING_ORDER_DETAILS_MAX_IDS} pedidos — recebido ${orderIds.length}.`,
        );
      }
      const body = await request(
        'GET',
        '/billing/integration/group/ML/order/details',
        mlBillingOrderDetailsSchema,
        { query: { order_ids: orderIds.map(String).join(',') } },
      );
      return body.results;
    },

    // `buildUrl` drops every `undefined` query value, so an omitted `topic` /
    // `limit` / `offset` simply does not reach the URL — do NOT add `?? 0`
    // defaults here, that would pin ML's own defaults to ours.
    getMissedFeeds: ({ appId, topic, siteId, limit, offset }) =>
      request('GET', '/missed_feeds', mlMissedFeedsSchema, {
        query: { app_id: appId, topic, site_id: siteId, limit, offset },
      }),
  };
}

/**
 * `parseOk` for the ONE response that carries a password.
 *
 * ⚠️ The vector this closes is the **non-JSON branch**: `parseOk` puts the RAW
 * BODY into `MercadoLivreValidationError`, so an ML error page — or a 200 whose
 * body drifted — hands the credential to whatever logs the throw. That is the
 * shape of #1015, where a Zod failure on the OAuth exchange turned out to be
 * carrying the token response.
 *
 * The schema-mismatch branch was **measured, not assumed**: Zod 4 serializes
 * `code`/`path`/`expected`/`message` and no input value, for a wrong type, a
 * missing key, a `too_small`, or a non-object root — and `.passthrough()` keeps
 * `unrecognized_keys` (which would name keys, never values) from firing at all.
 * So `result.error.issues` is not itself a leak today. Reporting field names
 * instead is defence-in-depth — Zod's issue contents are not a stability
 * contract, and the message reads better — not a fix for a live bug.
 */
function parseTestUser(text: string): MlTestUser {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    throw new MercadoLivreValidationError(
      'Resposta não-JSON do Mercado Livre ao criar usuário de teste.',
      // Deliberately NOT `text`: that is the whole point of this function.
      null,
    );
  }
  const result = testUserSchema.safeParse(body);
  if (!result.success) {
    const campos = [...new Set(result.error.issues.map((i) => i.path.join('.') || '(raiz)'))];
    throw new MercadoLivreValidationError(
      `Resposta inesperada do Mercado Livre ao criar usuário de teste. Campos inválidos: ${campos.join(', ')}.`,
      campos,
    );
  }
  return result.data;
}

async function parseOk<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      // A Mercado Livre family ID can be larger than Number.MAX_SAFE_INTEGER.
      // Keep the wire digits for item responses before using the ID as a key.
      const preserveFamilyIds =
        Object.is(schema, itemSchema) ||
        Object.is(schema, itemsMultigetSchema) ||
        Object.is(schema, itemsMultigetBodySchema);
      parsed = JSON.parse(
        text,
        preserveFamilyIds
          ? (key, value: unknown, context?: { source?: string }) => {
              if (
                key === 'family_id' &&
                typeof value === 'number' &&
                !Number.isSafeInteger(value) &&
                context?.source &&
                /^\d+$/.test(context.source)
              ) {
                return context.source;
              }
              return value;
            }
          : undefined,
      );
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new MercadoLivreValidationError('Resposta não-JSON do Mercado Livre.', text);
      }
      throw err;
    }
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    // ⚠️ The field names go in the MESSAGE, not only in `issues` — mirroring
    // `parseTestUser` above. `issues` reaches a log line and nothing else: the
    // notification pipeline persists `err.message` ALONE into the failures doc
    // (`persistFailure`, pipeline.ts:215) and the sweep marks with `err.message`
    // too (pipeline.ts:368). So the durable record of a parked notification —
    // precisely the artifact that was useless in #1087, saying only "formato
    // inesperado" while a quoted `order_id` stopped a payment importing — carries
    // whatever is in this string and nothing more.
    //
    // Paths are field names and carry no value, which is what makes this safe;
    // the raw body must never end up here (see the non-JSON branch above, #1015).
    const campos = [...new Set(result.error.issues.map((i) => i.path.join('.') || '(raiz)'))];
    throw new MercadoLivreValidationError(
      `Resposta do Mercado Livre em formato inesperado. Campos inválidos: ${campos.join(', ')}.`,
      result.error.issues,
    );
  }
  return result.data;
}

/**
 * Map a non-2xx response onto the typed error hierarchy.
 *
 * ⚠️ `request` is REQUIRED, and that is the point. `Response` carries neither
 * the method nor — under a mocked `fetch` — a usable `url`, so the endpoint has
 * to be threaded from the call site. Making it required means the compiler, not
 * a reviewer, is what stops a future call site from dropping the one field that
 * makes a generic ML 404 diagnosable (#1347).
 */
async function toHttpError(
  res: Response,
  request: { method: string; url: string },
  onAccessTokenRejected?: () => void,
): Promise<Error> {
  return httpErrorFromBody(res, await res.text(), request, onAccessTokenRejected);
}

/** `toHttpError` for a body that was already consumed (the label 400 branch). */
function httpErrorFromBody(
  res: Response,
  text: string,
  request: { method: string; url: string },
  onAccessTokenRejected?: () => void,
): Error {
  let body: unknown = text.length > 0 ? text : null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      // leave `body` as the raw text
    }
  }
  const parsed = tokenErrorSchema.safeParse(body);
  const message = parsed.success
    ? (parsed.data.message ?? parsed.data.error_description ?? parsed.data.error)
    : undefined;

  // A 401 can also mean missing permissions or an identity check. Only the
  // documented token error evicts a credential; every 401 retains its existing
  // reauth mapping, and none of them replays the request.
  if (res.status === 401) {
    if (
      parsed.success &&
      (parsed.data.error === 'invalid_token' || parsed.data.message === 'invalid_token')
    ) {
      onAccessTokenRejected?.();
    }
    return new MercadoLivreReauthRequiredError(
      'refresh_failed',
      message ?? 'Token do Mercado Livre inválido. Reconecte a conta.',
      res.status,
      body,
    );
  }
  return new MercadoLivreHttpError(
    `ML ${res.status}: ${message ?? res.statusText}`,
    res.status,
    body,
    parseRetryAfterSec(res.headers.get('retry-after')),
    request,
  );
}

/** The 400 body `shipment_labels` sends when a label cannot be emitted (yet). */
const failedShipmentsSchema = z
  .object({
    failed_shipments: z.array(z.object({ message: z.string() }).passthrough()).min(1),
  })
  .passthrough();

/**
 * `failed_shipments[0].message` from a 400 body, or null when the body is not
 * that shape. The message is kept in FULL — the caller substring-matches
 * `invoice_pending` on it (legacy parity, utils.dart).
 */
function extractFailedShipmentMessage(text: string): string | null {
  if (text.length === 0) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = failedShipmentsSchema.safeParse(body);
  return parsed.success ? parsed.data.failed_shipments[0]!.message : null;
}

/**
 * `Retry-After` in whole seconds. Only the delta-seconds form is honoured —
 * the HTTP-date form (and any junk) parses to null and the caller falls back
 * to its default pause.
 */
function parseRetryAfterSec(raw: string | null): number | null {
  if (raw == null) return null;
  const s = raw.trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

/**
 * `null` when the request failed with a 404 — for the endpoints where ML uses a
 * 404 to say "there is no such thing" (a claim with no return) or where the
 * endpoint itself is not offered on this site. Every other failure propagates.
 */
async function nullOn404<T>(pending: Promise<T>): Promise<T | null> {
  try {
    return await pending;
  } catch (err) {
    if (err instanceof MercadoLivreHttpError && err.status === 404) return null;
    throw err;
  }
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
