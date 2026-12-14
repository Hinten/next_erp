# `pedidos:a-despachar` — the Shopee orders still to ship

One-time catch-up for the 2026-12-14 cutover. The legacy app still receives
Shopee's pushes, so orders paid since the export may be missing from the ERP
(or stale in it). This script lists, per active Shopee conta, the orders that
still have to leave the warehouse and imports — or refreshes — each one, so the
operators can ship them from the new system.

**Never run by an agent** (root `CLAUDE.md` rule 8). A human runs it, from a
checkout, against the project `--project` names.

## What "needs dispatch" means here

An order **created** in the last `--dias` days (default 15, max 60) whose
Shopee `order_status` is, verbatim:

| status          | meaning                                                      |
| --------------- | ------------------------------------------------------------ |
| `READY_TO_SHIP` | paid; the shipment is not arranged yet                       |
| `PROCESSED`     | the shipment is arranged; the parcel is not with the carrier |
| `RETRY_SHIP`    | the carrier's pickup failed; the seller must ship it again   |

Everything else is counted and left out: `UNPAID`/`PENDING` (not paid),
`SHIPPED`/`TO_CONFIRM_RECEIVE`/`COMPLETED` (already left), `IN_CANCEL`/
`CANCELLED`/`TO_RETURN`. The match is exact and case-sensitive.

`get_order_list` has no usable status filter (Shopee's own filter drops four
statuses), so the script reads every order created in the window and classifies
it. The window is split into ≤ 15-day pieces, Shopee's limit.

## Why it is safe to run twice

- **One writer.** `--apply` calls `importarPedidoShopee` — the same function,
  with the same arguments, the `importar-pedido` route and the code-3 push arm
  call. The script writes no pedido field itself.
- **Idempotent.** The pedido id is the deterministic
  `makePedidoIdShopee(conta, order_sn)`, and the importer only writes when
  Shopee's `update_time` is at least the stored one (`>=`), so a second run
  answers `sem-mudanca`. An operator's edits (`hasUserInteraction`) stay frozen,
  as on every import.
- **The token** comes from the conta's context (`createShopClient`), which uses
  the leased refresh every caller in this app shares. The script never refreshes
  a token of its own.

## Why it runs from your machine, through the egress proxy

The deployed side has no route that LISTS orders — `importar-pedido` imports one
order you name, and the order backfill only enqueues pushes when its flag is on
(a migration-window decision). So the listing runs here.

If the **PII Necessity Declaration** is ON for the Shopee app, Shopee refuses
every call from an IP that is not declared — your machine included. Then the
script must go out through the egress VM, over an IAP tunnel
(`apps/shopee/EGRESS.md` § "Laptop CLIs"). If the declaration is OFF, the direct
path works and the tunnel is optional. The script prints which one it is using
before it calls anything, and repeats the hint when Shopee refuses a listing.

⚠️ With the declaration ON and no tunnel, a token refresh due during the run is
refused as well and may be recorded on the conta as a failed renewal. Open the
tunnel first if you are not sure.

## 1. Environment

The package script is `dotenv -e ../../.env.local -- tsx …`. dotenv does **not**
override a variable already set in the shell, so set the production values in
the PowerShell session you run from. Nothing below prints a secret.

Open the tunnel in a **separate** terminal and leave it running (skip it when
the declaration is OFF):

```powershell
gcloud compute start-iap-tunnel shopee-egress-proxy 3128 --local-host-port=localhost:3128 --zone=$ZONE --project=<project-id> --account=<your-gcloud-account>
```

Then, in the terminal that runs the script:

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-project-service-account.json>'
```

```powershell
$env:SHOPEE_PARTNER_ID = gcloud secrets versions access latest --secret=SHOPEE_PARTNER_ID --project=<project-id> --account=<your-gcloud-account>
```

```powershell
$env:SHOPEE_PARTNER_KEY = gcloud secrets versions access latest --secret=SHOPEE_PARTNER_KEY --project=<project-id> --account=<your-gcloud-account>
```

```powershell
$env:SHOPEE_SANDBOX = '0'
```

```powershell
$env:SHOPEE_EGRESS_PROXY_URL = 'http://localhost:3128'
```

- `SHOPEE_SANDBOX = '0'`, not `''`: in PowerShell an empty value deletes the
  variable, and `.env.local`'s value (often `1` in dev) would then come back.
  Only exactly `1` selects the sandbox.
- The service account must belong to `--project`; the script refuses anything
  else, and refuses application default credentials. If `.env.local` carries an
  inline `FIREBASE_SERVICE_ACCOUNT`, that one wins over the path and the script
  will refuse it — set `$env:FIREBASE_SERVICE_ACCOUNT` to the same file's
  contents instead.
- `FIREBASE_DATABASE_ID` unset means `default`, the Enterprise database name.

## 2. Dry run first

```powershell
pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id>
```

One conta only, or a longer reach:

```powershell
pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id> --conta <integracao-id> --dias 20
```

The dry run calls Shopee (`get_order_list`, and `get_order_detail` for rows
that come back without a status) and reads which `pedidos` exist. It writes
nothing but its evidence file.

Read the preamble on stderr before anything else: project, database, **ambiente
Shopee = PRODUÇÃO**, egress proxy, days, contas.

## 3. What to read

One line per conta:

```text
conta <integracao-id>: 42 encontrados · 9 a despachar (9 pedidos) · criaria 6 · atualizaria 3 · fora: status-completed=20, status-shipped=13
```

- **encontrados** — every order created in the window;
- **a despachar** — the ones in the three statuses above;
- **criaria** — not in the ERP yet; **atualizaria** — already there, the import
  refreshes them;
- **fora** — the rest, by status. `status-desconhecido` is an order whose status
  Shopee did not return; it is never imported on a guess.

A conta that is skipped (`sem-shop-id`: connected by main account) or that
failed (`ERRO na listagem — <class> code=<code>`) is said on stderr. A refused
listing is most often the egress: check the tunnel and `SHOPEE_EGRESS_PROXY_URL`.

The evidence file is `apps/shopee/out/<timestamp>-pedidos-a-despachar-shopee-dryrun.jsonl`
(gitignored): one `plano` line per conta with each `order_sn`, its pedido id
and `criar`/`atualizar`. It holds no buyer data; still, keep it off issues.

## 4. Apply

```powershell
pnpm --filter @delfrance/shopee-app pedidos:a-despachar --project <project-id> --apply
```

Orders are imported one at a time (Shopee rate limits). Per conta it prints:

```text
conta <integracao-id>: criados 6 · atualizados 2 · sem mudança 1 · ignorados 0 · falhas 0
```

A failed order is printed as `❌ <order_sn>: <class> code=<code>` and the run
moves on. Exit code 1 when any conta could not be listed or any order failed.
Anything outside the channel's known failures (a missing `SHOPEE_PARTNER_KEY`, a
bug) stops the run with `ABORTADO`; it is safe to run again.

## 5. Check

Run the dry run again. Every conta should now say `criaria 0`. A remaining
`criaria` is an order that failed (see the apply output) or one Shopee denied
(`ignorado`: `order_not_found`).

Then open the ERP's pedidos list and confirm the orders are there in `pago`,
ready for the label flow.

## Caveats

- The window is the order's **creation** date. An order paid longer ago than
  `--dias` and still not shipped is missed — widen `--dias` (up to 60).
- An order the importer writes with lines it could not bind to a produto gets
  the usual `incidentes`; that is the importer's normal behaviour, not this
  script's.
- `RETRY_SHIP` is included on purpose; drop it from the plan by hand if the
  team decides otherwise.
