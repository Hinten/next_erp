# preco — pricing

Pushing ERP prices onto ML listings, as a bulk job or a hand-picked push. The
shape mirrors `estoque/` closely; the two share
`estoque/bulkEstoquePlan.ts` for family discovery and, since #1200,
`anuncios/linksNaoEnumerados.ts` for the link-side walk that names what that
discovery cannot reach.

- `precoPlan.ts` — the compute core: keyset page discovery of linked families.
  ⚠️ Its anchor terms are bound to the link walk's classifier: the
  `fetchPrecoPage ⇔ classificarLinkNaoEnumerado` describe in `precoPlan.test.ts`
  seeds the same 24-document matrix and runs `fetchPrecoPage` itself over it
  (the suite's fake evaluates the query's own clauses), so a term added here
  reds until `anuncios/linksNaoEnumerados.ts` moves with it.
  ⚠️ **A plan page is a CLOSED id range, never "25 after the cursor"**
  (2026-12-30). No plan of the anchors query stops at its limit: the planner
  fetches and sorts every document its bounds leave, so a page bounded only by
  its cursor fetched the document of every produto after it — about
  N² / (2 × page) documents per job of N anchors, and more without the
  `CONTAINS` index. The job therefore reads the page boundaries once
  (`lerMarcosDoPlano`, stored on the job as `marcosDoPlano`) and gives each page
  both ends. `precoPlan.staging.test.ts` pins what both reads fetch on the real
  Enterprise database, and reports what a cursor-only page still costs.
- `precoDraftSend.ts` — the per-listing sender holding the gate ladder,
  shared by the bulk job and the manual push, and the one place that logs a
  `[mercado-livre] preco: decisao` line per listing. **No direct test sibling** —
  exercised through `precoSync.test.ts` (its last describe covers the valve).
- `precoValvula.ts` — the price VALVE (2026-12-18): the mode, the canary list and
  the max-decrease bound, read from env. See "The valve" below.
- `precoSync.ts` — the "Atualizar preços" bulk job core. Manual-only by design.
- `precoReconciliacao.ts` — the links-side phase, reporting what the plan could
  not enumerate. ⚠️ **Since #1200 the walk and the classifier are not here**:
  they live in `anuncios/linksNaoEnumerados.ts`, shared with the monthly stock
  audit (`estoque/auditoriaNaoEnumerados.ts`), because both sweeps open with
  the same two anchor terms. This file keeps only what is price-shaped — the
  `MERCADO_LIVRE_PRECO_RECONCILIACAO_ENABLED` flag, the page-size env tunable
  (`fetchPrecoReconPage` defaults the shared walk's REQUIRED `pageLimit` to
  `precoReconPageLimit()` — the walk reads no env), the page cap, the two-form
  cursor and the job-facing types — and re-exports
  `classificarLinkNaoEnumerado`. ⚠️ **Since #1862 the phase walks one stored ref
  form at a time** (`contaOuterRef ==`, the audit's shape): the `in` over both
  forms it used to run was sorted on the staging proxy by a `MajorSort` that
  read the conta's whole remainder on every page. Its cursor is therefore a
  PAIR — `reconciliacaoForma` + `afterLinkPath` on the job doc — and the form
  index must stay in the schema and in `checkpoint()`, or a parse strips it
  and the job re-walks form 0 until the page cap. Class 2 (a produto missing the conta)
  is still REPORTED here, but the stock audit now heals it monthly — one array
  serves both sweeps.
- `precoManual.ts` — "enviar preço agora" for a hand-picked produto set.
- `precoMotivos.ts` — the price vocabulary (`MENSAGEM_POR_MOTIVO` + `mensagemDe`),
  extracted from `precoManual.ts` so a ROUTE can import the wording without
  dragging the manual-push machinery (`runPool`, `resolverAnchors`,
  `fetchPrecoFamiliasByIds`) into a bundle that only wants a string. Its test
  walks this folder, the `atualizar-precos` route folder AND one FILE outside
  both — `anuncios/linksNaoEnumerados.ts`, which emits the four
  `NAO_ENUMERADO_*` codes — so every code any of them emits must have a
  message. ⚠️ That file root is load-bearing by PATH: moving or renaming the
  walk makes the scan throw `ENOENT` rather than silently drop the four codes.
- `mlPriceSyncTasks.ts` — the task-queue scheduler for the bulk job.

⚠️ **The backend owns the operator-facing wording**, and `precoMotivos.ts` is
where it lives. Each route returns a pt-BR `mensagem` per listing and the caller
passes it through verbatim; a second copy of the skip vocabulary would drift from
the gates it describes. A persisted report row therefore stores the `motivo` CODE
only and renders the message at read time, so fixing a message here applies
retroactively to runs already recorded.

## The valve (2026-12-18)

Nothing sends a price unless `MERCADO_LIVRE_MODO_PRECO` says so — before this, a
click on either button wrote live prices with no dry run and no bound on the move.

| Env                                    | Values                                                                                                     | Effect                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MERCADO_LIVRE_MODO_PRECO`             | unset / `off` (default)                                                                                    | both routes answer 503 `ML_PRECO_DESLIGADO`; a running job fails                                                                                                                         |
|                                        | `dry-run`                                                                                                  | every gate runs on a fresh `GET /items`, nothing is written; a would-be write is a `SIMULADO` skip carrying both prices (the job's CSV is the census)                                    |
|                                        | `on`                                                                                                       | writes, but only to listings the canary admits                                                                                                                                           |
| `MERCADO_LIVRE_CANARIO_PRECO`          | unset (admits none) · `*` · a comma list of ML item ids and/or ERP produto ids (anchor or variation child) | which listings `on` may write; ignored in `dry-run`. A miss is `FORA_DO_CANARIO`, decided before the GET                                                                                 |
| `MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT` | integer ≥ 1, default 30                                                                                    | the largest DECREASE, on ANY price the write replaces (the item's and each legacy variation's); past it the listing is `VARIACAO_SUSPEITA`. A rise has no limit. There is no "off" value |

Anything other than the exact strings `on` / `dry-run` is `off`, with a warning
in the log. ⚠️ **Set all three on BOTH surfaces** — the App Hosting backend (the
routes and the manual push) and the functions env (`.env.deploy.<project>` + the
`FUNCTIONS_ENV_MERCADO_LIVRE` secret, for the job) — or the button and the job
disagree.

Two more refusals ride the same change, both read from the GET the sender
already holds: `EM_PROMOCAO` (`base_price` or `original_price` above `price` — a
price write silently removes the listing from most ML promotion types) and
`DESCONTO_NO_FRETE` (the `shipping_discount_item` tag, which any price change
forfeits). `PRECO_ATUAL_DESCONHECIDO` refuses a listing ML reports no price for,
since a rise cannot be told from a drop.

⚠️ **The bound limits DECREASES only (Lucas, 2026-12-23).** A price may rise by any
amount; until that date a rise past the bound was refused too. The env name, the
`VARIACAO_SUSPEITA` code and the `variacaoMaxPct` log field are unchanged because
they are deployed and stored. Two guards work together, and both judge
EVERY current price the write would replace, never the item-level price alone:

- without "Permitir baixar preços", no price may go down at all
  (`PRECO_ANTIGO_MAIOR`);
- with it, no price may go down by more than the bound (`VARIACAO_SUSPEITA`).

On a legacy `variations[]` listing the row and the log line still show the
ITEM-level price (`precoAnterior`, `precoAtual`, `variacaoPct`), so a refusal
caused by one variation can sit beside a positive percentage: open the listing
and look at the variations. The price to send is always positive: `precoDaTabela`
drops a zero, negative or non-finite one while planning (`PRECO_NAO_ENCONTRADO`),
and the bound refuses one again at send time.
