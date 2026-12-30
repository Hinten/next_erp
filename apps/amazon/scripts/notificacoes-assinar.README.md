# `notificacoes:assinar` (Amazon): subscribe a conta to order push (W5)

This script turns on order **push** for ONE Amazon conta. Amazon delivers `ORDER_CHANGE` only to
an SQS queue, so the path is SP-API → the relay's SQS queue → EventBridge Pipe → API destination
→ `POST /api/webhooks/amazon` (`infra/amazon-relay/README.md`). This script does the last link on
Amazon's side:

1. **The destination.** `createDestination` registers the relay's source queue with SP-API. It is
   **grantless**: it is sent with the app's own token (`grant_type=client_credentials`, scope
   `sellingpartnerapi::notifications`), not the seller's.
2. **The subscription.** `createSubscription ORDER_CHANGE` (payload version `1.0`) for the conta,
   sent with the seller's token, delivering to that destination. With `--com-feeds` it also
   subscribes `FEED_PROCESSING_FINISHED` (`2020-09-04`), the feed wake-up; master plan W5 lists
   both.
3. **The read-back.** It reads the destinations and `getSubscription` again; each must name the
   destination the run settled on.

- **It is a dry run by default.** It reads what exists at Amazon and prints the plan. Nothing is
  created. `--apply` creates only what is missing.
- **Re-running is safe.** A destination already on the queue is reused, a subscription already
  on it is kept, and a configured conta answers `JÁ CONFIGURADA` and creates nothing.
- **It never moves anything.** A subscription that points to ANOTHER destination, or two
  destinations on the queue, stop the run with nothing created.
- **It never accepts a filtered subscription.** A subscription that carries a
  `processingDirective` (an `eventFilter` such as `orderChangeTypes`, or a `filterExpression`)
  pushes only part of the order changes, so it stops the run too, wherever it delivers. A
  subscription cannot be edited: a person deletes it (`deleteSubscriptionById`), and the next run
  creates it without a filter.
- **It writes no Firestore document.** The only Firestore write it can cause is the context's
  routine refresh of the conta's access token, the same one every flow makes.

The decisions live in `lib/amazon/notificacoes/assinaturaNotificacoes.ts`; read its header for
the order of the steps. The writes go through the write engine's manual entry
(`lib/amazon/core/escrita.ts`).

## What it needs

1. **The relay stack deployed and verified:** W2a and W2b in `infra/amazon-relay/README.md`.
   Take its `QueueArn` output. Never its `DlqArn`: the script refuses the DLQ and any queue but
   the relay's source queue.
2. **The receiver ready.** The `apps/amazon` App Hosting backend live with:
   - `AMAZON_RELAY_SECRET`: the same value as the relay's AWS secret;
   - `AMAZON_APPLICATION_ID`: the id of **the app whose LWA pair connected the conta** (the
     private app: Seller Central → Apps and Services → Develop Apps → its App ID). A notification
     carries the subscribing app's id, and any other value drops every delivery as
     `aplicacao-estrangeira` behind a 200;
   - `AMAZON_TASKS_REGION`: the region of the `amazon` functions codebase's queues.
3. **The conta connected:** a seller id and a usable credential
   (`scripts/conta-autorizacao-manual.README.md`). The script refuses an unconnected, inactive or
   parked conta before calling Amazon.
4. **The app's role.** `ORDER_CHANGE` needs one of the roles the Notifications API lists for it
   (Amazon Fulfillment, Direct-to-Consumer Shipping (Restricted), or Inventory and Order
   Tracking). A token minted before a role was granted does not carry it; authorize again.
5. **A service account of the target project**, set in the shell as
   `FIREBASE_SERVICE_ACCOUNT_PATH`. `--project` must equal its `project_id`, or the run stops
   before reading anything.
6. **Three variables, set in this shell only.** Never put them in `.env.local` or any other file.
   - `AMAZON_CHAMADAS=on`, the read switch (D11).
   - `AMAZON_LWA_CLIENT_ID` and `AMAZON_LWA_CLIENT_SECRET`: the pair of **the same app** that
     connected the conta.

## Steps (PowerShell, from the repository root)

### 1. Load the shell

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account-json>'
$env:AMAZON_CHAMADAS = 'on'
$env:AMAZON_LWA_CLIENT_ID = '<lwa-client-id>'
$env:AMAZON_LWA_CLIENT_SECRET = gcloud secrets versions access latest --secret AMAZON_LWA_CLIENT_SECRET --project <project-id> --account <your-gcloud-account>
```

The `gcloud` line stores the secret without printing it.

### 2. Dry run

```powershell
pnpm --filter @delfrance/amazon-app notificacoes:assinar --project <project-id> --conta <integracaoId> --fila <QueueArn> --com-feeds
```

Expect, for a first run: `destino: nenhum nesta fila → criar`, then `ORDER_CHANGE: sem assinatura
→ criar` (and the same for `FEED_PROCESSING_FINISHED`), then `SIMULAÇÃO`. **Nothing is created.**

### 3. Apply

Run the same command with `--apply`. Expect `CRIADO. Releitura: destino <id> confirmado`, then one
`confirmada` line per type. Run it once more if you like: it answers `JÁ CONFIGURADA` and creates
nothing.

**If the run is interrupted** (`INTERROMPIDO`), a creation may still have reached Amazon. Run the
**dry run** again: it reads what is there and plans only what is missing. Never repeat `--apply`
blind.

### 4. Clean up

```powershell
Remove-Item Env:AMAZON_CHAMADAS, Env:AMAZON_LWA_CLIENT_ID, Env:AMAZON_LWA_CLIENT_SECRET, Env:FIREBASE_SERVICE_ACCOUNT_PATH
```

## Confirm an order arrives by push

Wait for the next order change (a new order, a shipment, a cancellation). Then:

1. **The receiver**, one `evento: 'notificacao'` line per delivery on the `apps/amazon` App
   Hosting backend's Cloud Run service:

   ```powershell
   gcloud logging read 'resource.type=cloud_run_revision AND resource.labels.service_name=<amazon-backend-id> AND jsonPayload.evento=notificacao' --project <project-id> --account <your-gcloud-account> --freshness 2h --limit 20 --format 'table(timestamp, jsonPayload.tipo, jsonPayload.resultado, jsonPayload.detalhe, jsonPayload.chave, jsonPayload.amazonOrderId, jsonPayload.atrasoMs)'
   ```

   - `ORDER_CHANGE` · `enfileirada` · `chave: atual`: the push works.
   - `descartada` · `aplicacao-estrangeira`: `AMAZON_APPLICATION_ID` is not the subscribing
     app's id. Fix it and roll out; the poll keeps importing meanwhile.
   - No line at all: look at the relay's alarms and the pipe (`infra/amazon-relay/README.md`).
     A `recusada` line answered 503 (configuration) or 401 (key): the message is retried and
     dead-letters after about 20 minutes (alarm A).

2. **The import**, on the reads queue `filaLeituraAmazon`: the dispatch line carries
   `origem: push`.

   ```powershell
   gcloud logging read 'resource.type=cloud_run_revision AND resource.labels.service_name=filaleituraamazon AND jsonPayload.evento=tarefa AND jsonPayload.origem=push' --project <project-id> --account <your-gcloud-account> --freshness 2h --limit 20 --format 'table(timestamp, jsonPayload.resultado, jsonPayload.detalhe, jsonPayload.acao, jsonPayload.amazonOrderId)'
   ```

   Expect `resultado: done` with `detalhe: importado` (`acao` `criado` or `atualizado`), or
   `detalhe: sem-mudanca` when the poll got there first.

3. **Firestore:** the order's pedido exists (or moved) in the ERP's pedidos list within a minute
   of the receiver line.

## What the poll does afterwards

Nothing changes. `pollAmazonOrders` keeps running every 15 minutes as the **backstop**: a
delivery lost anywhere on the push path is still imported on its next tick. A push and a poll
for the same change both reach the import, which is idempotent: the later one ends
`sem-mudanca`. `AMAZON_POLL_LOOKBACK_H` matters only at a conta's first lease, which already
happened. Do not turn the poll off.

## Output and exit codes

- **One line per fact,** prefixed `[notificacoes:assinar]`, in Portuguese. No line carries the
  queue ARN (it names the AWS account), a seller id or a token. The destination and subscription
  ids are Amazon-made and opaque.
- **The Amazon call lines** (JSON, `evento: 'chamada'`, `fluxo: 'notificacoes-assinar'`). The
  grantless exchange says `credencial: 'lwa-sem-concessao'`; the grantless calls carry no body
  excerpt, and the subscription calls keep their body keys only.
- **The evidence file:** `apps/amazon/out/<timestamp>-notificacoes-assinar-amazon[-dryrun].jsonl`
  (`out/` is gitignored): an `inicio` line, one `resultado` line, then `concluido`, or `aborted`
  with the error's class only.

| Result                | Meaning                                                                                                | Exit |
| --------------------- | ------------------------------------------------------------------------------------------------------ | ---- |
| `SIMULAÇÃO`           | Read and planned. `--apply` would create what the plan lists. Nothing was created.                     | 0    |
| `CRIADO`, confirmed   | Created what was missing; the read-back names the destination for every type.                          | 0    |
| `JÁ CONFIGURADA`      | The destination and every subscription are already in place. Nothing was created.                      | 0    |
| `CRIADO`, NÃO confirm | Created, but the read-back disagrees. Run the dry run again in a few minutes and compare.              | 1    |
| `RECUSADO`            | The queue, the configuration or the conta is refused, or Amazon's state needs a person (see the line). | 1    |
| `INTERROMPIDO`        | A call failed. With `--apply`, a creation may have landed: run the dry run again.                      | 1    |
| `erro inesperado`     | A bug or a Firestore failure. Only its class and code are printed.                                     | 70   |
