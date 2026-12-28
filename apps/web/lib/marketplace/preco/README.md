# Marketplace price push

The produto screens' **"Enviar preços"** action (#804) is a registry of channel
providers keyed by `IntegracaoTipo`. It is the port of the legacy chain of
per-channel `if` arms inside `EnviarPrecoDialog`
(`.old/lib/produtos/pages/produtoTableView.dart:531-1000`), which dispatched one
produto's price to Mercado Livre / Shopee / Loja Integrada / Amazon / Magalu in
turn and fell through silently for anything else.

- `types.ts` — the `PricePushProvider` contract and the `PricePushRow` display
  shape (`preco` + `precoAnterior` on top of `../push/types`' `PushRowBase`).
- `registry.ts` — `PROVIDERS`, `resolvePricePushProvider`, and the shared entry
  point `enviarPrecoParaIntegracao` (which runs the `ativo === false` gate).
- `enviarPrecoRun.ts` — the thin binding onto `../push/run.ts`.
- `detalheLinhaPreco.ts` — the dialog row's trailing detail (the model a
  per-model row is about, and the listing price on a row that did not change).
- `providers/*` — one file per channel.

## Why this is not the account-wide job

`POST /api/marketplace/mercado-livre/atualizar-precos` prices a whole conta, and
its discovery query drops three classes of produto server-side with no skip row
(#804 S7). This flow reads the selected produtos by KEY instead, so an
unpublished produto with a live listing, a produto whose `integracoesComProduto`
denorm drifted, and a variation child all reach the report as explicit rows.

**`baixarPreco` starts OFF here**, like the account-wide job (owner decision,
2026-12-07; it started ON before, as the legacy per-produto action did). ONE tick
governs every channel of the run, so lowering a price is always asked for, and
without it a decrease comes back as a skip. It is re-armed to OFF on every open —
a run where the operator ticked it never leaks into the next one. The produto's
Mercado Livre tab has no tick: "Republicar e atualizar preços" sends `false`
first, then asks (`BaixarPrecoModal`) and sends `true` only for a yes.

## Who owns the wording

**The backend does.** Each channel route returns an operator-facing pt-BR
`mensagem` per listing, and providers pass it through verbatim. The skip
vocabulary (`PRECO_ANTIGO_MAIOR`, `PRECO_NAO_MODIFICAVEL`, `NAO_PUBLICADO`, …)
belongs to the sender that emits it; a second copy of that table here would
drift from the gates it describes. The only strings this layer owns are the ones
no channel can produce: "Integração desativada" and the unsupported-channel
notice.

## Adding a channel

Four things. You never touch the registry's gates, the orchestrator, the
progress dialog or the produtos page.

0. **A row in `MARKETPLACE_TIPO_CAPS`** (`packages/schemas/src/shared/marketplace.ts`) answering `enviarPreco` — `'desconhecido'` until somebody reads the provider's documentation, never a guessed `'nao'`.
1. **A backend route** `POST /api/marketplace/<canal>/enviar-precos` in
   `apps/<canal>`, returning `{ listings[], produtosSemEnvio[], pausadoAte }` —
   the per-listing extras are the channel's own (Shopee answers per-MODEL rows,
   each with its own `codigo` and the model's `variacaoNome` / `variacaoSku`,
   which its provider turns into the row's `variacao` label), and its provider
   maps them. Each channel owns its envelope schema in `lib/<canal>/wire.ts` —
   except Loja Integrada and Amazon, whose request and answer live in
   `@delfrance/schemas` (`precoManualLojaIntegrada.ts`, `precoAmazon.ts`),
   imported by the route AND the client, so there is one definition, not two.
   Loja Integrada's answer has no `pausadoAte`. Nothing in that envelope is
   Mercado-Livre-specific by design (`anuncioId`, not `itemId`).
2. **`providers/<canal>.ts`** exporting a `PricePushProvider`:
   - `tipos` — the `IntegracaoTipo` values it claims. Each tipo may be claimed
     by exactly one provider; the registry throws at module load on a conflict.
   - `enviarPreco(input)` — issue I/O through `input.deps.<canal>` (add the
     client to `PushDeps` as a REQUIRED field, threaded through every `deps`
     literal the compiler lists), forward `input.signal` to `fetch`, and map the
     envelope onto `PricePushRow[]`. Narrow every `catch` to that client's error
     classes and `throw err` for anything else — no generic catch (repo rule 6).
     Never throw for a per-listing failure: return it as a `falha` row.
3. **One row** in the `buildProviderMap([...])` array in `registry.ts`, plus
   `providers/<canal>.test.ts` with an injected fake client, and one line
   flipped in `registry.test.ts`'s exhaustive tipo table.

Once a channel is registered here, the produtos table's one click sends that
produto's price to it alongside every other registered channel — which is what
the legacy did and what #804 asks to restore.

⚠️ `incluirNaoPublicados` is a Mercado Livre rung. Shopee's, Amazon's and Loja
Integrada's providers ignore it (pinned both ways in their tests): their routes
have no such rung, and refusing to price a live listing because the ERP hides the produto is
the direction #1072 / #1087 removed. The dialog's checkbox says which channel it
governs.

## The caps row is what decides, not the provider file (#1430)

`resolvePricePushProvider` asks `MARKETPLACE_TIPO_CAPS` first — via
`suportePrecoDoCanal`, which is also what `enviarPrecoRun.ts`'s
`suportado` and the dialog's pre-run warning read, so the three cannot disagree.
Only then does an exact tipo match serve the request. Everything else gets the
placeholder **carrying the reason**, and the reasons are four different
sentences:

| Caps row says                    | Reason                   | What the operator reads                                     |
| -------------------------------- | ------------------------ | ----------------------------------------------------------- |
| `enviarPreco: 'nao'`             | `canal-nao-suportado`    | the provider cannot — building a backend will not change it |
| `enviarPreco: 'desconhecido'`    | `canal-nao-pesquisado`   | nobody has read that provider's documentation yet           |
| `'sim'` + `implementado: false`  | `canal-nao-implementado` | the provider can, we have not built the channel             |
| caps say yes, no `PROVIDERS` row | `canal-sem-provider`     | a wiring gap in this screen                                 |

⚠️ This replaced `PROVIDERS[tipo] !== undefined` — "a provider file exists"
answering "does the channel support it". Same substitution the `/canais` badge
already removed (#815, ADR 0015), and it gave all four situations one sentence,
which ended _"use o aplicativo antigo para este canal"_ — false for three of
them, and expiring at the cutover (there is no dual run, root `CLAUDE.md`
rule 8).

⚠️ `caps/registriesAlinhadas.test.ts` asserts the table and this registry agree
for **every** tipo. If a channel legitimately lands in the middle — backend
shipped, this screen not wired yet — say so there with a named exception; do not
delete the assertion.

## Amazon (master plan step 13)

`providers/amazon.ts` is registered rows-first, and its caps row still says
`implementado: false` (`registriesAlinhadas.test.ts` pins (preco, Amazon) as one
of its named exceptions, at the caps level). It is nonetheless **reachable**:
`PRECO_LIBERADO_ANTES_DO_FLIP` in `registry.ts` (the owner's decision,
2026-12-23) opens THIS registry's verdict for it, as it does for Loja Integrada
below. Its stock push has its own list (`ESTOQUE_LIBERADO_ANTES_DO_FLIP` in
`../estoque/registry.ts`), its other caps stay closed, and its step-22 flip deletes
the entry.

- **It queues, it does not send.** The route enqueues one price task per SKU of
  the conta, and each task computes the price when it runs, reads Amazon's live
  offer and patches only a difference. So the route's `enviado` is
  `enfileirado` here, never `enviado`, and **`preco` / `precoAnterior` are
  always `null`**: the route answers no price, and any number here would be a
  guess. Rows name the family ANCHOR, one per SKU. The request and the answer
  live in `@delfrance/schemas` (`precoAmazon.ts`; the answer IS the stock push's
  envelope), imported by the route AND the client.
- **ONE request with the whole selection, never sliced.** The `/produtos` cap
  stays at or below the route's produto cap (`limitesSelecaoAmazon.test.ts`,
  next to the produtos actions, keeps it there). The route's other bound — more
  than `LIMIAR_FEED_PRECO_AMAZON` (30) sendable SKUs — refuses the request
  WHOLE with nothing queued: above it the prices belong to the conta's own run,
  which sends only what differs. That refusal is `nao-tentado` rows carrying the
  backend's own sentence; slicing would send exactly the per-SKU tasks the
  bound exists to prevent.
- **`baixarPreco` is always sent**, `true` or `false`, as the dialog left it;
  `incluirNaoPublicados` never is (the route's body is strict).
- **No retry, and no "repeat is safe" copy.** The route names its tasks per
  REQUEST, so a second request queues every SKU again. An outcome nobody can
  confirm (a 2xx this build cannot read, a codeless 5xx other than 501, the
  client's 60-s deadline, the network) is `falha` with a suffix that says so and
  points to the conta's own price update for a full correction. Unlike stock,
  there is no automatic price sync to lean on, so the suffix never claims one.
- **`enfileirado` is not a promise.** The route never reads the price valve or its
  canary list, so a SKU they hold back is queued too and its task then writes
  nothing. The task also refuses a manual drop of more than half. Both outcomes
  are in the backend's logs, never in these rows.
- The read switch's 503 is `nao-tentado` with the ROUTE's sentence, not the
  conta panel's. The failure ladder and the row mapping are the stock push's
  (`lib/amazon/envioManual.ts`), parameterised by this flow's code table and
  suffix.
- **The conta-level run** (`POST …/atualizar-precos`, its status and its
  cancel) is NOT this flow: it lives on the conta's own page
  (`/canais/amazon/[id]`), which starts it, follows it and cancels it.

## Loja Integrada (master plan step 13)

`providers/lojaIntegrada.ts` is registered rows-first too, and its caps row
still says `implementado: false` (`registriesAlinhadas.test.ts` pins
(preco, Loja Integrada) as another named exception, at the caps level). It is
nonetheless **reachable**: `PRECO_LIBERADO_ANTES_DO_FLIP` in `registry.ts` (the
owner's decision, 2026-12-21) opens THIS registry's verdict
(`suportePrecoDoCanal`) for Loja Integrada, so the price buttons show
while nothing else of the channel does through this list (its stock push has its
own, `ESTOQUE_LIBERADO_ANTES_DO_FLIP` in `../estoque/registry.ts`). The release opens only a `canal-nao-implementado` verdict of a listed tipo
that HAS a provider; the channel's step-22 flip deletes the entry.

- **It queues, it does not send.** The route enqueues one price send task per
  linked child; each run derives the price when it runs, reads the store and
  writes only a difference. So a queued child is `enfileirado`, never `enviado`,
  and **the push's answer has no `preco` / `precoAnterior`**. It can wait behind
  other price sends, and the route's sentence says so. The request and the answer
  live in `@delfrance/schemas` (`precoManualLojaIntegrada.ts`).
- **The dialog then asks what each send did.** A queued row carries
  `chaveResultado`, under which the backend's price queue saves that send's result;
  `lib/loja-integrada/resultadoPreco.ts` asks for it every few seconds and the row
  turns into Enviado (with the prices), Pulado or Erro. A send that failed for now
  stays "Enfileirado", with a sentence saying so. A backend older than the key, or a
  dialog closed before the answer, leaves the row as the push answered it.
- **Its rows are CHILDREN**, not family anchors, keyed by the store product id. A
  selected child is its own target: there is no hop to its parent, and its
  siblings are not touched.
- **`baixarPreco` is always sent**, `true` or `false`, as the dialog left it;
  `incluirNaoPublicados` never is (the route's body is strict, and the send run
  does not look at `publicado`).
- **The slices, the failure ladder and the row mapping** are the stock push's
  (`lib/loja-integrada/envioManual.ts`): requests of at most
  `MAX_PRODUTOS_ENVIO_PRECO_LI` distinct ids, at most ONE of them per run that may
  queue anything, and an outcome nobody can confirm is `falha` with a suffix that
  calls a repeat safe, which it is here: the task names collide inside the
  minute, and a later run re-reads everything. From `/produtos` a run is always
  one slice.
- **The conta-level run**, "Atualizar preços na loja", is NOT this flow: it lives
  on the conta's own page (`/canais/loja-integrada/[id]`) AND in the action rail
  of the conta list (`/canais/loja-integrada`, one conta at a time), both behind
  the same verdict (`suportePrecoDoCanal`) and sharing one request
  (`pedidoAtualizacaoPrecoLi.ts`) and one confirm step. Its route only QUEUES a
  run and has no status or report, so the rail keeps a per-conta RECEIPT (the
  202's sentence and run id, this tab's session only), never a progress card:
  what the run decided is in the backend's logs.
