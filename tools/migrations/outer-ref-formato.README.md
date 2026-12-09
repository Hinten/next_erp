# Migration: every document reference in ONE format

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-outer-ref-formato/` — `campos.ts` is the table (which collections,
which fields), `transform.ts` the decision, `esquema.ts` the write gate,
`migrate.ts` the I/O.

## Why

Reference fields (`*OuterRef`, `*OuterReference`, and a few plain strings) are
stored as doc-path **strings** in more than one wire form:

| Form             | Example                                        | Where it comes from                                              |
| ---------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| canonical        | `documents/clientes/C1`                        | this app (`toOuterRef`), the legacy `OuterRefField.toJson`       |
| bare             | `clientes/C1`                                  | this app's older media/imposto refs; none on the production copy |
| leading slash    | `/documents/clientes/C1`, `/clientes/C1`       | shapes the legacy ODM itself normalises (`types.dart:169`)       |
| resource name    | `projects/p/databases/d/documents/clientes/C1` | not expected — recognised defensively                            |
| native reference | a Firestore `reference` value, not a string    | not expected — recognised defensively                            |

The report counts each form per field, so the rehearsal says which ones the
corpus really holds. On the production copy every field of the
table holds only the canonical one. #955
blamed the bare form on the legacy `pathNoDocuments`, from reading code: that
getter builds ids, comparisons and URLs, and the one way the legacy ODM writes a
reference (`OuterRefField.toJson`) always adds `documents/`.

`audit:outer-ref` (`outer-ref-auditoria.README.md`) checks that zero without this
pass's table or classifier.

Readers cope through about forty two-form queries (`in [canonical, bare]`,
`contaRefForms`, `formasDoDepositoLi`, …), and several single-form queries
already miss the other form silently. This pass makes the stored data match ONE
format, so that the schemas — and then the readers — can accept that format
alone. Nothing in the read path is narrowed by this pass: hardening is the
follow-up, gated on its rehearsal.

## What it changes

It walks the 28 collections in `ALVOS` (`campos.ts`) and reads every reference
field of each. Per **value** (an array yields one per element):

| Verdict        | Meaning                                                                                          | Written?    |
| -------------- | ------------------------------------------------------------------------------------------------ | ----------- |
| `ausente`      | `undefined` / `null`                                                                             | no          |
| `canonico`     | already `documents/<col>/<id>`                                                                   | no          |
| `normalizavel` | one of the forms above, of a valid document path                                                 | **yes**     |
| `desconhecido` | anything else: a bare id, an odd segment count, `''`, `a//b`, a number, a parent that is no map… | no — logged |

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

### The write gate — nothing is blocked today

A field whose **current schema rejects the canonical form** is reported but
never written (`esquema.ts` `camposBloqueados`); the report marks it
`⛔ BLOQUEADO`. Every schema accepts `documents/<col>/<id>` now, so the list is
empty and `campos.test.ts` pins it that way. The last fields to open were the
produto and `tabMedi` media refs and the two `imposto` operação refs.

⚠️ **On a project with the `storage` functions deployed, they must include
#2305** before this pass (or the app) writes a canonical media ref. Older code
compares the raw string: it reads the rewritten ref as a removed photo, marks
the file, and the sweep **deletes an arquivo that is still referenced**. In the
cutover window no function is deployed yet, so nothing fires.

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

# 3. Write. --escritas is optional (default 160 for this pass, allowed 1–256).
pnpm --filter @delfrance/migrations migrate:outer-ref-formato --project <id> --apply [--escritas 160]
```

Each step takes `--target a,b` (collection names from `ALVOS`) to cover only
some collections — for example only the ones the rehearsal flagged, or
`--target produtos,tabMedi,imposto` for the media and imposto refs.

### In the window: step 3, then step 1 as the check

**Rehearsal:** steps 0–3, then step 1 again. **Freeze: step 3, then step 1.** Two
walks, not four. `--apply` prints the same census as `--report-only` (of the
documents as it READ them, before its writes), so a report before it adds
nothing; and the dry-run's decisions were reviewed at the rehearsal. An unknown
value the rehearsal did not have is left alone and logged, never written.

### Speed

Four targets are walked at once (`ALVOS_EM_PARALELO`), the largest first, each on
its declared `<collection>(__name__ ASC)` key index (`key-walks.json`), projected
to the top-level fields that hold its refs. The query shape is the old one; only
the page is larger (1000 documents, not 300), so there is no new index. A full walk is unavoidable — "not
in canonical form" is no Firestore predicate.

All the targets share **one** write budget:

- `--escritas` is the total in flight, whatever the number of targets, and the
  targets take turns in it;
- starts are paced (`cadencia.ts`): 150/s at first, rising to a cap of **450/s**
  over two minutes, under Firestore's 500/s guidance for a fresh import. Because
  the pace holds the rate, this pass's default width is 160 and not the shared 96.

So a run takes about `max(T_reads, W ÷ rate)`: `W` is the documents to write
(`precisam de escrita`), `rate` is `min(450, escritas ÷ L)`, `L` the guarded round
trip.

**Census of the production copy (`migracacao-teste`, 2026-12-08, `--report-only`
with the old one-at-a-time code): 1,530,905 documents in 40 min 25 s, 0
`normalizavel`, 0 `desconhecido`.** So on that copy `W` is 0 and only the reads
cost time. One caveat: `conversa-cliente-outer-ref` had already run there (1,580
writes when it was measured), so the copy does not show `chat.clienteOuterRef` as
imported.

**The four-at-once version read the same copy in 3 min 05 s** (same total, 0 to
write). That run fetched `freteInicial.<ref>` alone; the pass now fetches
`freteInicial` and `freteNoMomentoDoCheckout` whole, so that a parent of the wrong
shape is reported instead of read as absent. The scan is the same, the download is
larger, and the new time is **not measured**: time one `--report-only` before the
window. The projection made before that run:

| Input                   | Value               | Source                                                            |
| ----------------------- | ------------------- | ----------------------------------------------------------------- |
| Documents walked        | 1,530,905           | measured (the census above)                                       |
| One walk at 1000 a page | 1,800–2,050 docs/s  | measured on `clientes`, `chat`, `mensagem`                        |
| Several walks at once   | ≈5,260 docs/s       | measured: 8 key ranges of `pedidos`, 300 a page, 30,000 documents |
| `T_reads`               | ≈5 min              | estimated: 1.53 M ÷ 5,260                                         |
| `L`                     | 0.20–0.34 s         | measured from a laptop                                            |
| Write rate              | 297/s at width 96   | measured (`nfe-totais`)                                           |
| Write rate at width 160 | up to the 450/s cap | estimated: 160 ÷ 0.34 = 470                                       |

With few or no writes, as on that copy, `--apply` plus the check is two reads:
about **10 minutes**. The hour would still hold up to about 980,000 writes at
297/s. The write rate of this pass cannot be timed on a copy that has nothing to
write.

**Progress.** One line every 20,000 documents, over all the targets
(`[outer-ref-formato] … escritas/s …`, the shared format of `README.md`
§ Concurrency), then a closing `tempo da caminhada`. `escritas/s` is the total
Firestore sees. p50/p95 are round trips, without the pacing wait.

**If it fails.** The first failure in any target stops all of them: nothing new
starts, the writes on the wire finish and are logged, and that error is rethrown.
Re-run it. A hard kill (Ctrl-C) is different: up to 3,000 documents (4 targets ×
3 open slices × 250) can have been written without their JSONL lines.

## Verify

1. Re-run step 1. It must end with **`0 precisam de escrita`**: every field shows
   0 `normalizavel`. This is the idempotence check.
2. Read the `desconhecido` samples in the report and the `skip` lines in the
   JSONL (`jq 'select(.kind=="skip")' out/<file>.jsonl`). Each one is a data
   question for a human. They must be resolved before the schemas are hardened,
   because a hardened schema rejects them.

## Rollback

Every `change` line in the JSONL carries the field's full previous value
(`from`; lines are in walk order within a target, and targets interleave; a native reference is logged as `{ "referenciaNativa": "<path>" }`).
Restoring a document means writing `from` back to that field. A rollback before
the functions deploy fires nothing either.
