# Migration: every document reference in ONE format

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-outer-ref-formato/` — `campos.ts` is the table (which collections,
which fields), `transform.ts` the decision, `esquema.ts` the write gate,
`migrate.ts` the I/O.

## Why

Reference fields (`*OuterRef`, `*OuterReference`, and a few plain strings) are
stored as doc-path **strings** in more than one wire form:

| Form             | Example                                        | Where it comes from                                          |
| ---------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| canonical        | `documents/clientes/C1`                        | this app (`toOuterRef`), the legacy `OuterRefField.toJson`   |
| bare             | `clientes/C1`                                  | legacy `pathNoDocuments` (#955), produto media, imposto refs |
| leading slash    | `/documents/clientes/C1`, `/clientes/C1`       | shapes the legacy ODM itself normalises (`types.dart:169`)   |
| resource name    | `projects/p/databases/d/documents/clientes/C1` | not expected — recognised defensively                        |
| native reference | a Firestore `reference` value, not a string    | not expected — recognised defensively                        |

The report counts each form per field, so the rehearsal says which ones the
corpus really holds.

Readers cope through about forty two-form queries (`in [canonical, bare]`,
`contaRefForms`, `formasDoDepositoLi`, …), and several single-form queries
already miss the other form silently. This pass makes the stored data match ONE
format, so that the schemas — and then the readers — can accept that format
alone. Nothing in the read path is narrowed by this pass: hardening is the
follow-up, gated on its rehearsal.

## What it changes

It walks the 28 collections in `ALVOS` (`campos.ts`) and reads every reference
field of each. Per **value** (an array yields one per element):

| Verdict        | Meaning                                                                 | Written?    |
| -------------- | ----------------------------------------------------------------------- | ----------- |
| `ausente`      | `undefined` / `null`                                                    | no          |
| `canonico`     | already `documents/<col>/<id>`                                          | no          |
| `normalizavel` | one of the forms above, of a valid document path                        | **yes**     |
| `desconhecido` | anything else: a bare id, an odd segment count, `''`, `a//b`, a number… | no — logged |

- **Only the prefix changes.** The path segments, the id included, are copied
  byte for byte: `clientes/a` becomes `documents/clientes/a`, never
  `documents/clientes/A`, and nothing is trimmed.
- **The format is checked, not the target.** A legacy `documents/user/<uid>`
  ref is canonical, even though this app's users live in `usuarios`. Where a
  ref should POINT is not a format question; the report shows the collections
  each field points at (`coleções apontadas`).
- **`regras.produtos[]` / `categorias[]` are id lists, not refs.** The new
  editor writes bare ids and the resolver folds both. Here a path to a ROOT
  document of the expected collection (`produtos/P1`, `documents/produtos/P1`)
  folds to `P1`; a path to anything else is `desconhecido`.
- **An array is written whole**, every other key and element kept verbatim.
- **Each changed document is ONE `update()`** of exactly the fields that
  change, guarded by the snapshot's `updateTime` (root `CLAUDE.md` rule 7,
  tier 1). A concurrent change loses the precondition, is logged as a `skip`
  (`corrida`), and nothing is overwritten.

### ⛔ The write gate — fields counted but not written yet

A field whose **current schema rejects the canonical form** is reported but
never written (`esquema.ts` `camposBloqueados`). Today that is every field
still typed `idRefSchema`: the produto and `tabMedi` media refs
(`fotos[].arquivo*OuterRef`, `videos[]`, `anexos[]`) and the two `imposto`
operação refs. The report marks them `⛔ BLOQUEADO`.

This is load-bearing, not cosmetic. The produto media readers compare the RAW
bare string today (`apps/functions/src/arquivos/mediaMarks.ts`,
`arquivoOrphanSweep.ts`), so rewriting a foto ref to `documents/arquivos/<id>`
would make the orphan sweep **delete arquivos that are still referenced**. The
gate opens on its own when those schemas move to `outerRefSchema` — a change
that must land only after the media readers compare by arquivo id.
`campos.test.ts` pins the blocked list, so that change has to update it
deliberately.

### Not walked

- `estoques` and `integracao.depositoOuterRef` — owned by `deposito-outer-ref`
  (#955).
- `historicoEstoque`, `historicoFtIni`, `historicoDeModificacoes`,
  `balanco/*/movimentos` — written only by this app, in canonical form
  (`COLECOES_NAO_CAMINHADAS` gives each reason).
- `freteInicial.integracao_path` (and its two copies) — a legacy string no
  reader uses; the schema marks it for removal.

## When — the timing is load-bearing

**ADR 0013 Phase 2, after the Firestore import, and BEFORE Phase 3 step 1 (the
functions deploy).**

- **Not earlier.** The legacy app is the sole live writer of the source project
  until the window switches it off, and it keeps writing its own forms, so any
  run before the freeze is superseded. The authoritative run is the one inside
  the window. The pass is idempotent, so rehearsal runs are safe.
- **Not after the functions deploy.** Every write fires the triggers watching
  that document — `onPedidoChanged` on `pedidos`, the media triggers on
  `produtos` / `tabMedi`, and whatever watches the other collections. Before
  the deploy, the writes fire nothing.
- **Order against the other passes.** Run it **sequentially** with the other
  passes that write `pedidos` (`pedido-itens-chaves`,
  `pedido-pagamento-micros`) and with `deposito-outer-ref`. The guard makes a
  race fail instead of lose, but there is no reason to race.

## How to run

```bash
# 0. If the key indexes were just deployed: prove each walk rides its index.
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id>

# 1. Census: every target × field × verdict, desconhecido samples, time per target.
pnpm --filter @delfrance/migrations migrate:outer-ref-formato --project <id> --report-only

# 2. Dry-run: every intended change and skip, in out/<timestamp>-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:outer-ref-formato --project <id>

# 3. Write. --escritas is optional (default 96, allowed 1–256).
pnpm --filter @delfrance/migrations migrate:outer-ref-formato --project <id> --apply [--escritas 96]
```

Each step takes `--target a,b` (collection names from `ALVOS`) to cover only
some collections — for example only the ones the rehearsal flagged, or
`--target produtos,tabMedi,imposto` once the media gate opens.

**Cost.** One key-ordered walk per target, projected to that target's ref
fields, on the declared `<collection>(__name__ ASC)` key index at the walk's
scope (`key-walks.json`; twelve of them are new with this pass). The large ones
are `mensagem`, `arquivos` and `pedidos`. Step 1 prints each target's elapsed
time: record it, because that is this pass's share of the freeze window. A full
walk is unavoidable — "not in canonical form" is no Firestore predicate.

**Writes.** One guarded update per changed document, `--escritas` in flight
(default 96; it was 16 per page) across each target's walk, through
`caminharEscrevendo` (`src/caminhada.ts`, #2303): the next page is read while
this page's writes run, and each page is still logged in walk order once its
writes settled. Not measured yet. `T_dry` is a dry-run's time (it reads exactly what `--apply` reads and writes
nothing), `W` the number of writes it plans, `L` the guarded round trip —
0.20–0.34 s from a laptop on the 2026-12 rehearsal copy
(`cliente-ultima-modificacao`, `drop-embeddings`, `pedido-itens-chaves`). The
old shape cost about `T_dry + W × L / 16`; the new one costs about
`max(T_dry, W × L / escritas)`, plus a round trip. Step 1's elapsed time per
target is that target's `T_dry`. Each target prints a progress line every 20
pages and a closing `tempo da caminhada` line (`[outer-ref-formato pedidos] …
escritas/s …`, the shared format of `README.md` § Concurrency); keep
`escritas/s` under ≈500 on a fresh import.

## Verify

1. Re-run step 1. Every field must show **0 `normalizavel`**, except the
   `⛔ BLOQUEADO` ones. This is the idempotence check.
2. Read the `desconhecido` samples in the report and the `skip` lines in the
   JSONL (`jq 'select(.kind=="skip")' out/<file>.jsonl`). Each one is a data
   question for a human. They must be resolved before the schemas are hardened,
   because a hardened schema rejects them.

## Rollback

Every `change` line in the JSONL carries the field's full previous value
(`from`; a native reference is logged as `{ "referenciaNativa": "<path>" }`).
Restoring a document means writing `from` back to that field. A rollback before
the functions deploy fires nothing either.
