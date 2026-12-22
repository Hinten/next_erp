# Checkout etiqueta (shipping-label) providers

The checkout screen's "emit / print label" action is a **registry of
carrier providers** keyed by `IntegracaoFrete` tipo. It is the port of the
legacy `emitirOuImprimirFrete` (`.old/lib/despacho/pages/emitirOuImprimirFrete.dart`),
which was one big `switch (tipo)`.

- `types.ts` — the `CheckoutEtiquetaProvider` contract + the injected `ui` /
  `deps` surfaces + the `EtiquetaOutcome` union.
- `intFrete.ts` — `resolverIntFrete`, WHICH freight integration an action
  dispatches on (below); every entry point calls it before the registry.
- `gates.ts` — the shared pre-gates every action runs before any provider.
- `registry.ts` — `PROVIDERS`, `resolveEtiquetaProvider`, and the shared entry
  point `emitirOuImprimirEtiqueta`.
- `providers/*` — one file per carrier.

## Adding a provider

A carrier that needs nothing the contract does not already carry is a
**provider file + one registry row** (steps 1, 2 and 7). A marketplace FETCH
provider is more: step 3 always, and steps 4–6 whenever it brings its own
client or asks the operator something. Shopee (#1523, step 15) is the worked
example — it needed every step below.

1. **Create `providers/<tipo>.ts`** exporting a `CheckoutEtiquetaProvider`:
   - `tipos` — the `IntegracaoFrete` values it claims (a provider may claim
     several; each tipo may be claimed by only one provider — the registry
     throws on a conflict at load time).
   - `reimpressao` — optional. `'mesmo-documento'` when a reprint hands back
     the SAME document and the carrier itself refuses a second shipment: the
     registry then skips the posted-risk confirm (gate 2 below). Absent means
     `'pode-duplicar'`, today's behaviour.
   - `emitirOuImprimir(input)` — return an `EtiquetaOutcome`. Assume the shared
     gates already ran (see below). Issue all I/O through the injected
     `input.deps.*` clients and `input.db`; every UI effect (confirm, toast,
     open URL, drive the ME buy modal, ask how a Shopee package ships) through
     `input.ui.*`. Never read a module singleton and never write Firestore from
     a print/emit path unless the flow genuinely owns that write.
   - Narrow every `catch` to a specific error class (e.g. the freight client's
     `FreightHttpError` / `FreightNetworkError`, via `freightErrorMessage`) and
     `throw err` for anything else — no generic catch (repo rule). A
     `FreightTimeoutError` (#1094) is a `FreightNetworkError` subclass whose
     message is the copy: put its arm FIRST, and never re-send a buy on it — the
     server may still be running the first one. A UI that offers the buy must
     not leave the button armed either: `EtiquetaComprarModal` shows a yellow
     notice and CLOSES on it, so the only way back is reopening after checking
     the pedido.
   - A provider that needs the `int_frete` DOCUMENT narrows on
     `input.intFrete.fonte === 'doc'` first (the type makes forgetting it a
     compile error).
2. **Add one `registry.ts` entry** — put the provider in the array passed to
   `buildProviderMap`. Done; `PROVIDERS` indexes it by its `tipos`.
3. **A marketplace provider flips its caps in the SAME change**:
   `FREIGHT_TIPO_CAPS[tipo].canFetchLabel` (`@delfrance/schemas`) and the tipo
   leaves `providers/unsupportedMarketplace.ts`. The drift guard in
   `registry.test.ts` reds either half alone — the cap alone shows fetch
   buttons that end in "ainda não suportada"; the provider alone never renders
   its buttons. ⚠️ Never flip a marketplace's `canPrint`: the fetch flow IS
   `canFetchLabel`, and `etiquetaRowState` tests `canPrint` first, so a pedido
   carrying a `printLabelId` would route "Imprimir" to Melhor Envio.
4. **A new client is a REQUIRED `EtiquetaProviderDeps` member** (Shopee:
   `shopeeClient`; Loja Integrada: `lojaIntegradaClient`; Amazon:
   `amazonClient`), never an optional
   one — an optional member compiles at a site that forgot it and answers
   "cliente indisponível" there. Thread it through the three entry points
   (`postSave.ts`, `reprintCheckout.ts`, the `/pedidos` row action
   `EtiquetaRowAction.tsx`) and the checkout screens that feed them
   (`CheckoutScreen`, `CheckoutSidebar`, `OutrosCheckoutsPane`,
   `OutroCheckoutModal`).
5. **A new operator question is a REQUIRED `EtiquetaProviderUi` member**
   (Shopee: `escolherEnvio`; the Loja Integrada paid re-check:
   `confirmarCiente`, the "Estou ciente do risco" warning), implemented by
   every screen that builds a `ui`: the checkout screen; the reprint modal,
   with the dialog element OUTSIDE its `<Modal>` (the #1096 wedge); and, on
   `/pedidos`, `EtiquetaAcaoHost`, which serves the page's dialogs so a flow
   outlives the row's HoverCard.
6. **The row action's client-presence branch**: `EtiquetaRowAction.tsx` decides
   per tipo whether a fetch button is live (`mercadoLivre` → `mlClient`,
   `shopee` → `shopeeClient`, `amz` → `amazonClient`, anything else →
   disabled). A new fetch provider adds its branch, or its buttons stay
   disabled.
7. **Write a unit test** `providers/<tipo>.test.ts` with injected fakes (see
   the existing per-provider tests). Do not hit Firestore or the network.

`resolveEtiquetaProvider` falls back on its own: a tipo with no exact provider
that is `marketplaceOwned` → `unsupportedMarketplace`; anything else → the
generic label. So the fallbacks stay correct even before you register a new
marketplace provider — except for a ROUTER (below), which is not
marketplace-owned and MUST have its exact row, or it gets the generic label.

## Router provider

A **router** tipo (`labelMode: 'roteado'`) is not a carrier: its `int_frete`
doc holds a `mapa` from a channel's shipping methods to the carriers the ERP
drives, and a pedido still pointing at it has no carrier yet. Loja Integrada is
the one router (master plan step 15): the store mints no label, so the label is
that of the carrier the conta's `mapa` (or the operator) routes the pedido to.

- **The caps** set `labelMode: 'roteado'`, `marketplaceOwned: false`, a null
  `channel` and every `can*` false. Each `can*` would claim for the router doc
  a capability only its target has (`canPrint` would send a `printLabelId` to
  Melhor Envio), and `marketplaceOwned` would lock a Frete tab that must stay
  reachable. Two predicates read it: `ehFreteRoteado(tipo)`, and
  `isFreteSelecionavelManualmente(tipo)` — the manual pickers' filter, which
  excludes a router as well as an owned tipo (`!isFreteMarketplaceOwned` alone
  would offer the router doc as a carrier).
- **The provider** (`providers/lojaIntegrada.ts`) routes, then delegates. It
  calls the `apps/loja-integrada` backend's
  `PUT …/pedidos/[pedidoId]/rota-etiqueta` through `deps.lojaIntegradaClient`
  (`lib/loja-integrada/rotaEtiqueta.ts`), with no `escolha` at checkout. The
  route re-points the pedido server-side with a guarded write and answers the
  routing fields only — never the target document, which may hold
  credentials. The provider lays those fields over the freight
  (`aplicarRotaLi`, which the `/pedidos` host reuses for a registered route),
  reads the target through `resolverIntFrete` under the
  operator's own permission, and hands the target's provider the routed
  freight. The shared gates already ran under the router, so it calls the
  target's `emitirOuImprimir`, never the registry's entry point. The target
  provider comes from an INJECTED resolver (the registry's own
  `resolveEtiquetaProvider`), so the provider file does not import the
  registry.
- **Its answers**: `roteado` and `ja-roteado` delegate — `ja-roteado` with no
  second call; a refusal is notified with its copy and returns `unsupported`,
  and where the operator's own pick could route what this call could not (a
  method the `mapa` does not map, a missing or unusable target, no endereço,
  an invalid override — never a guard on the pedido or on the Loja Integrada
  doc: "Definir transportadora" repeats this very call), the copy adds the hint to
  use "Escolher transportadora…" on `/pedidos`; a call that decided nothing (no
  client, the network, a 403, a conflict) is an `error` with its own copy,
  never the raw message. Every routing field is taken as answered, a `null`
  option included: the caller's freight still names the Loja Integrada doc, so
  its option belongs to that ref, and a target with no usable option quotes
  first rather than buying a service nobody chose for it.
- **The `/pedidos` row** offers `'rotear'` for a pedido on the router doc
  (`etiquetaRowState`, placed after every capability and before
  `'unsupported'`): "Definir transportadora" routes by the stored override or
  the `mapa`; "Escolher transportadora…" asks the host's picker first (the
  shared targets query, preselecting what "Definir" would pick). It ROUTES
  ONLY — the label is a separate click on the next hover — and registers the
  answer with the host (`registrarRota`), because the route writes no
  `ultimaModificacao` and the list may never repaint. Both buttons are off
  without the client (fail closed); the picker's is also off while its targets
  load, and when they could not be read (it says so, rather than offering an
  empty list). A pedido routed to a pickup or recipient-paid carrier
  (`labelMode 'none'`) then says its label is printed at the checkout.
- **The Frete tab** renders a read-only router panel for a pedido on the router
  doc, while its header and integração picker follow the estado lock: a
  duplicated pedido (back at `iniciado`, still on the doc) is re-pointed there
  by hand; a paid one is not.
- **The drift guard** (`registry.test.ts`, rule 4): `labelMode 'roteado'` ⇔
  the tipo resolves to the router, and a router is never marketplace-owned and
  sets no `can*`. The cross-table test in
  `packages/schemas/src/shared/marketplace.test.ts` pins the other side:
  `MARKETPLACE_TIPO_CAPS.etiqueta 'emit'` ⇔ `labelMode 'roteado'`.

The router checklist, then — in ONE change, since the guard reds any half:

1. the caps row;
2. the provider and its registry row;
3. the client, threaded as a REQUIRED dep (step 4 above);
4. the operator questions the TARGETS ask (step 5 above) — the router itself
   asks nothing, and its carrier picker is a `/pedidos` host member, not a
   provider capability;
5. the row's routing branch, `FreteCell`'s HoverCard, the host key, the
   pickers, the Frete tab and the checkout's buy bridge (which opens the modal
   with the live, routed freight);
6. the drift-guard rule.

## Reachability: the integração a Shopee pedido may have none of

`resolverIntFrete` is the one rule behind all three entry points (the checkout
post-save, the "Outros Checkouts" reprint and the `/pedidos` row action). When
the frete block's `externalOptionIntegracao` names a **marketplace-owned** tipo,
that tipo is the dispatch, with or without an `int_frete` document:

- the document is used only when it names the SAME tipo → `fonte: 'doc'`;
- otherwise — no `integracaoFreteOuterRef`, a dangling ref, a document of
  another tipo → `fonte: 'bloco'`, `id: null`, `data: null`.

Since 2026-11-18 (Lucas reversed step 20's Q1 (a)) a Shopee pedido the
importer CREATES for a conta with an active `int_frete` doc carries that doc's
ref and dispatches as `'doc'` — the document's tipo is `shopee`. The stamp is
create-only and never backfilled, so a Shopee pedido created while its conta
had no active doc (or, on staging only, one imported earlier) keeps a `null`
ref and dispatches as `'bloco'`: still a supported case. A
MIGRATED legacy one carries the legacy FreteShopee document's ref and dispatches
as `'doc'` when that document's tipo is `shopee`. ⚠️ The Shopee provider reads
neither shape, and both stay live, so nothing may assume "Shopee ⇒ `'bloco'`"
or "Shopee ⇒ `'doc'`".

It WIDENS, never narrows: a block naming a non-marketplace tipo changes
nothing, and no document still means "sem integração". `'bloco'` therefore only
ever reaches a marketplace provider — `resolveEtiquetaProvider` never sends a
marketplace tipo to Melhor Envio or the generic label, and both of those refuse
`'bloco'` anyway ("Integração de frete não encontrada.").

## The marketplace providers

`mercadoLivre` is **implemented** — `providers/mercadoLivre.ts` (port of the
legacy `emitirEtiquetaMercadoLivre`) fetches the marketplace-generated label
through the apps/mercado-livre proxy route (`GET …/etiqueta`, PDF or ZPL2) and
sends it to the print agent. ML's `invoice_pending` reject auto-recovers: the
provider (re)sends the pedido's latest eligible production sale NF-e (`enviar-nfe`, 202 =
enqueued), waits 15s for ML to process it, then retries the fetch exactly once.

`shopee` is **implemented** — `providers/shopee.ts` (#1523, step 15; the port of
the legacy `gerarEtiquetaShippingShopee`). It is a bounded, RESUMABLE loop over
ONE stateless route on `apps/shopee`, `POST /api/marketplace/shopee/etiqueta`,
which re-derives the phase from Shopee on every call. The server files define
what it answers — the 202 bodies in
`apps/shopee/lib/shopee/etiqueta/pendenteEtiqueta.ts`, the pickup/drop-off
question in `modoDeEnvio.ts`, the 200/409/403 responses in
`respostaEtiqueta.ts` (all three in that folder); `apps/web/lib/shopee/wire.ts`
mirrors the 202 by name:

| answer                                      | what the provider does                                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 200 — the file                              | prints it (below)                                                                                                              |
| 202 `aguardar`                              | sleeps `tentarEmMs` clamped to [2 s, 15 s]; ONE blue toast per phase                                                           |
| 202 `escolher-envio`                        | `ui.escolherEnvio` (pickup address/slot or dropoff), titled with the pedido; the answer rides the NEXT call only               |
| 202 `baixar-por-pacote`                     | one call — and one file — per listed package, with `pacote`; toasts say "Etiqueta i de n"                                      |
| 409 / 403                                   | `error` with the backend's own sentence (a 409's `mensagem`)                                                                   |
| network failure                             | `error`: "Falha de comunicação com a Shopee…", saying a re-click continues                                                     |
| our own deadline (the call's `AbortSignal`) | `error`: the give-up sentence (below)                                                                                          |
| a malformed 2xx (no label, no known 202)    | `error`: the client's `ShopeeClientRespostaInvalidaError` sentence — a version skew, or a request that never reached the route |

None is retried automatically — the re-click is the retry, and it is safe
(below).

- **The bounds** (`SHOPEE_ETIQUETA_LIMITES`): MACHINE time per click — calls
  and sleeps; the operator's dialog time is excluded — is `totalMs` (120 s).
  Before each call `restante = totalMs − gasto`; a call is started only with
  at least `pisoPorChamadaMs` (45 s: the server's 30 s budget plus one
  download) left, unless it carries the operator's answer, and its
  `AbortSignal` fires at `min(porChamadaMs, max(restante, pisoPorChamadaMs))`
  (`porChamadaMs` = 75 s). ⚠️ The honest bound: no call starts after
  `totalMs`; a click holds the station at most `totalMs` of machine time, plus
  at most ONE call of `pisoPorChamadaMs` when that call carries the operator's
  answer — ≤ 165 s. Not in it: the dialogs, and the print agent's hand-off
  (unbounded until #1678), once per file. At most 8 questions per PACKAGE.
  Bounding — and aborting early — is safe here because the route is
  resumable: a re-click re-derives the phase, the server never ships a package
  twice (a repeated `ship_order` reads as arranged) and a reprint is the same
  document, so "timeout, then re-click" converges. The give-up sentence is
  chosen from the last 202's `progresso`, never parsed from text: every
  package arranged ⇒ "O envio JÁ ESTÁ ORGANIZADO…", otherwise "A Shopee ainda
  não respondeu…".
- **A cancelled question** is not silent: a yellow toast says the label was
  not printed and points to the pedido's row or "Outros Checkouts" — the
  checkout resets right after.
- ⚠️ **Known limit — many packages**: a `baixar-por-pacote` order downloads one
  label per call against the same budget, and a re-click restarts at the
  FIRST listed package. An order with many packages may therefore never reach
  its tail within one click, reprinting its first labels each time (the same
  documents, never a second shipment). Rare at this seller's volume;
  documented, not fixed.
- **The print agent** gets only the three types it routes on, as their BARE
  essence (`mimeParaAgente`: `text/plain; charset=utf-8` ⇒ `text/plain`); any
  other type is DOWNLOADED with a yellow notice, because the agent answers 200
  for a type it cannot print and prints nothing. A PDF prints at
  `TAMANHO_DO_PDF_SHOPEE` (`'a4'`, legacy parity, UNVERIFIED until the first
  real BR label); the thermal ZIP and a bare ZPL at `'etq'`. A file in another
  format than the one asked for still prints, with a yellow notice
  (`avisoDeFormato`).
- **`reimpressao: 'mesmo-documento'`**: no posted-risk confirm. Without it the
  confirm would fire on every reprint (`aguardandoPostagem` follows our own
  arrange) and on step 14's `error` stamp.
- **No NF-e logic on the web**: `nfe-pendente` is a terminal 409 whose sentence
  already says what the server did (it re-drives the NF-e when the caller may
  edit pedidos). `frete.externalId` is never read — it is `null` on every split
  Shopee order by design.
- **Deploy `apps/shopee` BEFORE `apps/web`**: the reverse posts to a route that
  does not exist yet.

`amz` is **implemented** — `providers/amazon.ts` (step 15). ONE call per click
to the `apps/amazon` route `POST /api/marketplace/amazon/etiqueta`, with
exactly `{ pedidoId }`, through `deps.amazonClient`. The route decides
everything from the stored pedido and the LIVE Amazon order: for a scheduled
pickup it answers that schedule's label; for an order not scheduled yet whose
NF-e Amazon has accepted, the same call schedules the pickup first (that needs
`pedido.write` or `frete.write`; `frete.read` prints a scheduled one).

- **ZPL only.** The route answers the label's ZPL as `text/plain`, an
  attachment named `amazon-<orderId>.zpl`, and the client refuses any other
  200 (another type, an empty or blank body, markup served as text). Nothing
  ever asks Amazon for a PDF: `formato: 'pdf'` still prints the ZPL on the
  thermal printer, with a yellow notice. The print agent gets the CONSTANT
  `text/plain` (never the answer's header: a `; charset=…` a proxy appended
  would match nothing in the agent's `==`) at `'etq'`, and the bytes as the
  `Blob` the route sent, never decoded to text.
- **The NF-e comes first.** Amazon schedules only after it accepts the pedido's
  NF-e, and the checkout emits the NF-e right before the label, so the
  checkout's FIRST print normally answers 409 `AGUARDANDO_NFE`. Its
  `nfe-em-processamento` copy asks the operator to wait and reprint from
  `/pedidos`; `nfe-recusada-pela-amazon` and `nfe-nao-enviada` point to the
  pedido's NF-e aviso instead. No polling, and no NF-e logic on the web.
- **The copy** (`lib/amazon/erros.ts`) is an exhaustive `Record` over
  `CODIGO_ERRO_ETIQUETA_AMAZON` and another over `MOTIVO_ETIQUETA_AMAZON`. A
  409's `motivo` is a plain string in the envelope (`erroEtiquetaAmazonSchema`),
  narrowed here: a slug this build does not know yet gets a neutral sentence.
  Amazon's own rejection code is never shown (the backend logs it). Where the
  ERP cannot print — the valve off, a refused first schedule the ERP will keep
  refusing, an unusable label — the sentence names Seller Central as the way
  out.
- **A wait, never "tente de novo".** The label call can be the call that
  SCHEDULES, and a call cut on our side may still be running at Amazon: an
  immediate second click would send a second first-time schedule beside it.
  So a timeout, a 503 `AMAZON_INDISPONIVEL`, a codeless 5xx and a network
  failure all ask to wait about a minute and reprint from the order list, and
  the call's deadline (`PRAZO_ETIQUETA_AMAZON_MS.longo`, 360 s) outlasts the
  backend's 300-s ceiling plus the #1094 margin (pinned by
  `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`), so the
  station never gives up while the route may still be scheduling. The route's
  own worst case is 240 s; in the common case it answers in seconds.
- **No stored label.** The print writes no pedido, freight or label: every
  print and reprint asks Amazon, and the order import mirrors the schedule
  onto the freight block later.
- **`reimpressao: 'mesmo-documento'`**: a print over a scheduled pickup books
  nothing new and answers that schedule's label, so there is no posted-risk
  confirm (a scheduled pickup reads `aguardandoPostagem`).
- `frete.externalId` and `intFrete` are never read: a migrated pedido may carry
  an incomplete freight reference, and the route resolves the conta and the
  order from the pedido itself.
- **Deploy `apps/amazon` BEFORE `apps/web`**: the reverse posts to a route that
  does not exist yet.

The remaining marketplace carriers route to `unsupportedMarketplace` (a toast +
an `'unsupported'` outcome). When their fetch flows land, each should
reproduce the corresponding legacy call from `emitirOuImprimirFrete.dart`
(`tipoEtiqueta` is the PDF-vs-ZPL2 selection; `zpl2` below is
`tipoEtiqueta == FORMATO_ETIQUETA.zpl2`):

| Tipo (`IntegracaoFrete`) | Legacy call                                                 | Notes                                    |
| ------------------------ | ----------------------------------------------------------- | ---------------------------------------- |
| `magalu`                 | `gerarEtiquetaMagalu(contaUid: pedido.integracao_id, zpl2)` | Account is the pedido's `integracao_id`. |

### Loja Integrada: how the route is resolved

`lojaIntegrada` is not a fetch channel: it is the router above. Which carrier a
pedido is routed to is decided by ONE pure resolver in `@delfrance/schemas`
(`mapaFreteLojaIntegrada.ts`), which the backend route and the web's read-only
preview (`preverRotaEtiquetaLi`) both call:

1. an operator's choice ("Escolher transportadora…") names the target;
2. else a stored per-pedido override (`freteInicial.integracaoTargetOuterRef`)
   does — and an override that names no valid target is REFUSED, never
   replaced by the `mapa`;
3. else the conta's `mapa` row whose key is the pedido's FULL shipping-method
   key (`<id>---<code>`, from `externalOptionData`) does, when that row is
   mapped (decided by its `integracaoUid`, never by its denormalised tipo).

The target must be an active doc of one of the five label tipos
(`TIPOS_ALVO_MAPA_FRETE_LI`). A Melhor Envio target needs a service: the
stored one beside its own ref, else the method's own Melhor Envio row's, else
the route refuses (`alvo-sem-servico`). Every refusal has its operator copy in
`lib/loja-integrada/rotaEtiqueta.ts`.

## What the shared gates guarantee (providers may assume these already ran)

`registry.emitirOuImprimirEtiqueta` resolves the provider (pure, no I/O), then
runs `runEtiquetaGates`, so by the time `emitirOuImprimir` is called:

1. **Sem frete skipped** — `frete.modalidade === '9'` (semFrete) short-circuits
   to a silent `skipped`; a provider never sees a no-shipment frete. This gate
   runs for every provider.
2. **Already-posted reprint confirmed** — when
   `frete.estado !== 'checkFinalizado' && isFreteJaPostado(frete.estado)`, the
   operator has confirmed the duplicate-label risk (`ui.confirmRisk`); declining
   short-circuits to `skipped`. ⚠️ SKIPPED for a provider declaring
   `reimpressao: 'mesmo-documento'` (Shopee, Amazon): its whole rationale is a
   duplicate PAID label, which that provider cannot produce.
3. **Integração resolved** — the caller resolves the freight integration
   through `resolverIntFrete` and passes it as `input.intFrete`
   (`IntFreteResolvido`: `fonte: 'doc'` with the document, or `fonte: 'bloco'`
   with the marketplace tipo alone); a provider never re-reads it, and never
   has to handle a missing integração.
