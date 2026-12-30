# Deploying the Mercado Livre Cloud Functions (codebase `mercado-livre`)

> **Production** deploys of this codebase run from CI once it is switched on: a
> push to `production` runs `.github/workflows/deploy-functions-production.yml`
> (`tools/deploy-env/CI-DEPLOY.md`). The steps below stay for staging and for
> anything CI refuses (it never passes `--force`). Never run them against
> production while a CI deploy is in progress.

These functions are a **deploy-artifact sub-build** of `@delfrance/mercado-livre-app`
— not a pnpm workspace package. `scripts/prepare-deploy.mjs` esbuild-bundles
`src/index.ts` into a single ESM file, writes a minimal workspace-free
`package.json`, and junctions the app's `node_modules` for local trigger
analysis. `firebase.mercado-livre.deploy.json` points `source` at the generated
`.deploy/mercado-livre-functions`.

> Deploy is **manual and coordinated** — agents never run `firebase deploy` (root `CLAUDE.md`, Critical rules) — never let a
> stray `firebase deploy` push rules. This config has no `firestore`/`storage`
> block, so it can't.

## Prerequisites

- `pnpm install` at the repo root (the junction needs `apps/mercado-livre/node_modules`).
- The App Hosting backend for `apps/mercado-livre` created in the Firebase console
  (GCP-side; not declared in any repo config).
- Env / secrets on the deployed functions: `FIREBASE_PROJECT_ID` + admin creds, plus
  **both** ML app credentials —
  `firebase functions:secrets:set MERCADO_LIVRE_CLIENT_ID --project <project-id>` and
  `firebase functions:secrets:set MERCADO_LIVRE_CLIENT_SECRET --project <project-id>`.
  **13 of the 19** functions bind both **per-function** — every one whose deps refresh
  an ML access token (see the list in `src/options.ts`). The binding is per-function
  rather than codebase-wide precisely so the six that never call the ML API — five
  Firestore triggers (`onNfeAprovada`, `onIntegracaoMercadoLivreChanged`,
  `onProdutoMercadoLivreLinkChanged`, `onVariacaoMercadoLivreLinkChanged`,
  `onProdutoCategoriaAlterada`) and the monthly link audit
  (`sweepMercadoLivreAnunciosNaoEnumerados`) — carry **no** credentials at all.
  ⚠️ #847 added the one Firestore trigger that DOES bind both —
  `onAnuncioCategoriaAlterada`, whose aviso raise reads the new category and ML's fee
  preview.
- ⚠️ **This codebase deploys into TWO regions, and that is not a mistake.**
  **Cloud Tasks and Cloud Scheduler do not exist in `us-east5`** — neither service
  lists it ([Cloud Tasks locations](https://cloud.google.com/tasks/docs/locations),
  [Cloud Scheduler locations](https://cloud.google.com/scheduler/docs/locations);
  both stop at `us-east4` in the eastern US). Deploying the codebase wholesale into
  `us-east5` fails **all fourteen** `onTaskDispatched`/`onSchedule` functions at once
  while the six Firestore triggers deploy cleanly — that asymmetric failure list
  IS the diagnosis. So:

  | Functions                                 | Region                                      | Set by                                                            | Why                                                                                 |
  | ----------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
  | the 6 `onDocumentWritten` triggers        | `FUNCTIONS_REGION` (**us-east5**)           | `build.mjs`                                                       | co-located with Firestore — a distant function is pure added latency on every write |
  | the 5 `onTaskDispatched` + 9 `onSchedule` | `MERCADO_LIVRE_TASKS_REGION` (**us-east1**) | `build.mjs`, applied via `TASKS_SCHEDULER_REGION` in `options.ts` | the only nearby region where both services exist                                    |

- **Region match**: the App Hosting backend must enqueue onto the queue in the TASK
  functions' region — `MERCADO_LIVRE_TASKS_REGION`, **not** `FUNCTIONS_REGION`
  (App Hosting / Cloud Run does NOT expose its own region as an env var, only the
  metadata server does, so it must be configured). The enqueuer defaults to
  `us-east1` and deliberately no longer falls back to `FUNCTIONS_REGION`: that
  fallback would name the _data_ region, resolving a queue that does not exist. A
  wrong region makes the Admin SDK target `us-central1` and the task **silently
  drops**.
- **One-time IAM** (see the dedicated section below) — required before the callback
  cutover so the receiver can enqueue.

## Deploy

```bash
# from the repo root
firebase deploy --only functions:mercado-livre \
  --config firebase.mercado-livre.deploy.json \
  --project <project-id>
```

The `predeploy` hook builds the artifact automatically. To inspect the bundle
locally without deploying: `node apps/mercado-livre/functions/build.mjs` (writes
`dist/index.js`).

## Functions in this codebase

| Export                                      | Trigger                                                                                                      | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `importMercadoLivreOrders`                  | `onSchedule('every 15 minutes')`                                                                             | Step 9 PR 4 (#360) — the **order-backfill** sweep: pages `GET /orders/search` per active conta from its durable cursor and enqueues one synthetic `orders_v2` notification per order onto the notification queue, i.e. the same idempotent, staleness-gated import path a real webhook takes. **No-op until `MERCADO_LIVRE_ORDER_BACKFILL_ENABLED=1`** (see "Runtime env" below): while off it deploys, ticks, logs one info line and reads nothing. `timeoutSeconds: 540`; binds both secrets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `processMercadoLivreNotification`           | `onTaskDispatched` (Cloud Tasks queue)                                                                       | Step 6 — process a queued ML notification (resolve account by `user_id`, dispatch by topic). Rate-limited + retry-with-backoff; the receiver enqueues, this runs in-process. Persists to `notificacoesMercadoLivre` ONLY on retry-exhaustion / no-account / unknown topic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `reprocessMercadoLivreNotifications`        | `onSchedule('every 10 minutes')`                                                                             | Step 6 — reprocess backstop, draining BOTH lanes: persisted `failed` notifications older than 1h (deletes on success, parks at the cap) and, on a 24h window, the `deferred` ones waiting for their seller to connect (#808). Logged as two separate lines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `processMercadoLivreMassImport`             | `onTaskDispatched` (Cloud Tasks queue)                                                                       | Step 8 (#621) — "Importar todos os anúncios": scans the seller's full listing via `scanSellerItems`, drains up to `MASS_IMPORT_ITEMS_PER_DISPATCH` items per dispatch through `importProduto`, and re-enqueues itself onto its OWN queue until the job (`importacoesMercadoLivre/{jobId}`) is exhausted. Single in-flight dispatch (`maxConcurrentDispatches: 1`) since the job doc is the checkpoint. Binds `MERCADO_LIVRE_CLIENT_ID`/`MERCADO_LIVRE_CLIENT_SECRET` from Secret Manager per-function (see `src/options.ts`) for the ML token refresh.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `sweepMercadoLivreStock`                    | `onSchedule('every 15 minutes')`                                                                             | Step 10 PR C — the **incremental** stock sweep: per conta it runs THE produtos-first joined discovery from the durable cursor (`estoqueMercadoLivreSync/{integracaoId}`), keeps only the families whose PUBLISHED number actually changed (`anterior = atual − Σmovimento` over the window, via the one grouped `historicoEstoque` aggregate per tick) and enqueues one `sendMercadoLivreStock` task per ML call. A change is skipped anyway while the quantity stays above `MERCADO_LIVRE_STOCK_LIMIAR_ALTO` on BOTH sides — incremental-only. The per-tick log line reports `inalterados` (a subset of `skipped`): read it against `enqueued` to see what the change check is saving. Bounded pages + tasks per tick; a truncated tick persists `continuacao` (frozen window + keyset) and the NEXT tick resumes it. Skips a conta whose 429 `pausedUntilUs` is still live, and skips ONLY the 02:00 America/Sao_Paulo tick in code (`isSlotDoDaily` — that slot belongs to the daily sweep; 02:15/30/45 run normally). **No-op until `MERCADO_LIVRE_STOCK_SYNC_ENABLED=1`.**                     |
| `sweepMercadoLivreStockDaily`               | `onSchedule('0 2 * * *')`                                                                                    | Step 10 PR C — the **daily** sweep, 02:00 America/Sao_Paulo: the same discovery over a flat 24h window (`MERCADO_LIVRE_STOCK_DAILY_WINDOW_H`), re-sending everything that changed without the high-stock arm. ⚠️ **Not** a reconciliation — a listing whose ERP stock did not move inside the window is not a candidate at all; `sweepMercadoLivreStockReconciliacao` below is the corrector. It owns its slot alone — the incremental wrapper skips exactly the 02:00 tick — so the two never contend for one conta's caps and state doc. Same flag, same no-op while OFF.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sweepMercadoLivreStockReconciliacao`       | `onSchedule('0 3 1 * *')`                                                                                    | #929 — the **monthly** force-all, 03:00 America/Sao_Paulo on the 1st, and the only tier that actually reconciles. The query is force-alled (`changedSinceMs: -1`, so even families with no estoque doc survive the window filter), while the ledger comparison still runs over `lastReconciliacaoAtUs → now` — so a listing whose published number did not change since the last completed full pass is still skipped. It corrects what the other two tiers structurally cannot see: ML-side drift on a listing whose ERP stock never moved, and a kit whose COMPONENT moved without the kit itself selling (ADR 0014's deliberate under-send). ⚠️ **Two flags**: its own `MERCADO_LIVRE_STOCK_RECONCILIACAO_ENABLED=1` on top of the master `MERCADO_LIVRE_STOCK_SYNC_ENABLED=1`, so it can be turned off alone. A conta with no previous full pass has no baseline and force-sends every listing once — expect exactly one expensive run per conta, then the cheap steady state. See "The monthly reconciliation" below.                                                                          |
| `sweepMercadoLivreAnunciosNaoEnumerados`    | `onSchedule('30 2 1 * *')`                                                                                   | #1200 — the **monthly link audit**, 02:30 America/Sao_Paulo on the 1st, half an hour before the force-all it prepares. **Not a stock tier: it sends nothing and calls no ML API** — Firestore only, so it binds **no secrets** and enqueues no task. Per active conta it walks the LINKS (the shared `lib/marketplace/anuncios/linksNaoEnumerados.ts` walk) for the live anúncios S1's two anchor terms can never enumerate: it HEALS a produto whose `integracoesComProduto` lost the conta (the tier-1 `adicionarContaSeViva`, so the 03:00 pass enumerates the family again) and raises one `anuncioForaDaSincronizacao` aviso per produto for what needs a human (a link on a variation child, an invalid `paiId`, an orphan link), resolving one only after a COMPLETE walk and a fresh re-read. **No-op until `MERCADO_LIVRE_STOCK_SYNC_ENABLED=1`**, and that flag alone — the reconciliação flag does not gate it. ⚠️ Needs the COLLECTION_GROUP index `produtoMercadoLivre(contaOuterRef, __name__)` READY. `timeoutSeconds: 540`. See "The monthly link audit" below.                     |
| `sendMercadoLivreStock`                     | `onTaskDispatched` (Cloud Tasks queue)                                                                       | Step 10 PR B + #693 — the stock **send** queue. Attempt zero sends sweep quantities verbatim; real Cloud Tasks retries and pause re-enqueues refresh them with bounded deterministic BatchGets. One task still means one ML stock write. The 429 pause gate, terminal 4xx ladder, deploy-time rate limits and `MERCADO_LIVRE_STOCK_SYNC_ENABLED` gate remain unchanged. See "Stock retry refresh" below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `processMercadoLivrePriceSync`              | `onTaskDispatched` (Cloud Tasks queue)                                                                       | Step 11 PR-C — "Atualizar preços": manual bulk price sync for one conta. Pages the conta's linked produtos, prices from the tabela normal, GETs the item before every PUT (skip-if-equal, fresh status gate, decrease guard unless `baixarPreco`), sends **price-only** bodies (`item.price.not_modifiable` maps to a terminal skip), and re-enqueues itself onto its OWN queue until the job (`enviosPrecoMercadoLivre/{jobId}`) is exhausted. Single in-flight dispatch (`maxConcurrentDispatches: 1`) since the job doc is the checkpoint. Binds `MERCADO_LIVRE_CLIENT_ID`/`MERCADO_LIVRE_CLIENT_SECRET` per-function for the ML token refresh.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `onNfeAprovada`                             | `onDocumentWritten` (`pedidos/{pedidoId}/nfev4/{nfeId}`, named `default` DB, `retry: true`)                  | Step 12 (#739) — the codebase's **first Firestore trigger**: fires on every `pedidos/{pedidoId}/nfev4/{nfeId}` write (named `default` database); when a production (`<tpAmb>1`) NF-e reaches `aprovada` with `xml_nfe_proc` present, ONE pedido read filters non-ML pedidos and it enqueues one `{ pedidoId, nfeId }` task onto the NF-e upload queue — **zero Firestore writes** (a non-ML approval costs exactly that 1 read; no task, no doc). Binds **no secrets** (never touches the ML API — see `src/options.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `onIntegracaoMercadoLivreChanged`           | `onDocumentWritten` (`integracao/{integracaoId}`, named `default` DB, `retry: true`)                         | #782 / #1888 — reconciles a Mercado Livre account with its Mercado Envios `int_frete` record from current state read inside one transaction. Creates on connect, reconciles mirrored-field and account-type changes, and deactivates (never deletes) when the current account is absent or belongs to another type. Existing records retain their IDs and freight configuration; new records use `mercadoLivre-<accountId>`. `ultimaModificacao` is snapshot-read display metadata, not an event guard. **Plus #808**: when a write makes a seller RESOLVABLE (a `user_id` stamp, an `ativo` flip), re-drives deferred notifications into the hot sweep lane. Gates run before reads: unrelated account writes and ML token refreshes cost zero reads and writes. Binds **no secrets** (pure Firestore; see `src/options.ts`).                                                                                                                                                                                                                                                                      |
| `onProdutoMercadoLivreLinkChanged`          | `onDocumentWritten` (`produtos/{produtoId}/produtoMercadoLivre/{linkId}`, named `default` DB, `retry: true`) | #920 — owns `produtos.integracoesComProduto` on family PARENTS, the anchor pre-filter both sweeps open with, derived from the link itself (`linkHasLiveListing`: an item id, and `estado !== 'c'`). The ADD is an `arrayUnion` (tier 0); the REMOVE runs only after a transactional re-read finds no surviving live parent link for the conta (tier 1). Decides from the event payload before any read, so the constant `estado`/`errors` writebacks cost zero reads and zero writes. Also opens and closes the listing's `problemasAnuncio` row when ML stops, demotes or removes it (`problemaDoAnuncio.ts`). Binds **no secrets** (pure Firestore).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `onVariacaoMercadoLivreLinkChanged`         | `onDocumentWritten` (`produtos/{produtoId}/variacaoMercadoLivre/{docId}`, named `default` DB, `retry: true`) | #920 — the same denorm on variation CHILDREN (`paiId` set), from their `variacaoMercadoLivre` links. Neither sweep reads it (both open with `paiId == null`); it keeps the produto list's integração filter and badge honest. Deliberately ignores `estado`, which lives only on the parent link. Also opens and closes the `problemasAnuncio` row of a User-Products member (`problemaDoAnuncio.ts`). Binds **no secrets**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onAnuncioCategoriaAlterada`                | `onDocumentWritten` (`produtos/{produtoId}/produtoMercadoLivre/{linkId}`, `retry: true`)                     | #847 — raises the `anuncioCategoriaAlterada` aviso when ML recategorized a LIVE listing and the produto's ERP category (which picks the price formulas' commission and the NF-e taxes) still names the category ML left; closes it when the listing stops being live or its link is deleted. Decides from the event payload before any read, so routine link writebacks cost nothing. The ONE Firestore trigger here that **binds both secrets**: its raise reads the new category (creating it in `categorias`, create-if-absent) and ML's fee preview. ML failures degrade to an aviso with ids only; Firestore failures retry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `onProdutoCategoriaAlterada`                | `onDocumentWritten` (`produtos/{produtoId}`, named `default` DB, `retry: true`)                              | #847 — closes every open `anuncioCategoriaAlterada` aviso of a produto the moment an operator changes its ERP category (`categoria-erp-alinhada` / `categoria-erp-alterada`). Runs on EVERY produto write but decides from the payload first: only a real `categoriaProdutoOuterRef` change reads anything. Binds **no secrets**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `processMercadoLivreNfeUpload`              | `onTaskDispatched` (Cloud Tasks queue)                                                                       | Step 12 (#739) — uploads the raw signed nfeProc XML to ML `POST /shipments/{shipmentId}/invoice_data?siteId=MLB` so the shipment leaves `invoice_pending`. One task = one NF-e, plus ONE scheduled self-continuation for a shipment ML holds for a later day (`pending`/`buffered` → re-enqueued at `lead_time.buffering.date` + 5 min); 6 attempts over a ≈25–30 min backoff envelope. **Zero writes on the happy path** — idempotency is the live shipment-status gate; the flow's only Firestore write is the failure stamp `freteInicial.estado = 'error'` on the pedido, with the detail in structured Cloud Logging. Single in-flight dispatch. Binds `MERCADO_LIVRE_CLIENT_ID`/`MERCADO_LIVRE_CLIENT_SECRET` per-function for the ML token refresh.                                                                                                                                                                                                                                                                                                                                          |
| `sweepMercadoLivreMissedFeeds`              | `onSchedule('0 5 * * *')`                                                                                    | #812 / #1292 — the app-wide **`missed_feeds` backstop**, 05:00 America/Sao_Paulo: asks ML what it FAILED to deliver to our webhook (`GET /missed_feeds`; an entry is filed only after ML's ~8 retries over ~1h, retained 2 days) and replays each known-topic entry onto the notification queue — the same idempotent path a real webhook takes. It is the only recovery for a notification that was **never received**; everything else here can only re-drive what already landed. ⚠️ The DAILY period is load-bearing: the feed has no time filter, so the sweep keeps **no cursor** and coverage rests entirely on `period × 2 ≤ 48h retention` — stretching the cron silently deletes the backstop for anything filed between runs (`src/index.test.ts` asserts the literal). Unknown topics are skipped and counted, never enqueued, so a replay cannot park a fresh doc every morning (#813). `MERCADO_LIVRE_CLIENT_ID` does double duty: token refresh **and** the `app_id` query param. **No-op until `MERCADO_LIVRE_MISSED_FEEDS_ENABLED=1`.** `timeoutSeconds: 540`; binds both secrets. |
| `sweepMercadoLivrePedidosTravados`          | `onSchedule('0 4 * * 1')`                                                                                    | #1087 follow-up — the **weekly** release of pedidos stuck awaiting a payment that never resolved, Monday 04:00 America/Sao_Paulo, and the only TIME-based release in this channel (every other one is event-driven, so a reservation whose terminal ML event never arrived was held forever). Mostly a RE-DRIVER: it asks ML and enqueues a synthetic `orders_v2` so the existing import arms decide, writing `pagamentoNaoRealizado` itself only when ML still reports the order pre-payment past the horizon. ⚠️ **It ENDS SALES**: no-op until `MERCADO_LIVRE_PEDIDO_TRAVADO_SWEEP_ENABLED=1`, and `MERCADO_LIVRE_PEDIDO_TRAVADO_DRY_RUN=1` decides and counts without writing — run the dry run first. `timeoutSeconds: 540`; binds both secrets.                                                                                                                                                                                                                                                                                                                                               |
| `reconferirAuditoriasDevolucaoMercadoLivre` | `onSchedule('0 6 * * *')`                                                                                    | "Auditar devolução no marketplace" — the **daily** re-check, 06:00 America/Sao_Paulo (after every other ML schedule of the night), of devolução audits still `pendente`: lists up to 50 audits due by then or within 16 h (the run is daily and early) through the collection-group query on `incidentes` (`auditoriaDevolucao.canal`, `.status`, `.proximaConferenciaEm`) and runs one full check per item through the shared core `conferirAuditoriaDevolucao` — the same path as the `devolucao/auditoria` route. Per-item failures (ML / Firestore gRPC) are isolated and logged; items not started for lack of time stay due. ⚠️ Needs that COLLECTION_GROUP index READY first. Read-only against ML. `timeoutSeconds: 540`; binds both secrets.                                                                                                                                                                                                                                                                                                                                               |

**All 20 exports above are deployed targets** — one `firebase deploy --only functions:mercado-livre`
creates or updates every one of them, and the table is the complete list (5
`onTaskDispatched` + 9 `onSchedule` + 6 `onDocumentWritten`, counted from the exports of
`src/index.ts`). The five queue-backed handlers additionally have their name asserted at
module load (the `Rename-safety` block in `src/index.ts`): the deployed function name
**is** the queue name the enqueuers target, so a rename that updates only one side fails
loudly during Firebase's deploy codebase-analysis instead of silently enqueuing onto a
queue that does not exist. The eight schedules and the six Firestore triggers get no such
assertion — Eventarc binds a document path, and nothing enqueues against a schedule's name.

### Fractional CPU on the stock sender (`cpu: 'gcf_gen1'`)

`sendMercadoLivreStock` runs on 1/6 vCPU (`gcf_gen1` at the codebase's 256-MiB
default) instead of the gen2 default of one, at `concurrency: 1`, which fractional
CPU requires. It is the codebase's only function on fractional CPU;
`src/index.test.ts` pins that.

**Why.** Cloud Run bills a request-based function for the CPU it ALLOCATES while
a request runs (`run.googleapis.com/container/cpu/allocation_time`), not for the
CPU it uses. A send task spends almost all of its time waiting: ML round trips,
Firestore point reads, and above all the in-process
`MERCADO_LIVRE_STOCK_VERIFY_DELAY_MS` wait after every real write (see "Runtime
env (stock sync, Step 10)"), which is billed as CPU time. Measured in production
(Cloud Monitoring, read-only): the 12-16/17 full resend billed 27.7k and 21.5k
vCPU-seconds on those two days (~49k instance-seconds over 2026-12-13/17, the
largest single line of the project's functions), while the function used 3–4 %
of one vCPU at p95. At 1/6 vCPU the
same wall time bills 1/6 of the vCPU-seconds; memory (GiB-s) is unchanged.

**What it does not change.** A cold start runs on Cloud Run's startup CPU boost
(2 vCPU for the whole start plus 10 s, whatever the configured CPU) and is billed
the same either way, so the saving is the warm time past that window. The other
functions keep one vCPU: the schedules wake a cold instance and finish inside the
boost window (nothing to save), `processMercadoLivreNotification` and
`processMercadoLivrePriceSync` dispatch more than one task at a time, and an
Eventarc burst against a one-request instance would be answered 429.

**Instances follow the dispatch knob.** Below one vCPU an instance serves ONE
dispatch, so the function's `maxInstances` is `sendStockMaxInstances(...)`: the
codebase's 10, or `MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES` when that is set
higher (both are read at deploy time, from the deploying shell). A queue allowed
more dispatches than there are instances may see 429s, and Cloud Tasks counts
each as a failed attempt: `STOCK_SEND_MAX_ATTEMPTS` of them drop the task.
Leave the knob unset (1): concurrency 1 is what keeps ML from reverting sibling
writes.

**Timeout.** Unchanged (60 s). A task's worst case is about three writes, each a
PUT, the verify delay and a GET, all waiting on ML. The CPU-bound share (parsing
one item's JSON, building the body) is milliseconds at one vCPU, so 6× of it
stays far inside the deadline. If a task ever times out on a listing with many
variations, the rollback below is the fix, not a longer delay.

**Verify after the deploy** (read-only, `--configuration` of the project):

```powershell
gcloud run services describe sendmercadolivrestock --region us-central1 --format="value(spec.template.spec.containers[0].resources.limits.cpu,spec.template.spec.containerConcurrency)"
```

Expect a CPU limit below 1 (about 0.17) and concurrency `1`. On the next full
billing day, the service's `container/cpu/allocation_time` should fall to about
1/6 of its `billable_instance_time` outside cold starts, and the Cloud Run CPU
SKU of the billing report with it.

**Rollback.** Remove the `cpu`, `concurrency` and `maxInstances` lines from
`src/sendStock.ts` and redeploy `functions:mercado-livre:sendMercadoLivreStock`.

### Stock retry refresh (#693)

The first dispatch uses the payload verbatim and performs zero produto/estoque refresh
reads. A real Cloud Tasks retry or a task previously re-enqueued by the pause gate performs
one BatchGet for distinct target produtos and one for the union of target/component estoque
refs: product reads = `|P|`, stock reads = `|P ∪ C|`, queries/scans = 0, depósito reads = 0,
and BatchGet RPCs ≤ 2. New tasks capture the exact estoque doc ids returned by the sweep,
including legacy auto-ids; `null` records that no row existed. If the depósito changed or a
current component has no captured locator, no partial refresh is sent. Tasks from before the
snapshot field try only canonical ids and fall back to the complete original payload when an
absence is ambiguous. `ageMs` still measures the original payload; `stockRefresh` reports the
source, locator origin, exact counts and bounded read-set samples. Manual inline retries stay
verbatim. Task creation measures the Base64-encoded UTF-8 `{ data: task }` body, warns at
64 KiB and refuses above the conservative 80 KiB budget.

### Durability & the residual loss window

A notification is durable once it is either (a) processed, or (b) persisted as
`failed` for the sweep. There is one narrow residual-loss window: the task
handler persists a `failed` doc only on its **final** attempt, and if Firestore
is unavailable for that whole retry window (a _correlated_ outage — the same
Firestore the handler both reads and writes), the final persist also fails. The
handler then logs the dropped notification and re-throws so the failed final
attempt is visible in Cloud Tasks' error metrics, but the notification is lost
(nothing persisted → the sweep can't see it, and ML already got its 200). This
requires a Firestore outage longer than the queue's backoff window. Alert on
`processMercadoLivreNotification`'s failed final attempts.

⚠️ **The `missed_feeds` backstop does NOT cover this window** — an earlier
revision of this file claimed it did, and that was wrong. ML files an entry only
when it could not get a 200; in the case above **ML already got its 200**, so the
notification never appears in `missed_feeds` at all. The Cloud Tasks alert is the
only signal here.

What `sweepMercadoLivreMissedFeeds` (#812) _does_ cover is the other, much likelier
loss path: a delivery that never produced a 200 in the first place — a cold start
past ML's ~500 ms ack window (this backend runs `minInstances: 0`; the decision
and its cost are recorded in `apps/mercado-livre/apphosting.yaml`), a receiver
5xx, a Cloud Tasks enqueue outage, or a 403 from a misconfigured origin check.
Those left no document either, and before #812 they were lost silently.

⚠️ **Manufacturing a miss for a test is deliberately awkward, and
`MERCADO_LIVRE_TASKS_DISABLED=1` will not do it** — that path still acks 200 (it
persists a `failed` doc instead). The receiver is _designed_ never to 5xx, since
ML disables a topic after ~1h of non-200. To force a real miss you must point the
registered callback URL at a non-2xx path and wait out ML's full ~1h retry
envelope.

### Warm-path ack latency — how to measure it

The `minInstances: 0` decision assumes the warm path clears ML's ~500 ms budget
comfortably. Measure it rather than assuming; this is #812's third acceptance
criterion and needs a deployed revision, so it is a human step.

Cloud Run's `request_latencies` metric carries **no URL-path label**, so it
cannot separate the webhook route from `/api/health`. Use the request logs:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="<backend>" AND httpRequest.requestUrl:"/api/webhooks/mercado-livre"' --format='value(httpRequest.latency)' --limit=500
```

Take p50/p95/p99 of that. For the **cold** penalty, read
`run.googleapis.com/container/startup_latencies` and the `httpRequest.latency` of
the FIRST request after a new revision goes live (a fresh revision starts at zero
instances, so deploying and sending exactly one request forces it). The gap
between that and the warm p50 is the number `apphosting.yaml` should cite.

**Generating warm traffic before the callback cutover** (staging only): this
backend receives no genuine ML traffic yet, so POST N well-formed bodies carrying
the correct `application_id` and a `user_id` that maps to **no active
integração**. That exercises the full warm path _including the real Cloud Tasks
enqueue RPC_, which is the expensive part. Residue: one `deferred` doc per probe
in `notificacoesMercadoLivre` — delete them afterwards. Do **not** probe with a
body missing `topic`: `parseNotificationBody` returns null and the receiver acks
without enqueuing, understating the number by exactly the component that matters.

## ⚠️ One-time IAM — the App Hosting backend enqueues Cloud Tasks

The receiver route (`/api/webhooks/mercado-livre`, on the App Hosting backend)
enqueues onto the `processMercadoLivreNotification` queue via
`firebase-admin`'s `getFunctions().taskQueue(...).enqueue(...)`. That requires the
**App Hosting runtime service account** to be able to enqueue tasks and act as the
functions' invoker SA — grant these **once**, before switching the callback URL.

⚠️ **A queue name and its Cloud Run service name differ in CASE.** Cloud Tasks
keeps the function's name (`processMercadoLivreNotification`). The gen2
function's Cloud Run service is that name LOWERCASED
(`processmercadolivrenotification`): Google's
[Cloud Run functions deploy guide](https://docs.cloud.google.com/functions/docs/deploy)
documents that the service name turns uppercase letters into lowercase (and `_`
into `-`). Every `gcloud tasks queues …` line takes the queue name, and every
`gcloud run services …` line takes the service name; a camelCase name there
names no service. firebase-tools does not derive a gen2 function's service
name: it reads it from the Cloud Functions API (`serviceConfig.service`). The
five task functions' service names are therefore `processmercadolivrenotification`,
`processmercadolivremassimport`, `sendmercadolivrestock`,
`processmercadolivrepricesync` and `processmercadolivrenfeupload`. This file has
never recorded the names a deploy produced, so confirm them on the next deploy
before running the `run.invoker` loop or the verification below:

```bash
gcloud run services list --region=us-east1 --project=<project-id>
```

```bash
# App Hosting runtime SA (the identity the receiver route runs as):
#   PROJECT_NUMBER-compute@developer.gserviceaccount.com  (or the backend's SA)
gcloud projects add-iam-policy-binding <project-id> \
  --member="serviceAccount:<apphosting-runtime-sa>" \
  --role="roles/cloudtasks.enqueuer"

gcloud iam service-accounts add-iam-policy-binding <functions-runtime-sa> \
  --member="serviceAccount:<apphosting-runtime-sa>" \
  --role="roles/iam.serviceAccountUser"
# ⚠ THE THIRD ROLE, and the one everyone forgets. Enqueuing is only half the
# trip: Cloud Tasks then DISPATCHES the task, presenting an OIDC token whose
# principal is the enqueuer's own identity - and a gen2 function is a Cloud Run
# service, so that principal needs run.invoker ON THE SERVICE. Without it the
# task is created and delivered and the service answers 403 run.routes.invoke,
# with NO failure document written anywhere.
#
# ⚠ SINCE #1133 THE DEPLOY DOES THIS FOR YOU when TASKS_INVOKER_SA is set (see
# below). Run it by hand only for a deploy without that variable. The loop runs
# over SERVICE names: each queue name lowercased (above).
for SVC in processmercadolivrenotification processmercadolivremassimport sendmercadolivrestock processmercadolivrepricesync processmercadolivrenfeupload; do
  gcloud run services add-iam-policy-binding "$SVC" --region=us-east1 \
    --project=<project-id> \
    --member="serviceAccount:<apphosting-runtime-sa>" \
    --role="roles/run.invoker"
done
```

### The deploy aborts if `TASKS_INVOKER_SA` is missing (#1133)

`predeploy` runs `node tools/deploy-env/preflight.mjs mercado-livre` **before** the
artifact is built. It prints every build-time value that is about to be baked into
the bundle — and whether each came from your shell or from a `build.mjs` default —
then refuses to continue if either of these is true:

- **`TASKS_INVOKER_SA` is unset or blank.** Without it `invoker` is omitted, no
  `roles/run.invoker` is granted, and the dispatch leg 403s _after_ the enqueue
  reported success — so nothing writes a failure document anywhere. This used to be
  a `console.warn` that scrolled past.
- **the task/schedule region has no Cloud Tasks** (`us-east5`). That deploy fails
  every queue and schedule function at once while the Firestore triggers succeed —
  the asymmetric failure list from #1108, now refused up front instead.

It also echoes the `MERCADO_LIVRE_TASKS_REGION` it is inlining, because the one
mismatch it cannot detect is with the App Hosting BACKEND — compare the two
before the first live notification.

Run it by hand any time; it changes nothing:

```bash
node tools/deploy-env/preflight.mjs mercado-livre
```

⚠️ It does **not** run in CI. `predeploy` hooks are skipped under
`emulators:exec`, which is deliberate — the emulators have no IAM layer, so the
lanes are unaffected either way.

### `TASKS_INVOKER_SA` — the third role, applied by the deploy (#1133)

Export it in the shell you run `firebase deploy` from. `build.mjs` inlines it
(esbuild `define`, exactly like `FUNCTIONS_REGION`) and every `onTaskDispatched`
in this codebase declares it as `invoker`; firebase-tools then applies the list
to **both** legs of the trip — `roles/run.invoker` on each function's Cloud Run
service **and** `roles/cloudtasks.enqueuer` on its queue.

```bash
export TASKS_INVOKER_SA="<apphosting-runtime-sa>,<functions-runtime-sa>"
firebase deploy --only functions:mercado-livre \
  --config firebase.mercado-livre.deploy.json \
  --project <project-id>
```

⚠️ **Name every enqueuer, comma-separated** — drop the duplicate when the two are
the same identity. A deploy **replaces** the members of both bindings, so an
identity left out **loses** the role.

The App Hosting backend is **not** the only caller here: the order-backfill,
`missed_feeds` and stuck-pedido sweeps, the three stock sweeps, the `onNfeAprovada`
trigger and every self-continuation enqueue from INSIDE this codebase, as the
**functions** runtime SA. The gcloud loop above only ever granted the App Hosting one.
(The monthly link audit enqueues nothing, so it needs none of this.)

⚠️ **Unset ⇒ the option is omitted entirely.** The build prints a warning and the
manual `gcloud run services add-iam-policy-binding` above stays required. It
never guesses a value: a wrong one would lock out the legitimate caller, and a
permissive one would be far worse. Failing toward the documented status quo is
the intended behaviour.

⚠️ A redeploy with **no** `invoker` declared does not clear an existing binding —
firebase-tools skips `setInvokerUpdate` when the option is absent — but a service
**create**, i.e. a new or renamed task function, leaves no binding at all. That
silent case is what this variable exists for.

Verify it took, with nobody having run gcloud, by the service name (the IAM
section above):
`gcloud run services get-iam-policy processmercadolivrenotification --region=us-east1 --project=<project-id>`.

⚠️ **The grants fail in different places, and only one of them leaves a trace.**

| Missing grant                                | Fails at     | What you see                                                                                                                                                                                                                                                       |
| -------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloudtasks.enqueuer` / `serviceAccountUser` | **enqueue**  | the receiver logs `persistido`, writes a `failed` doc and still acks 200. Nothing is lost — the reprocess sweep drains it — but the rate-limited queue path is inactive.                                                                                           |
| **`run.invoker`**                            | **dispatch** | the receiver logs `enfileirado` and looks perfectly healthy. The task is created, delivered, and 403s at the function. **No failure document is written**, `notificacoesMercadoLivre` stays empty, and the only evidence is a WARNING in the _function's own_ log. |

That second row is why an empty failures collection is not proof of health: on this
path our code never sees the failure, so it cannot record one. Read the function's
log, not just the receiver's.

Verify the queue exists after the first deploy:
`gcloud tasks queues describe processMercadoLivreNotification --location=<region>`.

## Mass-import job queue (Step 8, #621)

`processMercadoLivreMassImport` auto-provisions its own Cloud Tasks queue the
same way `processMercadoLivreNotification` does — no separate Terraform/gcloud
queue-creation step. It reuses the **same** enqueuer IAM grant (above): both the
`/importar-todos` route and the task handler's own self-continuation enqueue
via `createMlMassImportScheduler()` (`lib/marketplace/mass-import/mlMassImportTasks.ts`),
which is the same App Hosting runtime SA → functions runtime SA path already
granted `roles/cloudtasks.enqueuer` / `roles/iam.serviceAccountUser`. It also
reuses the notification pipeline's `MERCADO_LIVRE_TASKS_DISABLED` /
`MERCADO_LIVRE_TASKS_REGION` env knobs — no new region/valve config needed.

**New secret requirement**: unlike `processMercadoLivreNotification`,
`processMercadoLivreMassImport` binds `MERCADO_LIVRE_CLIENT_ID` +
`MERCADO_LIVRE_CLIENT_SECRET` directly on its own `onTaskDispatched` options
(`secrets: [...]` in `src/processMassImport.ts`, not the codebase-wide
`setGlobalOptions` in `src/options.ts`) because its default import path
refreshes the connected account's ML access token
(`mercadoLivreOAuthConfig()` reads both). Set them once per project before the
first mass-import run:

```bash
firebase functions:secrets:set MERCADO_LIVRE_CLIENT_ID --project <project-id>
firebase functions:secrets:set MERCADO_LIVRE_CLIENT_SECRET --project <project-id>
```

(These are typically already set as Secret Manager-backed App Hosting env vars
for the `apps/mercado-livre` backend itself — see its `apphosting.yaml` — but
that binding does NOT reach this separate functions codebase; it must be bound
here too.)

## Price-sync job queue (Step 11 PR-C)

`processMercadoLivrePriceSync` auto-provisions its own Cloud Tasks queue the
same way the other queues do — no separate queue-creation step. IAM is covered
by the existing grants (above): both the `/atualizar-precos` route and the task
handler's own self-continuation enqueue via `createMlPriceSyncScheduler()`
(`lib/marketplace/preco/mlPriceSyncTasks.ts`), the same App Hosting runtime SA →
functions runtime SA path already granted `roles/cloudtasks.enqueuer` /
`roles/iam.serviceAccountUser` — verify the grants exist, don't re-grant. It
also reuses the shared `MERCADO_LIVRE_TASKS_DISABLED` /
`MERCADO_LIVRE_TASKS_REGION` knobs, and binds the same two ML secrets
per-function (`src/processPriceSync.ts`, mirroring the mass import) — if the
mass-import secrets are already set for this project, there is nothing new to
set.

**Deploy order**: deploy this functions codebase (which provisions the queue)
BEFORE the App Hosting revision that ships the `/atualizar-precos` route. Until
the function exists, every job start fails at the first enqueue — the route
stamps the fresh job `failed` and returns 503 `ML_PRICE_SYNC_ENQUEUE_FAILED` —
so the "Atualizar preços" button would be dead on arrival.

**`item.price.not_modifiable`**: since 2026-03-18 ML blocks API price edits on
listings with price automation active — a price-only `PUT /items/{id}` body
gets 400 `item.price.not_modifiable`, and a price bundled with other fields
gets 200 with the price SILENTLY ignored. The send step therefore always sends
price-only bodies and maps that 400 to the terminal skip
`PRECO_NAO_MODIFICAVEL` (no link stamp): those listings count toward
`pulados`/`skips` and are never retried — turn automation off in the ML seller
panel to make them syncable again.

### Runtime env (price sync)

The three tunables (`MERCADO_LIVRE_PRECO_PAGE_LIMIT`,
`MERCADO_LIVRE_PRECO_ITEMS_PER_DISPATCH`, `MERCADO_LIVRE_PRECO_RATE_PAUSE_MIN`)
are non-secret values read LAZILY from `process.env` by the getters in
`lib/marketplace/preco/precoPlan.ts` (unset/blank/invalid → the code default). They
are **function-runtime env** and ride exactly the same mechanism — and the same
constraints — as the stock knobs: see "Setting (1)" under _Runtime env (stock
sync, Step 10)_ below. The queue's `rateLimits` (1 concurrent dispatch / 1
dispatch per second) are fixed in code and baked in at **deploy** time —
changing them is a code edit + redeploy, not an env var.

⚠️ **The price valve (2026-12-18) is env too, and it is CLOSED by default.**
`MERCADO_LIVRE_MODO_PRECO` (`off` unset · `dry-run` · `on`),
`MERCADO_LIVRE_CANARIO_PRECO` (`*` or a comma list; unset admits none) and
`MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT` (default 30; it limits DECREASES only, a
rise has no limit) — semantics in `lib/marketplace/preco/README.md` → "The
valve". The job re-reads them on every dispatch, so they belong in `.env.deploy.<project>` (and, for production, the
`FUNCTIONS_ENV_MERCADO_LIVRE` GitHub environment secret CI deploys from) **and**
in the App Hosting backend's env, which the two routes read. A dispatch that
finds the functions copy `off` fails the job rather than draining it.

## NF-e upload queue + Firestore trigger (Step 12)

`processMercadoLivreNfeUpload` auto-provisions its own Cloud Tasks queue the
same way the other queues do — no separate queue-creation step. IAM is covered
by the existing grants (above) — verify they exist, don't re-grant. Note the
enqueuer here is the **functions runtime SA itself**: `onNfeAprovada` runs in
THIS codebase and enqueues via `createMlNfeUploadScheduler()`
(`lib/marketplace/nfe/mlNfeUploadTasks.ts`) — the same identity the stock sweeps
and the price-sync self-continuation already enqueue as. Secrets: the task
handler binds the same two ML secrets per-function
(`src/processNfeUpload.ts`, mirroring the mass import) — if they are already
set for this project, there is nothing new to set. The trigger binds **none**
(see `src/options.ts`).

**Zero-write model (legacy cost parity).** The flow keeps NO per-NF-e state in
Firestore:

- **Idempotency** is the task handler's live **shipment-status gate** — the
  shipment's substatus leaves `invoice_pending` once an invoice is saved, so a
  duplicate task (Eventarc redelivery, a manual route re-send) no-ops, and ML's
  `shipment_invoice_already_saved` rejection maps to a success-equivalent.
- **Per-NF-e observability** is **structured Cloud Logging**: every dispatch
  logs `pedidoId`, `nfeId`, `outcome`, `motivo`, `retryCount`
  (`processMercadoLivreNfeUpload`'s completion line), and failures additionally
  log `shipmentId` plus the ML error `code`/`message`. For on-demand diagnosis
  of a specific shipment, `getShipmentInvoiceData`
  (`GET /shipments/{id}/invoice_data?siteId=MLB`) returns what ML actually has.
- **A shipment ML holds for a later day is SCHEDULED, not retried.** When the
  operator checks out tomorrow's order early, ML answers `pending`/`buffered`
  and refuses the invoice until it releases the shipment at
  `lead_time.buffering.date`. The task then re-enqueues itself for five
  minutes after that time (`scheduleTime`; a missing date re-checks hourly; at
  most `NFE_UPLOAD_MAX_REAGENDAMENTOS` hops, carried in the payload's
  `reagendamentos`) and logs `outcome: 'agendado'` with `liberacaoEm` /
  `agendadoPara`. Before this (17/12/2026) such tasks burned their 6 attempts
  in ~25 min, gave up, and the NF-e never reached ML. Verify after a deploy:
  an `agendado` line followed, near the release time, by an `enviado` line for
  the same `nfeId`. ⚠️ The tasks emulator ignores `scheduleTime`
  (firebase-tools#8254), so only production observes the real delay.
  Rollback is safe: the previous handler ignores `reagendamentos` and simply
  retries a scheduled task as before.
- The flow's **only Firestore write** is the failure stamp
  `freteInicial.estado = 'error'` on the pedido (the despacho screens' signal).
- **Cost note**: the trigger performs a single pedido read to filter non-ML
  NF-es BEFORE any task exists — an approval on a non-ML pedido costs exactly
  1 read, with no task and no write anywhere.

**First Firestore trigger in this codebase.** `firebase deploy` creates the
gen2 Eventarc trigger itself — no manual Eventarc step. The
Firestore→Eventarc→Cloud Run service agents were already exercised by
apps/whatsapp's `sendOutbound` in this project, so no first-time service-agent
provisioning delay is expected. The Eventarc trigger resource lands in the
**database's region** while the function runs in `us-east5` — that split is
normal for Firestore triggers. Verify after the first deploy:

```bash
gcloud eventarc triggers list --project <project-id>
# expect a trigger for onnfeaprovada, event type google.cloud.firestore.document.v1.written,
# filtered to database 'default' + the pedidos/*/nfev4/* document path
```

**`MERCADO_LIVRE_TASKS_DISABLED` valve behavior**: while the valve is on, the
trigger logs a warning and **skips** the enqueue (no throw, no Eventarc retry
loop). Unlike the notification pipeline there is NO sweep backstop for this
queue — an approval that lands while the valve is on stays un-uploaded until a
manual poke/route re-drive after the valve lifts. Treat the valve as a
deliberate, short-lived state.

### ⚠️ HARD CUTOVER — delete the legacy `nfe-ml--updated-trigger` in the same window

⚠️ **Correction (2026-08-21), same as the callback-URL section below.** This used
to read "the legacy Flutter backend reacts to the SAME nfev4 approval through …
`nfe-ml--updated-trigger`", making each approval a **double-fire** with a race
whose loser stamps `freteInicial.estado = 'error'` on a pedido that uploaded
fine. **That mechanism is void — there is no dual run** (root `CLAUDE.md`
rule 8). `nfe-ml--updated-trigger` is an Eventarc Firestore trigger created in the
LEGACY project (`.old/docker-repos-local:62`); an `nfev4` document THIS repo
writes cannot fire it, so an approval here produces exactly one
`POST /shipments/{shipmentId}/invoice_data` and there is no race to lose.

**What survives is the shared-provider hazard, and it is why the trigger still
has to go.** Both stacks can reach the same ML **shipment**. After the data
import the same order exists in both projects, so an approval driven on the
legacy side — by a leftover process, a re-run, or a human still working that
panel — POSTs invoice data for a shipment this backend also owns. ML accepts the
first and rejects the second with `shipment_invoice_already_saved`; the NEW
handler maps that to a success-equivalent, but the legacy service stamps
`freteInicial.estado = 'error'` **on its own project's pedido**, which is a false
error in a panel that is being turned off rather than one anybody will correct.

Order of operations:

1. Deploy this functions codebase (creates the queue + the new trigger).
2. Smoke ONE real approval end-to-end: shipment leaves `invoice_pending` —
   verify via the task's structured completion log (`outcome: 'enviado'`)
   and/or `getShipmentInvoiceData`. ⚠️ This step used to add "if the legacy
   service loses the race and stamps `freteInicial.estado = 'error'`, correct
   that one pedido by hand" — **unreachable as written**: the pedido the legacy
   service would stamp lives in the legacy project, not the one you are watching.
   Nothing here needs correcting; verify the upload and move on.
3. **Delete the legacy trigger immediately** — do not leave the overlap
   running:

```bash
gcloud eventarc triggers describe nfe-ml--updated-trigger \
  --location=us-east1 --project <project-id>
gcloud eventarc triggers delete nfe-ml--updated-trigger \
  --location=us-east1 --project <project-id>
```

Optional, later: delete the now-orphaned `nfe-ml` Cloud Run service itself
(`gcloud run services delete nfe-ml --region=us-east1 --project <project-id>`)
once the new path has soaked — the trigger deletion above is what stops the
double-fire; the idle service is only cost/noise.

## Mercado Envios `int_frete` reconciliation trigger (#782, #1888)

`onIntegracaoMercadoLivreChanged` needs **no queue, no secrets and no IAM grant** — it
is pure Firestore. Its lookup uses this existing composite index, which must be
ready before the Phase 2b backfill and Phase 3 Functions deployment. Without it,
queries silently full-scan `int_frete` (Enterprise auto-creates nothing and bills
data scanned):

```json
{
  "collectionGroup": "int_frete",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "tipo", "order": "ASCENDING" },
    { "fieldPath": "contaMercadoLivreMercadoEnviosOuterRef", "order": "ASCENDING" },
    { "fieldPath": "ativo", "order": "ASCENDING" },
    { "fieldPath": "dataCadastro", "order": "DESCENDING" }
  ]
}
```

It is already in `firestore.indexes.json` and belongs to the cutover's index
readiness step. #1888 adds no index. The same entry serves the order importer's
`resolveMercadoEnviosIntFrete` equality lookup.

### Second responsibility: the deferred-notification re-drive (#808)

The same trigger also pulls every notification that was waiting on a seller back
into the hot sweep lane the moment that seller's `user_id` lands on an active
integração. It still binds **no secrets** — it only MARKS the documents, and
`reprocessMercadoLivreNotifications` (which does bind them) does the reprocessing
on its next tick.

The deferred re-drive uses another existing composite index, ready **before**
the function:

```json
{
  "collectionGroup": "notificacoesMercadoLivre",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "status", "order": "ASCENDING" },
    { "fieldPath": "user_id", "order": "ASCENDING" }
  ]
}
```

Already in `firestore.indexes.json`. Without it the trigger silently full-scans
`notificacoesMercadoLivre` on every OAuth connect and bills the scan.

Nothing else is needed: the deferred lane itself rides the EXISTING
`(status, processedAt)` composite, and its sweep runs inside
`reprocessMercadoLivreNotifications` rather than as a new scheduled function, so
there is no new Cloud Scheduler job to provision.

**Cutover order (#1888, [#1905](https://github.com/Hinten/next_erp/issues/1905),
[#1208](https://github.com/Hinten/next_erp/issues/1208))**: in Phase 2b, after
import and index readiness, run the authoritative freight backfill. In Phase 3,
deploy the current ML Functions codebase using the isolated configuration:

```bash
firebase deploy --only functions:mercado-livre \
  --config firebase.mercado-livre.deploy.json \
  --project <NEW>
```

Humans perform these operations under root rule 8. Import fires no Cloud
Functions triggers, so a companion freight record is not automatically derived
from the imported account. A pass before the window is superseded by later
legacy writes; it cannot replace the authoritative post-import pass.

**Backfill** — account creation before this trigger shipped, or an imported
account with no companion record, needs an explicit reconciliation. The
trigger's skip-if-unchanged gate means a no-op touch will not create one.
Dry-run, apply, then dry-run again against the new project:

```bash
pnpm --filter @delfrance/mercado-livre-app backfill:int-frete --project <NEW>
pnpm --filter @delfrance/mercado-livre-app backfill:int-frete --project <NEW> --apply
pnpm --filter @delfrance/mercado-livre-app backfill:int-frete --project <NEW>
```

The backfill drives the trigger's own `reconciliarIntFreteDaConta` with only
the account ID. It re-reads account and freight state inside a transaction;
event timestamps and enumeration snapshots (refs only, no fields) cannot
overwrite a newer account state. Every ML account is enumerated, including an
imported one with no `nome` key, which surfaces as `incompleto` [nome]. Dry-run uses fresh read-only snapshots and the same pure planner,
including the deterministic-path fallback, so its preview is advisory under
concurrent changes.

Existing canonical or bare-reference records retain their IDs and operator-owned
configuration. Bare references are normalized; only newly created records use
`mercadoLivre-<accountId>`. Equal registration dates select the lexically lower
ID. An already-reconciled project writes nothing on another apply pass.
Require the final dry-run to report no planned writes, inspect `incompleto`
accounts, and verify adopted IDs and preserved configuration. An incomplete
account lacks a usable name, filial, or registration date; resolve the account
data and re-run.

After the Phase 3 deployment, verify the Eventarc trigger:

```bash
gcloud eventarc triggers list --project <NEW>
# expect a trigger for onintegracaomercadolivrechanged,
# event type google.cloud.firestore.document.v1.written,
# filtered to database 'default' + the integracao/* document path
```

## Runtime env (stock sync, Step 10)

The stock sync has no Secret Manager needs of its own — every knob is a
**non-secret** value read LAZILY from `process.env` by the getters in
`lib/marketplace/estoque/bulkEstoquePlan.ts` (unset/blank/invalid → the code default), plus
the master flag `MERCADO_LIVRE_STOCK_SYNC_ENABLED` (`'1'` and nothing else turns
it on). Three separate places matter, and they are NOT interchangeable:

> **#706 — `MERCADO_LIVRE_STOCK_MULTIORIGEM_ENABLED`.** A second runtime flag,
> also `'1'`-only, also shipping OFF, and deliberately NOT folded into the master
> one. It enables the `seller_warehouse` send path for contas ML tags
> `warehouse_management`, whose stock `PUT /items` silently ignores. The master
> flag governs the unattended blast radius of the sweeps and flips in the cutover
> window; this one governs a brand-new write protocol against accounts that have
> never received stock from this ERP, and ML has no sandbox for them (only test
> users activated on request). Turn it on AFTER a live run against a real
> multiorigin account. A conta carrying `multiwarehouse` as well is refused
> regardless — several depósitos need a mapping this ERP does not model yet
> (issue #1177) — and the two refusals are worded differently so the logs say
> which one you hit. It goes in the same runtime env as the master flag (place 1
> below).
>
> ⚠️ **Size the first pass by VARIATIONS, not listings.** On such a conta stock is
> written per User Product, and every variation of a legacy `variations[]`
> listing has its own (`GET /items` → `variations[].user_product_id`; the item
> root carries none). So a legacy listing that costs ONE bulk `PUT /items` on an
> ordinary conta costs one task PER VARIATION here — `GET …/stock` + `PUT …/stock`,
> plus a one-time `GET /items` per variation until its id is stamped on the
> member link. A 20-variation listing is 20 tasks.
>
> ⚠️ **ML silently reverts a sibling write, so those tasks run one at a time.**
> Measured in production on 2026-12-16: a `seller_warehouse` write that lands
> while ML is still processing an earlier write to a sibling variation of the
> SAME listing (~1.2–2.1 s) is overwritten with the old value later — both PUTs
> answer 200. 25 serial writes ~0.4 s apart to one listing lost 13. ML's
> multi-origin references document none of this and offer no multi-UP write.
> So the send handler (a) skips a write when ML already holds the quantity, (b)
> after a real write waits `MERCADO_LIVRE_STOCK_VERIFY_DELAY_MS` (runtime, default
> 3000), reads the stock back and re-sends a reverted DECREASE at most twice before
> handing the task to the queue's backoff — an INCREASE that reads back at the old
> value may be a sale during the wait, so it is never re-sent in-process: the
> queue's retry tries it again after re-reading the ERP quantity — and (c) relies
> on the queue running
> ONE task at a time (`MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES`, default **1**)
> so the wait in (b) spaces every write out. Each real write therefore costs
> ~3.5 s of queue time; a no-op ~0.5 s. Do not raise the concurrency on a
> multiorigin conta: (b) is the backstop, not the prevention.

1. **The deployed functions' runtime env** — everything the sweeps and the send
   handler read while running: the master flag, `..._INCREMENTAL_WINDOW_MIN`,
   `..._WINDOW_OVERLAP_SEC`, `..._CURSOR_MAX_LOOKBACK_H`, `..._DAILY_WINDOW_H`,
   `..._ATIVIDADE_LOOKBACK_D`, `..._LIMIAR`, `..._MAX`, `..._KIT_INCLUI_PROPRIO`,
   `..._ANCHOR_PAGE_LIMIT`, `..._MAX_TASKS_PER_SWEEP`, `..._RATE_PAUSE_MIN`,
   `..._MAX_PAUSE_REENQUEUES`, `..._VERIFY_DELAY_MS`.
2. **The DEPLOYING shell's env** — `MERCADO_LIVRE_STOCK_DISPATCHES_PER_SECOND`
   and `MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES` only. They feed
   `onTaskDispatched.rateLimits` (`src/sendStock.ts`), which Firebase evaluates
   at **deploy** time — during firebase-tools' local trigger analysis, in the
   deployer's process — and bakes into the queue config. Export them in the
   shell you run `firebase deploy` from, or you get the code defaults
   (concurrency **1**, 2 per second — see the multiorigin note above for why
   concurrency is 1). Changing them later needs a redeploy.
3. The repo-root `.env.example` (Mercado Livre section) — **Next local dev
   only.** It documents the same names for the App Hosting backend (which loads
   the repo-root `.env.local`), and that env does **not** reach this separate
   functions codebase — the same caveat the mass-import secrets carry above.
   (One root template set — `.env.example` for config, `.env.secrets.example` for
   credentials — is the repo convention; #730.)

### The monthly reconciliation

`sweepMercadoLivreStockReconciliacao` runs **03:00 America/Sao_Paulo on the 1st**
behind its **own** flag (`MERCADO_LIVRE_STOCK_RECONCILIACAO_ENABLED=1`) on top of
the master one. Two gates, because it walks the entire linked catalogue.

**Why it exists.** Neither the incremental nor the daily tier can see a listing
whose ERP stock has not moved inside its window — drift on ML's side (a manual
quantity edit, a dropped PUT, a task lost past `maxPauseReenqueues`) is invisible
to both. Nor do they see a kit whose **component** moved without the kit itself
selling, which is a deliberate cost decision (ADR 0014): ~2000 kits share one
blank shirt and one print, so propagating every component movement is
unaffordable. This pass is the corrector for both.

**What keeps it affordable.** It force-alls the _query_ (`changedSinceMs: -1`, so
even families with no estoque doc survive) but still **skips listings whose
published number did not change since the last completed full pass** — the ledger
sum over `lastReconciliacaoAtUs → now`. On a catalogue that is mostly seasonal,
that is most of it.

**Turning it on.** Only after the normal sweeps run cleanly. Watch the first run's
`enqueued` against the linked-listing count; it drains across several ticks via
`maxTasksPerSweep()` + `continuacao` rather than in one. Turn it off **alone** if
it costs more ML quota than the drift it heals is worth — the other two tiers are
unaffected.

**A missed tick.** The pass has ONE cron tick a month, and the 02:00 daily pass may
still be draining at 03:00: a stored `continuacao` always goes first, so the tick
finishes the daily pass instead. The next incremental tick with nothing left to
resume then starts the monthly pass, for up to 24 h after the slot; the same happens
when the 03:00 tick fails. The log line is `o passe mensal não rodou no horário dele`.

⚠️ **While the pass drains, ordinary stock changes wait.** Each 15-minute tick only
continues it, `maxTasksPerSweep()` tasks at a time, and the incremental window
restarts afterwards from its cursor, at most `cursorMaxLookbackHours()` back. So size
the two together: a full re-send that needs longer than the look-back drops the
oldest changes from the incremental tier.

⚠️ A conta's **first** reconciliation has no baseline (`lastReconciliacaoAtUs` is
null), so it force-sends that conta's whole catalogue once and reads no ledger at
all. Expect exactly one expensive run per conta, then the cheap steady state.

### The monthly link audit

`sweepMercadoLivreAnunciosNaoEnumerados` runs **02:30 America/Sao_Paulo on the 1st**
(`'30 2 1 * *'`) behind the master flag **alone**. It is Firestore-only — no ML call,
no ML secret bound, no task enqueued — and it is **not a stock tier**: it sends
nothing. Core: `lib/marketplace/estoque/auditoriaNaoEnumerados.ts` (#1200).

**Why it exists.** Every stock tier — and the price job — enumerates produtos through
the same two anchor terms (`fetchStockFamilies` S1): `paiId == null`, AND
`integracoesComProduto` containing the conta. A produto with a live anúncio that falls
outside them is never enumerated and leaves no skip row, so a `completed` sweep does
not mean every live listing was looked at:

- **class 2** — the produto's `integracoesComProduto` lost the conta (a lost trigger
  event; the cutover import fires no triggers at all). Its stock silently stops
  reaching ML. The audit **heals** it with `adicionarContaSeViva`: a transaction that
  re-reads the produto's parent links and re-adds the conta only while a live one for
  it survives (tier 1 — a stale add landing after the listing closed would be a
  false positive nothing ever revisits). Healed produtos are logged, never avisos.
- **everything else** — a live link on a variation child (`paiId` set), a `paiId` that
  is neither null nor an id, a link whose produto is gone — needs a human, and raises
  ONE `anuncioForaDaSincronizacao` aviso per produto in the bell (`atencao`; routed to
  the produto page, or to the conta's channel page when the produto no longer exists).

S1 is unchanged by it: the two-term shape is the measured economical one (#431/#890),
and the audit walks once a month against S1's ~96 ticks a day.

**Why 02:30, and why the reconciliação flag does not gate it.** A heal only pays off
once a sweep enumerates the family again, so the audit runs just before the 03:00
force-all: its own budget is 400 s (`AUDITORIA_ORCAMENTO_MS`) inside a 540 s timeout,
so even a killed run is over by 02:39. It is its own function rather than a phase of
the reconciliation, so it can never delay or block that pass. It runs whenever
`MERCADO_LIVRE_STOCK_SYNC_ENABLED=1`, even with `MERCADO_LIVRE_STOCK_RECONCILIACAO_ENABLED`
off: that flag is an ML-quota valve, and this spends no ML quota. It writes nothing to
`estoqueMercadoLivreSync` (whose strict schema throws on an unknown key and would kill
the whole tick), so it shares no state with the incremental tick that also fires at
02:30.

**What the 03:00 pass re-sends — the precise semantics.** The audit relies on the full
pass to send a healed family and force-sends nothing itself. ⚠️ That pass is a
force-all for ENUMERATION only: `deveEnviarFamiliaCore` still skips a family whose
quantity reconstructed at `lastReconciliacaoAtUs` (the previous completed full pass)
equals today's. So a healed family is re-sent exactly when its ERP stock had a **net**
movement since that baseline. That is the steady-state case: the audit runs before
every full pass, so a family that went invisible after the previous one has all of its
invisible movement after the baseline. What it does **not** cover — documented,
deliberately not fixed:

- a month whose full pass does not run: the reconciliação flag is off, or nothing
  could start it in the 24 h after its slot (see "A missed tick" above);
- drift older than one cycle — the family was already invisible at the previous
  baseline, so the movement before it is outside the sum;
- movement that nets to zero since the baseline while ML still holds an intermediate
  value the incremental tier sent before the family went invisible.

All three converge on the family's next ERP movement — healed, it is back in S1, so
the incremental tier sees it — or on a manual push from the produtos table; the log
names the healed anchors (below). A conta's FIRST full pass, at the cutover, has no
baseline and force-sends every listing regardless.

**Precondition — the index must be READY wherever the master flag is on.** The walk is
a collection-group query on `contaOuterRef`, ONE stored ref form at a time (`==`, the
first form drained before the second opens), ordered by `__name__`, and it rides the
COLLECTION_GROUP index `produtoMercadoLivre(contaOuterRef ASC, __name__ ASC)`. On Enterprise a missing index
does not fail the query: it full-scans the collection group and bills the bytes, per
conta, every month. It needs no new deploy — #1191 declared it (commit `de225899e`,
merged 2026-08-20) in the same commit as the anchor composite
`produtos(paiId, integracoesComProduto, __name__)`, so an index deploy from any later
tree carries both. The price job's reconciliation phase rides the same index with the
same one-form `==` walk (#1862). Verify READY rather than assume it:

```bash
gcloud firestore indexes composite list --project <project-id> --database default
# the produtoMercadoLivre row with scope COLLECTION_GROUP on contaOuterRef, __name__
# must read READY
```

**The price job has an index of its own to check** (2026-12-30):
`produtos(paiId ASC, integracoesComProduto CONTAINS, __name__ ASC)`, the `CONTAINS` twin of the
anchor composite above. The job plans in closed id ranges (`marcosDoPlano` on the job document),
and it runs correctly without the index — but then the boundaries read scans the index entry of
every root produto, and each plan page should fetch the document of every root produto inside its
id range, of any channel (inferred from the plan measured for a cursor-only page on that index
set, not measured itself), where with the index it fetches only its own 25. The same list command
shows it; `ML staging Enterprise queries` fails on staging when it is not READY there
(`precoPlan.staging.test.ts`).

On STAGING that check is automated: `ML staging Enterprise queries` (ci-mercado-livre.yml,
`test:staging`) explains the SDK's pipeline translation (`createFrom`) of the walk's own
query, minus its projection — the first and the last page of EACH ref form — on every
in-scope PR, and fails — "the CG index is not READY on this project" — when no access node
rides that index. It also fails when the plan does not PROVE the walk stays inside one conta,
seeks its cursor and reads only its page: either by its range lines (a closed
`contaOuterRef` value range and a key lower bound on every node on the index) and no sort,
or else by read counters under a ceiling the suite's seeded neighbours — one conta just
below the walked one included — provably exceed. A `contaOuterRef` push-down over an
unbounded range (a bare `ranges: /`) is the shape of a walk of every conta, so it never
passes on its shape alone. It proves READINESS on staging only; the production project
still needs the `gcloud` check above in its own window.

⚠️ That plan is a PROXY (Enterprise refuses classic explain). On 2026-10-08 it showed two
findings, and the audit's two queries were reshaped for them: the walk's old `in` over both
ref forms was sorted by a `MajorSort` (every page read the conta's whole remainder before
its limit — one `==` per ref form reads exactly the page), and the avisos KEY RANGE the
audit then read scanned the whole `avisos` collection (no avisos index leads with
`__key__`). Both shapes now pass on staging (2026-10-09). The classic queries themselves are
confirmed in Query Insights after the first real audit run — the `produtoMercadoLivre`
collection-group row and the `avisos` row (or their `billable_read_units`).

The re-read before a resolve rides the declared COLLECTION-scope
`produtoMercadoLivre(contaOuterRef)`. The avisos come from ONE read per run of every OPEN
aviso — `resolvidoEm == null`, the bell's own predicate, no `orderBy`, capped at 5 000
(`AVISOS_ABERTOS_MAX`) — which rides the declared single-field `avisos(resolvidoEm ASC)`
entry as the closed `[null]` point (READY on staging; the suite asserts the scan reads
exactly the rows it returns). The audit keeps its own rows in memory — stored `tipo` and
`canal`, and an id of exactly `<tipo>:<conta>:<produto>`, the conta segment compared whole.

**Caps and truncation.** Per conta the walk reads pages of 500 links
(`AUDITORIA_PAGE_LIMIT`), at most 200 pages (`AUDITORIA_MAX_PAGINAS_POR_CONTA`, 100 000
links). The run's 400 s are handed out as a FAIR SHARE — what is left, split over the
contas still to go — and the starting conta shifts by one each calendar month
(America/Sao_Paulo), so the contas left at the end of the budget change from month to
month. The two ref forms share the conta's page cap and budget share, and a cut in
EITHER leaves the walk incomplete. A walk stops short (`truncada`) on the page cap
(`paginas`), its share of the budget (`orcamento`) or a cursor that stopped advancing
(`cursor-parado`). Then:

- a truncated walk still heals and raises what it saw, but **resolves nothing** —
  there "not found" means "not reached" — and warns
  `auditoria TRUNCADA (…) — nenhum aviso resolvido nesta conta`;
- an open-avisos listing past its 5 000-row cap is PARTIAL: every conta reaching its
  aviso phase lands `truncada: 'listagem-de-avisos'`, and the run resolves NOTHING —
  neither per conta nor `conta-inativa` — and warns
  `mais de 5000 avisos abertos — listagem TRUNCADA …`. Heals and aviso writes still go
  out (a write over an open row the listing missed is a refresh, never a duplicate);
- a conta reached with no budget left is not walked at all: it lands in
  `naoAuditadas`, with a warn, and nothing of it is healed, raised or resolved that
  month;
- on a COMPLETE walk, each open row the walk did not see is re-read (that produto's own
  links on the conta, then the produto) and resolved as `nao-encontrado-na-auditoria`
  only if it no longer needs a human; open rows of a conta that is no longer an active
  ML integração resolve as `conta-inativa`;
- NEW avisos are capped at 20 per conta per run (`MAX_AVISOS_NOVOS_POR_CONTA`), in
  produtoId order, and re-opening a resolved row counts as new; the overflow is counted
  in `suprimidos` and sampled. Open rows are never capped, and are rewritten only when
  their params changed;
- heals, aviso writes and resolves run against the run's overall budget, and running
  out there also sets `truncada: 'orcamento'`; a heal never attempted is counted in
  `curasPendentes`. ⚠️ So a truncated conta is not always one that resolved nothing:
  out of budget INSIDE the resolve loop, the rows already resolved stay resolved
  (`resolvidos`) and the rest wait for next month's walk;
- a gRPC-coded Firestore failure is contained to its conta (`errorCount`), and one in
  the closing inactive-conta pass is contained to that pass (`errorInativas`, with the
  rows it had already closed still in `inativasResolvidas`) — so the summary line
  below is always written; anything else fails the run.

**What to read.** One `logger.info` per conta as it finishes —
`[mercado-livre] auditoria de anúncios não enumerados: conta concluída`, carrying that
conta's whole result, so a timeout kill keeps every finished conta's evidence — then
ONE summary line whose message is exactly
`[mercado-livre] auditoria de anúncios não enumerados`. Its fields:

- `contas`, `completas`, `truncadas`, `naoAuditadas` — coverage. Anything short of
  `completas` equal to `contas` with an empty `naoAuditadas` means some rows could not
  be resolved this month;
- `paginas`, `linksLidos` (every link read, closed history included — the cost
  driver), `produtosLidos` (the masked produto key reads; a produto on two pages — of one
  ref form, or one in each — counts twice), `inspecionados` (live links) — what the #948
  step attributes to the audit
  separately from the sweeps;
- `porSituacao` — produtos per final `NAO_ENUMERADO_*` code, class 2 included;
- `curados`, `curasSemEfeito`, `curasPendentes`, `amostraCurados` (up to 20,
  `<conta>/<produto>`) — the healed anchors a manual push would target;
- `avisos` (`criado`, `repetido`, `reaberto`, `ignorado`), `inalterados`, `suprimidos`,
  `amostraSuprimidos`, `resolvidos`, `mantidos`, `inativasResolvidas`;
- `errorCount`, `duracaoMs`.

Cost per month ≈ the sum over contas of `linksLidos` projected link reads (each page a
one-form `==` stream that reads exactly its page) + `produtosLidos` masked key reads + a
few operations per heal, aviso and resolve — plus ONE read of every open aviso in the
project, of every tipo (the bell's whole population, projected to three fields), however
many contas there are — with zero ML calls. Whether Enterprise bills the projected or the
full link bytes is still to be measured. With the flag off the run logs
`…: desabilitada (MERCADO_LIVRE_STOCK_SYNC_ENABLED != '1') — no-op` and reads nothing.

**Deploy order.** `apps/web` first — an older bell does not know the
`anuncioForaDaSincronizacao` tipo — then this codebase (it creates the Scheduler job
and ships the shared walk to the price sync), then the ML App Hosting backend (only
the manual push's reworded `conta-fora-do-produto` message). No new env var, no rules
change, no index deploy.

### Setting (1) — runtime env via `.env.deploy`

firebase-tools' documented lane for gen2 runtime env vars is a `.env` /
`.env.<project-id>` file in the functions **source** directory. Here that
directory is the generated `.deploy/mercado-livre-functions`, and
`scripts/prepare-deploy.mjs` opens with
`rmSync(deployDir, { recursive: true, force: true })` — it **wipes and
regenerates the whole folder** as the `predeploy` hook, i.e. after you would have
dropped a file in it and before firebase reads the source. So a hand-placed `.env`
**there** still does not survive, and there is no `--no-predeploy` escape hatch.

Instead, put it in the **package** directory and let the hook carry it across the
wipe. Create `apps/mercado-livre/functions/.env.deploy` (gitignored):

```bash
MERCADO_LIVRE_STOCK_SYNC_ENABLED=1
MERCADO_LIVRE_STOCK_INCREMENTAL_WINDOW_MIN=15
MERCADO_LIVRE_ORDER_BACKFILL_ENABLED=1
# The missed_feeds backstop (#812). Enable it in the deploy that PRECEDES the
# callback-URL flip, not after — see the note below and the cutover section.
MERCADO_LIVRE_MISSED_FEEDS_ENABLED=1
# Item sites queried separately; blank/unset also defaults to MLB.
MERCADO_LIVRE_MISSED_FEEDS_SITE_IDS=MLB
# The high-stock skip on the incremental tier (ADR 0014). Default 100.
MERCADO_LIVRE_STOCK_LIMIAR_ALTO=100
# ESCAPE HATCH (#1087) — leave it COMMENTED OUT: the default (absent) is the
# CORRECTED behaviour, in which a virtual kit's stock IS sent, at its
# component-min, matching what publish has always sent. Uncomment only to revert
# a misbehaving live sweep to the pre-#1087 refusal. ⚠️ It also restores that
# rung's family-wide blast radius — one virtual anchor silences every listing
# and variation child of its família — and the manual push reads the same var
# from `apphosting.yaml` / the console, so flip BOTH or the two surfaces
# disagree about the same produto.
# MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED=1
# How old a `payments` notification may be and still BOOTSTRAP a pedido (#1087).
# Default 72h — ML holds a boleto up to ~3 business days and a pending boleto is
# a real sale, while the hot sweep re-drives hour-old payloads and `missed_feeds`
# replays up to 48h, neither of which may reserve stock for a long-closed order.
# ⚠️ It belongs HERE, not in `apphosting.yaml`: the guard runs inside
# `processNotificationPayload`, reached only from `processMercadoLivreNotification`
# and the reprocess sweeps — both in THIS codebase. The App Hosting backend hosts
# the receiver, which acks and enqueues without ever touching that path, so a value
# set there would be read by nothing and fail silently.
MERCADO_LIVRE_PEDIDO_BOOTSTRAP_MAX_AGE_H=72
# The WEEKLY stuck-pedido sweep (#1087 follow-up). ⚠️ It ENDS SALES: it moves a
# pedido ML still reports as unpaid to `pagamentoNaoRealizado`, releasing its
# stock reservation. Enable the DRY RUN first, read a few weeks of the per-verdict
# counters in the tick log, and only then drop the dry-run line.
MERCADO_LIVRE_PEDIDO_TRAVADO_SWEEP_ENABLED=1
MERCADO_LIVRE_PEDIDO_TRAVADO_DRY_RUN=1
# Horizon in days (default 7). Effective age is 7-14 given the weekly cadence.
MERCADO_LIVRE_PEDIDO_TRAVADO_MAX_IDADE_D=7
# The MONTHLY reconciliation — see "The monthly reconciliation" below. Leave it
# COMMENTED OUT until the normal sweeps have run cleanly for a while: this
# snippet is meant to be copy-pasted, so the safe state has to be the one
# written down.
# MERCADO_LIVRE_STOCK_RECONCILIACAO_ENABLED=1
```

⚠️ The scheduled function is deployed either way — the flag only decides whether
a firing does any work. Uncommenting it is therefore a redeploy, not a code
change, and turning it back off is the same one-line edit.

`prepare-deploy.mjs` copies it into the artifact **as `.env`** after the wipe, and
firebase-tools applies it at deploy. It survives redeploys — no
`gcloud run services update` to re-apply, and no Secret Manager entry for a
non-secret tunable.

**Per-project targeting.** `.env.deploy` applies to whatever project you deploy to,
so a staging file deployed to produção takes its values with it — and this flag is
the one that must flip only at the coordinated cutover. For values that belong to
ONE project, name the file `.env.deploy.<project-id>`: it lands as
`.env.<project-id>`, which firebase-tools applies only for that `--project`. Both
can coexist; firebase-tools layers the project-specific file over `.env`.

⚠️ **The four deploy-time-only tuning knobs**
(`MERCADO_LIVRE_STOCK_DISPATCHES_PER_SECOND` / `MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES`
for stock sync, and `MERCADO_LIVRE_PRECO_DISPATCHES_PER_SECOND` /
`MERCADO_LIVRE_PRECO_CONCURRENT_DISPATCHES` for price sync) are read at **deploy**
time by the `onTaskDispatched.rateLimits` option (see `src/sendStock.ts` +
`src/processPriceSync.ts`) and baked into the queue config. They do **not** belong
in `.env.deploy` — that file becomes the function's RUNTIME env, which is read too
late. Export them in the shell you run `firebase deploy` from:

```bash
export MERCADO_LIVRE_STOCK_DISPATCHES_PER_SECOND=2
export MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES=1   # 1 on a multiorigin conta — see above
firebase deploy --only functions:mercado-livre \
  --config firebase.mercado-livre.deploy.json \
  --project <project-id>
```

**The hook also adds one line of its own: `NODE_OPTIONS=--max-semi-space-size=4`.**
It keeps V8's space for short-lived objects at 8 MiB. V8's own default can grow to
64 MiB, a quarter of these functions' 256 MiB, and the price job ran out of memory
on 2026-12-29 (measurements in `tools/deploy-env/runtime-node-options.mjs`). To use
other Node options, set `NODE_OPTIONS` in `.env.deploy`: the hook then adds nothing,
so repeat the cap in your own value.

⚠️ **Without an env file for the target project, the hook does not add that line.**
firebase-tools keeps the variables already live on a function only when the deploy has
no dotenv file for that project. A file created just for this line would drop all of
them, `MERCADO_LIVRE_STOCK_SYNC_ENABLED` included, with no error. The same applies to
a file you add yourself: list every variable the functions need, not only the new one.

⚠️ The allowlist is anchored and shared by all five `prepare-deploy.mjs` scripts
(`tools/deploy-env/env-files.mjs`). Exactly two source names are copied —
`.env.deploy` and `.env.deploy.<project-id>`. A `.env.secrets*` **fails the hook**,
and so does a bare `.env` (with a rename instruction): everything that reaches the
artifact is uploaded to the project's `gcf-sources-*` bucket and baked in plaintext
into the Cloud Run revision, so real secrets stay in Secret Manager
(`firebase functions:secrets:set` + the `secrets: [...]` option, as the mass-import
section already does).

`MERCADO_LIVRE_ORDER_BACKFILL_ENABLED` (Step 9's order-backfill sweep, `#360`) rides
**exactly the same mechanism** — put it in `.env.deploy` alongside the stock flag.
It ships OFF and only the literal `1` enables it; while off `importMercadoLivreOrders`
ticks, logs one info line and reads nothing. It is named in the repo-root `.env.example`
(Mercado Livre section) too, so an operator finds it from either file.

⚠️ **Why it is still off, deliberately (#812 asked).** The order backfill pages
`GET /orders/search` per conta and synthesises `orders_v2` notifications, so
turning it on starts writing pedidos from live ML data. That belongs in the
**callback-URL cutover window** (see the section at the end of this file), for the
same reason the stock flag does: until that switch the legacy backend owns order
ingestion, and starting a second, parallel ingestion of the same ML orders would
produce pedidos the cutover import then has to reconcile against. It
is not a code decision and no agent may make it — flipping it is an ops action in
a coordinated window (root `CLAUDE.md`, Critical rule 8).

`MERCADO_LIVRE_MISSED_FEEDS_ENABLED` (the `missed_feeds` backstop, `#812`) rides the
same mechanism again. It ships OFF; while off `sweepMercadoLivreMissedFeeds` ticks
at 05:00, logs one info line and reads nothing.

Unlike the two flags above it is **not** a double-write hazard — the sweep only
reads from ML and enqueues onto a queue that is already live.

⚠️ **Corrected ordering (2026-08-21).** This used to say it "can be enabled as
soon as the webhook callback points at this backend", and that before then it
would be "pointless … `missed_feeds` for our application is empty". Both framings
push the flip to AFTER the URL switch, and the cutover section below explains why
that is the one moment it must already be on: once this backend is the registered
target, the backstop is the only thing that recovers a delivery it fails to ack.

Two reasons the "after" reading is worse than merely late:

- ⚠️ **Turning it on is a REDEPLOY** (see the note above — the flag is deploy-time
  env). Enabling it after the flip means redeploying the functions codebase while
  ML is already delivering here, during the exact interval the backstop exists to
  cover.
- ⚠️ **"The feed is empty before the flip" is not established.** The production ML
  application is SHARED with the legacy Flutter connect screen
  (`apps/mercado-livre/CLAUDE.md`), and `missed_feeds` is per-application — so the
  feed may well carry entries ML failed to deliver to the LEGACY callback. That
  makes an early enable arguably harmful for the same reason
  `MERCADO_LIVRE_ORDER_BACKFILL_ENABLED` is: a second, parallel ingestion of
  orders the cutover import then has to reconcile against. **Not verified either
  way — do not enable it earlier than the deploy immediately before the flip.**

So: **enable it in the functions deploy that precedes the URL switch.** That is
the only position which is neither a mid-window redeploy nor an early ingestion.

### Missed-feed access and verification (#1292)

The feed belongs to the application. The sweep discovers active integrations in
stable ID order and uses the first token accepted by a site-qualified items read.
It reuses that first page, then reads each application stream only once. No owner
integration ID is configured. The app owner must be connected through the existing
OAuth flow; disconnecting that account can disable recovery if no other accepted
credential exists. A seller rejected by this endpoint keeps its seller credential.

Items are queried for every configured `MERCADO_LIVRE_MISSED_FEEDS_SITE_IDS`
(default `MLB`). The unfiltered feed is also drained; only an explicit
missing-site HTTP 400 changes it to separate non-ignored known-topic queries.
Unrelated 400s, rate limits and outages fail coverage rather than triggering a
fallback or being reported as an absent account.

Before acceptance, run the diagnostic with explicitly exported runtime credentials
and a staging project (no environment file is loaded by the command):

```bash
pnpm --filter @delfrance/mercado-livre-app probe:missed-feeds --project <staging-project>
```

`FIREBASE_PROJECT_ID` must already equal `--project`. The command compares
unfiltered, items without site, and items with site, reporting statuses, response
shapes and topic counts only. It does not enqueue, modify callback configuration
or print tokens/raw bodies. Resolving a credential can refresh and persist its
rotating token. Empty pages cannot establish whether unfiltered results contain
items. Attach observed results to #1292; unit tests are not live evidence.

On enabled runs, inspect `complete`, `selectedIntegracaoId`, `streams`,
`errors`, `topicosPulados`, and `httpCodes`. Health lives at
`missedFeedsMercadoLivre/app-<appId>`; old per-integration rows are historical
only. `lastSweepAtUs` marks the latest attempt, and `lastSuccessAtUs` advances
only when every required stream reaches an empty page. Page caps, the 480-second
collection budget, missing access and stream failures produce an ERROR summary
and a failed scheduled invocation. A slower older run cannot replace newer health.

Deploy the corrected functions and site configuration as human-operated cutover
work before the callback switch, following #1208 phase ordering. Agents do not
perform that deployment or enable the flag. Any additional cutover tracking issue
requires human approval before creation. No business-data backfill is required.

### ⚠️ The flag ships OFF — flip it only at the coordinated cutover

`MERCADO_LIVRE_STOCK_SYNC_ENABLED` is unset in every environment. The sweeps, the
send handler and the monthly link audit deploy, tick and do nothing while it is
off, which is the intended steady state until the cutover. Flip it to `1` **only in the same
window the legacy Flutter stock sender — the `estoque-ml-periodic` Cloud Run
service, see the cutover table below — is disabled** — because the two would
write `available_quantity` for the same listings at once.

⚠️ **This one really is an overlap, unlike the notification cutover below.**
There, ML delivers to a single registered callback URL, so the two receivers can
never both be receiving and the risk is a GAP. Nothing constrains the two stock
senders that way: both hold live credentials for the same seller and both push to
ML on their own schedule, so leaving the legacy one enabled genuinely
double-sends. Do not copy the ordering rule from that section to this one.

**Order of operations:**

1. The new Firestore indexes deployed and verified (`scripts/check-stock-indexes.mjs`)
   — **and** the COLLECTION_GROUP `produtoMercadoLivre(contaOuterRef ASC, __name__ ASC)`
   READY, because this flag also runs the monthly link audit, which walks it (see
   "The monthly link audit" above).
2. **#933 — the `historicoEstoque` v1 → v2 reshape — has run in THIS project.**
   Its issue states the gate outright: the flag "should not be turned on until
   this has run in production", because the send policy reconstructs `anterior`
   from `sum(movimento)` and un-migrated rows read as _unknown_, so the sweep
   fails open and re-sends the **whole catalogue** instead of only what changed.
3. **The depósito source verified — `pnpm --filter @delfrance/mercado-livre-app
check:deposito-source -- --project <id> --delta` — with zero defects.** See
   the next subsection; it exits non-zero on the two states that must not reach
   the flip.
4. Functions deployed with the flag OFF.
5. Legacy Flutter stock sender disabled.
6. Flag flipped to `1`.
7. Watch the first incremental tick. Expect a one-time correction burst, for
   **two** independent reasons: the anchor's own estoque is now a first-class
   change trigger (the legacy query excluded it), and the depósito source
   changed (below).

⚠️ Steps 2 and 3 compound. Until #933 has run, the first flipped tick force-sends
the entire catalogue — which is the worst possible moment to discover a conta
pointing at the wrong depósito, because the blast radius is every listing rather
than only what moved.

#### The stock source is now PER CONTA, not one hardcoded depósito (#802)

The legacy periodic sender read stock from a **single hardcoded depósito**
(`ME7jOOTexx3OYLPgMtTR`) for every conta — and, since `changed-estoque-bigquery`
fanned one result set out to five channel queues, for every _channel_ too: Mercado
Livre, Loja Integrada, Magalu, Shopee and Amazon all published quantities from
that one warehouse regardless of their own configuration. (The legacy **manual**
push already used the conta's own depósito, so the two legacy paths disagreed
with each other.)

This port reads `integracao.depositoOuterRef` **per conta**, everywhere: the
sweep enumeration, the send handler, the manual `/enviar-estoque` push and the
pedido stock write-back each resolve it independently, and each **refuses** a
conta that has none rather than falling back to anything (the first three skip
and record; the manual push returns `ML_CONTA_SEM_DEPOSITO`, since a human is
waiting for the answer). **Decision (2026-08-11): per-conta is correct and the
hardcoded id was the bug.** There is deliberately no compatibility mode and no
default depósito anywhere in the repo.

⚠️ **The consequence is not rollback-recoverable.** Every conta whose depósito is
not `ME7jOOTexx3OYLPgMtTR` publishes different quantities the moment the flag
flips, and ML keeps them — turning the flag back off does not restore the old
numbers. Run step 3 above and settle each finding _before_ the flip:

- **`SEM DEPÓSITO`** — the sweep skips the conta entirely, so its listings are
  never updated at all. Configure the depósito in Canais de venda.
- **`DEPÓSITO INEXISTENTE`** — the ref resolves to an id but no such document
  exists (a typo, a deleted depósito, a ref naming another collection). This is
  the dangerous one: the estoque filter matches nothing, so the sweep publishes
  **quantity 0 across the whole conta**, taking its listings out of sale.
- **`DIFERE DO LEGADO`** — the expected state for any conta the decision applies
  to. Not a defect; use `--delta` to size the change and tell whoever watches
  the ML account what to expect.

The same correction is waiting for every other channel when it is ported, since
the legacy sender was cross-channel.

## ⚠️ Callback-URL cutover — coordinate with the legacy Flutter functions

The Step-6 pipeline processes notifications through a **Cloud Tasks queue** and
persists to the **top-level** `notificacoesMercadoLivre` collection **only on
failure** (retry-exhaustion / no-account / unknown topic). The legacy stack keeps
a collection of the same name with the same failures-only habit — but it is a
different collection, in a different project's Firestore.

⚠️ **Correction (2026-08-21).** This section used to open "the still-running
Flutter app watches that same collection" and name two overlap hazards: that a
failure doc this backend writes fires the legacy created/updated trigger, and
that the legacy sweep rescans the same collection. **Both are void — there is no
dual run (root `CLAUDE.md` rule 8).** `notifications-ml-rt`'s two Eventarc
triggers are created in the LEGACY project against its `database='(default)'`
(`.old/docker-repos-local:59-60`), and `manageNotificationsMercadoLivre` queries
that project's Firestore; a document this backend writes reaches neither, because
there is no cross-project Firestore trigger and no cross-project query. Same
collection NAME, different database. (The new project's is literally named
`default`, not `(default)`, so even a same-project fantasy fails the filter.)

**The step survives, because the shared resource is Mercado Livre, not
Firestore.** Both stacks hold live credentials for the same seller accounts under
the same registered ML application, so every legacy service still running keeps
acting on the seller's real account.

⚠️ **The sharpest instance is the credential itself.** ML's `refresh_token` is
single-use and rotating, and the migrated `tokenDuravel` carries the LEGACY
lineage — so after the import both stacks can hold the **same** refresh token for
one seller, and whichever refreshes first leaves the other at `invalid_grant`.
Keeping `mercadoLivreToken` deployed (below) is exactly what keeps the legacy
side able to do that, so read these two sections together.

**So: point the seller's ML notifications callback URL at this backend's
`/api/webhooks/mercado-livre` FIRST, then disable the legacy Flutter notification
functions — in that order, inside one window.**

⚠️ **The order is load-bearing, and the real risk is the OPPOSITE of the one this
section used to name.** ML delivers to ONE callback URL, so the two receivers are
never both _receiving_; there is no overlap to prevent — there is a **gap** to
avoid. Disable first and the registered URL still points at the legacy receiver,
whose entire body is "enqueue a Cloud Task, `return Response.ok('OK')`"
(`distribuidorDeNotificacoes`, `.old/…/mercado_livre/lib/functions.dart:17-48`)
— it **acks 200 before anything processes it**. Everything delivered in that
interval is acked and dropped, and `missed_feeds` cannot recover it: ML files an
entry only when it could **not** get a 200 (see "Durability" above, and
`lib/marketplace/missedFeedsSweep.ts`). Taking the receiver down instead is worse,
not better — ML **disables a topic after ~1h of non-200**, and the application is
shared with the legacy connect screen, so the topic would go dark for this
backend too.

Have `MERCADO_LIVRE_MISSED_FEEDS_ENABLED=1` live **before** the switch, not after
— it ships OFF, and it is the only thing that recovers a delivery this backend
fails to ack once it _is_ the registered target. ⚠️ Specifically: enable it in the
functions deploy that **precedes** the flip. Flipping it afterwards is a redeploy
(the flag is deploy-time env) in the middle of the window it exists to cover; the
"Runtime env" section carries the full reasoning, and the one thing that is NOT
established about enabling it any earlier. After the flip, confirm a live delivery
in this backend's receiver logs before decommissioning anything.

Same discipline as the estoque functions. The URL flip itself is #1208 Phase 3 /
**#905**; what happens on the ML side of it is this section.

### What you actually disable

The legacy ML backend is a set of **Cloud Run services** (deployed via
`functions_framework` from `.old/packages/canais_de_venda/mercado_livre`; deploy
commands in `.old/docker-repos-local`). The Dart `@CloudFunction` entrypoints and
their handler functions are what you read in the source — they are **not** what
you find in the console. Disable the SERVICE (or delete its Eventarc trigger);
the handler names are listed only so you can match the two:

| Cloud Run service (what you disable) | Eventarc trigger                                                                                                       | Dart handler                        | Replaced here by                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| `notifications-ml-rt`                | `notifications-ml-rt--created-trigger`, `notifications-ml-rt--updated-trigger` (on `notificacoesMercadoLivre/{notif}`) | `notificationMercadoLivreRealTime`  | `processMercadoLivreNotification`                  |
| `notifications-ml-periodic`          | — (Cloud Scheduler)                                                                                                    | `manageNotificationsMercadoLivre`   | `reprocessMercadoLivreNotifications`               |
| `notifications-ml-2`                 | —                                                                                                                      | `notificationMercadoLivreRealTime2` | `processMercadoLivreNotification`                  |
| `estoque-ml-periodic`                | — (Cloud Scheduler)                                                                                                    | —                                   | `sweepMercadoLivreStock` + `sendMercadoLivreStock` |
| `nfe-ml`                             | `nfe-ml--updated-trigger` (**us-east1**)                                                                               | `enviarNFePedidoMercadoLivre`       | `onNfeAprovada` + `processMercadoLivreNfeUpload`   |

`nfe-ml` is the one hard cutover with its own sequenced steps and `gcloud` commands
— see "⚠️ HARD CUTOVER" above; do not duplicate that work here. `estoque-ml-periodic`
is the "legacy Flutter stock sender" the stock-flag section refers to.

⚠️ **The table lists PROCESSORS, not the receiver — and the deploy script cannot
tell you which service serves the callback URL.** Disable all five rows and ML's
registered endpoint still answers 200 into a void, which is the gap the section
above warns about. What `.old/docker-repos-local` actually shows:

- The live receiver function is `distribuidorDeNotificacoes`
  (`.old/…/mercado_livre/lib/functions.dart:17-48`) — active in source, and the
  script has **no `gcloud run deploy` line for it at all**.
- `FUNCTION_URL_ID=notifications-ml-recebedor` (lines 65 and 68) is the service
  name `updateGrupoEconomicoMercadoLivre` registers per ML `user_id`, so that
  name is what the routing layer points at.
- But that service's own deploy line (52) is commented out, annotated
  "essa ^ não tem trigger", and its `FUNCTION_TARGET=receberNotificacoes` is
  **itself commented out** in the source (`functions.dart:50`).

⚠️ **Do not infer "not deployed" from "commented out" in that file** — line 58
comments out `notifications-ml-rt`'s deploy while lines 59-60 create Eventarc
triggers naming it as their `--destination-run-service`, so it demonstrably
exists. **Enumerate the ML Cloud Run services in the console on the day** rather
than trusting either the script or this table.

⚠️ **Unresolved, and it decides the shape of the operation: where the flip
actually happens.** `updateGrupoEconomicoMercadoLivre` writes a per-`user_id`
routing map (`grupoEconomico/…/grupoeconomcioprivatedata.mercadoLivreUserIdIntegracaoMap`,
`tasks.dart:2702`) keyed to `FUNCTION_URL_ID`. If ML's registered URL fronts that
map, the flip is a **map edit and can be done per seller**; if the URL is
registered directly in the DevCenter, it is **one switch for every account on the
application**. The forwarder is not in `.old`, so this could not be settled from
the repo. **Settle it before the window.**

### ⚠️ MUST SURVIVE — do not delete `mercadoLivreToken`

The legacy Python callable **`mercadoLivreToken`** is **not** part of the cutover and
must stay deployed until the Flutter app stops refreshing ML tokens. It is the
Flutter app's token-refresh proxy: an auth-gated callable that injects the ML client
secret server-side and forwards to the ML/MP auth hosts.

- Source: `.old/functions_python/main.py` (the `@https_fn.on_call` registration) →
  `.old/functions_python/mercadoLivre/tokenClientSecret.py` (the helper).
- Region **us-east1**, secret `client_secret_mercado_livre`.

Deleting it early is a second way to kill the legacy ML integration — the Flutter app
loses its ability to refresh, and every connected account's token dies at expiry.

⚠️ **Keeping it deployed has a cost, and this is the section where you decide to
pay it.** ML's `refresh_token` is **single-use and rotating**
(`packages/integrations/mercado-livre/src/oauth.ts:79-81` — the caller MUST persist
the returned one, and `invalid_grant` means re-consent), and the migrated
`tokenDuravel` carries the LEGACY lineage
(`tokenStore.firestore.test.ts:115-129`). So while this callable is alive, both
stacks can hold the **same** refresh token for one seller, and whichever refreshes
first leaves the other at `invalid_grant`. That is the contention named in
"⚠️ Callback-URL cutover" above — read the two together, because this is the
section an operator opens when deciding what to KEEP, and the cost belongs where
the decision is made.

⚠️ **It is also load-bearing for Mercado Pago.** The sibling callable `mercadoPagoToken`
delegates to the **same** `mercadoLivre/tokenClientSecret.py` helper with
`client_secret_mercado_pago`. Deleting that module — or decommissioning the Python
functions codebase as "the ML legacy" — breaks Mercado Pago's token proxy too.
