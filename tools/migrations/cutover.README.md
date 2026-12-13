# `cutover` — the overnight migration, one resumable command

`pnpm --filter @delfrance/migrations cutover` runs the whole data move and
every migration pass of the cutover (root `CLAUDE.md` rule 8, ADR 0013, #1208)
**unattended and in order**, and survives a crash: run the same command again
and it continues where it stopped.

> ⚠️ **A person runs it — never an agent.** It exports the legacy project and
> rewrites the new one. Root `CLAUDE.md` rule 8.

What it does **not** do: create the project, deploy anything (indexes, rules,
TTL, functions, App Hosting), switch routes, re-register webhooks or freeze the
Flutter app. Those stay human steps, grouped in the [checklists](#checklists)
before and after the night.

The source of truth for the order is [`src/cutover/plano.ts`](src/cutover/plano.ts):
the runbook written as data. Read it top to bottom and you have read the night.

## Commands

All of them take `--config <path>` (the real config lives **outside the repo**).

| Command                                     | What it does                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `--preflight`                               | Checks everything the night needs and changes nothing. Run it the days before, and again just before the night. |
| `--simular`                                 | Prints the ordered plan with estimates and skips, plus the saved state if there is one. Runs nothing.           |
| `--fase noite --confirmo-congelado`         | **The night.** The flag is your statement that operators are frozen.                                            |
| `--status`                                  | Rewrites `RELATORIO.md` from the saved state and prints the next action. Read-only. Safe while the night runs.  |
| `--refazer <passo> [--fase <fase>]`         | Resets one step, typically one that was held. With `--fase` it re-runs that phase right away.                   |
| `--fase manha`                              | Morning, after **you** deploy the functions.                                                                    |
| `--fase depois`                             | After go-live (the legacy price-history converter; purges only when you turn them on).                          |
| `--fase <f> --so <passo>` / `--ate <passo>` | Runs one step, or the phase up to and including a step.                                                         |

```powershell
pnpm --filter @delfrance/migrations cutover --config C:\cutover\cutover.config.json --fase noite --confirmo-congelado
```

## The config

Copy [`cutover.config.example.json`](cutover.config.example.json) to a folder
**outside the repo**, next to the service-account key and the hash file.
Relative paths resolve against the config file's own folder. The config is
validated as a whole, and every problem is listed at once.

| Field                                                   | Meaning                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `novo.projeto` / `novo.conta`                           | The new project, and the gcloud/firebase account that administers it.                                                                                                                                                                                                                                                  |
| `novo.serviceAccount`                                   | Admin key **of the new project**. Preflight refuses a key from another project. Every migration gets it through `FIREBASE_SERVICE_ACCOUNT{,_PATH}`, which overrides `.env.local` (dotenv never overrides a variable that is already set). `GOOGLE_APPLICATION_CREDENTIALS` is removed from the children's environment. |
| `novo.bucketStorage`                                    | `<projeto>.firebasestorage.app`, passed to `arquivo-url-bucket --bucket`.                                                                                                                                                                                                                                              |
| `legado.projeto` / `legado.conta` / `legado.databaseId` | Where the export comes from. The rehearsal exported `(default)`, while ADR 0013 writes `default`, so preflight lists the legacy databases and refuses a wrong id.                                                                                                                                                      |
| `exportacao.bucketExport`                               | Bucket that receives the legacy export.                                                                                                                                                                                                                                                                                |
| `exportacao.bucketImport`                               | Bucket in the new project's region that the import reads from. `null` imports straight from `bucketExport`. The copy runs with `legado.conta`, which therefore needs write access here.                                                                                                                                |
| `auth.parametrosHash`                                   | JSON `{ hashAlgo, hashKey, saltSeparator, rounds, memCost }` from the legacy console (Authentication → ⋮ → Password hash parameters). The values reach `firebase auth:import` and **never** a log (masked as `***`).                                                                                                   |
| `sts`                                                   | `{ job, apagarNoDestinoSeUnico }`: the seeded Storage Transfer job and its final delta. `null` skips it, and then `arquivo-url-bucket` does not wait for it.                                                                                                                                                           |
| `entradas.cmunDump`                                     | The CMUN dump (`tools/cmun-table`). `null` skips the step.                                                                                                                                                                                                                                                             |
| `entradas.filialMapa`                                   | The accountant's opening-date file for `filial-inicio-atividade --mapa`. `null` skips the step.                                                                                                                                                                                                                        |
| `entradas.whatsappDecisoes`                             | `--decisions` for the WhatsApp merge. Without it, any pending item holds the step.                                                                                                                                                                                                                                     |
| `telefoneTargets`                                       | `telefone-e164 --target`. The default in the example is all five.                                                                                                                                                                                                                                                      |
| `whatsappExcluirSemCliente`                             | `--excluir-sem-cliente N`.                                                                                                                                                                                                                                                                                             |
| `sondaVaziasPermitidas`                                 | Collections the key-walk probe may find empty (its exit 2) without holding the night.                                                                                                                                                                                                                                  |
| `pular`                                                 | Step ids to skip, for example `kit-dimensoes` once #2358 lands. **An unknown id is refused**, because a misspelling would silently run the step.                                                                                                                                                                       |
| `pularConferencia`                                      | Steps whose convergence dry-run is skipped (see [How long](#how-long)). Unknown ids are refused too.                                                                                                                                                                                                                   |
| `censoAmazon`                                           | `false` while W11 is open: the Amazon census and its morning re-check are skipped.                                                                                                                                                                                                                                     |
| `purgarHistoricoLegado` / `podarTokenHistorico`         | Turn on the two post-go-live deletions of `--fase depois`. Both default to off.                                                                                                                                                                                                                                        |

## Resume, redo, start over

Everything lives in `tools/migrations/out/cutover/<novo-projeto>/` (git-ignored):

- `estado.json`: one record per sub-run, rewritten atomically (temp file + rename) **before and after** every command.
- `RELATORIO.md`: regenerated after every sub-run. **This is what you read in the morning.**
- `logs/<passo>--<sub>.log`: the full output of each command. `logs/orquestrador.log` holds the timeline.
- `.lock`: one orchestrator per project.
  - **Taking it:** the lock is created atomically, so of two simultaneous starts exactly one wins.
  - **Heartbeat:** every 30 s. A lock whose heartbeat is more than 3 minutes old is taken over, under a short-lived `.lock.tomada`. If a start dies in that instant and leaves the file behind, the next start refuses and tells you to delete it.
  - **Running commands:** the lock records them. If the previous orchestrator was killed outright (Task Manager) and its command is **still running**, the next start refuses until that command ends. Otherwise the same pass would run twice at once. A reboot since the last heartbeat clears that check.
- **Ctrl-C, closing the window, or losing the lock** stops the running command (its whole process tree) before the orchestrator exits. Its record stays `rodando`, so the next run re-runs it.
- `auth/users.json`: the Auth export. **It holds password hashes.** It is deleted as soon as the imported count matches. If the count does not match, it stays for you to inspect, and **then you delete it by hand**.

**After any interruption** (crash, reboot, Ctrl-C, power cut), run the same
command again:

| The record says                  | On re-run                                                                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok` / `aviso`                   | Skipped.                                                                                                                                                                                                       |
| `rodando` (it died mid-command)  | Runs again from the start. Every migration is idempotent, so a half-applied pass converges.                                                                                                                    |
| an export/import/STS started     | **Never started twice.** The operation name is saved _before_ waiting, so the run polls that operation again. On a retry of the start itself, it first looks for an operation already running on the same URI. |
| WhatsApp after its apply started | Re-uses the **same manifest** (never a second one over a half-applied copy) and re-runs `--apply --finalize`, which skips what already landed, then `--verify --finalize`.                                     |
| `falhou`                         | Runs again (a transient error may be gone).                                                                                                                                                                    |
| `retido`                         | **Not re-run.** Something needs a person. Fix it, then use `--refazer <passo>`.                                                                                                                                |

`--refazer <passo>` resets one step's sub-runs and clears its holds. On WhatsApp,
once the apply has run, the inventory (and its manifest) is kept and the redo
starts at the apply.

That redo is refused if a document in the manifest changed after the inventory.
So `cliente-busca` and `outer-ref-formato`, which rewrite `clientes`,
`integracao` and `chat`, **wait until WhatsApp has finished**: if it is held or
fails, they are held too. Fix WhatsApp, run the redo, and the same run
picks them up. With `whatsapp` in `pular` they do not wait.

**Starting over from zero** means deleting the state directory. Before the
import started that is harmless. After it, the next run exports and imports
again under a new timestamp, over a database that already holds migrated
documents. It converges, because the passes are idempotent, but it costs the
whole night again.

## What holds, what only warns

Exit 0 does **not** mean "clean" for these scripts: a `GATE … BLOQUEIA` or a
`STOP` still exits 0. So every pass has a guard that reads what it prints
(pinned by `guardas.test.ts`, which fails if a producer rewords its line).

- **`retido`**: the apply does not run, and nor does any step that depends on it. The rest of the night continues. Triggered by:
  - the pagamento-micros census STOP;
  - an int_frete `⛔ STOP — --apply recusado`;
  - an anchor census `BLOQUEIA`/`NAO-AVALIADO`, or a `campo-invalido`;
  - WhatsApp `pending`/`conflicts`;
  - a ghost key that is not a `listaDePrecos/…` path;
  - CMUN ids outside `cmunDocId`;
  - an empty collection in the probe (page 1 returned 0 rows) that is not in `sondaVaziasPermitidas`. A page with rows and no plan is `PLAN LOST`, a `falhou` the allow-list cannot wave through;
  - `integracao-nome` ≠ 0, which holds only that channel's int_frete pass.
- **`aviso`**: applied, and listed for review. These are:
  - the skip reasons the scripts already handle safely (phone `invalid`, `ambiguo`, …);
  - the ML int_frete `incompleto`/`nao-encontrado` counts;
  - a grown `never-covered` count in the morning;
  - the `historicoEstoque` rows `historico-estoque-v2` deliberately leaves: `movimento-desconhecido`, `sem-chaves` and `sem-dados`.
- **`falhou`**: a non-zero exit, a timeout (each sub-run is capped at 4× its estimate, and never less than 20 min), or a **convergence check that still plans changes**. A failed check is never answered with a blind re-apply.
  - The convergence check is the script's dry-run, which must plan 0 changes.
  - `historico-estoque-v2` is the exception. A balanço with no recoverable delta is written **without** `movimento` on purpose, so its dry-run never reads 0. Its check is `--report-only`, and it passes when `migrado` is 0.
- **Dependencies**: a step that depends on another waits for it to finish `ok` or `aviso`, and is held otherwise. For example, `acesso-legado` and `claims-remint` read users from the new project's Auth, so they wait for the `auth` step. `acesso-legado` stores a null email for a user it cannot find there, and never rewrites a `usuarios` doc it already created.
- **Critical steps** (export, copy, import, the index probe, and in the morning "functions deployed") stop the phase. Nothing runs on a half-imported or unindexed database.

Transient errors (`UNAVAILABLE`, `DEADLINE_EXCEEDED`, `ECONNRESET`, …) are
retried twice before a sub-run counts as failed.

## How long

`--simular` adds up the rehearsal timings.

| Plan                                                      | Estimate    |
| --------------------------------------------------------- | ----------- |
| Night, every convergence check on                         | **~11h13m** |
| Night, with the 8 long checks below in `pularConferencia` | **~9h02m**  |
| Morning                                                   | ~17 min     |
| After go-live                                             | ~16 min     |

The full-check night does not fit between an evening freeze and a morning
deploy. The lever is `pularConferencia`: it drops the second, dry-run walk of a
pass. The candidates are the long ones:

`pedido-itens-chaves`, `historico-estoque-v2`, `drop-embeddings`, `nfe-totais`,
`pedido-pagamento-micros`, `arquivo-url-bucket`, `kit-dimensoes`,
`ml-lastmarketplaceupdate`.

**List a pass only if its check read 0 on the dress rehearsal.** That run keeps
every check on, and it is the evidence the real night relies on. The
estimates themselves are rough: apply times come from the rehearsal guide, and
a check defaults to 0.6× its apply. The dress rehearsal replaces both, because
`RELATORIO.md` prints each real duration next to its estimate.

## Why some "after the deploy" passes run at night

The runbook ran these after the functions deploy:

- `ml-integracoes-com-produto`;
- the shopee/li/amazon anchor censuses;
- `kit-dimensoes` and `ml-lastmarketplaceupdate`;
- `check:deposito-source` and the two freight audits.

For each, the only reason was that a write landing between the script and the
deploy would reopen the gap the script closes. **Overnight the new project has
no writer at all**: operators are frozen, no function is deployed, and the
receivers still point at legacy. So that window is empty and they run at
night. The morning keeps only the re-checks that prove nothing changed after
the deploy.

## Checklists

### Days before

1. Project, APIs, the `default` **Enterprise** database, and the deploy of indexes, rules and TTL (#1208 Phase 1). Wait until every index is READY.
2. Buckets: `bucketExport`, `bucketImport` in the new region, and the seeded STS job.
3. Real secrets and IAM; the 9 App Hosting backends with their env and secret grants; the `.env.deploy.<id>` files, **including the four order catch-up switches** ([Catch up on the night](#catch-up-on-the-night)).
4. Inputs: the hash parameters, the CMUN dump, the accountant's filial map, the WhatsApp decisions file, and the #1234 cargo list.
5. Fix in legacy what the censuses flagged on the rehearsal (the 25 kits, the `ambiguo` items).
6. `cutover --preflight` until it is all ✅. It checks:
   - Node 24, and pnpm matching `packageManager`;
   - git: on `origin/main` and clean;
   - both accounts, in gcloud and in firebase;
   - the key's project;
   - an Enterprise `default` database;
   - the index count and READY state;
   - the legacy database id;
   - the buckets and the STS job;
   - the input files;
   - free disk space;
   - no emulator variables.
7. **Dress rehearsal of the orchestrator itself**, on a fresh throwaway import, with every check on. **Kill it once mid-apply** and re-run, to watch it resume. That run also gives the real timings and the `pularConferencia` evidence.

### Evening (~15 min)

1. **Windows:**
   - plugged in;
   - _lid close → do nothing_;
   - **Windows Update paused** (a forced restart is the likeliest crash).

   The script blocks idle sleep while it runs, but it cannot stop a closed lid or a restart.

2. Announce the freeze; operators stop writing in Flutter. **The legacy webhook receivers stay up.**
3. `cutover --preflight` one last time.
4. `cutover --fase noite --confirmo-congelado` in a plain PowerShell window.
5. Watch the first ~10 minutes (the export starts and reports progress), then go to sleep.

If the PC restarts in the night, run the same command again when you see it.

### Morning

1. Read `RELATORIO.md`. For each held step, fix its cause and run `--refazer <passo> --fase noite`. The report prints the exact command.
2. Deploy the functions (the 9 codebases, #1208), **with the four order catch-up switches on** (see [Catch up on the night](#catch-up-on-the-night)).
3. `cutover --fase manha`. It refuses to run while no function is deployed.
   **By hand, before the first invoice:** `migrate:nfe-config-default`, which copies each filial's legacy NF-e numbering to the document the services read. It is not a step of this script, because a person has to compare its numbers with the last legacy invoice ([`nfe-config-default.README.md`](nfe-config-default.README.md)).
4. Roll out the web app and the App Hosting backends.
5. CORS and the `storage.rules` publish; turn PITR and backups on.
6. Test.
7. Switch routes and re-register the provider webhooks.
8. **Catch up on the night** (see below).
9. Open the valves.

### Catch up on the night

Overnight the legacy receivers answered **200** to every provider event, so
each provider counts those events as delivered. That changes which replays can
help:

- **Not the delivery replays.** Mercado Livre's `missed_feeds` and Shopee's lost-push queue hold only deliveries that _failed_, so they will **not** contain the gap.
- **The order pollers can.** They re-read orders by update time, so the four marketplaces recover the gap's orders by themselves, once their switch is on.

ADR 0013 rejected "keep the webhooks live and reconcile afterwards". It
assumed a short freeze behind a drain valve (#910), which is not built. A
roughly 12-hour night with the receivers up is this trade-off, and the table
is what it costs.

| Channel                                 | What catches up                                                                                                                                    | What you do                                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Mercado Livre orders                    | `importMercadoLivreOrders`, every 15 min. Its first run looks back **24 h** by `date_last_updated` (a constant).                                   | `MERCADO_LIVRE_ORDER_BACKFILL_ENABLED=1` in its `.env.deploy` **before** the deploy.     |
| Shopee orders                           | `backfillShopeeOrders`, every 15 min. Its first run looks back **24 h** by `update_time` (a constant).                                             | `SHOPEE_ORDER_BACKFILL_ENABLED=1` before the deploy.                                     |
| Loja Integrada orders                   | `pollLojaIntegradaPedidos`, every 5 min. Its first lease looks back `LOJA_INTEGRADA_POLL_LOOKBACK_H` (default **72 h**).                           | `LOJA_INTEGRADA_CHAMADAS=on`.                                                            |
| Amazon orders                           | `pollAmazonOrders`, every 15 min. It looks back `AMAZON_POLL_LOOKBACK_H` (default **24 h**), anchored at the **first lease** and fixed after that. | `AMAZON_CHAMADAS=on`, after pausing the legacy poll (`apps/amazon/functions/DEPLOY.md`). |
| Mercado Pago                            | Nothing in bulk. The pedido's **Sincronizar com Mercado Pago** button re-reads one pedido at a time.                                               | Sync the pedidos paid overnight.                                                         |
| Melhor Envio                            | **Nothing.** A label-status webhook from the night is gone (ADR 0013).                                                                             | Check by hand the labels that moved overnight.                                           |
| WhatsApp                                | **Nothing.** Messages received overnight stay only in legacy.                                                                                      | Accepted (decision of 2026-12-10).                                                       |
| ML / Shopee questions, messages, claims | Nothing. Exception: `sweepShopeeReturns` re-reads recent Shopee returns.                                                                           | Answer them in the provider's own panel.                                                 |

For the pollers:

- **The 24-hour look-backs count from the first _successful_ tick of each conta.** Deploy well within 24 hours of the export. A conta whose first ticks fail stores no cursor; once it does succeed more than 24 hours after the export, the start of the gap is lost, and for Mercado Livre and Shopee no variable widens it.
- **Re-imports are safe.** All four write to the legacy document id, so an order already in the export is updated, never duplicated.

⚠️ **Not verified: OAuth tokens.** Legacy kept running overnight. If it
refreshed a channel's token, the refresh token in the export may already be
spent; Mercado Livre's refresh tokens are single-use. So if a conta's first
poll fails on auth, reconnect that conta in the new app.

### After go-live

Run `cutover --fase depois`. It converts the legacy price history. The two
purges run only after you set `purgarHistoricoLegado` / `podarTokenHistorico`
to `true`.

## Not solved by this script

These are decisions and blockers that sit outside the code:

- **#1115** region.
- **#910** drain valve.
- **#1234** cargos: the morning claims re-mint assumes the grant is done.
- `acesso-legado` and `claims-remint` have **never run on a rehearsal**. The dress rehearsal is their first run.
- Mercado Livre disables a topic after roughly an hour of non-200 answers, so point its webhook only at a backend that is already up.
