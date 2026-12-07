# `produto-ultima-modificacao` — give every produto the key its list sort needs

Writes `ultimaModificacao` on every `produtos/{id}` document that is **missing
the key**, so none is hidden by the `/produtos` default sort.

```bash
# dry-run (default) — logs every doc it WOULD touch, writes nothing
pnpm --filter @delfrance/migrations migrate:produto-ultima-modificacao --project <project-id>

# write — --escritas is optional (default 96, allowed 1–256)
pnpm --filter @delfrance/migrations migrate:produto-ultima-modificacao --project <project-id> --apply [--escritas 96]
```

## Why it is needed

Firestore `orderBy` **silently skips documents that are missing the ordered
field**. Since #159 `produtoMeta.defaultQuery` orders by `ultimaModificacao
desc`, so a produto without that key does not appear in `/produtos` at all — no
error, no empty state, just a row that is not there.

The key went absent because `produtoSchema.ultimaModificacao` was declared
`.nullable().optional()` with no `.default(null)`: Zod **drops** an optional key
the caller did not supply, and the document was written without it. #159 changed
the declaration to `.nullable().default(null)`, which fixes every future write.
This script repairs what is already on disk.

Known producers of key-less produtos:

| producer                                | note                                                         |
| --------------------------------------- | ------------------------------------------------------------ |
| `VariationManager` variation children   | `produtoSchema.parse({...})` with no stamp                   |
| Mercado Livre imports before 2026-08-06 | PR #861: imported produtos "never appeared in DESC listings" |
| e2e / dev fixture seeders               | Admin `.set()` bypasses Zod entirely — fixed in #159         |

⚠️ A stored `null` is **not** the bug and is deliberately left alone: the key
exists, so the row is indexed and sorts last in DESC. Only an absent key hides a
row. The transform keys on `'ultimaModificacao' in data`, never on truthiness —
`0` and `null` are both "present".

## ⚠️ Read this before scheduling the run

**Inside the cutover window.** The Flutter app is the sole live writer on the
_source_ project until the window switches it off, and it writes produtos
without going through this repo's schema. A run before the window is a
**rehearsal**, not the authoritative pass — every legacy write that lands
afterwards can reintroduce the gap. Root `CLAUDE.md` rule 8 / ADR 0013.

The pass is **idempotent and re-runnable**: the only write branch requires the
key to be absent and it writes a key, so a second run finds `present` and does
nothing. An early run is therefore harmless, just unfinished.

**Order relative to the index deploy:** deploy
`produtos (paiId ASC, ultimaModificacao DESC)` **first**. Until it exists the new
default query full-scans (Enterprise never raises `FAILED_PRECONDITION` — it
bills you instead). Running the backfill before the index is not wrong, it is
just paying for an unindexed list in the meantime.

## What it changes

| collection | scope                                          | field               | value                                           |
| ---------- | ---------------------------------------------- | ------------------- | ----------------------------------------------- |
| `produtos` | full walk — parents **and** variation children | `ultimaModificacao` | the doc's own `timestamp`, else the run's clock |

The value prefers the produto's own `timestamp` (creation, already millis on
produto — same unit, no conversion) so repaired rows keep their real relative
order instead of collapsing into one indistinguishable block at the migration
instant. Anything non-finite — absent, `null`, a legacy ISO string that never got
normalized on disk — falls back to a single per-run clock.

## Why a full walk, and what it costs

Firestore **cannot query for a missing field**: an absent key is simply not in
any index, so there is no filter that selects these rows. Every produto has to
be read and inspected. On Enterprise that is billed by data scanned — which is
why this is a one-shot manual run rather than anything scheduled.

Paging is by document id (`orderBy(FieldPath.documentId())` + `startAfter`), a
stable cursor with bounded memory, 300 docs per page, riding the declared key
index `produtos (__name__ ASC)`.

The walk is **projected** to the two fields the transform reads —
`.select('ultimaModificacao', 'timestamp')`, the `PLAN_FIELDS` constant next to
the transform. Same index, same page count; what shrinks is the transfer,
decode and memory per page, which is freeze time. A projected snapshot keeps an
absent key absent and a stored `null` present, so the plan decides exactly as on
the full document. ⚠️ The list must stay in step with the transform: an omitted
`ultimaModificacao` would read as absent and **write over a real stamp**.
`transform.test.ts` fails if the plan reads a field outside `PLAN_FIELDS`.
Whether the projection also lowers Enterprise billed read units is not measured.

## Concurrency — what happens if another writer gets there first

Each write is `update({ ultimaModificacao }, { lastUpdateTime })`, with the
`updateTime` of the snapshot the decision came from: root `CLAUDE.md` rule 7
**tier 1**. Up to `--escritas` (default 96) run in flight across the whole walk,
and each page's log rows are written in input order once that page's writes
settled.

| outcome                                            | log row                             | effect                 |
| -------------------------------------------------- | ----------------------------------- | ---------------------- |
| write landed                                       | `change`                            | key backfilled         |
| produto written or deleted after the read (code 9) | `skip`, reason `changed-since-read` | the other writer wins  |
| produto gone (code 5)                              | `skip`, reason `deleted`            | nothing to backfill    |
| any other error                                    | none for that produto               | the run stops (exit 1) |

So the JSONL only claims writes that landed. Inside the window no second writer
should exist, so skips are expected only on a staging rehearsal or a run after
go-live. A skipped produto is simply re-read by the next run: if the other writer
stamped the key, the plan says `present`. After an abort, re-run — the pass is
idempotent.

## How long it takes — this is freeze downtime

Not measured on `produtos` yet; the cliente run of the same code was
(`cliente-ultima-modificacao.README.md`: 130,575 writes in 35 min 14 s at the old
width of 16 per page, ≈62 writes/s). The walk now goes through
`caminharEscrevendo` (`src/caminhada.ts`, #2303): the next page is read while
this page's writes run, and one pool of `--escritas` writes serves every page.

`T_dry` is a dry-run's time (it reads exactly what `--apply` reads and writes
nothing), `W` the number of writes it plans, `L` the guarded round trip —
0.20–0.34 s from a laptop on the 2026-12 rehearsal copy
(`cliente-ultima-modificacao`, `drop-embeddings`, `pedido-itens-chaves`). The
old shape cost about `T_dry + W × L / 16`; the new one costs about
`max(T_dry, W × L / escritas)`, plus a round trip. At L ≈ 0.25 s, every 10,000
produtos missing the key cost ≈2.6 min of writes before and ≈26 s now.

A progress line prints every 20 pages, in the shared format of `README.md`
§ Concurrency (`[produto-ultima-modificacao] … lidos · … escritos · …
conflitos · … escritas/s · …`), and the walk ends with a `tempo da caminhada`
line. `conflitos` counts the `changed-since-read` and `deleted` skips. Keep
`escritas/s` under ≈500 on a fresh import.

## Verifying

1. Dry-run and read the summary line: `<n> missing the key, <m> already had it`
   (the dry-run issues no write, so its third count, `changed or deleted since
read`, is always 0).
2. `--apply`, then **re-run the dry-run**. A converged collection reports
   `0 missing the key` — that second pass is the idempotence check, not a
   formality. A non-zero `changed or deleted since read` on the apply run means
   another writer was live; the re-run settles those produtos.
3. In the app: `/produtos` should show the same row count as an unsorted
   `produtos` count, and variation children should still be hidden by
   `paiId == null` (that is the base filter, not this field).
