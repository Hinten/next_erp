# `vinculos:apagar-sem-listing` (Amazon): delete links to listings that no longer exist

A one-time cleanup. For the product families you name, it finds the Amazon link docs
(`produtos/<id>/prodAmazon/<id>`) whose SKU Amazon has **no listing** for, copies each one into
a file and deletes it. Without `--apply` it only reads and prints the plan.

It changes nothing on Amazon, and nothing on the produto: only the link doc goes.

## Why it exists

The legacy app kept some links after their listing was deleted on Amazon, and the cutover
imported them. Every price run and every daily stock reconcile reads them again, gets a 404,
and counts them `nao-listado`. The ERP has no screen that removes an Amazon link.

## What it decides, per link doc

| Outcome          | When                                                                                                           | Deleted? |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | -------- |
| `apagar`         | Amazon has no listing at all for the SKU (the search missed it and a GET answered 404).                        | yes      |
| `usado-pelo-erp` | The link holds a stock or price outcome, a listing draft or a publication: this ERP used it. A person decides. | no       |
| `copia-inexata`  | The doc holds a value a JSON copy cannot keep, so it could not be put back.                                    | no       |
| `listado`        | Amazon has a listing for the SKU, even one not shown in Brazil.                                                | no       |
| `nao-lido`       | Amazon could not be asked about the SKU.                                                                       | no       |
| `familia-viva`   | The parent's own link, while any other link of the family is kept.                                             | no       |

⚠️ **The control.** A wrong seller, marketplace or credential would also answer 404 for
everything. So before judging a family, the script asks Amazon for up to 20 other SKUs of the
conta. If Amazon shows none of them, the run stops and deletes nothing.

The delete, one doc at a time, children before the parent:

1. The doc is read again, whole. If it changed since the plan, it is `mudou`; if it is gone,
   `sumido`.
2. Its full content is written to the evidence file and flushed to disk.
3. It is deleted only if nobody wrote it since step 1 (`lastUpdateTime`, root `CLAUDE.md` rule
   7, tier 1); otherwise it is `conflito`.

A parent whose children did not all go is `familia-incompleta` and stays. Nothing is retried:
run the script again to plan again.

Past orders are not affected: a stored order keeps the produto its lines were bound to.

## What it reads, and its cost

- Firestore: the families' own produtos and link docs, plus one page (300 docs, the SKU alone)
  of the conta's links for the control. Never the whole conta.
- Amazon: one search per 20 SKUs, plus one GET per missing SKU. Reads only.

⚠️ Do not run it between **06:40 and 07:30 UTC**: the daily stock reconcile spends the same
Amazon budget.

## Running it (PowerShell, from the repository root)

It needs the same service account and the same three variables as
[`vinculos:reparar-asin`](vinculos-reparar-asin.README.md) ("What it needs"), set in this shell
only.

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account-json>'
$env:AMAZON_CHAMADAS = 'on'
$env:AMAZON_LWA_CLIENT_ID = '<lwa-client-id>'
$env:AMAZON_LWA_CLIENT_SECRET = gcloud secrets versions access latest --secret <lwa-secret-name> --project <project-id> --account <your-gcloud-account>
```

1. **Dry run.** `--familia` is the SKU on the parent product's own link, and may be repeated.

   ```powershell
   pnpm --filter @delfrance/amazon-app vinculos:apagar-sem-listing --project <project-id> --conta <integracaoId> --familia <parent-sku>
   ```

   Read the list: every line should be `apagar`, and the control should show most of its SKUs.

2. **Delete.** Add `--apply` to the same command. It plans again from scratch, then deletes.

3. **Keep the evidence file** (its path is printed): it is the only copy of what was deleted.

Close the shell afterwards, or remove the variables with
`Remove-Item Env:AMAZON_CHAMADAS, Env:AMAZON_LWA_CLIENT_ID, Env:AMAZON_LWA_CLIENT_SECRET, Env:FIREBASE_SERVICE_ACCOUNT_PATH`.

### Verification

Run the dry run again: with every link of a family gone, it refuses that family with
`sem-vinculo`. The next price run counts that many fewer `nao-listado`.

### Exit codes

- `0`: the plan was read in full. With `--apply`, every planned doc is gone.
- `1`: a usage error, a refused project or `--familia`, a missing variable, a conta that could
  not be read, no control listing, or a planned doc not deleted.
- `70`: an unexpected error. Only its class and code are printed.

## Rollback

The evidence file is `apps/amazon/out/<timestamp>-vinculos-apagar-sem-listing-amazon.jsonl`
(`out/` is gitignored). Each `copia` line holds `produtoId`, `linkId` and the doc's whole
content in `dados`. To put one back, create `produtos/<produtoId>/prodAmazon/<linkId>` with that
`dados`. If the product is listed on Amazon again, link it from the ERP instead: the old doc has
nothing the new link needs.
