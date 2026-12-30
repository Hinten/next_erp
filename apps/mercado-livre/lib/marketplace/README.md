# lib/marketplace — the Mercado Livre channel backend

Grouped by theme. Each folder has its own `README.md` describing what it
owns and calling out the traps; start there rather than in this file.

There is deliberately **no barrel `index.ts`** anywhere here — importers reach
concrete files (`@/lib/marketplace/pedidos/orderImport`). Barrels would hide the
cross-theme edges this layout exists to expose. Same convention as
`apps/web/lib/marketplace/{estoque,preco,push}/`.

| Folder                                         | What lives there                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [`core/`](core/)                               | Shared runtime — channel context, token store, HTTP responder, link refs. The sink every theme may import.         |
| [`conta/`](conta/)                             | OAuth connect, PKCE state, ML test-user bootstrap.                                                                 |
| [`notificacoes/`](notificacoes/)               | Inbound webhook ingestion, the Cloud Tasks queue, and the two backstop sweeps.                                     |
| [`pedidos/`](pedidos/)                         | The order → pedido import pipeline. Largest theme.                                                                 |
| [`claims/`](claims/)                           | Claims and mediations → Incidente + Conversa.                                                                      |
| [`devolucoes/`](devolucoes/)                   | "Auditar devolução no marketplace" — fees and reputation of a returned sale, re-checked daily.                     |
| [`chat/`](chat/)                               | Perguntas, post-sale mensagens, and the outbound send path.                                                        |
| [`importacao/`](importacao/)                   | Product import, ML → ERP.                                                                                          |
| [`mass-import/`](mass-import/)                 | The resumable "importar todos os anúncios" job.                                                                    |
| [`anuncios/`](anuncios/)                       | Publishing and listing lifecycle, ERP → ML.                                                                        |
| [`estoque/`](estoque/)                         | Stock sync — sweeps, per-listing sends, the plan core, the monthly link audit.                                     |
| [`preco/`](preco/)                             | Price sync — the bulk job and the manual push.                                                                     |
| [`size-charts/`](size-charts/)                 | Grades de tamanho: selection at publish, CRUD sync.                                                                |
| [`categorias/`](categorias/)                   | Category tree and catalog metadata reads.                                                                          |
| [`nfe/`](nfe/)                                 | Uploading an approved NF-e to ML.                                                                                  |
| [`frete/`](frete/)                             | `int_frete` ⇆ ML conta sync.                                                                                       |
| [`fixtures/`](fixtures/)                       | #1342 — capturing raw ML response bodies as fixtures. A diagnostic: imports no theme, imported by none.            |
| [`reparo-uptin/`](reparo-uptin/)               | #2094 — the one-time repair of UPtin links the legacy app left behind, run by `scripts/reparo-uptin.ts`.           |
| [`pedidos-a-despachar/`](pedidos-a-despachar/) | Cutover catch-up: paid orders still to ship, imported through `runOrderImport` (`scripts/pedidos-a-despachar.ts`). |

## Reading order for a newcomer

1. `core/mercadoLivre.ts` — how any request gets an authenticated channel.
2. `notificacoes/notificacao.ts` — the topic dispatcher; it names every inbound
   flow in one place and is the fastest map of what this channel does.
3. Whichever theme the dispatcher pointed you at.

## Cross-theme edges worth knowing

- **`notificacoes/notificacao.ts` depends on nearly everything.** It is the
  topic dispatcher, so it reaches into `pedidos/`, `claims/`, `chat/`,
  `importacao/` and `anuncios/`. _That_ fan-out is one-directional and intended.
- ⚠️ **But `notificacoes/` as a folder is also an inbound sink**, via two
  modules that have nothing to do with dispatch:
  - `mlTasks.ts` — imported by `estoque/` (×4), `preco/`, `nfe/` and (since
    #1087) `pedidos/pendingOrderBootstrap.ts`. This is precisely why a `tasks/`
    folder cannot exist, and it is the edge that would have to move first if
    `notificacoes/` were ever split. ⚠️ That last importer is where the
    `pedidos/` bootstrap builds its scheduler **on purpose**: `mlTasks.ts`
    imports `MERCADO_LIVRE_NOTIFICATION_QUEUE` (a value) from `notificacao.ts`,
    so building it in the dispatcher instead would close a file-level cycle.
    Keeping the edge in one leaf file leaves `notificacao.ts` free of the
    Functions SDK.
  - `notificacaoFrescor.ts` — imported by `chat/orderMessageImport.ts` and
    `chat/questionImport.ts`.

  Combined with the dispatcher's own `notificacao.ts → chat/` edge, that makes
  **`chat/ ⇄ notificacoes/`** a real cycle, not a one-way fan-out.

- **`chat/ ⇄ claims/` is genuinely bidirectional** — `chat/` imports `claimIds`
  and `claimActionability`, `claims/` imports `mensagemProvisoria`. A property
  of today's code, not of this layout.
- **`anuncios/ ⇄ estoque/ ⇄ preco/`** all meet at `estoque/bulkEstoquePlan.ts`
  and `core/publishFalhas.ts`. If those edges start to chafe, hoisting
  `bulkEstoquePlan.ts` into `core/` is the obvious next move.
- **`preco/precoReconciliacao.ts` → `anuncios/linksNaoEnumerados.ts` ←
  `estoque/auditoriaNaoEnumerados.ts`** (#1200). ONE link-side walk and ONE
  classifier for what both sweeps' identical anchor terms cannot enumerate —
  the price job reports it, the monthly stock audit heals or raises it. It
  lives in `anuncios/` because its subject is the link; its only dependency
  inside `anuncios/` is `integracoesComProduto.ts`'s `contaRefForms`. Two more
  edges ride with it:
  - **`estoque/auditoriaNaoEnumerados.ts` → `anuncios/integracoesComProduto.ts`**
    is a WRITE edge: the audit heals through `adicionarContaSeViva`, the tier-1
    binding of the shared `@delfrance/data/admin/produtos` writer, so the stock
    theme now writes the denorm the link triggers own. It goes through that
    guarded writer and nothing else.
  - **Test-only:** `estoque/bulkEstoquePlan.test.ts` and
    `preco/precoPlan.test.ts` each import `classificarLinkNaoEnumerado` — the
    two binding describes that pin the classifier to each sweep's own query —
    and `anuncios/linksNaoEnumerados.test.ts` imports
    `preco/precoReconciliacao.ts` back, to prove the price module re-exports
    the walk rather than keeping a copy.
- **`anuncios/combinacoesVivas.ts` → `importacao/taxonomiaCore.ts`**. One pure
  function, `matchVariante`: a republish asks whether a live value is one the
  importer would have linked to the ERP option, so the two must share the rule.
- **`importacao/ → anuncios/moderacoes.ts`** (#1087). One-directional. The
  importer is the third writer of the link doc's `moderacoes`, beside the `items`
  sync and `reverificarAnuncio`, and it deliberately shares their module rather
  than restating the `-ITM` reference and the 404-is-data narrow — the places
  those could drift. `moderacoes.ts` lives in `anuncios/` because listing
  lifecycle is its subject; the import merely reads it. ⚠️ The **gate** (_when_ to
  ask) is no longer part of this edge: `precisaConsultarModeracao` moved to
  `@delfrance/schemas` in #1239 so `apps/web` could reach it, and all three
  writers import it from there.

## Paths that are load-bearing outside this folder

Moving or renaming a file here is never only a rename — these bind by path:

- `tools/deploy-env/preflight.mjs` reads `estoque/bulkEstoquePlan.ts` **from
  disk** (`preflight.test.js`); a stale path fails with ENOENT.
- `preco/precoMotivos.test.ts` reads `anuncios/linksNaoEnumerados.ts` **from
  disk** — a named FILE root of its "every emitted code has a message" scan,
  since that is where the four `NAO_ENUMERADO_*` price codes are emitted. A
  stale path throws ENOENT, deliberately: a root that scanned nothing would
  drop the four codes while the suite stayed green.
- `packages/config-eslint/rules/firestore-transaction-inventory.test.js` and
  `reserva-arithmetic-inventory.test.js` key their inventories on
  repo-relative paths and red CI on an unlisted or stale entry.
- `notificacoes/coldStartPolicy.test.ts` and
  `estoque/stockSendMaxAttempts.test.ts` read fixtures via `__dirname` and are
  depth-sensitive.
