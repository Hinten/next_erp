# `pedidos:a-despachar` (Amazon): which orders still have to ship

A **read-only** report. For each Amazon conta it lists the merchant-fulfilled orders created
in the last `--dias` days that are still waiting to ship, and says how many ERP pedidos an
import **would** create and how many it **would** update. It never imports anything, and it
has no `--apply`.

The Mercado Livre, Shopee and Loja Integrada scripts of the same name import or update those
orders. The Amazon one only reports them. The reasons are below.

## Why it only reads

- **Amazon is held back at the cutover.** Its App Hosting backend and its functions are not
  deployed, and the read switch `AMAZON_CHAMADAS` is off in production.
- **Nothing deployed could move an imported pedido forward.** The label, the NF-e upload and
  the Easy Ship scheduling are not live yet. An import now would create pedidos that sit there.
- **The LWA credential belongs to this integration alone (D10).** Two paths write it, both
  through `lib/amazon/conta/gravarAutorizacao.ts`: the OAuth callback (a public app) and
  `conta:autorizacao-manual` (a private app; see
  [`conta-autorizacao-manual.README.md`](conta-autorizacao-manual.README.md)). Until one of them
  has run for a conta, the report stops at **"no credential"** for it
  (`conta-indisponivel [CredencialAmazonAusenteError]`). That answer is expected and correct.
- **Until the channel is live, ship from Seller Central's "Unshipped" view.**

The report itself writes no document. One write can still happen, on the channel's own guarded
token path (`lib/amazon/core/contexto.ts`): when the stored access token is stale, the context
refreshes it, persists the three access fields in `integracao/<id>/credenciais/current`, and
resolves a standing `amazonSegredoLwaRecusado` aviso. Every Amazon flow does the same. The
report never refreshes a token any other way.

## What "a despachar" means

`fulfillment.fulfillmentStatus` is exactly `UNSHIPPED` or `PARTIALLY_SHIPPED`, **and**
`fulfillment.fulfilledBy` is exactly `MERCHANT`.

- `PENDING` and `PENDING_AVAILABILITY` are not paid yet.
- `SHIPPED`, `CANCELLED` and `UNFULFILLABLE` are finished.
- An `AMAZON` (FBA) order is Amazon's to ship, never ours.

The request already filters on all of this. The report re-checks every row anyway and counts
the rows it leaves out by reason (`fora: …` on the conta's line). It asks Amazon for the
FULFILLMENT block only, so no buyer or recipient data is requested, printed or stored.

## What it needs

1. **A service account of the target project**, set in the shell with
   `FIREBASE_SERVICE_ACCOUNT_PATH` (or `FIREBASE_SERVICE_ACCOUNT`).
   - `--project` must equal that service account's `project_id`, or the run stops before
     reading anything.
   - The shell wins over `.env.local`, because `dotenv` never overrides a variable that is
     already set.
2. **Three variables, set in this shell only.** Never put them in `.env.local` or in any file.
   - `AMAZON_CHAMADAS=on`, the read switch. Without it every conta answers
     `chamadas-desligadas` and nothing is read.
   - `AMAZON_LWA_CLIENT_ID` and `AMAZON_LWA_CLIENT_SECRET`, the app's LWA pair. With the
     switch on but the pair missing, the run stops before reading anything.
3. **A connected conta**: an `integracao` of tipo Amazon, active, connected through the ERP's
   Amazon screen, so that its credential exists.

## Running it (PowerShell, from the repository root)

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account-json>'
$env:AMAZON_CHAMADAS = 'on'
$env:AMAZON_LWA_CLIENT_ID = '<lwa-client-id>'
$env:AMAZON_LWA_CLIENT_SECRET = gcloud secrets versions access latest --secret AMAZON_LWA_CLIENT_SECRET --project <project-id> --account <your-gcloud-account>
pnpm --filter @delfrance/amazon-app pedidos:a-despachar --project <project-id>
```

- One conta only: add `--conta <integracaoId>`. The flag can be repeated.
- A different window: add `--dias <1-60>`. The default is 15.
- Close the shell afterwards, or remove the three variables with
  `Remove-Item Env:AMAZON_CHAMADAS, Env:AMAZON_LWA_CLIENT_ID, Env:AMAZON_LWA_CLIENT_SECRET`.

### Output

- **The preamble**: the project, `SOMENTE LEITURA`, `dias`, the read switch (`on`/`off`) and
  whether the LWA pair is complete (key **names** only).
- **One line per conta.** A conta that was read prints found / to ship / would create /
  would update, plus the reasons orders were left out. Under it, one line per order to ship:
  the order id, `criar` or `atualizar`, the status, and the ship-by instant when Amazon sent
  one.
- **The Amazon call lines.** These are JSON lines from the app's logger
  (`evento: 'chamada'`, `fluxo: 'relatorio-despacho'`). They carry no token, seller id or
  buyer data.
- **The evidence file**: `apps/amazon/out/<timestamp>-pedidos-a-despachar-amazon-dryrun.jsonl`
  (`out/` is gitignored). It holds one `plano` line per conta and one `pedido` line per order
  to ship (`orderId`, `pedidoId`, `acao`, `fulfillmentStatus`, `enviarAte`), and the run ends
  with a `concluido` line. An unexpected error ends it with `aborted` instead, carrying the
  error's class name only.

**Exit codes:**

- `0`: every conta was read in full, or skipped because its poll runs.
- `1`: a usage error, a refused project, the LWA pair missing, or a conta that was not read (or
  read only in part).
- `70`: an unexpected error. Only its class and code are printed.

## What each outcome means

| Line says                                                      | Meaning                                                                                                                                                                                              | What to do                                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `PULADA — poll-ativo`                                          | The conta has a `pollPedidosAmazon` document, so the 15-minute backstop poll runs for it and imports its orders. Reading it here would spend the poll's `searchOrders` tokens. Zero calls were made. | Nothing: those orders arrive in the ERP by themselves. This outcome does not set exit code 1. |
| `NÃO LIDA — chamadas-desligadas`                               | `AMAZON_CHAMADAS` is not exactly `on` in this shell.                                                                                                                                                 | Set it in the shell (see above).                                                              |
| `NÃO LIDA — conta-indisponivel [CredencialAmazonAusenteError]` | The conta has no stored credential. **Expected in production before the channel is live** (D10).                                                                                                     | Use Seller Central's Unshipped view.                                                          |
| `… [ContaAmazonParadaError]`                                   | The credential is parked: Amazon refused it earlier, and the conta is waiting for a reconnection.                                                                                                    | Reconnect the conta from the ERP's Amazon screen.                                             |
| `… [ContaAmazonNaoConectadaError]`                             | The conta was never connected (it has no seller id).                                                                                                                                                 | Connect it from the ERP's Amazon screen.                                                      |
| `… [CredencialAmazonInvalidaError]`                            | The stored credential document is unreadable.                                                                                                                                                        | Reconnect the conta.                                                                          |
| `NÃO LIDA — conta-inativa`                                     | The conta is inactive. An inactive conta is only reported when `--conta` names it.                                                                                                                   | —                                                                                             |
| `NÃO LIDA — conta-nao-listada`                                 | `--conta` named an id with no Amazon conta.                                                                                                                                                          | Check the id.                                                                                 |
| `NÃO LIDA — pausa [AmazonThrottleError]`                       | Amazon throttled `searchOrders` (429). The bucket refills about one request every three minutes.                                                                                                     | Wait about 30 minutes, then run again.                                                        |
| `NÃO LIDA — auth-lwa`                                          | LWA refused the token exchange. The pair is wrong, or the seller revoked the authorization. The report does **not** park the conta; the poll would.                                                  | Check the LWA pair, then reconnect the conta.                                                 |
| `NÃO LIDA — auth-sp-api`                                       | Amazon answered 401/403 even after one forced token refresh. A role is probably missing.                                                                                                             | Check the app's roles in Seller Central.                                                      |
| `NÃO LIDA — transitorio` / `http-definitivo` / `esquema`       | A network failure or 5xx, a refused request, or an answer outside the expected shape.                                                                                                                | Run again. If it repeats, keep the evidence file.                                             |
| `NÃO LIDA — paginacao-repetida`                                | Amazon returned the same page token it was asked with.                                                                                                                                               | Run again.                                                                                    |
| `TRUNCADA em 10 páginas`                                       | More than 1,000 orders were found. The counts are a floor.                                                                                                                                           | Use a smaller `--dias`.                                                                       |
| `N linhas sem orderId`                                         | Rows without a usable order id. They are counted and never planned.                                                                                                                                  | Keep the evidence file.                                                                       |

## Limits

- **At most 10 pages (1,000 orders) per conta.** The `searchOrders` bucket holds 20 requests,
  so a second run straight after the first still fits. Running it many times in a row ends in
  `pausa`.
- **Whether `fulfillmentStatus` arrives without the FULFILLMENT block has never been
  verified.** The request always asks for that block.
- **`criar` / `atualizar` assume the pedido id the order importer uses**
  (`makePedidoIdAmazon`, the legacy digest of conta and order). An order the legacy app
  imported under the same conta id is counted as `atualizar`.
