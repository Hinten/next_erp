# Migration: pedido `itens` keys `produtos/<id>` → `<id>`, plus `produtoUid` on every legacy item

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-pedido-itens-chaves/` (`transform.ts` holds the decision and its
reasoning, `migrate.ts` the I/O).

## Why

The legacy Flutter app keyed `pedido.itens` by whatever its produto picker
returned. On many documents that is the produto's document **path**:

```jsonc
"itens": {
  "produtos/deab4805…":           [{ "ordem": 1, "sku": "…", "precoDeVenda": …, "quantidade": … }],
  "produtos/EKUF8uirRLZC9q6Tc1tI": [{ "ordem": 2, … }]
},
"itensIds": ["deab4805…", "EKUF8uirRLZC9q6Tc1tI"]
```

Flutter folded that back on read (`.old/packages/pedido/lib/src/models.dart`,
`itensAsList`: `item.key.split("/").last`). It also **never stored the item's
own `produtoUid`**: the field is `@JsonKey(ignore: true)`. So on every imported
pedido the map key is the only link from a line to its produto.

This app writes bare keys and a `produtoUid` on every item. Its readers depend
on that:

- The pedido editor hands the key to `doc()`. The migration rehearsal (11-26)
  crashed `/pedidos/<id>/editar` with _"Document references must have an even
  number of segments, but produtos/produtos/<id> has 3"_.
- The stock sync (`sincronizarEstoquePedido`) reads only `item.produtoUid`. A
  legacy line therefore moves no stock, and the #795 pack-merge check sees an
  empty baseline on every legacy pedido.
- Seven readers bypass `pedidoSchema` and read the raw keys: the stock sync, the
  NF-e bundle loader, the product-sales report (a server-side Firestore
  pipeline), the Shopee stored-pedido summary, the `produto-sem-variacoes`
  census, and both `flattenItens` helpers.

A tolerant reader in every one of them was considered and rejected
(`tools/migrations/README.md` §1). The next raw reader would forget the fold,
and the pipeline cannot use it at all.

## What it changes

For each pedido, in `itens` and in each **inner** map of `itensDevolvidos` (the
outer key is a bare origin-pedido id and stays):

| Stored                                                  | Written                                                   |
| ------------------------------------------------------- | --------------------------------------------------------- |
| key `produtos/<id>` or `documents/produtos/<id>`        | key `<id>`                                                |
| two keys folding to one id (`produtos/X` and `X`)       | ONE key, lists concatenated in entry order (no line lost) |
| item with no / `null` / `''` `produtoUid` under key `K` | `produtoUid: K`, except under `NONE` / `''`               |
| item `produtoUid: "produtos/<id>"`                      | `produtoUid: "<id>"`                                      |

It never writes these. Each one is logged as a `skip` for a human to look at:

- a key that contains `/` but is not a produto path (`clientes/x`, `produtos/a/b`);
- an item whose `produtoUid` names a different produto than its key;
- a list or item of an unexpected type;
- `itensIds` that disagree with the folded keys.

Each changed pedido gets one `update` of the whole field. A field update
replaces the map, so the old keys disappear. The update is guarded by the
snapshot's `updateTime` (root `CLAUDE.md` rule 7, tier 1). A concurrent change
loses the precondition, is logged as a `skip`, and nothing is overwritten.

## When — the timing is load-bearing

**ADR 0013 Phase 2, after the Firestore import, and BEFORE Phase 3 step 1 (the
functions deploy).**

- **Not earlier.** The legacy app is the sole live writer of the source project
  until the window switches it off. It keeps writing path keys, so any run
  before the freeze is superseded. The authoritative run is the one inside the
  window. The script is idempotent, so rehearsal runs are safe.
- **Not after the functions deploy.** Every write here fires `onPedidoChanged`
  and the stock sync. `itens` is in `CAMPOS_OBSERVADOS` and is not in
  `PEDIDO_HISTORY_IGNORE_FIELDS`. With the functions live, each rewritten pedido
  would get a modification-history row attributed to "Sistema". Worse, a legacy
  pedido in a stock-moving estado with no legacy markers would suddenly have
  resolvable lines and **reserve or move stock** on the spot. Before the deploy,
  the writes fire nothing.
- **Order against the other pedido passes:**
  - Run it **sequentially** with `pedido-pagamento-micros`. Both rewrite `itens`
    whole. The guard makes a race fail instead of lose, but there is no reason
    to race.
  - Run it **before** the `produto-sem-variacoes` audit, which counts
    reservations by raw `itens` key.

## How to run

```bash
# 1. Census: how many pedidos, of which kind. Nothing is written or logged.
pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves --project <id> --report-only

# 2. Dry-run: every intended change and skip, in out/<timestamp>-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves --project <id>

# 3. Write.
pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves --project <id> --apply
```

The summary line separates the pedidos that carry a `produtos/<id>` key from the
ones that only get a `produtoUid` filled. Expect the second group to be most of
the legacy corpus, since Flutter never stored the field.

**Cost.** One key-ordered walk of `pedidos`, projected to `itens`,
`itensDevolvidos` and `itensIds`. It rides the declared `pedidos(__name__ ASC)`
key index (`key-walks.json`). Run `scripts/check-key-walks.mjs --project <id>`
first if the index deploy is fresh. There is one guarded write per changed
pedido, `--escritas` in flight (default 96, allowed 1–256).

## How long it takes — this is freeze downtime

**Measured, first version (2026-12-03, `migracacao-teste`, from a laptop):**
`--apply` took **56m20s** for 171,976 pedidos read and 170,893 written. That
version read a page of 300, wrote it 16 at a time, and only then read the next
page. Reads never overlapped writes, and every page ended waiting on its
slowest write. 170,893 writes in 3,380 s is 51 writes/s. With 16 in flight,
that means each guarded write took about 0.2–0.3 s, a laptop-to-region round
trip. Firestore's 500 writes/s ramp-up guidance was never close; the round trip
was the limit.

**Now:** the next page is read while this page's writes run, and one pool of
`--escritas` writes serves every page (`src/caminhada.ts`). The JSONL is the
same, line for line: pages are still logged in walk order, each once its
writes settled. Pages hold 1000 pedidos (`PAGE_SIZE`), not 300; the next
section says what that changes.

**Expected effect.** Take `T_ro`, the `--report-only` time in seconds (it reads
exactly what `--apply` reads; so does the dry run). Then, from the 56-minute
run, at pages of 300:

- per-write round trip `L = (3380 − T_ro) / 10682` s (574 pages × 18.6 writes
  per slot);
- new `--apply` time ≈ `max(T_ro, 170893 × L / escritas)`, plus about a second.

| `--report-only` | `L`    | writes at 96 | new `--apply`       | what binds |
| --------------- | ------ | ------------ | ------------------- | ---------- |
| 5 min           | 0.29 s | 8.6 min      | **≈ 9 min** (6.5×)  | writes     |
| 8 min           | 0.27 s | 8.1 min      | **≈ 8 min** (7×)    | both       |
| 10 min          | 0.26 s | 7.7 min      | **≈ 10 min** (5.6×) | reads      |
| 19 min          | 0.21 s | 6.2 min      | **≈ 19 min** (3×)   | reads      |

**Measured input (2026-12-03, `migracacao-teste`):** the dry run took
**4m28s**, so `T_ro` ≈ 268 s. That is the first row: `L` ≈ 0.29 s, and the
96 writes take about 8.6 min, so `--apply` is **write-bound at ≈ 9 min**.

**Pages of 1000.** A walk is latency-bound, about 400 ms a page whatever its
size. The `medir:pedidos` probe read a 30,000-pedido slice in 47.0 s at 300 a
page with this script's projection, and in 12.6 s at 1000 with a lighter one
(`medir-caminhadas-pedidos.README.md`). Over the whole collection that is about
4.5 min against 72 s, and the 4.5 min matches the measured dry run. So pages of
1000 should cut the dry run and `--report-only` to somewhere near 1.5 min (this
script's projection, with the `itens` arrays, was not timed at 1000). They do
**not** shorten `--apply`, which the writes bind; they only keep the reads
further ahead of them. The rows read, and so the cost, are the same.

`migrate.test.ts` pins this on a clockless latency model, on pages of 300. The
new walk ends no earlier than `max(reads, writes ÷ width)` and at most one read
plus two write round trips later. In both the write-bound and the read-bound
case it beats the old per-page shape, `pages × (r + ⌈300/16⌉ × L) + r`, by more
than 2.8×. Another test pins the default page at `PAGE_SIZE`.

On the Firestore emulator (20,000 legacy-shaped pedidos, one run each), the old
and new versions wrote the same JSONL byte for byte, and a second pass planned
0 writes. The emulator answers in milliseconds, so its wall time says nothing
about the laptop round trip. The client CPU does matter: about 1.1 ms per
written pedido, a ceiling near 900 writes/s, about twice the default rate.

**Why 96.** At L = 0.21–0.30 s, 96 in flight is 320–460 writes/s. That is under
the 500 writes/s that Firestore's ramp-up guidance allows on a key range not
yet split for load, which is what a key-ordered walk of a fresh import writes
into. From a machine closer to the region, the same 96 is a higher rate, so
watch the progress line.

**Progress line.** Every 6,000 pedidos (6 pages), on the console only:

```
[pedido-itens-chaves] 8000 lidos · 5964 escritos · 0 conflitos · 331 escritas/s · escrita p50 290 ms p95 402 ms · leitura 612 ms/página · fila 412 · 0m18s
```

- `lidos` and `escritos` are totals; `lidos` runs up to two pages (2,000
  pedidos) ahead, because pages are read before the previous ones are logged. The rate, the
  percentiles and `leitura` cover only the time since the previous line.
- `fila` is the number of writes waiting for a slot. If it stays near 0, the
  reads are the limit, and a wider `--escritas` will not help.
- If `escritas/s` stops rising with `--escritas` while p95 climbs, that is
  contention. Go back to the last width that scaled.
- The summary ends with `tempo da caminhada` and the average writes/s.

**Timing it on a rehearsal copy.**

1. Time the dry run or `--report-only`. `migracacao-teste` is already
   migrated, but both read the same documents, so `T_ro` is valid there. Done
   on 2026-12-03 at pages of 300 (4m28s, above); time it again at 1000.
2. To time `--apply` again you need a FRESH import of the export.
   On the already-migrated copy, `--apply` plans 0 writes. On the fresh copy,
   run `--apply` (96), and read the progress lines. If p95 stays flat, a second
   fresh copy can try `--escritas 128`.

**Hard kill (Ctrl-C, a closed lid).** Up to 3 pages (≈3,000 pedidos at pages
of 1000) can have landed without their JSONL lines (the first version: 1 page
of 300). A re-run plans
nothing for them, so the run itself is safe; only their `from` values are
missing from the log, and the export holds those.

**Ideas measured and set aside.**

- **Walking key ranges in parallel** (`getPartitions`, or splitting by the id
  alphabet). Deferred. It pays only if `--report-only` takes longer than the
  writes (the last two rows of the table). It needs a reorder buffer to keep
  the JSONL in key order, which widens the hard-kill window to several ranges.
  `getPartitions` is collection-group only, so `pedidos` would match any
  subcollection with that name. It also needs a collection-group key index
  that is not declared, and its support on Enterprise and in the emulator is
  unproven. Splitting by the alphabet balances only auto-ids, and the legacy
  ids were not checked. The bigger read page came first (1000, above): fewer
  round trips, and the same JSONL.
- **`BulkWriter` with `lastUpdateTime` preconditions.** Rejected. At this
  latency a pool of 96 reaches the same rate. Writes already handed to a
  `BulkWriter` cannot be held back after a fault, so "nothing starts after the
  first failure" would become "a bounded overshoot lands". Its pacing and
  backoff run on real timers inside the SDK, so no clockless test can pin the
  abort path. It also has the flush trap (`README.md` § Concurrency). Retries
  are not a difference: `ref.update()` already retries ABORTED,
  RESOURCE_EXHAUSTED and UNAVAILABLE, the same codes `BulkWriter` retries. Its
  real advantage, the built-in 500/50/5 throttle, matters only above about
  500 writes/s.
- **A rate limiter in the pool.** Not needed. The default width keeps a laptop
  run under 500 writes/s, and the progress line shows the rate.

## Verify

1. Re-run step 2. It must plan **0 changes**, which is the idempotence check.
   The `skip` lines may repeat; they are the human-review list.
2. Open a pedido that crashed before at `/pedidos/<id>/editar`. It renders, its
   lines show their produtos, and saving it writes bare keys.
3. Read the `skip` lines (`jq 'select(.kind=="skip")' out/<file>.jsonl`). Each
   foreign key or disagreeing `produtoUid` is a data question, not something to
   re-run.

## Rollback

Every `change` line in the JSONL carries the field's full previous value
(`from`). Restoring a pedido means writing `from` back to that field. A rollback
before the functions deploy fires nothing either.
