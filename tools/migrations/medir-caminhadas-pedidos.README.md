# `medir:pedidos`: measure the whole-`pedidos` walks before changing them

A **read-only** probe. It writes nothing to Firestore and has no `--apply`. It is
**not** a cutover step and never runs in the window. It exists to turn the
proposal for faster `pedidos` walks into numbers before any walker changes.

On 2026-12-03, on `migracacao-teste` (Enterprise, 171,976 pedidos), each
`pedidos` walk took minutes, printed nothing until the end, and its time split
was unknown. Every walk is a sequential key walk,
`orderBy(documentId()).limit(300).startAfter(cursor)`. The proposed changes, and
the question each one needs answered:

| Proposed change                                                                                            | Question                                                                                                                                                                           | Section          |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| ml-pedido-pago reads `where('estado','==','pago')` once, unpaged, instead of walking every pedido          | Does that query ride an estado-led index, read only its own result, and fit the 128 MiB per-query memory cap? Does the query return exactly what the audit's in-memory test keeps? | `pago`           |
| (rejected) one equality query per ML conta × `ehSaida` on `(ehSaida, integracaoPedidoOuterRef, estado, …)` | How many candidates would it miss: absent or non-boolean `ehSaida`, a bare `integracao/<id>` spelling, a tolerated spelling?                                                       | `pago`           |
| ml-pedido-pago reads its candidates' payments 16 at a time                                                 | Does one pedido's `pagamentos` / `pagamento` / `orderML` read stay inside that pedido? What does a pool of 16 save?                                                                | `pago`           |
| Walk 16 disjoint key ranges in parallel                                                                    | Does a page bounded at one or both ends seek on `pedidos (__name__ ASC)` and read only its own rows? Are the ranges balanced? Is the walk latency-bound?                           | `ranges`, `walk` |
| Pages of 1000 instead of 300                                                                               | How many docs/s does each page size give?                                                                                                                                          | `walk`           |

## Run it

On the Enterprise copy only. An agent never runs it, not even read-only.

```powershell
pnpm --filter @delfrance/migrations medir:pedidos --project migracacao-teste
```

| Flag                       | Default            | Meaning                                                                                                        |
| -------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `--project <id>`           | required           | Matched against the service account, as every script here does (`src/admin.ts`).                               |
| `--sections <list>`        | `ranges,pago,walk` | Run only some sections, in that fixed order. `walk` uses the `ranges` total for its whole-collection estimate. |
| `--docs <n>`               | `30000`            | Cap on the pedidos each `walk` variant reads.                                                                  |
| `--candidates <n>`         | `200`              | ML-at-`pago` candidates read in `pago`: the first half one at a time, the second half 16 at a time.            |
| `--service-account <path>` | env                | As in the other scripts.                                                                                       |
| `--plans`                  | off                | Also print every plan on stdout. Plans are always written to `out/<stamp>-medir-pedidos-planos.txt`.           |

It refuses `--apply` and `--report-only`, `FIRESTORE_EMULATOR_HOST`, and a
Firestore **Standard** database (classic `explain()` accepted there). Every
verdict reads an Enterprise plan, which the SDK's pipeline translation
(`createFrom`) of the projection-less query produces. The readers are the shared
ones in `apps/mercado-livre/lib/firebase/explainPlan.mjs`.

### Also collect: each script's own total

The probe times the bare walk. A script's total minus the probe's walk time for
the same shape is that script's per-document work: subcollection reads or
writes. So time each script on the same copy, in PowerShell. `| Out-Default`
keeps its output visible, because `Measure-Command` would otherwise swallow it.

```powershell
Measure-Command { pnpm --filter @delfrance/migrations audit:ml-pedido-pago --project migracacao-teste | Out-Default }
```

```powershell
Measure-Command { pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves --project migracacao-teste | Out-Default }
```

```powershell
Measure-Command { pnpm --filter @delfrance/migrations migrate:pedido-pagamento-micros --project migracacao-teste --report-only | Out-Default }
```

```powershell
Measure-Command { pnpm --filter @delfrance/migrations audit:produto-sem-variacoes --project migracacao-teste --target pedidos | Out-Default }
```

```powershell
Measure-Command { pnpm --filter @delfrance/migrations audit:li-pagamento-chave --project migracacao-teste | Out-Default }
```

`migrate:pedido-itens-chaves` without `--apply` is its dry run, and it writes
nothing.

## What it prints, and what each line decides

**`ranges`**: three key-range pages, explained and judged by
`julgarPaginaPorChave`: the first range (open below, `< "1"`), an interior one
(`["8", "9")`) and the last (open above, `>= "f"`). Each gets page 1 and, when
page 1 is full, its cursor page. Every `PASS` means a ranged walk reads the
same rows as today's walk, plus one boundary seek per range. Only when all of
them pass does it `count()` the 16 first-hex-digit ranges. Legacy ids are
64-character sha256 hex, so the ranges should come out even. Web auto-ids sort
by their first character: an uppercase one lands in `["9", "a")`.

**`pago`**, in order:

1. `count()` of the `pago` set, then the read Step 2 would make, timed:
   `where('estado','==','pago').select(...)`, unpaged. If this read is
   refused, the 128 MiB cap is the likely cause, and Step 2 must read the set by
   key range instead.
2. The plan of the same query, with a `PASS` or `FAIL` verdict: it rides an
   estado-led index, reads no more index rows than it returns, and does no full
   scan. It also prints the plan's peak memory, with a `⚠` above half the cap.
   The proxy sorts **full** documents, so its peak memory is an upper bound for
   the projected read. Above 50,000 rows the probe skips this proxy, because it
   would hold every full document in memory at once.
3. The census of the returned rows, through the audit's own
   `candidatoAuditoria`:
   - `estado ≠ pago` must be `0`. That proves the query keeps exactly what the
     in-memory test keeps.
   - The id formats.
   - The ML-at-`pago` candidates per conta.
   - `ehSaida` types and ref spellings, counted over those candidates.
   - How many candidates no `(conta × ehSaida × spelling)` equality query can
     reach.
4. The per-conta equality proposal. The probe explains its largest bucket and,
   only if that plan stays on an `(ehSaida, integracaoPedidoOuterRef, estado,
…)` index, runs `count()` on every bucket and compares the counts with the
   census. A nonzero `gap` is the number of pedidos that the proposal would
   silently drop.
5. Candidate reads (`pagamentos` and `pagamento`, as `lerPagamentos` does them):
   sequential against a pool of 16, with the whole-set time projected at each
   rate.
6. One candidate's `pagamentos`, `pagamento` and `orderML` read, explained:
   - `PASS`: it read no more rows than it returned.
   - `FAIL`: it scans beyond its parent. Then each candidate read costs a scan,
     and a pool would multiply that.

**`walk`**: five variants, each on its own key slice so that no variant reads
rows another one has already cached:

| Variant                                       | Slice        | Compare with                    |
| --------------------------------------------- | ------------ | ------------------------------- |
| seq, page 300, ml-pedido-pago projection      | `< "3"`      | the baseline                    |
| seq, page 300, pedido-itens-chaves projection | `["3", "6")` | what a heavier projection costs |
| seq, page 300, full documents                 | `["6", "9")` | pedido-pagamento-micros' shape  |
| seq, page 1000, ml-pedido-pago projection     | `["9", "c")` | page size alone                 |
| 16 ranges × 8 workers, page 300               | `["c", "f")` | parallel ranges alone           |

Each row gives docs, pages, wall time, docs/s, p50 and p95 per page, the
approximate data returned (Firestore storage-size rules), and the time for the
whole collection at that rate. The probe's own sizing work is not walk time.
A sequential variant subtracts it, which is exact because no read is in flight
while it runs. The parallel variant sizes its pages only after its timer stops,
because inside the timer one worker's sizing overlaps other workers' reads.

## Cost

Bounded, and about one full walk of data scanned in total:

- `ranges`: at most 6 pages of 300, plus 16 `count()`s over the key index.
- `pago`: two reads of the `pago` set (one projected, one full-document proxy)
  and the `integracao` collection. Then `count()` per bucket (4 per ML conta),
  the candidates' payment reads (200 by default), and 3 to 5 single-pedido
  subcollection plans.
- `walk`: at most 5 × `--docs` pedidos. Projected or not, Enterprise bills the
  data scanned.

## Index

Its walks ride `pedidos (__name__ ASC)`, like every other `pedidos` walk here.
The probe is listed in [`key-walks.json`](key-walks.json), and that index is
migration-only (#1896).
