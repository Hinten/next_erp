# Marketplace stock push

The produto screens' **"Enviar estoque"** action is a registry of channel
providers keyed by `IntegracaoTipo`. It is the port of the legacy
`switch (integracaoTarget.tipo)` in
`.old/lib/produtos/pages/enviarEstoqueDialog.dart:261-336`, which dispatched to
`enviarEstoqueMercadoLivre` / `enviarEstoqueShopee` / `enviarEstoqueLi` /
`enviarEstoqueAmazonListings` / `enviarEstoqueMagalu` and fell through to
_"Tipo de integração não suportado"_.

- `types.ts` — the `StockPushProvider` contract and the `StockPushRow` display
  shape (`quantidade` on top of `../push/types`' `PushRowBase`).
- `registry.ts` — `PROVIDERS`, `resolveStockPushProvider`, and the shared entry
  point `enviarEstoqueParaIntegracao` (which runs the `ativo === false` gate).
- `enviarEstoqueRun.ts` — the thin binding onto `../push/run.ts`.
- `providers/*` — one file per channel.

## The fan-out itself lives one level up

`../push/` owns everything this flow shares with **"Enviar preços"** (#804): the
orchestrator, the progress dialog and the provider-map builder. The legacy had
two dialogs that differed only in the verb in the title and the tick-box above
the run; so does this. Read `../push/README.md` for what is shared and what
each operation deliberately keeps.

`enviarEstoqueRun.test.ts` is where the SHARED orchestrator is pinned — dedup,
the whole-selection dispatch, the per-conta row keys and every cancel check,
including a cancel during the only, final or middle conta's dispatch (#1914).
`../push/run.test.ts` (#1529, R1) pins the same post-loop check against the
orchestrator directly. It is not duplicated under `../preco/`.

## Why the ROW unit is the listing, not the produto

A produto can carry several live anúncios on **one** conta — the stock sweep's
link join deliberately has no `limit(1)`, and rendering only the first one once
hid a latched sibling completely (#781). So the legacy dialog's
one-row-per-(produto, integração) shape is deliberately widened here.

## Who owns the wording

**The backend does.** Each channel route returns an operator-facing pt-BR
`mensagem` per listing, and providers pass it through verbatim. The skip
vocabulary (`anuncio-em-erro`, `status-nao-enviavel`, `kit-virtual`, …) belongs
to the sender that emits it; a second copy of that table here would drift from
the rungs it describes. The only strings this layer owns are the ones no channel
can produce: "Integração desativada" and the unsupported-channel notice.

## Adding a channel

Four things. You never touch the registry's gates, the orchestrator, the
progress dialog or the produtos page, and the produto ML tab only for its one
`deps` line.

0. **A row in `MARKETPLACE_TIPO_CAPS`** (`packages/schemas/src/shared/marketplace.ts`) answering `estoque.suporte` — `'desconhecido'` until somebody reads the provider's documentation, never a guessed `'nao'`. The action is gated on it, so a channel whose row still says `'desconhecido'` reports itself as unresearched no matter what code exists.
1. **A backend route** `POST /api/marketplace/<canal>/enviar-estoque` in
   `apps/<canal>`, returning `{ listings[], produtosSemEnvio[], pausadoAte }` —
   the per-listing extras are the channel's own (Shopee's `variacoes` is a
   per-model ARRAY where Mercado Livre's is a count), and its provider maps
   them. Each channel owns its envelope schema in `lib/<canal>/wire.ts` —
   except Loja Integrada and Amazon, whose request and answer live in
   `@delfrance/schemas` (`estoqueManualLojaIntegrada.ts`, `estoqueAmazon.ts`),
   imported by the route AND the client, so there is one definition, not two. Nothing
   in that envelope is Mercado-Livre-specific by design (`anuncioId`, not
   `itemId`).
2. **`providers/<canal>.ts`** exporting a `StockPushProvider`:
   - `tipos` — the `IntegracaoTipo` values it claims. Each tipo may be claimed
     by exactly one provider; the registry throws at module load on a conflict.
   - `enviarEstoque(input)` — issue I/O through `input.deps.<canal>` (add the
     client to `PushDeps` as a REQUIRED field — the compiler then lists every
     `deps` literal to thread it through: the three dialogs, the produto ML
     tab's one line, and the tests), forward `input.signal` to `fetch`, and map the
     envelope onto `StockPushRow[]`. Narrow every `catch` to that client's error
     classes and `throw err` for anything else — no generic catch (repo rule 6).
     Never throw for a per-listing failure: return it as a `falha` row.
3. **One row** in the `buildProviderMap([...])` array in `registry.ts`, plus
   `providers/<canal>.test.ts` with an injected fake client, and one line
   flipped in `registry.test.ts`'s exhaustive tipo table.

`resolveStockPushProvider` falls back on its own — any tipo the caps row does
not clear, or that has no exact provider, goes to the `unsupportedChannel`
factory, which claims **no** tipos precisely so registering a real channel never
means editing the placeholder.

## The caps row is what decides, not the provider file (#1430)

`resolveStockPushProvider` asks `MARKETPLACE_TIPO_CAPS` first — via
`suporteEstoqueDoCanal`, which is also what `enviarEstoqueRun.ts`'s
`suportado` and the dialog's pre-run warning read, so the three cannot disagree.
Only then does an exact tipo match serve the request. Everything else gets the
placeholder **carrying the reason**, and the reasons are four different
sentences:

| Caps row says                     | Reason                   | What the operator reads                                     |
| --------------------------------- | ------------------------ | ----------------------------------------------------------- |
| `estoque.suporte: 'nao'`          | `canal-nao-suportado`    | the provider cannot — building a backend will not change it |
| `estoque.suporte: 'desconhecido'` | `canal-nao-pesquisado`   | nobody has read that provider's documentation yet           |
| `'sim'` + `implementado: false`   | `canal-nao-implementado` | the provider can, we have not built the channel             |
| caps say yes, no `PROVIDERS` row  | `canal-sem-provider`     | a wiring gap in this screen                                 |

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

## Loja Integrada (master plan step 12)

`providers/lojaIntegrada.ts` has its `PROVIDERS` row ahead of the channel's caps
flip (step 22): the caps still answer `canal-nao-implementado`, and
`registriesAlinhadas.test.ts` pins that one (action, tipo) pair as one of its
named exceptions. It is nonetheless **reachable**:
`ESTOQUE_LIBERADO_ANTES_DO_FLIP` in `registry.ts` (the owner's decision,
2026-12-23) opens this registry's verdict (`suporteEstoqueDoCanal`) for it, and the
channel's step-22 flip deletes the entry. The backend's
own valve (`LOJA_INTEGRADA_MODO_ESTOQUE` on App Hosting) still refuses the request
when it is `off`. Three things differ from Mercado Livre and Shopee:

- **It queues, it does not send.** A queued child is `enfileirado`, never
  `enviado`; the channel's send run decides later.
- **Its rows are CHILDREN**, not family anchors — each child is its own listing
  there — keyed by the store product id.
- **No `reenviarComErro`** (no refusal latch on that channel), and the selection
  is sliced to the route's body cap (`MAX_PRODUTOS_ENVIO_ESTOQUE_LI`), one
  request after the other — but at most ONE slice per run may queue anything:
  the backend's children bound is per request, so once a slice may have queued,
  every later id is `nao-tentado` (`um-lote-por-envio`), its sentence saying
  whether that slice DID queue or only may have. An id an earlier slice already
  answered (a child its selected parent reached) is neither sent again nor
  marked: it keeps its one row.

The slices, the failure ladder and the row mapping live in
`lib/loja-integrada/envioManual.ts`, shared with the price push and the pause.

## Amazon (master plan step 12)

`providers/amazon.ts` is registered rows-first too, and its caps row still says
`implementado: false` (`registriesAlinhadas.test.ts` pins (estoque, Amazon) as
another named exception). It is nonetheless **reachable**, through the same
`ESTOQUE_LIBERADO_ANTES_DO_FLIP` list as Loja Integrada (the owner's decision,
2026-12-23), and its step-22 flip deletes the entry.

- **It queues, it does not send.** The route enqueues one task per SKU of the
  conta, and each task reads Amazon's live quantity and writes only a
  difference. So the route's `enviado` is `enfileirado` here, never `enviado`.
  Rows name the family ANCHOR, one per SKU.
- **ONE request with the whole selection, never sliced.** The `/produtos` cap
  equals the route's produto cap (`limitesSelecaoAmazon.test.ts`, next to the
  produtos actions, keeps it there). The route's other bound — more than
  `MAX_ANUNCIOS_ENVIO_ESTOQUE_MANUAL_AMAZON` (100) SKUs — refuses it WHOLE with
  nothing queued, because above it the stock belongs to the automatic sync.
  That refusal is `nao-tentado` rows carrying the backend's own sentence, which
  names the counts; slicing would send exactly the per-SKU patches the bound
  exists to prevent.
- **No retry, and no "repeat is safe" copy.** The route names its tasks per
  REQUEST, so a second request queues every SKU again. An outcome nobody can
  confirm (a 2xx this build cannot read, a codeless 5xx other than 501, the
  client's 60-s deadline, the network) is `falha` with a suffix that says so
  and points to the automatic sync and the daily reconciliation. Nothing else
  in such a row invites a re-send either: a codeless 5xx gets its own status
  sentence, without the conta panel's "Tente novamente em instantes.".
- The read switch's 503 is `nao-tentado` with the ROUTE's sentence, not the
  conta panel's; no `reenviarComErro` is sent (the route's body is strict).
- The failure ladder and the row mapping live in `lib/amazon/envioManual.ts`,
  shared with the price push.
