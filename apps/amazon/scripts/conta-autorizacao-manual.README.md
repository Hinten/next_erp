# `conta:autorizacao-manual` (Amazon): connect a conta with a self-authorized token

This script connects ONE Amazon conta to the ERP with a refresh token that the seller generated
in Seller Central. Use it when the SP-API app is **private**.

- **It validates first.** It exchanges the token at LWA and reads the seller's marketplaces
  once, before anything is written.
- **It is a dry run by default.** Add `--apply` to write.
- **It writes what the OAuth callback writes, through the same code:**
  `lib/amazon/conta/gravarAutorizacao.ts`. That covers the seller-id guard, the credential,
  the undo, the avisos and the cache.
- **Re-running is safe.** If the same token is already stored for the same seller, nothing
  is written, and the 365-day reauthorization clock does not move.

The decisions live in `lib/amazon/conta/autorizacaoManual.ts`; read its header for the order of
the steps.

## Why the panel's "Conectar conta" cannot work here

A **private** SP-API app has no OAuth Login URI and no Redirect URI: Develop Apps shows neither
field. The website authorization that "Conectar conta" starts can therefore never come back,
and Amazon answers `MD9100`.

A private app is authorized by its own seller instead. The **primary user** of the seller account
clicks **Authorize app** in Seller Central, and Amazon shows a refresh token, once. Each click
mints a new token, and earlier tokens stay valid until they are revoked in Seller Central.

## What it cannot prove: the seller id

No documented SP-API call returns the authorizing seller's id. Whether the "Merchant Token" that
Seller Central shows equals the `selling_partner_id` the OAuth callback receives is also **not
documented**. So:

- **Without `--sku`,** the `--vendedor` you type is trusted as typed, and the output says so.
- **With `--sku <a SKU the conta has on Amazon.com.br>`,** one listings search under the typed
  seller id must find that SKU, or nothing is written. This is the only read whose answer
  depends on the seller id being right.
- **The guard still runs on every write.** A conta already bound to a **different** seller id is
  refused before the token is even asked for. For a migrated conta, that stored id is the
  stronger check. The output says only whether the two ids are equal; it never prints either
  value.

The seller id matters beyond this script. The order notifications, the poll's duplicate-seller
check and the listings paths all use it.

## What it needs

1. **The seller account's primary user**, to click Authorize app.
2. **The app's roles.** The marketplaces read needs **Product Listing** (or **Selling Partner
   Insights**), and the `--sku` search needs **Product Listing**. A token minted **before** a
   role was granted does not carry that role; generate a new one.
3. **A service account of the target project**, set in the shell as
   `FIREBASE_SERVICE_ACCOUNT_PATH`. `--project` must equal its `project_id`, or the run stops
   before reading anything.
4. **Three variables, set in this shell only.** Never put them in `.env.local` or any other file.
   The shell wins over `.env.local`, because `dotenv` never overrides a variable that is
   already set.
   - `AMAZON_CHAMADAS=on`, the read switch (D11).
   - `AMAZON_LWA_CLIENT_ID` and `AMAZON_LWA_CLIENT_SECRET`. These must be the pair of **the same
     app** that minted the token.
5. **An interactive terminal.** The token is read from a hidden prompt that echoes nothing.
   It is never an argument, an environment variable or a pipe. A value that looks like a token
   (`Atzr|…`) anywhere on the command line refuses the run and tells you to revoke it.

## Steps (PowerShell, from the repository root)

### 1. Generate the token

1. In Seller Central, open **Apps and Services → Develop Apps**.
2. Find the app and choose **Authorize app**.
3. Copy the refresh token (`Atzr|…`). Amazon shows it once.
4. Keep it on the clipboard only. Never paste it into a chat, a file, an issue or a command
   line.

Also copy the **Merchant Token** from **Settings → Account Info → Your Merchant Token**.

### 2. Load the shell

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account-json>'
$env:AMAZON_CHAMADAS = 'on'
$env:AMAZON_LWA_CLIENT_ID = '<lwa-client-id>'
$env:AMAZON_LWA_CLIENT_SECRET = gcloud secrets versions access latest --secret AMAZON_LWA_CLIENT_SECRET --project <project-id> --account <your-gcloud-account>
```

- The client id is not secret. Find it under **Develop Apps → LWA credentials → View**, or in
  the functions codebase's deploy env file (`AMAZON_LWA_CLIENT_ID=`).
- The `gcloud` line stores the secret without printing it.

### 3. Dry run

```powershell
pnpm --filter @delfrance/amazon-app conta:autorizacao-manual --project <project-id> --conta <integracaoId> --vendedor <merchant-token> --sku <a-sku-of-the-conta>
```

1. The script prints the conta: name, active or not, whether its stored seller id equals the
   typed one, and what credential is stored.
2. Then it asks for the token. Paste it and press Enter. Nothing appears on screen.
3. Then it validates at Amazon and prints the plan. **Nothing is written.**

Leave out `--sku` only if no SKU is at hand. The output then says the seller id was not
confirmed.

### 4. Apply

Run the same command with `--apply` and paste the same token. Expect `GRAVADO`. Run it once
more if you like: it answers `JÁ GRAVADO` and writes nothing.

### 5. Clean up

```powershell
Remove-Item Env:AMAZON_CHAMADAS, Env:AMAZON_LWA_CLIENT_ID, Env:AMAZON_LWA_CLIENT_SECRET, Env:FIREBASE_SERVICE_ACCOUNT_PATH
```

Then clear the clipboard, or close the shell.

### 6. Check that the poll picked the conta up

The poll `pollAmazonOrders` runs at minutes 7, 22, 37 and 52. It writes one `evento: 'poll'`
line per conta per run.

```powershell
gcloud logging read 'resource.type=cloud_run_revision AND resource.labels.service_name=pollamazonorders AND jsonPayload.evento=poll' --project <project-id> --account <your-gcloud-account> --freshness 2h --limit 20 --format 'table(timestamp, jsonPayload.conta, jsonPayload.desfecho, jsonPayload.motivo, jsonPayload.enfileiradas, jsonPayload.paginas)'
```

- **Before the credential,** the conta's line read `recusa` / `credencial-ausente`.
- **After it,** expect `sucesso` (`enfileiradas` = the orders handed to the import) or
  `janela-vazia`.
- **The first successful run anchors the conta's poll cursor** `AMAZON_POLL_LOOKBACK_H` hours
  back (see below).

The imports themselves run on the reads queue `filaLeituraAmazon`, one `evento: 'pedido'` line
per order:

```powershell
gcloud logging read 'resource.type=cloud_run_revision AND resource.labels.service_name=filaleituraamazon AND jsonPayload.evento=pedido' --project <project-id> --account <your-gcloud-account> --freshness 2h --limit 50 --format 'table(timestamp, jsonPayload.conta, jsonPayload.codigo, jsonPayload.orderId)'
```

The poll's `amazonImportacaoParada` aviso for "sem credencial" resolves on its next clean run.

## The first look-back

**A conta's poll anchors its cursor once,** at its first lease: that run's start minus
`AMAZON_POLL_LOOKBACK_H` hours. The lease is taken only after the context loads, so the failing
"sem credencial" runs never anchored it. Those runs record their refusal with `cursorMs: null`
and nothing else.

**The look-back therefore starts when the credential lands.** Orders whose `lastUpdatedTime` is
older than the anchor are not listed. Import those one at a time (the ERP's manual import), or
re-bootstrap the conta's poll by the steps in `functions/DEPLOY.md` ("Re-bootstrapping a
conta's poll").

**Changing `AMAZON_POLL_LOOKBACK_H` after the first lease does nothing** for that conta.

## Output and exit codes

- **One line per fact,** prefixed `[conta:autorizacao-manual]`, in Portuguese. No line carries a
  token, the client secret, a seller id or the SKU.
- **The Amazon call lines** (JSON, `evento: 'chamada'`, `fluxo: 'autorizacao-manual'`) follow the
  app's redaction. A listings search keeps the SKU in its body excerpt, as every listings read
  does.
- **The evidence file:** `apps/amazon/out/<timestamp>-conta-autorizacao-manual-amazon[-dryrun].jsonl`
  (`out/` is gitignored). It holds an `inicio` line, one `resultado` line made of closed codes,
  then `concluido`, or `aborted` with the error's class only.

| Result                     | Meaning                                                                                                                      | Exit |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---- |
| `SIMULAÇÃO OK`             | Validated. `--apply` would write. Nothing was written.                                                                       | 0    |
| `GRAVADO`                  | The seller id (when the conta had none) and the credential were written.                                                     | 0    |
| `JÁ GRAVADO`               | The same token is already the conta's active credential for this seller. Nothing was written.                                | 0    |
| `RECUSADO` (configuration) | `AMAZON_CHAMADAS` is not `on`, or the LWA pair is missing or holds a stray space or newline. Nothing was read.               | 1    |
| `RECUSADO antes de pedir`  | No such Amazon conta, a **different** seller id stored on it, or another active conta holding this seller id.                | 1    |
| `FALHOU na Amazon`         | LWA refused the app pair or the token, the role is missing, Brazil is absent, or the SKU was not found. The line says which. | 1    |
| `NÃO GRAVADO`              | The guard refused at the commit point (something changed while you pasted), or the conta was deleted during the write.       | 1    |
| `token não lido`           | The prompt was cancelled, left empty, or stdin is not a terminal.                                                            | 1    |
| `erro inesperado`          | A bug or a Firestore failure. Only its class and code are printed.                                                           | 70   |

**An LWA refusal of the app pair raises no aviso here,** unlike the callback. The shell's pair
may just be a wrong paste, while the callback's pair is the deployed one.

## Replacing or rotating the token

- **Authorize again in Seller Central** and run the script with the new token: `--apply`
  replaces the stored credential. The output warns when the stored one is still active.
- **Revoke the old authorization** under **Develop Apps → Manage authorizations** once the new
  one works. An old token stays valid until it is revoked.
- **The LWA client secret's 180-day rotation is separate** from the seller's token. Rotate it,
  redeploy, then validate with a dry run of this script.
