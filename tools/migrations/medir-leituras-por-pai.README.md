# `medir:leituras-por-pai`: do the app's per-parent subcollection reads stay inside their parent?

A **read-only** probe. It writes nothing to Firestore and has no `--apply`. It is
**not** a cutover step. It turns one measured finding into a decision: which
index change (or runbook change) keeps the app's runtime reads off the
migration-only collection-group key indexes.

## The finding it starts from

On 2026-12-03 the `medir:pedidos` probe (#2304) explained, on `migracacao-teste`
(the Enterprise copy of production, database `default`), the read every NF-e
emission makes: `pedidos/{id}/pagamentos`, unordered
(`apps/nfe/lib/nfe/orchestrator/bundle.ts`). Its plan
(`src/2026-12-medir-leituras-por-pai/__planos__/pagamentos-grupo-inteiro.txt`):

- the access rode `**/pagamentos (__key__ ASC)`, the **COLLECTION_GROUP** key
  index #1895 declared for the migration key walks (`key-walks.json`), with no
  range (`ranges: /`);
- a residual `• Filter` kept the one parent,
  `parent($key_6) == ref(…/pedidos/<id>)`, and discarded 189,377 rows;
- it read 189,378 index rows (65.4 MiB, 16,738 read units, ~420 ms) to return
  **1** document.

`pedidos/{id}/orderML` did the same on `**/orderML (__key__ ASC)`: 50,471 rows
for 1. A classic query is always ordered by `__name__`. The group key index is
the one index that delivers that order, so the planner takes it, and it does
not turn `parent == X` into a key range.

The evidence points at the key-walk indexes as the cause. Before they existed,
a predicate-less per-parent read compiled to a partition-bounded `TableScan` of
that one parent's subcollection (ML stock gate run 2, 2026-07-28, in the header
of `apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.ts`). The same
gate run showed a COLLECTION-scope index bounding a per-parent read to its
partition. Both were pipeline `subcollection()` probes, not classic reads, which
is why this probe has controls.

## How far it reaches

An inventory of `apps/*` and `packages/*` (2026-12-03) found about **150**
runtime reads of one parent's subcollection, for 23 of the 28 subcollections
that carry a group key index. Almost every server read is an unordered
`.get()` or `tx.get()` of the whole subcollection, which is exactly the shape
above. Some of the hot ones:

| Subcollection                                                                                | Read on                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pedidos/{id}/pagamentos`                                                                    | every NF-e emission; `tx.get` in every Mercado Pago and ML payment notification, the Shopee payment import, payment-link creation                     |
| `operacao/{id}/regras`, `{produtos,categorias}/{id}/imposto`                                 | every NF-e emission (imposto once per item); the ML and Shopee tax resolvers                                                                          |
| `pedidos/{id}/nfev4`                                                                         | consultas, the Shopee and Amazon NF-e upload tasks, payment-link creation (`tx.get`), the despacho checkout; ordered listeners per `/pedidos` NF cell |
| `produtos/{id}/estoques`                                                                     | every ML publish (per produto and child), ML/Shopee/Amazon imports, the pedido line listener                                                          |
| `produtos/{id}/{produtoMercadoLivre,variacaoMercadoLivre,prodshopee,variashopee,prodAmazon}` | every ML/Shopee publish, stock sends, link-change triggers (`tx.get`)                                                                                 |
| `produtos/{id}/produtolojaintegrada`                                                         | every Loja Integrada stock and price send; once per page of the nightly reconcile                                                                     |
| everything under a deleted produto, operação, categoria                                      | `deleteSubtree` cascades (`listCollections()` + key-only pages)                                                                                       |

⚠️ `produtolojaintegrada`'s group key index is **permanent**
(`keyWalks.indexes.test.ts`), so its reads keep this plan after #1896.

⚠️ Seventeen of those reads run inside a transaction (`tx.get`). Whether a `tx.get` that
scans a whole group also takes locks over what it scanned is **not measured**;
if it does, one payment notification would contend with writes to every
pedido's `pagamentos`.

`src/2026-12-medir-leituras-por-pai/alvos.ts` lists one shape per subcollection
with its main readers. `alvos.test.ts` keeps each cited `file:line` honest.

## Run it

On the Enterprise copy only. An agent never runs it, not even read-only.

```powershell
pnpm --filter @delfrance/migrations medir:leituras-por-pai --project migracacao-teste
```

| Flag                       | Default  | Meaning                                                                                                      |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `--project <id>`           | required | Matched against the service account (`src/admin.ts`).                                                        |
| `--only <subs>`            | all      | Comma-separated subcollection ids, e.g. `--only pagamentos,orderML`.                                         |
| `--reps <n>`               | `3`      | Classic `get()`s timed per read, one after another. `0` skips timing.                                        |
| `--plans`                  | off      | Also print every plan on stdout. They are always written to `out/<stamp>-medir-leituras-por-pai-planos.txt`. |
| `--service-account <path>` | env      | As in the other scripts.                                                                                     |

It refuses `--apply`, `--report-only`, `FIRESTORE_EMULATOR_HOST` and a
Firestore **Standard** database. After a fix the same command is the gate:

| Exit | Meaning                                                                                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `0`  | every measured target read stayed inside its parent (`PASS` or `PASS*`)                                                 |
| `1`  | at least one target read scans beyond its parent (or a bad flag)                                                        |
| `2`  | none does, but the run is **incomplete**: a target with documents got no verdict, or no target was measured. Not a pass |

A target whose subcollection has no document anywhere prints `EMPTY` and does
not block: there is no other parent for it to scan.

**Paste back** the console output and the `out/…-planos.txt` file.

## What it prints

For each target it finds one parent that holds documents, through the group
key index itself. That read starts at a key bound (`<parent>/!/<sub>/!`) and
returns at most 20 rows. Then for that parent:

1. **classic proxy**: the app's classic query, explained through
   `db.pipeline().createFrom(query)` with `analyze`, as #2304 did. Verdicts:
   - `PASS`: read at most the rows it returned, plus one;
   - `PASS*`: read more, but every access node is bounded to a `partition:`
     that names this parent. That is work inside the parent, such as an
     `orderBy(x desc).limit(1)` sorting one pedido's NF-es, not a scan beyond
     it. It passes the gate and is counted apart;
   - `FAIL` `varre-o-grupo`: the diagnosed shape. It rides `**/<sub>` with no
     range and keeps the parent in a residual Filter. This is judged on the
     shape, not the counts, so a group that holds one parent cannot pass by
     luck;
   - `FAIL` `varre-alem`: no such shape, but a parent Filter discarded rows, or
     it read more rows than it returned with no access bounded to the parent's
     partition;
   - `UNPROVEN`: no plan (a 0-row execution prints none, a refused explain
     prints none), no counters, or an access bounded to a partition that does
     not name the parent. On a target, it makes the run exit 2.
2. **pipeline, no sort**: for the unordered and limit-only shapes, the same
   read as `db.pipeline().collection(path)`, without the implicit `__name__`
   sort. It shows whether the sort is what pulls the planner onto the key index.
   It is a mechanism check, not a proposed fix: 150 call sites, listeners and
   transactions cannot move to pipelines.
3. **classic get p50 / max**: the real request's wall clock. Enterprise
   refuses classic `explain()`, so this is the only evidence about the classic
   request itself. A group scan here costs hundreds of milliseconds; a bounded
   read costs tens.

Then two **controls**, read under parents the targets found:

- `pedidos/{id}/itens` has only a COLLECTION-scope key index (permanent, for
  the LI import report). Does such an index bound a per-parent classic read?
  That is the mechanism of fix A below.
- `pedidos/{id}/historicoFtIni` has no key index at all. What does a
  per-parent read cost with no group key index to compete? That is the state
  fix B returns to.

The ordered reads (`orderBy(x desc)`, for example the `/pedidos` NF-cell
listener on `nfev4`) are in the list too. Some of their order fields have no
COLLECTION-scope index. Sorting one parent's documents is `PASS*`, but a FAIL
there may come from a different group index. Read which index each read rides
before blaming the key index.

## Cost

About one scan of each group per failing read, per execution. #2304 measured
`pagamentos` at 65 MiB / 16,738 read units and `orderML` at 13 MiB / 3,205. The
proxy plus 3 timed reads make 4 executions per read. `--reps 0` cuts that to
one; `--only` cuts the list.

## The decision it feeds

There are two ways out. Both are index or runbook changes. **No code change is
proposed**: about 150 call sites, including web listeners and transactions,
make a per-site shape change the wrong altitude.

**A. A COLLECTION-scope twin.** Declare `<sub> (__name__ ASC)` at COLLECTION
scope beside each group key index whose subcollection is read per parent. It
delivers the same key order and is bounded by the parent's partition, so it
should win. That is **unmeasured** until experiment A below.

- Costs: one more index entry per document in those subcollections, during the
  import (the window's downtime budget) and on every write while it lives.
- Lifetime: tied to its group twin. #1896 deletes both, except
  `produtolojaintegrada`'s twin, which stays as long as its permanent group
  index.

**B. Delete the migration-only group key indexes before go-live.** That means
moving the group half of #1896 from "after the cutover" to the window's last
step, once every group key walk has run.

- Costs: no new indexes. It needs every group key walk finished inside the
  window, and a rerun afterwards means rebuilding that index.
- `produtolojaintegrada` still needs its permanent twin (A) either way.
- The reads return to the no-key-index plan. The `historicoFtIni` control
  approximates that, and experiment B measures it.

⚠️ Either way, #1896's own check is a trap for these reads. Its step "check
Query Insights … if a production query turns out to depend on one, keep it"
will find these per-parent reads riding the group key indexes. They do not
depend on them; they are made worse by them.

### Experiment A: does a COLLECTION twin win? (on `migracacao-teste`, by hand)

Creating an index is a deploy-class step. Run it only on the throwaway copy,
only if you choose to, and never on staging or production.

1. Read the `density` and `apiScope` of the existing COLLECTION `itens
(__name__ ASC)` entry, and create the twin with the same values:

   ```powershell
   gcloud firestore indexes composite list --project=migracacao-teste --database=default --format=json
   ```

   ```powershell
   gcloud firestore indexes composite create --project=migracacao-teste --database=default --collection-group=pagamentos --query-scope=collection --field-config=field-path=__name__,order=ascending --density=<as itens>
   ```

2. When it is `READY`, rerun `--only pagamentos`. Expected `PASS`, riding
   `/pagamentos (__key__ ASC)`. Then delete the twin, or keep it for the
   rehearsal.

### Experiment B: what does the read cost with no group key index?

Delete one migration-only group key index on the copy, rerun `--only <sub>`,
then recreate it before the next rehearsal of its walk. `nfev4` is the
strongest case, because it also has nine other group indexes and no
COLLECTION-scope one. Check that no rehearsal is about to walk it first
(`key-walks.json`).

Either result needs your decision before it becomes a `firestore.indexes.json`
change or a #1208 / #1896 runbook step.
