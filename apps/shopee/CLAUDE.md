# apps/shopee — CLAUDE.md

API-only Next.js app for the **Shopee Open Platform** sales channel. One App
Hosting backend per channel (ADR 0015), so its logs and deploy are isolated.
Runs on `:3009` in dev. Steps 1–22 (16 deferred) of
`.master_plans/shopee/shopee-marketplace-integration.md`. This file keeps the
rules a reader must not break; each step's design reference is the README.md
its section names, and each module's contract is its own header.

⚠️ **Step 5 is where this app started writing ERP business data** — `pedidos`,
`clientes`, `enderecos`, `incidentes`, since step 6 the
`pedidos/{id}/pagamentos` subcollection, and since step 9 the **catálogo**
itself (`produtos`, `grupoDeVariacoes`, `categorias`, `arquivos`, `prodshopee` /
`variashopee`) — so the old blanket "this app writes nothing" is no longer true
and must not be re-asserted. ⚠️ And since step 11 the app WRITES listings TO
Shopee (`add_item`, the tier/model APIs, `unlist_item`, `upload_image`), beside
the three other state-changing calls it
makes: the OAuth exchange, the token refresh and the lost-push CONFIRM. All
three matter: the `refresh_token` is single-use and rotating, and a confirm acks
a page of the 3-day queue irreversibly.

## What lives here

- `app/api/marketplace/shopee/oauth/start/route.ts` — `PERM.integracao.write`;
  **persists the attempt BEFORE returning the consent URL** (#821).
- `app/api/oauth/shopee/callback/route.ts` — the OAuth redirect target, **no
  Bearer**: verify the state → **redeem the attempt** → exchange → persist.
  ⚠️ **#1034**: the HMAC proves integrity, not single use, so a captured `state`
  would overwrite the credential for its whole 10-minute window.
  `shopeeOauthState.consume` runs BEFORE the exchange and fails as `bad_state`.
- `app/api/marketplace/shopee/conta/route.ts` — `PERM.integracao.read`; reports
  the **two clocks** separately (see below).
- `app/api/marketplace/shopee/taxonomia/**` + `lib/shopee/taxonomia/` — the
  `integracaoId`-scoped taxonomy reads; see **Taxonomy reads**.
  `app/api/health/route.ts` — `{ service: 'shopee' }`.
- `lib/shopee/env.ts` — the one reader of the **Shopee** env values, and every
  read is blank-guarded (`?.trim()` + a length check, never `??`);
  `shopeeSandbox()` is strict `=== '1'`. It is not the app's only `process.env`
  reader (Firebase credentials, CORS, the Tasks region/valve, the stock knobs
  and `functions/` read their own), so the rule covers the Shopee values only.
  `SHOPEE_VARIATIONS_PATH` is deliberately NOT shape-validated here: the
  package's `normalizeApiPath` raises `ShopeeConfigError` naming it.
- `lib/shopee/core/{shopee,credentialStore,tokenStore,respond,validationIssues}.ts`
  — the context loader, the credential store, the error→HTTP mapper and the
  Zod-path helper. ⚠️ Everything the functions bundle reaches stays
  **Next-free** — `core/{shopee,tokenStore,credentialStore,contaCache,contas,containment,validationIssues}.ts`,
  `shopeeTasks.ts` → `lib/firebase/admin.ts`, and folders such as `produtos/`,
  `nfe/` and `etiqueta/`. Under `lib/shopee/` only `core/respond.ts` and
  `etiqueta/respostaEtiqueta.ts` import `next/server`, and neither may enter a
  bundle (`tools/deploy-env/bundle-inlining.test.js` builds it in `CI test`).
- `lib/shopee/core/tokenStore.ts` — the leased access-token refresh (see **Token
  refresh** below). Its three transactions are inventoried in
  `packages/config-eslint/rules/firestore-transaction-inventory.test.js`, which
  is where the full race analysis lives.
- `lib/shopee/conta/{oauthState,shops,status}.ts` — the per-attempt record
  binding, the token-free connection oracle (`findAuthorizedShop`, plus
  `listarLojasAutorizadas`, which pages to `MAX_SHOPS_PAGES` and dedups by
  `shop_id` with FIRST sighting winning), and the conta wire shape.
- `app/api/webhooks/shopee/route.ts` — the push receiver. No Bearer, out of the
  `proxy.ts` matcher, **204 with an empty body** on every ack. See **Inbound
  push** below.
- `lib/shopee/notificacoes/{pushSignature,notificacao}.ts` — the push HMAC and
  this channel's `defineNotificationPipeline` binding: `parseNotificationBody`,
  the derived doc id, the dispatch table on **push code**, and the conta arms.
- `lib/shopee/shopeeTasks.ts` — the `processShopeeNotification` queue scheduler
  (`SHOPEE_TASKS_REGION ?? FUNCTIONS_REGION`, no default; the
  `SHOPEE_TASKS_DISABLED` valve → persist-for-the-sweep). It also owns the ONE
  transient-enqueue classifier, `enfileirarNomeandoFalhaTransitoria`: the real
  scheduler (and the stock queue's) rejects a 503/429/socket failure as
  `ShopeeTasksTransientError`. ⚠️ `TaskQueue.enqueue` is REST, so the SDK
  throws `FirebaseFunctionsError` / `FirebaseAppError` with STRING codes — never
  a gRPC status — and a deploy-shaped code (`permission-denied`, `not-found`)
  is rethrown raw. A sweep test fakes those with
  `lib/shopee/testing/falhaDeEnfileiramento.ts`, never with `grpc(14)`.
- `lib/shopee/core/contaCache.ts` — the two cached, token-free integração
  readers, `readConta` and `findIntegracaoByShopId` (a push's `shop_id` → a
  conta), plus step 20's read-free payload twin `shopIdResolvivel`.
- `lib/shopee/core/contas.ts` — `listarContasShopeeAtivas`, the ONE
  `integracao (tipo, ativo)` enumeration every per-conta sweep walks.
- `lib/shopee/core/containment.ts` — `erroContidoPorConta` (+ `isGrpcCodedError`),
  the per-conta error boundary the order backfill and the settlement sweep now
  share. It names the classes and **never** the `ShopeeError` base:
  `ShopeeConfigError` extends that base directly, so catching the base would
  swallow our own misconfiguration and turn #778 into N identical log lines and
  a green tick. Its Cloud Tasks arm is `ShopeeTasksTransientError`, never the
  SDK classes, which carry deploy errors too.
- `lib/shopee/pedidos/` — the step-5 order import: `importarPedido.ts` (the
  orchestrator), `orderIds.ts` (the deterministic pedido and item ids),
  `orderMapping.ts` + `orderFreteMapping.ts` + `orderStatusMaps.ts` (the pure
  mappers, the estado ladder and the freight seed), `itens.ts` (the lines),
  `dinheiroShopee.ts` (the money), `produtoResolve.ts` (the link → SKU
  cascade), `comprador.ts` (the buyer-capture adapter), `incidentesProduto.ts`
  (the import's incidentes) and
  `orderPedidoTx.ts` (the import's ONE transaction — step 6 adds two
  more under this same folder, see the two bullets below). See **Order import**
  below. ⚠️ `importarPedido.ts` is split in two on purpose:
  `prepararImportacaoPedidoShopee` is the READ-ONLY half (the two Shopee calls,
  the produto cascade, the mappers, the pedido and int_frete reads) and
  `mapearPreparoPedidoShopee` turns it into the four write groups;
  `importarPedidoShopee` is that pair plus the writes. The rehearsal script's
  dry-run calls the same two functions, so there is no second copy of the
  sequence to drift — and its "writes nothing" is structural, since no writer
  appears in the read-only body.
- `lib/shopee/pedidos/pagamentoMapping.ts` + `pagamentoTx.ts` — the step-6
  payment half of that same task: the pure mapper (identity, the N-docs rule,
  the forma/bandeira/parcelas folds, `valor`, `tarifas`, the status ladder, the
  dates and `cartao`) and the SECOND transaction that writes
  `pedidos/{id}/pagamentos`. ⚠️ `tarifasDeShopee` / `diarioMarketplaceDeEscrow`
  live here and are the ONE fee computation in this app — the settlement sweep
  IMPORTS them rather than re-deriving, so the two writers agree by
  construction instead of by a comparison. See **Payments and settlement**.
- `lib/shopee/pedidos/liquidacaoSweep.ts` + `liquidarPagamento.ts` — the weekly
  escrow settlement: the runner (contas, window, `page_no` paging, the per-row
  state machine, the cursor document, the parked rows) and the class-B
  transaction that stamps the pagamento's top-level `liquidacao`.
  ⚠️ `liquidarPagamentosCli.ts` is the pure CLI half, for the same
  `scripts/`-is-outside-vitest reason as `importarPedidoCli.ts`.
- `lib/shopee/pedidos/{fretePushShopee,freteShopeeMapping,freteTx,rastrearPedido,rastrearPedidoSimulacao,rastrearPedidoCli}.ts`
  — step 7's shipment half, one clause each: `fretePushShopee.ts` parses the
  three per-code push bodies into a target (`alvoDoPushDeFrete`) and builds the
  ONE shared `PacoteObservadoShopee` record from either wire page;
  `freteShopeeMapping.ts` is the PURE state model — the `LOGISTICS_*` token →
  `EstadoFrete` table with its two alias pairs, the monotone ladder and
  `estadoFreteShopeeAplicavel`, the per-package freshness policy, the diary merge
  and the N-package fold — and the only module in this app that decides what
  moves physical stock; `freteTx.ts` is the pure `preverFreteShopee` plus the
  class-B `salvarFreteShopee` that rewrites `pedidos/{id}.freteInicial`;
  `rastrearPedido.ts` is the handler the code-4/30/47 arm lazily imports (the
  cheap pedido read, the one `get_package_detail`, the transaction, the bounded
  synthetic code 3); and `rastrearPedidoSimulacao.ts` + `rastrearPedidoCli.ts`
  are the `rastrear:pedido` rehearsal's two testable halves — the dry run (the
  package-set rungs, the batched pull, the per-package and backstop predictions)
  and the pure CLI (args, the two allow-lists, the renderers, the error
  describer). See **Shipment tracking (step 7)** below.
- `lib/shopee/pedidos/{reservaTravadaMapping,reservaTravadaSweep,varrerReservasCli}.ts`
  + `lib/shopee/avisos/reservaTravada.ts` — step 8's weekly stuck-reservation
  sweep, in the same three-part shape step 7 uses.
  `reservaTravadaMapping.ts` is the PURE half — the eleven-member verdict union
  with `VEREDITOS_QUE_AVISAM`, `classificarReservaTravada` (which consults
  `estadoPedidoDeOrderStatus` and no status table of its own), the two ownership
  proofs `provaDeIdentidadeShopee` / `integracaoIdDoPedidoShopee`, and
  `idadeEmDias`; `reservaTravadaSweep.ts` is the tick (the paged candidate query,
  the four gates, the batched `get_order_detail` read, the two effects, the
  reconciliation pass and the counters); `avisos/reservaTravada.ts` is the
  FIRST producer of `TIPO_AVISO.pedidoPrecisaDecisao` plus the machine resolver
  that tipo has owed since it was declared; and `varrerReservasCli.ts` is the
  pure half of the fifth CLI. ⚠️ **The sweep writes no pedido field and runs no
  multi-document atomic write**, so it files no entry in the transaction
  inventory — which is also why none of those modules may NAME that API, even
  in a comment (the guard greps raw text). See **Stuck-reservation sweep
  (step 8)** below.
- Steps 9–20 — each folder's README is the design and each route's header its
  status codes; the rules sit in the step's own section below:
  `lib/shopee/produtos/` + `importar{,-todos/**}` (**Product import**),
  `anuncios/` + `{publicar,rascunho/**,canais,anuncio/**}` (**Publish**),
  `estoque/` + `enviar-estoque`, `precos/`, `nfe/` + `enviar-nfe`, `etiqueta/` +
  `etiqueta`, `pedidos/arranjoAutomatico*` (**Auto-arrange**), `devolucoes/` +
  `reclamacao/`, `tabelaMedidas/` + `tabela-medidas/`, `kits/`. Every function,
  trigger and queue has one row in `functions/DEPLOY.md`.
  - ⚠️ `importar-todos` reads the Tasks valve BEFORE it creates a job (503).
  - ⚠️ `publicar` is the composition root for the clock, the wait and the
    partner client, because `anuncios/` builds none.
  - ⚠️ `enviar-estoque` answers **200 even when every listing failed** (a
    per-listing refusal is DATA); oversize is refused on the DEDUPED count and
    never truncated.
  - Not every route is `integracao.*`: `enviar-nfe` is `PERM.pedido.write`,
    `etiqueta` is `frete.*` (+ `pedido.write`), and `reclamacao/*` is
    `incidenteResolucao.*`. The re-drive ladder `nfe/reenvioNfe.ts` is shared
    with the label route.
  - `functions/src/onIntegracaoShopeeChanged.ts` (step 20) converges the conta's
    `int_frete` doc (tipo `shopee`) inside its transaction, ADOPTS the legacy
    doc, deactivates and never deletes, binds no secret, and re-drives the
    shop's `sem-conta` pushes once `shop_id` resolves.
- `lib/shopee/fixtures/` — the redacted wire corpus (`__wire__/README.md`).
  **Test-only, imported by no `src` file**; a body enters it only after
  `redact`, and a `piiScan` finding never carries the value it found.
- `lib/shopee/avisos/autorizacao.ts` — one of the **eight** modules in this app
  that speak **microseconds**; every other signature is milliseconds. Raises
  `shopeeAutorizacaoExpirando` / `shopeeDesautorizado` and resolves both, and
  since step 4 it also EXPORTS the µs seam
  (`agoraUsDe` / `depsDeEscrita` / `AvisoDeps`) so the push-health producer can
  write avisos without knowing the unit — which is what keeps its own call sites
  countable rather than merely written down.

  ⚠️ **Three arrived with step 5, a fifth with step 6, two more with step 7, an
  eighth with step 8, and naming all of them is the point** — a "the ONE module
  that speaks µs" sentence that has quietly become eight is worse than no
  sentence. This is a
  list of SITES, not of
  helpers: there are still only the three conversions below (seconds → µs,
  ms → µs, and the tolerant coercion of a stored value), and a site earns a
  number here by being a place where the unit changes at all:

  1. `avisos/autorizacao.ts` (above);
  2. `pedidos/importarPedido.ts` — the single `millisToMicros(nowMs)` per run,
     handing `nowUs` DOWN as a parameter to the mapper, the transaction and the
     incidente writer. It is also the ONLY clock read on the pedido path: there
     is no `Date.now()` anywhere under `pedidos/`;
  3. `pedidos/orderMapping.ts`'s `microsDeSegundosShopee` — the ONE
     seconds → µs conversion, for Shopee's second-resolution stamps, whose
     docblock carries the `coerceToMicros` trap (that helper classifies by
     MAGNITUDE and reads a seconds value as MILLIseconds ⇒ 1970 ⇒ a watermark
     comparison that answers "older" forever);
  4. `pedidos/orderFreteMapping.ts`'s `prazoDespachoShopee` — the ONE ms → µs
     conversion, because the shared `getPrazoDespachoNoFuso` answers
     MILLISECONDS while `freteInicial.prazoDespacho` is µs. `millisToMicros`,
     never `coerceToMicros`.
  5. `pedidos/liquidarPagamento.ts` (step 6) — the settlement transaction, and
     the ONLY place the weekly sweep crosses into microseconds. It performs the
     single `millisToMicros(nowMs)` of that path — item 2's pattern exactly, one
     clock read handed DOWN, because the sweep passes `nowMs` in and holds no µs
     of its own — and it converts the INCOMING
     `get_escrow_list.escrow_release_time`, which is **SECONDS**, by CALLING
     site (3), `microsDeSegundosShopee`. ⚠️ Never `coerceToMicros` on that value:
     it classifies by magnitude, reads `1.65e9` as MILLIseconds and answers
     1970, which is a settlement watermark that says "older" for ever. It also
     coerces the STORED `ultimaModificacao` the way the readers below do.
  6. `pedidos/rastrearPedido.ts` (step 7) — the code-4/30/47 handler, and the
     ONLY clock read of the push path. It performs the single
     `millisToMicros(nowMs)` of that path — item 2's pattern exactly, one clock
     read handed DOWN, here as the `nowUs` argument of `salvarFreteShopee` — and
     it converts nothing else: the package's own stamps are site 7's.
     ⚠️ `nowMs` arrives from the pipeline's injectable clock, so there is still
     no `Date.now()` anywhere under `pedidos/`.
  7. `pedidos/freteTx.ts` (step 7) — the shipment merge, and the ONLY place a
     PACKAGE clock crosses into microseconds. The incoming
     `get_package_detail.update_time` and `ship_by_date` are wire **SECONDS**
     and cross by CALLING site (3), `microsDeSegundosShopee`, once each.
     ⚠️ Never `coerceToMicros` on either: it classifies by magnitude, reads
     `1.66e9` as MILLIseconds and answers 1970 — a per-package freshness guard
     that says "older" for ever. On the STORED side the opposite holds, and it
     coerces the pedido's own `ultimaModificacao` the way the readers below do;
     the diary's two stamps reach the same coercion through `pacoteFreteSchema`'s
     tolerant preprocess, so there is no second call site. The µs it WRITES is
     `freteInicial.pacotes[].atualizadoEm` — the SHIPMENT clock. It never writes
     `lastMarketplaceUpdate` (the ORDER clock, step 5's alone — comparing a
     package event against it is ADR 0011's cross-clock failure) and never
     ASSIGNS `freteInicial.ultimaModificacao`; ⚠️ that stored value IS carried by
     the whole-map rebuild's spread and must be, because `update()` masks at the
     top-level key and omitting it would ERASE step 5's order watermark.
  8. `pedidos/reservaTravadaSweep.ts` (step 8) — the weekly stuck-reservation
     sweep, and the ONLY clock read of its path. It performs the single
     `millisToMicros(nowMs)` of that path — item 2's pattern exactly, one clock
     read handed DOWN as `nowUs`, from which the candidate cutoff and every
     verdict-side age derive — and it converts nothing else: the live `pay_time`
     never crosses (`reservaTravadaMapping.ts` folds it to a BOOLEAN through
     `segundosShopeeUtilizaveis`, site 3's neighbour, and it is never stored),
     and the aviso writes funnel through site 1's `agoraUsDe`. On the STORED
     side it coerces `timestamp` and `marketplace.statusEm` with
     `coerceToMicros` — the migrated Shopee corpus really does hold millisecond
     ints — which is the OPPOSITE rule from site 3's wire values, and the reason
     both are numbered. ⚠️ No coercion reaches a SERVER-side filter, and none
     needs to: a ms stamp (~1.7e12) is below any µs cutoff (~1.75e15), so a
     legacy row satisfies `timestamp < cutoffUs` by construction and sorts LAST
     under `DESC`. The filter over-matches in the SAFE direction, the
     verdict-side age is honest because `idadeEmDias` reads through
     `coerceToMicros`, and the paging loop is what makes a row that sorts last
     still reachable.

  ⚠️ **Step 9 adds NO site; the list still says eight.** The produto stamps are
  `millisSinceEpoch()`, the importer converts nothing, and `importacaoMassa.ts`'s
  one default clock is a millisecond read handed down as `nowMs` — a
  `millisToMicros` under `produtos/` would be a ninth site written against a
  millisecond field.

  ⚠️ **Step 14 adds NO numbered site either.** `nfe/processarNfe.ts` and
  `nfe/reverificacaoNfe.ts` take `nowUs` from site 1's `agoraUsDe` and hand
  it DOWN; `nfe/avisoNfe.ts` writes through the same seam; the stamp is the
  fifth READER below.

  Plus **five** READERS, which declare no new conversion but have to know the
  unit:
  - `pedidos/orderPedidoTx.ts` coerces the STORED `lastMarketplaceUpdate` and
    `ultimaModificacao` through `coerceToMicros` — correct there, because the
    legacy corpus holds ms ints and ISO strings;
  - `pedidos/pagamentoTx.ts` (step 6) does the same on its own two stored values
    (the pedido's `lastMarketplaceUpdate` watermark and the pagamento's
    `ultimaModificacao`) and converts **nothing** new — every µs it writes
    arrives as a parameter;
  - `pedidos/freteShopeeMapping.ts` (step 7) declares no conversion at all — it
    is pure over values ALREADY in µs and over raw wire TOKENS — but it compares
    µs stamps and folds a µs deadline, so a reader must not be told it is
    unit-free. ⚠️ Its own test greps that source as RAW TEXT for the three
    converter names, comments included, so writing one into a comment there reds
    a test for a reason the code does not show.
  - `pedidos/reservaTravadaMapping.ts` (step 8) is PURE — no clock, no env, no
    Firestore, no wire call — and declares no conversion either, but
    `idadeEmDias` reads a STORED stamp through `coerceToMicros`, which is what
    keeps a migrated MILLISECOND pedido from reporting an age measured from
    1970. It earns no site number for the same reason `pagamentoMapping.ts` does
    not: it converts nothing it writes, and it writes nothing at all.
  - `nfe/carimboFreteNfe.ts` (step 14) — the frete stamp coerces the STORED
    `freteInicial.ultimaModificacao` through `coerceToMicros`, like the
    readers above, and takes `nowUs` as a parameter. It converts nothing new.

  **Nothing else converts anything.** A `millisToMicros` or a `coerceToMicros`
  appearing in `itens.ts`, `produtoResolve.ts`, `incidentesProduto.ts`,
  `comprador.ts`, `pagamentoMapping.ts`, `liquidacaoSweep.ts`,
  `liquidarPagamentosCli.ts`, `fretePushShopee.ts`, `freteShopeeMapping.ts`,
  `rastrearPedidoSimulacao.ts`, `rastrearPedidoCli.ts`,
  `avisos/reservaTravada.ts`, `varrerReservasCli.ts`,
  `scripts/varrer-reservas.ts`, **any of the twenty-two modules under
  `produtos/`** or any `nfe/` module but the stamp is the drift this list
  exists to prevent.
  ⚠️ `pagamentoMapping.ts` holds no converter of its own — it CALLS site (3) for
  `pay_time`, the same way item 5 does — and **`liquidacaoSweep.ts` holds no
  microsecond at all**: the sweep is pure epoch MILLISECONDS end to end, and an
  inline `* 1000` there would be an undeclared NINTH site.
  `liquidarPagamentosCli.ts` holds µs only as DISPLAY: it carries
  `escrowReleaseTimeUs` verbatim out of the prediction and renders it through
  `microsToMillis`, converting nothing that is written — so it is not a site
  either, but it is not µs-free and a reader must not be told it is.
  ⚠️ **`varrerReservasCli.ts` (step 8) holds the SAME display-only position**,
  and it is not a new numbered site: the one µs number it touches is the
  sweep's `cutoffUs`, carried verbatim out of the result and rendered through
  `microsToMillis` as `<raw> (<ISO UTC>)`. Its I/O half
  `scripts/varrer-reservas.ts` holds no conversion at all — its only clock is
  the single `Date.now()` it hands the sweep as `nowMs`, and the
  `millisToMicros` that number meets lives in the sweep, site 8.
  ⚠️ **`fretePushShopee.ts` emits wire SECONDS on purpose** — that is why the
  shared `PacoteObservadoShopee` record spells the unit into the field names
  (`updateTimeS`, `shipByDateS`) — and `freteShopeeMapping.ts` converts nothing
  at all (it is the third reader above).
  ⚠️ **The `rastrear:pedido` halves are the `pagamentoMapping.ts` /
  `liquidarPagamentosCli.ts` position, not a new numbered site.**
  `rastrearPedidoSimulacao.ts` and `rastrearPedidoCli.ts` hold no clock and no
  converter of their OWN: the first CALLS site (3) once, for the backstop's
  order clock, and the second calls it to render a wire stamp and
  `microsToMillis` to render a stored one — display only. The CLI path's single
  clock read and its single `millisToMicros` live in
  **`scripts/rastrear-pedido.ts`**, the I/O half, precisely so that neither
  tested lib module holds one; `rastrearPedidoShopee` takes the MILLISECONDS
  from there and does its own site-6 conversion, and the simulation takes the µs.
  `orderMapping.ts` additionally exports `maiorUs` and
  `vazio` (moved out of `orderPedidoTx.ts` by step 6 so both transactions can
  share them) — patch primitives that compare and test, unit-agnostic, and not
  a conversion.
- The step-3/4 sweeps — `conta/expiracaoSweep.ts`,
  `notificacoes/{lostPushSweep,orderBackfill,pushConfigMonitor}.ts` — see **The
  authorization-expiry sweep** and **Delivery backstops** below.
- `lib/shopee/notificacoes/notificacaoSintetica.ts` — the ONE builder per
  synthesized code (3, 30 and 29) plus the UTC-day stamp `carimboDoDiaUtcMs`.
  Every producer shares them, so the shape and the dedup key agree; the doc id
  still carries each tick's own clock, so each producer owes its own
  idempotence.
- `lib/shopee/avisos/pushSaude.ts` — the push-health aviso producer. It holds NO `millisToMicros`: it takes the µs
  helpers from `avisos/autorizacao.ts`, which stays the one module on the AVISOS
  path that knows the unit (the three pedido seams above are the others).
- `lib/shopee/testing/fakeDb.ts` (+ `fakeBucket.ts` for Cloud Storage) — the
  shared in-memory Firestore double, documented in its own header and body.
  ONE copy, for tests only — its one sanctioned non-test consumer is
  `scripts/reproduzir-pedido.ts`, pinned by `reproduzirPedidoCli.test.ts`; no
  `lib/shopee/**` source may import it. ⚠️ Extend it ADDITIVELY:
  an operator it was not taught **throws** rather than falling back to `===`,
  and the original `consultas` log stays byte-unchanged because three suites
  assert its rows by value (`consultasCompletas` is the full-query log).
- `functions/` — the nested Cloud Functions codebase (a deploy-artifact
  sub-build; see `functions/DEPLOY.md`). Covered by this app's
  typecheck/lint/test tasks. Mirrors `apps/mercado-pago/functions`.
- `scripts/` — **eighteen** dev-only CLIs; the table, flags and runbook are
  `scripts/README.md`. **Never run by an agent** (root CLAUDE.md rule 8), except
  `reproduzir:pedido` on fake captures (offline FakeDb, no network). Their pure
  halves (args, summaries, renderers, simulations) live in `lib/shopee/**`
  (`*Cli.ts`, `rastrearPedidoSimulacao.ts`) **because `scripts/` is outside this
  app's vitest `include`**, and those halves are script-only: imported by no
  route, no sweep and no bundle.

The platform-neutral Shopee core (signer, hosts, typed clients, wire schemas,
error taxonomy) lives in `@delfrance/integrations-shopee`. It holds no Firestore
and no `process.env`.

ℹ️ **No PKCE, and no flag for it.** Shopee's consent URL (`guide 20`, "Format A")
has five parameters and no `code_challenge` anywhere in the docs, so the stored
`codeVerifier` is permanently `null`. Do not add a `SHOPEE_PKCE_ENABLED` toggle:
a switch that pretends to turn on a mechanism the provider does not implement is
worse than its absence. The signed `state` is consequently the ONLY trust anchor
on the callback — the legacy Flutter app had none at all.

ℹ️ **Two clocks, never one** (`lib/shopee/conta/status.ts` header): the
**authorization** (`expireTime`, 7–365 days, read token-free) and the **access
token** (~4 hours). ⚠️ A null `loja` does NOT imply a renewal problem — only
`credencial.renovacaoFalhou` says that, and a dead grant is reported through it
rather than as a 4xx, which would throw away the clocks read without a token.

## Token refresh (`lib/shopee/core/tokenStore.ts`, step 2)

The design — the expiring lease, its constants, FAQ 144 against the API page,
the three transactions — is the `tokenStore.ts` header. The rules:

- `getOrRefreshAccessToken` is the ONLY way to obtain an access token. Reach it
  through `ctx.getAccessToken()` or `ctx.createShopClient()` (which hands the
  package a function, so a token that lapses mid-batch is renewed). Never read
  `access_token` off the document to sign a call.
- The fast path (a stored token that outlives `REFRESH_SKEW_MS`) makes zero
  writes, transactions and provider calls, and must stay free.
- ⚠️ `REFRESH_POLL_BUDGET_MS < REFRESH_LEASE_TTL_MS < REFRESH_SKEW_MS`, and both
  inequalities are load-bearing (a test pins them). The lease is **never
  renewed**, and a corrupt lease reads as no lease.
- ⚠️ **The accepted residual is a crash between Shopee's answer and the
  commit** (`shopeeCall` has no timeout, so a hung fetch is the same case): the
  next caller re-sends the OLD refresh token, which heals under
  FAQ 144 and forces a re-consent under "once only". The operator sees
  `credencial.renovacaoFalhou` on the conta screen and reconnects.

## Inbound push (`app/api/webhooks/shopee/`, `lib/shopee/notificacoes/`, step 3)

The receiver reads the raw body **once**, verifies the `Authorization` header —
a bare lowercase hex HMAC-SHA256 over `SHOPEE_PUSH_CALLBACK_URL + "|" + rawBody`,
keyed with **`SHOPEE_PUSH_PARTNER_KEY`** (below) — and enqueues onto the
`processShopeeNotification` Cloud Tasks queue. It writes
**no Firestore document on the happy path**. The resilience behaviour itself
(retry disposition, failures-only persistence to `notificacoesShopee`, the
durable-cursor sweep) is the SHARED core in `@delfrance/data/admin/notifications`
— see the `webhook-notifications` skill. Do not re-implement it here.

⚠️⚠️ **The ack shape is not a style choice.** `guide 18` defines a FAILED push
as "not receiving an HTTP response with a status code of 2xx **and an empty
body**". The JSON ack every other provider in this repo accepts — `200 {"ok":
true}` — counts as a FAILURE here, and a sustained failure rate first warns
(>600 pushes / 6 h, <70 % success) and then **auto-disables the subscription**
(<30 %), which loses everything not already in the lost-push queue. So every
answer is `new NextResponse(null, { status })` and a test asserts the body is
genuinely empty on all three 2xx exits.

The ladder, in order: config missing ⇒ **503** · bad signature ⇒ **401**, before
any enqueue · unparseable body ⇒ 204 (a retry will not parse either) · no
integer `code` ⇒ 204 · enqueue failed ⇒ persist `failed` ⇒ 204 · the persist
failed on a `ZodError` ⇒ 204 (drop) · any other persist failure ⇒ rethrow, 5xx,
Shopee redelivers.

⚠️ **The HMAC signs the CONFIGURED url byte for byte.** `shopeePushCallbackUrl()`
does not strip a trailing slash and must not start: a slash, a http/https
difference or a stray port changes the digest. Shopee's docs never say WHICH url
string they sign, so the receiver logs configured-vs-received (plus 8-character
digest prefixes, never a body, a `data`, a full header or a key) for the first
five deliveries per instance and for every mismatch thereafter. ✅ **The sandbox
answered it on 2026-09-09**: Shopee signs the url EXACTLY as configured in the
console, and every push verified while the request-side url — the app behind a
tunnel — read as a different string entirely, the real host arriving only in
`x-forwarded-host`. So a received url is never a substitute for the configured
one, on any proxy. BR production's first delivery (2026-12-13) said the same on
the real host and failed on the KEY instead (below); the log stays until a
verified delivery there, and then it goes.

⚠️⚠️ **The push key is NOT the partner key — a doc contradiction, settled on BR
production (2026-12-13).** `guide 18` says "Retrieve your partner key from your
App details", and this receiver read that as `SHOPEE_PARTNER_KEY`. The live
app's Push Mechanism page shows a separate **Live Push Partner Key**. Evidence:
the console's Verify got **401**, and the log read `urlConfigurada` equal to the
registered url, the real `forwardedHost`/`forwardedProto`, `assinaturaOk:
false` — url right, key wrong — while API calls and OAuth with that same
partner key worked the same day. So:

1. The receiver verifies with `SHOPEE_PUSH_PARTNER_KEY` ONLY (`env.ts`
   `shopeePushPartnerKey`; `PushSignatureConfig.pushPartnerKey`), never
   `shopeeConfig()` — it no longer reads the API config at all.
2. **No fallback** to `SHOPEE_PARTNER_KEY`: unset ⇒ 503 naming the push key.
   A fallback would answer 401 to every genuine push and read as a url problem.
3. Secret Manager, App Hosting only. The nested functions never verify a push
   and do not bind it.
4. Staging: the test app most likely shows a **Test Push Partner Key**. Its
   2026-09-09 pushes verified with the test app's partner key, so if that page
   shows none, set the push variable to that value — explicitly.

⚠️ **Keyed on the push CODE, never `push_api_id`.** They differ, and not by a
constant: `shop_penalty_update_push` is code **28** and push_api_id **31**. The
dispatch table is the only place this is written down — codes 1 / 2 / 12 are the
conta arms, code 3 is the order import (step 5), codes 4 / 30 / 47 are the
shipment merge (step 7), codes 16 / 27 the listing lifecycle (step 11), code 29
the returns import (step 17), a listed
handful `ack`, data-bearing codes with no owner **park**, and an unlisted code
parks too, which is the only signal a new code appeared. ⚠️ `DestinoPush` has
**eight** members and the ladder that reads it is closed by a compile-time
`const restante: 'conta' = destino` line: a ninth destino without an arm of
its own stops compiling, rather than falling through to the authorization arms.

✅ **Codes 4, 30 and 47 route to the shipment merge (step 7).** Three codes, ONE
destino: they differ only in which field Shopee changed, all three name a
PACKAGE, and all three are answered by one `get_package_detail` for that
package. The push is a POINTER — nothing reads `tracking_no`,
`fulfillment_status` or `new.ship_by_date` off the body — which is what makes a
replayed or out-of-order delivery idempotent and what gives **code 4 a clock at
all**, since `push 2` documents no `update_time`. See **Shipment tracking
(step 7)** below.

Three rows were added by the sandbox push test of 2026-09-09. **Code 0** is
undocumented: it is the console's own "Verify and Save" message (`verify_info`,
no `shop_id`, no `timestamp`), and it `ack`s and never parks, because otherwise
every click on that button leaves a row behind; its identity is the default
branch, `0:-:-:-`. **Codes 24 and 25** are documented — the logistics *booking*
pushes `booking_trackingno_push` (push_api_id 27) and
`booking_shipping_document_status_push` (push_api_id 28), both "New Push" of
2024-07-02 — and were simply missed by the doc survey; the sandbox is what made
them arrive, unlisted, and park. Both still **park**, keyed on `booking_sn`.
They arrived unlisted first, which is that signal doing its job.

⚠️ **Code 24 was RE-PARKED by step 7 and now has NO owning step** (and so is
25, its booking twin, since step 15). An earlier revision of this page
promised it to step 7; that promise was false and the reason is the wire. A "booking" is an **Advance Fulfillment**
parcel — stock the seller ships to Shopee BEFORE any buyer order exists — and
the programme is ID/PH/VN (`announcement 1064`) plus TH (`announcement 1317`),
never BR. `push 27` names ONLY a `booking_sn`: no `order_sn`, no
`package_number`, so **no pedido id is derivable** from it without a
`get_booking_detail` that answers an order only once
`booking_status === 'MATCHED'`. It arrived in the 2026-09-09 sandbox test
because that shop is SG. Its `MOTIVO_PARADO` row names the programme and says
so; whoever ever needs Advance Fulfillment owns it.

Code 15 is `ack` since step 15: the label flow polls
`get_shipping_document_result` in-request, and a parked row per created
document would be a dead letter.

⚠️ **The app type does not gate what the console can send.** An ERP System app
cannot receive `webchat_push` (code 10) per `guide 18`, which is why that code
parks instead of routing to step 16 — and the sandbox console still offered its
test data to exactly such an app on 2026-09-09. Treat the app-type table as a
statement about live traffic, never as an input filter.

⚠️ **An unbuilt handler PARKS, it never DEFERS.** `defer` means a precondition
outside this system will clear on its own, and it costs a daily re-drive for
`MAX_TENTATIVAS_DEFERRED` days; a handler that does not exist is cleared by
shipping a step. What defers here is a short, closed list — and the code-2 row
is the counter-example that keeps it from becoming "an unmapped shop always
defers":

| what | why it defers |
| --- | --- |
| **code 1**, ONE named shop that maps to no active integração | a seller who has not connected yet; the re-drive only RESOLVES rows |
| **code 3**, a shop that maps to no active integração | ⚠️ the OPPOSITE reading of the same fact — see below |
| **code 3**, `ShopeeReauthRequiredError` / the three credential classes / a conta that vanished | a human re-consents or fixes the conta; `kind: 'pedido-adiado'` |
| **code 3**, Shopee's DAILY quota (`error_limit`) | resets 00:00 UTC+8; the daily lane's cadence is what brackets it — a burst limit THROWS instead |
| **codes 4 / 30 / 47**, a shop that maps to no active integração | the SAME reading as code 3, and the same `sem-conta` kind: connecting the shop makes the package **actionable** — `get_package_detail` still answers for it |
| **codes 4 / 30 / 47**, the pedido does not exist yet | no page states an ordering between push codes, so a package event can precede the code 3 that creates the pedido; `kind: 'frete-adiado'`, and it enqueues ONE synthetic code 3 (`origem: 'rastreio'`) |
| **code 29**, a shop that maps to no active integração | the same `sem-conta` reading: `get_return_detail` answers once the shop connects |
| **code 29**, the pedido does not exist yet | `kind: 'devolucao-adiada'`, plus ONE synthetic code 3 (`origem: 'devolucao'`) stamped with the START of the UTC day — one code-3 row per order per day |
| ⚠️ **code 2**, the same unmapped shop | **ACKED, not deferred** |

⚠️ **Every reason string an arm BUILDS is prefixed by it**, so a parked or
deferred row says which one wrote it: `push_code 3:` for the order import,
**`rastreio:`** for the shipment merge, `anuncio:` for listings, `devolucao:`
for returns. ⚠️ The ONE exception is the shared
`sem-conta` defer — the unmapped-shop rows in the table above and their
code-1 twin: all five arms emit the same UNPREFIXED `loja <id> não mapeia…`
template, built by ONE `motivoSemConta(shopId)`: no `kind` is stored, so that
string is what step 20's re-drive matches, EXACTLY (a code-1 row naming its
shop only in `shop_id_list` stores no `shop_id`; the daily lane drains it).
The four error→disposition readers
(`disposicaoDaFalhaDe{Importacao,Rastreio,Anuncio,Devolucao}`) are one private
class table with four prefixes — step 5's behaviour is byte-identical and its
tests are unedited, which is the proof that the refactor changed nothing.

⚠️ **The code-2 inversion, and why code 3 goes the other way.** For a code 2 the
event that clears the precondition (the operator connecting the shop) is exactly
the event that makes the news FALSE: a re-drive up to seven days later would
raise `shopeeDesautorizado` for a shop that is authorized and syncing, with no
stored `relogioEvento` to reject it, since nothing was ever written. For a code 3
that same connection makes the order **actionable** — it still exists at Shopee
and `get_order_detail` will still return it. Acking it would leave every order
placed before a late connection reachable only through the backfill's initial
24-hour lookback, so a conta linked more than a day after the first sale would
lose them in silence.

✅ **Code 3 routes to the order importer (step 5), and that flip ARMED the order
backfill.** While it parked, a synthesized code 3 would have left one TERMINAL
document per order per tick — up to 1 000 per conta — so `runShopeeOrderBackfill`
refuses to run while `destinoDoCodigo(3) === 'parado'`, on top of its env flag.
That guard READS the dispatch table, so `DISPATCH[3] = 'pedido'` flipped it
without a line of change in `orderBackfill.ts`. ⚠️ **`SHOPEE_ORDER_BACKFILL_ENABLED=1`
is now the ONLY remaining gate on the backfill**, and turning it on is a runtime
env change in the migration window (root CLAUDE.md rule 8) — surface it, do not
do it.

Shopee ships **no event id**, so the doc id is derived per code from the
resource key inside `data` (`ordersn`, `item_id`, `return_sn`,
`package_number`, …), through the same `asDocId` guard ML uses — a missing
segment becomes `-`, never nothing, and `.`/`..`/`/`/`__x__`/>1500 chars refuse
into an auto id.

## The authorization-expiry sweep and the avisos inbox (step 3, P8)

`sweepShopeeAuthorizationExpiry` runs Mondays at 04:00 America/Sao_Paulo. It
enumerates the partner's authorized shops through the **Public-signed**
`get_shops_by_partner` — so it reads no token and never touches a
`/credenciais/` path — and for each shop that maps to an active integração:
`dias <= 30` raises the expiry aviso, anything above resolves it.
⚠️ `shopeeDesautorizado` is resolved on **both** branches, before that test:
being enumerated at all is proof the shop is authorized again (a de-authorized
shop leaves `authed_shop_list` entirely), and tying that row to the healthy
branch left a re-consent shorter than 30 days standing forever on a
`serverOwned` collection nobody can dismiss by hand.

**Weekly, not monthly, and that is load-bearing:** a 30-day warning window on a
monthly cadence can miss an expiry entirely (run on the 1st and see 58 days; the
next run sees it already expired).

The sink is Lucas's avisos inbox (#1543), reached through
`escreverAviso`/`resolverAviso` in `@delfrance/data/admin/avisos`. Three things
about that seam:

- **The chave carries NO `janela`** — one row per (conta, shop), forever. A
  window keyed on the expiry date would make the resolver compute a key that was
  never created, because a re-consent MOVES the date, so the row would stand
  past the 90-day retention sweep. A repeat bumps `ocorrencias` and refreshes
  `params.dias` without moving `criadoEm` (no nagging); a lapse after a resolve
  reopens with a fresh `criadoEm`.
- **The stamps are microseconds** and `lib/shopee/avisos/autorizacao.ts` is the
  only place that knows it. Everything upstream — the sweep, the push arms, the
  shops reader — is milliseconds.
- **The WEEKLY CRON omits `relogioEvento`; the `push 12` arm supplies it.** Both
  go through the same sweep body, which carries the clock as the optional
  `ExpiracaoSweepDeps.relogioEventoMs` and spreads it onto the aviso only when it
  is defined. `camposInformados` reads an absent optional as "I do not know" and
  a `null` as "set it to null", so passing `null` from the cron would RESET a
  watermark a real push had already advanced — and a reset watermark is a guard
  that never rejects anything again.

`push 12` (Shopee's own 7-day warning) runs the **same producer**: it dedups
`data.shop_expire_soon[]`, intersects with mapped integrações and re-runs the
sweep scoped to those shop ids. ⚠️ It cannot build the aviso from
`data.expire_before` — that is a BATCH cutoff, not a per-shop expiry — so the
scoped run re-reads each shop's real `expire_time`. One producer, two triggers,
one row.

`push 1` (re-authorization) RESOLVES both Shopee avisos for the shop; `push 2`
(cancellation) raises `shopeeDesautorizado` with `motivo` = the `authorize_type`
Shopee sent. Neither writes the conta document — the conta screen derives its
clocks live.

`shopeePushDegradado` / `shopeePushSuspenso` got their producer in **step 4**:
`lib/shopee/avisos/pushSaude.ts`, driven by the daily `monitorShopeePushConfig`.
Both chaves are `chaveDeAviso({ tipo })` with **no conta** — the config is
app-wide, so there is exactly ONE global row per tipo, and `ROTAS_AVISO.inicio`
is the only conta-free route there is.

| `live_push_status` | degradado         | suspenso                          |
| ------------------ | ----------------- | --------------------------------- |
| `Normal`           | resolve           | resolve                           |
| `Warning`          | RAISE (`atencao`) | resolve                           |
| `Suspended`        | untouched         | RAISE (**`critico`**)             |
| unknown / absent   | untouched         | untouched (one `warn`, raw value) |

Four things that table encodes:

- **`Suspended` does not touch degradado at all.** Resolving it would read as
  "the degradation cleared" on the day it got worse, and raising it would
  duplicate the news. Only `Normal` closes rows, and `resolverAviso` reports a
  TRANSITION — so `resolvidos` counts rows actually closed, never "we asked
  about two rows".
- **Suspenso is `critico`** — the one Shopee state whose loss is irrecoverable:
  a disabled subscription is never queued, so the lost-push sweep cannot help
  and `backfillShopeeOrders` is the only recovery.
- **The fold is trim + lowercase then an EXACT match**, never `startsWith`:
  Shopee's page documents `Normal`/`Warning`/`Suspended` while its own sample
  answers lowercase `suspended`, and `'normalizado'` starts with `'normal'`. An
  unrecognised value raises nothing, resolves nothing and logs the string
  verbatim — the only record of a value we do not know.
- **`suspended_time` is the aviso's `relogioEvento`, spread-or-nothing, and
  never its `prazo`.** It is a START, not a deadline; and an absent one must
  leave a stored watermark alone rather than reset it (`camposInformados` reads
  an absent optional as "I do not know" and a `null` as "set it to null").

## Delivery backstops (steps 4 and 8, `functions/` + `lib/shopee/{notificacoes,pedidos}/`)

Four `onSchedule`s, each covering a different way a push never arrives:
`sweepShopeeLostPushes` (every 2 h), `backfillShopeeOrders` (every 15 min, per
conta), `monitorShopeePushConfig` (daily) and step 8's
**`sweepShopeeStuckReservations`** — the only one that reaches past three days
(a SUSPENDED subscription's pushes are never resent, and `UNPAID → PENDING`
fires none); it has its own section below. Each module's header carries its
full contract, and `functions/DEPLOY.md` has the schedule table.

⚠️ **Thirteen `onSchedule` triggers in all** — ten in `functions/src/index.ts`
plus step 12's three in `functions/src/sweepStock.ts`. `index.test.ts` pins
thirteen, and `ci-shopee.yml`, this file and `DEPLOY.md` each say it in prose;
they must never disagree. Only the four above are backstops: the expiry sweep
watches a clock, step 6's escrow settlement reads money no push announces, and
step 15b's / step 17's sweeps are the primary signal for what they cover, and
the return audit's `reconferirAuditoriasDevolucaoShopee` re-checks
"Auditar devolução no marketplace" verdicts (`lib/shopee/devolucoes/auditoria.ts`).

- **Lost pushes.** The queue pages by ACKNOWLEDGEMENT, so **every entry is
  enqueued, persisted `failed` or parked FIRST, then one confirm per page**, and
  an empty page is **never** confirmed. An unreadable entry parks and its page
  is still confirmed. ⚠️ **No `*_ENABLED` flag** — a backstop that ships OFF is
  #778's failure; the one valve is `SHOPEE_LOST_PUSH_CONFIRM_DISABLED`.
- **Order backfill.** Enqueues one **synthetic code 3** per `order_sn`, so the
  step-5 arms stay the single writer. Paging ends on `more === false` only,
  never on a row count; a truncated window advances NOTHING; the sweep is the
  sole writer of its millisecond cursor doc.
- **Push-config monitor.** Its three extra findings are log-only. ⚠️
  `set_app_push_config` is **never** implemented in the package — the absence is
  the enforcement: the config is app-wide, setting it fires a live test push,
  and its partial-body semantics are undocumented, so a read-modify-write would
  silently drop every code above 13.

## Order import (`lib/shopee/pedidos/`, step 5)

One code-3 delivery — a real push or a synthesized one from the backfill —
becomes one `pedidos` document. **The push body is never trusted**: the handler
re-fetches `get_order_detail` (and `get_escrow_detail`) and maps THAT, which is
also what makes it idempotent under the backfill's 5-minute window overlap. The
envelope's clock is the SYNTHESIS clock and is used only for the doc id; the
watermark is `get_order_detail.update_time`.

**Two settle-live literals, and they live one search apart on purpose:**

| literal | where | state |
| --- | --- | --- |
| `DETALHE_PRECO_E_TOTAL_DA_LINHA` | `lib/shopee/pedidos/itens.ts` | ✅ **settled `false` — the detail price is PER UNIT.** Lucas's SG sandbox order of quantity 2 (2026-09-09) reads `15 × 2 + 1.99 = 31.99`. It survives as the named seam, not as an open question. |
| `SHOPEE_ESCROW_DETAIL_TRANSPORT` | `packages/integrations/shopee/src/api.ts` (`'get-query'`) | ✅ **settled `'get-query'`** (2026-09-10). The console test tool sent a **GET with `order_sn` in the QUERY STRING** and an empty body, and Shopee answered — so the page's `method: 2` was right and its JSON request sample was misleading. ONE literal still flips the verb AND the placement together, because a GET cannot carry a body through `fetch`, and it survives as the named seam. |

⚠️ **The escrow's per-item money is a LINE TOTAL; the detail's is PER UNIT.**
The same SG sandbox order settled both halves at once: the escrow says
`discounted_price: 30` beside `quantity_purchased: 2` while the detail says
`model_discounted_price: 15`. So `precoUnitario` divides the escrow figure by
the escrow's OWN `quantity_purchased` and does not divide the detail's — the two
committed bodies (`__wire__/get_escrow_detail.qty2-sg.json` and
`__wire__/get_order_detail.qty2-sg.json`) are what pins the pair.

⚠️ **The money is ONE pure module, `pedidos/dinheiroShopee.ts`** (legacy
parity — Lucas's decision of 2026-11-24): a line at its `discounted_price`, the
buyer-side offsets as its `descontoUnitario`; `descontoTotal` only for an
un-itemized residual, never `descontoDasLinhas` (`itemSubtotal` already nets
it; `totais.test.ts`); a floor whose excess becomes a "Cupom de desconto
Shopee" pagamento; the conta's `modalidadeFreteImportacao ?? FOB` seeded once;
Σ vPag = vNF once the escrow answers (else an update keeps the stored money);
`tarifas` = the spread. Depth: `pedidos/README.md`.

⚠️ **A wrong transport guess surfaces as `error_param`, never as `error_sign`.**
The shop base string is `partner_id + path + timestamp + access_token + shop_id`
— the HTTP verb is NOT in it (measured; do not re-assert the opposite, as an
earlier draft did). So the signature stays valid and Shopee simply cannot find
the parameters.

**Identity: a digest, never a query.** `makePedidoIdShopee(contaId, orderSn) =
sha256("<contaId>-<order_sn>")` — **byte-exact with the legacy Shopee importer's
preimage**, because the legacy corpus survives the cutover with its ids and a
different spelling forks every migrated Shopee pedido on its first re-import.
The transaction `tx.get`s that id and `tx.create`s when absent. There is
deliberately **no** `pedidos (integracaoPedidoOuterRef, numero)` query and no
such index: `integracaoPedidoOuterRef` is not a marketplace discriminator (the
pedido form requires a human-created pedido to set it), so that query can match a
manual pedido whose `numero` an operator typed. Steps 6/7/8/14/17 derive the same
id from `(contaId, order_sn)` — there is **no `orderML`-shaped mirror collection
for Shopee and none is to be invented**.

**ONE transaction, class C** (`orderPedidoTx.ts`, inventoried in
`firestore-transaction-inventory.test.js`). Two Shopee calls happen before it
opens, so the mapped body is captured OUTSIDE and re-applied on an OCC retry —
which is why the guard is a re-read inside the callback: it compares the stored
`lastMarketplaceUpdate` (through `coerceToMicros`, because the legacy corpus
holds milliseconds and ISO strings) against the incoming watermark and re-derives
every written value from that snapshot. ⚠️ **Accept is `>=`, not `>`**: Shopee's
stamps have 1-second resolution (`UNPAID → PENDING → READY_TO_SHIP` inside one
second share one), and a strict comparison could never converge after a crash
between two writes. An equal stamp RE-MAPS; the mapper is pure, so a replay
produces an empty patch and the named outcome `ignorado-sem-mudanca`.

**The ladder is enumerated in BOTH directions** (`orderStatusMaps.ts`):
`UNPAID`/`PENDING` → `aguardandoConfirmacaoDePagamento` (⚠️ which RESERVES stock
— deliberate: overselling across channels is unrecoverable, and a held unit is
released by the `CANCELLED` push), `READY_TO_SHIP`/`PROCESSED`/`RETRY_SHIP`/
`SHIPPED`/`TO_CONFIRM_RECEIVE`/`COMPLETED` → `pago` (the ceiling for any
marketplace path; `finalizado` stays an ERP-side transition), `IN_CANCEL` →
`processandoCancelamento`, `CANCELLED` → `cancelado`, `TO_RETURN` → keep the
estado (the marketplace status rides in `pedido.marketplace.status` verbatim),
anything else → `error` with our own prefix. Monotonicity: an estado outside the
governable set is never walked back (an operator's `finalizado` stands), and
`pago → aguardandoConfirmacaoDePagamento` is REFUSED — a late `UNPAID` must not
un-pay a shipped order. ⚠️ **`cancelado → pago` is ALLOWED** and logged as a
resurrection: the ladder is driven by a re-fetch of the live order, so an
absorbing terminal state would strand a live sale as cancelled with its stock
already released. The importer moves NO stock — `onPedidoEstoqueSync` reacts to
`estado` and owns that.

**Zero-fill is Shopee's house style, so `??` on a numeric wire field is a bug.**
The SG sandbox order carried `actual_shipping_fee: 0` while the buyer had paid
1.99. Detail numerics go through `positivoOuNull`; the ONE exception is the
escrow's `buyer_paid_shipping_fee`, verbatim once the escrow answers (a
free-shipping `0` is real).

**`prazoDespacho`: Shopee's own deadline first, the 14:00 rule as a FALLBACK.**
`ship_by_date` wins whenever it clears the 2020-01-01 floor (a `0` is the
zero-fill case, and it reads as 1969 in BRT). Only when it is absent does the
importer derive the dispatch day from `pay_time` through the ERP's shared cutoff
helper — `getPrazoDespachoNoFuso(HORARIO_DE_CORTE_PADRAO_SHOPEE, payTimeMs,
'America/Sao_Paulo')`, an EXPLICIT zone, never the browser-bound
`getPrazoDespacho` and never the legacy's fixed −3 h (`no-ambient-timezone` says
why: `apps/nfe` runs on `America/Sao_Paulo` while every other backend is UTC).
⚠️ It is a fallback, never an override and never a `min()` — a valid
`ship_by_date` reaches `freteInicial` verbatim.

**Produto resolution, in rungs**: `variashopee.model_id` (skipped when `model_id`
is null or `0`; a KIT line binds here, on the child's kit-model row, and
`kit_items` is NEVER exploded) → `prodshopee.item_id` (binds only a `model_id 0`
line) → the shared SKU cascade in `@delfrance/data/admin/produtos` → the `'NONE'`
bucket. An unbound line is kept, never dropped, and raises one non-blocking
`incidentes` doc at a deterministic id. ⚠️ Both group queries need the composite
indexes `variashopee (model_id, contaVariacaoShopeeOuterRef)` and
`prodshopee (item_id, contaProdutoShopeeOuterRef)`; until they deploy (**#1532**,
migration window) they full-scan, and on Enterprise a missing index does not
throw — it bills the scan. On staging every line takes the unresolved arm anyway,
because step 9 has not written a link document yet.

**Buyer capture.** Name and CPF are written only when BOTH pass one shared
usable-value predicate (`packages/schemas/src/valorMascarado.ts`: non-empty, no
`*` anywhere, a CPF/CNPJ with valid check digits), and only inside Shopee's
unmask window. Capture is **fill-once per FIELD** and tx-fresh: a masked or
absent value is written nowhere, and an already-linked cliente is never unlinked
by a later masked import. A refused import stamps `pedido.capturaComprador` with
field NAMES and verdicts — never a value — and that block is a **diary, not a
gate**: the decision is re-derived from the fresh wire payload on every delivery,
so nothing reads it to decide anything. The region test is the ORDER-level
`region`, never `recipient_address.region`, which is masked exactly when it
matters. No phone is ever stored, and `buyer_username` is never a legal name.

**Errors → dispositions** are one exported pure table,
`disposicaoDaFalhaDeImportacao` in `notificacoes/notificacao.ts`: burst
rate-limit, Shopee-side transients, network/HTTP, a held refresh lease, gRPC and
`ShopeeConfigError` **throw** (the queue's ladder, then the sweep, then a parked
row ~5 h later); the daily quota and the human preconditions **defer** (the table
under **Inbound push**); an unreadable schema, a Shopee `error_*` we cannot act
on, a conta with no `shop_id` and a `ZodError` from the write **park**, with the
class and Shopee's `code` in the reason and never a value. `order_not_found` is
the one wire outcome the importer RETURNS instead of throwing, and the arm parks
it carrying which of the two shapes it was — Shopee's 404, or a backfill list
that denied a row it had just returned.

## Payments and settlement (`lib/shopee/pedidos/pagamento*.ts` + `liquida*.ts`, step 6)

Moved to `lib/shopee/pedidos/README.md` (Codex cap, step 12).

- `escrow_release_time` is exposed by ONE endpoint; no payment push exists.
- MILLISECONDS at rest.

## Shipment tracking (`lib/shopee/pedidos/frete*.ts` + `rastrearPedido*.ts`, step 7)

Moved to `lib/shopee/pedidos/README.md` (Codex cap, step 12).

- The per-package diary lives on the SHARED freight schema.
- `push 2` documents no `update_time`; never derive one.

## Stuck-reservation sweep (`lib/shopee/pedidos/reservaTravada*.ts` + `avisos/reservaTravada.ts`, step 8)

Step 5 imports an `UNPAID`/`PENDING` order as
`aguardandoConfirmacaoDePagamento`, which is inside `ESTADOS_PEDIDO_RESERVA`:
the unit is held **on purpose**, and the release is the `CANCELLED` push coming
back through step 5's own ladder. This sweep exists for the four populations
where that push never arrives — a SUSPENDED subscription (never resent),
anything older than the 3-day lost-push queue, the silent `UNPAID → PENDING`
transition that fires no push at all, and everything while
`SHOPEE_ORDER_BACKFILL_ENABLED` ships off (and even with it on, its
`get_order_list` window is 15 days on `update_time`, which by construction
cannot reach an order whose `update_time` stopped moving).

**It never writes the pedido, and it runs no transaction.** `pedido.estado` on
this channel keeps exactly ONE writer, step 5, so rule 7 is answered at **tier
0** — the race is made impossible rather than survived. The sweep does two
things instead: it RE-DRIVES an order Shopee reports as moved, through one
synthetic code 3 (`origem: 'reserva-travada'`, the shared
`notificacaoSinteticaDePedido`) on the normal import path; and it SURFACES
everything it cannot decide as a `pedidoPrecisaDecisao` aviso. It is the FIRST
producer of that tipo, declared by #1543 with none, and it ships the machine
resolver `aviso.ts` requires of every tipo.

**Eleven verdicts, and only ONE of them releases anything.** The gates answer
`interacao-humana` and `pagamento-aprovado`; the read answers `nao-verificavel`
and `inexistente`; the classifier answers `ainda-nao-pago`, `pendente-pago`,
`redirecionado-avancou`, `redirecionado-cancelado`, `manter-devolucao` and
`status-desconhecido`; the effect answers `tasks-desabilitado`. Only
`redirecionado-cancelado` (`CANCELLED → cancelado`, `IN_CANCEL →
processandoCancelamento`) leaves `ESTADOS_PEDIDO_RESERVA` and therefore
releases, and even that release is written by step 5 through
`onPedidoEstoqueSync`, never here. `redirecionado-avancou` (`pago`) is enqueued
too and releases nothing — `pago` is a live sale still inside the reserve set —
and it is counted APART, because "the order moved" and "the reservation ended"
are different facts. Four verdicts surface as an aviso: `ainda-nao-pago`,
`pendente-pago`, `inexistente`, `manter-devolucao` — the set is declared once,
as `VEREDITOS_QUE_AVISAM`, and `surfacar` is computed from it.

⚠️ **Three verdicts a naive re-driver WOULD enqueue are deliberately never
enqueued, and each refusal is the safe direction.** `status-desconhecido`,
because a re-drive makes step 5 write
`estado: error`, which is OUTSIDE `ESTADOS_PEDIDO_RESERVA` — it would RELEASE
the reservation for a token nobody understands. `inexistente`, because the
code-3 arm PARKS an order Shopee no longer knows and the synthetic doc id
carries the tick's own clock, so a re-driver writes one new parked dead-letter
document per candidate per week and releases nothing. `manter-devolucao`
(`TO_RETURN`), because the ladder answers `manter` at its FIRST clause, so a
re-drive provably cannot move the estado — surfacing is the only thing left that
is not invisible.

⚠️ **`PENDING` is not a synonym for unpaid.** Both pre-shipment tokens share one
rung, so the estado cannot tell them apart; the discriminator is `pay_time`, the
only documented payment signal, folded through `segundosShopeeUtilizaveis` so
`0`, `null`, `undefined` and any pre-2020 value all read as ABSENT (Shopee
zero-fills absent numerics on this wire). `PENDING` **with** a usable `pay_time`
is a PAID sale Shopee is holding (`announcement 1486`: "Label print will be
available within 4 days after buyer paid"), and its aviso says so in as many
words — do not cancel it; the path is a ticket on the Open Platform.

**The read is one batched call per 50 candidates per conta.**
`get_order_detail` with `request_order_status_pending: true` and a MINIMAL
`response_optional_fields` allow-list — `pay_time`, `cancel_by`,
`cancel_reason`, and nothing else. `order_status` and `update_time` are BASE
fields that arrive unasked, `pending_terms` is gated by the FLAG rather than by
the list, and naming either risks `error_param`. There is no `buyer_cancel_reason`
and no buyer, item, address, invoice or payment block: **this sweep carries no
PII on its wire at all**, which is what makes the console-spy test a structural
claim. Rows are reconciled by `order_sn` through a `Map`, never by position; an
absent row is `inexistente`. ⚠️ A rate limit of either class, or a dead grant,
**aborts the conta** — every remaining candidate counts `nao-verificavel` and
there is never a retry, because "avoid frequent retry operations" plus a daily
quota that resets at 00:00 UTC+8 makes a retry loop the one failure a human
ticket has to undo.

⚠️ **The batch-vs-error ambiguity is measured, not assumed.** Shopee's own error
example and `faq 192` case 3 say an `order_sn` the shop does not own answers
envelope `error_not_found`; the package says the row is simply omitted. A
read-only probe on the SG sandbox shop (2026-09-15, three calls) found a MIXED
batch omits the unknown row with no `error` and `warning: null`, and the
envelope error fires only when EVERY `order_sn` of the call is unknown. Both
arms are therefore built and both stay: reconcile-by-`order_sn` handles the
absent row, and a batch-level `error_not_found` on `N > 1` falls back to
per-order calls — which under the measured behaviour costs N extra calls only
when all N are unknown. That is a dated observation on one sandbox shop, not
documented behaviour, and the docblock says so (settle-live register item 38).

**The gates, in order, and each rejects rather than decides.**
`provaDeIdentidadeShopee` recomputes `makePedidoIdShopee(contaId, numero)` and
compares it with the document id — the LEGACY-exact digest, imported and never
re-derived, so a migrated pedido passes it; a failure counts `adotado` when
`marketplace.tipo === 'shopee'` and `naoMarketplace` otherwise. Then a
`lastMarketplaceUpdate` that will not coerce, then the active-conta set, then
the CLI's `--integracao` scope. What survives is a **candidate**, and only a
candidate can receive a verdict — which is why `Σ veredictos === candidatos`
is an invariant a test asserts on every fixture, and why the four gate-1
counters are never summed with `candidatos`. Two more gates then decide rather
than reject: `hasUserInteraction === true` ⇒ `interacao-humana`, and any
`aprovado` payment in the WHOLE `pagamentos` subcollection ⇒ `pagamento-aprovado`
(the whole subcollection, because the second document is exactly the one a
first-document read would miss).

**The candidate query rides an index that already exists** —
`pedidos (ehSaida ASC, estado ASC, timestamp DESC)` — with `estado` as a
one-element `in` rather than a bare `==`, because on Enterprise the wrong index
SHAPE does not throw, it full-scans and bills the scan. It pages with
`startAfter(lastDoc)` to `MAX_PAGINAS` (10) × `PAGE_LIMIT` (200) = **2 000
documents scanned per tick**, stopping at `MAX_CANDIDATOS` (200) Shopee
candidates, a drained page, or the page ceiling (`truncado`). The paging is not
decoration: the query carries no channel clause, so stale manual and ML pedidos
colonise the head of the page permanently — that is the ML sweep's measured
starvation, and the cursor is the fix at zero index cost. ⚠️ A migrated pedido
whose `timestamp` is in MILLISECONDS satisfies any µs cutoff by construction and
sorts LAST under `DESC`, so it is only ever reached BY the paging; its age is
still honest, because `idadeEmDias` reads the stored stamp through
`coerceToMicros`.

**The dry run skips exactly two effects** — `scheduler.enqueue`, and the aviso
writes/resolves. Everything else happens in both modes: the candidate page, the
gates, the pagamento reads, the Shopee read, every verdict, the three diagnostic
tables, and pass (b)'s query and pedido reads. A parity test asserts that over
EVERY one of the eleven verdicts, which is what makes the rehearsal an
instrument rather than a rehearsal of the plumbing. `tasks-desabilitado` is
decided by READING `shopeeTasksDesabilitado()`, never by catching the throw: the
error class is inside `erroContidoPorConta`, so a caught one would read as a
per-conta outage, and a dry run never reaches the enqueue at all — the ML sweep
reports two different verdicts for the identical candidate for exactly that
reason.

**The avisos, and why the chave carries no window.** The chave is
`pedidoPrecisaDecisao:<integracaoId>:<pedidoId>` with **no `janela`** — a weekly
window would mint a fresh document every Monday and destroy the only
cross-tick memory there is, `ocorrencias`. **No `relogioEvento` is ever
supplied** either: that guard is a `<=` against an event clock, and the
residual's `update_time` does not move, so supplying it would freeze
`ocorrencias` at 1 for exactly the population the aviso exists for. The in-line
resolve set is exactly TWO — `interacao-humana` (`assumido-por-humano`) and
`pagamento-aprovado` (`venda-viva`) — because those two void the aviso's own
premise; resolving on an enqueue (which has no feedback channel) or on a rate
limit (which is the ABSENCE of an observation) would close a live aviso and
re-alert next week with a fresh `criadoEm`. Everything else is closed by **pass
(b)**: one page of 200 unresolved avisos on the collection's OWN declared
`(resolvidoEm ASC, criadoEm DESC)` composite — `tipo` and `canal` filtered in
code, because the query cannot discriminate them — then one read by id per row
whose chave parses as ours, resolving `pedido-inexistente`,
`estado-saiu-do-conjunto`, `fora-da-posse` or `dentro-do-horizonte`.
⚠️ Pass (b) is not optional: `sweepAvisosResolvidos` deletes a RESOLVED aviso
90 days later, and an aviso nobody ever resolves stands forever.

**The instrument.** The result is counters only — per verdict with the zero arms
PRESENT (an absent key is indistinguishable from an arm that never existed), the
four gate-1 rejects, `truncado`, the pass-(b) numbers, and
`redriveAparentementeNaoAplicado` (the stored `marketplace.status` already
equalled the live one on a `redirecionado-*`: a delivery was accepted and the
estado still did not move). Beside them sit three tables computed from the
candidate documents alone, **after the gates and BEFORE any Shopee call**:
`statusArmazenado` (the `marketplace.status` distribution, verbatim),
`idadeStatusDias` (bucketed `marketplace.statusEm`) and the cross-tab
`statusPorIdade`, plus `statusArmazenadoPorVeredito` once the read has answered.
That pair — a zero-call cross-tab beside the live verdicts — is the ONLY
instrument anyone has for the question the whole step rests on: **does Shopee
auto-cancel an unpaid BR order, and after how long?** No page of the cached
corpus answers it, and the sandbox cannot produce an aged unpaid order. Read it
week over week; `scripts/README.md` §10 carries the reading table.

**The rehearsal.** `varrer:reservas` runs the same tick from a terminal,
dry-run by default. `--dry-run` supplies BOTH `forcarDryRun` and
`ignorarFlagMestra`, so the rehearsal runs BEFORE the master flag exists —
and the sweep **throws `ShopeeConfigError` when `ignorarFlagMestra` arrives
without the dry run**, which makes "can rehearse before the flag, can never
write before the flag" structural rather than a promise. `--live` supplies neither: the master flag is honoured, and
flipping it is a human's act in the migration window, never a second door in a
CLI. The per-candidate detail reaches the CLI through the optional
`deps.onCandidato` seam, called from inside `registrar` — the one function every
arm reaches — so "exactly once per candidate" is the same property
`Σ veredictos === candidatos` already asserts, and the tick itself still returns
nothing but counters. See `scripts/README.md` §10.

**What it never does.** It writes no pedido field — not the estado, not an
incidente, not `ultimaModificacao`; it runs no transaction and files no entry in
the transaction inventory (and names that API nowhere, comments included, since
the guard greps raw text); it performs no estado logic and no estoque arithmetic
of its own; it never cancels anything on Shopee's side; it adds no index, no
schema field, no ruleset regeneration and no `apps/web` change — the tipo's
wording, route and canal all already existed.

## Product import (`lib/shopee/produtos/`, step 9)

A Shopee anúncio becomes an ERP produto — the first WRITER of `prodshopee` /
`variashopee`. Three callers, one code path: the `importar` route, the
`importar-anuncio.ts` CLI (dry-run by default) and the resumable
`importar-todos` job. **The reasoning is `lib/shopee/produtos/README.md`; these
are the rules a change must not break.**

- **One read, handed DOWN.** The importer never calls Shopee: it receives an
  `ItemLido` assembled once (the job in a batch reconciled by `item_id`; the
  route and the CLI through `lerAnuncio.ts`, which pays one `get_item_base_info`
  to learn `tag.kit`). A kit then asks for `get_kit_item_info` and never
  `get_model_list`. No clock under `produtos/` except the ONE documented default
  in `importacaoMassa.ts` — `nowMs` is a parameter.
- **`preparar` (write-free, proved by a throwing FakeDb) → `planejar` (pure) →
  `aplicar`, in ONE order:** taxonomia → categorias → the guarded price patch
  → produto → extraData → estoque → the parent link → each child →
  `filhoUnicoId` → photos. Taxonomia first because a lost grupo race refuses the
  ITEM before any produto exists; the price patch before the produto merge
  because the merge bumps the `updateTime` the patch's precondition asserts.
- **Links resolve, then write, NEVER delete.** `limit(2)` on every rung;
  duplicates lexically-first with one log line; `model_id: 0` creates the child
  and skips the link. Ids: parent `sha256("shopee|<integracaoId>|<item_id>")`,
  child `sha256("<paiId>|<model_id>")` — conta-scoped, no legacy preimage.
- **The grupo write is ADR 0011 tier 1**: `update(patch, { lastUpdateTime })`
  naming four fields; a lost precondition RE-PLANS the item once against a fresh
  memo, a second loss is `taxonomia-em-conflito`; the loser's patch is never
  re-applied. The per-dispatch memo absorbs the grupos the dispatch writes.
- **Prices go to the NORMAL table only** (`original_price ?? current_price`,
  ML #803); models all one price ⇒ the parent gets it +
  `propagatePriceToChildren: true`, else `false`; no model priced ⇒ neither;
  only on CREATE or a produto with no children (there with both price options;
  `planejarPrecoDaFamilia`, via the guarded patch); the race arm never merges
  either on a has-model listing, then decides a childless document the same
  way. **Estoque is never written on a parent with children.** Photos are last,
  retriable, behind an SSRF host allow-list; logs carry host + `image_id`, never
  the URL.
- **Two memos a caller must pass**: `grupos` absent ⇒ the module builds its own;
  `categorias` absent ⇒ the categoria leg is SKIPPED with one warn.
- **Kits (K1)**: `kitShopee.ts`, parent `ehKit: true`, `componentesKit` keyed by
  component produto id, NO estoque row; an unresolved component refuses the kit
  before any write (a fresh catálogo needs a second run); the job drains kits
  LAST.
- **The job**: a burst rate limit re-enqueues with a delay — never a failure row
  nor an attempt; the daily quota and the first-attempt classes stamp `failed`;
  transients take the 3-attempt ladder; the cursor is the SERVER's
  (`has_next_page` true with no `next_offset` is TERMINAL — register item 66).
  `finalizarImportacaoShopee` is the ONE transaction under `produtos/` (class B,
  inventoried) and the only file there that may name the API.
- **No ruleset regeneration, no new env var.** Publishing, stock, price, size
  charts and creating a kit ON Shopee are steps 11/12/13/18/19; `/produtos`
  shows the Shopee badge since step 11's link trigger.

## Taxonomy reads (`lib/shopee/taxonomia/`, step 10)

Seven Shop-signed GETs on Shopee's `product` module — the category tree,
attributes, brands, item and kit bands, standardised variations, and category
suggestions — behind seven `createReadCache`s at `READ_CACHE_TTL.config`
(15 min). **Step 10 writes nothing**: no Firestore document, no index, no
ruleset, no migration-window item.

**Every cache key starts with `integracaoId`.** This is the one deliberate
difference from `apps/mercado-livre`'s `mlMetadataCache`, which keys a category
by its id alone — correct there, because ML catalog metadata is global. Shopee's
is not: the tree is served per shop and in the shop's region, and the item bands
are per shop AND per category (guide 209 §1.1/§6; every number on the page is a
SAMPLE). A key without the integração would serve one conta's price ceiling, DTS
band or brand page to another, silently, in the direction that publishes.

**The leaf gate has THREE values** (`ehFolha`): `folha` (`has_children === false`,
exact), `nao-folha`, and `desconhecida` — the id is not in this shop's tree,
which is a **404** (`SHOPEE_CATEGORIA_DESCONHECIDA`), never "has children".
Attributes, brands, variations and the KIT bands gate on it (a non-leaf answers
200-with-nothing and makes ZERO calls to the gated operation — `get_category`
itself is still read, once per cache window, because that is what the gate
consults); the ITEM bands do **not**, because `category_id` is documented
optional there and its absence is a real read (`scope: 'shop'`).

⚠️ **The whole ~10⁴-node tree never crosses our wire.** `get_category` is unpaged
and returns everything; it is indexed once per cache window and the categorias
route answers lookups over that index — roots, or one node with `pathFromRoot`
and `children`.

**Four contradictions in Shopee's own docs, each instrumented rather than
guessed** (the `hosts.ts` technique, flipped by one literal or one env var; BR
production reads settled 1, 3, 4):

1. **The `get_variations` path — SETTLED on BR (2026-11-04).** The page's
   `path`/`url`/`test_url` say `/api/v2/product/get_variation_tree`, its samples
   `…/get_variations`; BR production answers the first and HTTP 404
   `error_not_found` on the second (NOT `error_sign`). The package defaults to
   `get_variation_tree`; `SHOPEE_VARIATIONS_PATH` stays an override, and the
   `variacoes` route echoes `pathUsed`.
2. **`category_id_list` vs `category_ids`.** The parameter table says the first,
   the page's own cURL says the second. The app sends ONE category per call,
   which serialises identically under both, and logs `error_param` raw with the
   parameter name it sent.
3. **`gtin_limit`'s position.** The page renders a SIBLING of `response`; BR
   sends it INSIDE (`capturasBr.test.ts` pin 4). Both stay declared;
   `lerLimitesDeItem` merges them (inner wins, both absent stays `null` and never
   `{}`).
4. **The language casing.** BR answers `get_attribute_tree` identically for
   `pt-br`, `pt-BR` or none, in English: pt-BR is only `multi_lang`'s, which
   `projetarAtributos` serves. `get_category` honours the ONE constant
   (`SHOPEE_TAXONOMY_LANGUAGE = 'pt-br'`).

**Values that are data, not absences:** `brand_id: 0` is Shopee's "No Brand"
(a choice the operator makes), `variation_option_id: 0` is the observed CUSTOM
option, `parent_category_id: 0` marks a root, and **`-1` on `days_to_ship_limit`
means "no pre-sale"** (guide 209 §4) — never clamped, and read by
`suportaPreVenda`, whose wrong-way default is `false`.

**The kit bands are their own.** `get_kit_item_limit` has its own path, its own
schema and its own numbers; the two pages disagree field by field, and only the
kit declares `support_pre_order` and `component_count_limit_of_single_model`.
⚠️ Do not confuse that boolean with the item route's derived `supportsPreOrder`.

**No auto-paging.** `get_brand_list` answers ONE page; `nextOffset` is Shopee's
cursor, echoed verbatim (it is not `offset + pageSize`), and the caller asks for
the next one.

**`brandshopee` is the curated shortlist** (the brand API is slow):
`marcaShopee.ts` in schemas, deduped by `brand_id`, edited on the conta screen;
a draft stores the `brand_id` + `original_brand_name` pair picked from it.
Publish never reads it.

**Recommendations are OFFERED, never applied** (`applied: false`, #799), and a
suggested id absent from the tree degrades that ROW (`unresolved`, one log line)
while a failure of the TREE read surfaces. Limits failures surface too — a
FAILURE never degrades to `limites: null`, because step 11 must not publish
against hardcoded numbers. The kit route holds the layer's only two `limites:
null`: the non-leaf short-circuit (`leaf: false`), and a host that does not
serve `get_kit_item_limit` — step 19's gateway 404
(`ShopeeOperacaoNaoServidaError`), cached as the VALUE `indisponivel` and
answered 200 with `indisponivel: true`.

`limparTaxonomiaShopee()` clears all seven caches at once (the primitive has no
prefix scan). Nothing clears one on a brand or category change; `push 13` (the
brand-register result) is only `ack`ed.

## Publish (`lib/shopee/anuncios/`, step 11)

The first WRITER of a listing. Reasoning: `anuncios/README.md`.

- No clock, no `next/server`, no `runTransaction` word: the functions bundle
  reaches here; `deps.nowMs`/`deps.esperar` are parameters.
- `preparar` (write-free) → `planejar` (pure) → `aplicar`; each write-back
  lands the instant Shopee confirms, so a half-failed publish RESUMES.
- Create with children: `add_item` UNLIST → esperar → `init_tier_variation` →
  `get_model_list` → re-list. A call takes 50 models, an item 100: the rest go in
  `add_model`, each part bound first. `model_list` is built from a FRESH
  `get_model_list`; a model with no ERP child is KEPT; no link doc is deleted.
- `tax_info` is whole or absent; the three seller constants are NOT sent, and
  one all-or-nothing refusal retries the same call once without the block.
- Refusals throw `ShopeePublishBlockedError` BEFORE any listing write
  (model-leg exceptions: `anuncios/README.md`); a rejection is a `problema` on
  the field that fixes it. Both vocabularies PERSIST.
- `item_status` comes from the READ-BACK, never the request.
- `size_chart_info` (step 18) rides create AND update: the tabela's template for
  the listing's resolved category (`categoriaDoAnuncio`), else its FIRST photo,
  else nothing — never the `0`/`''` detach. A refusal is a 422 on
  `size_chart_info`, never retried without it.
- **Drafts (#1911)**: `item_id: null` (`ehRascunhoShopee`), never live, reached
  only by a named `linkDocId`. `rascunho/{,atualizar,descartar}`
  (`anuncios/rascunho.ts`) create/edit/discard one; publish locks
  (`publicacaoEmCurso`) and claims it; a first create refuses a same-SKU listing
  not linked to the produto; an uncertain `add_item` is a 202, re-sought by the
  SKU sent (an attestation's `criacaoIncertaAdota` must match ENSURE's verdict
  or nothing is sent); the import adopts only a draft with attempt evidence.
- An expired lock its run never stamped, on a draft with no record, reads
  `livre` at once. ENSURE and the first-create walk stop before the request
  deadline: 409 `PUBLICACAO_EXPIRADA`, nothing sent (the CLI has the lock's
  time). Follow-ups #2064 (narrow the walk), #2061 (ENSURE's fallback).
  Registers 307–320: `anuncios/README.md`.
- **Unsent edits of a PUBLISHED listing**: `anuncios/README.md`, «Unsent ERP edits».
- **Two writers share the edit rules**: `rascunho.ts` and the MCP
  (`apps/functions/src/mcp/shopeeListings.ts`) both decide through
  `shopeeEdicaoRascunho.ts` in `packages/schemas`. Change a rule there, never here.
- `app/api/internal/mcp/preflight` (`anuncios/mcpPreflight.ts`) answers the MCP's
  questions with the functions' Google identity, not an operator's token. READ-ONLY:
  no state-changing Shopee call and no Firestore write (`mcpPreflight.test.ts`). Its three
  `ERP_MCP_*` variables: `apphosting.yaml`; unset ⇒ 401.

## Stock sync (`lib/shopee/estoque/`, step 12)

The first SENDER of a quantity. Reasoning: `estoque/README.md`.

- No clock, no `next/server`, no `runTransaction`, no µs: `deps.nowMs` /
  `deps.agora` / `deps.esperar` are parameters.
- ONE task per ITEM, ≤ 50 models → ONE `update_stock`; attribution is per
  MODEL and `error` COEXISTS with `failure_list`, so `error === ''` proves
  nothing.
- The quantity is publish's ONE function, clamped UP to the promotion floor
  (`Σ seller_stock ≥ total_reserved − Σ shopee_stock`) — never down to
  `min_limit`. ERP kits SEND; a native Shopee kit (`kitNativo`) is
  `kit-derivado`.
- Holiday, FBS, CBSC, outlet, multi-warehouse and a promotion lock are
  DETERMINISTIC skips with a pt-BR cause and remedy.
- Burst ⇒ a delayed re-enqueue, no attempt consumed; daily ⇒ `pausadoAte` at
  the next 00:00 UTC+8. `ShopeeRateLimitError` EXTENDS `ShopeeApiError`.
- Shopee restores stock on a cancellation (announcement 1445), so the monthly
  reconciliação is an obligation, not a backstop.

## Price sync (`lib/shopee/precos/`, step 13)

The first SENDER of a price. Reasoning: `precos/README.md`.

- No clock, no `next/server`, no µs (`deps.nowMs` / `deps.agora`); ONE
  `runTransaction`, the job's class-B finalize.
- The unit is the WHOLE item: read, decided and ratio-checked together
  (BR 4×, SG 5×, over sent ∪ unsent-current models); the body is the diff.
- `tabelaNormal` via `precoDaTabela`, `roundReais`'d, read at SEND (push) or
  DRAIN (job) time, never at plan; compared to step 9's `precoDePrateleiraDe`.
- A model's price follows its ANCHOR's `propagatePriceToChildren` (D-9,
  `precoDoFilhoNaTabela`, shared with ML and publish): propagating ⇒ the
  anchor's price, else the child's own; the anchor is read for every model.
- BR only, cross-border (`is_cb`) refused; a rowed non-`BR` region only under
  `SHOPEE_SANDBOX === '1'` on the RESOLVED sandbox host (rule 6's exception).
- Promotions: send and classify, never pre-skip; a lock skips with NO link
  stamp. `error_update_price_fail` is a stamped `preco-recusado`, never a
  retry (probe B-3).
- Manual only (`enviar-precos`; the `atualizar-precos` job, TTL 180 days,
  report shards 187). Push 22 stays `ack`: Seller Centre edits fire it too.
- The SENDER obeys `SHOPEE_MODO_PRECO` (unset = off ⇒ 503 / job fails;
  `dry-run` writes nothing) + `SHOPEE_CANARIO_PRECO`, logs one
  `evento: decisao` line per item, and refuses a DROP past
  `SHOPEE_PRECO_MAX_QUEDA_PCT` (50; `variacao-suspeita`); a rise has no cap
  unless `…_ALTA_PCT` sets one. Both homes: §19.
- ONE conta ladder for both routes, `exigirContaParaPreco`. In the job a
  cancel lets only the listing in flight finish; the report counters are
  tier-0 `increment`/`maximum`, the plan checkpoint tier-1 `lastUpdateTime`;
  a stamped `erro` never carries Shopee's text.

## NF-e upload (`lib/shopee/nfe/`, step 14)

Uploads an aprovada tpAmb-1 SALE nfeProc before `ship_order`. Reasoning:
`nfe/README.md`.

- `onNfeAprovadaShopee` is TRANSITION-gated (`decideNfeUploadTransition` in
  `packages/schemas/src/nfeEnvioCanal.ts`, shared with ML), never level: the
  window's `nfe-totais` migration rewrites every aprovada doc. ⚠️ Never move
  the predicate into `nfe.ts` — that path fires `nfe-live`.
- SERPRO wait = `scheduleDelaySeconds` (invisible to the tasks emulator); #5 is
  a delayed self re-enqueue that spends no attempt.
- ONE `get_order_detail` before the upload (ours ⇒ `ja-enviado`; another key ⇒
  never overwritten, aviso — unless it is a CANCELLED sibling NF-e's key, which
  the re-emission replaces as a substitution), a read-back after it, a recheck
  ~15 min later. "Ours" = the key INSIDE the XML (alphanumeric CNPJ).
- The classifier reads `providerMessage`, never `.message`.
- Failure = the aviso `nfeUploadRejeitado` (one chave per pedido), plus
  `freteInicial.estado = error` for a DETERMINISTIC failure of this NF-e — a
  Shopee refusal, a SEFAZ reason or our own broken XML (class C; step 7's
  `erro-preservado`). The `MOTIVOS_*` sets are the only source of both. A
  validated upload or steps 5/7 (parcel moved, order cancelled) close the
  AVISO; the stamp clears only when step 7 writes an estado of the
  stock-removal set. ⚠️ So step 15 must NEVER gate `ship_order` on the frete
  not being `error` — that deadlocks the pedido whose note was re-sent (R2-5).
- Shopee text reaches an aviso only for `sefaz-pendente` /
  `recusa-desconhecida`, through `resumirTextoDaShopee`. The chave, a CNPJ or
  the XML never reach a log, a filename, a payload or a CLI line.
- No sweep: re-drive with `/enviar-nfe` (`PERM.pedido.write`, level predicate,
  202) or `enviar:nfe` (in process, enqueues nothing).

## Labels (`lib/shopee/etiqueta/`, step 15)

One stateless POST route; every call re-derives the phase from Shopee
(`get_order_detail` with ONLY `package_list,fulfillment_flag` +
`get_package_detail`) and advances within `ORCAMENTO_ETIQUETA_MS`. Reasoning:
`etiqueta/README.md`.

- ⚠️ `ship_order` is irreversible and NOT idempotent. A transport failure after
  it is an UNKNOWN outcome: answer 202 and re-read `is_shipment_arranged` on
  the next call; never re-send in-call. `package_already_shipped` (leading
  space on the page) means ARRANGED.
- ⚠️ Writes NOTHING to Firestore — no `printLabelId` (with `canPrint` it would
  misroute to Melhor Envio), no `codRastreio` (step 7's). Step 7 learns the
  arrange from codes 4/30/47.
- The invoice gate is the PACKAGE's `invoice_pending`, never
  `freteInicial.estado === 'error'`, never `INVOICE_PENDING`. Ownership is
  `provaDeIdentidadeShopee`, NOT the NF-e predicate (it refuses every SG
  order).
- `frete.read` reprints; an arrange needs `pedido.write` or `frete.write` (403 before
  `get_shipping_parameter`); `nfe-pendente` re-drives the NF-e through
  `nfe/reenvioNfe.ts` only with `pedido.write`, and is a TERMINAL 409.
- Downloads go through `shopeeCallArquivo` (bytes; the first byte decides). An
  unknown signature is a 502, never octet-stream (the print agent answers 200
  and prints nothing).
- No clock, timer, env, µs or `runTransaction` under `etiqueta/`: the route
  supplies the clock and the sleep, and the µs list above still says eight.
- Deploy `apps/shopee` BEFORE `apps/web`.

**Auto-arrange (step 15b, `pedidos/arranjoAutomatico.ts`).** On 1573's
channels (`CANAIS_ARRANJO_AUTOMATICO`) the code-4/30/47 arm ships unattended.

- ONE site: `rastrearPedidoShopee`'s `deps.arranjar`, supplied only by the
  arm's lazy default; `rastrear:pedido --live` passes none and never ships.
- The outcome field is `acaoArranjo`, never `acao` (#1087); a `frete` outcome
  resolves `frete` whatever it says.
- No Shopee answer escapes as an error — each is a desfecho; our own config
  error, gRPC errors and bugs are rethrown. The aviso write sits OUTSIDE that
  catch.
- It writes only avisos; between arrangers the ONLY guard is Shopee's
  (`is_shipment_arranged`, `package_already_shipped`).
- `sweepShopeeAutoArrange` (`pedidos/arranjoAutomaticoSweep.ts`, every 5 min)
  lists 1573's channels with `search_package_list`, keeps the hook's own
  `candidato`s and enqueues a synthetic code 30 each (a code 3 when the pedido
  is absent). It writes nothing; a rate limit ends the tick.
- `despachoAutomaticoPendente` (per package; `nfe` atencao, `manual` critico)
  and `etiquetaComPrazo` (90011/90012) open `/despacho/checkout`. Deploy
  `apps/web` (their `mensagens.ts` rows) BEFORE the functions.

## Returns (`lib/shopee/devolucoes/`, step 17)

Code 29 is a POINTER: one `get_return_detail` per delivery, written as ONE
incidente per `return_sn` at `shopee-devolucao-<return_sn>` on
`makePedidoIdShopee`'s pedido. Depth: `devolucoes/README.md`.

- Buyer data never reaches Firestore, a log or the corpus: the package's returns
  schemas STRIP (the one exception to "every object is `.passthrough()`") and
  declare only what the app reads.
- Watermark `relogioProvedorUs` — the detail's `update_time` through
  `microsDeSegundosShopee`, never `ultimaModificacao` (the web stamps wall-clock
  µs there). Newer writes; equal writes only if the content differs; older
  writes nothing. A stale detail neither opens nor closes the incidente or its
  aviso.
- `codigosDevolucao` (reverse `tracking_number` + `return_sn`, what the pedidos
  search reads) is outside that guard: `arrayUnion` only, never removed;
  `-` is no code. Backfill: `devolucoes:codigos` (README §20).
- origem 5 `pedidoShopee` (never 2 — the web reads origem 2 + digits as an ML
  claim), tipo `returns` FOR LIFE: a Shopee return blocks `finalizar` only.
  Terminal = {CLOSED, CANCELLED}; any other token, unknown included, is open.
- `devolucoes/acoesDevolucao.ts` holds NO `db`: `reclamacao/acao` re-reads the
  return live, refuses (409) what Shopee would, and enqueues a synthetic code 29
  so the importer — the single writer — reflects the action.
- `sweepShopeeReturns` (every 6 h at :35; valve
  `SHOPEE_DEVOLUCAO_SWEEP_DISABLED`) re-imports what code 29 never announces: a
  row newer, divergent, or breaking an importer invariant — only for returns
  updated in the last 15 days. It writes nothing itself.
- Aviso `reclamacaoAguardandoVendedor`, one per return; `prazo` = the nearest
  seller deadline; `relogioEvento = relogioProvedorUs + min(revisao, 999 999)`.
- Deploy: `apps/functions` → `apps/shopee` App Hosting → `apps/web` → this
  codebase's functions.

## Size charts (`lib/shopee/tabelaMedidas/`, step 18)

READ + RECORD here — templates are authored in Seller Centre; publish SENDS
the pick (see **Publish**). Depth and register rows 248–269:
`tabelaMedidas/README.md`.

- Two Shop-signed GETs behind `tabela-medidas/{lista,detalhe}`
  (`PERM.integracao.read`), UNCACHED (`no-store`): a template made a minute ago
  must appear. Paging stops on `next_cursor === ''`, an absent or repeated
  cursor, or the 2-page cap; the cursor is echoed verbatim and never crosses
  our HTTP boundary.
- A detail echoing ANOTHER id lists its row unnamed (`legivel: false`) — the
  projector's own rule, `ecoDivergenteTabelaShopee`. Both envelopes live in
  `@delfrance/schemas`, imported by the routes AND the web.
- The stored entry is the corpus shape `{ categoryId, size_chart_id, name }`
  per conta; `name` is the CATEGORY's label. Which entry a listing gets is ONE
  function in `@delfrance/schemas` (`resolverEntradaShopee`), read by publish
  and by `/medidas` — never a second copy (#1369). The base schema types each
  conta's value `unknown`: never tighten it (one odd value would block every
  save of the tabela).
- This app never writes `tabMedi`: the browser stages the pick in the tabela's
  own save.
- Both refusals are `product.error_param`; the sentence on `providerMessage`
  decides: a stale id → 404 `SHOPEE_TABELA_MEDIDAS_INEXISTENTE`, "Category id
  is invalid" → 404 `SHOPEE_TABELA_MEDIDAS_CATEGORIA_INVALIDA`. Publish's
  stale-template refusal calls the SAME classifier.
- `size_chart_limit` is advice, never a gate — but an explicit
  `support_image_size_chart: false` withholds publish's photo fallback.

## Native kits (`lib/shopee/kits/`, step 19)

Depth, registers 270–306 and 330–333: `kits/README.md`.

- `escolherArmaDePublicacao` picks item vs kit from the conta's links (shared
  classes: `classeDoVinculoShopee`). A first publish is a kit only when
  `ehKitVirtualEfetivo` (`ehKitVirtual` alone is REFUSED); once live-linked,
  the LINK decides.
- ONE recipe module, `receitaKitShopee.ts` in `@delfrance/schemas` — never a
  copy here, in `apps/functions` or `apps/web`. A plain component reads back a
  HIDDEN `component_model_id`: `has_model` decides; `0` never means "no model".
- `add_kit_item` is NOT idempotent and no create progress is stored: every kit
  command is an ENSURE from Shopee reads + the links. Same-SKU scan on create
  arms only (a hit refuses: import it); ONE call; `incerto` ⇒ 202. Link id from
  (conta, `item_id`), as step 9's import.
- **Every create arm holds the single-flight lease** (#1912,
  `criacaoKitEmCurso.ts`, README §2.1): taken before any link read, stamped
  right before the send, KEPT after `incerto`; a second run gets 409
  `SHOPEE_KIT_CRIACAO_EM_ANDAMENTO`. Needs `deps.aoVivo`; no transaction.
- One main per KIT (`--principal`); 1 tier, ≤ 9 models; every component sent.
- The composition is frozen and a quantity change is a SILENT 200: verify by
  read-back, never by the ack. A republish never blocks
  (`receita-divergente`); `--recriar` deletes the old kit only once the new one
  is live, equal to the ERP and newer; `--converter-em-kit` supersedes an
  ordinary listing (it keeps stock and price until deleted + re-verified).
- Two listings' `variashopee` rows can share a produto: filter by
  `idDoRef(produtoShopeeOuterRef) === linkDocId`, never by produto.
- Kit refusals are read by SENTENCE (`recusaKit.ts`). Stock: never
  (`kit-derivado`); price: `update_kit_item`; a recipe edit opens
  `shopeeKitReceitaDivergente` (vs `receitaKitConferida`).
- A refusal naming a CLI flag carries `acao` and the 202 `aguardarMs` (the
  lease's hold): the web keys on those, never on a sentence
  (`exigirAcaoSeHaComando`).

## Rules specific to this app

1. **No UI code** beyond the placeholder root page. Thin route handlers.
2. **Auth is per-endpoint**: Firebase ID token (`verifyCaller`) for
   `/api/marketplace/shopee/*`; the signed OAuth `state` for the callback; the
   `Authorization` HMAC over `callback_url` + raw body, keyed with the Push
   Partner Key (`SHOPEE_PUSH_PARTNER_KEY`), for the push receiver. No
   Firebase Auth user sessions, and no `verifyCaller` on the receiver — it is a
   server→server call from Shopee.
3. **All Firestore access via `@delfrance/data/admin/collections` handles** —
   raw `.collection()`/`.doc()`/`.collectionGroup()` is lint-banned (except the
   `lib/firebase/admin.ts` singleton).
4. **Secrets in Cloud Secret Manager** (`SHOPEE_PARTNER_KEY`,
   `SHOPEE_PUSH_PARTNER_KEY`, `SHOPEE_STATE_SECRET`). Never committed, and
   **never logged** — the partner key signs every call, the push key every push,
   and a `code` is a live credential until it is exchanged.
   A schema failure logs field PATHS, never the body: on the token endpoint that
   body IS the credential (#1015).
5. **CORS** is handled by `proxy.ts` (Next 16 middleware) for
   `/api/marketplace/*` only. The callback and the push receiver both sit OUT of
   the matcher already (no browser preflight) — step 3 needed no `proxy.ts` edit.
6. **Two apps, ONE code path.** Staging uses the ERP System **test** app against
   the sandbox hosts (`SHOPEE_SANDBOX=1`); production reuses the **live legacy**
   application against the production hosts. The difference is credentials and
   env, never a branch in code. ⚠️ `SHOPEE_SANDBOX` is therefore **opt-in**
   (exactly `'1'`), the OPPOSITE polarity of `MELHOR_ENVIO_SANDBOX`: an unset
   value on a deployed backend must mean production.
   ⚠️ ONE exception: step 13's price region gate lets the SG sandbox shop
   rehearse a price push, keyed on the RESOLVED sandbox host, so a
   production host can never reach it.

## Env

Every non-secret variable is documented in the repo-root `.env.example` (one
template set, #730), and the functions-only ones also in `functions/DEPLOY.md`;
the three secrets are in `.env.secrets.example` (rule 4). The rules:

- `SHOPEE_PUSH_CALLBACK_URL` is the EXACT url registered in the Shopee console,
  used byte for byte inside the HMAC base string; blank ⇒ the receiver answers
  503. So does a blank `SHOPEE_PUSH_PARTNER_KEY`, which never falls back to
  `SHOPEE_PARTNER_KEY` (**Inbound push**). Its `secret:` row in
  `apphosting.yaml` fails the build of any project whose Secret Manager lacks it.
- `SHOPEE_TASKS_REGION` falls back to `FUNCTIONS_REGION` and has no default —
  both unset THROWS on the first enqueue rather than dropping the task behind a
  204 (#1108) — and `apphosting.yaml` has NO row for it. ⚠️ Never a `value: ''` row in `apphosting.yaml`: App
  Hosting rejects the whole manifest before the build starts.
- `SHOPEE_TASKS_DISABLED='1'` is sweep-only mode: the receiver persists each
  push `failed` for the reprocess sweep. Never a silent drop, never a 5xx.
- **Functions-only** variables live in `functions/.env.deploy`; a value set in
  `apphosting.yaml` is read by nothing.
  - `SHOPEE_ORDER_BACKFILL_ENABLED` and `SHOPEE_PEDIDO_TRAVADO_SWEEP_ENABLED`
    (with `_DRY_RUN` and `_MAX_IDADE_D`) **SHIP OFF**; turning either on is
    migration-window work (root rule 8). ⚠️ The stuck-reservation horizon's
    EFFECTIVE age is 7–14 days (weekly schedule): nothing may document "7" as a
    promise.
  - `SHOPEE_LOST_PUSH_CONFIRM_DISABLED`, `SHOPEE_ARRANJO_AUTOMATICO_DISABLED`,
    `SHOPEE_ARRANJO_SWEEP_DISABLED` and `SHOPEE_DEVOLUCAO_SWEEP_DISABLED` are
    opt-in-to-DISABLE (`'1'` and nothing else), so unset is ON. ⚠️ The returns
    sweep is ON at the cutover deploy: it imports 15 days of returns and starts
    blocking `finalizar` (rule 8).

## CI

`ci-shopee.yml` carries exactly ONE suite job, `Shopee Cloud Tasks round trip`,
behind the required `CI gate (shopee)`. It runs `*.tasks.test.ts` and
`*.firestore.test.ts` against the firestore + functions + tasks emulators, and
its header lists every suite file and what each hop proves. The rules:

- A new file with either suffix joins THIS job — no new job, check name or
  gate-manifest row. The globs are disjoint between `vitest.config.ts` and
  `vitest.tasks.config.ts`, and
  `packages/config-eslint/rules/vitest-config-partition.test.js` reds a file
  matching no config, or two.
- ⚠️ The fetch kill-switch lives in the VITEST process and does **not** cover
  the dispatched function, which runs in the emulator's own process. Keep the
  tasks suites on paths that need no token, or on a conta that has none: one
  unstubbed refresh burns a real account's single-use refresh token.
- The emulator ignores `scheduleDelaySeconds` (firebase-tools#8254), so delays
  are pinned offline; it dispatches in FILE order with `fileParallelism: false`,
  and each file's `beforeEach` wipe is the ONLY isolation.
- ⚠️ The functions emulator fires the codebase's three Firestore triggers on
  every suite's writes, and conta ids `int-1`…`int-4` belong to the round trips:
  read `vitest.tasks.config.ts`'s header before seeding a trigger path or a
  conta id.
- ⚠️ **This lane owns no exclusion**: `ci.yml` still runs every
  `@delfrance/shopee-app` unit test, in its always-on `CI test channels` job
  (`CI test` excludes the workspace for that job, not for this lane). Do not
  drop the workspace from `CI test channels` without moving the offline job
  into this lane in the same commit.
- `push: paths:` is the closure of what the lane's code reaches (commented in
  groups in the lane); `pull_request:` has **no** `paths:` and never may.

## Dev

```bash
cd ../.. && cat .env.example .env.secrets.example > .env.local && cd apps/shopee   # ONE root template set (#730) — fill in
pnpm --filter @delfrance/shopee-app dev   # :3009
curl http://localhost:3009/api/health
```

Set `NEXT_PUBLIC_SHOPEE_URL=http://localhost:3009` so apps/web targets this app.

The `/canais/shopee/[id]` panel (step 21a) is the normal connect path —
**Conectar conta** starts the OAuth round trip from the browser. The script
below is now the headless fallback for when there is no web UI to click
through:

```bash
pnpm --filter @delfrance/shopee-app oauth:url --project <projectId> --integracao <integracaoId>
```

Open the printed URL, log in with the sandbox shop, and the browser lands on
`/canais/shopee/<id>?shopee=connected`. Opening the same URL twice must land on
`reason=bad_state` — that is the single-use attempt doing its job. On the test
app, leave the sandbox redirect-URL domain EMPTY (Shopee then validates nothing)
or register `localhost`.

The other CLIs — each one's flags, expected output and caveats — are in
`scripts/README.md`, and like `oauth:url` they are **never run by an agent**
(root CLAUDE.md rule 8; `reproduzir:pedido` only on fake captures). Fourteen are
**dry-run by default**; all but `reparar:linhas-legadas` CALL Shopee. ⚠️ ONE dry run
writes to Shopee: `publicar:anuncio` UPLOADS the pictures in both modes, because
`montarAnuncio` needs real `image_id`s to build a body at all.

## Deploy

Firebase App Hosting, own backend, root `apps/shopee`. Env + secrets via the
Firebase console / Secret Manager. The nested Cloud Functions codebase
(`functions/`) deploys separately — see **`functions/DEPLOY.md`**, including the
three IAM roles the receiver needs before it can enqueue. Since step 20 it
holds **twenty-one** functions: thirteen `onSchedule`s, five queues and three
Firestore triggers. `firebase.shopee.deploy.json` is **inert**; running it is a
manual coordinated human step, and the production rollout is a migration-window
step (root CLAUDE.md rule 8, #1998).

⚠️ An **ERP System** Shopee app has no console "Authorize" button, so
`oauth/start` (or the script above) is the only way to reach the consent page,
and the redirect URL's **domain** is registered per app in the Shopee console —
`https://<this-app>/api/oauth/shopee/callback`.

⚠️ **Static egress (#1531, `EGRESS.md`).** With the PII declaration ON, Shopee
refuses EVERY call from an undeclared IP, so each Shopee client takes
`shopeeConfig().fetch` (`core/egressoShopee.ts`): a proxy VM via
`apphosting.production.yaml` + three functions build vars. Infra: rule 8.
