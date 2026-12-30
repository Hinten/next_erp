# Amazon (SP-API): master plan for the marketplace integration

Date: 2026-10-14 · Method: `marketplace-integration` skill, Phases 0–2 · Tracker: #1923 (opened 2026-10-15 with one issue per pre-cutover step, #1924–#1941; D14).
Evidence: the official SP-API documentation (developer-docs.amazon; developer-docs.amazon.com redirects there; pages dated through 2026-10-13), the official OpenAPI models (github.com/amzn/selling-partner-api-models, commits through 2026-09-30), docs.aws.amazon.com for the AWS relay, and one retired Amazon LATAM page reviewed claim by claim (`evidence/latam-dba-review.md`). Research steps:
- 6 documentation surveys (A auth/roles/sandbox · B notifications/AWS · C Orders v2026 · D NF-e/Easy Ship · E listings/stock · F price/payments/messaging);
- 2 gap investigations (BR Easy Ship; seller id and the authorization flow);
- an adversarial verification of every caps field;
- the legacy surveys, kept private (§3).

Citation conventions:
- `D:<slug>` = `https://developer-docs.amazon/sp-api/docs/<slug>`; `R:<slug>` = `.../sp-api/reference/<slug>`; `CL:<slug>` = `.../sp-api/changelog/<slug>`.
- `M:<file> <json path>` = a model file under `amzn/selling-partner-api-models/main/models/` (or `schemas/notifications/`).
- Legacy facts are cited as "legacy code", never by file and line.
- Each source of a business rule is labelled **[docs]**, **[model]**, **[LATAM, retired]** (the retired Latin America site, §1.0), **[live-proven, legacy]** (exercised daily by the working legacy integration; not yet exercised by this code), **[operator]** (confirmed by the store owner) or **[ERP rule]** (re-derived from operator intent).

---

## 0. Executive summary

- **Official MCP: none is used.**
  - Amazon publishes `@amazon-sp-api-release/sp-api-dev-mcp` (in `amzn/selling-partner-api-samples`), but describes it as "not supported products in their own right, but educational examples".
  - Its docs search runs on a pre-built local index with no documented refresh, and its `sp_api_execute` tool makes live calls.
  - The remote "Amazon Selling Partner" connector acts on a real seller account, can write, and is announced for the US.
  - Decision (2026-10-14): the source of truth is the official documentation plus the OpenAPI models. Phase-3 lookups use `evidence/amazon-doc.mjs`, which prints an operation, a definition, the sandbox examples or a notification schema straight from the models repository. It never calls the SP-API.
- **Scope (D1–D3).**
  - Amazon blocks the cutover, but only on the **order side**. There is no dual run.
  - **PRE-cutover:**
    - conta + LWA connect;
    - push intake + a backstop poll;
    - order and payment import;
    - NF-e upload → automatic Easy Ship (DBA) scheduling → a ZPL label fetched on demand at print time;
    - stock (one patch per SKU for a batch of at most 30 SKUs; `JSON_LISTINGS_FEED` for 31 or more: a busy delta, the daily reconcile's drift);
    - a manual price push;
    - a read-only listing **link** (no produto creation);
    - the `int_frete` binding;
    - the web screens for all of the above.
  - **POST-cutover:** publishing and editing, listing and product notifications, returns and claims, and everything else.
- **The five architecture answers** (§1.1):
  1. Amazon **signs nothing**. The receiver authenticates our own AWS relay's API-key header and `NotificationMetadata.ApplicationId`, and fails closed.
  2. **Push exists, but only into the developer's AWS.** `ORDER_CHANGE` is **SQS-only**, so the transport is SQS → EventBridge Pipe → API destination → our receiver (D4). A 15-minute `searchOrders` poll is the backstop.
  3. **Stock has two paths, and at ~20,000 SKUs both are needed.** A batch of at most 30 SKUs goes out as one synchronous `patchListingsItem` (merge) per SKU. A batch of 31 or more (a busy 5-minute delta, the daily reconcile's drift, the window's first push) goes out as one asynchronous `JSON_LISTINGS_FEED` (the reconcile's drift as feeds of at most 15,000 messages each). Amazon recommends the feed above ~1,500 items / 5 min; this repo switches far below it, at 30 (Lucas, 2026-11-10). The feed needs a submission record plus a result poll, which no channel here has written (step 12a).
  4. **A listing is a family:** a non-buyable parent SKU plus child SKUs (`parentage_level`, `child_parent_sku_relationship`, `variation_theme`).
  5. **The buyer's fiscal identity is inline in `getOrder`, but gated** by role (CPF/CNPJ need Tax Invoicing) and by status (name and address only from UNSHIPPED).
- **Brazilian fulfilment chain:**
  - The NF-e upload is the BR-only **Delivery by Amazon API v2022-07-01** **[docs]**.
  - Pickup scheduling with a ZPL label is `createScheduledPackageBulk` (Easy Ship v2022-03-23, RDT). For Brazil it is described only by Amazon's **retired LATAM page** **[LATAM, retired]** and run daily by the working legacy integration **[live-proven, legacy]**. The global Easy Ship store table omits Brazil.
  - The label zip URL lives about 3 minutes, and the same call for an already-scheduled order returns the existing schedule (no rescheduling) with a fresh URL **[LATAM, retired] + [operator]**.
  - ⇒ The backend schedules once, after the NF-e is accepted, and **stores no label**. When the operator prints, the server only fetches the label link: for a scheduled order the bulk call returns the existing schedule and a fresh link, with no rescheduling. It downloads the zip inside the same request and returns the ZPL to the print agent (D12, step 15). This is how the legacy integration prints today.
- **Hard deadlines outside our control:**
  - **Orders v0 reads are removed on 2027-03-27** **[docs]**. The legacy reads orders through v0, so the cutover must happen before that date.
  - The LWA client secret must be **rotated every 180 days**, and the app shares it with the legacy until the cutover.
  - A public app must be **reauthorized every 365 days**.
- **Testing (D11): mock only, as LI D17.**
  - No code in this repository calls Amazon before the cutover.
  - Fixtures come from the models' official `x-amzn-api-sandbox` examples (the Orders model has BR cases) plus owner captures run through a sanitizer.
  - Every write ships behind an OFF valve with a dry-run and a canary list. The first live calls happen in the window.
- **The corpus constrains two deterministic ids**, reproduced byte for byte (§3):
  - pedido = `sha256("<contaId>-<AmazonOrderId>")`;
  - pagamento = **the same digest**.

  **No order mirror exists, and none is invented.**
- **Dropped or deferred:**
  - chat and Q&A (`'nao'`);
  - size charts and native kits (`'nao'`; the ERP computes kit quantity);
  - the stuck-reservation sweep (Amazon cancels; the event carries it);
  - returns, refunds and claims (POST, P4: refund and return detection done properly, replacing D17's interim inference; `reclamacoes` is `'desconhecido'` until settled);
  - publishing, product-type schemas, listing notifications, Finances, B2B price and External Fulfillment (all POST).

---

## 1. Phase 0: capability survey (the caps row)

This is the proposed `MARKETPLACE_TIPO_CAPS[INTEGRACAO_TIPO.amazon]` in `packages/schemas/src/shared/marketplace.ts`. It replaces today's `{ ...NAO_INVESTIGADO, channel: null, implementado: false }`. `implementado` stays `false` until step 22, and it **cannot** flip while `reclamacoes` is `'desconhecido'` (`marketplace.test.ts`). The full per-field comments with citations come from `evidence/caps-verify-result.md`.

```ts
[INTEGRACAO_TIPO.amazon]: {
  channel: 'amazon',                // apps/amazon, :3011 (next free port)
  implementado: false,              // flips at step 22, after `reclamacoes` is settled (capture C6)
  // Login with Amazon: POST https://api.amazon.com/auth/o2/token, grant_type=refresh_token → 1 h access token
  // (D:connecting-to-the-selling-partner-api). The app is a Public app in Draft: website authorization workflow
  // with version=beta (D:website-authorization-workflow); reauthorize every 365 days; rotate the client secret
  // every 180 days (D:rotating-your-apps-lwa-credentials).
  auth: 'oauth2',
  pkce: 'nao',                      // no code_challenge/code_verifier in the SP-API consent URI or code exchange (D:website-authorization-workflow)
  // Destinations are sqs | eventBridge only (M:notifications.json DestinationResourceSpecification); no HTTPS webhook.
  // ORDER_CHANGE is SQS-only (D:notification-type-values; EventBridge carries 7 listing/product types only,
  // D:set-up-notifications-with-amazon-eventbridge). Amazon recommends a fallback fetch (D:notifications-api).
  notificacoes: 'push',
  // ⚠️ NOT SIGNED: NotificationMetadata carries only ApplicationId/SubscriptionId/PublishTime/NotificationId
  // (M:OrderChangeNotification.json). Authenticated by AWS IAM (SP-API's principal writes to OUR queue,
  // D:tutorial-grant-permission-to-sqs-queue) plus OUR EventBridge Connection's API-key header
  // (docs.aws eb-target-connection-auth). The receiver compares in constant time, requires ApplicationId === ours,
  // and fails CLOSED. Never write an HMAC verifier for it.
  assinaWebhook: 'sim',
  publicarAnuncio: 'sim',           // putListingsItem, payload validated against Product Type Definitions (D:create-a-listing)
  importarAnuncio: 'sim',           // GET_MERCHANT_LISTINGS_ALL_DATA + getListingsItem / searchListingsItems (≤ 1,000 results)
  variacoes: 'sim',                 // parentage_level + child_parent_sku_relationship + variation_theme; non-buyable parent (D:building-listings-management-workflows-guide)
  categoriasEAtributos: 'sim',      // Product Type Definitions v2020-09-01, locale pt_BR (M:definitionsProductTypes_2020-09-01.json)
  tabelaDeMedidas: 'nao',           // no size-chart resource in any model; sizes are per-listing attributes only
  kitVirtual: 'nao',                // no bundle/kit resource in any model; package_contains_sku = unit/case/pallet packs
  pausarAnuncio: 'sim',             // purchasable_offer end_at in the past ("soft-close", D:manage-purchasable-offer) or quantity 0
  estoque: {
    // fulfillment_availability [{fulfillment_channel_code:'DEFAULT' (= MFN), quantity, lead_time_to_ship_max_days}]
    // via patchListingsItem op:'merge' (D:merge-a-listing). FBA (AMAZON_*) quantity is Amazon's, never written.
    suporte: 'sim',
    // ~20,000 SKUs (Lucas, 2026-10-14) ⇒ the bulk path is JSON_LISTINGS_FEED: ≤ 25,000 messages and ≤ 10 MB per
    // feed, 5 feeds / 5 min, result in a processing report up to 8 h later (D:feeds-api-faq,
    // D:building-listings-management-workflows-guide: "use the feed for operations that involve more than 1,500
    // items"). This repo switches at 30 (Lucas, 2026-11-10): a batch of ≤ 30 SKUs goes out as one synchronous
    // patchListingsItem per SKU (5 rps / burst 5, D:listings-items-api-rate-limits), and a delta of 31 or more
    // SKUs goes as a delta feed. Needs a submission record + a result poll (plan step 12a).
    protocolo: 'feed-assincrono',
    loteMax: 25000,                 // messages per JSON_LISTINGS_FEED document
    multiDeposito: 'nao',           // Multi-Location Inventory is US-only (D:mli-integration-guide)
  },
  enviarPreco: 'sim',               // purchasable_offer merge: our_price, minimum/maximum_seller_allowed_price (D:manage-purchasable-offer)
  importarPedido: 'sim',            // Orders v2026-01-01 searchOrders (0.0056 rps / 20) + getOrder (0.5 / 30) (M:orders_2026-01-01.json)
  // includedData=PAYMENT → paymentExecutions[] {paymentMethod (OPEN string), paymentAmount, BR-only acquirerId /
  // cardBrand / authorizationCode} (M:orders_2026-01-01.json PaymentExecution). No installments field.
  importarPagamento: 'sim',
  consolidaPacote: 'nao',           // no pack id; PackageItem = {orderItemId, quantity}; every shipment call takes ONE orderId
  // Inline in getOrder (includedData=TAX,BUYER,RECIPIENT) but ROLE-gated: buyer CPF/CNPJ only with Tax Invoicing or
  // Tax Remittance (Restricted), not DTC Shipping (D:get-tax-information, D:access-orders-pii); buyer name and
  // address lines only from UNSHIPPED. MERCHANT/MARKETPLACE registrations: only while PENDING/UNSHIPPED.
  dadosFiscaisSeparados: 'sim',
  // Amazon mints it. BR DBA: createScheduledPackageBulk printableDocumentsUrl (a zip, ZPL or PDF) — described for BR
  // only on the retired LATAM page and live-proven by the legacy integration; the global store table omits BR.
  etiqueta: 'fetch',
  // ORDER_CHANGE fires on status changes / buyer cancellation / tip only; Easy Ship events are "future"
  // (D:tutorial-subscribe-to-order-change-notification). Read packages[] via getOrder includedData=PACKAGES.
  rastreio: 'pull',
  enviarNfe: 'sim',                 // Delivery by Amazon submitInvoice, BR-only, Tax Invoicing (Restricted) (D:delivery-by-amazon-api)
  perguntas: 'nao',                 // no buyer Q&A resource in any model
  mensagensPosVenda: 'nao',         // Messaging API v1 is send-only; no operation or notification delivers buyer messages
  // External Fulfillment Returns API v2024-09-11 (listReturns/getReturn, read-only) exists; no document confirms it for a
  // plain amazon.com.br MFN seller. A-to-z exists only as report columns. Settled by capture C6 before step 22.
  reclamacoes: 'desconhecido',
  origensConversa: [],
},
```

The row lands with a whole-row assertion in `marketplace.test.ts`, replacing the current Amazon `'desconhecido'` assertions. The three web registry tests that hand-write `[amazon, 'canal-nao-pesquisado']` change to `'canal-nao-implementado'` in the same commit (step 1a).

### 1.0 Documentation provenance (verified 2026-10-14)

- **The global documentation is Amazon's own** (`developer-docs.amazon`; `developer-docs.amazon.com` 301-redirects there). Most pages carry `updatedAt` 2026-09-09; the role pages are dated 2026-10-13; the release notes 2026-10-01.
- **The models are authoritative for names, paths, enums and rate limits.** The Orders v2026 model was last committed 2026-09-30 ("SPAPI September 2026 Release"); the notifications model 2026-08-05.
- **The retired LATAM site.**
  - Amazon's changelog says the Latin America SP-API site "will be removed on August 31, 2025", and that only the Delivery by Amazon (invoice) documentation moved to the global site.
  - The page "DBA caso de uso" (`pt-br-group.readme.io/amazon-latam/docs/dba-caso-de-uso`) still loads, with no date or banner.
  - It is the only Amazon page describing BR Easy Ship pickup scheduling and labels.
  - `evidence/latam-dba-review.md` marks each of its claims as still valid, outdated or only-source. Three points are outdated: `ORDER_STATUS_CHANGE`, Orders v0 + RDT, and the invoice role.
- **Limits of the sources.**
  - Several pages disagree with the models. Examples: the gift and cancellation paths in the migration guide; `INVOICE_UNCONFIRMED`; the `EventTime` meaning; the refresh-token lifetime.
  - Each disagreement is recorded in the surveys, and the model wins for shapes.
  - The static sandbox is a canned-response matcher, so it is evidence of shape, never of behaviour.

### 1.1 The facts that change the architecture (Phase 0 questions 1–5)

| # | Question | Answer | Source |
|---|---|---|---|
| 1 | Signs its notifications? | **No.** There is no signature, HMAC or token in any notification schema. Authenticity rests on AWS: the queue policy *allows* SP-API's principal (it does not make it the only writer), and the last hop to our receiver carries a static API key that **our** EventBridge Connection adds. ⇒ The receiver checks the key in constant time (unset ⇒ 503, mismatch ⇒ 401), requires `ApplicationId` to be our app, and keeps the queue's IAM writers minimal. | [model] OrderChangeNotification.json; D:tutorial-grant-permission-to-sqs-queue; docs.aws eb-target-connection-auth |
| 2 | Push or poll? | **Push into the developer's AWS only.** Destinations are SQS or EventBridge. **`ORDER_CHANGE` is SQS-only**; EventBridge carries only BRANDED_ITEM_CONTENT_CHANGE, ITEM_PRODUCT_TYPE_CHANGE, LISTINGS_ITEM_STATUS/ISSUES/MFN_QUANTITY_CHANGE, PRODUCT_TYPE_DEFINITIONS_CHANGE and SHIPMENT_TRACKING_MILESTONE_CHANGED. Delivery is at-least-once, unordered, with duplicates; dedup on `NotificationId`. `ORDER_STATUS_CHANGE` was removed 2026-07-29. Amazon advises a backup fetch ⇒ the `searchOrders` backstop (step 4). | D:notification-type-values; D:set-up-notifications-with-amazon-sqs; D:sp-api-deprecations |
| 3 | How does stock go out? | **Two ways, and ~20,000 SKUs needs both.** (a) `patchListingsItem` per SKU (`op: merge` on `/attributes/fulfillment_availability`, `productType: PRODUCT`): synchronous `ACCEPTED`/`INVALID` plus issues; backend updates may be delayed 0–15 min, `getListingsItem` typically reflects a change in 1–5 min, and status and issues notifications lag 15–20 min (D:listings-apis-faq); `merge` keeps fields not sent (lead time). (b) `JSON_LISTINGS_FEED` (`PATCH` messages, the same body): ≤ 25,000 messages and ≤ 10 MB per feed, 5 feeds / 5 min, a processing report with per-message issues up to 8 h later, `FEED_PROCESSING_FINISHED` (SQS) when done. Amazon: use the feed above ~1,500 items / 5 min; this repo switches at 30 (Lucas, 2026-11-10): a delta of 31 or more SKUs goes as a delta feed. Mixed patches and feed messages are applied in **submission-timestamp order**. | D:merge-a-listing; D:building-listings-management-workflows-guide; D:feeds-api-faq; D:listings-apis-faq |
| 4 | Listing = one resource or a family? | **Family.** The non-buyable parent SKU carries `parentage_level: parent` and the theme. Each child carries `child_parent_sku_relationship.parent_sku` and the theme attributes. Stock and price live on children. `getListingsItem includedData=relationships` lists `childSkus`/`parentSkus`. | D:building-listings-management-workflows-guide; M:listingsItems_2021-08-01.json ItemRelationship |
| 5 | Buyer fiscal identity inline or gated? | **Inline but gated.** `tax.taxRegistrations[entityType=BUYER]` (types include `CPF`, `CNPJ`) needs Tax Invoicing or Tax Remittance (Restricted). `buyer.buyerName` and the address lines need one of those or DTC Shipping, and arrive only in UNSHIPPED / PARTIALLY_SHIPPED / SHIPPED. Phone and e-mail need DTC Shipping. MERCHANT and MARKETPLACE registrations appear only while PENDING / UNSHIPPED. ⇒ The NF-e needs **Tax Invoicing + DTC Shipping**. | D:get-tax-information; D:access-orders-pii |

### 1.2 Unknowns only a live call settles

Under D11 these split into three kinds:
- **CAPTURABLE:** a read-only production response the owner captures by hand; the step-2b sanitizer turns it into a fixture. No capture gates a merge (the 2026-10-27 precedent): the dependent step ships its provisional default with a named flip test.
- **WRITE-ONLY:** settled defensively in code now, and confirmed on a canary in the window.
- **GATE:** stops a step if the answer is unfavourable.

1. **BR buyer identity format (C1):** is it CPF/CNPJ or `VAT`/`BUSINESS` for business buyers? Digits only or punctuated? Is IE ever present (none is documented)? Is the MARKETPLACE CNPJ an 8-digit root or 14 digits? CAPTURABLE. (MARKETPLACE CNPJ: 14 bare digits on a real PENDING read, 2026-11-03.)
2. **`paymentMethod` strings** for Pix, card and boleto, and whether split payments appear as several executions (C1). CAPTURABLE. The importer treats the field as an open string with a fallback to `99`.
3. **Does `programs[]` carry `AMAZON_EASY_SHIP`, `DELIVERY_BY_AMAZON` or both for a BR DBA order? Are `packages[]` and `fulfillmentOrders[]` filled? Does `lastUpdatedTime` move on package events?** (C1). CAPTURABLE. It decides whether step 7 needs its in-transit refresh sweep. (`lastUpdatedTime` moved on the one package change observed, a delivery, n=1, capture C1b of 2026-11-03: no sweep, see step 7.)
4. **Is the ITEM proceeds amount tax-inclusive for BR, and how are discounts signed?** (C1). CAPTURABLE.
4b. **Exactly which fields Amazon zeroes or drops on a cancelled order** (`quantityOrdered`, `product.price.unitPrice`, `proceeds.breakdowns`, `proceeds.grandTotal`, `payment.paymentExecutions[].paymentAmount`), whether a partial cancellation lowers the quantity instead of zeroing it, whether `orderItems` comes back empty or short, and what a refunded or returned (still `SHIPPED`) order looks like: zeroed proceeds, a `cancellation` block, a package status (suspected by Lucas, not yet observed). The zeroing itself is known from production **[operator]** (D17); the models do not document it. CAPTURABLE (C1: one order captured before and after its cancellation).
5. **Invoice status response keys** (`invoiceStatus` vs `orderInvoicingStatus` vs `invoices[]`) (C2). CAPTURABLE.
6. **The bulk response shape, the zip layout and the resubmit response** (C3). CAPTURABLE from the legacy reprint. The resubmit behaviour itself is live-proven **[operator]**.
7. **The `ORDER_CHANGE` envelope as the Pipe forwards it** (C4). CAPTURABLE from a temporary queue or Amazon's sample.
8. **Listing relationships and the report headers** (C5). CAPTURABLE. *(2026-12-03, D18: no listings report is read before the cutover, so C5 is not needed; relationships come from each live read.)*
9. **External Fulfillment Returns for BR** (C6): settles `reclamacoes`. CAPTURABLE. GATE for the `implementado` flip.
10. **Whether `merge` with `lead_time_to_ship_max_days` updates the lead time, and how quickly a patch is visible.** WRITE-ONLY (canary).
11. **`purchasable_offer` in the BR product-type schema** (`value_with_tax`, min/max allowed). WRITE-ONLY. A `VALIDATION_PREVIEW` dry-run in the window settles it first. *(2026-12-03, D18: steps 10–11 depend on it too; they are built mock-only before the cutover, so the window's dry run or their own canary settles it.)*
12. **What bulk answers when the invoice is not yet `ACCEPTED`**, and the full BR `rejectedOrders` code set. WRITE-ONLY. The code never schedules before `ACCEPTED`.
13. **The actual usage plan** (`x-amzn-RateLimit-Limit`) for this seller and app pair. Observed at the window. Pacing assumes the defaults.

### 1.3 Verification record (2026-10-14)

Every provider field was handed to an independent skeptic told to refute it from the documentation. That makes 26 field entries, counting the four `estoque.*` members.
- **21 held.**
- **3 kept their value with corrected evidence:**
  - `assinaWebhook`: the queue policy is an allow, not an exclusive writer, so the `ApplicationId` check is mandatory, and `ORDER_CHANGE` needs the Pipe.
  - `importarPagamento`: the CreditCard/Pix/Boleto/Rewards list in the 2025-08-28 changelog belongs to Shipment Invoicing, not Orders, so `paymentMethod` is an open string.
  - `dadosFiscaisSeparados`: the buyer CPF has no status gate. The PENDING/UNSHIPPED gate is the MERCHANT and MARKETPLACE one, and it works in reverse: that data disappears after shipping.
- **1 changed value:** `reclamacoes` went from `'nao'` to `'desconhecido'`, because the External Fulfillment Returns API exists and its BR eligibility is undocumented.
- **1 unsettled, kept safe:** `rastreio` stays `'pull'`. `EXTERNAL_FULFILLMENT_SHIPMENT_STATUS_CHANGE` would push shipped/delivered only if BR DBA orders run through External Fulfillment, which is undocumented.

**Amendment (2026-10-14, after verification):** `estoque.protocolo` was verified as `'por-anuncio'` under the then-assumed ≤ 1,000 SKUs. Lucas corrected the catalogue to ~20,000 SKUs, so the row now records `'feed-assincrono'` (`loteMax: 25000`) for the bulk path, with per-SKU patches kept for sale-driven deltas. The facts behind both values are the ones the stock skeptic verified (`evidence/caps-verify-result.md`, cluster stock-price).

A gap investigation then read every changelog entry and every docs page for Easy Ship/DBA together with Brazil (`evidence/gap-easyship-br.md`). The operator's pointer to the legacy's documentation source led to the LATAM review (`evidence/latam-dba-review.md`).

---

## 2. Prerequisites and decisions

### 2.0 Lead-time checklist: things only the owner can do (start now)

| # | Item | Why it has lead time |
|---|---|---|
| L1 | **Developer Central: list the roles the existing app (Public, Draft) holds.** Required: Inventory and Order Tracking, Product Listing, Pricing, **Direct-to-Consumer Shipping (Restricted)**, **Tax Invoicing (Restricted)**. Also confirm the Delivery by Amazon API (Restricted Availability) is enabled for the app. | A missing restricted role means a three-stage review (business, security, technical) that takes weeks. |
| L2 | **Record the LWA client-secret rotation deadline** (notified 90 days ahead) and plan the rotation outside the window. | Until the cutover both systems share the secret, so a rotation updates both. |
| L3 | **Note the date of the current authorization** (Seller Central → Manage Your Apps). | Public apps are reauthorized every 365 days. The new authorization made in the window restarts the clock. |
| L4 | **AWS access:** an IAM principal that can create SQS queues, EventBridge Pipes, Connections, API destinations, CloudWatch alarms and a CloudFormation stack. Also choose the region. | The relay (step 3) is infrastructure only the owner deploys. |
| L5 | **The existing EventBridge rule(s) and their targets** for the product notifications (`aws events list-rules`, `list-targets-by-rule`). | W6 switches the old path off cleanly. |
| L6 | **The production domain for the new OAuth redirect URI** (ADR 0013 Phase 0 custom domain), registered as an additional redirect URI on the same app. | Public-app OAuth redirects only to registered URIs, and localhost is refused. |
| L7 | **Owner captures C1–C6** (§1.2), each before the step that needs it. | They settle what no document answers. |
| L8 | **The warehouse ZPL printer and print agent** confirmed for Amazon labels. | Step 15 sends the ZPL to the print agent as exact `text/plain`. |
| L9 | **Data Protection Policy review** (updated 2026-08-25): WAF for internet-facing endpoints, encryption at rest, MFA, PII-free logs, PII kept ≤ 30 days after delivery unless law requires it (NF-e data does). | The developer profile answers for these, and the receiver is internet-facing. |

### 2.1 Decisions taken by Lucas on 2026-10-14 (binding)

| # | Decision | Consequence in the plan |
|---|---|---|
| D1 | **Scope:** Amazon blocks the cutover, order side only. There is no dual run. | The PRE slice is §4.25. |
| D2 | **PRE-cutover:** order import, NF-e upload, Easy Ship/DBA pickup + ZPL label, stock sync, LWA conta setup, listing link — a single-SKU link and "Vincular" from an unbound order line (order items map to produtos through those links; listings created in Seller Central after the cutover stay linkable), and price sync (D9). *(Amended 2026-12-03, D18: no bulk listing import before the cutover; whether one is ever built is revisited after W11's rehearsal counts.)* | Steps 1–9b, 12–15, 20–22. |
| D3 | **POST-cutover:** publishing/editing (product-type schemas), product/listing notifications, returns/claims, everything else. | Steps 10, 11, 17, P1–P3. |
| D4 | **Order transport:** `ORDER_CHANGE` → SQS → **EventBridge Pipe → API destination (API_KEY Connection)** → receiver. A reconciliation poll exists only as a backstop. The legacy integration polled orders; that is replaced. | Steps 3–4; W2, W5. |
| D5 | **Receiver:** on `defineNotificationPipeline`. It acks fast and enqueues; it compares the header secret in constant time (unset ⇒ 503, mismatch ⇒ 401); it requires `ApplicationId` to be ours. The task always re-fetches `getOrder` and never maps the payload. | Step 3. |
| D6 | **Orders API v2026-01-01 only.** v0 is never built. | Steps 4–6. |
| D7 | **Fulfilment: Easy Ship/DBA only.** No self-ship, no FBA. An AFN order is flagged and never touches stock. | Steps 5, 12, 14, 15. |
| D8 | **Volume:** 1 conta, ≤ ~50 orders/day, **~20,000 SKUs** (variations counted; corrected by Lucas on 2026-10-14). The plan sizes every catalogue flow for all of them being listed on Amazon. **Feeds are used where the volume calls for them** (Lucas): bulk stock and bulk price go out as `JSON_LISTINGS_FEED`; sale-driven deltas and single-produto pushes stay per-SKU patches. **Amended for stock (Lucas, 2026-11-10):** a stock batch of at most 30 SKUs goes as per-SKU patches and 31 or more as a feed, sale-driven deltas included (the stock orchestrator call below); bulk price is step 13's to decide. *(Amended in step 13 (Lucas, 2026-11-23): price follows the same switch: at most 30 SKUs as per-SKU patches, 31 or more as the block feeds of an operator-started conta-wide price run; a manual push of more than 30 sendable SKUs is refused whole. See step 13's amendment.)* | Steps 9, 12, 12a, 13; §4.23. |
| D9 | **Price:** PRE-cutover and **manual only**. **The ERP sets `our_price`**; no Amazon repricer runs at the cutover. `minimum/maximum_seller_allowed_price` come from one pure function, `faixaDePrecoAmazon`. In v1 it reads today's price lists. When the promotional list is deprecated in favour of a price range, only that function changes. | Step 13. |
| D10 | **App:** reuse the existing app (Public, Draft). The new ERP gets its **own authorization** through the website OAuth flow (`version=beta`) with its own redirect URI. After the cutover, the legacy copy is neutralised by **rotating the client secret**, not by revoking the authorization, because OAuth revocation is per app and would revoke the new token too. | Step 2; W1, W5, W13. |
| D11 | **Mock only (the LI D17 analogue).** No live call from this repository's code before the cutover. Fixtures come from the models' `x-amzn-api-sandbox` examples plus sanitized owner captures. The first live calls happen in the window, behind valves and canaries. | Step 2b; §1.2; §5. |
| D12 | **Easy Ship is scheduled automatically, once, after Amazon accepts the NF-e; after that, printing only fetches the label link.** Nothing is re-sent and nothing is rescheduled: for a scheduled order the bulk call returns the existing schedule plus a fresh `printableDocumentsUrl` **[LATAM, retired] + [operator]**, which the server downloads inside the print request (the link lives ~3 minutes, so it is never stored). `freteInicial.estado` and Amazon's invoice status say whether the order is already scheduled, as in the legacy. Amended by Lucas on 2026-10-14. **Amended 2026-11-09 (Lucas, step 15):** whether the order is already scheduled is decided from the live `getOrder`, through step 7's fold, never from the stored `freteInicial.estado`. | Steps 14–15. |
| D13 | **The existing AWS forwarder for product notifications is replaced, not reused** (confirmed by Lucas on 2026-10-14). It is switched off with the legacy (W6). Listing notifications return after the cutover through the step-3 relay (P1). | Step 3; P1. |
| D14 | **Issues:** a tracker plus one issue per step, opened only after Lucas approves this written plan. Migration-window issues (§5) need a **separate** yes. | — |
| D15 | **Execution:** every step gets a Phase-3 step plan that Lucas approves before code is written; stacked draft PRs. | §4.25. |
| D16 | **All AWS-side code lives in this repository, in TypeScript, in a dedicated folder** (Lucas, 2026-10-14: nothing may again exist only in the AWS console, as the old forwarder did). The relay is an **AWS CDK v2 app in TypeScript** at `infra/amazon-relay/`: a workspace package that is typechecked, linted and tested (`aws-cdk-lib/assertions`) like any other. No account id, ARN, URL or secret value is in the code; they arrive as deploy-time context or from Secrets Manager. Agents never deploy it; the owner runs `cdk deploy` in the window (W2). | Step 3; W2. |
| D17 | **Order items vs sale state.** Amazon zeroes item values and quantities on a cancelled order **[operator]** (undocumented), and Lucas suspects a cancelled, refunded or returned order may also lose its items. Orders v2026 has no refund or return status, so reversal is read from the order data: `CANCELLED`, a line `cancellation` block, a refused/undeliverable/returning/returned/lost/damaged package, or a zeroed `SHIPPED` order. **Reversed ⇒ keep every stored line, quantity and value** (0 never overwrites a stored positive value, no line is deleted); only the estado, status, cancellation info and freight state change, and the reservation is released with the stored lines. **Approved but not yet shipped, with no reversal signal ⇒ the items must match Amazon exactly** (never ship more or fewer): any difference is a blocking divergence (`estado: error` + aviso), never applied silently. **Before approval ⇒ mirror Amazon.** The refund/return part of the reversal detection is an **interim inference**; P4 replaces it with explicit signals after the cutover. | Steps 5–7; §3; P4. |
| D18 | **⏸ Listings discussion gate.** The legacy listing flows have several known problems that Lucas will describe in person. Before the Phase-3 plan of **any listing step** is written, Lucas walks through those problems and we agree on the best way forward. That covers the pre-cutover link (steps 9 + 9b) and every listing part after the cutover (steps 10, 11, P1, the P3 import mode), plus the link-doc census W11. Everything this plan says about listings is a starting point, not a decision, until that discussion has happened. *(Held 2026-12-03: every recommended default was taken, with D2 amended; the outcomes are in steps 9–11, §4.23–§4.26 and W11.)* | Steps 9, 9b, 10, 11, P1, P3; W11; §7. |

**Orchestrator calls (vetoable, one line each):**
- **Stock:** a batch of at most 30 SKUs goes as `patchListingsItem` merges per SKU, 31 or more as one `JSON_LISTINGS_FEED` with a submission record (step 12a) (Lucas, 2026-11-10; was 1,500). A busy 5-minute delta tick (31–3,000 moved SKUs) sends its own delta feed; the daily reconcile's drift (forced, it is the "send all"; under `*`, the window's first push) goes as block feeds of at most 15,000 messages each.
- **`MissingPackageDimensions`:** an aviso only, and the operator fixes the dimensions in Seller Central. The label flow never writes to the catalog and never sends fabricated defaults.
- **NF-e upload:** only for `aprovada`, never for an EPEC-only authorization (`'p'`).
- **NF-e `detPag` for CreditCard/Pix:** carry the BR-only `acquirerId` (CNPJ), `cardBrand` and `authorizationCode`. Amazon added those fields for SEFAZ-compliant invoices.
- **Reservations:** PENDING orders reserve ERP stock and CANCELLED releases it. A first-seen CANCELLED order is skipped. A first-seen SHIPPED order is imported.
- **Link docs:** new `prodAmazon` docs get a deterministic id, the sha256 hex of `<contaId>|<sku>` (the separator lies outside the conta id grammar; 2026-12-03, D18); readers always query by fields.
- **Listing linking before the cutover** creates no produto and imports no photos, prices or stock.
- **Logger, valves, canary lists and the capture sanitizer:** copy LI step 2b's **design**. LI is built in a parallel session; extracting a shared module is a follow-up once both have merged.
- **`faixaDePrecoAmazon` v1:** `base` = the conta's normal list; `minimo` = the promotional list when > 0, else `base`; `maximo` = `base`.

---

## 3. Legacy (`.old`): what constrains the port, what to keep, what NOT to port

**Corpus that exists. It survives the cutover with its ids, so read tolerance is mandatory:**
- **`integracao/{contaId}` with `tipo = 8`.**
  - Generic integracao fields.
  - `modalidadeFreteImportacao`.
  - `cpf_cnpj` + `idCadIntTran`: the NF-e intermediador. `buildInfIntermed` throws without them when `indIntermed == '1'`.
  - `selling_partner_id`: the seller id (merchant token), written by the OAuth callback. It becomes the notification routing key, so it joins `serverOwnedFields`, with an index `integracao (tipo, selling_partner_id, ativo)`.
- **`integracao/{contaId}/tokenoaut/{autoId}`.** The legacy LWA token documents, including a **live refresh token**. They are neither modelled nor cascaded here, and W3 deletes them from the migrated copy.
- **`int_frete/{id}` with `tipo 'amz'`** (`INTEGRACAO_FRETE.amazon`). Back-ref field `contaAmazonContaFreteAmazonOuterRef = 'documents/integracao/<contaId>'`. Step 20 binds it; W12 adopts the migrated docs.
- **`produtos/{id}/prodAmazon/{docId}`** (typed today by `produtoAmazonLinkSchema`).
  - **Doc ids are mixed:** the ASIN, random 64-hex ids, and native 20-character ids.
    - ⇒ Readers query by `(contaAmazonOuterRef, sku)` through a collection-group index and never compute a doc id.
  - The stored `contaAmazonOuterRef` is `'documents/integracao/<contaId>'`.
  - The corpus may contain duplicate link docs, and child link docs carrying their parent's ASIN or SKU. W11 runs a census of both.
- **`produtos/{id}` denorms** written by legacy Amazon code: `marketplace[]`, `marketplaceIds[]` (bare ASINs), `integracoesComProduto[]` (bare contaId) and `statusProdutosMarketplace{'<contaId>_<ASIN>': {enviarEstoque, …}}`.
  - They are read tolerantly. `integracoesComProduto` is maintained by the step-9b trigger. *(Amended 2026-11-19: the step-12 and step-13 backends never read it; the web row providers (21-estoque, 21-preço) ride it after 9b.)*
  - `enviarEstoque === false` is honoured by step 12.
- **`grupoDeVariacoes/{id}.linksVariacoesAmazon[]`** stays untyped JSON (`z.array(z.json())`) until POST step 11, because publishing is POST. *(Amended 2026-12-03, D18: variation values are per produto and a family-level registration only pre-fills them, so this field is not read; it stays passthrough. Step 11 defines its own conta-scoped map.)*
- **Orders:** `pedidos/{digest}` + `pedidos/{digest}/pagamentos/{digest}` + `clientes/{id}/enderecos/{id}`.
  - Items are an embedded map keyed by produto id (or `'NONE'` when unmatched).
  - Item identity is `mktplaceId = OrderItemId`, with **no `ensureUniqueId`**. ⇒ Step 5 matches migrated items by `OrderItemId`.
  - `numero` = the Amazon order id. `integracaoPedidoOuterRef` = `'documents/integracao/<contaId>'`.

**The two deterministic ids.** Reproduce them byte for byte and pin them in `orderIds.test.ts`, with near-misses asserted unequal:

| Id | Preimage (UTF-8, sha256, lowercase hex) |
|---|---|
| pedido | `"<contaId>-<AmazonOrderId>"`: the **bare** conta doc id (no `documents/`, no `integracao/`, no channel prefix), one ASCII `-`, and the order id verbatim (`NNN-NNNNNNN-NNNNNNN`) |
| pagamento | **The same preimage, so the same digest as the pedido**, used as the doc id under `pedidos/{pedidoId}/pagamentos/` |

- Test vectors use the Orders model's sandbox order id `171-9876543-2109876` and a fixed conta id.
- Near-misses that must stay distinct:
  - `'integracao/<contaId>-<orderId>'` (the LI pagamento spelling);
  - `'/documents/integracao/<contaId>-<orderId>'` (the ML spelling);
  - `'amazon<contaId>-<orderId>'` (a channel-prefixed spelling).

**Corpus that does NOT exist:**
- no order mirror;
- no order cursor;
- no notification failure store;
- no webhook secret.

⇒ **Do not invent a mirror.** The question "which pedido owns Amazon order N of conta C" is answered by the deterministic id.

**What the shared seams replace:**
- The legacy token subcollection → the generic admin-only `integracao/{id}/credenciais` (step 2; W3).
- The legacy sliding-window poll → push + a durable backstop cursor (steps 3–4).
- Per-flow retries → `defineNotificationPipeline`.
- `produtos.marketplace[]` / `marketplaceIds` denorms → link-doc queries + the `integracoesComProduto` anchor.

**Business rules to re-derive.** Each carries its source class:
- **Estado by an enumerated status table**, monotonic, never regressing ERP-owned progress **[ERP rule]**:
  - `PENDING`/`PENDING_AVAILABILITY` → `aguardandoConfirmacaoDePagamento` (reserves);
  - `UNSHIPPED`/`PARTIALLY_SHIPPED`/`SHIPPED` → `pago`;
  - `CANCELLED` → `cancelado` (releases; after payment it is a refund);
  - `UNFULFILLABLE` (AFN only) → `error` + aviso;
  - anything else → `error` + aviso, never a default **[model]** (FulfillmentStatus enum).
- **MFN only** (`fulfillment.fulfilledBy = MERCHANT`). An AMAZON order is flagged and has no stock effect **[ERP rule, D7]**.
- **Item → produto** through the conta's link docs (`contaAmazonOuterRef` + `sellerSku`). Unmatched lines are kept and flagged for the step-9 link action **[ERP rule]**.
- **Cliente:** `cpf_cnpj` from `taxRegistrations[BUYER]`, the name from `buyer.buyerName` (never the recipient's name), the address from `recipient.deliveryAddress` + `extendedFields` (streetName, streetNumber, complement, neighborhood), and the IBGE code resolved at import **[model; ERP rule]**.
- **Dispatch deadline** = `fulfillment.shipByWindow.latestDateTime` **[model]**.
- **Easy Ship `packages[].packageStatus.detailedStatus` → `freteInicial.estado`** through an explicit transition table (step 7) **[model; ERP rule]**.
- **Payment form** from `paymentExecutions[].paymentMethod`:
  - Pix → 17, with the acquirer CNPJ + authorization code;
  - CreditCard → card group, with the acquirer CNPJ, `cardBrand` and authorization code;
  - Boleto → 15;
  - anything else → 99 with `xPag` = the raw method;
  - parcelas = 1 (not exposed).

  **[model; ERP rule]**
- **Stock** from the **conta's** depósito, integer, clamped at 0. Kit quantity = the min over limiting components of ⌊disponível/qtd⌋ **[ERP rule, ADR 0014]**. One quantity function serves publish, sweep and manual sends.
- **Price** scoped per conta. Parents skipped (non-buyable). Money via `roundReais`. The whole offer (our_price + min + max) compared before writing **[ERP rule, D9]**.
- **Items and values by sale state** **[operator + model, D17]**: on a reversed sale (cancelled, line cancellation, return/refusal package status, or a zeroed shipped order) the stored lines and values are kept; on an approved order not yet shipped the items must match Amazon exactly, and any difference blocks the pedido for a human; before approval Amazon is mirrored (step 5).
- **DBA detection** (legacy and LATAM rule) re-expressed for v2026: `programs[]` and `tax.taxInvoicing.invoiceStatus` **[model; LATAM, retired]**.

**Other legacy-code findings are kept in the operator's private notes; only the rules above are ported.**

---

## 4. Phase 2: the master plan

Every step gets a Phase-3 step plan that Lucas approves before code is written (D15). Each step carries the same bullets: **Gate · Trigger · Docs · Wire · Firestore (incl. Indexes + Rulesets + Env) · Seam · Rule 7 · Dry-run/valve · Verification · Timing · Does NOT**. **When** marks each step PRE or POST cutover.

### 4.i Template → Amazon step mapping

| Template step | Amazon step(s) | When | Note |
|---|---|---|---|
| 1 Scaffold + OAuth connect | 1a (caps) + 1 (package + app) + 2 (connect) | PRE | Website OAuth with `version=beta`. |
| 2 Context + credential store + cache | 2 + 2b | PRE | 2b = logger, valves, canary lists, read switch, capture sanitizer. |
| 3 Receiver + queue, or poller | 3 | PRE | The AWS relay as IaC plus the HTTPS receiver. |
| 4 Delivery backstop | 4 | PRE | `searchOrders` poll with a durable cursor. SQS retention + DLQ hold undelivered messages. |
| 5 Order → pedido | 5 | PRE | |
| 6 Payment | 6 | PRE | Inline, same task. |
| 7 Shipment → `freteInicial` | 7 | PRE | Pull (`rastreio: 'pull'`). |
| 8 Stuck-reservation release | dropped | — | Amazon cancels unpaid orders. `ORDER_CHANGE` + the backstop carry the change to step 5. |
| 9 Product import | 9 + 9b | PRE (link only) | "Create produto from listing" is P3. |
| 10 Categories / attributes | 10 | POST | Product Type Definitions. |
| 11 Publish / lifecycle | 11 | POST | |
| 12 Stock | 12 + 12a | PRE | Per-SKU patches for a batch of at most 30 SKUs; 12a = the `JSON_LISTINGS_FEED` submission record + result poll for 31 or more. |
| 13 Price | 13 | PRE (manual) | |
| 14 NF-e upload | 14 | PRE | Delivery by Amazon API. |
| 15 Labels | 15 | PRE | Easy Ship bulk: automatic scheduling; the ZPL is fetched on demand at print time, never stored. |
| 16 Chat | dropped | — | `perguntas`/`mensagensPosVenda: 'nao'`. |
| 17 Claims / returns | 17 → P4 | POST | Folded into P4 (refunds and returns done properly). `'desconhecido'` until C6. |
| 18 Tabela de medidas | dropped | — | `'nao'`. |
| 19 Kits virtuais | dropped | — | `'nao'`; quantity is ERP-computed in step 12. |
| 20 `int_frete` sync | 20 | PRE | `'amz'` back-ref binding + adoption. |
| 21 `apps/web` | 21 | PRE (piecewise) | |
| — | 22 | PRE | Deploy isolation, settle `reclamacoes`, flip `implementado`. |
| — | P1–P3 | POST | Listing notifications, automated secret rotation, extras. |

### 4.ii Conventions every step obeys

- **No generic `catch`** (rule 6). Narrow on in-repo classes (`AmazonAuthError`, `AmazonThrottleError`, `AmazonNotFoundError`, `ZodError`, …) and `throw err` otherwise.
- **Every optional Firestore field is `.nullable().default(null)`.**
- **Money via `roundReais`.** Responses are read via `lerRespostaJson`; numbers via `wireNumber`/`wireInt`. Money in v2026 is a decimal **string** (`Money.amount`).
- **Watermark units are written beside every field.** `lastMarketplaceUpdate` is µs; cursor and lease stamps are ms.
- **Task payloads, failure docs and logs carry ids only, no PII** (DPP; L9).
- **`paymentMethod`, `detailedStatus`, `programs[]` and `rejectedOrders[].error.code` are open strings.** Every mapping has an explicit fallback and an aviso, never a silent default.
- **Live end-to-end verification of any Amazon read or write happens first in the window** (D11). Every step's Verification says what is fixture-only.

### 4.iii Definition of done, per step

1. Tests, including a **near-miss** wherever two values are decided "the same": the deterministic ids, the link-doc key, and the price-offer comparison.
2. Every new query has its composite declared in `firestore.indexes.json` in the same PR.
3. Both rulesets regenerated (`gen:rules` **and** `gen:rules:e2e`) plus both snapshots refreshed whenever a `*Meta`, PERM, `serverOwnedFields` entry, validator whitelist, enum or collection changes.
4. New env vars appear in the root `.env.example` **and** `apps/amazon/apphosting.yaml` (and the functions env) in the step that introduces them.
5. The CI lane runs the new tests. `ci-amazon.yml` lands in step 3 with the first tasks-emulator test.
6. New `runTransaction` sites are classified in `firestore-transaction-inventory.test.js`. New HTTP clients with a `{ curto, longo }` timeout pair are registered in `http-client-timeout-ceiling.test.js`.
7. Anything that must run against production data or infrastructure is a §5 item, never a TODO.

### Step 0: Prerequisites (L1–L9). Human, not code

- **Outcome:**
  - roles confirmed (L1);
  - the rotation and reauthorization dates recorded (L2, L3);
  - AWS access (L4);
  - the old rule list (L5);
  - the redirect-URI domain known (L6);
  - captures scheduled (L7);
  - printer confirmed (L8);
  - DPP review started (L9).
- **No probe token** (D11): the new authorization is made in the window (W5).

### Step 1a: Caps row — PRE

- **Gate:** none (it is the gate). **Wire:** none. **Firestore:** none. **Rulesets:** none expected (the `gen:rules` diff is checked).
- **Change:** the §1 row; a whole-row assertion in `marketplace.test.ts`; `apps/web/lib/marketplace/{estoque,preco,anuncioStatus}/registry.test.ts` flip Amazon to `'canal-nao-implementado'`.
- **Verification:** `pnpm --filter @delfrance/schemas test` and the three registry suites.
- **Does NOT:** touch `FREIGHT_TIPO_CAPS` (step 15) or create an app.

### Step 1: `packages/integrations/amazon-sp-api` + `apps/amazon` scaffold — PRE

- **Gate:** `auth: 'oauth2'`, `pkce: 'nao'`.
- **Two stacked PRs:**
  - **PR a:** package + guard change + docs.
  - **PR b:** bare app scaffold + the rosters and counts a new Next app makes false.
- **Package** `@delfrance/integrations-amazon-sp-api`: fetch-only, with no Firestore, no `process.env` and no logging.
  - **`lwa.ts`:** the refresh-token exchange and the authorization-code exchange (`POST https://api.amazon.com/auth/o2/token`).
  - **`client.ts`:**
    - Host `https://sellingpartnerapi-na.amazon.com`; the BR marketplace id is a constant.
    - Headers `x-amz-access-token` and a mandatory `user-agent`. No SigV4 (not required since 2023-10-02, CL:sp-api-will-no-longer-require-aws-iam-or-aws-signature-version-4).
    - Redirects are never followed. One per-call deadline (`abrirPrazo`).
    - An `onChamada` observer hook.
  - **`errors.ts`:**
    - `AmazonAuthError` (invalid_grant / 401 / 403, the parking signal);
    - `AmazonThrottleError` (429, with `x-amzn-RateLimit-Limit` when present);
    - `AmazonNotFoundError`;
    - `AmazonHttpError` (status, `transitorio`; 5xx is transient);
    - `AmazonSchemaError`, `AmazonNetworkError`, `AmazonTimeoutError`.

    No error carries any part of the response body.
  - **`types.ts`:** wire schemas written from the models with `.passthrough()`, deferred to their first consumer step.
- **App** `apps/amazon` (`@delfrance/amazon-app`, Next pinned exactly as the catalog requires, API-only, `:3011`):
  - `app/api/health`, `apphosting.yaml` (`minInstances: 0`), `CLAUDE.md`.
  - PR b fixes what a new Next app makes false:
    - `KNOWN_APPHOSTING_APPS`/`KNOWN_NEXT_APPS`;
    - the ports and pin counts in root `CLAUDE.md`;
    - `SERVER_PATHS` in `no-ambient-timezone`;
    - the `next` pin guard (`apphosting-next-pinned.test.js`).
- **Guard change (PR a):** `packages/config-eslint/rules/removed-plugin-contracts.test.js` moves `amazon-sp-api` from the must-be-absent list to the shape list (no `MarketplaceChannel` declared, re-exported or registered). The prose saying three scaffolds "stay deleted" becomes two: root `CLAUDE.md`, ADR 0015, the integration-authoring guide and `packages/integrations/README.md`.
- **Firestore:** none. **Env:** none yet. **Seam:** `@delfrance/core/wire` (`lerRespostaJson`, `abrirPrazo`, `wireInt`/`wireNumber`).
- **Verification:**
  - package unit tests with a mocked `fetch` against fixtures built from the models' `x-amzn-api-sandbox` examples;
  - LWA happy path, `invalid_grant`, and 429 with and without the header;
  - redirect not followed;
  - no error carries the token.
- **Does NOT:** handle the OAuth route, the credential store, any write method, or retries (all later steps).

### Step 2: Conta context + OAuth connect + LWA token store + parking + avisos — PRE

- **Gate:** always. **Trigger:** HTTP routes + a daily `onSchedule` (the trigger ships with step 3's functions codebase). **Docs:** D:website-authorization-workflow, D:rotating-your-apps-lwa-credentials, D:authorize-public-applications.
- **Connect (website OAuth, Public app in Draft):**
  1. `POST /api/marketplace/amazon/conta/[id]/oauth/start` (`PERM.integracao.write`) mints a signed single-use state through the shared `oauth-state` seam, persists it, and returns `https://sellercentral.amazon.com.br/apps/authorize/consent?application_id=…&state=…&version=beta`.
  2. The public callback `/api/oauth/amazon/callback` receives `state`, `selling_partner_id` and `spapi_oauth_code` (valid 5 minutes). It verifies and redeems the state in a transaction, exchanges the code, persists the refresh token, and writes `selling_partner_id` on the conta.
  3. **Wrong-seller guard:** if the conta already carries a different `selling_partner_id` (a migrated conta), refuse and raise an aviso.
- **Credential store:** the generic admin-only `integracao/{id}/credenciais` (`credenciaisIntegracaoSchema`, OAuth-shaped, already naming Amazon as a consumer). The authorization date (for the 365-day reminder) and the parking state ride as typed extensions; the step plan fixes their shape.
- **Context:** `loadAmazonContext(db, integracaoId, deps)` through `createCachedDocReader` (15-minute TTL; an inactive conta is never served from cache). The **credential read is uncached**.
  - The access token is refreshed when it is within 60 s of expiry. The LWA refresh token does **not** rotate, so concurrent refreshes are harmless (rule 7 tier 0).
- **Parking:** an `AmazonAuthError` from the current credential marks `reconexaoPendente` and raises `amazonReconexaoPendente` (crítico). It is a tier-1 precondition write keyed on a versioned credential ref (the LI step-2 design).
  - Intake for a parked or unconnected conta takes the **deferred** lane (#808): an outage of human scale must not burn retries.
- **Avisos (daily sweep):**
  - `amazonReautorizacaoExpirando` 30 days before the 365-day mark;
  - `amazonSegredoLwaExpirando` before the 180-day rotation deadline, with the date recorded at each rotation;
  - the reconexão aviso above.
- **Read switch** `AMAZON_CHAMADAS`: only the exact `on` lets this code call Amazon at all; otherwise the routes answer 503 with zero fetches. It stays unset until W5.
- **Firestore:**
  - `integracao/{id}/credenciais` (admin-only);
  - `integracao/{id}/oauthState` (cascaded);
  - `selling_partner_id` joins `integracaoMeta.serverOwnedFields` ⇒ **both rulesets + snapshots regenerate**;
  - new index `integracao (tipo ASC, selling_partner_id ASC, ativo ASC)`;
  - `TIPO_AVISO`/`CANAL_AVISO` gain the Amazon entries.
- **Env:** `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET` (secret), `AMAZON_APPLICATION_ID`, `AMAZON_OAUTH_REDIRECT_URI`, `AMAZON_OAUTH_STATE_SECRET` (secret), `AMAZON_CHAMADAS`, `ALLOWED_ADMIN_ORIGINS`.
- **Verification:**
  - state replay refused;
  - wrong seller refused;
  - a 401 from a stale credential ref parks nothing, while one from the current ref parks;
  - the sweep warns at 29 days and stays silent at 31.

  All offline, against a fake.
- **Does NOT:** make any live call before W5; store the token on the `integracao` doc; cache the credential.

### Step 2b: Logger + valves + canary lists + capture sanitizer — PRE

- **Logger:** one JSON line per Amazon call with operation, status, attempt, `x-amzn-RateLimit-Limit`, latency, correlation ids and a body excerpt under **allow-list redaction** that fails closed.
  - Order bodies keep only structural keys (ids, statuses, quantities, money, dates, SKUs/ASINs).
  - Buyer name, address, CPF/CNPJ, phone, e-mail and gift messages are always redacted; a regex layer runs over everything that survives.
  - The `x-amz-access-token` header and every LWA body are never logged.
- **Valves:** `AMAZON_MODO_ESTOQUE`, `_PRECO`, `_NFE`, `_AGENDAMENTO`, each `off | dry-run | on`. **Only the exact `on` writes**; anything else is off.
- **Canary lists** `AMAZON_CANARIO_<FLUXO>`: unset ⇒ no target; exactly `*` ⇒ every target; otherwise `<contaId>:<sku>` (stock, price) or `<contaId>:<orderId>` (NF-e, agendamento).
- **Capture sanitizer** `scripts/sanitizar.ts`:
  - It turns owner captures (raw JSON + a `METHOD URL STATUS` sidecar, kept outside every git checkout) into committed fixtures under `lib/amazon/fixtures/__wire__/`.
  - It fakes every PII value, refuses on any finding, and never opens a label file's content.
- **Firestore:** none. **Env:** the valves and canary lists, as blank lines.
- **Verification:** a redaction snapshot over the models' BR sandbox order (address, CPF/CNPJ, payment acquirer); valve and canary parsing tables.
- **Does NOT:** send any write or make any call.

### Step 3: AWS relay (IaC) + receiver + pipeline + queues + CI lane — PRE

- **Gate:** `notificacoes: 'push'`, `assinaWebhook: 'sim'`. **Trigger:** HTTP → Cloud Task. **Docs:** D:set-up-notifications-with-amazon-sqs; docs.aws eb-pipes-sqs, eb-api-destinations, eb-target-connection-auth.
- **AWS relay as TypeScript code (D16):** an AWS CDK v2 app at `infra/amazon-relay/` (`@delfrance/infra-amazon-relay`, a pnpm workspace member: `bin/relay.ts`, `lib/relayStack.ts`, `cdk.json`). No account id, ARN, URL or secret value in the source; the receiver URL arrives as CDK context and the relay key from an existing Secrets Manager secret. It defines:
  - **SQS standard queue** (14-day retention, a resource policy allowing SP-API's `437568002678` to `SendMessage`/`GetQueueAttributes`) + its **DLQ** (generous `maxReceiveCount`);
  - **EventBridge Connection** (`API_KEY` auth: a header we name, its value from Secrets Manager) + **API destination** (the receiver URL, an invocation rate limit);
  - **EventBridge Pipe** (`CfnPipe`): source = the queue, target = the API destination, the input template forwarding the SQS body unchanged, logging at ERROR;
  - **CloudWatch alarms** on DLQ depth and on the pipe state (a Pipe auto-disables on sustained 4xx).

  Tests synthesise the stack and assert it with `aws-cdk-lib/assertions` (`Template.fromStack`): the queue policy principal, retention, the DLQ wiring, the Connection auth type, the Pipe source and target, the alarms, and that no literal account id appears. The package's `test`, `typecheck` and `lint` run in `ci.yml` like every workspace; `cdk synth` needs no AWS credentials. **Deployed only by the owner** (`cdk deploy`, W2). Retargeting after a domain change is a context change plus a redeploy.
  - ⚠️ Adding `aws-cdk-lib` is a new heavy devDependency for one workspace; the step plan checks the lockfile impact and keeps it out of every runtime bundle.
- **Receiver** `apps/amazon/app/api/webhooks/amazon/route.ts`:
  1. Secret unset ⇒ 503; header missing or wrong ⇒ 401 (constant-time, equal-length buffers).
  2. Bounded body. Parse only the routing fields, and ⚠️ **the two envelopes are cased differently** **[model]**:
     - `ORDER_CHANGE` is PascalCase: `NotificationType`, `NotificationMetadata.{NotificationId, ApplicationId, SubscriptionId, PublishTime}`, `Payload.OrderChangeNotification.{SellerId, AmazonOrderId, OrderChangeType}` (`schemas/notifications/OrderChangeNotification.json`);
     - `FEED_PROCESSING_FINISHED` (step 12a; same SQS queue) is camelCase: `notificationType`, `notificationMetadata.{notificationId, applicationId, …}`, `payload.feedProcessingFinishedNotification.{sellerId, feedId, feedType, processingStatus, resultFeedDocumentId}` (`schemas/notifications/FeedProcessingFinishedNotification.json`).

     The parser is one function per envelope, chosen by which type key is present; a test pins both casings.
  3. `ApplicationId` ≠ ours, an unknown type, or a malformed body ⇒ **200 + drop with a log line**, never a 4xx (pipe auto-disable).
  4. Enqueue `{sellerId, amazonOrderId, notificationId, publishTimeMs, origem: 'push'}` and answer 200 within the **5-second** API-destination timeout.
  5. If the enqueue fails ⇒ `persistNotificationFailure` ⇒ still 200.
- **Pipeline:**
  - `notificacoesAmazon` is failures-only (`notificationResilienceFields()`). `docIdOf = NotificationId`; synthetic backstop entries use `poll:<contaId>:<orderId>:<lastUpdatedUs>`. Dedup key = `<contaId>:<orderId>`.
  - The task resolves the conta by `selling_partner_id` (none or parked ⇒ **defer**), then hands off to step 5.
  - Dispositions:
    - throttle, 5xx or network ⇒ throw;
    - 404 ⇒ park;
    - AFN ⇒ resolve + flag.
- **Nested functions codebase** `apps/amazon/functions`: `processAmazonNotification`, `reprocessAmazonNotifications` (every 30 min) and the step-2 daily sweep. `tasksInvoker.ts` copied verbatim; the queue export name equals the queue constant. Plus `firebase.amazon.tasks.json` (tasks emulator; ports from the inventory, proposed 8086/5005/9502) and `firebase.amazon.deploy.json`.
- **CI lane:**
  - `ci-amazon.yml` with the `changes`/`gate` pattern;
  - `CI gate (amazon)` registered in `ci-lane-gates.test.js` and `main-red-alert.yml`;
  - the lane and pinnable-check counts and the rule-4 emulator carve-out updated in root `CLAUDE.md`.
- **Firestore:** `notificacoesAmazon`; index `(status ASC, processedAt ASC)`; both rulesets regenerated (a new bare collection).
- **Env:** `AMAZON_RELAY_SECRET` (secret; plus the optional `AMAZON_RELAY_PREVIOUS_SECRET` during a rotation), `AMAZON_APPLICATION_ID`, `AMAZON_TASKS_DISABLED`, `AMAZON_TASKS_REGION`. *(Amended in step 3, PR 3-c: renamed from `AMAZON_RELAY_KEY` so the `_SECRET` suffix puts it in `.env.secrets.example`; step-3 plan §3 decision 13.)*
- **Rule 7:** the receiver writes nothing on the happy path; idempotency is the importer's (deterministic ids).
- **Verification:**
  - a 503/401/200 table;
  - foreign `ApplicationId` ⇒ 200 + drop;
  - a malformed body ⇒ 200 + drop;
  - a duplicate `NotificationId` is harmless;
  - the tasks-emulator round trip (receiver → queue → task → fake import).

  The SQS envelope comes from capture C4 or Amazon's documented sample.
- **Does NOT:** subscribe anything (W5); handle listing notifications (P1); trust the payload beyond routing.

### Step 4: Backstop poll — PRE

- **Trigger:** `onSchedule` every 15 minutes → synthetic notifications onto the step-3 queue. **Docs:** M:orders_2026-01-01.json `searchOrders`; D:orders-api-rate-limits.
- **Wire:** `searchOrders(lastUpdatedAfter = cursor − 10 min, marketplaceIds = [A2Q3Y263D00KWC], maxResultsPerPage = 100)`, paged by `paginationToken`.
  - The token expires after 24 h and every other parameter must stay identical between pages.
  - `lastUpdatedBefore` is omitted; Amazon requires a 2-minute gap from now.
  - Rate 0.0056 rps / burst 20 ⇒ 96 calls/day, well inside the bucket.
- **Cursor** `pollPedidosAmazon/{contaId}` (bare constant, outside `ALL_DOMAINS`): `cursorMs` (ms, per §4.ii's cursor units: Amazon's own `lastUpdatedTime` of a fully drained window, capped at the drain's start − 5 min), `pendente` (a stopped drain to resume), `vistos` (orderId → µs, the overlap's dedup), `emExecucaoAteMs` (lease), `ultimaVarreduraEmMs`, `ultimoErro`, `falhasSeguidas`. It advances only after every row is enqueued. *(Amended at step 4 implementation: the ISO `cursor` became `cursorMs`; step-3/4 plan §3 decision 20.)*
- **Rule 7:** single-flight lease plus an advance-only cursor, both tier 1 (`update(…, {lastUpdateTime})`, the Admin SDK precondition; not the order field `lastUpdatedTime`).
- **Bootstrap:** no cursor ⇒ `now − AMAZON_POLL_LOOKBACK_H`. The window sets it (W7).
- **Firestore:** the cursor doc (bare and Meta-less, so no ruleset change: both `gen:rules` checks stay up to date). **Env:** `AMAZON_POLL_LOOKBACK_H` (functions only).
- **Verification:** fixture-driven sweep tests: empty page; several pages; truncated window ⇒ cursor unchanged; a stale run never moves the cursor back; a held lease exits.
- **Does NOT:** map anything (the task re-fetches); replace push.

### Step 5: Order → pedido import — PRE

- **Gate:** `importarPedido`, `dadosFiscaisSeparados: 'sim'`, `consolidaPacote: 'nao'`. **Trigger:** Cloud Task (push or poll). **Docs:** M:orders_2026-01-01.json; D:access-orders-pii; D:get-tax-information; D:orders-api-migration-guide.
- **Wire:** `getOrder(orderId, includedData = BUYER, RECIPIENT, TAX, PAYMENT, PROCEEDS, FULFILLMENT, PACKAGES, CANCELLATION)`. Items are always inline. No RDT.
- **Ids:** the §3 digests. A migrated pedido is found by id; its items match by `OrderItemId`.
- **Mapping:**
  - The §3 estado table, monotonic: never overwrites ERP-owned progress or fields the operator owns.
  - `pedido.marketplace {tipo: 'amazon', status: <fulfillmentStatus verbatim>, statusEm}`; `MARKETPLACE_PEDIDO_TIPO` gains `amazon`. On an update, a status the code does not know (a token outside the v2026 enum such as `INVOICE_UNCONFIRMED`, blank, `null`, or no `fulfillment`) never replaces a stored known one: the last known status stays, because D17's approval lock and the resurrection rule read it (PR 5-f).
  - Items through link docs; unmatched lines flagged.
  - Money from `proceeds.breakdowns` (ITEM, SHIPPING, DISCOUNT, TAX), with tax inclusion settled by capture C1.
  - `freteInicial` seeded with `seedFreteInicial`: `externalOptionIntegracao = INTEGRACAO_FRETE.amazon`, `integracaoFreteOuterRef` = the conta's `'amz'` int_frete (step 20), `prazoDespacho = shipByWindow.latestDateTime` (µs), `modalidade` from the conta.
- **Order items vs sale state (D17) — `reconciliarItens(armazenado, recebido)`, a pure function.** Which rule applies depends on whether the sale was **reversed**, decided from the incoming order:
  - **Reversal signals** **[model]**. Orders v2026 has **no refund or return status** (a refunded or returned order stays `SHIPPED`; refunds live in the Finances API), so the guard keys on what the order data does carry:
    - `fulfillment.fulfillmentStatus = CANCELLED`;
    - a line with a `cancellation` block (`cancellationRequest` or `cancellationExecution`);
    - a package whose `packageStatus.detailedStatus` is `REJECTED_BY_BUYER`, `UNDELIVERABLE`, `RETURNING_TO_SELLER`, `RETURNED_TO_SELLER`, `LOST` or `DAMAGED`;
    - an order already `SHIPPED` (or a pedido already invoiced) whose lines or money arrive zeroed, emptied or short: that is how a refund or return would show up, and nothing left to ship can be protected by blocking it. **Interim:** P4 replaces this inference with explicit refund and return signals after the cutover.
  - **Reversed ⇒ keep everything stored.** On a cancelled order Amazon sends item values **and quantities** as 0 **[operator]**, may drop the items (suspected), and refunds or returns may do the same (suspected by Lucas). Copied blindly, a 0 quantity breaks the reservation release, and 0 money breaks the line totals, the pagamento and the return NF-e built from the pedido. So:
    - every stored line is kept (matched by `OrderItemId`; migrated lines through `mktplaceId`), even when `orderItems` is empty, absent or short;
    - a 0 or absent quantity or money value never overwrites a stored value > 0; each group is kept as a unit (a line: quantity + unit price + discount + tax; the order: freight + total; a pagamento: `valor`);
    - what changes: the estado (`cancelado`, refund after payment), `pedido.marketplace.status`, the cancellation info and the freight state (step 7). The reservation, if any, is released with the **stored** lines and quantities. A zeroed `SHIPPED` order with no explicit signal also raises an aviso ("possível reembolso ou devolução") so someone checks the return flow.
  - **Approved but not yet shipped (UNSHIPPED / PARTIALLY_SHIPPED), no reversal signal ⇒ the items must match Amazon exactly: never ship more or fewer.** If the incoming item set or any line differs from the stored pedido (a line added, removed or zeroed, or a quantity or price changed), the import does **not** apply it silently. It is a **blocking divergence**: persist `estado: error` with the diff and raise an aviso, then stop, so the order is neither picked, invoiced nor shipped until a human checks (the ML `orderShipmentConference` pattern: persist the error, never just throw).
  - **Before approval (PENDING / PENDING_AVAILABILITY) ⇒ Amazon's list is mirrored as it arrives** (lines added, updated and removed); nothing has been picked or invoiced yet.
  - **First import** (nothing stored): what arrives is written. A non-reversed order with a 0 quantity or price raises an aviso, because it cannot be invoiced. A first-seen CANCELLED order is skipped anyway.
  - ⚠️ **The wire schema must tolerate a missing or empty `orderItems`.** The v2026 model lists it as required on `Order`. A strict parser would turn an item-less cancelled order into a `ZodError`: the notification would be parked and the cancellation never recorded. The schema accepts absent or `[]`; the rules above decide what happens.
  - **Observability:** the task's log line carries `detail: 'itens-preservados-reversao'` or `'divergencia-itens-aprovado'` plus the counts.
  - **Rule 7:** decided from the pedido read inside the step-5 transaction (`tx.get`), together with the watermark, never from a read taken before it.
- **Cliente:**
  - `findOrCreateCliente` with `cpf_cnpj` from `taxRegistrations[BUYER]`, the buyer name, and the address from `recipient.deliveryAddress` + `extendedFields`, with the IBGE code resolved at import.
  - A PENDING order (name and address still gated) creates the pedido **without** a cliente. The PENDING→UNSHIPPED `ORDER_CHANGE` re-fetches and completes it.
  - The MARKETPLACE tax registration, while visible, is compared with the conta's intermediador `cpf_cnpj`; a mismatch raises an aviso.
- **AFN:** flagged, no stock effect, aviso (D7).
- **Rule 7:** tier-2 watermark. `lastMarketplaceUpdate` (µs, from `lastUpdatedTime`) is re-read inside the transaction; anything not fresher is dropped; the winning write always advances it. Class B in the transaction inventory, with that named guard.
- **Firestore:** `pedidos` (+ items), `clientes/{id}/enderecos`, the history subcollections written by the existing triggers. No new index expected (ids are deterministic). Rulesets: the `MARKETPLACE_PEDIDO_TIPO` enum may reach the generator; checked by the diff.
- **Verification:**
  - `orderIds.test.ts` (vectors + near-misses);
  - an estado table test that enumerates every `FulfillmentStatus`;
  - the D17 item rules, one table over (sale state × incoming change), with near-misses:
    - **reversed** (CANCELLED / line `cancellation` block / return-type package status / zeroed `SHIPPED`): stored quantity 2 + incoming 0 ⇒ 2 kept with its price; stored price 10.00 + incoming 0 or absent ⇒ 10.00 kept; `orderItems` empty, absent or missing one of two lines ⇒ every stored line kept, no `ZodError`; estado and status still updated; reservation released with the stored lines;
    - **approved, not shipped, no reversal signal**: a line removed, added or zeroed, or a quantity 2 → 1 ⇒ `estado: error` + aviso with the diff, nothing silently applied; an identical item set ⇒ no divergence;
    - **near-misses across the boundary**: the same zeroed line on a CANCELLED order ⇒ kept, on an UNSHIPPED order with no signal ⇒ divergence; a `SHIPPED` order with unchanged values ⇒ no aviso; stored 10.00 + incoming 0.01 on UNSHIPPED ⇒ divergence (a change, not a zero);
    - **before approval**: PENDING items mirrored, including a removed line;
  - the models' BR sandbox orders (B2B `searchOrders` case + `getOrder 171-9876543-2109876`) as fixtures;
  - a migrated-pedido fixture with legacy item keys;
  - PENDING without PII ⇒ no cliente.

  Captures C1 settle §1.2 items 1–4b before merge.
- **Does NOT:** keep an order mirror; map the notification body; create produtos.
- **Amendment (2026-10-27, steps 5–7 built: PRs 5-a … 5-e, 6, 7):**
  - **Rule 7 is a precondition batch, not a transaction.** The pedido and its pagamento land in ONE `WriteBatch`, each write under its own precondition: `create`, or `update(…, { lastUpdateTime })` on the snapshot the decision was derived from. A lost precondition writes nothing and re-derives everything from a fresh read (at most three attempts, then a retryable error). The watermark (`lastMarketplaceUpdate`, µs from `lastUpdatedTime`) is compared on that same snapshot: a strictly OLDER incoming stamp is dropped on a pedido this importer wrote, and an EQUAL stamp re-derives (an unchanged redelivery yields an empty patch and writes nothing; a package-only change that did not move the clock still lands). It is the same tier-2 guarantee with the optimistic check made explicit; no transaction is opened in `apps/amazon`, so the transaction inventory gains no row and the "class B" line above no longer applies. A pedido this importer never wrote is never treated as newer than the incoming read on its stored stamp alone; the estado and freight ladders still refuse any regression.
  - **The index is declared here, not in step 9:** `prodAmazon (contaAmazonOuterRef ASC, sku ASC)`, COLLECTION_GROUP, READY before `functions:amazon` (W9). This supersedes "No new index expected".
  - **Cliente and endereço:** the IBGE code is NOT resolved or stored at import (the NF-e path resolves it for every channel). The document comes from the `BUYER` tax registration, decided by its digits (11 ⇒ CPF, 14 ⇒ CNPJ, check digits verified), never by its type label; never from the recipient, the phone or the e-mail. The address prefers `extendedFields`, and `addressLine2` is never used as the number or appended to the complement. The `MARKETPLACE` registration check is root-aware (an 8-digit root or 14 digits; absent is never a mismatch) and a mismatch raises a per-conta aviso. A real PENDING read (2026-11-03) carries it as 14 bare digits, so the full-equality arm is the one in use.
  - **`pedido.marketplace`** also carries `invoiceStatus`, `fulfilledBy` and `programs`, verbatim (step 15 decides on the live `getOrder`'s `invoiceStatus`, never this copy). `cancelReason` is never stored (free text a buyer may type).
  - **AFN and unknown logistics:** on CREATE, an order fulfilled by Amazon, or one whose `fulfilledBy` is absent or unknown, is created at estado `error` (no stock effect). On UPDATE a logistics signal never flips a stored estado that has a stock effect: `error` only from a pre-approval estado, otherwise the estado is kept. An Amazon-fulfilled order files a pedido incidente; an unknown `fulfilledBy` raises an aviso. This replaces "AFN: flagged, no stock effect, aviso". Tests pin the lifecycle of a PENDING order created without `fulfilledBy`, the provisional default capture C1 validates (PR 5-f): it is created at `error`, so nothing is reserved while it waits for payment; the first read with an approved status is the approval moment for the lines even when it still lacks `fulfilledBy` (the lines are mirrored there and locked after it); an approved `MERCHANT` read moves it to `pago`, creates the pagamento and resolves the aviso, and while every read lacks `fulfilledBy` it stays at `error` with the aviso open. Settled 2026-11-03: a real PENDING read carries `fulfilledBy: MERCHANT`, so it is created through the status table (`aguardandoConfirmacaoDePagamento`, reserving) and the create arm stays; the default above is only the defensive path for a read without the field.
  - **Items → produto through the conta's link docs only** (the conta's `prodAmazon` docs by exact `sku`; a read that reaches its limit, or two owners, is ambiguous and binds nothing). No SKU match and no ASIN match (decided 2026-12-03, D18): an unlinked line stays unbound with an incidente and no stock effect. It is bound by the next import of the order whose D17 row rewrites the lines, once a link doc exists — when Amazon re-sends the order, or when a person clicks "Vincular" (step 9), which links the SKU and re-imports that order once unless an operator has edited it.
  - **Money:** the per-line price is `orderItems[].product.price.unitPrice`; the order discount goes to `descontoTotal` (the line discount stays 0); the freight money is SHIPPING minus its discount, `null` when absent (never 0); the pedido total is derived by the shared `derivePedidoFreteTotals`. This replaces "Money from `proceeds.breakdowns`" for the line price (the breakdowns still give the discount and the freight). Two proceeds shapes are never guessed into a split (PR 5-f), because the payment cross-check proves only the total and cannot see either: a DISCOUNT whose shipping part is not stated, on a line that also charges SHIPPING (no `SHIPPING` detail, and no documented non-shipping details adding up to the whole discount: the whole discount goes to the goods and the freight stays gross, so under FOB the note's total is understated with every total agreeing), and a TAX breakdown that is not exactly 0, counted on the lines and on the order level only when no line counts, since that level aggregates the lines (Amazon shows the tax apart, so its other amounts may be tax-exclusive while the line price is read as tax-inclusive). A read Amazon approved that carries either files a pedido incidente asking a person to check the NF-e's values before emission, plus one countable log line per read; the money itself is unchanged and the incidente does not block emission. Capture C1 (CP4) settles whether either shape occurs in BR.
  - **D17, as built:**
    - "or a pedido already invoiced" is NOT read: the pedido does not record an accepted NF-e, the `SHIPPED` and package signals cover a shipped order, and an invoiced, unshipped order that arrives zeroed without a cancellation signal takes the blocking arm, the conservative one;
    - the "approved" lock is decided from the STORED pedido: the read that first sees approval mirrors Amazon, and the lock starts with the next one;
    - an executed line cancellation on an order Amazon still has to ship BLOCKS (estado at our `[amazon]` error unless the goods are out or the freight removes stock, see below; a crítico aviso; one countable log event), at the approval moment too; before approval the line is mirrored with its stored positive values protected;
    - a cancellation REQUEST alone only protects stored values, then branches on the pedido's print stamp: not printed ⇒ an aviso; printed ⇒ estado `cancelado` and a crítico aviso to accept the cancellation in Seller Central. A pedido cancelled on the ERP side is never reopened by an import (an aviso while Amazon still has it to ship);
    - a FIRST-SEEN order that is already reversed (CANCELLED, a returned, refused or lost package, an executed line cancellation after shipment, a zeroed or emptied `SHIPPED`) is NOT imported at all, after the bounded wait of step 8 below; it is never created at `pago`;
    - the order money (`descontoTotal`, the freight money and the derived total) is ONE group, kept or written as a unit;
    - the CANCELLED estado comes from one predicate over the stored pedido, its stored pagamento and the freight: goods already out ⇒ the estado is kept (an incidente); a stored approved or refunded pagamento ⇒ `estornadoIntegralmente`; no pagamento, or one an operator moved off Amazon's ladder ⇒ `cancelado` (the latter with an incidente);
    - a divergence over an estado the operator owns (`finalizado`, …) keeps it and only raises the aviso; lines an operator edited (`hasUserInteraction`) are never compared;
    - a block never puts goods that left back on sale (PR 5-f): while the goods are out, or while the freight estado the pedido holds once the import lands is one that removes stock (packed, pickup scheduled, or later), the estado stays where the table puts it (`pago`) instead of our `[amazon]` error, and the crítico aviso and the log event are the block's signal. The lines stay locked all the same (the pedido is approved, and the block is re-derived on every read), and no pagamento is written. The stock sync reads only the freight estado beside the pedido's, so with the goods out and the freight still outside the removal set, `pago` HOLDS the reservation of units already gone instead of releasing it: a deliberate exception to "a divergence error releases the reservation". A pedido already held at our block error leaves it for `pago` as soon as that holds, on a read whose status or logistics is unknown too, or a `PENDING` one (never a `CANCELLED` one: its own rule decides). With the goods in and no removal, our error still releases the reservation, so other channels can sell those units while a person fixes the order;
    - the block's lock survives a known pre-approval status (PR 5-f): our block error counts as approved whatever status a later read stores, and an approved pedido held at our error never moves back to `aguardandoConfirmacaoDePagamento`, so a `PENDING` read after a block (which Amazon does not document) keeps the error, and the next approved read compares instead of mirroring;
    - the block's crítico aviso resolves only on an import that judges the lines and finds them agreeing (written or mirrored as they arrive, or compared equal, a shipped order included), or finds them edited by an operator (PR 5-f). An import that moves the estado without judging the lines (a shipped order that still shows the line cancellation, a regression, an unknown status, a cancellation) leaves it open, even when it takes the pedido from our error to `pago`.
  - **Avisos and incidentes:** two aviso tipos, each with a `motivo` enum holding only motivos a later transition resolves: `amazonPedidoPrecisaAtencao` (per pedido: `divergencia-itens`, `logistica-desconhecida`, `aceitar-cancelamento`, `cancelado-so-no-erp`, `status-desconhecido`, `cancelamento-solicitado`, `pacote-status-desconhecido`, `coleta-cancelada`) and `amazonContaPrecisaAtencao` (per conta: `conta-sem-operacao`, `intermediador-divergente`). The informational motivos are pedido INCIDENTES, created once at a deterministic id: `logistica-amazon`, `valor-zerado`, `possivel-reembolso`, `cancelado-apos-envio`, `forma-pagamento-desconhecida`, `pagamento-divergente`, `pagamento-dividido`, and (PR 5-f) `desconto-nao-detalhado` and `imposto-destacado`. So D17's "raises an aviso" for a zeroed `SHIPPED` order is the `possivel-reembolso` incidente, and a first import's zero quantity or price is the `valor-zerado` incidente.
  - **Observability:** the two `detail` values above are carried verbatim in the dispatch line's `itens` campo, beside `linhasPreservadas`, `linhasDivergentes` and `linhasSemProduto`; a dispatch that BLOCKED an order logs at WARNING.
  - **Wiring:** the importer seam is filled by the step's last PR (5-e), in a table only the functions codebase imports. The backstop poll's importer gate is therefore permanently open, and the read switch `AMAZON_CHAMADAS` is the only gate left until W5.
  - **Captures C1 (supersedes "Captures C1 settle §1.2 items 1–4b before merge"):** by the owner's decision of 2026-10-27 the stack merges WITHOUT the captures. Every rule that depends on them ships with a provisional, capture-dependent default (taken on the fail-safe side where a wrong guess would be dangerous), each with a named test to flip if the evidence disagrees. Validating those defaults against real responses (a read-only call the owner makes, never repository code, D11) is deferred and tracked on the tracker #1923, before the window.
  - **Capture C1b (2026-11-03):** two more `getOrder` reads, kept apart from capture C1's: one order still PENDING when read, and the delivered re-read of C1's in-transit order (`capturasC1b.test.ts`). Where this plan says "capture C1", it means the 2026-10-28 reads only.

### Step 6: Payment → pagamento — PRE (same task as step 5)

- **Wire:** `payment.paymentExecutions[]` (PAYMENT). **Id:** the same digest as the pedido.
- **Mapping:** the §3 payment-form table; `valor` = the sum of the executions (reconciled against `proceeds.grandTotal`, which the model calls the seller's proceeds; on every capture-C1 read it equals the executions' sum, no fee deducted); approved from UNSHIPPED; cancelled → the cancel/refund status. D17 applies: on a reversed sale (cancellation, return, refund) a zeroed payment amount changes the status but keeps the stored `valor`; on an approved order not yet shipped a changed amount is part of the blocking divergence.
- **Does NOT:** record Amazon fees (Finances, P3) or installments (not exposed).
- **Amendment (2026-10-27, PR 6):**
  - **`valor` is what the NF-e states, never `proceeds.grandTotal`** (the model's seller proceeds; capture C1 shows it equal to what the buyer paid, so it is never read in place of the executions). The executions' sum, minus the freight the buyer paid Amazon under any freight modalidade other than CIF (the owner's answer for FOB), is cross-checked against the pedido's derived total: equal ⇒ that sum; short or unreadable ⇒ the derived total plus the `pagamento-divergente` incidente (a short `valor` would let the Pagamentos tab relabel a paid pedido); above ⇒ the sum plus the same incidente. This replaces "reconciled against `proceeds.grandTotal`". **Amended 2026-12:** production shows `proceeds.grandTotal` above Σ executions whenever Amazon funds a discount (a Pix discount, a card promotion; Seller Central's payout credits the full price with no promotional discount). So a SHORT payment is not `pagamento-divergente` when the proceeds, through the same freight subtraction, equal the derived total to the centavo: `valor` is still the derived total, and the case is an INFO count line (`desconto-coberto-pela-amazon`). `grandTotal` is never an amount any document states.
  - **The forma is an EXACT `paymentMethod` match** (`CreditCard`, `Pix`, `Boleto`); anything else is `99` with the NF-e's `xPag` and the `forma-pagamento-desconhecida` incidente, and a `99` never overwrites a known stored forma. The card block comes from the shared marketplace card rule (`@delfrance/schemas`): a block on every card or Pix, the brand on cards only, the acquirer CNPJ validated to 14 characters.
  - **Split payments:** ONE pagamento at the pedido's digest; the forma is the largest leg's (ties broken by a content key, never the array index) plus the `pagamento-dividido` incidente.
  - **Status, paired with the pedido estado** and decided in the same batch: `aprovado` ⇔ `pago`, `estornado` ⇔ `estornadoIntegralmente`; a pagamento is created only at `aprovado` (never on a PENDING order, never on a reversal), and an approved read that is a possible reversal but leaves the pedido `pago` with no pagamento stored files `pagamento-divergente`, so a reversal never leaves an approved pedido without a money record in silence (PR 5-f; a block that keeps `pago` has its crítico aviso instead, and the first read after it ends creates the pagamento); a status an operator set is never walked; `estornado` → `aprovado` only on a strictly newer order clock.
- **Verification:** each `paymentMethod` with a fallback; card/Pix carry the acquirer CNPJ + authorization code into the NF-e payment group.

### Step 7: Easy Ship status → `freteInicial` — PRE

- **Gate:** `rastreio: 'pull'`. **Trigger:** the step-5 task (every order change) plus, only if capture C1 shows `lastUpdatedTime` does not move on package events, a 6-hourly in-transit refresh over pedidos with Amazon freight in transit (≤ ~50/day ⇒ trivial).
- **Mapping** (`packages[].packageStatus.detailedStatus` → `freteInicial.estado`; enum names checked against `frete.ts` in the step plan; unknown ⇒ no change + aviso):

| detailedStatus | freteInicial.estado (intent) |
|---|---|
| `PENDING_SCHEDULE` | awaiting the invoice, or awaiting scheduling (`invoiceStatus` decides) |
| `PENDING_PICK_UP`, `PENDING_DROP_OFF` | scheduled, awaiting posting (printing only fetches the label link, step 15) |
| `LABEL_CANCELLED` | needs rescheduling + aviso (the pickup was cancelled, not the order) |
| `PICKED_UP`, `DROPPED_OFF` | posted |
| `AT_ORIGIN_FC`, `AT_DESTINATION_FC`, `OUT_FOR_DELIVERY` | in transit (never a pre-checkout state) |
| `DELIVERED` | delivered |
| `REJECTED_BY_BUYER` | delivery failed |
| `UNDELIVERABLE` | address not found |
| `RETURNING_TO_SELLER` / `RETURNED_TO_SELLER` | returning / returned |
| `LOST`, `DAMAGED` | lost |

- **Rule 7:** state-preserving merge under the step-5 watermark; transitions only forward along the table.
- **Does NOT:** write tracking back to Amazon (Amazon owns DBA tracking).
- **Amendment (2026-10-27, PR 7):**
  - **The ladder**, enumerated and forward only: `iniciado` < `aguardandoAutorizacao` < `aguardandoNFe` < `aguardandoValidacaoTransporadora` < `aguardandoAgendamento` < `despachoAutorizado` < `emSeparacao` < `empacotado` < `aguardandoPostagem` < `checkFinalizado` < `postado` < `recebidoPelaTransportadora` < `aCaminho` < `tentandoRealizarEntrega` < `entregue`, with the failures and the return leg beside it. A live state after a failure or a terminal one is written only on a STRICTLY newer order clock. Every later writer of the Amazon freight estado (step 14) goes through the same verdict; step 15 writes none.
  - **The intents above, as `freteInicial.estado`:** `PENDING_SCHEDULE` ⇒ `aguardandoNFe` or `aguardandoAgendamento` by `invoiceStatus` (absent ⇒ no change); `PENDING_PICK_UP`/`PENDING_DROP_OFF` ⇒ `aguardandoPostagem`; `PICKED_UP`/`DROPPED_OFF` ⇒ `postado`; `AT_ORIGIN_FC` ⇒ `recebidoPelaTransportadora`; `AT_DESTINATION_FC` ⇒ `aCaminho`; `OUT_FOR_DELIVERY` ⇒ `tentandoRealizarEntrega`; `DELIVERED` ⇒ `entregue`; the failure and return tokens ⇒ `falhaNaEntrega`, `enderecoNaoEncontrado`, `aCaminhoDoRemetente`, `devolvido`, `objetoExtraviado`. Exact match only; an unknown token changes nothing and raises the `pacote-status-desconhecido` aviso.
  - **`LABEL_CANCELLED` ⇒ `despachoNegado` plus the `coleta-cancelada` aviso**, not "needs rescheduling": rescheduling stays in Seller Central (§7 q3), and a rescheduled package arrives as a newer read.
  - **Several packages:** the least-advanced live package decides (the pedido leaves as a whole); one unknown or unkeyed package blocks the fold. The fold is computed before the CANCELLED decision, so goods already out keep a cancelled order's estado.
  - **Goods out never reads back as goods in (review follow-up on #2042):** a stored estado where the goods have left (posted and later, a loss or failed delivery, the migrated residue) never moves to an estado where they are in, on any clock: a late `LABEL_CANCELLED` after the pickup keeps the stored estado (its diary row and the `coleta-cancelada` aviso still land), and a lost or failed package no longer resurrects into a waiting rung. A package diary row that once said the goods left keeps saying so, and the CANCELLED decision also reads the stored rows of the Amazon block, so a picked-up package behind a still-waiting sibling keeps a cancelled order from restocking. A package without a usable reference id leaves no row, so its evidence lasts only for the read that carries it (documented residual).
  - **An unreadable package whose status says it left is goods out (PR 5-f):** the model requires only `packageStatus.status`, so a package can arrive without a `detailedStatus`, or with an undocumented one. For such a package alone, the closed `status` answers the CANCELLED decision's goods-out question: `IN_TRANSIT`, `SHIPPED`, `DELIVERED` and `UNDELIVERABLE` mean the goods left, so a cancelled order is kept with `cancelado-apos-envio` instead of restocking units the carrier holds; `PENDING`, `CANCELLED` or no status still release. A known `detailedStatus` always decides on its own. The package diary row records the status verbatim, so a later cancelled read without packages reads the same answer. This never sets the freight estado (no status-only floor): the fold stays blocked and the aviso stays raised. Documented residual: once a later read names the same package with a pre-pickup reading, its row no longer says the goods left, and an equal-clock stale re-derive does the same.
  - **A migrated `fulfillment` block is goods out under a read without `fulfilledBy` too (PR 5-f):** `fulfilledBy` is optional in the v2026 model; every real read captured so far carries it (PENDING included, 2026-11-03), but the model does not promise it. A migrated pedido whose freight block holds `fulfillment` (the legacy residue: the package at the carrier's facility) counted as goods out only under a `MERCHANT` read, so a cancelled read without `fulfilledBy` released it and restocked units the carrier held. The CANCELLED decision now reads that block as goods out under such a read as well (kept, `cancelado-apos-envio`), unless the stored pedido is held at our own AFN error, the state an AFN create writes beside its own `fulfillment` seed. An AFN read still releases it, and the freight ladder still never walks the block under a read without `fulfilledBy`. Through step 5's block rule (a block never puts goods that left back on sale), a D17 block on such a read now keeps `pago` instead of our error. If the captures show that reads always carry `fulfilledBy`, this path is never taken.
  - **The clock:** the freight group rides step 5's batch and applies on an EQUAL order clock, so a package-only change survives a clock that did not move; an empty diff writes nothing.
  - **Moved to the steps that consume them:** the "already scheduled" set moves to step 15, and whether an accepted invoice clears step 14's freight error stamp is the step-14 plan's decision.
  - **No in-transit refresh (verdict, 2026-11-03).** Capture C1b shows `lastUpdatedTime` moving on a package-only change, on one observation (n=1): the in-transit order, read again once delivered, has a later clock and differs, as far as the sanitized reads show, only in its package. The pickup is only inferred, and the other package statuses were never observed. That refutes "frozen on package events", so no refresh is built; the backstop poll (`lastUpdatedAfter`) would have re-listed this order once delivered (`capturasC1b.test.ts`). The equal-clock rule above stays the defence for a package event that does not move the clock.

### Step 8: DROPPED (template stuck-reservation release)

Amazon cancels orders whose payment fails. `ORDER_CHANGE` (`OrderStatusChange` to CANCELLED) or the backstop poll carries the change to step 5, whose table releases the reservation.

- **Amendment (2026-10-27, step 5):** step 8 stays dropped. Its one race is closed by a bounded retry: a first-seen order already CANCELLED (or otherwise reversed) is skipped with zero writes, a decision no precondition can guard, so while its change is younger than 15 minutes the import throws a retryable error (every retry re-fetches the order and re-reads the pedido), and the skip happens only once no importer can still hold an older read. Fifteen minutes is above the longest function timeout that runs the import (the reprocess sweep's 540 s; the queue's 120 s) plus a margin, pinned offline against the deployed options.

### Step 9 + 9b: Listing link + the anchor trigger — PRE

> *(Decided 2026-12-03, D18: link only, one SKU at a time; no bulk job before the cutover (D2 amended). 9b went ahead on 2026-11-30.)*

- **Gate:** `importarAnuncio: 'sim'`. **Trigger:** two HTTP routes on `apps/amazon`; 9b is a Firestore trigger. **Docs:** M:listingsItems_2021-08-01.json.
- **Single-SKU link** (the conta screen): the operator types a seller SKU; the web suggests the produtos whose own `sku` equals it exactly (`produtos (sku)`), and the operator confirms one. The route:
  1. reads the conta uncached, then runs the order import's own lookup (both conta-ref forms, limit 10, a link under a gone produto ignored): a live link on the same sellable unit answers "already linked"; a link on another unit refuses, and so do links on two produtos;
  2. resolves the picked produto's sellable unit (the shared kit guard and family hop; a kit's sole member stands for its kit) and refuses a unit with variations (a ≤ 2-key children seek) before any Amazon call;
  3. reads the SKU live with `searchListingsItems` (the SKU in the query), a miss confirmed by one `getListingsItem` when the SKU has a path; a SKU a search cannot carry is read with `getListingsItem` alone, and a SKU neither call can carry is refused before any read;
  4. runs the stock listing gate on that read (not listed, a variation parent, a non-`DEFAULT` channel are refused); a `PACKAGE_HIERARCHY` container linked to a non-kit unit needs a second, confirmed request;
  5. `create()`s the link under the unit, id = the sha256 hex of `<contaId>|<sku>`, storing the live BR ASIN (ALREADY_EXISTS answers "already linked");
  6. enqueues one per-SKU stock patch task (step 12's manual task) for a link it created.
- **"Vincular" on an unbound order line** (the incidente and the pedido screen): the same steps for the line's stored SKU, then ONE re-import of that order through the reads queue (a failed enqueue is persisted for the sweep). The line is bound only if that import's D17 row rewrites the lines; a pedido an operator has edited keeps its lines (D17 row 1), so it is linked but not re-imported. Other orders with the same SKU need their own click.
- **Unlink** (the produto's Amazon link list): a client delete of the link doc (rules unchanged), refused while another link's parent pointer names it; it never calls Amazon; 9b keeps the anchor.
- **One link per sellable child SKU**, on its child produto; no parent-listing link and no parent pointer on new links.
- **9b `onProdutoAmazonLinkChanged`:** maintains `produtos.integracoesComProduto` from link docs, like the existing ML and Shopee link triggers. *(Amended 2026-11-30, built: a link counts when its conta ref reads as a conta and its `sku` is a non-empty string, no status field read; a root stands for its family, so a child's link also lists its conta on the root, and a root keeps it while any family member holds a counting link (≤ 50 children read, "keep" past that); the add is tier 0 (`arrayUnion`), the remove tier 1 inside the shared core's guarded write; decided from the payload before any read, so the step-12/13 write-backs cost nothing.)*
- **Firestore:** no new collection, index or ruleset: `prodAmazon (contaAmazonOuterRef, sku)` (step 5) and `produtos (sku)` exist.
- **Rule 7:** lookup then `create()` on the deterministic id, no transaction; two produtos linked at once end `vinculo-ambiguo` with the aviso (tier 3).
- **Verification:** the id preimage and its near-misses (same SKU, other conta); refusals before any Amazon call; a frozen pedido is not re-imported.
- **Does NOT:** run a bulk import (no report, no job collection), fall back to SKU or ASIN matching, create produtos, import photos, prices or stock (P3), or publish (step 11).

### Step 10: Product Type Definitions — POST

> *(2026-12-03, D18: built before the cutover, mock only (D11), behind an OFF valve with a dry run and a canary, off the cutover path; go-live stays POST (D3). Its own Phase-3 plan.)*

Cached `getDefinitionsProductType` (locale `pt_BR`) for publishing. Not needed before the cutover: stock and price patches use `productType: PRODUCT`. *(Amended in step 13: stock patches do; a price patch and a price feed message carry the listing's LIVE `summaries[].productType` (`PRODUCT` only when the read has none, a malformed one refused), so neither needs this cache.)*

- **Amendment (2026-12-09, step 10 built: PRs 10-a … 10-c2; no screen yet, that is step 11):**
  - **Two `apps/amazon` App Hosting routes**, both `GET`, both needing `PERM.produto.read` and `PERM.integracao.read`, each with a strict query (an unknown or repeated key is a 400):
    - `GET /api/marketplace/amazon/definicao-produto?integracaoId&tipo&parentesco`: one product type's JSON schema for one conta and one parentage level (`NONE`, `PARENT`, `CHILD`), with Amazon's property groups;
    - `GET /api/marketplace/amazon/tipos-de-produto?integracaoId&busca`: the product types `searchDefinitionsProductTypes` suggests for a text, in Amazon's order. Nothing is stored.
  - **The switch** is `AMAZON_EDITOR_ANUNCIOS` (App Hosting only, exactly `on`), read after the permission and the strict query and before any Firestore read or Amazon call: off, both routes answer 503 and read nothing. Step 10 only reads from Amazon, so it has no write valve, dry run or canary; those are step 11's. The routes do not read `AMAZON_CHAMADAS`: the context loader does, before the first call, so a stored schema still answers with calls off.
  - **The cache is a Firestore document, not Cloud Storage:** `definicoesAmazon/<parentesco>.<productType>.<contaId>`, server-only (outside `ALL_DOMAINS`, so no rules block), read by id (no index, no TTL), holding the gzip of the schema's compact JSON and Amazon's checksum. The 900,000-byte cap on that gzip keeps a document below 1 MiB, so Storage would only add a bucket, an IAM grant and a port; a schema over the cap is served and not stored. The key names the conta because a schema holds the seller's own values (brands, shipping templates).
  - **The ladder:** a copy confirmed in the last 24 h answers with no call; after that one definition read, and a download only when no stored copy has Amazon's checksum; when Amazon cannot answer, a copy confirmed within 30 days answers marked `desatualizada`. Per instance, at most 2 downloads run at once, and the definition route builds at most 4 answers at once (another key, conta + type + parentage, then answers 503 `ocupado`), joins equal requests, and keeps a fresh answer in memory for 60 s, never past its copy's 24 h.
  - **Rule 7:** a downloaded schema is a full `set` from one request (the last write wins, at worst one version old, never stamped newer); a confirmation is an `update` under the read's update time.
  - **10-b**, the check of a draft against its schema, is the `amazon-ficha` subpath of `packages/schemas`: pure, so the browser and the server run the same code.

### Step 11: Publish / edit / pause + `linksVariacoesAmazon` typing — POST

> *(2026-12-03, D18: built before the cutover, mock only (D11), behind an OFF valve with a dry run and a canary, off the cutover path; go-live stays POST (D3). Its own Phase-3 plan. The legacy `linksVariacoesAmazon` is not read and stays passthrough; the title's typing half is superseded by step 11's own conta-scoped map.)*

`putListingsItem` with `VALIDATION_PREVIEW` first; families; pause through `purchasable_offer.end_at`.

- **Amendment (2026-12-10, PR 11-a: the data contracts only; no writer, screen, route or Amazon call yet, and no check of a value's JSON or of a grupo entry's shape: each comes with its first caller in a later PR of this step):**
  - **Three kinds of doc under `produtos/{id}/prodAmazon`:** a link (any id; step 9 creates it at the sha256 hex of the conta and the SKU), a draft at `rascunho-<contaId>` and a family doc at `familia-<contaId>` (the parent listing). The link schema's `sku` may now be `null`; drafts and family docs always carry `null`, so no backend counts them or sends to them (every reader already skipped a doc with no SKU; tests now pin it). `classificarDocAmazon` (`packages/schemas`) is the one reader that tells the kinds apart, and a doc the backends count is a link whatever its id. `docRascunhoAmazon` and `docFamiliaAmazon` are the only builders of the new kinds; their write schema refuses a `sku`, a parent pointer and a `publicacao`.
  - **Two optional maps, absent on every step-9 link:** `ficha`, the listing draft the browser writes (a header, `valores`, and a family's `modelo`), read entry by entry so one bad attribute never hides the others; and `publicacao`, what the publish tasks write (the preview, the send lock, the issues, the pause).
  - **A value is stored as canonical JSON text** (sorted keys, no spaces), and a JSON `null` only as the field `null`, so equal text means equal value. The package root checks only the text's size.
  - **Size caps:** 64 KiB per text, 512 KiB per `ficha`, 256 KiB per `publicacao`, 100 issues per `publicacao` list, 736 bytes per attribute key (so its deepest field path stays under Firestore's 1,500 bytes). A writer of either map must size the whole doc against 1 MiB less a 128 KiB reserve, so the stock and price outcomes always keep room to grow. Open before the first writer: the anchor trigger receives each write's doc before and after it, and the Cloud Functions quotas page lists 512 KB for a 2nd-gen Eventarc event; not measured yet.
  - **The order import** now reads a SKU's link docs as keys alone (`select()`), so a link's `ficha` never adds to its read.
  - **The grupo** gains `vinculosVariacoesAmazon`, the per-conta pre-fill of a family's axis values: an untyped array, tolerant like the Loja Integrada field. The web's grupo form hides it, and a copied grupo starts with `null`. The older `linksVariacoesAmazon` field is unchanged.
  - **The unit rule** (a link's holder, the unit a dono stands for, refusal 4) moved unchanged from `apps/amazon` to `packages/schemas`, so the web can use it; the app re-exports it under the old names, and its `estrutura.test.ts` refuses any use of the family helpers there.
  - **No rules, index, TTL or migration change:** `prodAmazon` stays a loose pass-through domain, and every new field is optional, so a stored doc without one still parses.
- **Amendment (2026-12-14, PR 11-b: product photos flattened on white, with their pixel size; no Amazon call, screen or reader yet):** every NEW 200, 400 and full-size `jpeg` derivative, for produtos and size charts alike, is flattened on white, so for the common formats (JPEG, PNG, WebP, GIF, AVIF, RGB or CMYK TIFF) a transparent area comes out 255,255,255 in the full-size `jpeg` instead of black; a rare 16-bit Lab TIFF with alpha stays black. A photo with no alpha channel, or an 8-bit one whose alpha is fully opaque, renders byte for byte as before; a 16-bit photo with an alpha channel may shift by a few levels in its 200/400 thumbnails. Each derivative `arquivos` doc records `larguraPx`/`alturaPx`, taken from the encoder's output (orientation applied, after any downscale); the original's doc never gets them. A derivative rendered before this change has neither field and keeps black where a non-JPEG original was transparent. There is no backfill and nothing re-renders it, so the later screen and send PRs of this step must warn on such a full-size copy. The fields are read per derivative doc: the resize (trigger or the 48 h sweep) renders only a missing derivative, so one photo can mix new and old ones, and a reader checks the doc of the exact derivative it uses. They are the resize function's report, not a guarantee: neither the schema nor the rules pair them or block a client write. No rules, index or migration change. The storage functions run in production, so this reaches every channel's new photos at the next `functions:storage` deploy.
- **Amendment (2026-12-16, PRs 11-c1 … 11-c3: the read-only family page; no Amazon call, no write, and no link to it yet):**
  - **`/produtos/<id>/amazon/<contaId>`** lists a produto's family (the root and up to 50 children by `nome`) and, per row, that conta's Amazon docs: one entry per exact SKU, the doc kind, the stored stock and price outcomes with their dates, and one issue count. Imported issues have their own counter, outside that count. A child moves to its root, keeping `?sku=` and adding `?produto=<child>`. Until a later PR of this step adds the link, the page is reachable by URL only.
  - **Reads:** the address is checked before any read; one-shot reads, never a listener, with the partitions 5 at a time; an answer from the browser cache is marked, and a cached miss never reads as "não existe". It writes nothing, so a later editor must re-read inside its own guarded write.
  - **11-c1:** the latest-stored-outcome rule moved from `apps/amazon` to `packages/schemas` (`envioMaisRecenteAmazon`), so the page and the stock and price tasks pick the same outcome; the produto tab names a family's sole member through one web helper; and the `prodAmazon` COLLECTION key index joined `PERMANENTES`, so #1896 keeps the per-produto read bounded.
  - **11-c2:** the page, its reads and its rows (`apps/web/lib/amazon/familia.ts`, `leituraFamilia.ts`).
  - **11-c3:** each stock and price send's stored problem list, closed by default, with Amazon's code, message, severity and attribute names as plain text; a block of each link doc's imported `issues`, `submitStatus` and `listingStatus` as stored, an unreadable entry shown as such, built by the same reader as the counter; and one read of each member the children read missed (the root's sole member, the `?produto=` child), which joins the family only when its stored `paiId` is exactly the root's id, so a stale `filhoUnicoId` never pulls another family's docs into a row.
- **Amendment (2026-12-22, PRs 11-d1a … 11-d1c: the form model of the editor; pure code in the `amazon-ficha` subpath of `packages/schemas`, with no Amazon call, write or screen yet):**
  - **Three pieces:** the stored values, read strictly and never repaired, and the proposed SKU's rule (11-d1a); the product type's schema as sections, fields and controls (11-d1b); a draft's values laid over that form, and one field written back (11-d1c).
  - **The proposed SKU** is 1 to 40 UTF-8 bytes, with no invisible character, no `/`, `\` or `..`, and unique in its family. Whether Amazon counts bytes or characters is not known; bytes is never the looser of the two.
  - **Nothing required is hidden:** the form starts from every attribute of the schema, plus what is required now, what is stored and what an error names; an attribute in no group gets the last section. A field Amazon hides is folded, never left out, and opens when it is required, filled in or wrong. A shape with no control gets a JSON box for that part alone.
  - **Nothing typed is lost:** opening a draft and saving it changes nothing. A value that does not fit its control, rows of another language or store and attributes the product type does not have are shown as stored and can be removed.
  - **Computed by the ERP, by exact name:** the price, the stock, the photos, the package and the parentage are read-only, and a value typed under one of those names is never sent. A computed value the product type does not have is left out with no error, so the send must check the ones it needs (a child needs its parent). In the browser, a rule that depends on one it does not know gives no verdict; the server knows them all.
  - **A value Amazon does not let change** (`editable: false`) is locked only when that very value is on the live listing, so a missing or mistyped one can still be corrected.
  - **One evaluation:** `avaliarFichaAmazon` gives the errors and the required names in one pass, for the page and the send alike.
- **Amendment (2026-12-23, PR 11-d2a: one list of what is wrong; pure code in the same subpath, with no screen yet):**
  - **One row for every source.** The validator, Amazon's stored answers (11-d2b) and the ERP's own checks of the family and the produto (11-d2c) give the same row: the listing, the section, the field by its titles, what to do in Portuguese, Amazon's own text when there is one, and where a click leads. The counters and the filters will read that list, so they cannot disagree with it.
  - **Each fault once:** a theme the product type refuses is one row for the whole family; Amazon's "missing" goes into our row that already says it; a value nobody can read replaces "fill in".
  - **A click never leads to a folded field:** the drawing and the rows read an error's places with one function. The place on the page is looked up at the click, so a listing that is not open has its rows too.
  - **A choice of several fields, none filled in, is one missing value,** on each of those fields. A row of another language, store or currency is one thing to remove, whatever is wrong in it.
- **Amendment (2026-12-23, PR 11-d2c: what only the family and the produto can tell; pure code, with no screen yet):**
  - **Stricter on a new listing than on a live one.** A missing or repeated combination, a missing price, weight, box or photo is an error on a listing that is not on Amazon yet, also in a family that is, and a warning on a live one. These errors will stop the real send, never the validation at Amazon.
  - **A combination is compared only when every axis is known and readable,** and two values are the same only when they are equal exactly: nobody knows yet whether Amazon tells `Azul` from `azul`. A variation nobody could compare is listed apart, never called right.
  - **What several listings share is one row:** the theme, the parent's photo, the price the parent passes on, the weight no variation has, the component of a kit.
  - **The weight of a kit must be real.** The shared kit calculation gives a component with no weight 0.3 kg and says nothing. `faltasDoPacote` names that component instead, also when a variation takes its weight from a parent that is a kit. The send of the package (11-h3) must read the weight by the same rules.
  - **The three parentage attributes** are built in one place, which also says what could not be built. A send stops there, since Amazon accepts a child with no parent and says nothing.
- **Amendment (2026-12-23, PR 11-d2b: Amazon's answers, the numbers, the filters and the search; pure code, with no screen yet):**
  - **An answer of Amazon leads by name, then by category,** never by code or message, and never deeper than the attribute. What nobody can place is shown as "não localizado", with Amazon's text.
  - **An answer stops counting when the person changes all it names.** A "missing" stops when no field it names is empty; a price or a photo it names too keeps it until that one changes. The row stays on the page, with "Valide de novo". The page must say what changed since the answer (11-g1), also a price or a photo of the produto.
  - **Two numbers:** what is only empty ("faltam") and what is wrong ("com problema"). Each is the length of the list its filter shows, and a row that speaks only of other listings is in no number of this one.
  - **A rule that only waits for what the ERP fills in at the send is not announced.** Any other rule nobody could check gives one line that sends the person to the validation at Amazon.
  - **How serious an answer is, and for which store, is one rule** for the price push and the editor (`issueAmazon.ts`). The stock push keeps its own, on purpose.
- **Amendment (2026-12-30, PR 11-e1: what Amazon has now, the wire format and the reading; no route yet):**
  - **Four states per SKU:** listed; incomplete (Amazon has it with no summary for our store: a submission that failed, or one still being processed); absent (Amazon's own 404 only); and **not read**, with why. A SKU nobody could read is never shown as absent, or a live listing would open as a new one.
  - **The attributes and the issues travel raw and whole.** Their readers choose by store and language.
  - **The product type is the form's:** `PRODUCT`, Amazon's root type, which the stock patch names for every SKU, never counts, and two different submitted types give none.
  - **What was read before a failure is kept:** the shared live read may fill the caller's own map. Without one it behaves as before, so the stock and price reads do not change.
  - **Next (11-e2):** the route, 1 to 20 SKUs, read only, behind the editor switch.
- **Amendment (2026-12-30, PR 11-e2: the route `POST /api/marketplace/amazon/anuncios-ao-vivo`; no screen yet):**
  - **A partial answer, never a wrong one.** When Amazon fails, or 45 seconds pass, after some SKUs were read, those are answered and the others say "not read" and why. With none read, the whole answer is an error with its reason. A failure of our own (the database, a missing setting, a bug) is never hidden inside a row.
  - **One read at a time per instance.** The shared live read keeps Amazon's rate for one reader. Two at once would double it, and the refusal would also stop the stock and price reads of the account for a minute. A second person waits 20 seconds at most; past that, or with four requests already there, the answer is "try again". A request whose browser went away leaves the line. The turn does not see another instance, nor the stock and price pages of the functions codebase, which read through the same module: there the worst is that minute.
  - **A failure stops the group, not the SKU:** the reason of an unread row says why the read stopped. After a refusal or an unreadable answer, the page will ask again in smaller groups; after a limit or a time-out, for the same SKUs later.
  - **Nothing is kept:** no cache, no write. The editor needs what Amazon has now, and the send reads the listing again before it writes.

### Step 12: Stock sync — PRE

- **Gate:** `estoque.suporte: 'sim'`, `protocolo: 'feed-assincrono'` (31 SKUs or more) with per-SKU patches for a batch of at most 30. **Trigger:**
  - event-driven deltas from the shared estoque core (Cloud Task per flush of changed SKUs);
  - a daily reconcile (`onSchedule`);
  - a manual send per produto (HTTP row action) and an operator "send all" (HTTP → job).
- **Two write paths, one body.** Both carry `{productType: 'PRODUCT', op: 'merge', path: '/attributes/fulfillment_availability', value: [{fulfillment_channel_code: 'DEFAULT', quantity}]}`; `merge` keeps the lead time.
  - **Patch path:** `PATCH /listings/2021-08-01/items/{sellerId}/{sku}?marketplaceIds=A2Q3Y263D00KWC`, used for a batch of **at most 30 SKUs** (Lucas, 2026-11-10; was fewer than 1,500): a 5-minute delta tick's, a feed recovery's, the reconcile's drift, the manual send. `ACCEPTED` ≠ applied, so the issues come back on the link doc.
  - **Feed path:** one `JSON_LISTINGS_FEED` of `PATCH` messages (step 12a), used for **31 SKUs or more** (Lucas, 2026-11-10; was 1,500 or more): a busy tick's 31–3,000 moved SKUs as one delta feed, and the daily reconcile's drift ("send all" when forced; under `*`, the window's first full push) as block feeds of at most 50 drift blocks (≤ 15,000 messages) each, so ≈ 20,000 SKUs take two feeds, sent one after the other. A mass ERP stock adjustment above 3,000 moved SKUs, or a truncated window, is handed to a reconcile run.
- **Quantity:** one function shared by every path. It uses the conta's depósito, is clamped at 0, makes kits ERP-computed, honours `statusProdutosMarketplace[...].enviarEstoque === false`, skips parents, and never writes AFN.
- **Read cost (the cost centre, now at ~20,000 SKUs):**
  - Discovery opens with the `integracoesComProduto` anchor and a change-window aggregate, so an idle tick costs ~nothing.
  - The daily reconcile reads Amazon's quantities from **one report**, `GET_MERCHANT_LISTINGS_ALL_DATA` (`quantity` column, parsed by header), not from 20,000 `getListingsItem` calls (≈ 67 min at 5 rps). The report is 1–6 h stale, so a SKU with an ERP movement or an Amazon order after the report's data time is excluded from that day's drift and left to the delta path.
  - The ERP side of the reconcile reads ~20,000 stock positions per day from Firestore; Enterprise bills data scanned, so the step plan measures it and declares the indexes. Sweep tiering is decided from that measurement, not assumed.
- **Rule 7:**
  - One writer per SKU on the patch path (a queue with `maxConcurrentDispatches: 1`); the quantity is computed at dispatch time, never baked in at enqueue time.
  - ⚠️ **Feed vs patch race.** Amazon applies patches and feed messages in **submission-timestamp order**. A feed built from a snapshot at T0 and submitted at T3 would overwrite a patch sent at T2 for a sale at T1 (T0 < T1 < T2 < T3) with the stale quantity. Guards:
    - (1) the feed is built from quantities read immediately before `createFeed`, and its snapshot time is stored (`snapshotEmUs`);
    - (2) when the feed completes, a catch-up re-sends a patch for every SKU whose ERP quantity moved since `snapshotEmUs` (the ledger change window);
    - (3) at most one stock feed in flight per conta (a lease). Patches keep flowing during the feed.
- **Dry-run/valve:** `AMAZON_MODO_ESTOQUE` + canary.
  - The patch dry-run diffs against `fulfillmentAvailability`. Its read-back is deferred ≥ 5 min (the 1–5 min visibility lag).
  - The feed dry-run builds the whole feed document and diffs it against the live read its build made (the reconcile walk's `searchListingsItems`, or a delta feed's own), never a listings report, and posts nothing.
  - Under a canary list other than exactly `*`, bulk paths send **patches for the canary SKUs only**, never a feed.
- **Verification:**
  - the quantity table (kits, depósito, `enviarEstoque`, parent skip, AFN);
  - the 30/31 path switch (near-miss);
  - an idle-tick cost test;
  - a stale patch task loses to a fresh one;
  - the catch-up re-sends exactly the SKUs with an estoque row committed after the snapshot, its 20-s skew margin included.
- **Does NOT:** subscribe `LISTINGS_ITEM_MFN_QUANTITY_CHANGE` (P1); read 20,000 listings one by one.
- **Amendment (2026-11-19, step 12 built: PRs 12-d … 12-g):**
  - **Discovery is movement-first, never the `integracoesComProduto` anchor.** A 5-minute tick (`sweepAmazonStock`) reads the collection-group window of `estoques` stamps at the conta's depósito (`estoques (depositoOuterRef, ultimaModificacao, __name__)`), reaching 5 min below its cursor and keeping a row stamped after `cursor − 20 s` or committed after it, so kit sales count through their stamp; each moved produto becomes the conta's SKUs through its `prodAmazon` partition, and an idle tick's discovery is two empty range seeks (the whole idle tick per conta: the conta list and read, the sync doc's read, lease write and final write, and one `getAll` of the reconcile run and the feed lease). This replaces the Cloud Task per flush and `integracoesComProduto` + the change-window aggregate.
  - **The manual send** is `POST /api/marketplace/amazon/enviar-estoque` (`PERM.integracao.write`, App Hosting): 1–50 produtos, a variation child hopped to its anchor, more than 30 distinct SKUs refused whole (400, nothing enqueued), then one named patch task per SKU; it never calls Amazon, never computes a quantity and never reads the stock valve (the task decides). Its web provider (21-estoque) waits for 9b.
  - **"Send all"** is the daily reconcile forced from Cloud Scheduler: diff-based, so no force-all feed and no button. This replaces "an operator 'send all' (HTTP → job)".
  - **Quantity:** the shared estoque core with `{ incluirEstoqueProprioDoKit: false, pularKitVirtual: false, estoqueMax: +∞ }`, computed at dispatch (tasks carry identities only); no ledger, no `limiar`, no sweep tiers: every send compares the ERP quantity with Amazon's live one.
  - **The daily reconcile** (`reconcileAmazonStock`, 03:44 America/Sao_Paulo) walks every link doc of the conta by key (`prodAmazon (contaAmazonOuterRef, __name__)`, 300 a page on the jobs queue) and reads Amazon live with `searchListingsItems`, 20 SKUs per call ≥ 220 ms apart, a miss confirmed by one `getListingsItem`; no `GET_MERCHANT_LISTINGS_ALL_DATA` and no `createReport` (C5 is not needed: no listings report before the cutover, 2026-12-03, D18). This replaces the listings report and its stale-data exclusion.
  - **Every reconcile send is delayed 20 minutes (1,200 s) after the walk and recomputes at dispatch** (patches for a drift of ≤ 30, block feeds for 31 or more, a canary list's patches), so an Amazon order not yet imported does not re-raise its units.
  - **A misconfigured depósito must not zero the catalogue:** a reconcile run whose depósito answers 0 with no estoque row for ≥ 1,500 SKUs, or for more than half of the run's sendable SKUs, sends nothing and raises the conta's aviso (`estoque-deposito-sem-linhas`).
  - **The link refusal list:** no write, a count, and a per-conta aviso for the classes a person must fix: two live produtos for one SKU, no live produto, an unreadable parent pointer, a child link doc carrying its parent's SKU or ASIN (the corpus shape §3 names); counted only, with no aviso: a unit with variations *(2026-12-03, D18: a family's parent link sells nothing and is kept; a new link refuses it at link time)*; also `enviarEstoque === false`, a SKU the patch path cannot carry (`/`, `\`, `..`, `.`: sent only inside a feed), and, from Amazon's live read, not listed, a variation parent, any non-`DEFAULT` fulfillment channel, an ASIN that contradicts the link's.
  - **Read-back:** one re-run of the same task 6 min after an `ACCEPTED` patch, never a chain; none for a reconcile patch or a feed (the processing report and the next reconcile are theirs); a live read equal to the ERP quantity within 15 min of our own patch of a different quantity, or of a stock feed's end, is not trusted (the 0–15 min backend lag), so the task patches anyway.
  - **Step 13's own "Bulk (≥ 1,500 SKUs, D8)" is left as written:** step 13's plan decides whether price follows the same 30-SKU switch. *(Decided in step 13 (Lucas, 2026-11-23): it does; see step 13's amendment.)*

### Step 12a: Feed submission infrastructure (`JSON_LISTINGS_FEED`) — PRE

The template's `'feed-assincrono'` warning applies: the notification pipeline has no state for "submitted, result unknown", so the feed needs **its own submission record plus a result poll**. No channel here has built one. Shared by stock (step 12) and bulk price (step 13).
- **Wire** **[model]** (`feeds_2021-06-30.json`, `schemas/feeds/listings-feed-schema-v2.json`):
  1. `POST /feeds/2021-06-30/documents {contentType: 'application/json; charset=UTF-8'}` → a pre-signed upload URL (5 min).
  2. `PUT` the document to that URL: `{header: {sellerId, version: '2.0', issueLocale: 'pt_BR' (en_US fallback)}, messages: [{messageId, sku, operationType: 'PATCH', productType: 'PRODUCT', patches: [...]}]}`.
  3. `POST /feeds/2021-06-30/feeds {feedType: 'JSON_LISTINGS_FEED', marketplaceIds: ['A2Q3Y263D00KWC'], inputFeedDocumentId}`. Limits: `createFeed` 0.0083 rps / burst 15; `JSON_LISTINGS_FEED` 5 feeds per 5 minutes per account.
  4. Completion: the `FEED_PROCESSING_FINISHED` notification (SQS, the step-3 relay and receiver) **and**, as the backstop, a Cloud Task polling `getFeed` (2 rps) with backoff until `DONE`/`CANCELLED`/`FATAL`, deadline 12 h (Amazon: up to 8 h under load).
  5. `GET /feeds/2021-06-30/documents/{resultFeedDocumentId}` → download (5-minute URL, possibly gzip) → the processing report: `summary` plus per-message `issues[]` with `sku`, `code`, `severity`.
- **Submission record** `feedsAmazon/{feedId}` (admin-only, a bare const outside `ALL_DOMAINS`): `contaId`, `fluxo` (`estoque` | `preco`), `snapshotEmUs`, `mensagens`, `status` (`enviado` | `processando` | `concluido` | `falhou` | `cancelado`), `resultado {erros, avisos, aceitos, invalidos}`, `criadoEmMs`, `prazoEmMs`. The input document itself is never stored in Firestore (≤ 10 MB).
- **Result handling:** per-SKU issues are written to that SKU's link doc (`issues`, the legacy field). A report with errors **completes** the task; it never throws or loops. `FATAL`, `CANCELLED` or a missed deadline ⇒ aviso.
- **Rule 7:** the record is created with `create()` on the `feedId` Amazon returns (tier 0). Status moves only forward (tier 1 precondition). The notification and the poll may both arrive, and the second one finds a terminal status and does nothing.
- **Firestore:** `feedsAmazon` + an index `(contaId ASC, status ASC)`; both rulesets regenerated.
- **Verification:** the feed document validates against `listings-feed-schema-v2.json`; the report parser handles errors, warnings and per-SKU attribution; a duplicate completion is harmless; the deadline raises an aviso.
- **Does NOT:** use legacy XML or flat-file feeds (removed by Amazon); submit a feed under a canary list other than `*`.
- **Amendment (2026-11-19, step 12a built: PRs 12-a … 12-c, the stock provider in 12-f):**
  - **The record is `feedsAmazon/{contaId}_{feedId}`** (a `feedId` is unique only per seller, and `^[0-9]{1,20}$` everywhere), its status forward-only `enviado < processando <` `concluido` | `falhou` | `cancelado` | `abandonado`, TTL 180 days, with NO `(contaId, status)` index (nothing queries it by status: the lease names the in-flight feed, each poll rung its record) and no ruleset change (a bare const outside `ALL_DOMAINS`); the one-in-flight lease is `feedsAmazonEmCurso/{fluxo}-{contaId}`. This replaces the record id, its field list (the schema in `packages/schemas/src/feedAmazon.ts` is the source) and the index above.
  - **`snapshotEmMs`, not `snapshotEmUs`** (here and in step 12's guards): ms, the unit of `estoques.ultimaModificacao`, our clock before the first ERP read (a window batch's, before its re-derivation's first query). The catch-up re-sends, unconditionally, every SKU with an estoque row COMMITTED after `snapshotEmMs − 20 s` (found among the rows stamped after `snapshotEmMs − 5 min`), as patches (≤ 30) or inside the next feed: estoque rows, not the ledger change window, so kit sales count.
  - **`FEED_PROCESSING_FINISHED` is a wake-up:** the receiver checks the `feedId` grammar and makes one named enqueue onto the jobs queue `processAmazonListingsJob` (its second producer; no `notificacoesAmazon` row), whose handler re-reads `getFeed` on the same ladder the poll runs (+2, +7, +17, +32, +62 and +92 min after the submission, then hourly); the 12-h deadline raises the aviso and keeps polling hourly, and 48 h abandons the feed.
  - **Report issues are attributed by their own `sku` only** (absent ⇒ feed-level; the stock write-back skips a SKU with no link of the conta), at most 200 SKUs (10 problems each) are written back per report, and the record keeps counts only.
  - **The outcome goes to a new per-flow link field, `envioEstoqueAmazon`** (an event-clock watermark on our submission instant `emMs`; a feed entry carries `quantidade: null`), never to the legacy `issues`, which nothing here writes.
  - **An uncertain `createFeed`** (cut, 5xx, network, or a 2xx failing its schema: there is no idempotency key) is never retried: the named `feed-incerto` task, enqueued before the call, waits until 12 h after the submission and then recovers; the lease reads uncertain at once, the feed-failure aviso is raised, and stock window batches go as patches meanwhile.
  - **A feed's tail ends with its terminal status:** the recovery enqueue, the holder-checked lease release and the aviso come first, and the terminal status LAST (it is also the duplicate gate); every rung enqueues its successor before any Amazon call, and the daily reconcile's start re-adopts a feed whose record has not moved for more than 6 h (the backstop).
  - **Two batch kinds, one send:** a block batch (the reconcile's drift, read from its stored drift blocks by id, at most 50 per feed) and a window batch, the delta feed (the payload carries the bounded window and its keep rule, never the SKUs; the send re-derives its members and reads Amazon live right before `createFeed`).
  - **A batch that meets a held lease:** a non-forcing window batch records its range start on the lease and rides the holder's recovery; a forcing one (a recovery's) waits up to 1 h; behind a holder older than 30 min, an uncertain or 12-h-overdue holder, or an open breaker, a window batch goes as patches; a block batch waits up to 6 h, then leaves its drift to the next daily run; consecutive stock submissions are ≥ 120 s apart.
  - **Chains terminate and failures do not loop:** a recovery keeps only the rows committed after its feed's `snapshotEmMs − 20 s` plus a recorded start, and a recovery's own feed is delayed to at least the snapshot + 40 s, so once movement stops the chain ends within one more feed; a failed feed's own members go once more, a window batch's as patches, a block batch's through one automatic reconcile request (at most one per conta per 24 h). **The breaker:** after 3 consecutive failed feeds, window batches go as patches with one probe feed an hour, until a `DONE` closes it.

### Step 13: Price push (manual) — PRE

- **Gate:** `enviarPreco: 'sim'`. **Trigger:** HTTP (per-produto row action) + a bulk job (`precosAmazon` job doc). **Docs:** D:manage-purchasable-offer; D:manage-listings-issues. *(Amended in step 13: `enviarPreco` is already `'sim'` in the caps row while `implementado` stays `false`, and the gate applies only where caps gate a surface (21-preço's caps-gated registry row, step 22's flip), never in the backend, which no caps flag switches off: the valves do. The trigger is four `apps/amazon` routes, and the bulk job is a price run on `precosAmazon/{contaId}` with its own cancel; see the amendment below.)*
- **Ladder** (ML's eight gates):
  1. fresh `getListingsItem` (attributes + issues); *(Amended: summaries, attributes, issues and relationships, on every dispatch.)*
  2. skip if the **whole offer** is equal (our_price, min, max);
  3. status gate (skip parents and non-buyable listings); *(Amended (Lucas, 2026-11-23): skip variation parents, unlisted SKUs and an ASIN that contradicts the link; non-buyable and AFN listings are priced.)*
  4. decrease guard (operator confirms); *(Amended (Lucas, 2026-11-23): the request's consent flag `baixarPreco`, absent ⇒ `false`; see below.)*
  5. build the merge body `purchasable_offer [{marketplace_id, currency: 'BRL', audience: 'ALL', our_price, minimum_seller_allowed_price, maximum_seller_allowed_price}]` with `value_with_tax`, rounded by `roundReais`; *(Amended: the read element selected by its three selectors, the body stamped with the listing's live `productType`; see below.)*
  6. PATCH;
  7. read back (issues 19037/19038/18701 are refusals);
  8. write the outcome back.
- **Bulk (≥ 1,500 SKUs, D8):** *(Amended: replaced by the 30-SKU switch and the price run; see below.)* the ladder above runs per produto. A bulk job over the catalogue (up to ~20,000 SKUs) cannot read 20,000 offers one by one, so it changes in three ways:
  - **Gate 1 (fresh read)** becomes the listings report's `price` column plus the last offer the ERP sent, recorded on each link doc (`ultimaOfertaEnviada {our, min, max, emUs}`). `min`/`max` are not in any report.
  - **Gate 6 (send)** becomes one `JSON_LISTINGS_FEED` of `PATCH purchasable_offer` messages (step 12a).
  - **Gate 7 (read-back)** becomes the processing report plus a sampled `getListingsItem` check.
- **Range:** `faixaDePrecoAmazon(produto, conta) → {base, minimo, maximo}` (D9, v1 orchestrator call). When the promotional list is deprecated, only this function changes.
- **Dry-run/valve:** `AMAZON_MODO_PRECO` + canary. The per-produto dry-run diffs against `attributes.purchasable_offer`; the bulk dry-run builds the feed document and diffs it against the report and the recorded offers. *(Amended: no report and no recorded offer; see below.)*
- **Verification:** range table, including the near-miss "equal our_price, different min"; per-conta scoping; the bulk job's skip-if-equal against `ultimaOfertaEnviada`. *(Amended: no `ultimaOfertaEnviada`; see below.)*
- **Does NOT:** push automatically on a price change (D9); send `discounted_price` or B2B price (P3).
- **Amendment (2026-11-27, step 13 built: PRs 13-a … 13-g):**
  - **The trigger is four `apps/amazon` App Hosting routes**, each `PERM.integracao.write`, enqueue-only (or, for the run, its claim or cancel through the run document's one write helper), and valve-blind: none calls Amazon or reads `AMAZON_MODO_PRECO`, `AMAZON_CANARIO_PRECO` or the preview flag below (the task, the run's pages and the feed's send decide).
    - `POST /api/marketplace/amazon/enviar-precos` (the per-produto push): 1–50 produtos, a variation child hopped to its anchor, the family's SKUs of the conta; a SKU outside the price task's target grammar, or with no listings path, is skipped; more than 30 sendable SKUs are refused whole (400, nothing enqueued) (Lucas, 2026-11-23); otherwise one named `preco-sku` task per SKU on the jobs queue `processAmazonListingsJob`, carrying identities, `baixarPreco` and the request's instant, never a price. The answer carries no price either: the task computes the faixa when it runs.
    - `POST /api/marketplace/amazon/atualizar-precos` (the bulk job): the conta's price run `precosAmazon/{contaId}`, one at a time per conta: 202 `{ execucaoId, retomada }`, 409 while a run is live, 503 with the queue valve closed (nothing claimed), or 503 `enfileiramento-incerto` when page 0's enqueue failed (the run claimed, then closed `falhou`); `baixarPreco` and `confirmarReducaoEmMassa` are `false` when absent. A run 15 minutes without progress is re-kicked by the next start (the same id, under the flags and requester it was started with: the new request's are not applied, so changing them is a cancel, then a start), and one 2 h without progress is reclaimed; the daily price step inside `reconcileAmazonStock` only adopts a stuck price feed, so no scheduled code leads to a price send (Lucas, 2026-11-23).
    - `GET /api/marketplace/amazon/atualizar-precos/status?integracaoId=` (the run, each batch's recorded end or pending, `parada`, the price feed in flight) and `POST /api/marketplace/amazon/atualizar-precos/cancelar` (Lucas, 2026-11-23): a live run, or an ended one with a pending batch or tasks decided less than 2 h ago, becomes `cancelada`, and its pages, tasks and batches stand down; a feed already submitted is not cancelled, and a 15-minute read-back of a patch already sent still runs (at most one re-send of that same offer, stopped by `erp-mudou` once the ERP price changes).
  - **Gate 1, and gate 2's offer:** the task reads `getListingsItem(includedData = summaries, attributes, issues, relationships)` on every dispatch; a run's pages read `searchListingsItems` with the same datasets, 20 SKUs a call, a miss confirmed by one `getListingsItem`. The BR/BRL/ALL element is selected by its three selectors; the whole offer (`our_price`, min, max) is compared through the shared centavo fold; and an offer that cannot be read safely is never taken for absent (it needs the consent).
  - **Gates 3 and 4** (Lucas, 2026-11-23): the shared listing gate skips an unlisted SKU, a variation parent and an ASIN that contradicts the link, and prices non-`BUYABLE` and AFN listings. An `our_price` decrease of at least one centavo needs `baixarPreco: true` on the request, and a task's consent lapses 60 minutes after its request; an unreadable offer needs the consent too; min/max moves need none; nothing a run sends goes below the faixa its page saw.
  - **The body:** ONE `merge` of the whole element, built by one package function for the PATCH and every feed message, stamped with the listing's LIVE `summaries[].productType` (`PRODUCT` when the read has none, a malformed one refused); never `replace`. The faixa is computed when the task or the feed's build RUNS.
  - **The bulk** (Lucas, 2026-11-23): price follows stock's 30-SKU switch. The price run walks every link doc of the conta by key, 300 a page on the jobs queue (`preco-pagina`), reads Amazon live, and writes each page's SKUs that differ to a part `precosAmazon/{contaId}/divergenciasPrecoAmazon/{execucaoId}-{n}` (TTL 7 days). At its end it decides. FIRST the mass-decrease stop: a run with `baixarPreco: true` and no `confirmarReducaoEmMassa` that would lower `our_price` on 1,500 SKUs or more, on more than 30 that are also more than half of its sendable SKUs, or by more than 50 % on one SKU sends NOTHING and raises the conta aviso `preco-reducao-em-massa`. Then nothing to send; or at most 30 sendable SKUs, each with a listings path, as `preco-sku` tasks; or block `JSON_LISTINGS_FEED` batches of at most 9,000 messages and 50 parts each, named all at once and serialised by the price lease, consecutive price submissions ≥ 300 s apart, each batch waiting up to 48 h. A batch builds its members at SEND time (the faixa recomputed, each link re-checked, no member dropped for being equal), asks its processing report for each member's issues (`report.includedData: ['issues']`), no sampled `getListingsItem`, and is never re-sent when it fails (`feed-preco-falhou`); every batch's end past the send's gates (the price valve, the read switch, the conta) lands on the run's ledger, and a batch that ended before them, or whose ledger write failed, shows `sem-desfecho` on the status route once the 48-h wait passes. The outcome of every send is a new link field, `envioPrecoAmazon` (ms; an event-clock watermark on our submission instant). This replaces "Bulk (≥ 1,500 SKUs)" and its three changes: no listings report, no `ultimaOfertaEnviada`.
  - **The dry-run:** under `AMAZON_MODO_PRECO=dry-run` a task diffs against the live `attributes.purchasable_offer` and patches nothing; a run that would send tasks logs its counts and its decrease sample, and one that would send feeds names its batches, each building its whole document and posting nothing; under a canary list other than exactly `*` a run sends tasks for the canary's SKUs only, never a feed. The preview flag `AMAZON_PRECO_SO_VALIDACAO=1` (functions only, with a canary list) makes every price PATCH a `VALIDATION_PREVIEW` (no record, no write-back, no read-back) and never lets a feed out (`on` + `*` reads as `dry-run`), applied by the task, by the run's decision and by the feed's own send.
  - **The verification:** one read-back 15 minutes after an `ACCEPTED` patch, bound to that send: a NEW blocking price issue (by category and attribute, with 19037, 19038, 18701 and 18155 as a code backstop) is a refusal, an offer not yet applied gets one re-send of the stored offer, and a price a person must confirm is never re-sent. A write-ahead `incerto` record precedes every PATCH, so a lost answer still reads as a recent send. The step's tests pin the faixa table with the near-miss "equal `our_price`, different min", per-conta scoping (another conta's link is not found), and the 30/31 switch (30 sendable SKUs ⇒ 30 tasks; 31 ⇒ 400 and none).

### Step 14: NF-e upload (Delivery by Amazon) — PRE

- **Gate:** `enviarNfe: 'sim'`.
- **Trigger:** `onNfeAprovadaAmazon` (`onDocumentWritten` on `pedidos/{pedidoId}/nfev4/{nfeId}`, database `default`). It is an **edge** trigger via `decideNfeUploadTransition` (`packages/schemas/src/nfeEnvioCanal.ts`), so a level re-fire never floods. It requires `tpAmb == 1` (`extractTpAmb`), `aprovada`, a tipo-8 conta and an Easy Ship order, then enqueues `processAmazonNfeUpload`.
- **Docs:** D:delivery-by-amazon-api; D:submit-an-invoice-delivery-by-amazon-order; D:check-the-invoice-status-for-a-delivery-by-amazon-order; release notes 2026-09-30.
- **Wire:**
  1. `GET /delivery/2022-07-01/invoice/status?orderId&marketplaceId&invoiceType=Outbound&programType=EasyShip` **first**: idempotency is the live provider state.
  2. If the reading is `sem-nota` or `recusada` (PascalCase `NotFound`/`Errored`/`Rejected`): `POST /delivery/2022-07-01/invoice?orderId=` `{invoiceContent: base64(nfeProc XML), contentMD5Value: base64(md5(xml bytes)), invoiceType: 'Outbound', programType: 'EasyShip', marketplaceId}`. ⚠️ This API answers in **PascalCase** (capture C2, `c2-status-aceita.json`: `orderInvoicingStatus`, `invoiceStatus` and `invoices[].status` all `Accepted`), while the order-level `tax.taxInvoicing.invoiceStatus` of the SAME order reads `ACCEPTED`: step 14 gets its own constant and never compares with the order-level `INVOICE_STATUS_AMAZON` (`frete/estadoFreteAmazon.ts`), which would match nothing.
  3. Enqueue the status check with backoff (1, 2, 5, 10, 30 min…: a 10-rung ladder (≈ 23.8 h) per submit, at most two submits), reading `orderInvoicingStatus` first, then `invoiceStatus` / `invoices[].status` per invoice. The real body (C2) carries NO `amazonShipmentId` (the sandbox model does) and its `invoices[].id` is not a bare 44-digit NF-e chave: plan on neither.
  4. `Accepted` ⇒ enqueue step 15.
  5. `Errored`/`Rejected`/`NotFound` after submit ⇒ aviso `nfeUploadRejeitado` + `freteInicial.estado = error` (deterministic failure; re-derived on a precondition snapshot, ordered by concurrency 1) and **never schedule**.
- **Re-drive:** `POST /api/marketplace/amazon/enviar-nfe` (`PERM.pedido.write`, PR 14-d), body `{ pedidoId, nfeId? }` (strict). Enqueue-ONLY: it proves the pedido is an Amazon pedido of a conta, picks the approved sale NF-e (or judges the one named), and enqueues ONE unnamed `processAmazonNfeUpload` task; it never calls Amazon, never writes Firestore, and never reads `AMAZON_MODO_NFE`/`AMAZON_CANARIO_NFE` (the task decides at run time). It bypasses only the trigger's edge and its stored pre-filter; the valve, the read switch, the live order gates and the status-first read stay the task's. Its codes are their own closed set `CODIGO_ERRO_NFE_AMAZON` (`AMAZON_CHAMADAS_DESLIGADAS` reused for the switch), so the conta routes' `CODIGO_ERRO_AMAZON` and its web copy do not move. There is no NF-e sweep: the pedidos' `nfeUploadRejeitado` avisos are the worklist (`pedidoId` is the row's pedido document id, not the Amazon order number). ⚠️ One re-drive per pedido: the status-first read does not dedupe two tasks inside Amazon's read-after-write lag (≈ 3 min), so a second re-drive of the same pedido within that window most likely submits the NF-e again, and a re-drive does not clear the aviso row; wait ~5 min or for the aviso to change. The pedido-screen button and its copy join step 21, and must inherit that rule (no second re-drive of the same pedido inside the lag window).
- **Firestore:** the failure stamp only; the happy path writes nothing (ML zero-write model).
- **Dry-run/valve:** `AMAZON_MODO_NFE` + canary.
- **Verification:** edge vs level (a rewrite of an approved NF-e does not re-fire); status-first idempotency; every status branch; MD5 encoding vector.
- **Does NOT:** upload EPEC-only NF-e; schedule anything itself.

### Step 15: Easy Ship scheduling + on-demand ZPL label — PRE

- **Gate:** `etiqueta: 'fetch'`. **Trigger:** Cloud Task from step 14's acceptance (D12, automatic), Cloud Task from the order import whenever it reads an order ready to schedule (an NF-e uploaded by hand in Seller Central), and HTTP from checkout (print and reprint). **Docs:** [LATAM, retired] (`evidence/latam-dba-review.md`); M:easyShip_2022-03-23.json; D:tokens-api; D:get-tax-information step 5.
- **What the "label link" is.** It is `printableDocumentsUrl` from `createScheduledPackageBulk`, a zip that lives ~3 minutes. There is no separate "get label" operation for BR (`getScheduledPackage` carries no document field), and the link is never stored because it expires. For an order that is **already scheduled**, the same call **does not reschedule**: it returns the existing schedule plus a fresh link **[LATAM, retired] + [operator]: this is how reprinting works in production today**. Fetching the link therefore needs nothing but that call.
- **Scheduling (automatic, once, D12):** the queue `processAmazonEasyShipSchedule`, fed by those two entries, on order-level `ACCEPTED`:
  1. RDT: `POST /tokens/2021-03-01/restrictedDataToken {restrictedResources: [{method: 'POST', path: '/easyShip/2022-03-23/packages/bulk'}]}`.
  2. `POST /easyShip/2022-03-23/packages/bulk {marketplaceId, orderScheduleDetailsList: [{amazonOrderId}], labelFormat: 'ZPL'}`: ONE order per call, slot chosen by Amazon. The link in the response is discarded.

  No pedido field is written: step 7 mirrors the schedule from Amazon's package status at the order's next import.
- **How the ERP knows it can go straight to the label:** the live `getOrder`, through step 7's fold: `PENDING_PICK_UP` / `PENDING_DROP_OFF` ⇒ fetch the label, whatever the invoice status; `PENDING_SCHEDULE` with the same read's order-level `tax.taxInvoicing.invoiceStatus = ACCEPTED` ⇒ the same call schedules. No new flag or collection is added.
- **Printing and reprinting (checkout):** `POST /api/marketplace/amazon/etiqueta {pedidoId}`, with `PERM.frete.read`, plus `PERM.frete.write` when the call would schedule:
  - **already scheduled** ⇒ just fetch the link: RDT + the same bulk call, download the zip **inside the request**, return exactly one ZPL entry. No NF-e upload and no new schedule; one live `getOrder`, one pedido read and one `nfev4` listing per print;
  - **not scheduled yet, NF-e `ACCEPTED`** ⇒ the same call schedules and returns the link;
  - **NF-e not accepted yet** ⇒ 409 `AGUARDANDO_NFE`, its `motivo` keyed on the order-level invoice status: `nfe-em-processamento` (the step-14 chain is still running; reprint later), `nfe-recusada-pela-amazon` or `nfe-nao-enviada` (see the pedido's NF-e aviso).
- **No label is stored (D12, amended):** no `Arquivo`, no Storage object, no retention question.
- **Rule 7:** no pedido write, no lease and no schedule record. A SEQUENTIAL resubmit reads as scheduled and the queue's concurrency 1 serialises the automatic schedules; two concurrent FIRST-time calls (a print racing the task, two prints, a re-click over a cut bulk) have an undocumented outcome and no guard in code, so the print's 503 asks for a wait of about a minute, never an immediate retry.
- **Rejections:** the TASK raises `dimensoes-ausentes` / `agendamento-recusado`; the route answers 409 `RECUSADA` only and writes no aviso; the code is logged, never shown.
- **Web (PR 15-e; `apps/amazon` deploys before `apps/web`, W9):**
  - `apps/web/lib/checkout/etiqueta/providers/amazon.ts` calls `POST /api/marketplace/amazon/etiqueta {pedidoId}` and prints the returned ZPL with exact `text/plain`;
  - `FREIGHT_TIPO_CAPS.amz.canFetchLabel = true` (only that flag);
  - `'amz'` leaves `unsupportedMarketplace`.
- **Firestore:** `amazonPedidoPrecisaAtencao` avisos only (the task's raises and its resolves once the order is scheduled, the importer's resolves and its cancel seed); no pedido field, no new collection, no ruleset change.
- **Dry-run/valve:** `AMAZON_MODO_AGENDAMENTO` + canary (the dry-run checks the gates and builds the body; no bulk call). Printing an order that is already scheduled is a read of an existing schedule, but it still goes through the valve because bulk is a write endpoint.
- **Verification:** gates refuse before `ACCEPTED`; the zip is downloaded within the request; exactly one ZPL entry extracted; a resubmit reads as scheduled (C3); `MissingPackageDimensions` ⇒ 409.
- **Does NOT:** store labels; choose slots; patch catalog dimensions; reschedule (Seller Central); request PDF.

### Steps 16, 18, 19: DROPPED (§4.24) · Step 17: returns/claims — POST, folded into P4

### Step 20: `int_frete` binding for `'amz'` — PRE

- `VINCULO_INT_FRETE_CONTA` gains the Amazon row (back-ref `contaAmazonContaFreteAmazonOuterRef`).
- A conta trigger materialises or deactivates the conta's `'amz'` `int_frete` via `intFreteContaSync`.
- A one-shot adoption script (`tools/migrations`, in the shape of Shopee's `migrate:shopee-int-frete`) adopts the migrated docs (W12).
- **Firestore:** `int_frete` + its index. **Verification:** adoption dry run reports zero duplicates.
- **Amendment (2026-10-20, PR 20-a):**
  - The trigger is `onIntegracaoAmazonChanged` in the `amazon` functions codebase (its first Firestore trigger, the fourth `onDocumentWritten` on `integracao/{integracaoId}`), reconciling through the app's one binding `syncIntFreteAmazon` (`apps/amazon/lib/amazon/frete/intFrete.ts`, zero options). It makes no Amazon call and binds no secret.
  - The index is `int_frete (tipo, contaAmazonContaFreteAmazonOuterRef, ativo, dataCadastro DESC)`, the twins' 4-field shape.
  - A newly materialised doc is `amz-<integracaoId>` (rule 7 tier 0); a migrated doc keeps its legacy id and is adopted by the back-ref.
  - No ruleset change: `int_frete` is outside rules-gen's validator whitelist, and both generators leave both rulesets and snapshots unchanged.
  - Order in the window: W12 runs after the import and once the index is READY, and `functions:amazon` deploys only after W12's clean second dry run.
- **Amendment (2026-10-21, PR 20-b):** the W12 pass is `migrate:amazon-int-frete` (`tools/migrations/src/2026-10-amazon-int-frete/`, the shared `intFreteAdocao` pass bound to the Amazon row with zero options, no `mapa` audit); runbook `tools/migrations/amazon-int-frete.README.md`.

### Step 21: `apps/web` — PRE, piecewise

- `/canais/amazon` becomes a TableView (replacing `CanalCapsPanel`).
- **The conta screen:** connect button (OAuth), status/aviso panel, intermediador fields (`cpf_cnpj`, `idCadIntTran`), freight tab.
- **Link UI (21-link):** a single-SKU link on the conta screen; "Vincular" on an unbound order line (the incidente and the pedido screen); an unlink in the produto's Amazon link list, refused while another link names it as parent. No job and no link editor in the produto form. *(Amended 2026-12-03, D18.)*
- **Estoque and preço row providers** in `apps/web/lib/marketplace/{estoque,preco}/registry.ts`, gated off the caps row.
- **The etiqueta provider** is built in step 15 (PR 15-e: `providers/amazon.ts`, its copy over the label route's codes and motivos, and the `amazonClient` dep).
- `selling_partner_id` is shown read-only (server-owned).

### Step 22: Deploy isolation, rosters, settle `reclamacoes`, flip `implementado` — PRE

- *(Amended in step 3, PR 3-d: the deploy plumbing — `firebase.amazon.deploy.json`, `prepare-deploy.mjs` and the `tools/deploy-env` preflight row — the codebase rosters (`tasks-invoker-inventory`, `runtime-deps-pinned`, `functions-export-names`) and the root `CLAUDE.md` manifest counts shipped with the functions codebase in step 3. The nested manifest's `firebase-admin` / `firebase-functions` pins follow the catalog exactly (14.5.0 / 7.4.0 today, the root `CLAUDE.md` exact-pin bump rule), never the 14.2.0 / 7.3.2 this step named before.)*
- What stays here: the App Hosting rosters and the remaining root `CLAUDE.md` counts (App Hosting apps, codebases, lanes).
- Capture C6 settles `reclamacoes`, then `implementado: true` and `registriesAlinhadas.test.ts`.

### P1–P3: POST-cutover

- **P1:** (2026-12-03, D18: not now; the daily reconcile already finds gone listings) listing and product notifications. EventBridge `LISTINGS_ITEM_STATUS_CHANGE`, `LISTINGS_ITEM_ISSUES_CHANGE` (payload 2023-12-13; 1.0 was removed) and `LISTINGS_ITEM_MFN_QUANTITY_CHANGE` (fires on our own patches too: filter the echo) → a rule → an API destination → the step-3 receiver.
- **P2:** automated LWA secret rotation (`rotateApplicationClientSecret`, grantless, plus the "Application Client New Secret" SQS row in Developer Central).
- **P3:**
  - "create produto from listing" import mode — not needed (2026-12-03, D18: the catalogue is ERP-first);
  - Finances fees;
  - B2B price;
  - External Fulfillment evaluation (the documented alternative path for BR DBA);
  - the DPP retention purge.
- **P4: refunds and returns, done properly** (⏸ an in-depth discussion with Lucas first; requested on 2026-10-14).
  - **Why:** before the cutover, D17 can only *infer* a refund or return from the order data (a zeroed `SHIPPED` order, a line `cancellation` block, a return-type package status), because Orders v2026 has no refund or return status. That inference protects the stored items and values, but it does not tell the ERP *what* happened: which items, how much was refunded, whether the goods came back.
  - **Sources to explore** (all documented, all deferred; none is in the pre-cutover slice):
    - **Finances API v2024-06-19** `listTransactions` with `relatedIdentifierName = ORDER_ID`: refund transactions per order (the v0 event operations, with `RefundEventList`, are removed 2027-08-27);
    - the **`TRANSACTION_UPDATE`** notification (SQS): a new transaction posted to the seller account, which can ride the step-3 relay and receiver;
    - **MFN returns reports** (`GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE` and siblings: return reason, refund amount, A-to-z flag; BR availability undocumented);
    - the **External Fulfillment Returns API** v2024-09-11 (`listReturns`/`getReturn`, read-only; BR eligibility undocumented; the same check settles `reclamacoes`);
    - the Orders v2026 signals D17 already reads (`cancellation`, `packages[].packageStatus`);
    - seller-issued refunds through the `POST_PAYMENT_ADJUSTMENT_DATA` feed, if Lucas wants the ERP to issue them.
  - **ERP side to design together:**
    - the pedido estado and pagamento status for a partial or full refund;
    - the return NF-e (devolução), which needs the original stored values D17 keeps;
    - stock re-entry when the goods come back;
    - the aviso and operator flow.
  - **Captures first:** one refunded order and one returned order, read before and after, from the Orders, Finances and returns sources.
  - **Outcome:** an explicit refund/return signal replaces D17's "zeroed `SHIPPED` order" inference; the keep-stored rule stays.

### 4.23 Request budget (D8 volumes; default usage plans)

| Flow | Calls/day |
|---|---|
| Backstop `searchOrders` (every 15 min) | 96 (bucket ≈ 480/day sustained) |
| `getOrder` (≈ 3–5 changes × 50 orders, plus ≈ 150–300 for Easy Ship: the scheduling task and each print) | 300–550 at 0.5 rps |
| NF-e: status + submit + status checks | ≈ 50 × 4 at 1.133 rps |
| Easy Ship: RDT + bulk (schedule once + each print) | ≈ 200–300 at 1 rps |
| Stock deltas (5-minute tick: patch + one read-back 6 min later) | ≤ 30 SKUs per tick as patches (a `getListingsItem`, a `patchListingsItem` when the value differs, the read-back), so ≤ 8,640 patch tasks/day from the tick alone; a busy tick's 31–3,000 SKUs go as one delta feed instead (⌈n / 20⌉ `searchListingsItems` + the feed calls): ≈ 10–40 delta feeds on an ordinary day and ≈ 50–150 on a heavy one, estimated with best-case feed cycles and unmeasured until W8 |
| Daily stock reconcile (03:44) | ⌈SKUs / 20⌉ `searchListingsItems` (≈ 1,000 at ≥ 220 ms apart, ≈ 4 min) + one `getListingsItem` per search miss + the drift 20 min later as patches (≤ 30) or as block feeds of at most 50 drift blocks (≤ 15,000 messages) each |
| Full stock push (≈ 20,000 SKUs: the reconcile under `*`, or forced) | its drift as block feeds of ≤ 15,000 messages (two at ≈ 20,000), each: document + upload + `createFeed` + status polls + report, sent one after the other through the lease (vs ≈ 67 min of patches) |
| Price, per produto (manual) | ≈ 3 calls per SKU *(amended in step 13: one `getListingsItem`, at most one `patchListingsItem`, and one read-back `getListingsItem` 15 min after an `ACCEPTED` patch, with at most one re-send; at most 30 SKUs a push)* |
| Price, bulk (manual) | 1 listings report + 1 feed *(amended in step 13: the conta's price run instead: ⌈SKUs / 20⌉ `searchListingsItems` (≈ 1,000, ≥ 220 ms apart) + one `getListingsItem` per search miss, then the drift as at most 30 price tasks or as block feeds of at most 9,000 messages each, one after the other through the price lease, each read back by its processing report)* |
| Listing link (single SKU or "Vincular") | one `searchListingsItems` per link, plus one `getListingsItem` on a miss (when the SKU has a path) or for a SKU a search cannot carry; one `getOrder` per "Vincular" re-import; no report *(2026-12-03, D18: no link job)* |
| Product type definition (step 10: the editor opens a type) | none while the stored copy is under 24 h old; else one `getDefinitionsProductType` (a second after the forced refresh on a 401/403) and, only when no stored copy has its checksum, one download of the schema behind its pre-signed link; counted per (conta, product type, parentage). The operation's limit, 5 rps with a burst of 10, is shared by every type and parentage of the conta (Amazon applies it per selling partner and application) |
| Product type search (step 10) | one `searchDefinitionsProductTypes` per request (a second after the forced refresh), never cached or stored; its own 5 rps with a burst of 10, shared the same way |
| Live read of the editor (step 11: a family already on Amazon opens) | per 20 SKUs: one `searchListingsItems`, plus one `getListingsItem` per SKU the search missed (≥ 220 ms and ≥ 334 ms apart inside one request, one request at a time per instance); a family of 100 variations is 6 requests, so 6 searches. Never cached |

*Publishing (steps 10–11, built before the cutover behind an OFF valve, 2026-12-03, D18): their rows are added by their own plans.* *(Amended in step 10: its two rows are above. Amended in step 11: the live read's too.)*

**Queues** (starting points; the step plans confirm): a reads queue for intake (and the "Vincular" re-import); per-operation write queues, one per flow (stock, price, NF-e — `processAmazonNfeUpload`, step 14 — and agendamento — `processAmazonEasyShipSchedule`, step 15, with `minBackoff 60 s`), each with `maxConcurrentDispatches: 1` (Amazon's rate limits are per operation and Cloud Tasks' per queue, so one shared writes queue would let a stock run starve invoices); a feeds queue for the step-12a result polls; `minBackoff 10 s`, `maxBackoff 300 s`. `AmazonThrottleError` throws. Feeds stay below the limit of 5 `JSON_LISTINGS_FEED` per 5 minutes: at most one stock feed and one price feed in flight per conta. *(Amended in step 12: the stock queue is `processAmazonStockPatch` (concurrency 1, 2/s, 300 s); the jobs queue `processAmazonListingsJob` (concurrency 1, 1/s, 540 s, 1 GiB) carries the reconcile's walk pages and every feed send, result rung and recovery; consecutive stock submissions are ≥ 120 s apart, so stock alone stays at most half of the feed limit and step 13's price feeds must keep to the other half.)* *(Amended in step 13 (Lucas, 2026-11-23): price has no queue of its own: its per-SKU tasks, run pages and block batches ride the jobs queue `processAmazonListingsJob`, so the codebase keeps five queues; consecutive price submissions are ≥ 300 s apart.)*

### 4.24 Dropped steps, with the `'nao'` or decision that dropped them

| Step | Dropped by | Note |
|---|---|---|
| 8 Stuck-reservation release | Amazon cancels | `ORDER_CHANGE` / backstop → step 5 |
| 16 Chat / Q&A / post-sale | `perguntas: 'nao'`, `mensagensPosVenda: 'nao'` | `origensConversa: []` |
| 18 Tabela de medidas | `tabelaDeMedidas: 'nao'` | — |
| 19 Kits virtuais | `kitVirtual: 'nao'` | ERP-computed kit quantity in step 12 |
| Template step 4 missed-feed replay | no replay feed in SP-API | the cursor + SQS retention + DLQ |
| Sweep tiering | settled in step 12 (D8) | deltas every 5 minutes + one daily reconcile at 03:44, no tiers and no monthly force-all: every send compares the ERP quantity with Amazon's live one |

**Deferred by decision (POST, D3):** step 17 (folded into P4) and P1–P4. Steps 10–11 are built before the cutover, mock only, behind an OFF valve, and go live after it *(2026-12-03, D18)*.

### 4.25 Execution order to reach cutover parity (stacked draft PRs; each step's Phase-3 plan approved first, D15)

1. **PR 0:** this plan + evidence, opened only after Lucas approves (D14).
2. **Step 0** (L1–L9).
3. **Step 1a → step 1** (PR a package + guard; PR b scaffold + rosters).
4. **Steps 2 + 2b + 21-conta.**
5. **Steps 3 + 4** (receiver, pipeline, backstop, CI lane).
6. **Step 20.**
7. **Steps 5 + 6 + 7** (captures C1 first). *(Amended 2026-10-27: built and merged without the captures; the capture-dependent defaults are validated later, tracked on #1923; see step 5's amendment.)*
8. **The listings discussion (D18, held 2026-12-03)**, then **steps 9 + 9b + 21-link** (order items need links). *(Amended 2026-11-30: 9b built ahead of D18.)*
9. **Step 14 → step 15 + 21-etiqueta.** *(Amended: no capture gates a merge (the 2026-10-27 precedent), and this item runs before item 8 (Lucas, 2026-11-04).)*
10. **Step 12a** (feed infrastructure), then **step 12 + 21-estoque.** *(Amended: runs before item 8 and does not depend on 9b (Lucas, 2026-11-10); 21-estoque rides `integracoesComProduto`, so it waits for 9b.)*
    *(Amended 2026-11-30, step 9b: the first per-produto push from `/produtos` against the window's data also waits for W11's missing-anchor census.)*
11. **Step 13 + 21-preço** (the bulk path reuses 12a). *(Amended: runs before item 8 and does not depend on 9b (Lucas, 2026-11-10); 21-preço waits for 9b.)*
    *(Amended 2026-11-30, step 9b: the first per-produto push from `/produtos` against the window's data also waits for W11's missing-anchor census.)*
12. **Step 22** (capture C6).
13. **The window** (§5).

*Beside the path (2026-12-03, D18): the W11 census (`migrate:amazon-integracoes-com-produto`) and its rehearsal on the production copy; steps 10–11, mock only, behind an OFF valve.*

### 4.26 Amazon write inventory (every write → valve → dry-run → read-back)

None of these writes is exercised by this code before the window. Each one's first real write is a canary.

| Amazon write | Step | Valve (+ canary list) | Dry-run diff against | Read-back |
|---|---|---|---|---|
| `patchListingsItem` `fulfillment_availability` | 12 | `AMAZON_MODO_ESTOQUE` | `getListingsItem` `fulfillmentAvailability` | the same, once, 6 min after an `ACCEPTED` patch (none for a reconcile patch) |
| `JSON_LISTINGS_FEED` (stock `PATCH` messages) | 12 + 12a | `AMAZON_MODO_ESTOQUE` (feeds only under a canary list of exactly `*`) | the whole feed document vs the live read its build made (the reconcile walk's `searchListingsItems`, or a delta feed's own) | the processing report + the next daily reconcile |
| `patchListingsItem` `purchasable_offer` | 13 | `AMAZON_MODO_PRECO` *(amended in step 13: + `AMAZON_CANARIO_PRECO`; the preview flag `AMAZON_PRECO_SO_VALIDACAO` makes it a `VALIDATION_PREVIEW`)* | `getListingsItem` `attributes.purchasable_offer` | the same + issues *(amended: once, 15 min after an `ACCEPTED` patch, bound to that send, with at most one re-send of the same offer)* |
| `JSON_LISTINGS_FEED` (price `PATCH` messages) | 13 + 12a | `AMAZON_MODO_PRECO` (feeds only under `*`) *(amended in step 13: never under the preview flag)* | the feed document vs the report price + `ultimaOfertaEnviada` *(amended: the whole document, built at send time from the run's parts, vs the live read the run's pages made)* | the processing report + sampled `getListingsItem` *(amended: the report with each member's issues, `report.includedData: ['issues']`; no sampled read)* |
| `submitInvoice` (Delivery by Amazon) | 14 | `AMAZON_MODO_NFE` | `getInvoiceStatus` | `getInvoiceStatus` |
| `createScheduledPackageBulk` (schedule, and each label fetch) | 15 | `AMAZON_MODO_AGENDAMENTO` | the gates (status, invoice `ACCEPTED`) | `getOrder` PACKAGES (step 7) |
| `createDestination` / `createSubscription` | W5 | manual, by a person | — | `getSubscription` |

*(2026-12-03, D18: steps 10–11 add `putListingsItem` (creation only) and `patchListingsItem` (edits), each behind its own OFF valve with a `VALIDATION_PREVIEW` dry run; their plans add the rows.)*

---

## 5. Migration-window items (rule 8: surfaced, NOT done)

Each item below becomes an issue **only after Lucas says yes to opening it**. That is a separate yes from approving this plan (D14). Each is labelled `needs-migration-window` + `task:ops-deploy` and linked from **#1208**, in ADR 0013 phase order. Agents never run any of these.

1. **W1: secrets + redirect URI.**
   - **Phase:** 0.
   - **Action:** in the new project's Secret Manager, put the LWA client id and secret, `AMAZON_RELAY_SECRET` (the same value also goes to AWS Secrets Manager for the relay; `AMAZON_RELAY_PREVIOUS_SECRET` only during a rotation) and `AMAZON_OAUTH_STATE_SECRET`. Register the new redirect URI (custom domain) on the app.
   - **Verify:** the routes boot.
   - **Why:** the backend cannot start without them, and the redirect URI must exist before W5.
2. **W2: the AWS relay stack.**
   - **Phase:** 0.
   - **Action:** from `infra/amazon-relay/`, the owner runs `cdk deploy` with the receiver's custom-domain URL as context and the relay key already in Secrets Manager (D16). It creates the queue, DLQ, Pipe, Connection, API destination and alarms.
   - **Verify:** the stack is green, and a test message put on the queue reaches the receiver (200).
   - **Why:** nothing flows until W5, so it is safe early. A custom domain means no retarget later.
3. **W3: delete the legacy token subcollection from the migrated docs.**
   - **Phase:** 2, after the import and before Phase-3 traffic.
   - **Action:** a `tools/migrations` script deletes `integracao/*/tokenoaut/*`. Dry-run, apply, then a second pass reports 0.
   - **Why:** those docs hold a live refresh token, and nothing in the new app reads them.
4. **W4: pause every legacy Amazon background writer at the freeze.**
   - **Phase:** 1.
   - **Action:** pause the legacy order-poll scheduler, the stock fan-out, the feeds/scheduling/products queues and the NF-e trigger.
   - **Verify:** the legacy scheduler jobs' state and the legacy queues' state, plus a zero task count on each queue; never "no legacy Amazon call is logged" (a quiet day proves nothing).
   - **Why:** they write to **Amazon** (stock, scheduling, invoices), not only to Firestore. Leaving them running makes two writers.
5. **W5: connect + subscribe.**
   - **Phase:** 3 step 4.
   - **Action:** set `AMAZON_CHAMADAS=on` and roll out. Connect the conta (OAuth, `version=beta`). Then `createDestination` (the SQS ARN; grantless, scope `sellingpartnerapi::notifications`) and `createSubscription ORDER_CHANGE` (payloadVersion 1.0) and `createSubscription FEED_PROCESSING_FINISHED` (step 12a), both to the same SQS destination.
   - **Verify:** `getSubscription` lists both subscriptions, and the next order change arrives as `origem: 'push'`.
   - **Links (2026-12-03, D18):** the link routes answer the read switch's 503 until this item; the relinks W11 lists are made right after it.
   - **Why:** a subscription before the legacy is off would deliver orders into a system that must not yet act on them.
6. **W6: switch off the old product-notification path.**
   - **Phase:** 4.
   - **Action:** disable the old EventBridge rule and forwarder; delete the old listing subscriptions *(2026-12-03, D18)*.
   - **Why:** after the legacy is off, those events fail against a dead endpoint.
7. **W7: seed the backstop by look-back.**
   - **Phase:** 3.
   - **Action:** set `AMAZON_POLL_LOOKBACK_H` to cover the freeze plus a margin.
   - **Verify:** every Amazon order since the freeze has a pedido.
   - **Why:** it is idempotent by the deterministic ids.
8. **W8: valves.**
   - **Phase:** 4.
   - **Action:** per flow (estoque, preço, NF-e, agendamento): `dry-run` → canary → `on` → `*`. The first full stock push (≈ 20,000 SKUs) is the first daily reconcile under `*` (its drift as block feeds of ≤ 15,000 messages each, so two, unless the systemic zero guard stops the send), first as a dry-run (each feed document diffed against the reconcile walk's live read, never the listings report) and only then submitted, once the canary list is `*`. *(Amended 2026-12-08: the stock canary list becomes `*` only after W11's clean second dry run.)*
   - **Verify:** the run-start log line, then the dry-run diffs, then clean read-backs; for the first feed, its processing report (errors per SKU) and the post-feed catch-up count.
   - **Price** *(amended in step 13)*: only after 21-preço's `apps/web` is deployed (its conta button and per-produto dialog are the price routes' only client), each flag or valve change being a functions redeploy: (1) `dry-run` + `*` and a conta run: its page lines, its decision line (the mass-decrease stop included) and every batch's dry-run line; (2) the preview flag `AMAZON_PRECO_SO_VALIDACAO=1` with `on` and a canary LIST of 2–3 SKUs, never `*`: preview tasks only, nothing persisted, the first canary previewed with its live `productType` (previewing it with the `PRODUCT` fallback as well is a one-line code change and a functions redeploy: decide before the window whether to run it); (3) the flag removed, then real canary pushes, each checked by its 15-minute read-back line and the live offer; (4) `*` and the first full run with `baixarPreco: false`, so no decrease goes out unreviewed. Its batch 0 is the first price feed, the first test of a feed message's `productType`: once the status route shows it submitted (`feedEmCurso.estado` `enviado`), cancel the run, which stands every later batch down (batch 1 can otherwise take the lease as soon as batch 0's report frees it), then read batch 0's outcome where the refusals land: its result line, its record `feedsAmazon/{contaId}_{feedId}` (`resultado.invalidas`, `resultado.erros`), the members' `envioPrecoAmazon` (`recusado`) and the conta aviso `preco-recusado-pela-amazon`. The status route shows only each batch's end, and a DONE report is `concluido` however many of its messages were refused. A new run (diff-based) then sends the rest. *(Amended 2026-11-30, step 9b: its per-produto canaries wait for W11's missing-anchor census; the conta-level run does not ride the anchor.)*
   - **Why:** there must be no dual writer to Amazon.
9. **W9: deploy in order.**
   - **Phase:** 0/3.
   - **Order:** indexes → rules → the `amazon` functions codebase (`firebase deploy --config firebase.amazon.deploy.json --project <new>`) → `apps/amazon` App Hosting (with the real `AMAZON_TASKS_REGION`) → `apps/web`. *(Amended in step 13: unchanged; the price kinds ride it. The parts' `divergenciasPrecoAmazon` TTL goes with the indexes, before `AMAZON_CHAMADAS=on` with the price valve not `off`; `functions:amazon` (its jobs handler accepts `preco-sku` and `preco-pagina`, its daily root runs the price step) goes before the `apps/amazon` rollout, whose price routes enqueue those kinds (an older jobs handler would drop an unknown kind with one ERROR line behind the route's 200 or 202); `apps/web` (21-preço) last.)*
   - **Why:** on Enterprise a missing index full-scans and bills; an enqueue against a queue that does not exist yet is dropped while the route answers 200.
10. **W10: intake smoke + first label.**
    - **Phase:** 4.
    - **Action:** one real order goes SQS → Pipe → receiver → task → pedido (ids, links, payment, `freteInicial`). Then the first DBA NF-e upload and label on a canary order.
11. **W11: `integracoesComProduto` + link-doc census** (repair rules decided 2026-12-03, D18: link repairs are made by hand with step 9's link and unlink).
    - **Phase:** 3, after `functions:amazon` (W9) and the Mercado Livre reconcile, before W5.
    - **Action:** dry run, `--apply` only if its gate says `BLOQUEIA`, dry run again (runbook `tools/migrations/amazon-integracoes-com-produto.README.md`). `--apply` adds the missing Amazon contas to the arrays and writes nothing else. The dry run also produces the operator repair list (duplicates, children carrying the parent's ASIN or SKU, broken parent pointers), worked by hand beside the path:
      - `pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <new>`
      - `pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <new> --apply`
      - `pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <new>`
    - **Verify:** the second dry run's gate line says `PASSA`. W8's stock `*` waits for it, and so does the first per-produto Amazon push from `/produtos` (21-estoque, 21-preço; step 9b). No repair row gates either; two counts are settled first (the runbook's step 4).
    - **Why:** an import fires no triggers.
12. **W12: `int_frete` adoption pass** (step-20 script).
    - **Phase:** 2, before the functions deploy.
    - **Order:** after the import; after `int_frete (tipo, contaAmazonContaFreteAmazonOuterRef, ativo, dataCadastro DESC)` is READY (W9's index phase); before `functions:amazon`, which waits for this item's clean second dry run.
    - **Action:** report-only, dry run, `--apply`, dry run again (runbook `tools/migrations/amazon-int-frete.README.md`):
      - `pnpm --filter @delfrance/migrations migrate:amazon-int-frete --project <new> --report-only`
      - `pnpm --filter @delfrance/migrations migrate:amazon-int-frete --project <new>`
      - `pnpm --filter @delfrance/migrations migrate:amazon-int-frete --project <new> --apply`
      - `pnpm --filter @delfrance/migrations migrate:amazon-int-frete --project <new>`
    - **Verify:** the second dry run reports **0 contas com escrita planejada** and no `duplicados` / `nao-canonico` / `compartilhado` row; one active `amz` doc carries each active Amazon conta's canonical back-ref.
    - **Why:** an import fires no trigger, so no imported conta reaches `onIntegracaoAmazonChanged`; the trigger has no tolerant scan; an earlier run is superseded by the legacy app's own later writes. A `duplicados` STOP is resolved by a person (the runbook's procedure: keep the doc the pedidos reference, else the lowest doc id; null the back-ref AND set `ativo: false` on every other twin; never delete).
13. **W13: rotate the LWA client secret.**
    - **Phase:** 4, after the new integration's calls succeed.
    - **Action:** rotate in Developer Central; update the new project's secret.
    - **Why:** the legacy's copy stops working after the 7-day grace. Do **not** revoke the app authorization (D10).

---

## 6. Definition of ready: checklist

- [x] Caps row drafted; every `'sim'`/`'nao'` cites a doc or model path (§1, `evidence/caps-verify-result.md`).
- [ ] `reclamacoes` settled (capture C6) before step 22.
- [x] Every dropped step listed with its `'nao'` or decision (§4.24).
- [x] `estoque.protocolo` decided: `'feed-assincrono'` for bulk (~20,000 SKUs) with per-SKU patches for deltas, and the plan contains the submission-record + result-poll step no channel here has written (step 12a), including the feed-vs-patch ordering guard.
- [x] All AWS-side code is TypeScript in the repository (`infra/amazon-relay/`, D16); nothing lives only in the AWS console.
- [x] `assinaWebhook: 'sim'` with its Amazon meaning written in the row, and the receiver fails closed (step 3).
- [x] Legacy corpus checked: `prodAmazon` (mixed ids), `tokenoaut`, the `'amz'` `int_frete`, the produto denorms and the two deterministic ids constrain the port. **No order mirror exists, and none is invented** (§3).
- [x] Decisions D1–D18 recorded, with the vetoable orchestrator calls (§2.1).
- [x] Every Amazon write has a valve, a canary, a dry-run and a read-back (§4.26).
- [x] The PRE/POST split is explicit on every step (§4.i).
- [ ] This plan approved by Lucas (PR review).
- [ ] Tracker + step issues opened (D14, after approval).
- [ ] L1 roles confirmed; L4 AWS access; L6 redirect-URI domain.
- [x] The listings discussion held (D18) before the step-9 plan (2026-12-03).

---

## 7. Questions still open for Lucas (not decided above)

1. **`faixaDePrecoAmazon` v1:** `minimo` = the promotional list when > 0, else the normal price, and `maximo` = the normal price. Is that the range you want until the new price-range model exists? **Answered (Lucas, 2026-11-10): as proposed** (`our_price` = the normal list, `minimo` = the promotional list when > 0 else the normal price, `maximo` = the normal price; only this function changes when the price-range model arrives).
2. **Reservations:** keep PENDING Amazon orders reserving ERP stock (the current behaviour), or reserve only from UNSHIPPED? **Answered (Lucas, 2026-11-10): PENDING reserves and CANCELLED releases, as step 5 ships** (no code change).
3. **Pickup rescheduling:** is it acceptable that rescheduling a DBA pickup stays in Seller Central (there is no documented BR API for it)? **Answered: it stays in Seller Central, a default kept on 2026-10-22.**
4. **Listings (D18):** the known problems of the legacy listing flows, and the best way to handle each one. To be discussed when we reach step 9, before any listing step plan is written. **Answered 2026-12-03:** every recommended default, with D2 amended (no bulk link job before the cutover); steps 10–11 are built now behind an OFF valve and go live after the cutover.
5. **Refunds and returns (P4):** how the ERP should detect and handle them properly, beyond D17's interim inference. To be explored in depth after the cutover.

---

## Appendix: evidence files

All of them live under `.master_plans/amazon/evidence/` and are derived from Amazon's public documentation and models:
- `survey-a-auth-roles-sandbox.md`: LWA, app types, roles, RDT, limits, sandbox, DPP/AUP, official MCPs.
- `survey-b-notifications-aws.md`: Notifications API, the type table, `ORDER_CHANGE`, delivery semantics, EventBridge API destinations and Pipes, the transport comparison.
- `survey-c-orders-v2026.md`: Orders v2026-01-01 vs v0, the field inventory, Easy Ship status, the migration guide, sandbox cases.
- `survey-d-nfe-easyship.md`: every invoice path, invoice status, Easy Ship v2022-03-23, self-ship, events.
- `survey-e-listings-stock.md`: Listings Items, Feeds, reports, families, listing notifications, Catalog, MLI, bundles, pausing.
- `survey-f-price-finance-messaging.md`: price, payments, Finances, Messaging, returns, Product Type Definitions, tax data.
- `gap-easyship-br.md`: every official mention of BR Easy Ship/DBA; External Fulfillment; RDT.
- `gap-seller-auth.md`: seller id, the authorization workflow, revocation, one app vs two.
- `caps-verify-result.md`: the adversarial per-field verification.
- `latam-dba-review.md`: the retired LATAM DBA page, claim by claim.
- `amazon-doc.mjs`: reads the official models and prints an operation, a definition, the sandbox examples or a notification schema. It caches under an ignored `./cache/`.

Operator decisions, the legacy surveys and every legacy-code finding live in the gitignored `.private/amazon/`.

### Critical files for implementation

- `packages/schemas/src/shared/marketplace.ts` (caps row) + `marketplace.test.ts`
- `packages/schemas/src/integracao.ts` (`credenciaisIntegracaoSchema`, `serverOwnedFields`, cascade)
- `packages/schemas/src/produto/collection/amazonLink.ts` (`produtoAmazonLinkSchema`)
- `packages/data/src/admin/notifications/pipeline.ts` (`defineNotificationPipeline`) + `apps/shopee/lib/shopee/notificacoes/orderBackfill.ts` (cursor precedent)
- `packages/data/src/admin/oauthState/` (signed single-use state)
- `packages/schemas/src/nfeEnvioCanal.ts` (`decideNfeUploadTransition`, `extractTpAmb`) + Shopee's `onNfeAprovadaShopee.ts`
- `packages/schemas/src/shared/frete.ts` (`FREIGHT_TIPO_CAPS.amz`, `INTEGRACAO_FRETE.amazon`) + `apps/web/lib/checkout/etiqueta/`
- `packages/schemas/src/intFrete.ts` (`VINCULO_INT_FRETE_CONTA`) + `packages/data/src/admin/frete/intFreteContaSync.ts`
- `packages/data/src/admin/estoque/` (pure stock core) + `integracoesComProduto` triggers
- `packages/config-eslint/rules/removed-plugin-contracts.test.js` (the `amazon-sp-api` guard move)
- `infra/amazon-relay/` (new: the AWS CDK app in TypeScript, D16) + `pnpm-workspace.yaml` (the new workspace glob)
