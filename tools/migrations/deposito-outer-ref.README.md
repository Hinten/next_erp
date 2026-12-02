# `deposito-outer-ref` — one encoding for `depositoOuterRef`

Normalizes every stored `depositoOuterRef` on `estoques` and `integracao` to the
canonical `documents/depositos/<id>` form.

```bash
# pre-flight — counts the stored forms per collection, logs no per-doc lines, writes nothing
pnpm --filter @delfrance/migrations migrate:deposito-outer-ref --project <project-id> --report-only

# dry-run (default) — logs every doc it WOULD touch, writes nothing
pnpm --filter @delfrance/migrations migrate:deposito-outer-ref --project <project-id>

# write
pnpm --filter @delfrance/migrations migrate:deposito-outer-ref --project <project-id> --apply
```

`--report-only` is the pass to run **first**. A dry-run enumerates documents; the
numbers that decide anything are _how many docs are in the bare form, per
collection_ and _whether any `desconhecido` exists_ — the latter needs a human
before an `--apply` run, not after it.

⚠️ **Only `--report-only` counts every `desconhecido` in `estoques`.** The dry-run
and `--apply` read only the `estoques` whose value starts with `depositos/` (see
[Cost](#cost)), so they see a malformed bare ref (`depositos/a/b`) but never a
non-string, an empty string, a ref to another collection or a compound canonical
id. Both passes print a line saying so.

## ⚠️ Read this before scheduling the run

**Inside the cutover window.** The Flutter app is the **sole live writer** on
`estoques` in the _source_ project until the window switches it off. A run
before that is superseded by every legacy write that lands afterwards. The pass
is idempotent, so an early run is not _harmful_ — it is simply not finished, and
the authoritative run is the one inside the window.

Its order against the `historicoEstoque` v1 → v2 pass (#933) **no longer
matters**: this pass does not touch `historicoEstoque` (below), and the v2 pass
reads an estoque's `depositoOuterRef` in either encoding.

**This normalizes data only — no reader is narrowed.** The Mercado Livre sweep's
two-form disjunction and its accumulate-don't-overwrite aggregate stay exactly as
they are, because the migrated corpus carries both encodings. Tightening
readers to a single encoding is a separate, post-cutover question (#836). That
also means this pass can be skipped or re-run freely without breaking anything:
nothing depends on it having happened.

## What it changes

| collection         | scope            | field                                   | walked |
| ------------------ | ---------------- | --------------------------------------- | ------ |
| `estoques`         | collection group | required (`outerRefSchema`)             | yes    |
| `integracao`       | root collection  | nullable — the conta's default depósito | yes    |
| `historicoEstoque` | collection group | nullable, added by the v2 reshape       | **no** |

**Why `historicoEstoque` is not walked.** No row of it can hold anything but the
canonical form or nothing, so a walk of the whole stock ledger — three times
over inside the freeze window — could change no document and surface no
decision:

1. the legacy Flutter `HistoricoEstoque` model never stored the field
   (ehBalanco, quantidade, quantidadeReservada, motivo, timestamp), so every
   imported row is `ausente`;
2. the v2 reshape (#933) writes it only as `documents/depositos/<one segment>`
   — from the document path, or from the parent estoque's ref after validating
   it — and refuses (writes nothing) where it cannot;
3. every in-repo writer (`aplicarBalanco`, `aplicarEstoque`,
   `sincronizarEstoquePedido`) emits the canonical form.

Point 2 is executable: `faixa.test.ts` runs `planHistoricoV2`'s patches through
`planDepositoOuterRef` and requires `ja-canonico`.

Only the prefix changes. `depositos/dep-1` becomes
`documents/depositos/dep-1`; the id is opaque and is never split, trimmed or
re-cased.

| verdict        | meaning                                                        |
| -------------- | -------------------------------------------------------------- |
| `ja-canonico`  | already `documents/depositos/<id>` — untouched                 |
| `normalizado`  | bare form → canonical, the only case that writes               |
| `ausente`      | no field (legal on `integracao`) — untouched                   |
| `desconhecido` | present but neither form — **untouched**, logged with a reason |

## The one thing this script refuses to do

A value matching neither accepted encoding is **reported, never guessed at** —
same discipline the v2 pass uses for an unrecoverable balanço. A
`depositoOuterRef` pointing at another collection, carrying a nested path, or
holding a non-string is a data problem someone should look at. Rewriting it would
convert a visible defect into a plausible-looking wrong pointer, and this field
is a **join key**: a wrong one silently attaches stock to the wrong depósito,
which is far worse than an obviously broken one.

⚠️ **Carrying the canonical prefix does not exempt a value from that check.**
`depositos` is a root collection, so a valid ref is exactly one segment after the
prefix — `documents/depositos/dep1/sub` is a broken join key that no equality
comparison will ever match, and reporting it as `ja-canonico` would tell you it
is already fine. Both encodings run through the same id validator for that
reason.

## Why the field is worth normalizing at all

Readers tolerate both forms by invariant, so nothing is _broken_ today. But the
field is joined on, and the ML sweep's ledger aggregate **groups by the raw
value** — so one `(produto, depósito)` pair stored under both encodings returns
as two groups. The sweep accumulates rather than overwrites precisely because the
data forces it to. Any future consumer that compares with a single encoding
silently misses the other half.

## Cost

Firestore Enterprise bills **data scanned** and creates no index on its own.
Every page projects the one field the decision reads (`select('depositoOuterRef')`),
so it carries keys and one short string per doc, not whole documents.

- **`--report-only`** — one collection-group walk of `estoques` and one root
  walk of `integracao`, paged by document key on the **declared** key indexes
  `estoques(__name__ ASC)` (`COLLECTION_GROUP`) and `integracao(__name__ ASC)`
  (`COLLECTION`) — #1895, listed in `key-walks.json`. Enterprise has no
  implicit key index: without one every page re-scans the whole collection
  (#1895 measured an unindexed collection-group walk table-scanning all 6,342
  `enderecos` docs on every page of 300). A full walk is unavoidable here:
  `desconhecido` is anything that is **not** one of two prefixes, and
  Firestore has no "not prefix" predicate.
- **dry-run / `--apply`** — the only verdict that writes is `normalizado`, and
  every such value starts with `depositos/`: the half-open range
  `['depositos/', 'depositos0')` (`FAIXA_BARE`, derived from the prefix and
  tested both ways in `faixa.test.ts`). So `estoques` is paged by that range on
  the declared, **permanent** composite
  `estoques(depositoOuterRef ASC, __name__ ASC)` (`COLLECTION_GROUP`) — its
  reader is `apps/functions` `aplicarBalanco.ts`, and `migrate.test.ts` fails
  if the entry disappears. It reads only the B bare-form docs instead of all N;
  a rewritten row moves to `documents/…`, after the range, so the cursor never
  revisits it, and a re-run reads ~0. `integracao` (a handful of conta docs, with no COLLECTION-scope
  index on the field) keeps its key walk.

Writes are unchanged: one blind batched `update({ depositoOuterRef })` per
`normalizado` doc, through the shared `BatchWriter`.

## Verifying a run

1. `--report-only` → note `normalizado` per collection, and confirm
   `desconhecido` is zero (or triaged). This is the only full count of
   `estoques` `desconhecido`.
2. `--apply`.
3. `--report-only` again: `normalizado` must be **0** and `ja-canonico` must have
   absorbed the previous `normalizado` count. That second pass is the idempotence
   check — the transform is a fixed point, pinned by a unit test. (A second
   dry-run is the cheap version for `estoques`: it reads only what is left in the
   bare range, and must log zero `change` lines.)
4. The JSONL in `out/` carries one line per doc with `from`/`to`, so a spot-check
   against the console is one `grep`.
