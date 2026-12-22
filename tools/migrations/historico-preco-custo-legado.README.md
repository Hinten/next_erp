# `historico-preco-custo-legado` — keep the Flutter-era price history, then retire it (#649)

Converts every legacy `produtos/{id}/historicoDePrecos` and
`produtos/{id}/historicoDeCusto` row into a `historicoDeModificacoes` entry, then
deletes the legacy rows that were converted.

```bash
# 1. census: what is stored, what would convert, how deep each produto's history is
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id> --report-only

# 2. convert: dry-run (default), then write
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id>
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id> --apply

# 3. purge: census, dry-run, then delete. Only AFTER step 2's --apply is verified.
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id> --target purgar --report-only
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id> --target purgar
pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado --project <project-id> --target purgar --apply
```

`--target` takes one mode per run (`converter`, the default, or `purgar`). Both at
once is refused, because the purge must read entries the converter has already
committed. The JSONL is named after the mode (`…-historico-preco-custo-legado-converter.jsonl`,
`…-purgar.jsonl`).

## Why convert instead of just purging

The app's "Histórico de preço/custo" button (`ProdutoHistoryButton`) reads **only**
`historicoDeModificacoes`. Nothing in this repo has read or written the legacy
subcollections since #643/#645. So after the import, every Flutter-era price change
is invisible in the app, and the purge #649 originally described would delete it
outright. Owner decision (2026-12-02): convert first, and purge only what was
converted.

Facts from the legacy app (`.old`):

- **`historicoDePrecos`**: one row per lista per `Produto.save()`, with fields
  `listaDePrecoHistoricoOuterRef`, `valorOriginal` and `valorFinal` (either may be an
  explicit null) and `timestamp` (ms). Each row took its own `DateTime.now()`, so
  the rows of one save do not share a timestamp. The script converts **one entry per
  row** and never guesses which rows belonged to the same save.
  - ⚠️ Saves through `updateOnly` wrote no row at all: bulk change v2,
    recalcular preços, variation children and the Amazon import. Those changes were
    never recorded, so nothing can recover them.
- **`historicoDeCusto`**: the model and rules exist, but **no Flutter code writes
  it**. Expect a count near zero.
- **No duplicates**: Flutter never wrote `historicoDeModificacoes`, so converting
  cannot double anything.

## What a converted entry looks like

| field                           | value                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| doc id / `eventId`              | `legado-<colecao>-<legacyId>` (deterministic, so a re-run overwrites itself)                           |
| `path` / `subcolecao` / `docId` | the legacy row's own path, collection and id                                                           |
| `kind` / `campos`               | `update` / `['precos']` or `['custo']`                                                                 |
| `changes.precos`                | `{ old: {<listaId>: {valor}} or {}, new: {<listaId>: {valor}} or {} }`, with **only that row's lista** |
| `changes.custo`                 | `{ old: null, new: valor }`. The legacy row kept only the new cost, and nothing is inferred            |
| `timestamp`                     | the row's ms × 1000 (µs, the feed's unit)                                                              |
| `usuarioOuterRef` / `expiraEm`  | **absent**: unknown actor ("predates the field"), and kept forever like every `precos`/`custo` row     |

⚠️ **`subcolecao` names the legacy collection on purpose.** A converted `precos`
change holds one lista, not the produto's whole map. Restoring it from the
Modificações tab would write that one-lista map back as `precos` and **erase every
other lista's price**. `isRevertible` (`apps/web/lib/produtos/revert.ts`) allows
only `null`, `extraData` and `imposto`, so these entries show a disabled Restaurar
button. Never "fix" them to `subcolecao: null`. The feed labels them "Preço
(legado)" / "Custo (legado)".

## Verdicts

| verdict          | mode      | action                                                                               |
| ---------------- | --------- | ------------------------------------------------------------------------------------ |
| `convertido`     | converter | entry written (target absent or different)                                           |
| `ja-convertido`  | converter | target already identical, so nothing is written                                      |
| `purgar`         | purgar    | target is exactly the planned entry, so the legacy row is **deleted**                |
| `nao-convertido` | purgar    | no target yet, so the row is kept. Run the converter first                           |
| `divergente`     | purgar    | target differs from the plan, so the row is kept and **never** deleted               |
| `orfao`          | both      | the parent produto does not exist. The converter leaves it; the purge **deletes** it |
| `pulado`         | both      | unconvertible row, kept and logged with its reason (see below)                       |

`pulado` reasons:

- `fora-de-produtos`: the path is not `produtos/<id>/<colecao>/<id>`.
- `sem-dados`: the row is not an object.
- `lista-fantasma`: the lista ref is exactly
  `documents/listaDePrecos/documents/listaDePrecos/<id>`. The row records a change
  to a #803 **ghost** `precos` key, not to the lista's price. See below.
- `lista-invalida`: the lista ref is not `[documents/]listaDePrecos/<id>`, and is
  not the exact `lista-fantasma` shape either. A tripled prefix, another collection
  in between or an empty id lands here.
- `valor-invalido`: a value is present but is not a finite number.
- `sem-valores`: no value at all.
- `sem-mudanca`: both price sides are equal.
- `sem-timestamp`: `timestamp` is not an integer ms between 2000 and 2100. A value in seconds or µs is refused, never converted to the wrong date.

A `pulado` row under a live produto stays after the purge: it is the only copy of
whatever it holds, and it costs storage only. The produto delete cascade
(`onProdutoDeleted`) still sweeps it, because that cascade walks
`listCollections()` and does not need the schema.

### `lista-fantasma`: rows that record a price nothing read

`Produto.save()` writes one history row for each changed `precos` **key**. It
builds the lista ref from the key itself (`getReferenceFromId(<key>)`, then
`pathWithDocuments`). A bare-id key gives the normal `documents/listaDePrecos/<id>`.
A key that is itself a path gives the doubled shape. The only writer of path keys
is the legacy Mercado Livre `items_prices` handler, which wrote
`precos[tabelanormal_path]` (and the promotional tabela). That is the #803 ghost
key cleaned by `ml-precos-ghost-keys`: every legacy reader looked a price up by the
path's last segment, so nothing ever read it.

The last segment does name the lista. The **value** is the price Mercado Livre
reported, written only when it differed from the ERP's own price for that lista,
and `valorOriginal` is the previous ghost value. It never was that lista's price.
Converting these rows would mix ML-reported "changes" into the lista's history, so
they are skipped and kept like any other `pulado` row. They are never converted,
and the purge never deletes them, except as `orfao`. Owner decision, 2026-12-10.

The legacy app still writes this shape, so expect it on every import.

Measured on the rehearsal copy on 2026-12-10, `historicoDePrecos`: 86,392 rows,
**14,209 `lista-fantasma`** (every one of them the exact doubled shape, dated
2023-10 to 2026-11, naming 2 listas that also have correctly shaped rows),
**71,810 `convertido`**, 373 `orfao`, 0 `lista-invalida`.

## When to run it

**After the FINAL import, never before.** The rows exist in the new project only
once the export lands, and the legacy app keeps writing the source project until
the window switches it off (root `CLAUDE.md` rule 8 / ADR 0013). An earlier run is
superseded.

**It does not need the freeze.** Nothing in this repo reads or writes the legacy
rows, and no trigger listens on them or on `historicoDeModificacoes`. Both passes
can run after the apps are back on, outside the downtime budget. Until the
converter runs, the button simply shows no Flutter-era rows.

**Prerequisite:** the two migration-only key indexes, `historicoDePrecos(__name__ ASC)`
and `historicoDeCusto(__name__ ASC)` (COLLECTION_GROUP, in `key-walks.json` +
`firestore.indexes.json`), are deployed and READY. Probe them with
`node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id>`.
Without them, every page of 300 re-scans the whole group, and Enterprise bills
data scanned. #1896 deletes them after the cutover.

**Cost:**

- two collection-group walks by key;
- per page, two `getAll` point reads: the parent produtos (masked to one field, each
  read once per run) and the target entries;
- one write per converted row, one delete per purged row.

## Rule 7

Tier 0.

- **Converter:** the entry is derived from the legacy row alone, which nothing
  writes, and lands at an id no other writer uses (the trigger writes under
  CloudEvent ids).
- **Purge:** its check-then-delete has no race that matters. The only things that
  could move its inputs are the produto delete cascade, which removes the legacy row
  too, and the TTL policy, which never touches `precos`/`custo` entries because they
  carry no `expiraEm`.
- **Residual when run live:** a produto deleted between the run's existence read and
  its write leaves one invisible entry under a produto that no longer exists.

The purge deletes in one atomic batch per page. Each deleted row's **full data is
logged to the JSONL first**, so the `--apply` log is the backup of what was removed.
Keep it with the window's records.

## Known limit: the button shows the newest 100 entries

`ProdutoHistoryButton` reads `limit(100)` of a produto's `precos` entries, newest
first, then filters by lista. A produto with many listas and a long history may show
only its most recent legacy changes. `--report-only` prints the deepest produto and
how many produtos exceed 100 rows. Judge it from those numbers.

## Verifying a run

**On the rehearsal import, before the day:**

1. `--report-only`, and keep the output: the `pulado` breakdown, the `orfao` count,
   and the depth line. On the 2026-12-10 copy, `historicoDePrecos` read
   `convertido` 71,810, `pulado` 14,209 (all `lista-fantasma`) and `orfao` 373. A
   non-zero `lista-invalida` is a new shape: read its JSONL rows before converting.
2. Dry-run the converter, then `--apply` and time it.
3. `--report-only` again as the idempotence check: `convertido` must read **0**, and
   every convertible row reads `ja-convertido`.
4. In the app, open a produto with legacy rows → Preços → the history icon of one
   lista. The Flutter-era changes appear as old → new. In Modificações, those rows
   are labelled "Preço (legado)" and Restaurar is disabled.
5. `--target purgar --report-only`: `purgar` should equal step 3's `ja-convertido`,
   and `nao-convertido` and `divergente` should be **0**.

**After the final import:** repeat steps 2–5 for real, then
`--target purgar --apply`. Finally run `--target purgar --report-only` once more:
`purgar` and `orfao` must read **0**, and only `pulado` rows remain.

⚠️ **Staging does not need this.** Staging holds no legacy rows, and it is
disposable and re-seedable from `tools/test-fixtures`.

## Not done here

#649's **code half** is still open: delete
`packages/schemas/src/produto/collection/historicos.ts` and its registry entries,
regenerate both rulesets and snapshots, and remove the e2e helpers. This script
deliberately reads the legacy shape with its own readers, so that change can merge
before or after it runs.
