import { INTEGRACAO_TIPO, type IntegracaoTipo } from '../integracao';
import type { OrigemConversa } from '../conversa';

/**
 * Marketplace capability table — what replaced the `MarketplaceChannel` plugin
 * contract in #815. See ADR 0015 and the `marketplace-integration` skill.
 *
 * The contract it replaces declared ~25 members a channel "may" implement and
 * left every caller to feature-detect `typeof channel.pushPrice`. That answers
 * the wrong question twice over: it cannot be asked without holding a
 * server-side channel object (so `apps/web` can never ask it), and half of what
 * is worth knowing about a marketplace is not a function at all — whether it has
 * variations, whether it signs its webhooks, whether stock goes out one listing
 * at a time or as a batch.
 *
 * This is the `FREIGHT_TIPO_CAPS` shape (`./frete.ts`), which has thirteen
 * consuming files against that contract's one.
 */

/**
 * ⚠️ **Three-valued on purpose.** Two of the six rows below are channels nobody
 * has researched, and a `boolean` cannot say *"nobody has checked"* — it can only
 * say `false`, which reads as an answer. Putting an unverified claim into a type
 * is exactly the failure #815 exists to undo, so the honest default for an
 * unbuilt channel is `'desconhecido'`, and Phase 0 of the skill (read the
 * provider's documentation) is what converts it.
 *
 * Never guess `'sim'`/`'nao'` to make something compile. `'desconhecido'` exists
 * so you do not have to.
 */
export type Suporte = 'sim' | 'nao' | 'desconhecido';

/**
 * How a channel accepts a stock write. This is the axis on which Mercado Livre
 * is **least** representative, and it changes the whole downstream design:
 *
 * - `'por-anuncio'` — one call per listing (ML: `PUT /items/{id}`; two calls on a
 *   multiorigin conta). Drives one-task-one-write with the quantities baked into
 *   the task payload, and makes per-write cost the reason the sweep is tiered.
 * - `'lote'` — one call carrying up to `loteMax` SKUs, with a per-entry result
 *   array that must be unpacked to attribute a failure.
 * - `'feed-assincrono'` — submit a document, poll a result report later.
 *   ⚠️ NOT a variant of the other two: the notification pipeline's contract is
 *   "deterministic outcomes RETURN, transient failures THROW", and it has no
 *   state for *"submitted, result unknown"*. That protocol needs a submission
 *   record plus a poll sweep, which no channel here has written.
 */
export type EstoqueProtocolo =
  | 'por-anuncio'
  | 'lote'
  | 'feed-assincrono'
  | 'nenhum'
  | 'desconhecido';

export interface EstoqueCapabilities {
  readonly suporte: Suporte;
  /**
   * ⚠️ A channel that offers BOTH a per-listing write and a feed (Amazon: one
   * patch per SKU for sale-driven deltas, `JSON_LISTINGS_FEED` for bulk pushes)
   * records the FEED here — the protocol that needs machinery no other channel
   * has (a submission record plus a result poll) — and documents the
   * per-listing path in its row comment. Which path a given push takes is the
   * stock step's decision, not this table's: nothing selects a fan-out from
   * this field.
   */
  readonly protocolo: EstoqueProtocolo;
  /**
   * Max SKUs per call — or, for `'feed-assincrono'`, messages per feed
   * document. `null` when not applicable or not yet known.
   */
  readonly loteMax: number | null;
  /** Per-depósito / per-warehouse stock rather than one pooled quantity. */
  readonly multiDeposito: Suporte;
}

export interface MarketplaceCapabilities {
  /* ---- facts about THIS repo — exact, never 'desconhecido' ---- */
  /**
   * Backend segment for `/api/marketplace/<channel>/*`. Set once the channel's
   * master plan names its backend — the Loja Integrada and Amazon rows name
   * theirs while `implementado` is still false — and `null` while no plan does.
   * UI copy may use this name for backends under construction. Use
   * {@link implementado} to decide whether the ERP dispatches the channel's
   * row actions.
   */
  readonly channel: string | null;
  /**
   * Is the channel BUILT — `apps/<channel>` exists and `apps/web` dispatches its
   * row actions to it? A fact about this repo's code, never about a deployment:
   * no channel of this app reaches production before the cutover (root
   * `CLAUDE.md` rule 8).
   */
  readonly implementado: boolean;

  /* ---- facts about the PROVIDER — tri-state ---- */
  readonly auth: 'oauth2' | 'api-key' | 'token-longo' | 'nenhuma' | 'desconhecido';
  /** PKCE (RFC 7636) — usually a per-registered-application toggle, not a global. */
  readonly pkce: Suporte;
  readonly notificacoes: 'push' | 'poll' | 'nenhuma' | 'desconhecido';
  /**
   * ⚠️ Can the receiver AUTHENTICATE a notification? Mercado Livre's cannot —
   * which is why its receiver falls back to an `application_id` comparison that
   * fails OPEN. Do not copy that posture: on `'sim'` the receiver must fail
   * **CLOSED** (secret unset ⇒ 503).
   *
   * `'sim'` covers three mechanisms, and the row's comment says which one:
   * - a body SIGNATURE — Shopee's HMAC over the callback URL + raw body;
   * - a static secret the provider ECHOES — Loja Integrada sends back the token
   *   we chose at registration as `Authorization: Bearer <token>`. That is
   *   authenticated, NOT signed: compare the secret in constant time, and never
   *   write an HMAC verifier for it;
   * - a secret OUR OWN RELAY adds — Amazon sends nothing verifiable at all: it
   *   writes to a queue in our AWS account, and our EventBridge Connection adds
   *   an API-key header on the way to the receiver. Compare that key in constant
   *   time AND require the payload's `ApplicationId` to be ours, because the
   *   queue policy admits Amazon's principal without making it the only writer.
   */
  readonly assinaWebhook: Suporte;

  readonly publicarAnuncio: Suporte;
  readonly importarAnuncio: Suporte;
  readonly variacoes: Suporte;
  readonly categoriasEAtributos: Suporte;
  /** Size charts / grades — the ERP side is the `tabMedi` collection. */
  readonly tabelaDeMedidas: Suporte;
  /**
   * Native bundles whose stock the provider derives from the components.
   * ⚠️ ML is `'nao'`, and that is a **per-channel limitation, not a property of
   * virtual kits** — see `produto.ehKitVirtual`, whose docstring says so
   * outright, and #1087, the oversell that came from reading it the other way.
   */
  readonly kitVirtual: Suporte;
  /**
   * Can a live listing be PAUSED and put back on air, as opposed to only being
   * closed/deleted? A distinct question from {@link publicarAnuncio} — several
   * marketplaces expose only a terminal "close", and inferring pause from
   * publish is precisely the unverified claim #815 undid.
   */
  readonly pausarAnuncio: Suporte;

  readonly estoque: EstoqueCapabilities;
  readonly enviarPreco: Suporte;

  readonly importarPedido: Suporte;
  readonly importarPagamento: Suporte;
  /** Several orders consolidated into one shipment/pedido (ML packs). */
  readonly consolidaPacote: Suporte;
  /**
   * The buyer's fiscal identity is NOT freely inline on the order: either it
   * needs a second call (ML `billing_info`), or it arrives on the same call only
   * once a gate opens — an order status, an app role or a whitelist (Shopee,
   * Amazon). Either way the first read can lack it, so the importer must read
   * again once the gate opens. `'nao'` = inline and ungated (Loja Integrada).
   */
  readonly dadosFiscaisSeparados: Suporte;

  /** `'fetch'` = the marketplace mints it and we download; `'emit'` = we mint it. */
  readonly etiqueta: 'fetch' | 'emit' | 'nenhuma' | 'desconhecido';
  readonly rastreio: 'push' | 'pull' | 'nenhuma' | 'desconhecido';
  readonly enviarNfe: Suporte;

  readonly perguntas: Suporte;
  readonly mensagensPosVenda: Suporte;
  readonly reclamacoes: Suporte;
  /**
   * The provider exposes, PER ORDER, the fees a return generated — return
   * shipping, return-handling deductions, sale fees kept or refunded — so the
   * "Auditar devolução no marketplace" audit can tell the operator whether a
   * devolução cost money (`@delfrance/schemas` `auditoriaDevolucao.ts`). A
   * permission the app must be granted still counts as `'sim'`; say which in a
   * comment.
   */
  readonly auditoriaTarifasDevolucao: Suporte;
  /**
   * The provider says, PER ORDER, whether a return or claim counted against the
   * seller's reputation or metrics. An aggregate score alone (a defect rate with no
   * order list) is `'nao'`: it cannot attribute anything to one devolução.
   */
  readonly auditoriaReputacaoDevolucao: Suporte;
  /**
   * The provider says, PER LISTING, that it stopped, demoted, removed or refused
   * it, and why, so the listing can enter `problemasAnuncio`: the "Problemas de
   * anúncios" page and the MCP tool that filters it (`problemaAnuncio.ts`). A bare
   * "blocked" flag with no reason is `'nao'`: it gives the operator nothing to fix.
   */
  readonly problemasDeAnuncio: Suporte;
  /** `OrigemConversa` values this channel writes into the unified inbox. */
  readonly origensConversa: readonly OrigemConversa[];
}

/**
 * The marketplace subset of `IntegracaoTipo`. `nenhuma`, `whatsapp` (messaging
 * only) and `balcao` (the physical counter) are not marketplaces and carry no
 * row.
 */
export type MarketplaceTipo = Exclude<
  IntegracaoTipo,
  typeof INTEGRACAO_TIPO.nenhuma | typeof INTEGRACAO_TIPO.whatsapp | typeof INTEGRACAO_TIPO.balcao
>;

/** Every capability field left `'desconhecido'` — the starting row for a channel. */
const NAO_INVESTIGADO = {
  auth: 'desconhecido',
  pkce: 'desconhecido',
  notificacoes: 'desconhecido',
  assinaWebhook: 'desconhecido',
  publicarAnuncio: 'desconhecido',
  importarAnuncio: 'desconhecido',
  variacoes: 'desconhecido',
  categoriasEAtributos: 'desconhecido',
  tabelaDeMedidas: 'desconhecido',
  kitVirtual: 'desconhecido',
  pausarAnuncio: 'desconhecido',
  estoque: {
    suporte: 'desconhecido',
    protocolo: 'desconhecido',
    loteMax: null,
    multiDeposito: 'desconhecido',
  },
  enviarPreco: 'desconhecido',
  importarPedido: 'desconhecido',
  importarPagamento: 'desconhecido',
  consolidaPacote: 'desconhecido',
  dadosFiscaisSeparados: 'desconhecido',
  etiqueta: 'desconhecido',
  rastreio: 'desconhecido',
  enviarNfe: 'desconhecido',
  perguntas: 'desconhecido',
  mensagensPosVenda: 'desconhecido',
  reclamacoes: 'desconhecido',
  auditoriaTarifasDevolucao: 'desconhecido',
  auditoriaReputacaoDevolucao: 'desconhecido',
  problemasDeAnuncio: 'desconhecido',
  origensConversa: [],
} as const satisfies Omit<MarketplaceCapabilities, 'channel' | 'implementado'>;

/**
 * Capability table keyed by every marketplace `IntegracaoTipo`. Because it is a
 * `Record<MarketplaceTipo, …>`, adding a marketplace tipo to
 * `integracaoTipoSchema` without a caps row is a **compile error** — the
 * structural guarantee the `marketplace-integration` skill checklist relies on.
 */
export const MARKETPLACE_TIPO_CAPS: Record<MarketplaceTipo, MarketplaceCapabilities> = {
  // The CSV flow is independent of the seller API.
  [INTEGRACAO_TIPO.tiktok]: {
    ...NAO_INVESTIGADO,
    channel: null,
    implementado: false,
    notificacoes: 'push',
    importarPedido: 'sim',
    etiqueta: 'fetch',
    enviarNfe: 'sim',
  },
  /**
   * The first implemented channel. Every value here is observed from the running
   * integration (`apps/mercado-livre`), not read off documentation.
   */
  [INTEGRACAO_TIPO.mercadoLivre]: {
    channel: 'mercado-livre',
    implementado: true,
    auth: 'oauth2',
    // Per-application DevCenter toggle, gated here behind
    // MERCADO_LIVRE_PKCE_ENABLED. ML's docs are explicit that once it is on the
    // parameters become MANDATORY, so the flag and the toggle flip together.
    pkce: 'sim',
    notificacoes: 'push',
    // Confirmed against live traffic 2026-08-19: no signature header of any
    // kind. The `ts=…,v1=…` scheme people find is Mercado Pago's, not ML's.
    assinaWebhook: 'nao',
    publicarAnuncio: 'sim',
    importarAnuncio: 'sim',
    variacoes: 'sim',
    categoriasEAtributos: 'sim',
    tabelaDeMedidas: 'sim',
    // ML Virtual Kits exist (`POST /items/kits`) but are User-Products-only,
    // immutable once published, and cannot represent a produto that HAS
    // variations — so this port never creates one. See `produto.ehKitVirtual`.
    kitVirtual: 'nao',
    // `PUT /items/{id}` with `status: 'paused' | 'active'`, shipped in #1412.
    pausarAnuncio: 'sim',
    estoque: {
      suporte: 'sim',
      // One `PUT /items/{id}` per listing; two calls on a multiorigin conta
      // (`GET /user-products/{id}/stock` for the x-version, then the warehouse PUT).
      protocolo: 'por-anuncio',
      loteMax: null,
      // `warehouse_management` contas, behind MERCADO_LIVRE_STOCK_MULTIORIGEM_ENABLED.
      multiDeposito: 'sim',
    },
    enviarPreco: 'sim',
    importarPedido: 'sim',
    importarPagamento: 'sim',
    consolidaPacote: 'sim',
    // `GET /orders/{id}/billing_info` is a separate call, and the order's own
    // buyer block can arrive masked.
    dadosFiscaisSeparados: 'sim',
    etiqueta: 'fetch',
    rastreio: 'push',
    enviarNfe: 'sim',
    perguntas: 'sim',
    mensagensPosVenda: 'sim',
    reclamacoes: 'sim',
    // GET /billing/integration/group/ML/order/details?order_ids= (≤ 60), which
    // needs the "Faturamento" functional permission on the ML app.
    auditoriaTarifasDevolucao: 'sim',
    // GET /post-purchase/v1/claims/{id}/affects-reputation.
    auditoriaReputacaoDevolucao: 'sim',
    // `status`/`sub_status` + GET /moderations/last_moderation/{id}-ITM.
    problemasDeAnuncio: 'sim',
    origensConversa: ['mlperg', 'mlped', 'mlclaims'],
  },

  /**
   * The Shopee Phase 0 survey (`.master_plans/shopee/shopee-marketplace-integration.md`
   * §1). Every field below is cited. `implementado` flipped at that plan's step
   * 22 (#1530): `apps/shopee` serves every row action `apps/web` dispatches.
   */
  [INTEGRACAO_TIPO.shopee]: {
    channel: 'shopee', // apps/shopee, :3009
    implementado: true,
    // Authorization-code-SHAPED, not RFC 6749: no client_secret (HMAC `sign` with
    // the partner_key instead), no scope (fixed by the immutable App Category),
    // no PKCE. guide 20, guide 16.
    auth: 'oauth2',
    pkce: 'nao', // no code_challenge anywhere in guide 20
    notificacoes: 'push', // + a pull backstop: v2.push.get_lost_push_message (3 days)
    // Authorization header = lowercase hex HMAC-SHA256(partner_key, callback_url +
    // "|" + raw_body). Fail CLOSED. guide 18.
    assinaWebhook: 'sim',
    publicarAnuncio: 'sim', // api v2.product.add_item / update_item
    importarAnuncio: 'sim', // get_item_list → get_item_base_info (50) → get_model_list (1/item)
    variacoes: 'sim', // ≤2 tiers, ≤100 models (50 per call; guide 219 still says 50 per item); init_tier_variation
    categoriasEAtributos: 'sim', // get_category / get_attribute_tree / get_brand_list / get_item_limit
    // READ + ATTACH only: get_size_chart_list/detail + size_chart_info on
    // add/update_item — the template's size_chart_id, else the tabela's first
    // photo as an image size_chart (step 18). Authoring is Seller Centre only —
    // v2.product.update_size_chart no longer exists (survey C §6).
    tabelaDeMedidas: 'sim',
    // Native kit SKU: add_kit_item mints an item_id whose category/attributes/brand
    // sync from a main component; no stock field anywhere in the kit APIs —
    // stock is DERIVED (min ⌊stock/qty⌋ over every component, measured SG) and a
    // stock write to the kit is refused. 1 tier, ≤ 9 kit models; ONE main per
    // kit; component band per category when get_kit_item_limit is served (not on
    // the sandbox host); composition frozen (a quantity change is silently
    // ignored). survey C §7; step 19 (#1527).
    kitVirtual: 'sim',
    // unlist_item {unlist:false} re-lists (guide 221 §6) — but its own error list
    // carries `error_set_normal_unlisted_item`. Step 11 MEASURED it live on the SG
    // SANDBOX shop, 2026-09-17: {unlist:false} re-listed a SELLER-created UNLIST
    // item (success_list: 1, no failures), so that is the first door and
    // `update_item {item_status: 'NORMAL'}` is the built fallback.
    // ⚠️ Only HALF settled. The Shopee PRE-LAUNCH UNLIST — the state that actually
    // answers `error_set_normal_unlisted_item` — cannot be produced on that shop,
    // and an SG sandbox answer is evidence about the API, never about BR.
    // `implementado` flipped at step 22 with this still open (plan register 83
    // names what settles it); the flip opened no re-list path — bulk only pauses.
    pausarAnuncio: 'sim',
    // Measured live on the SG SANDBOX shop, 2026-09-21, through the shipped step-12
    // package ops, with Lucas’s explicit go and a `delete_item` cleanup. Every
    // line names the probe that answers it; a line reading NAO MEDIDO says what is
    // still owed rather than keeping a guess.
    //   stock: 0 on UPDATE   — aceito                                          (P6)
    //   stock: 1 vs min_limit — NAO MEDIDO: the sandbox category declares no
    //     stock_limit at all (min_limit and max_limit both null), so the band
    //     could not be exercised; `bandaMax` is nullable in practice.          (P7)
    //   echo vs read-back    — iguais (but the read-back stays the authority:
    //     step 11 measured a STALE `update_item` echo)                         (P4)
    //   update_time moveu    — nao; faq 180 is right and the API page is wrong,
    //     so `get_item_list?update_time_from` detects no stock drift.          (P5)
    //   stock_list PARCIAL   — omitidos preservados (the #831 shape answered NO
    //     for stock), so one item’s models may be split across calls.          (P8)
    //   um modelo invalido   — so failure_list, on an HTTP 200 whose `error` is
    //     the EMPTY string: `error_busi_update_stock_failed` never fired, so the
    //     happy-path envelope is the primary attribution path.                 (P9)
    //   sem promocao         — an EMPTY `promotion` array. Which of the two
    //     declared `total_reserved_stock` positions is live stays UNVERIFIED — the
    //     sandbox carries no Discount module (guide 644).                      (P1)
    //   feriado PARCIAL      — nao bloqueia, so the `loja-em-ferias` conta gate is
    //     rightly FULL-only.                                                  (P10)
    //   feriado TOTAL        — NAO MEDIDO: a FULL holiday cannot be set over an
    //     active PARTIAL one (numeric refusal `10002`); transicao — NAO MEDIDO, and
    //     `error_holiday_mode_change_stock` has never been seen.              (P10)
    //   warehouse            — sem-multi-armazem, refused PREFIXED on the wire as
    //     `warehouse.error_not_in_whitelist`.                                  (P3)
    // ⚠️ An SG sandbox answer is evidence about the API, never about BR: the
    //    promotion regime and multi-warehouse are not rehearsable there. Kits ARE
    //    rehearsable on the SG sandbox (probe 2026-10-06/07, step 19).
    estoque: {
      suporte: 'sim',
      // One item per call (api v2.product.update_stock); the item's models ride
      // in the same call with a per-model success_list/failure_list. Fan-out is
      // per LISTING, attribution per MODEL.
      protocolo: 'por-anuncio',
      loteMax: 50, // models per call, not items
      // location_id from get_warehouse_detail — a WHITELIST feature; the structure
      // is sticky. Probe P3 measured the refusal on the sandbox shop and it
      // arrives PREFIXED on the wire (`warehouse.error_not_in_whitelist`), which
      // is why every reader folds the module prefix on BOTH sides.
      multiDeposito: 'sim',
    },
    // Measured live on the SG SANDBOX shop, 2026-09-24, through the shipped step-13
    // `updatePrice` plus raw signed calls, with Lucas’s explicit go and a
    // `delete_item` cleanup of both throwaway UNLIST items. Same format as the
    // stock lines above: each names its probe, and NAO MEDIDO says what is owed.
    //   region / is_cb       — "SG" / false; the sandbox flag and the RESOLVED
    //     apiHost agree, which is what the region gate's one override keys on (P0)
    //   price_limit          — null: the sandbox category declares no band    (P1)
    //   original_price       — no zero-fill on a fresh item. ⚠️ has_promotion
    //     read TRUE on an item with no promotion at all: never a gate.        (P2)
    //   model_id sem modelo  — 0 and an omitted key both land, but the success
    //     entry carries NO model_id key at all (the schema reads it as null) (P4/P6)
    //   update_time moveu    — nao: it confirms no price write               (P5)
    //   terceira decimal     — arredondada half-up; the validator never sends one (P7)
    //   price_list PARCIAL   — the unsent sibling keeps its price, so the body
    //     carries only the models whose price changes                        (P8)
    //   um modelo invalido   — HTTP 200 with `error: ''` and BOTH lists       (P9)
    //   error + listas       — COEXIST (a bogus model on a no-model item), so
    //     updatePrice carries payloadNoErro                              (P4c-bogus)
    //   error_update_price_fail — Shopee's ONE answer, never transient, to a ratio
    //     breach (against an UNSENT sibling too: 4.5× aceito, 5.5× recusado on SG),
    //     a deleted item, a has-model item without a model and all-bogus models;
    //     `error_edit_item_price_for_item_has_model` never fired (P10/P11/P11b/P12/P15)
    //   promocoes, BRL, o 4× do BR, price_limit do BR, push 22 — NAO MEDIDO: an SG
    //     sandbox answer is evidence about the API, never about BR (no Discount
    //     module, no BR shop). MODEL_UNAVAILABLE — NAO MEDIDO (P14 not run).
    // update_price: one item, ≤ 50 models, 2 decimals. Locked by MOST promotion types
    // from SCHEDULED on (faq 140) — not wholesale, selling price, add-on main, PwP,
    // the gift.
    enviarPreco: 'sim',
    importarPedido: 'sim',
    // No payment push, and no gateway-shaped payment resource — but a BR
    // per-order one DOES exist: get_order_detail.payment_info[] (per NT
    // 2025.001; provided "for orders with status READY_TO_SHIP", must be named
    // in response_optional_fields). pay_time/payment_method/total_amount are
    // OPTIONAL fields: an absent one means "not asked for", never "unpaid".
    // Fees = get_escrow_detail (floats, ONE order per call; the batch lacks
    // buyer_total_amount and has no per-order error, so it cannot replace it).
    // Settlement = get_escrow_list on escrow_release_time, page_no paging.
    // survey B §3.
    importarPagamento: 'sim',
    // One order → N packages (package_list). Many orders → one parcel exists only
    // as a read-only group_shipment_id with no seller action; split_order is not
    // a BR flow. survey B §10.
    consolidaPacote: 'nao',
    // Same call, but STATUS- and WHITELIST-gated: buyer name/address/CPF only
    // from INVOICE_PENDING onward and only for a CNPJ seller; masked values are
    // '***' STRINGS, not nulls; phone never. guide 382 / 743 / 718. The importer
    // must re-read after the gate opens.
    dadosFiscaisSeparados: 'sim',
    etiqueta: 'fetch', // Shopee mints; BR forbids self-design outright (guide 292)
    rastreio: 'push', // push 2 / 33 / 44 + pull get_tracking_info
    enviarNfe: 'sim', // upload_invoice_doc (XML, file_type 4, 1 MB), BEFORE ship_order, 5-min SERPRO delay
    perguntas: 'nao', // no public pre-sale Q&A surface; only private chat + post-purchase reviews
    // 12 v2.sellerchat.* APIs exist (docs login-gated) and webchat_push (code 10)
    // carries the message inline — but access is a per-app grant closed to ISVs
    // since 2024-11-18 (announcement 1026); BR Registered Business Sellers
    // request it via their Account Manager (1363/1430).
    // Decision 2026-09-03: the production app is an ERP System app, which
    // excludes the Chat API and the webchat push BY TYPE (guide 14, guide 18) —
    // unreachable from this app regardless of any grant. Revisit after the
    // cutover with a Seller In-house System app + the RM grant (step 16).
    mensagensPosVenda: 'nao',
    reclamacoes: 'sim', // v2.returns.* + push 32
    // v2.payment.get_escrow_detail (single order): reverse_shipping_fee,
    // final_return_to_seller_shipping_fee, order_adjustment[].
    auditoriaTarifasDevolucao: 'sim',
    // v2.account_health.get_metric_source_detail lists the order_sns counted in a
    // metric (current period only; the app needs the account_health permission).
    auditoriaReputacaoDevolucao: 'sim',
    // v2.product.get_item_violation_info + push 16 (banned, deleted, deboosted).
    problemasDeAnuncio: 'sim',
    origensConversa: [], // filled by step 16 only if the chat grant lands
  },
  /**
   * ⚠️ Everything below is UNBUILT — which is NOT the same as unresearched.
   * Amazon's and Loja Integrada's rows are Phase 0 surveys with
   * `implementado: false` (Amazon's keeps one honest `'desconhecido'`); the
   * other two are still all `'desconhecido'`. A `'desconhecido'` is not a gap
   * in this file — it is the honest state of the question, and Phase 0 of the
   * skill is what closes it. Only values with a citation are set.
   */
  /**
   * The Amazon (SP-API) Phase 0 survey
   * (`.master_plans/amazon/amazon-marketplace-integration.md` §1), verified
   * field by field in `evidence/caps-verify-result.md` beside it. Read off
   * Amazon's own documentation and OpenAPI models: "D:<slug>" cites
   * developer-docs.amazon/sp-api/docs/<slug>, "M:<file>" a file in
   * amzn/selling-partner-api-models, and "CL:<slug>" a changelog entry.
   * `implementado` stays `false` until step 22 of that plan, and it cannot flip
   * while `reclamacoes` is `'desconhecido'`.
   */
  [INTEGRACAO_TIPO.amazon]: {
    channel: 'amazon', // apps/amazon, :3011 (next free port)
    implementado: false,
    // Login with Amazon: POST https://api.amazon.com/auth/o2/token, grant_type=refresh_token
    // → a 1 h access token (D:connecting-to-the-selling-partner-api). The app is a Public
    // app in Draft: the website authorization workflow with version=beta
    // (D:website-authorization-workflow). Reauthorize every 365 days; rotate the client
    // secret every 180 days (D:rotating-your-apps-lwa-credentials).
    auth: 'oauth2',
    // No code_challenge/code_verifier in the consent URI or the code exchange
    // (D:website-authorization-workflow).
    pkce: 'nao',
    // Destinations are sqs | eventBridge only (M:notifications.json
    // DestinationResourceSpecification): no HTTPS webhook. ORDER_CHANGE is SQS-ONLY
    // (D:notification-type-values); EventBridge carries 7 listing/product types
    // (D:set-up-notifications-with-amazon-eventbridge). So orders travel SQS →
    // EventBridge Pipe → API destination → our receiver, and Amazon recommends a
    // fallback fetch (D:notifications-api): the searchOrders backstop.
    notificacoes: 'push',
    // ⚠️ NOT SIGNED. NotificationMetadata carries only ApplicationId, SubscriptionId,
    // PublishTime and NotificationId (M:OrderChangeNotification.json). Authenticated by
    // AWS IAM (Amazon's principal writes to OUR queue,
    // D:tutorial-grant-permission-to-sqs-queue) plus the API-key header OUR EventBridge
    // Connection adds (docs.aws eb-target-connection-auth). The receiver compares that
    // key in constant time, requires ApplicationId === ours, and must fail CLOSED:
    // key unset ⇒ 503, mismatch ⇒ 401. Never write an HMAC verifier for it.
    assinaWebhook: 'sim',
    // putListingsItem, the payload validated against the Product Type Definitions JSON
    // schema (D:create-a-listing).
    publicarAnuncio: 'sim',
    // GET_MERCHANT_LISTINGS_ALL_DATA + getListingsItem / searchListingsItems
    // (≤ 1,000 results).
    importarAnuncio: 'sim',
    // A FAMILY: parentage_level + child_parent_sku_relationship + variation_theme, with a
    // non-buyable parent (D:building-listings-management-workflows-guide).
    variacoes: 'sim',
    // Product Type Definitions v2020-09-01, locale pt_BR
    // (M:definitionsProductTypes_2020-09-01.json).
    categoriasEAtributos: 'sim',
    tabelaDeMedidas: 'nao', // no size-chart resource in any model; sizes are listing attributes
    // No bundle/kit resource in any model; package_contains_sku is a unit/case/pallet
    // pack. An ERP kit goes out as an ordinary SKU whose quantity the ERP computes.
    kitVirtual: 'nao',
    // purchasable_offer end_at in the past ("soft-close", D:manage-purchasable-offer), or
    // quantity 0; reopened by re-offering or restocking.
    pausarAnuncio: 'sim',
    estoque: {
      // fulfillment_availability [{fulfillment_channel_code: 'DEFAULT' (= MFN), quantity,
      // lead_time_to_ship_max_days}] through patchListingsItem op 'merge'
      // (D:merge-a-listing). FBA (AMAZON_*) quantity is Amazon's and never written.
      suporte: 'sim',
      // ~20,000 SKUs on the one conta ⇒ the BULK path is JSON_LISTINGS_FEED: ≤ 25,000
      // messages and ≤ 10 MB per feed, 5 feeds / 5 min, the result in a processing
      // report up to 8 h later (D:feeds-api-faq; Amazon's own guidance is the feed "for
      // operations that involve more than 1,500 items",
      // D:building-listings-management-workflows-guide). Deltas of ≤ 30 SKUs go out as
      // one patchListingsItem per SKU (5 rps, burst 5, D:listings-items-api-rate-limits),
      // 31 or more as one delta JSON_LISTINGS_FEED (a product decision of 2026-11-10).
      // The feed needs a submission record plus a result poll (master-plan step 12a).
      protocolo: 'feed-assincrono',
      loteMax: 25000, // messages per JSON_LISTINGS_FEED document
      multiDeposito: 'nao', // Multi-Location Inventory is US-only (D:mli-integration-guide)
    },
    // purchasable_offer merge: our_price and minimum/maximum_seller_allowed_price
    // (D:manage-purchasable-offer).
    enviarPreco: 'sim',
    // Orders v2026-01-01: searchOrders (0.0056 rps, burst 20) + getOrder (0.5 rps,
    // burst 30) (M:orders_2026-01-01.json). v0 reads are removed on 2027-03-27.
    importarPedido: 'sim',
    // includedData=PAYMENT → paymentExecutions[] {paymentMethod (an OPEN string),
    // paymentAmount, and the BR-only acquirerId / cardBrand / authorizationCode}
    // (M:orders_2026-01-01.json PaymentExecution). No installments field.
    importarPagamento: 'sim',
    // No pack id; PackageItem = {orderItemId, quantity}, and every shipment call takes
    // ONE orderId.
    consolidaPacote: 'nao',
    // Same call (getOrder includedData=BUYER,RECIPIENT,TAX), but ROLE- and STATUS-gated:
    // the buyer CPF/CNPJ come only with Tax Invoicing or Tax Remittance (Restricted),
    // not with Direct-to-Consumer Shipping (D:get-tax-information, D:access-orders-pii);
    // the buyer name and address lines only from UNSHIPPED on. The MERCHANT/MARKETPLACE
    // registrations are the reverse: present only while PENDING/UNSHIPPED. The importer
    // reads again on the ORDER_CHANGE that opens the gate.
    dadosFiscaisSeparados: 'sim',
    // Amazon mints it. BR Easy Ship / DBA: createScheduledPackageBulk returns a
    // printableDocumentsUrl (a zip holding ZPL or PDF). That flow is described for BR
    // only on Amazon's retired LATAM documentation site, and the global Easy Ship store
    // table omits BR (master plan evidence/latam-dba-review.md).
    etiqueta: 'fetch',
    // ORDER_CHANGE fires on order status changes, buyer cancellation requests and tip
    // changes only; Easy Ship events are listed as a possible future addition
    // (D:tutorial-subscribe-to-order-change-notification). Read packages[] through
    // getOrder includedData=PACKAGES. SHIPMENT_TRACKING_MILESTONE_CHANGED shares its scope
    // and version with the Tracking API, which is US-only (D:tracking-api).
    // ⚠️ 'pull' is the SAFE value, not proof that no push exists:
    // EXTERNAL_FULFILLMENT_SHIPMENT_STATUS_CHANGE pushes shipped/delivered IF a BR DBA
    // order runs through External Fulfillment, which no document says.
    rastreio: 'pull',
    // Delivery by Amazon submitInvoice / getInvoiceStatus v2022-07-01: BR-only, Tax
    // Invoicing (Restricted) (D:delivery-by-amazon-api).
    enviarNfe: 'sim',
    perguntas: 'nao', // no buyer Q&A resource in any model
    // Messaging API v1 is send-only: no operation or notification delivers a buyer
    // message.
    mensagensPosVenda: 'nao',
    // The External Fulfillment Returns API v2024-09-11 (listReturns / getReturn,
    // read-only) exists, but no document confirms it for a plain amazon.com.br MFN
    // seller, and A-to-z claims exist only as report columns. Settled by owner capture
    // C6 before step 22; until then `implementado` cannot flip.
    reclamacoes: 'desconhecido',
    // Finances v2024-06-19 listTransactions?relatedIdentifierName=ORDER_ID (the
    // "Finance and Accounting" role). Never v0: removed 2027-08-27.
    auditoriaTarifasDevolucao: 'sim',
    // No per-order signal: ODR / return dissatisfaction are aggregate rates, and
    // A-to-z claims exist only as report columns.
    auditoriaReputacaoDevolucao: 'nao',
    // searchListingsItems / getListingsItem `issues[]`, with `enforcements.actions`.
    problemasDeAnuncio: 'sim',
    origensConversa: [],
  },
  [INTEGRACAO_TIPO.magalu]: {
    ...NAO_INVESTIGADO,
    channel: null,
    implementado: false,
  },
  /**
   * The Loja Integrada Phase 0 survey
   * (`.master_plans/loja-integrada/loja-integrada-marketplace-integration.md` §1),
   * read off LI's own OpenAPI 3.1 document (api-docs.lojaintegrada.com.br, spec
   * last-modified 2026-09-29) and help center. "spec <METHOD> <path>" and "spec
   * tag <name>" below cite that document; "help <n>" cites a help-center article.
   * `implementado` stays `false` until step 22 of that plan.
   */
  [INTEGRACAO_TIPO.lojaIntegrada]: {
    channel: 'loja-integrada', // apps/loja-integrada, :3010 (next free port)
    implementado: false,
    // A static header credential: no OAuth, token or refresh endpoint anywhere
    // (spec info "Autenticação"; components.securitySchemes are both apiKey on the
    // Authorization header). Two modes that must never be mixed:
    // `Basic <Personal Token>`, sent RAW (no base64), generated by the store
    // owner, documented as expiring every 3 months (help 931152) though the
    // painel can show one with no expiry (2026-12-14) — the one this port uses;
    // and `chave_api <k> aplicacao <k>`, the integrator pair (help 5360466) — not
    // used.
    auth: 'api-key',
    pkce: 'nao', // no authorize/token endpoint exists
    // PUT /webhooks/v1/{pedido,produto} {notifyUrl, token} (spec tag Webhook
    // Pedidos); retries, timeout and ordering are undocumented. 'push' records that
    // the provider HAS push. The guaranteed path is a 5-min poll of
    // GET /v1/pedido/search?since_atualizado=; the order hook only accelerates it.
    notificacoes: 'push',
    // ⚠️ AUTHENTICATED, NOT SIGNED. LI echoes the static secret WE choose at
    // registration as `Authorization: Bearer <token>` (spec tag Webhook Pedidos)
    // — no HMAC, timestamp or nonce. Fail CLOSED: secret unset ⇒ 503, mismatch
    // ⇒ 401, constant-time compare. Never write an HMAC verifier for it.
    assinaWebhook: 'sim',
    // The PRODUCT is the listing: POST /v1/produto (tipo normal | atributo |
    // atributo_opcao) and a full-body PUT /v1/produto/{produto_id} ("é necessário
    // enviar todos os campos do produto"). Price, stock and images are separate
    // calls (spec POST /v1/produto_imagem).
    publicarAnuncio: 'sim',
    // GET /v1/produto (Tastypie meta.next paging) + GET /v1/produto/{produto_id};
    // a parent lists its children in `filhos`. `removido` is a prose-only filter,
    // so it is always passed explicitly.
    importarAnuncio: 'sim',
    // A FAMILY: parent tipo 'atributo' + `grades`; each child tipo 'atributo_opcao'
    // + `pai` + `variacoes`, each with its own sku, price and stock (spec POST
    // /v1/produto examples). Grades and their options are store-level and
    // create-only (POST /v1/grades, POST /v1/grade/{grade_id}/variacao). The
    // "≤ 50 variations" limit is panel guidance (help 5195150), not an API rule.
    variacoes: 'sim',
    // The store's OWN category tree + brand list (spec GET/POST /v1/categoria,
    // GET/POST /v1/marca). NO marketplace taxonomy and NO attribute schema:
    // grades are variation axes, not attributes.
    categoriasEAtributos: 'sim',
    tabelaDeMedidas: 'nao', // no size-chart resource in any of the spec's paths
    // Products are only normal | atributo | atributo_opcao, and no composition
    // resource exists; "Compre Junto" is a cart promotion (help 5899457). An ERP
    // kit goes out as an ordinary product whose quantity the ERP computes.
    kitVirtual: 'nao',
    // `ativo` on the full-body PUT /v1/produto/{produto_id}; "Produto ativado? =
    // Não" hides without deleting (help 5195150). No PATCH and no DELETE on produto.
    pausarAnuncio: 'sim',
    estoque: {
      // PUT /v1/produto_estoque/{produto_id} {gerenciado, quantidade,
      // situacao_em_estoque, situacao_sem_estoque} (spec tag Estoque). Not writable
      // through /v1/produto.
      suporte: 'sim',
      // One PUT per LI produto — per CHILD for a family. No batch write and no
      // id_externo addressing on estoque.
      protocolo: 'por-anuncio',
      // No batch exists; the real bound is the throttle — 100 req/min per store
      // (spec info, code 633).
      loteMax: null,
      multiDeposito: 'nao', // one pooled quantidade per produto; no warehouse key in the spec
    },
    // PUT /v1/produto_preco/{produto_id} {cheio, custo, promocional, sob_consulta},
    // per child; no promotion dates and no batch write
    // (GET /v1/produto_preco/set/{produto_id} is read-only).
    enviarPreco: 'sim',
    // GET /v1/pedido/search?since_atualizado= (summaries) then
    // GET /v1/pedido/{pedido_id} — whose path key is the order NUMERO, never the
    // webhook body's internal `id`. Search + detail by numero are live-proven by
    // the working legacy integration (plan §1.3).
    importarPedido: 'sim',
    // Inline `pagamentos[]` on GET /v1/pedido/{pedido_id}: no per-payment status,
    // fee, net or settlement field — status comes from the order's situação.
    // /v1/pagamento is the store's payment-METHOD catalogue, not transactions.
    importarPagamento: 'sim',
    consolidaPacote: 'nao', // one pedido → envios[]; no multi-order shipment concept
    // cliente.{cpf, cnpj, razao_social} and endereco_entrega.{tipo, cpf, cnpj, ie,
    // rg, razao_social} arrive inline on GET /v1/pedido/{pedido_id} — no second,
    // gated call.
    dadosFiscaisSeparados: 'nao',
    // LI mints NO label for an order (envios[] carries forma_envio + objeto only):
    // we emit through whichever carrier the `int_frete` mapa routes it to. Enviali
    // (LI's optional paid freight service) is not used.
    etiqueta: 'emit',
    // INBOUND only: envios[].objeto read on GET /v1/pedido/{pedido_id}.
    // ⚠️ 'pull' does NOT mean "nothing to send": with etiqueta 'emit' the tracking
    // code is OURS, and master-plan step 7 writes it back
    // (PUT /v1/pedido_envio/{pedido_envio_id}, then PUT /v1/situacao/pedido/{pedido_id})
    // — an outbound flow this caps type has no field for.
    rastreio: 'pull',
    // POST/PUT /v1/integration/pedido/nf (spec tag Nota Fiscal). A provider FACT;
    // the plan deliberately does not build it (decision D8).
    enviarNfe: 'sim',
    perguntas: 'nao', // no Q&A resource in the spec
    mensagensPosVenda: 'nao', // no buyer–seller messaging resource
    // No claims/returns API; refunds and disputes arrive only as situação codes.
    reclamacoes: 'nao',
    // Same spec fact as `reclamacoes`: no returns resource, so no per-order return
    // fee to read; and it is the seller's OWN storefront, with no marketplace
    // reputation or seller metric to be counted against.
    auditoriaTarifasDevolucao: 'nao',
    auditoriaReputacaoDevolucao: 'nao',
    // The seller's own storefront: `bloqueado` on GET /v1/produto is a bare flag.
    problemasDeAnuncio: 'nao',
    origensConversa: [],
  },
  /**
   * Facebook/Instagram is messaging-first (Shops catalog + Messenger + page
   * comments, #557) rather than an order marketplace, so several rows here may
   * settle on `'nao'` rather than on a capability. `origensConversa` is a fact
   * about OUR schema — both values already exist in `ORIGEM_CONVERSA`, inherited
   * from the legacy app — not a claim about Meta's API.
   */
  [INTEGRACAO_TIPO.facebook]: {
    ...NAO_INVESTIGADO,
    channel: null,
    implementado: false,
    origensConversa: ['facebook', 'comentario'],
  },
};

/** Capabilities for a marketplace tipo. */
export function marketplaceCapsFor(tipo: MarketplaceTipo): MarketplaceCapabilities {
  return MARKETPLACE_TIPO_CAPS[tipo];
}

/** Narrow an `IntegracaoTipo` to the marketplace subset. */
export function ehMarketplace(tipo: IntegracaoTipo): tipo is MarketplaceTipo {
  return (
    tipo !== INTEGRACAO_TIPO.nenhuma &&
    tipo !== INTEGRACAO_TIPO.whatsapp &&
    tipo !== INTEGRACAO_TIPO.balcao
  );
}

/**
 * Capabilities for any `IntegracaoTipo`, or `null` for a non-marketplace one.
 * The shape `apps/web` wants, where a tipo arrives off a stored document.
 *
 * ⚠️ Tolerant of a value outside the enum, like `freightCapsFor` (`./frete.ts`)
 * and for the same reason: Firestore documents reach the UI **unparsed**, and
 * the migrated legacy corpus carries wire-format enums this union does not
 * model. `ehMarketplace` only excludes the three known non-marketplace tipos,
 * so a stray value passes it and then indexes the `Record` to `undefined` —
 * which the return type would call a `MarketplaceCapabilities` and every caller
 * would dereference. Answering `null` routes it to the same "not a marketplace"
 * arm a caller already has to render.
 */
export function marketplaceCapsOrNull(tipo: IntegracaoTipo): MarketplaceCapabilities | null {
  if (!ehMarketplace(tipo)) return null;
  return MARKETPLACE_TIPO_CAPS[tipo] ?? null;
}
