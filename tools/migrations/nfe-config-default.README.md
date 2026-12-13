# Migration: NF-e numbering to `nfeconfig/default` (`2026-12-nfe-config-default`)

Copies each filial's NF-e counters from the legacy document to
`filiais/{id}/nfeconfig/default`, and touches nothing else.

The legacy app saved the counters in a document with an **auto-generated id**
under `filiais/{id}/nfe`, and read them with `documents.first()`.

⚠️ **The collection is `nfe`, not `nfeconfig`.** The Dart accessor is named
`nfeconfig`, but `NFE_CONFIG_COLLECTION` in
`.old/packages/nfe_client/lib/src/models.dart` points at `nfe` (so does
`legacy-rules-coverage.md`). The first version of this script read only
`nfeconfig` and reported every real filial `sem-config` on 2026-12-13.

The new
services read one path only, `nfeconfig/default`
(`packages/integrations/nfe/src/numeracao/firestore-adapter.ts`, the NF-e config
panel in `apps/web`). So after the import every filial looks unconfigured and
nothing can be issued, although the numbering is right there under another id.

⚠️ **It never chooses a number.** It copies the one stored value, or it writes
nothing and says why. A wrong counter means a rejection for a repeated number, or
a gap in the série.

## When

A person runs it, **after the cutover night has finished and before the first
invoice**. It is deliberately not a step of `src/cutover/plano.ts`: the point of
the run is that someone reads the numbers and compares them.

- **After the import**, because the import is what brings the legacy documents.
- **After `nfe-totais`** (a step of the night), because that pass fills
  `nfev4.filialId`, which the cross-check below queries by. Run it earlier and
  every filial reads `NOT VERIFIED`.
- **Before the first invoice**, because without `default` there is no invoice.
- **Never against the legacy project.** Its app would see two documents and keep
  reading whichever comes first.

## What it decides

| stored under `nfeconfig` (`default`) and `nfe` (legacy)                                         | verdict                 | effect                                                                      |
| ----------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------- |
| no `default`, exactly one valid produção document                                               | `copiar`                | **create** `default` with the same stored fields; the legacy document stays |
| `default`, same four values as the legacy document                                              | `ja-igual`              | nothing. This is the idempotence                                            |
| `default`, different values                                                                     | `diverge-do-legado`     | nothing, and it names the fields. Normal once the app has issued invoices   |
| `default`, with no legacy document or with several                                              | `sem-comparacao`        | nothing                                                                     |
| `default` that does not validate                                                                | `default-invalido`      | nothing. The services cannot read it: fix it by hand                        |
| no `default`, several legacy documents (a stray non-`default` doc in `nfeconfig` counts as one) | `varios-legados`        | nothing. It prints all of them; a person says which one counted             |
| no `default`, a missing or invalid field                                                        | `legado-invalido`       | nothing, and it names the field                                             |
| no `default`, `ambiente` is not produção (`'1'`)                                                | `ambiente-nao-producao` | nothing                                                                     |
| nothing at all                                                                                  | `sem-config`            | nothing. A filial that issues no invoices looks like this too               |
| an imported invoice of the same série is above the counter                                      | `contador-atrasado`     | nothing. Copying it would repeat a used number                              |
| someone created `default` between the read and the write                                        | `criado-por-outro`      | nothing. The other writer wins; run again to see what it wrote              |

"The same stored fields" means the ones `nfeConfigSchema` models. A field the
document does not have is not invented: the schema's defaults keep deciding it at
read time. A key the model does not have (the legacy ODM stored its own `docId`)
is listed as `left out`.

**Race tier 1** (root `CLAUDE.md` rule 7), the native kind: the only write is
`create()`, which fails when the document exists. It never updates or deletes.

## The cross-check

For every counter that is in use or about to be, the script reads that filial's
imported invoices (`nfev4`) numbered from 50 below the counter upwards, at most
200 of them, and keeps the ones of the same série.

| line                                          | meaning                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `OK: the highest imported invoice … is N`     | the last invoice carries exactly the counter's number                                       |
| `OK: no imported invoice … above the counter` | the last invoice is a little below it: a rejected or inutilizada number explains this       |
| `⚠️ COUNTER BEHIND`                           | a higher number is already used. The copy is refused                                        |
| `⚠️ NOT VERIFIED`                             | the invoices cannot answer. **This is not an OK.** The copy still runs, so check it by hand |

What it cannot see:

- **An invoice issued in the legacy app after the export.** It is not in the copy.
  This is why the last step is always a person looking at the legacy app.
- A note without `filialId`: one with no authorized XML, or whose CNPJ matches no
  filial or more than one.
- A série whose invoices come after 200 invoices of another série of the same
  filial with bigger numbers. That reads `NOT VERIFIED`.

**Cost.** One query per filial on the existing `nfev4 (filialId, numeracao)`
index, bounded to 200 documents, plus one small read each of `nfeconfig` and `nfe`. Firestore
Enterprise bills the data scanned, and projection does not reduce it, so the
bound is what matters. ⚠️ Not measured on the real data. If that index were not
READY the query would still answer, by scanning the whole `nfev4` collection
group once per filial: slow, not wrong.

## Running it

`--project` is required, never inferred, and matched against the service account.
Dry run by default. Agents never run it against production.

1. **Dry run.** Writes nothing.

   ```powershell
   pnpm --filter @delfrance/migrations migrate:nfe-config-default --project <new-project-id> --service-account <path-to-its-key.json>
   ```

   Per filial it prints the stored `serie`, `numeracao_atual`, `idLote` and
   `ambiente`, the cross-check, and what it would create with the number the
   next invoice would take. The list at the end is what needs a person.

2. **Compare.** For every filial, open its last invoice in the legacy app. Its
   série and number must be the printed `serie` and `numeracao_atual`. If the
   legacy number is higher, do not apply: resolve that filial first.

3. **Apply.**

   ```powershell
   pnpm --filter @delfrance/migrations migrate:nfe-config-default --project <new-project-id> --service-account <path-to-its-key.json> --apply
   ```

4. **Run step 1 again.** It must say `0 with changes`, and every filial copied in
   step 3 must read `ja-igual`.

Each run writes its JSONL log to `tools/migrations/out/` (gitignored).

## Verification

- The second dry run reports 0 changes.
- The filial's "Configurações NFe" tab no longer says that the filial has no
  `nfeconfig/default` document.
- The first invoice takes `numeracao_atual + 1` in the same série.

There is nothing to undo: the legacy document is never changed. To reverse a
wrong copy **before any invoice was issued**, a person deletes
`filiais/{id}/nfeconfig/default`. After the first invoice, never delete it.
