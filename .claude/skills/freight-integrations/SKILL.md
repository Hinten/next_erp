---
name: freight-integrations
description: >-
  Domain reference for freight (frete) in this monorepo — the Melhor Envio
  OAuth → quote → buy-label → print → track → webhook flow, the `int_frete`
  config collection and its per-tipo bodies (retiradaNaLoja / motoboy / fob /
  melhorEnvios / marketplaces), the `freteInicial` block on a pedido, the Frete
  tab in the pedido form, and the `/pedidos` etiqueta row action. Use when
  implementing, debugging or reviewing freight: Melhor Envio, melhorEnvios,
  etiqueta, label, frete, cotação / quote, carrinho / cart, checkout, Jadlog,
  Correios, declaração de conteúdo / DC-e, agency / agência, OAuth token
  refresh, the freight HTTP client, the ME order-status webhook, or adding a
  new freight tipo. Triggers on work in `apps/melhor-envio` or
  `packages/integrations/freight-br`, and on terms like intFrete, freteInicial,
  externalOptionId, externalOptionIntegracao, externalOptionData,
  comprarEtiqueta, addToCart, ensureCartAgency, calculate,
  loadMelhorEnvioContext, tokenMelEnv, printLabelId, codRastreio,
  FREIGHT_TIPO_CAPS, marketplaceOwned, labelMode, canFetchLabel,
  resolverIntFrete, and adding a new freight provider / integradora
  (marketplace freight, emit vs fetch labels).
---

# Freight integrations

The freight domain ports the legacy Flutter ERP's despacho/frete flow with
**byte-compatible Firestore wire shapes** (the migrated corpus is stored in
them, so a field rename or shape drift orphans inherited data). The only
**live emit** provider today is **Melhor Envio** (ME) — a shipping aggregator
with an OAuth API for quoting, buying and printing labels across many carriers
(Correios, Jadlog, …); **Mercado Livre** and **Shopee** are the live **fetch**
providers (the marketplace generates the label, the app fetches + prints it).
The architecture is built so other providers (marketplace freight, another
aggregator) slot in by **category** — see *Provider categories* below.

## Where it lives (architecture map)

| Layer | Path | Holds |
| --- | --- | --- |
| **ME core** (platform-neutral) | `packages/integrations/freight-br` (`@delfrance/integrations-freight-br`) | OAuth, token lifecycle, the `MelhorEnvioApi` client, `calculate`/`cart`/`comprarEtiqueta` pipeline. **Deps: `zod` + `@delfrance/core`** — no firebase, no Next. Tests mock `fetch`. Every server-side ME call has a deadline (`PRAZO_ME_MS` in `melhor-envio/prazos.ts`, #1679): reads 10–20 s, the cart insert 30 s, `checkout` 60 s, `generate` 45 s, `/oauth/token` 20 s; a stall throws `MelhorEnvioTimeoutError` (a `MelhorEnvioNetworkError` subclass), which the routes answer `504 { code: 'ME_TIMEOUT' }`. `DURACAO_MAXIMA_COMPRAR_MS` (210 s) bounds a whole buy below the backend ceiling. |
| ↳ browser-safe client | `freight-br/src/http-client` (subpath `…/http-client`) | The typed `FreightHttpClient` `apps/web` calls (`.conta()`/`.comprar()`/`.imprimir()`/`.rastrear()`/`.calculate()`) + pure builders (`buildCartItem`, `buildCalculatePayload`). Every method has a deadline from `FREIGHT_NIVEL_POR_OPERACAO` (#1094): `curto` 60 s for reads (`.situacaoEtiqueta()` included), `longo` 360 s for `comprar` (past the platform's own 504); a timeout — a gateway 504, or the route's coded `504 ME_TIMEOUT` (`origem: 'provedor'`) — is a `FreightTimeoutError` (a `FreightNetworkError` subclass) whose message is the operator copy. The route wire codes live here too (`FREIGHT_CODIGO_*`), imported by the server, so the two sides share one literal. |
| **ME app** (API-only) | `apps/melhor-envio` (`@delfrance/melhor-envio-app`, `:3005`) | Thin route handlers under `app/api/freight/melhor-envio/{oauth/start,calculate,conta,comprar,imprimir,rastrear}`, the OAuth `callback`, the `webhooks/melhor-envio` receiver, and `lib/freight/*` (`loadMelhorEnvioContext`, the Firestore token store, signed-state HMAC, error→HTTP mapper). Has its **own** `CLAUDE.md`. |
| **Web UI** (client-first) | `apps/web/app/(app)/pedidos/_components` + `…/logistica` | Frete tab (`tabs/FreteTab.tsx` + `tabs/frete/*`), the `/pedidos` etiqueta row action (`EtiquetaRowAction` → `EtiquetaComprarModal`; its confirm and Shopee pickup dialogs and its in-flight state live in the page-level `EtiquetaAcaoHost`, because the FreteCell HoverCard unmounts the row on a mouse move), the object-view print/track panel (`EtiquetaMelhorEnvioPanel`), the `/logistica` `int_frete` CRUD. `useFreightClient()` targets the ME app via `NEXT_PUBLIC_MELHOR_ENVIO_URL`. |
| **Schemas** | `packages/schemas/src/integracao.ts` + `packages/schemas/src/shared/frete.ts` | `intFreteSchema` (the config doc, discriminated by `tipo`), `freteDoPedidoSchema` (`freteInicial`), `volumeSchema`, `PERM.frete`, and **`FREIGHT_TIPO_CAPS`** (the per-tipo capability table). Source of truth → `firestore.rules`. |

Freight does **not** use a `core/plugins` registry contract (the old
`FreightProvider` was removed — #262): that 3-method shape couldn't express
OAuth, cart→checkout→generate, agency resolution, per-tipo UI, or the fetch /
read-only category. The real provider-neutral surface emerged bottom-up —
`FreightHttpClient` + `FREIGHT_TIPO_CAPS` (see *Provider categories*).

## Provider categories

Every freight `tipo` is one of three categories. The per-tipo flags live in **one
table** — `FREIGHT_TIPO_CAPS` in `packages/schemas/src/shared/frete.ts`
(`Record<IntegracaoFrete, FreightTipoCapabilities>`) — the single source of truth
the etiqueta dispatch (`etiquetaRowState`) and the Frete tab read. Adding a `tipo`
without a caps row is a **compile error**.

| Category (`labelMode`) | Who makes the label | Status / tracking | Frete tab | Examples |
| --- | --- | --- | --- | --- |
| **emit** | the app buys + generates it (OAuth → quote → cart → checkout → generate → print) | a freight **webhook** (`webhooks/melhor-envio`) | editable | `melhorEnvios` |
| **fetch** | the **marketplace** generated it; the app fetches + prints | the marketplace **order-sync** (its own webhook), NOT a freight webhook | **read-only** (`marketplaceOwned`); `lojaIntegrada` remaps via `int_frete.mapa` to a target carrier | `mercadoLivre` / `shopee` — live (`canFetchLabel`, their only `can*`); `amz` — implemented (step 15, the same single flag; its label route is on `apps/amazon`); `magalu` / `lojaIntegrada` — Phase 5/6, stubs today |
| **generic / none** | no carrier API — the app renders the label itself from the pedido (`generic`, `lib/etiqueta-generica/`) or there is none (`none`) | none (manual) | editable | `motoboy` / `outros`; `retiradaNaLoja` / `fob` |

⚠️ **The `can*` flags drive behavior, and `labelMode` now drives one branch of
it too** (#376). `etiquetaRowState` reads:

```ts
if (caps.canPrint && (caps.labelMode === 'generic' || printLabelId != null))
  return { action: 'imprimir', … };
```

so a **generic** tipo (`motoboy` / `outros`) offers "Imprimir etiqueta" as soon
as frete is configured — there is no buy step, so no `printLabelId` to gate on —
while `melhorEnvios` keeps its bought-label gate. `labelMode` is still
descriptive for the *marketplace* categories; it is `'generic'` that is
load-bearing.

Printable today: `melhorEnvios` (bought label) plus `motoboy` / `outros` (an
on-demand PDF rendered client-side from the pedido — `lib/etiqueta-generica/`).
Fetched: `mercadoLivre`, `shopee` and `amz` (step 15; its label route is on
`apps/amazon`, so the print works once that app is deployed, before
`apps/web`) (`canFetchLabel` → the row's `'fetch-label'` action).
`retiradaNaLoja` / `fob` are `labelMode: 'none'` and still resolve to
`unsupported`, as does every other marketplace-owned tipo (`magalu`).

### The etiqueta dispatch — `apps/web/lib/checkout/etiqueta/README.md`

The provider registry, its drift guard, the contract and the steps to add a
provider live in that README. Two traps are worth carrying here:

- ⚠️ **Never flip a marketplace `canPrint`** — not even once its fetch flow and
  client route exist. That flow IS `canFetchLabel`, and `etiquetaRowState`
  tests `canPrint` FIRST, so a marketplace pedido carrying a `printLabelId`
  would route "Imprimir" to the ME backend. Shopee (#1523) flipped
  `canFetchLabel` ALONE; its `channel` stays `null` (a FREIGHT HTTP segment —
  its label route lives on `apps/shopee`).
- ⚠️ **Resolve the integração with `resolverIntFrete`** (`intFrete.ts`), never
  by requiring the `int_frete` document: a marketplace-owned tipo in
  `freteInicial.externalOptionIntegracao` dispatches with or without one
  (`fonte: 'bloco'`). Since 2026-11-18 (Lucas reversed step 20's Q1 (a), "no
  pedido this app imports points at it" — this skill used to say "Shopee's
  step 5 sets none") a Shopee pedido the importer CREATES carries the conta's
  active `int_frete` ref when the conta has one, and one created earlier keeps
  its `null`; a migrated legacy one carries the legacy FreteShopee doc's ref. Either ref dispatches as `'doc'`
  when that doc's tipo is `shopee` — the Shopee provider reads neither.

### The provider-neutral surface (what every category writes through)

- `freteInicial.externalOption*` — `externalOptionId` (string), `externalOptionIntegracao` (the **tipo** enum), `externalOptionData` (opaque `Record<string,unknown>` — any provider's quote/option blob).
- `freteInicial.printLabelId` / `codRastreio` — label id + tracking code; the webhook finds a pedido by `printLabelId`.
- `freteInicial.estado` — `EstadoFrete` (27 states); `isFreteJaPostado` / `ESTADOS_FRETE_NAO_POSTADO` gate the re-emit/reprint risk confirm.
  - ⚠️ **Two different questions — don't reuse one for the other (#702).** `isFreteJaPostado` = "has a label likely been emitted" → gates label re-emit/reprint (the risk confirm). `podeAutorizarDespacho` / `ESTADOS_FRETE_PRE_AUTORIZACAO` = "may a payment authorize dispatch from here" → used by the pedido estado reconcile. Negating the first one authorizes dispatch out of `emSeparacao` / `empacotado` / `checkFinalizado` and regresses warehouse (and stock) progress.
- `int_frete.mapa` — the marketplace shipping-option → target `int_frete` + `targetTipoIntegracao` routing table (the fetch category's remap).
- `FreightHttpClient` (7 methods) — already provider-neutral; only the route paths are ME-specific today. A new method must be given a tier in `FREIGHT_NIVEL_POR_OPERACAO` (a compile error until it is): `curto` only if repeating it is harmless.

### Status-update pattern (estado + tracking)

The ME webhook (`apps/melhor-envio/app/api/webhooks/melhor-envio/route.ts`) is the
template every provider follows: **find** the pedido by its label/tracking key →
**map** the provider status to `EstadoFrete` (`meStatusToEstadoFrete`) → **guard**
terminal states (`entregue`/`cancelado` never regress; a late, out-of-order event
can't downgrade) → **idempotent patch** of `freteInicial.estado`/`codRastreio`. A
new provider supplies only its signature verification + status map; the
find/guard/patch core is reusable — extract `applyFreightStatusUpdate` to
`@delfrance/data/admin` when a 2nd caller (webhook OR order-sync poll) appears.
(That house rule has since been exercised once: the triplicated notification
persistence became `@delfrance/data/admin/notifications` — see the
`webhook-notifications` skill.)

The receiver runs on the shared enqueue-first notification pipeline since #1595
(`lib/freight/notificacao.ts` + the nested `functions/` task handler and
reprocess sweep) — it used to process inline, so a Firestore outage mid-webhook
lost the update.

## The flow (happy path)

```
1. CONNECT   OAuth: /oauth/start → ME consent → callback exchanges code →
                token persisted in int_frete/{id}/tokenMelEnv (single-token)
2. QUOTE     POST /me/shipment/calculate → list of carrier options
                (each quotable OR errored). User picks one → externalOption* cache
3. BUY       POST /me/cart (addToCart) → checkout → generate. Idempotent pipeline
                in comprarEtiqueta.ts: getOrder → resume if already paid_at
4. PRINT     POST /me/shipment/print → { url } printable label
5. TRACK     POST /me/shipment/tracking → status keyed by order id
6. WEBHOOK   ME posts order-status changes → webhooks/melhor-envio (HMAC) →
                maps to estadoFrete; terminal states never regress
```

The buy is driven from the **`/pedidos` row action** (`EtiquetaRowAction`), not
the object view — `EtiquetaMelhorEnvioPanel` only prints/tracks an already-bought
label. The comprar route is **server-authoritative**: it reads the persisted
`freteInicial.printLabelId` from the fresh pedido doc (and ignores the client's
value — #1677), so a SEQUENTIAL re-click or a stale client re-buy
**resumes/reprints** the same label instead of double-spending.

**Buying again after the label died.** A row that holds a bought label offers
"Comprar nova etiqueta…" while the goods are here (`podeComprarNovaEtiqueta`). The
buy window (`recompra`) asks `situacao-etiqueta` first: cancelled or expired → a
tick naming the old label, then `comprar` with `substituirEtiqueta`; unpaid or not
generated → the same label is resumed; live, suspended, posted or unreadable → no
buy button. The server re-checks everything itself (`apps/melhor-envio/CLAUDE.md`).
⚠️ Deploy the backend before the web: against an older backend the window cannot
read the situation and offers no buy.

⚠️ The anchor alone only ever covered the sequential case: two CONCURRENT
requests both read "no label yet" and each paid for one. Since #1677 the route
holds an in-flight claim (`apps/melhor-envio/lib/freight/compraEtiqueta.ts`,
admin-only at `pedidos/{id}/compraEtiqueta/current`): a second request while it
is live gets **423 `ME_COMPRA_EM_ANDAMENTO`** before any ME call, the anchor is a
compare-and-set, and `checkout`/`generate` are fenced (owner, a 240 s paid
window, the anchor). After a paid step fails in transit the claim is KEPT until
it expires (360 s), because whether it paid is unknown; a label paid but no
longer linked to the pedido answers `412 ME_ETIQUETA_DESVINCULADA`, never 200.

## Critical wire-compat facts (the traps)

- **`externalOptionIntegracao` is the integração `tipo` enum** (`'melhorEnvios'`,
  …) — **not** a doc id. Writing the doc id there fails Zod silently on save
  (was #218). Set it from `integracao.tipo`.
- **`externalOptionId`** = the chosen ME service id as a **string** (`"3"`).
  `externalOptionData` caches the option object (`{id,name,company,…}`,
  optionally `agency`). For motoboy it's an optionString
  `"${cepInicial} - ${cepFinal} - ${custo} - ${valor} - ${prazo}"`.
- **`tokenMelEnv` is single-token** — a refresh deletes the old token doc and
  writes the new one in one tx (Flutter parity). 30-day access / 45-day refresh,
  60s skew; `getOrRefreshAccessToken` handles it transparently. **Two refreshes
  can race** (multi-instance App Hosting routes, and `getAccessToken` is wired
  *per ME API call*, so one `comprar` re-enters it several times), so #966 added
  the same loser fallback ML/MP got in #820: a rejected grant re-reads the store
  **twice**, the second time after `LOSER_REREAD_DELAY_MS` (250 ms), because the
  loser learns it lost *before* the winner's `save()` commits. Every
  `MelhorEnvioHttpError` reaches that fallback — a 429 is likeliest exactly when
  two refreshes collide — and only 400/401/403 still convert to
  `MelhorEnvioReauthRequiredError`; anything else keeps its original error.
  ⚠️ **`save()` returns the token that is now STORED, not the one you passed** —
  it carries an ADR 0011 tier-2 update-if-newer guard on `expirationDate`, so a
  loser gets the winner's pair back. Use the return value. The
  authorization-code flow passes `{ force: true }` to bypass it. ⚠️ Do **not**
  widen the 60 s skew to "fix" a race: the window is the ME round-trip plus one
  Firestore write, not the expiry threshold.
- **`int_frete`**: `dataCadastro` is a **required ms-epoch**; `prazoExtra`
  non-nullable default 0; ME `client_id`/`client_secret` are **nullable on the
  doc for read-compat** but the live app reads the app-wide creds from **env**
  (one registered ME app, many connected accounts) — never per-doc.
- **Volume keeps the Flutter shape**
  (`quantidade/especie/marca/numero/pesoBruto/pesoLiquido/dimensoes/lacres`); it's
  remapped to XSD names only at the NF-e boundary.
- **A kit line is weighed from its COMPONENTS, never its stored fields (#2358).**
  The Frete tab's quote and its seeded Volume (`pesoPedido` / `estimarDimensoes`)
  take the map from `tabs/frete/produtoPeso.ts` — the client loader
  (`@/lib/produtos/medidas`) + `medidasEfetivasParaMapa`, which replaces each kit
  entry with its computed values and `paiId: null` (so no parent fallback reaches
  a kit's stale copy). The kit line is NOT expanded into components: the 0.7
  allowance stays applied once at pedido level. Missing component weight →
  0.3/0.25 kg; nested kits recursive to `PROFUNDIDADE_MAX_KIT`; a kit with no
  components is a normal product (its stored values). **No computable box** → the
  standard 10×10×11 package plus a warning naming the kit (freight does not
  refuse); a **cycle/depth/unread** refusal → `KitDimensoesRecusadasError` and a red
  notification naming the kit (the seed writes nothing; "+ Novo volume" adds only
  the flagged `volumePadrao()` placeholder). Server-side, use `CarregadorDimensoes`
  (`@delfrance/data/admin/produtos`); a pedido's lines go through
  `lerMedidasDoPedidoAdmin` (`medidasProdutos.ts`, the LI order importer's default
  Volume), which runs the same reader and returns `recusas` + `kitsSemCaixa`.
  ⚠️ Where no human sees the warning, a boxless kit WITHHOLDS the Volume instead:
  the LI importer seeds none, and the `/pedidos` label buy (`volumesDoCarrinho`)
  refuses naming the kit — a stored or payload-only standard package would be a
  silent standard-package label. NF-e, ME and labels read only
  `freteInicial.volumes`, never a produto.
- **Totals**: `valorCobrado = subtotal − desconto + valorFreteInicial`;
  `custoFreteInicial = custoFinal ?? custoCalculado` (custoCalculado first!);
  modalidade `'9'` (sem frete) → `valorFreteInicial = null`.
- **ME status map** (webhook): `delivered→entregue`, `posted|received→postado`,
  `canceled|cancelled→cancelado`, `suspended|paused→suspenso`,
  `undelivered→falhaNaEntrega`, `released`→**no-op**; terminal
  (`entregue`/`cancelado`) never regress. Entering `falhaNaEntrega` or `suspenso`
  opens an `entregaComProblema` aviso and leaving it closes it — by whoever writes
  the pedido, in `apps/functions/src/pedidos/avisoEntregaComProblema.ts`.

## ⭐ The opaque cart 500 — drop-off carriers need an `agency`

The single biggest gotcha. **Jadlog** (and other drop-off carriers, ME services
3/4) **require an `agency`** (a drop-off agency id near the sender) on the cart
insert. Without it ME returns an **opaque HTTP 500** with *no* validation hint —
not a 422. This is auto-resolved server-side in `freight-br/src/melhor-envio/agency.ts`:
`addToCart` calls `ensureCartAgency`, which (when the caller hasn't set an agency)
looks up the service's company via `listServices`, finds the agencies via
`listAgencies({company, country, state, city})`, and picks the first.
⚠️ **The first is an ARBITRARY agency, not the nearest**: ME documents no order and
the query carries only UF + city. The label is tied to it, and another agency may
refuse the package. So the buy screens send the integração's default for the
carrier (`int_frete.agenciasPadrao`, edited on `/logistica/melhor-envios/[id]`),
chosen by `escolherAgencia` (`apps/web/lib/freight/agenciaPostagem.ts`), and warn
when they fall back to the first. A REVERSE shipment never uses the default: the
customer posts it. ⚠️ A RESUMED label keeps the agency it was created with, whatever
the request carries: `comprar` persists the agency with the label id (`ancorarEtiqueta`),
so only for a label it created, and answers `retomada`, and the window offers no picker over
an existing label it resumes. A replacement buys a NEW label: the picker shows, and the old
label's agency is overwritten, or cleared when the payload has none. **Correios** (services 1/2) is NOT agency-based — it instead needs a real NF-e key or a
**DC-e** (declaração de conteúdo eletrônica, a 2026-04 ME change) for
`non_commercial` shipments (DC-e generation is a deferred follow-up). When
debugging a cart 500, reach for `tools/test-fixtures/src/debug-me-cart.ts`
(`debug:me-cart`) — it bisects the cart payload field-by-field against the live
sandbox.

## NF-e key on the label (#209)

When the pedido has an authorized NF-e (modelo 55), its 44-character **chave** is
sent as `invoice.key` on the cart item and flips `non_commercial` **off** — most
carriers reject a commercial shipment without it. Absent → `non_commercial: true`
(declaração de conteúdo). The chave is resolved by
`etiquetaActions.ts:resolveNfeChave()` (reads `pedidos/{id}/nfev4`, latest
aprovada/EPEC chave) and passed as `invoiceKey` into the **pure**
`buildPedidoCartPayload` (`melhorEnvioCart.ts`) — the mapper does no Firestore
reads; `buildCartItem` tolerates a blank/null key.

## Add a new freight provider

1. **Enum + caps (compiler-gated).** Add the `tipo` to `integracoesFreteSchema` +
   a label in `INTEGRACAO_FRETE_LABELS`, and a **`FREIGHT_TIPO_CAPS` row** — TS
   won't compile without it. Pick the flags by category (emit / fetch / generic /
   none); set `marketplaceOwned` for a marketplace-owned block, and `channel` only
   if it has a server route.
2. **`int_frete` body.** Add tipo-specific fields to `intFreteSchema`
   (`packages/schemas/src/intFrete.ts`) — one passthrough object; add defaulted
   extras. Register in `registry.ts` only for a new domain. Any `*Meta` perm /
   path change → `pnpm --filter @delfrance/rules-gen gen:rules` + commit (rule 1).
3. **Config CRUD.** Extend the `/logistica` editors (see the `schema-driven-crud`
   skill).
4. **Frete tab body.** Add `tabs/frete/<Tipo>Fields.tsx` + a `case` in
   `FreteTab.renderTipoFields()` (the switch stays until ≥2 providers with
   converged Fields props). `marketplaceOwned: true` auto-locks the header via the
   caps read — no separate list to edit. A provider that quotes from produto
   weight/box takes it from the kit reader (trap above), never a produto doc.
5. **Etiqueta dispatch.** `etiquetaRowState` routes off the caps (via
   **`freightCapsFor(tipo)`** — the tolerant accessor; index
   `FREIGHT_TIPO_CAPS` directly only with a parsed `tipo`, since UI `tipo` comes
   unparsed from Firestore and an unknown value must degrade to "unsupported",
   not crash). Set `canQuote` / `canBuy` / `canPrint` and the `/pedidos` row
   action lights up (quote-first / comprar / imprimir). ⚠️ For a **carrier-less**
   provider that is not enough — also set `labelMode: 'generic'`, or the
   `'imprimir'` branch keeps waiting for a `printLabelId` that never arrives.
   A **fetch** (marketplace) provider is NOT automatic from caps. Shopee
   (#1523) is the worked example and needed all six (detail: the etiqueta
   README § *Adding a provider*):
   1. the caps flip — `canFetchLabel` only; the tipo leaves `unsupportedMarketplace.ts`;
   2. the provider — `providers/<tipo>.ts` + its `registry.ts` row;
   3. the client threading — a REQUIRED `EtiquetaProviderDeps` member through
      the three entry points and the checkout screens;
   4. the UI capability through the host — a REQUIRED `EtiquetaProviderUi`
      member (`escolherEnvio`), served on `/pedidos` by `EtiquetaAcaoHost`;
   5. the row action's per-tipo client-presence branch (`EtiquetaRowAction`);
   6. the drift guard — `registry.test.ts` reds 1 or 2 alone: land them together.

   Add a branch in `EtiquetaRowAction.tsx` for a genuinely NEW action kind —
   **or** when an existing kind needs a different dispatch, as `'imprimir'`
   does: it renders one branch for a bought Melhor Envio label and another for
   the generic on-demand one, keyed on
   `freightCapsFor(tipo).labelMode === 'generic'`.
6. **Client route (emit / routed providers only).** If the provider needs server
   compute (OAuth / secret / API), give it `channel: '<slug>'` in caps, add
   `/api/freight/<slug>/*` handlers (its own app like `apps/melhor-envio`, or a
   segment in a shared freight app — decide per provider), and thread `channel`
   into `createFreightHttpClient` (a ~15-line change; the `FreightHttpClient`
   interface is already neutral, so do it WITH this provider). Fetch / generic
   providers skip this.
7. **Status updates.** Copy `meStatusToEstadoFrete` + the find/guard/patch block
   from the ME webhook; parameterize the status map + lookup key. **If this is the
   2nd status caller**, extract `applyFreightStatusUpdate` to
   `@delfrance/data/admin` and route both through it. Marketplace (fetch) status
   arrives via the marketplace order-sync, not a freight webhook.

## Melhor Envio specifics

- **Sandbox vs prod**: `melhorEnvioBaseUrl(sandbox)` →
  `sandbox.melhorenvio.com.br` vs `www.melhorenvio.com.br`. Default is **sandbox
  unless `MELHOR_ENVIO_SANDBOX=false`** (prod must opt out). All dev/test runs on
  sandbox.
- **`User-Agent` is required** by ME on every request (app name + contact email)
  — the legacy omitted it on GETs; the port always sends it.
- **Cart phones use local BR digits** (DDD + subscriber, no `55`). The official
  cart and store-phone references document only that shape and do not promise
  E.164 support. Firestore keeps digits-only E.164; the web cart mapper converts
  both parties through `localTelefoneOrNull` at the provider boundary (#868).
  Keep `phone` opaque in `freight-br`; foreign country codes remain unchanged.
- **Tokens are Laravel Passport JWTs** with a `scopes` array; the registered
  sandbox app must grant cart-write scopes (it does — verified, all 14 scopes).
- **Quote responses are per-service**: an option is either quotable (`price` +
  `company`) or carries an `error` string (carrier can't quote the route) —
  `isErroredOption(o)` distinguishes them; never assume `price`/`company` exist.
- **Checkout spends real wallet balance** even in sandbox semantics — the buy
  modal shows the account **saldo** + a low-balance warning before confirming.

## Testing & fixtures

- **Offline unit** (`packages/integrations/freight-br/test`, `apps/melhor-envio`):
  `vitest run`, `fetch` mocked. No creds. This is what `ci-freight.yml`'s
  offline job runs (it `--exclude '**/*.sandbox.test.ts'`).
- **Live sandbox** (`*.sandbox.test.ts`, e.g.
  `freight-br/test/melhor-envio/calculate.sandbox.test.ts`): hits the real ME
  sandbox with a connected account token from `MELHOR_ENVIO_SANDBOX_TOKEN`.
  **Read-only** (`/me`, `/me/balance`, `calculate`) — no cart/checkout, no spend.
  `describe.skip`s locally without the token; THROWS in CI so a missing secret
  fails loud. Refresh the token (~30-day expiry) and update the secret when it
  401s.
- **Manual UI loop** (staging Firestore): `pnpm --filter @delfrance/test-fixtures
  seed:frete-me` (Jadlog quote on `dev-frete-me-01`) → `/pedidos` → Comprar
  etiqueta → buy → `reset:frete-me` re-arms the pedido for another buy.
  `debug:me-cart` is the low-level cart-500 bisector.

## CI — `ci-freight.yml`

Mirrors `ci-nfe.yml`, path-filtered to `apps/melhor-envio/**` +
`packages/integrations/freight-br/**` + `schemas/src/{frete,integracao}.ts`:

- **`freight-build-test`** (when the lane is in scope): the offline unit suites
  (`--exclude '**/*.sandbox.test.ts'`) of the two freight packages, which
  `ci.yml` excludes from its own test run. Lint, typecheck and `next build` for
  both are `ci.yml`'s `CI lint` / `CI typecheck` / `CI build`, over the full
  graph; the job's published name still lists them.
- **`freight-live`** (opt-in): gated by `vars.FREIGHT_CI_LIVE_ENABLED == 'true'
  || workflow_dispatch` — **off by default** so an expired sandbox token never
  reds a PR. Verifies the `MELHOR_ENVIO_SANDBOX_TOKEN` secret (loud fail if
  missing), then runs the sandbox suite by name. **No ngrok** — the OAuth
  callback round-trip can't run in CI, so the token is supplied directly.
- **`report-failure`**: comments the Actions run link on a failing PR.

To enable the live lane: set repo var `FREIGHT_CI_LIVE_ENABLED=true` + secret
`MELHOR_ENVIO_SANDBOX_TOKEN` (+ optional var `MELHOR_ENVIO_USER_AGENT`).

## Reference

**Env vars** (root `.env.local` in dev; Cloud Secret Manager in prod):
`MELHOR_ENVIO_CLIENT_ID`, `MELHOR_ENVIO_CLIENT_SECRET`,
`MELHOR_ENVIO_STATE_SECRET` (OAuth state HMAC), `MELHOR_ENVIO_SANDBOX`,
`MELHOR_ENVIO_USER_AGENT`, `MELHOR_ENVIO_PUBLIC_URL` (callback origin),
`NEXT_PUBLIC_MELHOR_ENVIO_URL` (apps/web → ME app).

**ME endpoints** (all under `/api/v2`): `POST /me/shipment/calculate`,
`GET /me`, `GET /me/balance`, `GET /me/shipment/services`,
`GET /me/shipment/agencies`, `POST /me/cart`, `GET /me/orders/{id}`,
`POST /me/shipment/{checkout,generate,print,tracking}`.

**Key files**: `freight-br/src/melhor-envio/{oauth,api,calculate,cart,agency,comprarEtiqueta,types}.ts`;
`apps/melhor-envio/lib/freight/{melhorEnvio,tokenStore,state,respond}.ts`;
`apps/web/app/(app)/pedidos/_components/{EtiquetaRowAction,EtiquetaComprarModal,etiquetaActions}.tsx`
+ `tabs/frete/{FreteTab,MelhorEnvioFields,EtiquetaMelhorEnvioPanel,melhorEnvioCart}.tsx`;
`apps/web/lib/checkout/etiqueta/` (the provider registry — see its README) and
`apps/web/lib/etiqueta-generica/` (the carrier-less label: `layout.ts` is the
design, `pdf.ts` renders it).
