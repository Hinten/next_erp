# Migration: ML `lastMarketplaceUpdate` backfill (`2026-08-ml-lastmarketplaceupdate`)

Lowers `pedidos/{id}.lastMarketplaceUpdate` to the TRUE Mercado Livre order
clock, the max `last_updated` of the pedido's `orderML` mirrors. Part of #791
(#897 step 4).

```bash
pnpm --filter @delfrance/migrations migrate:ml-lastmarketplaceupdate --project <id>
pnpm --filter @delfrance/migrations migrate:ml-lastmarketplaceupdate --project <id> --apply
```

Files: `src/2026-08-ml-lastmarketplaceupdate/transform.ts` holds the decision,
the grouping and the key range, and is pure. `backfill.ts` does the I/O.
`transform.test.ts` and `backfill.test.ts` test them, the second against an
in-memory Firestore.

## Why it is mandatory

`lastMarketplaceUpdate` is meant to be the marketplace event-clock watermark.
Ten of its twelve historic write sites stamped it with `nowUs`, a wall clock.
A wall clock is always later than the `order.last_updated` the field should
hold. #791 makes the field truthful going forward and reads it as the guard
on the estado downgrade, the promotion and the frete stamps
(`payloadNaoEhAntigo`). Any pedido still carrying a wall clock therefore drops
a late but genuine payload, such as a `cancelled`, as "stale".

## What it decides

For each root pedido with at least one `pedidos/{id}/orderML/{orderId}`
mirror, everything is compared in microseconds. The stored value goes through
`coerceToMicros`, which also reads a legacy millisecond number. The mirrors'
max goes through `coerceToMillis` and is then multiplied by 1000, because the
mirror schema declares milliseconds.

| state                                         | verdict          | effect                                       |
| --------------------------------------------- | ---------------- | -------------------------------------------- |
| the pedido does not exist (orphan mirror)     | `pedido-ausente` | `skip` line, no write                        |
| no mirror carries a readable `last_updated`   | `sem-espelho`    | nothing, silently                            |
| stored equals the mirrors' max, to the µs     | `igual`          | nothing (this is the idempotence)            |
| stored is BELOW the max                       | `mais-antigo`    | `skip` line. Never raised: not the pollution |
| stored is ABOVE the max, or absent/unreadable | `gravar`         | write the max                                |

The write is the same as before the rewrite: one field, `lastMarketplaceUpdate`,
set to the mirrors' max in µs, only on a `gravar` verdict. The only new
JSONL lines are the `pedido-ausente` skips (the old pedido walk never reached
an orphan mirror) and the "changed since read" skips described below.

## How it reads: the walk starts at `orderML`

Only a pedido with a mirror can change, so the script never reads a non-ML
pedido. It does three things:

1. It walks `collectionGroup('orderML')` by document key, projected to
   `last_updated`. The walk rides the declared `orderML(__name__ ASC)`
   COLLECTION_GROUP index, the same one `2026-09-ml-cliente-fork-audit` uses.
   That index is listed in `key-walks.json`, verified on staging under #1895,
   and deletes with the migration-only set in #1896.
2. It keeps only mirrors at exactly `pedidos/{id}/orderML/{orderId}`, which is
   the population the old root-`pedidos` walk covered. It groups them by pedido.
   A pack's mirrors can straddle a page boundary, so the last group of a page
   carries over and closes only when the next pedido appears, or at the end
   of the walk.
3. It reads each page's completed pedidos in one `getAll`, masked to
   `lastMarketplaceUpdate`.

The previous version walked every pedido unprojected and awaited one
`pedidoRef.collection('orderML').get()` per pedido, in sequence. Its time
tracked the total pedido count. Worse, Enterprise has no COLLECTION-scope
`orderML` index, so nothing proves that per-parent query is bounded to its
parent.

## Rule 7: every write is re-derived in a transaction (tier 1, OCC; inventory class A)

The value depends on two kinds of documents, the pedido and its mirrors. The
live import (`orderPedidoTx.ts`) can advance a mirror to a new clock `L2`
without writing the pedido. It does that whenever the stored value is a
polluted wall clock already above `L2`, which describes this script's whole
target population. A `lastUpdateTime` precondition on the pedido alone would
therefore pass and store the older max `A < L2`, lowering the watermark below
the truth.

So, under `--apply`, every `gravar` verdict is decided again inside
`db.runTransaction` from two reads:

- `tx.getAll(pedidoRef, { fieldMask: ['lastMarketplaceUpdate'] })`;
- `tx.get` of the pedido's mirror key range on the same collection-group
  index: `orderBy(documentId()).startAt('pedidos/{id}').endBefore('pedidos/{id}/orderMM/_')`.
  The range also covers a mirror created after the walk.

Only the in-transaction verdict is written. A concurrent import either makes
OCC retry the callback against fresh state, or the fresh verdict is no longer
`gravar`. In that second case the JSONL gets
`skip … changed since read — re-derived in the transaction as '<kind>'`.
Lines are written from the verdict the transaction returns, in input order,
after the page's pool settles, never from inside the callback. Up to 16
transactions run at once (`emPiscinaOrdenada`), each on a distinct pedido.
After the first failure no new transaction starts, everything already settled
is logged, and the error is rethrown. The runner then writes its `aborted`
record, whose `committedWrites` counts these transaction commits.

A dry-run opens no transaction. It logs the verdict computed outside.

## When to run it

It must finish before Phase 4 step 1 of ADR 0013, when the drain valve is
flipped off and the notification replay starts. The replay is the largest
burst of late payloads this field will ever see, and a pedido still carrying
a wall clock drops them.

Running in Phase 2 is the least contended choice: after the import, and
before Phase 3 deploys the functions and re-registers the webhooks, nothing
else writes these documents. The old header said to run "after deploying the
fixed functions". That ordering protected the legacy project, where the old
code kept re-polluting the field. In the new project only the fixed functions
ever run. #1208 currently lists the script in Phase 3 after step 1. Thanks to
the transaction that placement is also safe, and so is a staging rehearsal
against live functions. Which phase it goes in is the window owner's call.

Order within the window:

1. Dry-run, then read the JSONL. Expect `change` lines (the pollution being
   corrected), a few `mais-antigo` and `pedido-ausente` skips, and no errors.
2. `--apply`.
3. Dry-run again as the idempotence check. It must report `0 with changes`.
   The only skips left are `mais-antigo` and `pedido-ausente`, plus any pedido
   a live import advanced in the meantime.

## Reading the summary

`docsScanned` now counts ML pedidos decided, meaning distinct root pedidos
with at least one mirror — including orphan mirror parents (`pedido-ausente`:
the mirror exists, the pedido does not), which are logged as skips. It no longer counts every pedido, because the walk
never reads the others. The script also prints
`orderML lidos=N (fora de pedidos/{id}: K) pedidos ML decididos=P alterados=C`.
Compare `P` across runs, not with the size of `pedidos`.

## Cost (production ≈ 3.74M docs; neither number is measured)

Let M be the number of `orderML` documents (plausibly 50k–300k) and C the
number of `gravar` pedidos (at most the ML pedidos with a mirror, plausibly
10k–100k).

- Walk: about M/300 page queries plus as many `getAll` RPCs, sequential, at
  roughly 100–300 ms each. That is about 1–10 min per pass. Read units cover
  the projected mirrors plus the masked ML pedidos: cents.
- Apply: C transactions of about 3 round trips each, 16 in flight. At 50k,
  that is about 3–8 min. Writes are C single-field updates: cents.
- Before the rewrite: P (all pedidos) sequential per-pedido subcollection
  queries, 50 min to 9 h per pass if each query is bounded to its parent, and
  far worse if Enterprise scans the group per call.

## Needs a staging measurement before the window

- The in-transaction key range is assumed to read only the pedido's own index
  rows on the `orderML(__name__)` COLLECTION_GROUP index, the same mechanism
  that bounds the walk's `startAfter` cursor. Confirm on staging with query
  explain that one call reads about k index rows (k = the pedido's mirror
  count), not the group.
- The walk and apply timings above.
- One `--apply` rehearsal on staging, not just the explain. It confirms that
  Enterprise accepts a projected collection-group key-range query inside
  `runTransaction`, and shows the real contention and `ABORTED` behaviour at
  16 in flight. One rejected transaction aborts the whole run, so a high
  rejection rate would show up here, not in the window.

## A commit whose response is lost

If a transaction commits but its RPC then rejects (the commit response is
lost), the write has landed, no JSONL line records it, and the run aborts on
that rejection. That is safe. The write is the correct value, the runner's
`aborted` record says the run is idempotent, and a re-run reads that pedido as
`igual`. Only the JSONL undercounts that one pedido.
