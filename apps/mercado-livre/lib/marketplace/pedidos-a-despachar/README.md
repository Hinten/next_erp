# `pedidos-a-despachar/` — Mercado Livre orders that still need to ship

A one-time catch-up for the cutover: the production data came from an export
taken before the weekend, and Mercado Livre's notifications still reach the
legacy app until the route switch. So orders paid since the export are missing
from the new system, and orders that were already there may be stale. This
script lists, per conta, the orders that still need to be **dispatched** and
runs each one through the order importer, so operators can ship them.

Run by `scripts/pedidos-a-despachar.ts`. The pure half — what "needs dispatch"
means and which failure stops the run — is `classificar.ts`; the shared half
(arguments, plan, evidence file) is `@delfrance/data/admin/cli`.

## What "needs dispatch" means here

A pedido is listed when the ML order is **`paid`** and its Mercado Envios
shipment is **`ready_to_ship`** or **`handling`**. Left out, each counted by
reason in the output:

| Reason (`fora:` in the output) | Why                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `pedido-<status>`              | Not paid (`confirmed`, `payment_required`, `cancelled`, …).                                                  |
| `pedido-entregue`              | The order carries ML's `delivered` tag. No shipment is read.                                                 |
| `sem-envio`                    | No Mercado Envios shipment ("frete a combinar"). Nothing on ML says whether it left, so check these by hand. |
| `fulfillment`                  | Mercado Envios Full: ML's warehouse ships it.                                                                |
| `envio-<status>`               | Any other shipment status (`shipped`, `delivered`, `cancelled`, `pending`, …).                               |
| `envio-nao-lido`               | The shipment could not be read. Counted as a **failure** (exit code 1), never as "nothing to do".            |

The listing is `GET /orders/search` with `order.status=paid` and
`order.date_created.from` = now − `--dias` (default 15), oldest first, 50 per
page, at most 200 pages per conta (a conta that hits the cap is reported
`TRUNCADA`; run again with a smaller `--dias`).

## Why it is safe to run, and to run again

- **One writer.** `--apply` calls `runOrderImport`, the same function the
  `orders_v2` notification runs. Nothing here writes a pedido itself.
- **Idempotent.** The pedido id is deterministic
  (`makePedidoIdMercadoLivre`, keyed on the pack when there is one), and the
  importer's own staleness gates decide what changes. A second run finds the
  same pedidos and updates them in place. A cart (two orders, one pack) is
  imported **once**.
- **Tokens.** Every call gets its token from `resolveChannelContext()`, the
  guarded "one wins" store. The script never refreshes a token on its own.
- **`invalid_client` stops everything.** If ML refuses the application itself
  (the DevCenter app is gone or the secret is wrong), the run stops at once with
  `AplicacaoMercadoLivreRecusadaError`: no retry, no other conta. A dead grant
  on ONE conta (`invalid_grant`) only stops that conta.
- **Dry run by default.** Without `--apply` the script reads ML and Firestore
  and writes nothing but its evidence file.

## Running it (Lucas, Monday)

It runs on your machine against the production project, with the production
ML application's credentials in the **shell** (not in a file — `dotenv` never
overrides a variable already set in the shell, so these win over
`.env.local`):

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = "<path-to-the-production-service-account.json>"
$env:MERCADO_LIVRE_CLIENT_ID = (gcloud secrets versions access latest --secret=MERCADO_LIVRE_CLIENT_ID --project=<project-id> --account=<your-gcloud-account>)
$env:MERCADO_LIVRE_CLIENT_SECRET = (gcloud secrets versions access latest --secret=MERCADO_LIVRE_CLIENT_SECRET --project=<project-id> --account=<your-gcloud-account>)
```

Both are the Secret Manager secrets `apphosting.yaml` binds. They must be the
application the contas' tokens were minted for, or the first refresh fails with
`invalid_client` and the run stops.

```powershell
# 1. Dry run: what would be created and updated, per conta
pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id>

# 2. Import them
pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id> --apply

# 3. Dry run again: expect "criaria 0" on every conta
pnpm --filter @delfrance/mercado-livre-app pedidos:a-despachar --project <project-id>
```

Options: `--conta <integracao-id>` (repeatable) for one conta, `--dias <n>`
(1–60) for the window, `--help`.

Clear the two ML variables from the shell when you are done
(`Remove-Item Env:MERCADO_LIVRE_CLIENT_SECRET`).

## What you see

One line per conta, then a total:

```text
conta <integracao-id>: 120 encontrados · 14 a despachar (13 pedidos) · criaria 9 · atualizaria 4 · fora: envio-shipped=30, pedido-entregue=70, sem-envio=6
conta <integracao-id>: criados 9 · atualizados 4 · sem mudança 0 · ignorados 0 · falhas 0
```

"14 a despachar (13 pedidos)": two of the orders are one cart. Lines starting
with `!` are failures (a shipment not read, an import that failed); the run
continues and exits with code 1.

The evidence file is `apps/mercado-livre/out/<stamp>-pedidos-a-despachar-mercado-livre[-dryrun].jsonl`:
one `plano` line per conta (counts and `{orderId, pedidoId, acao}` per order),
one `resultado` line per import, `conta-erro` lines, and a closing `concluido`
or `aborted` line. It holds ML order ids and pedido ids only — no buyer data.
