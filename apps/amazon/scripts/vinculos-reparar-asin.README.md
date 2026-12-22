# `vinculos:reparar-asin` (Amazon): re-point stale link ASINs

A one-time repair. For one Amazon conta it finds the link docs
(`produtos/<id>/prodAmazon/<id>`) whose stored `asin` differs from the ASIN Amazon shows today
for the same SKU, and writes Amazon's ASIN into them. Without `--apply` it only reads and
prints the plan.

## Why it exists

The stock and price flows share a listing gate (`lib/amazon/listings/gateListing.ts`). The
gate refuses a SKU when the link's ASIN and Amazon's BR summary ASIN are both present and
differ (`asin-divergente`), because the link might describe a different listing.

Amazon sometimes re-assigns the ASIN of a listing that has not changed: same SKU, same
creation date, same product type. The legacy app copied the BR summary's ASIN into the link
each time it read a listing. This app never does. So a link imported with an old ASIN is
refused on every run, and:

- its quantity on Amazon stays at whatever it last was (overselling, if the ERP has less);
- its price is never sent;
- **no aviso is raised**, because `asin-divergente` is not one of the refusals a person must
  fix (`estoque/motivosEstoque.ts`). The only sign is the daily reconcile's counter.

## What it decides, per link doc

The script asks the same shared gate, using the doc's stored ASIN. Only a gate refusal of
`asin-divergente` is repaired.

| Outcome                 | When                                                                                                                                                            | Written? |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `reparar`               | The gate refuses `asin-divergente`, and Amazon's BR summaries carry exactly ONE ASIN.                                                                           | yes      |
| `confere`               | The gate passes: the ASINs match, or Amazon shows none.                                                                                                         | no       |
| `nao-listado`           | Amazon has no listing for the SKU. This is checked first, as in the gate.                                                                                       | no       |
| `pai`                   | The SKU is a BR variation parent. This is checked first, as in the gate.                                                                                        | no       |
| `asins-multiplos`       | Two or more distinct BR ASINs. Which one is right is a person's call.                                                                                           | no       |
| `status-no-asin-antigo` | The produto has a `statusProdutosMarketplace` entry under `<integracaoId>_<old ASIN>`, which is the per-listing stock opt-out. Moving the ASIN would orphan it. | no       |
| `nao-lido`              | Amazon's listing could not be read: no path can carry the SKU, or a miss was left unconfirmed.                                                                  | no       |

A doc with no stored ASIN is counted (`sem ASIN guardado`) and left alone, because the gate
never refuses it on the ASIN.

The write changes the `asin` field **only**, on each planned doc:

1. The doc is read again, fresh.
2. The write goes ahead only if the doc still holds the planned SKU and the planned old ASIN.
3. The write is an `update(…, { lastUpdateTime })` on that read (root `CLAUDE.md` rule 7,
   tier 1).

If the doc changed since the plan, it reports `mudou`. If it is gone, `sumido`. If another
writer won the race, `conflito`. Nothing is retried; run the script again to re-plan from
what is stored at that point.

The doc id does not change. A legacy link doc's id is often its old ASIN, and that is fine:
nothing in the app looks a link up by ASIN.

## What it reads, and its cost

1. **Every link doc of the conta.** It uses the stock walk (both conta ref forms, 300 docs a
   page, the SKU alone), then one masked read (`sku`, `asin`) per doc kept. For about 10,700
   links that is roughly 21,000 small reads. A `--sku` run still walks every link of the
   conta.
2. **Amazon's live listing for every distinct SKU with a stored ASIN.** It uses the stock
   flows' batched read: `searchListingsItems`, 20 SKUs per call, paced 220 ms apart, plus a
   confirming `getListingsItem` for each miss. It asks for the summaries and the
   relationships only, never the quantity. For about 10,700 SKUs, that is around 540 searches,
   roughly 3 to 4 minutes. The whole plan must finish within 30 minutes, or the run stops and
   writes nothing.
3. **The produtos of the docs to repair**, masked to `statusProdutosMarketplace`.

⚠️ Do not run it between **06:40 and 07:30 UTC**. The daily stock reconcile
(`reconcileAmazonStock`, 06:44 UTC) walks the same links and spends the same
`searchListingsItems` budget. A 429 stops the run (`pausa`) and writes nothing.

## What it needs

1. **A service account of the target project**, set in the shell with
   `FIREBASE_SERVICE_ACCOUNT_PATH` (or `FIREBASE_SERVICE_ACCOUNT`). `--project` must equal its
   `project_id`, or the run stops before reading anything.
2. **Three variables, set in this shell only.** Never put them in `.env.local` or in any file.
   - `AMAZON_CHAMADAS=on`
   - `AMAZON_LWA_CLIENT_ID`
   - `AMAZON_LWA_CLIENT_SECRET`

   If any of them is missing, the run stops before reading anything.

3. **A connected conta**, with its credential and seller id.

## Running it (PowerShell, from the repository root)

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account-json>'
$env:AMAZON_CHAMADAS = 'on'
$env:AMAZON_LWA_CLIENT_ID = '<lwa-client-id>'
$env:AMAZON_LWA_CLIENT_SECRET = gcloud secrets versions access latest --secret <lwa-secret-name> --project <project-id> --account <your-gcloud-account>
```

1. **Dry run.** It writes nothing. Read the plan.

   ```powershell
   pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <project-id> --conta <integracaoId>
   ```

2. **Canary.** Repair one or two SKUs, then check them in the ERP's Amazon links tab and in
   Seller Central.

   ```powershell
   pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <project-id> --conta <integracaoId> --sku <sku> --apply
   ```

3. **Everything else.** Add `--apply` to the dry-run command. It plans again from scratch and
   then writes.
4. **Force the stock reconcile** (`functions/DEPLOY.md`, "Send all"), so the repaired listings
   get their quantity now rather than at the next 06:44 UTC run.

Close the shell afterwards, or remove the three variables with
`Remove-Item Env:AMAZON_CHAMADAS, Env:AMAZON_LWA_CLIENT_ID, Env:AMAZON_LWA_CLIENT_SECRET`.

⚠️ A repaired listing is unblocked for **price** too. If the price flow is on, its next run
sends these listings their ERP price.

### Output

- **The preamble:**
  - the project and the conta;
  - `SIMULAÇÃO` or `GRAVAÇÃO`;
  - the `--sku` count;
  - the read switch;
  - whether the LWA pair is complete (key names only).
- **The plan:**
  - the counts;
  - one `reparar <sku> <old> → <new>` line per doc to repair;
  - one `manter` line per doc kept for review (`nao-listado` is counted, not listed).
- **The Amazon call lines.** These are the app logger's JSON lines. They carry no token and no
  seller id.
- **The evidence file:** `apps/amazon/out/<timestamp>-vinculos-reparar-asin-amazon[-dryrun].jsonl`
  (`out/` is gitignored).
  - one `plano` line per doc repaired or kept: `produtoId`, `linkId`, `sku`, `asinAntigo`,
    then `asinNovo` or `motivo`;
  - with `--apply`, one `aplicacao` line per doc, with its `desfecho`. Each line is written
    and flushed to disk as soon as that doc settles, before the next doc is touched, so a run
    that stops midway still records every repair that landed;
  - a closing `concluido` line, or `aborted` with the error's class name and the outcome
    counts so far.

### Exit codes

- `0`: the plan was read in full. With `--apply`, every planned doc was also repaired.
- `1`: one of these happened:
  - a usage error;
  - a refused project;
  - a missing variable;
  - the conta could not be read (`NÃO LIDA — <token>`; the tokens are those of
    `pedidos-a-despachar.README.md`);
  - the plan stopped early;
  - with `--apply`, a planned doc was not repaired.
- `70`: an unexpected error. Only its class and code are printed.

## Rollback

The `--apply` evidence file lists each doc's `produtoId`, `linkId` and `asinAntigo`. To undo
one, write `asinAntigo` back into `produtos/<produtoId>/prodAmazon/<linkId>.asin`. The
listing then goes back to being refused as `asin-divergente`.
