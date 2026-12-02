# `cliente-ultima-modificacao` — give every cliente the key its list sort needs

Writes `ultimaModificacao` on every `clientes/{id}` document that is **missing
the key**, so none is hidden by the `/clientes` default sort (#2265).

```bash
# dry-run (default) — counts per action, logs every doc it WOULD touch, writes nothing
pnpm --filter @delfrance/migrations migrate:cliente-ultima-modificacao --project <project-id>

# write
pnpm --filter @delfrance/migrations migrate:cliente-ultima-modificacao --project <project-id> --apply

# idempotence check — must report 0 missing the key
pnpm --filter @delfrance/migrations migrate:cliente-ultima-modificacao --project <project-id>
```

It is the produto backfill (#1213) run over `clientes`: same walk, same pure
plan, same guarded write. The code lives in
`src/2026-08-produto-ultima-modificacao/` (`runUltimaModificacao('clientes')`),
and `src/2026-12-cliente-ultima-modificacao/migrate.ts` is only its entrypoint.
Everything in [`produto-ultima-modificacao.README.md`](produto-ultima-modificacao.README.md)
under _What it changes_, _Why a full walk_ and _Concurrency_ holds here word
for word, with `clientes` for `produtos`.

## Why it is needed

`clienteMeta.defaultQuery` orders by `ultimaModificacao desc` with a classic
query, and so does the TableView update monitor. A classic `orderBy`
**silently leaves out every document missing the ordered field** — no error,
no empty state, just rows that are not there. A stored `null` is fine; only an
absent key hides a row.

The legacy Flutter `Cliente` model (`.old/packages/clientes/lib/src/models.dart`)
has **no `ultimaModificacao` at all** — only `timestamp`, defaulted to
`DateTime.now()` in its constructor and written as **milliseconds** by
`maybeDateTimeToJson`. So every cliente the legacy app wrote arrives without
the key, and `/clientes` shows only the clientes this app has written since.

The throwaway migration rehearsal (#1208) showed exactly that: the imported
`clientes` were all there, and `/clientes` listed none of them. The console
looked fine because a pipeline `.sort()` **keeps** documents without the
field — it is the classic `orderBy` that drops them.

`clienteSchema.ultimaModificacao` is already `.nullable().default(null)`
(pinned by `defaultQuery.sortKeyPresence.test.ts`), so every write from this
app carries the key. This script repairs the imported rows.

## What it writes

| key on the doc                       | action                                               |
| ------------------------------------ | ---------------------------------------------------- |
| present — any value, `null` included | skip (keyed on `'ultimaModificacao' in data`)        |
| absent, `timestamp` a finite number  | `ultimaModificacao = timestamp` (ms → ms, no change) |
| absent, `timestamp` anything else    | `ultimaModificacao =` one per-run clock              |

Using the cliente's own `timestamp` keeps the real relative order instead of
stacking every row at the migration instant.

⚠️ **The fallback is the run clock** — decided in review for #2265, as the
produto precedent. Those rows sort to the **top** of `/clientes` and show the
cutover date. The alternative, a fixed old epoch, would sink them to the bottom
but render a 1970 date in the _Última modificação_ column. The branch is rare:
the Flutter constructor always set `timestamp`, so it catches only clientes
written by some other path or with a non-numeric (e.g. ISO-string) `timestamp`.
The dry-run log shows each one with its `to` value — the run clock is printed
on the first line, so they are easy to count.

Only the one key is written, as a field-level `update` guarded by the
snapshot's `lastUpdateTime` (root `CLAUDE.md` rule 7, tier 1), so a concurrent
writer's fields are never touched and a cliente changed since the read is a
logged `skip`, not an overwrite.

## ⚠️ Why the timing is load-bearing

- **Inside the cutover window, after the Phase 2 import.** Until the window
  switches it off, the legacy app is the only live writer on the source project,
  and every cliente it creates arrives without the key. A run before the import
  — or before the legacy app is off — is a **rehearsal** and gets superseded.
  Root `CLAUDE.md` rule 8 / ADR 0013.
- **A Firestore import fires no triggers**, so nothing stamps the key on arrival.
- **Before operators get the new app**, or `/clientes` opens empty on day one.
- **No index to deploy.** `clientes (ultimaModificacao DESC)` (the list) and
  `clientes (__name__ ASC)` (this walk's key index, `key-walks.json`) are both
  already declared in `firestore.indexes.json`.

The pass is **idempotent and re-runnable**: the only write branch needs the key
absent and creates it, so a second run changes nothing. An early run is harmless,
just unfinished.

## Cost

One full pass over `clientes` per run — Firestore cannot filter on a missing
field, so every cliente is read and inspected (Enterprise bills data scanned).
It pages by document id, 300 per page, projected to the two keys the plan reads
(`.select('ultimaModificacao', 'timestamp')`), so the large cliente fields —
the embedding vectors among them — are never transferred.

#1559 (sweeping the embedding vectors off `clientes`) runs over the same
collection in the same window. Back to back is fine, in either order: neither
touches the other's keys. Run them one after the other rather than at once:
a cliente the other sweep writes after this walk read it fails this script's
tier-1 guard and becomes a `changed-since-read` skip — harmless, but the re-run
then has work left.

## Verifying

1. Dry-run and read the summary line: `<n> missing the key, <m> already had it`.
2. `--apply`, then **re-run the dry-run**. A converged collection reports
   `0 missing the key` — the idempotence check, not a formality. A non-zero
   `changed or deleted since read` on the apply run means another writer was
   live; the re-run settles those clientes.
3. In the console's query editor this must return `0`:

   ```js
   db.pipeline()
     .collection('clientes')
     .where(not(exists(field('ultimaModificacao'))))
     .aggregate(countAll().as('total'));
   ```

4. In the app: `/clientes` lists the imported clientes, newest first, and a
   cliente edited in the app moves to the top.

Rehearse it on the throwaway test project first — that project has the exact
symptom today.
