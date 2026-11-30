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

The key index is the only index this needs, and no filter index should be added.
The walk is a plain `orderBy(documentId())` key-order scan with filtering done in
memory, riding the **declared** key index `pedidos(__name__ ASC)` (#1895, listed
in `key-walks.json`). Enterprise has no implicit key index: without it every page
re-scans the collection (#1895 measured 1,665 index rows read per page of 300 on
`pedidos`). The narrower
`where('estado','==','pago')` form looks cheaper and is not: Firestore
**Enterprise** never throws `FAILED_PRECONDITION` for a missing index, it
silently full-scans and bills data scanned, and making it genuinely indexed
needs a **new composite** (`estado ASC, __name__ ASC` — Enterprise omits the
implicit trailing `__name__`), i.e. an index deploy and a build wait, for a
one-off read-only report.

Only pedidos that pass the two cheap in-memory filters (`estado === 'pago'` and
an ML `integracaoPedidoOuterRef`) pay for the subcollection reads.

The walk is **projected** to the five fields the decision reads
(`CAMPOS_DO_PEDIDO` in `predicate.ts`: `estado`, `integracaoPedidoOuterRef`,
`valorCobrado`, `lastMarketplaceUpdate`, `ultimaModificacao`), so a pedido's
`itens` / `freteInicial` maps never cross the wire. The gain is **transfer and
run time**. Money is cents either way: a read is billed at least one unit per
document; the legacy Standard project (where the baseline runs) bills per
document whatever its size; and whether Enterprise bills the projected or the
stored size above the first 4 KiB has **not been measured**. `predicate.test.ts`
pins the list against every field the decision reads, both ways — a field
missing from it would read `undefined` silently and turn a flagged row into
"covered".

## Related

- `tools/migrations/pedido-pagamento-micros.README.md` — the datetime backfill,
  and its `--report-only` pre-flight.
- `src/2026-08-ml-lastmarketplaceupdate/backfill.ts` — the mandatory
  `lastMarketplaceUpdate` correction; its run order in the cutover window is in
  [`ml-lastmarketplaceupdate.README.md`](ml-lastmarketplaceupdate.README.md).
