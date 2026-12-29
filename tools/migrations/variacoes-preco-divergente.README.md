# Audit: variations priced differently from their parent (`2026-12-variacoes-preco-divergente-audit`)

A read-only list of the variations whose prices differ from their parent's while
the parent has «Propagar preço para as variações» on. It also lists variations
whose parent does not exist. It writes nothing and has no `--apply` path.

## Why

`onProdutoChanged` copies a parent's prices to its variations. On 2026-12-28 it
ran out of memory during a bulk recalculation, and some variations kept the old
price with no error shown. Applying the price table again does not fix them: the
parent's price has not changed, so it is skipped. This finds those variations.

It compares with `samePrecos`, the same function the trigger uses.

## Running it

`--project` is required and matched against the service account. A person runs
it; agents never run it against production. Do not run it during a
recalculation: a parent and its variations are read at different moments, so
copies still in progress would be listed as differences.

1. **Counts only:**

   ```bash
   pnpm --filter @delfrance/migrations audit:variacoes-preco-divergente --project <project-id> --report-only
   ```

2. **The list,** in a new JSONL file in `tools/migrations/out/`:

   ```bash
   pnpm --filter @delfrance/migrations audit:variacoes-preco-divergente --project <project-id>
   ```

| `reason`                 | One row per | `value`                                                                                                                                    |
| ------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `preco-diferente-do-pai` | parent      | Its SKU, how many variations it has and how many differ, the price tables that differ, and each variation's SKU with both prices per table |
| `pai-inexistente`        | variation   | Its SKU and the missing parent's id                                                                                                        |

A price table appears by its id, the last part of its address in the ERP
(`/listas-de-precos/<id>`). A `null` price means that side has no price in that
table.

Two groups are only counted: variations of a parent with propagation off, which
may have their own prices, and variations whose parent is itself a variation,
which the trigger never copies to.

## Repairing a product

⚠️ **A row is a difference, not proof of a lost copy.** A product saved before
the propagation switch existed counts as «on», so an old deliberate price also
appears. Compare the two prices in the row before replacing one.

1. Open `/produtos/<id>/editar` for the parent.
2. Turn «Propagar preço para as variações» **off** and save.
3. Turn it **on**, confirm «Propagar e sincronizar», and save.

⚠️ This copies **all** of the parent's price tables to its variations, not only
the ones listed. A table that only the variation has is removed.

Then run the audit again: the product must be gone from the list. A variation
without a parent has no repair here; decide case by case.

## Read cost

One full read of `produtos`: each document once, in pages of 500, with no other
query. Firestore Enterprise bills data scanned, in units of 4 KiB, so the cost is
about the stored size of the collection divided by 4 KiB (as an example, 20,000
products of 8 KiB are about 40,000 read units). `--report-only` costs the same.

Only `paiId`, `sku`, `precos` and `propagatePriceToChildren` are fetched. That
reduces transfer and memory; whether it also reduces the read units has not been
measured.

The pages use the declared index `produtos (__name__ ASC)`. It is migration-only
(#1896). If it was already deleted, every page scans the whole collection, so
check it first, from `tools/migrations`:

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only produtos
```
