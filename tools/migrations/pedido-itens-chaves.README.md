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
pedido, 16 in flight.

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
