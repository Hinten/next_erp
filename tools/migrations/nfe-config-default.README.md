# Migration: NF-e numbering to `nfeconfig/default` (`2026-12-nfe-config-default`)

Moves each filial's NF-e counters from the legacy document to
`filiais/{id}/nfeconfig/default` (create it, delete the legacy one, in one atomic
write), and touches nothing else.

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

| stored under `nfeconfig` (`default`) and `nfe` (legacy)                                         | verdict                 | effect                                                                                                   |
| ----------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| no `default`, exactly one valid produção document                                               | `copiar`                | **create** `default` with the same stored fields and **delete** the legacy document, in one atomic write |
| `default`, same four values as the legacy document                                              | `ja-igual`              | **delete** the legacy document only                                                                      |
| `default`, different values                                                                     | `diverge-do-legado`     | nothing, and it names the fields. Normal once the app has issued invoices                                |
| `default` and no legacy document left                                                           | `migrado`               | nothing. This is the finished move, and the idempotence                                                  |
| `default`, with several legacy documents                                                        | `sem-comparacao`        | nothing                                                                                                  |
| `default` that does not validate                                                                | `default-invalido`      | nothing. The services cannot read it: fix it by hand                                                     |
| no `default`, several legacy documents (a stray non-`default` doc in `nfeconfig` counts as one) | `varios-legados`        | nothing. It prints all of them; a person says which one counted                                          |
| no `default`, a missing or invalid field                                                        | `legado-invalido`       | nothing, and it names the field                                                                          |
| no `default`, `ambiente` is not produção (`'1'`)                                                | `ambiente-nao-producao` | nothing                                                                                                  |
| nothing at all                                                                                  | `sem-config`            | nothing. A filial that issues no invoices looks like this too                                            |
| an imported invoice of the same série is above the counter                                      | `contador-atrasado`     | nothing. Copying it would repeat a used number                                                           |
| someone created `default` between the read and the write                                        | `criado-por-outro`      | nothing. The other writer wins; run again to see what it wrote                                           |
| the legacy document changed or vanished after the read                                          | `legado-alterado`       | nothing. Run again                                                                                       |

"The same stored fields" means the ones `nfeConfigSchema` models. A field the
document does not have is not invented: the schema's defaults keep deciding it at
read time. A key the model does not have (the legacy ODM stored its own `docId`)
is listed as `left out`.

**It is a move.** The legacy document is deleted in the same atomic batch that
creates `default`, so nobody can later read an older number from it by mistake.
A legacy document that DIFFERS from an existing `default` is never deleted: which
number is right is a person's call. The deleted document's values are written
whole to the run's JSONL log, and the legacy project still holds the original.

**Race tier 1** (root `CLAUDE.md` rule 7), the native kind, twice: `create()`
fails when `default` exists (`criado-por-outro`), and the delete carries the
`updateTime` that was read, so a legacy document that changed in between is
never deleted (`legado-alterado`). The batch is atomic: either both happen or
neither does. It never updates.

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

4. **Run step 1 again.** It must say `0 with changes`, and every filial moved in
   step 3 must read `migrado`.

Each run writes its JSONL log to `tools/migrations/out/` (gitignored).

## Verification

- The second dry run reports 0 changes, and `migrado` for every moved filial.
- `filiais/{id}/nfe` is empty for every moved filial.
- The filial's "Configurações NFe" tab no longer says that the filial has no
  `nfeconfig/default` document.
- The first invoice takes `numeracao_atual + 1` in the same série.

To reverse a wrong move **before any invoice was issued**, a person corrects
`filiais/{id}/nfeconfig/default` in the app's NF-e config, using the values the
JSONL log recorded for the deleted document (its `change` line with field
`(document)`). After the first invoice, never delete `default`.
