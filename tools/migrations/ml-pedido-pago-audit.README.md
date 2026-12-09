# Audit: ML pedidos at `pago` without approved payments (#791)

**Status: AUDIT ONLY — this script has no `--apply` path and never writes.**

## Why

Until #791, the Mercado Livre order import's primary `pago` advance summed
**every** pagamento regardless of status (`orderImport.ts`'s `sumAllValores`).
A **rejected** payment therefore counted toward the total, so a pedido could
reach `pago` unpaid — and `pago` authorizes dispatch and NF-e emission.

The fix makes the advance approved-only, but it is **one-way**: pedidos already
at `pago` do not self-correct. This report finds them so a human can decide,
one by one, what each one should be.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:ml-pedido-pago --project <project-id>
```

Output: `tools/migrations/out/<timestamp>-ml-pedido-pago-audit-dryrun.jsonl`,
one line per flagged pedido, plus a per-`kind` count on stdout.

Run it **twice**: once on production before the fix merges (the baseline), and
again after the deploy has soaked. `never-covered` must not have grown.

### Comparing runs

Both runs must use the **same ML matcher**. A pedido is ML when the shared
conta-ref reader `contaIdFromRef` (`@delfrance/schemas`) reads its
`integracaoPedidoOuterRef` as a top-level Mercado Livre `integracao` doc
(`detectarPedidoMl` in `predicate.ts`). Earlier versions of this script matched
only the two exact spellings `documents/integracao/<id>` and `integracao/<id>`,
so a ref with a leading or trailing slash (or doubled slashes) was silently not
ML. No such value is known on this field — the schema accepts only the canonical
form and every writer stores it — but nothing had ever counted.

Each run therefore prints a second stdout line, the number of ML pedidos at
`pago` matched **only** through that tolerance (`grafia tolerada`), and each
JSONL row carries `refGrafiaExata`. When the count is **0**, a baseline taken
with the old matcher is comparable. When it is not, re-take the baseline with
this version before reading "`never-covered` did not grow".

Staging first, to confirm the walk works. Credentials come from
`FIREBASE_SERVICE_ACCOUNT` / `FIREBASE_SERVICE_ACCOUNT_PATH` (the script loads
`.env.local`) or `--service-account <path>`. `--project` is required and never
inferred.

## Reading the output

| `kind`                | What it means                                                                                                                                                                              | What to do                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `never-covered`       | Even summing every pagamento regardless of status falls short. Either the advance was wrong from the start (the defect), or `valorCobrado` was raised afterwards by a frete re-conference. | Judge from `valorCobrado` / `somaTodos` / `deficit` on the row. This is the count that must not grow after the deploy. |
| `refunded-after-pago` | Sum-of-all covers it, approved-only does not — a refund, chargeback or rejection landed **after** the advance.                                                                             | Usually not a defect: the advance may well have been correct when it happened. A business decision.                    |

There is deliberately **no third kind** for "`valorCobrado` was raised". It is
not decidable from the document as it stands — it needs the value the threshold
had at advance time, and nothing records that. Every row carries the numbers so
a human can tell the two apart, rather than a script putting a confident label
on a guess.

Also on each row:

- **`fonte`** — `pagamentos` (this app), `pagamento` (legacy Flutter, singular),
  or `ambos`. Both paths are read and unioned by pagamento id. Reading only the
  plural path would report a **false positive** on every pedido whose payments
  came from the Flutter app.
- **`orderIds`** — from the pedido's `orderML` mirror, so each row is a link you
  can open in Mercado Livre. Only the ML import writes that collection, so a
  non-empty mirror also confirms the pedido really is ML-sourced.
- **`ultimaModificacao` vs `lastMarketplaceUpdate`** — a row where the first runs
  well ahead of the second is a pedido a human touched. That is the exact class
  whose ML sync the retired clock gate used to block, so these come free in the
  same pass and size #791's blast radius.

## Cost

Three reads, and no per-pedido payment read. The numbers were measured on
`migracacao-teste` (Enterprise, 171,976 pedidos) on 2026-12-03 by `medir:pedidos`
([`medir-caminhadas-pedidos.README.md`](medir-caminhadas-pedidos.README.md)).

1. **The `pago` set, once, unpaged:** `where('estado','==','pago')`, projected.
   56,125 pedidos (14 MiB of fields) in 6.4 s, none at another estado. Its plan
   was not captured: the probe's plan proxy holds full documents and skips sets
   over 50,000 rows. So whether it rides the declared `pedidos (estado ASC)` is
   unmeasured. At worst it scans `pedidos` once, which is what the key walk it
   replaces did on every run. It is **unpaged on purpose**. Enterprise omits the
   implicit trailing `__name__`, so no estado index is in key order, and a
   key-ordered _page_ of this query would re-sort the whole `pago` range on every
   page. Its limit is Enterprise's 128 MiB per-query memory. The projected read
   fit, but the probe's full-document plan of a 37,062-row subset was refused
   (`RESOURCE_EXHAUSTED`). So keep the projection. If this read is ever refused,
   read it in key ranges.
2. **One key walk of each payments collection group**, `pagamento` then
   `pagamentos`, projected to `id`, `valor` and `status_pagamento`, on the
   declared migration-only collection-group key indexes (listed in
   [`key-walks.json`](key-walks.json)), joined to the candidates in memory. On
   `migracacao-teste` the `pagamentos` group holds 189,378 documents. The walk
   uses pages of 1000, because a walk is latency-bound (the probe measured about
   400 ms a page at both 300 and 1000).
3. **`orderML`, for flagged rows only** (61 on `migracacao-teste`).

⚠️ **Do not go back to reading each candidate's payments directly.** On
Enterprise, a per-pedido read such as `pedidos/{id}/pagamentos` `.get()` is
**not** bounded by its parent. It rides the collection-group key index and scans
the whole group: 189,378 index rows (65.4 MiB, 16,738 read units) to return one
payment. The previous version made two such reads per ML candidate (37,408 of
them). That is why its run on 2026-12-03 took 2 h 49 min and scanned at least 626
million read units. A pool of 16 would have cut that to about 13 minutes with
the same scan. The two walks read every payment once.

Each `orderML` read in step 3 also scans its whole group (50,471 rows, 3,205
read units). That is acceptable for a few dozen rows. If the row count ever
reaches the thousands, walk that group too.

**Phase 0 runs on the legacy Standard project.** There, the `pago` read rides
the automatic single-field index. A collection-group walk ordered only by key is
believed to be served by Standard's built-in key order, but that is unverified
here. Standard refuses a missing index loudly with `FAILED_PRECONDITION`, so the
worst case is a failed run, never a silent scan.

**The output does not change.** Candidates are sorted into document-key order,
and each pedido's payments are unioned exactly as the per-pedido read did it.
So on unchanged data the JSONL is identical, byte for byte. The runner's
`scanned` count now means the documents read: the `pago` set plus both payment
groups, no longer every pedido. Progress lines print after the `pago` read,
every 50 pages of each walk, and at the end of each walk.

Both reads are **projected**. The pedido read keeps the five fields the decision
reads (`CAMPOS_DO_PEDIDO` in `predicate.ts`: `estado`,
`integracaoPedidoOuterRef`, `valorCobrado`, `lastMarketplaceUpdate`,
`ultimaModificacao`), so a pedido's `itens` / `freteInicial` maps never cross the
wire. The payment walks keep `CAMPOS_DO_PAGAMENTO`. `predicate.test.ts` pins both
lists against every field the decision reads, both ways. A field missing from
either would read `undefined` silently: a missing `valorCobrado` turns a flagged
row into "covered", and a missing `status_pagamento` makes every payment
unapproved.

## Related

- `tools/migrations/pedido-pagamento-micros.README.md` — the datetime backfill,
  and its `--report-only` pre-flight.
- `src/2026-08-ml-lastmarketplaceupdate/backfill.ts` — the mandatory
  `lastMarketplaceUpdate` correction; its run order in the cutover window is in
  [`ml-lastmarketplaceupdate.README.md`](ml-lastmarketplaceupdate.README.md).
