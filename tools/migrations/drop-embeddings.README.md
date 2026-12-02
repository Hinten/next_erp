# Migration: delete the dropped embedding vectors from `produtos` and `clientes`

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-drop-embeddings/` (`transform.ts` holds the decision and its
reasoning, `migrate.ts` the I/O). Tracking issue: #1559.

## Why

PR #1558 removed three fields from the schemas because nothing in this repo
wrote or read them:

- `produto.nome_embedding`
- `cliente.nome_embedding`
- `cliente.telefone_embedding`

The legacy Flutter app wrote them as Firestore `VectorField`s
(`text-multilingual-embedding-002`, about 768 floats each;
`.old/packages/clientes/lib/src/models.dart`). Every imported document still
carries them. Dropping the declaration only stops this app writing the keys.

The stored keys cost money twice on Enterprise. Storage is the small part. The
bigger part is **data scanned**: `TableView`'s classic-query listing (#1555)
reads whole documents and cannot project, and on `/produtos` these vectors were
the largest part of each page read.

Nothing in the application reads them, so an unswept document is harmless
apart from its size. This is a cost and hygiene item, not a correctness one.

## What it changes

| Collection | Keys deleted (`FieldValue.delete()`)   |
| ---------- | -------------------------------------- |
| `produtos` | `nome_embedding`                       |
| `clientes` | `nome_embedding`, `telefone_embedding` |

- A key is deleted whenever it **exists**, whatever its value. A stored `null`
  goes too.
- Only those exact top-level keys go. Look-alike names (`nomeEmbedding`,
  `nome_embedding_v2`) and nested keys are left alone.
- ⚠️ A `telefone_embedding` on a **produto** is deliberately left alone.
  `onProdutoChanged`'s history ignore list (`PRODUTO_HISTORY_IGNORE_FIELDS`)
  protects `nome_embedding` only, so deleting any other key on a produto with
  the functions live would write a history row.
- A document with none of its collection's keys is not written.

Each changed document gets one unguarded `update` (root `CLAUDE.md` rule 7,
tier 0). Deleting a key does not depend on its stored value, so a concurrent
edit to any other field can neither break it nor be broken by it. A document
deleted between the read and the write is logged as a `deleted` skip.

The JSONL never contains the vectors. The `from` of each `change` line is a
summary (`{"tipo":"vetor","dimensoes":768}`, `null`, `{"tipo":"array","tamanho":n}`),
and `to: null` means "removed".

## When — the timing is load-bearing

**ADR 0013 Phase 2, after the Firestore import, and BEFORE Phase 3 step 1 (the
functions deploy).**

- **Not earlier.** The legacy app is the sole live writer of the source project
  until the window switches it off, and it is what _writes_ these vectors: its
  `Cliente` model regenerates them whenever a name or phone changes, and fills
  them in when they are missing. Any run before the freeze is superseded, and
  the legacy app may write the keys straight back. The authoritative run is the
  one inside the window. The script is idempotent, so rehearsal runs are safe.
- **Before the functions deploy, preferably.** Every produto write fires
  `onProdutoChanged` and `onProdutoMediaChanged`. Before the deploy those writes
  fire nothing. After it, the history ignore list keeps `onProdutoChanged` from
  recording a row, and `onProdutoMediaChanged` finds no media change. Both
  still run once per produto, which moves the bottleneck to the functions fleet
  for no benefit. `clientes` has no trigger either way.
- **No ordering against the other passes.** No other script writes these keys.
  The produto walks of `produto-ultima-modificacao` and the deletes here touch
  disjoint fields, so they can run in either order.

## How to run

The walk rides the declared `produtos(__name__ ASC)` and
`clientes(__name__ ASC)` key indexes (`key-walks.json`). If the index deploy is
fresh, prove them first:

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id>
```

Then:

```bash
# 1. Dry-run: count, and log every key it would delete to out/<timestamp>-drop-embeddings-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:drop-embeddings --project <id>

# 2. Write.
pnpm --filter @delfrance/migrations migrate:drop-embeddings --project <id> --apply

# 3. Dry-run again. This is the idempotence check, not a formality.
pnpm --filter @delfrance/migrations migrate:drop-embeddings --project <id>
```

`--target produtos` or `--target clientes` sweeps one collection. An unknown
name is refused before any credential is read.

Each run prints one line per collection and key:

```
[drop-embeddings] clientes: 5321 document(s) read; 5100 cleaned
  clientes.nome_embedding: 5100 documents carrying the key
  clientes.telefone_embedding: 4870 documents carrying the key
```

The counts are taken at read time, so on an `--apply` run they say how many
documents carried the key before the write.

**Cost.** One key-ordered walk per collection, projected to that collection's
keys, so a document without them comes back empty and one with them brings
only its vectors. There is one write per changed document, 16 in flight.

## Verify

1. Step 3 above must print `0 documents carrying the key` on **every** line and
   log no `change`. Any other number means something wrote the key back
   between the passes. Inside the window that should be impossible, so find
   the writer before re-running.
2. Read the `skip` lines (`jq 'select(.kind=="skip")' out/<file>.jsonl`). The
   only reason is `deleted`: a document removed between the read and the write.
   Nothing to do.

## Rollback

None needed, and none built. Nothing reads these fields, and regenerating them
would need the embedding API the legacy app called. If they are ever wanted
back, the Phase 1 export still holds every vector.

## Afterwards

Once the authoritative run has converged, `nome_embedding` can leave
`PRODUTO_HISTORY_IGNORE_FIELDS` (`apps/functions/src/produtos/onProdutoChanged.ts`).
The entry exists only to protect this sweep. That is a post-cutover cleanup,
not part of the window.
