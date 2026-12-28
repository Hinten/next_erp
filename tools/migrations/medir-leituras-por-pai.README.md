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

Each parent is the **first** of its group in key order. An unordered `get()`
scans the whole group wherever its parent sits, but a `limit(1)` read stops at
the parent's first row. So its counts look small here, and only its shape
judges it.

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

## Measured on `migracacao-teste`, 2026-12-04

The full run, classic proxy plans, 3 timed `get()`s each:

| Read                                                | Rows read / returned | Read units | `get()` p50 |
| --------------------------------------------------- | -------------------- | ---------- | ----------- |
| `pedidos/{id}/pagamentos` `get()`                   | 189,378 / 1          | 16,738     | 605 ms      |
| `pedidos/{id}/nfev4` `get()`                        | 160,131 / 1          | 10,560     | 368 ms      |
| `pedidos/{id}/checkout` `orderBy(timestamp desc)` ¹ | 98,042 / 1           | 5,906      | 523 ms      |
| `chat/{id}/mensagem` `orderBy(timestamp desc)` ¹    | 42,980 / 1           | 1,996      | 316 ms      |
| `produtos/{id}/estoques` `get()`                    | 37,198 / 1           | 3,703      | 203 ms      |
| `produtos/{id}/variacaoMercadoLivre` `get()`        | 27,185 / 1           | 2,444      | 203 ms      |
| `produtos/{id}/variashopee` `get()`                 | 15,634 / 1           | 1,111      | 192 ms      |
| `pedidos/{id}/incidentes` `get()`                   | 11,594 / 2           | 893        | 204 ms      |
| `produtos/{id}/prodAmazon` `get()`                  | 10,730 / 1           | 725        | 214 ms      |
| `produtos/{id}/produtolojaintegrada` `get()`        | 8,183 / 1            | 651        | 198 ms      |
| `pedidos/{id}/linkPgtoMercadoPago` `get()`          | 3,363 / 1            | 313        | 210 ms      |
| `produtos/{id}/produtoMercadoLivre` `get()`         | 3,189 / 1            | 266        | 220 ms      |
| `produtos/{id}/prodshopee` `get()`                  | 1,685 / 1            | 151        | 202 ms      |
| `produtos/{id}/imposto` `get()`                     | 5 / 1                | 2          | 243 ms      |
| `orderML`, `produtoMagalu2` `limit(1).get()` ²      | 1 / 1                | 2          | ~200 ms     |

¹ `.limit(1)`. ² FAIL on the shape, see 5 below.

- **PASS**: the `chat/{id}/mensagem` key range (a ranged seek on the group key
  index, 11 for 11); `nfev4` `orderBy(ultima_modificacao desc).limit(1)` and
  `incidentes` `orderBy(timestamp desc)` (TableScans of the one pedido);
  `pagamentos` `orderBy(dataCadastro desc)` and `historicoEstadoPedido`
  `orderBy(data desc)` (COLLECTION-scope indexes bounded to the pedido).
- **EMPTY**: `operacao/{id}/regras` and `categorias/{id}/imposto` hold no
  document in the copy.
- **Controls**: `itens` was not measured, because none of the five pedidos
  tried had one. `historicoFtIni` `get()` rode its COLLECTION `(data DESC)`
  index bounded to the pedido: 2 rows for 2.

What that shows:

1. **13 of 13** unordered `get()`s on a subcollection with a group key index
   ride it with no range and scan the whole group. The same reads as a
   pipeline **without** the `__name__` sort are TableScans of the one parent
   that read only what they return. The implicit sort is the cause.
2. From the operator's machine a bounded read takes about 190 to 210 ms. The
   group scans add about 400 ms on `pagamentos`, 330 ms on `checkout`, 170 ms
   on `nfev4` and 120 ms on `mensagem`; the smaller groups are within noise.
   The main cost is billing: 16,738 read units per `pagamentos` read, against 2.
3. Two **ordered** reads ride a group index that is **not** a migration key
   index: `mensagem (timestamp DESC)`, read once per conversa tile
   (`lastMensagemQuery.ts`), and `checkout (timestamp ASC,
usuarioCheckoutFretePedidoOuterRef ASC)`, scanned backwards. Deleting the
   key indexes (B) does not touch them.
4. **The planner prefers a COLLECTION-scope index when both scopes deliver the
   order.** `pagamentos` has `dataCadastro DESC` at both scopes, and the
   ordered read took the COLLECTION one (`partition: /pedidos/<id>`, 1 row).
   That is one non-key pair; experiment A checks the key pair.
5. A `limit(1)` read looks cheap here only because the probe's parent sorts
   **first** in its group (`paisComDocumentos` seeks from `<pai>/!`). #2304
   read 50,471 `orderML` rows for a random pedido. The verdict judges the
   shape, so both still FAIL.

## The decision it feeds

There are two ways out. Both are index or runbook changes. **No code change is
proposed**: about 150 call sites, including web listeners and transactions,
make a per-site shape change the wrong altitude.

**A. A COLLECTION-scope twin.** Declare `<sub> (__name__ ASC)` at COLLECTION
scope beside each group key index whose subcollection is read per parent. It
delivers the same key order and is bounded by the parent's partition. The
`dataCadastro` pair (point 4 above) says it should win; experiment A checks
the key pair. The two ordered reads in point 3 need the same kind of twin:
`mensagem (timestamp DESC)` and `checkout (timestamp DESC)`.

- Costs: one more index entry per document in those subcollections, during the
  import (the window's downtime budget) and on every write while it lives.
- Lifetime: tied to its group twin. #1896 deletes both, except
  `produtolojaintegrada`'s twin, which stays as long as its permanent group
  index, and `prodAmazon`'s twin, a `PERMANENTES` row in
  `src/keyWalks.indexes.test.ts` that stays after its group index goes.

**B. Delete the migration-only group key indexes before go-live.** That means
moving the group half of #1896 from "after the cutover" to the window's last
step, once every group key walk has run.

- Costs: no new indexes. It needs every group key walk finished inside the
  window, and a rerun afterwards means rebuilding that index.
- `produtolojaintegrada` still needs its permanent twin (A) either way, and so
  do the two ordered reads in point 3.
- The reads return to the no-key-index plan. The `historicoFtIni` control
  approximates that, and experiment B measures it.

⚠️ Either way, #1896's own check is a trap for these reads. Its step "check
Query Insights … if a production query turns out to depend on one, keep it"
will find these per-parent reads riding the group key indexes. They do not
depend on them; they are made worse by them.

### Experiment A: does a COLLECTION twin win? (on `migracacao-teste`, by hand)

Creating an index is a deploy-class step. Run it only on the throwaway copy,
only if you choose to, and never on staging or production.

1. Create the three twins. Each command waits until its index is `READY`
   (minutes: the copy holds about 189k `pagamentos`, 98k `checkout` and 43k
   `mensagem` documents). The density is `dense` on purpose: an entry in
   `firestore.indexes.json` with no `density` deploys as `DENSE` on Enterprise
   (`packages/config-eslint/rules/firestore-text-index.test.js`), so this is
   the index the eventual deploy would build. `any-api` matches every entry
   that declares an `apiScope`.

   ```powershell
   gcloud firestore indexes composite create --project=migracacao-teste --database=default --collection-group=pagamentos --query-scope=collection --api-scope=any-api --density=dense --field-config=field-path=__name__,order=ascending
   ```

   ```powershell
   gcloud firestore indexes composite create --project=migracacao-teste --database=default --collection-group=mensagem --query-scope=collection --api-scope=any-api --density=dense --field-config=field-path=timestamp,order=descending
   ```

   ```powershell
   gcloud firestore indexes composite create --project=migracacao-teste --database=default --collection-group=checkout --query-scope=collection --api-scope=any-api --density=dense --field-config=field-path=timestamp,order=descending
   ```

2. Rerun the probe on those three subcollections:

   ```powershell
   pnpm --filter @delfrance/migrations medir:leituras-por-pai --project migracacao-teste --service-account <the copy's key> --only pagamentos,mensagem,checkout
   ```

   Expected: the three FAILs become `PASS`, each riding a `/pedidos/<id>/…`
   or `/chat/<id>/…` index with a `partition:` naming the parent, and the run
   exits 0. Then delete the twins, or keep them for the rehearsal.

### Experiment B: what does the read cost with no group key index?

Delete one migration-only group key index on the copy, rerun `--only <sub>`,
then recreate it before the next rehearsal of its walk. `nfev4` is the
strongest case, because it also has nine other group indexes and no
COLLECTION-scope one. Check that no rehearsal is about to walk it first
(`key-walks.json`).

Either result needs your decision before it becomes a `firestore.indexes.json`
change or a #1208 / #1896 runbook step.
