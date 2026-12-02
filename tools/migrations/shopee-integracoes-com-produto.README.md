# `shopee-integracoes-com-produto` — the Shopee anchor census

Finds every produto holding a live Shopee listing (`prodshopee` link) whose
conta is missing from `produtos.integracoesComProduto`, and adds the missing
**Shopee** contas. Add-only. Two family situations and every unreadable link are
reported, never applied.

**Status: dry run by default.** `--apply` adds Shopee contas only, through the
shared core's guarded add. The window issue is **#1910**, linked from #1208
(Phase 3).

## Why it exists

`produtos.integracoesComProduto` is the pre-filter Shopee's stock and price
discovery opens with (`paiId == null AND integracoesComProduto array-contains <conta>`,
`apps/shopee/lib/shopee/estoque/descobertaEstoque.ts`), and the web's three
manual pushes (Enviar estoque / Enviar preços / Pausar) call a Shopee conta only
when a selected produto's array names it (`apps/web/lib/marketplace/push/run.ts`).
A conta id in it means _"this account's sweeps visit this produto every run"_,
so a conta missing from it is a **silent stock and price outage**: the produto
is never selected and nothing logs a reason. A conta listed with no live
listing costs one `sem-link` row.

The Shopee link trigger (`onProdutoShopeeLinkChanged`, in the `shopee`
functions codebase) keeps the array in step with the link docs from the day it
is deployed. But a trigger fires only on a link WRITE, and a Firestore import
fires no triggers (root `CLAUDE.md` rule 8). After the production data moves,
nothing derives the array on arrival. The legacy app recomputed it on every
`save()` and appended it on its export paths, so the imported corpus is
_probably_ complete, but a legacy repair script exists for exactly this drift
(`fix_produtos_shopee.dart`), an export can die between writing the link's
`item_id` and the produto, and path-shaped entries (`'integracao/<id>'`) exist
in the legacy data. This census proves it.

## What it reads

| #   | Read                                                                                                                                                                                                | Index                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1   | `integracao`, masked to `tipo`                                                                                                                                                                      | none (a handful of docs)                                                              |
| 2   | every `prodshopee` doc: a collection-group walk by document key, masked to `contaProdutoShopeeOuterRef, item_id, estadoAnuncio`, pages of 300                                                       | **`prodshopee (__name__ ASC)`, collection group** — migration-only (#1896 deletes it) |
| 3   | the produtos those links name: point reads (`getAll`, 200 at a time) masked to `integracoesComProduto, paiId`                                                                                       | none                                                                                  |
| 4   | for each existing ROOT produto holding a live listing of a Shopee conta, its children: `produtos where paiId == <root>`, masked to `integracoesComProduto`, 8 roots at a time. **Optional** (below) | the declared `produtos (paiId ASC, nome ASC)`, by its prefix; plan unmeasured (below) |
| 5   | **`--apply` only:** per `shopee-ausente` pair, inside the guarded add's transaction, the produto's whole `produtos/<id>/prodshopee` subcollection, unfiltered (the shared survivor read)            | none declared; plan unmeasured, expected partition-bounded (below)                    |

The mask of read 2 is exactly what the two shared readers read: `anuncioShopeeVivo`
reads `item_id` and `estadoAnuncio`, `contaDoLinkShopee` reads
`contaProdutoShopeeOuterRef`. `substituidoPorLinkDocId` is deliberately not
read: the trigger counts a superseded listing too, so the census must.

Why a key walk and not a per-conta query: the only composite on the group is
`(item_id, contaProdutoShopeeOuterRef)`, which a conta-only filter cannot ride
(it would full-scan the group per conta, billed by data scanned), and an
equality on the two canonical ref forms misses a ref the shared reader folds (a
leading slash) and every listing of a conta whose doc is gone, the silent
direction.

**Read 4 is optional, so the window pays for it at most once.** It feeds only
the report-only `shopee-filho-sem-conta` class: the gate, the plan and every
other row are decided from reads 1 to 3, identically with or without it
(`opcoes.ts` and the tests pin that).

- `--apply` never runs it: the dry run right before has just reported the
  class, and the apply never touches a child.
- `--sem-filhos` skips it on a dry run or `--report-only`. The runbook passes
  it on the pre-flight count and on the verification dry run.
- A run that skips it prints `FILHOS: NAO-AVALIADO (<why>)` below the gate, so
  the missing `shopee-filho-sem-conta` line is never read as zero.

⚠️ **Reads 4 and 5 are unmeasured.** Read 4 is an equality on `paiId` with no
order, which the `produtos (paiId ASC, nome ASC)` index serves by its prefix;
the Shopee stock discovery runs the same `paiId == <anchor>` shape in
production. Read 5 is the same unfiltered read of one parent's subcollection the
trigger's remove runs at runtime; the repo's staging plans show such a read
compiling to a **partition-bounded** scan over that parent's docs, but that was
the pipeline `subcollection()` stage, not a classic query through `tx.get`, and
it predates the new `prodshopee (__name__ ASC)` collection-group index, which
the planner could now prefer. Both are measured in the rehearsal (step 4).

The rest is an estimate, not a measurement: one key-walk page per 300 links,
one `getAll` per 200 produtos, one small query per root on a dry run. The run
prints the real counts.

## What it decides

A conta belongs on the produto **whose own subcollection holds the link**,
never on a parent or a child: the trigger's rule. The readers are imported from
`@delfrance/schemas`, so there is one copy of each rule:

- A listing counts when `anuncioShopeeVivo` says so: a positive numeric
  `item_id`, and an `estadoAnuncio` other than `removido`. Absent and `null`
  count (never folded is not evidence of anything); paused, banned and
  superseded listings count. A draft (`item_id: null`), `item_id` `0` or stored
  as text does not.
- Its conta is `contaDoLinkShopee`: `contaProdutoShopeeOuterRef`, where both
  stored ref forms and a leading slash read the same conta. **Not**
  `contaOuterRef`, which is Mercado Livre's field name.
- `variashopee` links are never read: a child link never exists without its
  parent link of the same conta, so the trigger has no variação twin either.

A gap (`shopee-ausente`), and so an add, names a conta only when it is an
existing `integracao` doc of the Shopee `tipo` (`5`, a number). ⚠️ That check is
load-bearing: an id of another tipo added here would be removed by that
channel's own reconcile, and the two scripts would flip the array back and
forth.

Membership is checked with **no fold on the stored side**: the exact
`array-contains` the sweeps run. `' S1'` or `integracao/S1` in the array does
not hold `S1`.

## The classes

Every row of the JSONL is one finding. Rows are sorted by path, then conta,
then class, so two dry runs over the same data are byte-identical.

| Class                         | Gated   | Applied | Meaning                                                                                                                                                                                             |
| ----------------------------- | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shopee-ausente`              | **yes** | **yes** | a Shopee conta with a live listing on the produto, missing from the array (absent, `null` or an array without it)                                                                                   |
| `shopee-campo-invalido`       | **yes** | no      | the stored field is neither absent, `null` nor an array. A union would overwrite it, so a person fixes it (below)                                                                                   |
| `shopee-conta-inexistente`    | no      | no      | a live listing whose conta doc does not exist. Printed as a WARNING beside the gate                                                                                                                 |
| `shopee-conta-de-outro-tipo`  | no      | no      | a live listing whose ref names a conta of another channel                                                                                                                                           |
| `shopee-conta-ilegivel`       | no      | no      | a live listing whose conta ref reads as no conta at all (malformed, absent, another collection's, or only Mercado Livre's `contaOuterRef`). Invisible to the trigger and the sweeps alike           |
| `shopee-produto-ausente`      | no      | no      | an orphan link: its produto doc does not exist                                                                                                                                                      |
| `shopee-caminho-inesperado`   | no      | no      | a link doc that is not at `produtos/<id>/prodshopee/<doc>`                                                                                                                                          |
| `shopee-vinculo-em-filho`     | no      | no      | a live listing held by a produto that has a `paiId`. The sweeps' `paiId == null` pre-filter never selects it, whatever its array says. The add still applies (the trigger's rule); a person decides |
| `shopee-filho-sem-conta`      | no      | no      | (read 4) a child of a root with a live listing, whose own array lacks that conta. Measures the known limit below; never applied                                                                     |
| `entrada-em-forma-de-caminho` | no      | no      | the array holds an `integracao/<id>`-shaped entry. Inert for every sweep, and left in place                                                                                                         |

Only LIVE listings are judged for the conta classes; a removed listing or a
draft needs no conta. Every link is placed, though: an orphan or a misplaced
link is reported whatever its state.

**The known limit `shopee-filho-sem-conta` measures.** The legacy app stamped
the conta on children too; this app's trigger stamps the anchor alone. Selecting
**only** such a child in `/produtos` therefore dispatches nothing to Shopee
(`apps/web/lib/marketplace/push/README.md`); `/produtos` lists parents by
default. It is not a data problem and not this census's to fix: an add on a
child would be a conta no trigger ever removes.

Row shapes (the runner's):

- `shopee-ausente` is a `change`: `path` = `produtos/<id>`, `field` =
  `integracoesComProduto`, `from` = the stored value, `to` = the conta id.
- Every other class is a `skip`: `reason` = the class, `value` =
  `{ conta, valor }` (stored fields only, never a name).
- On `--apply`: a `change` with `field: "aplicado"` per add that committed, and
  a `skip` with `reason: "divergente"` per add the core declined (below).

## The gate

```
GATE shopee: ausente=<n> campo-invalido=<m> contas-shopee=<c> anuncios-vivos=<k> produtos=<p> => PASSA|BLOQUEIA
```

- It passes only with `ausente=0 campo-invalido=0`, **and** `contas-shopee` and
  `anuncios-vivos` above 0. Every other class prints a count and gates nothing.
- `anuncios-vivos` counts the listings actually judged: live, of a Shopee conta,
  at a well-formed path, under a produto that exists. The summary splits it per
  conta (`shopee conta=<id> anuncios-vivos=<n>`). Compare each against that
  shop's live listing count in Seller Centre, and a re-run's against the first
  run's.
- ⛔ **`GATE shopee: NAO-AVALIADO <motivo>` is a stop, not a pass.** The script
  exits 1 before writing any row, in every mode:
  - `sem-contas-shopee` — no `integracao` of the Shopee tipo (refused before the
    walk);
  - `sem-anuncios-vivos` — Shopee contas exist, but no live listing was judged
    (refused before read 4).

  The plausible causes are the wrong project, the wrong database or an
  incomplete import, and on every one of them the plain counts would read
  `0 0`. One more for `sem-anuncios-vivos`: every live listing names a conta id
  that no longer exists (a re-created conta). That refusal still prints the
  count table and the `AVISO` line below, and the table names the id the
  listings point at.

- `AVISO shopee: conta-inexistente=<n>` beside the gate: a bulk count there with
  a gate of `0 0` (or `NAO-AVALIADO`) is what listings pointing at a re-created
  conta id look like. Read the table and the JSONL before going on.
- `FILHOS: NAO-AVALIADO (<why>)` when read 4 was skipped (`--apply`, or
  `--sem-filhos`): the class was not read, not zero.
- For `--apply`: `adicionados=<k> divergentes=<d>`, then the reminder to re-run
  the dry run; the runner's closing `<k> writes` matches `adicionados=`.
- For an aborted `--apply`:
  `ABORTADO adicionados=<k> divergentes=<d> falharam=<f> nao-tentados=<n>`,
  then the error, then the runner's own `ABORTED` line.

Exit code: `0` for a completed run, findings or not; `1` on a refusal or a
crash.

## What `--apply` writes

For each `shopee-ausente` pair, one call of the core's **guarded, read-derived
add** (`adicionarContaSeViva`, `@delfrance/data/admin/produtos`), bound to the
shared Shopee survivor read (`sobrevivemAnunciosDoProduto`, the same one the
trigger's remove runs), through the shared apply leg
(`src/ancora/aplicarAdicoes.ts`, also the Loja Integrada census's). Never the
trigger's unguarded add: this census's evidence is a walk page read earlier,
and a stale union landing after the listing was removed would stay listed for
good, because the removal's own trigger already ran and ignores every later
write to a link that no longer counts. The core re-reads the produto's links
and adds only while one still counts.

- A `divergente` row means the core declined: the listing stopped counting, or
  the produto is gone. It is not a change. A re-run classifies it afresh.
- Anything the core throws aborts the run. It is idempotent: run it again.
  Before it exits, every add already in flight (up to 8) settles, and no new
  add starts, not even the next conta of a produto already in flight. Every add
  that started gets its row, in plan order: `aplicado`, `divergente`, or a
  `skip` with `reason: "falhou"` for the add that threw. A `falhou` add may or
  may not have committed; the next dry run says which. `nao-tentados` is what
  the next `--apply` still has to do.
- Each write is one `arrayUnion` of one Shopee id. The script never removes an
  id, never rewrites the array (foreign ids, duplicates and path-shaped entries
  survive), never writes a child, and writes no link doc.
- The core writes on its own, outside the runner's `BatchWriter`, and each add
  that committed is reported to it, so the runner's closing `writes` figure and
  an `aborted` record's `committedWrites` equal `adicionados=`.

**Fixing a `shopee-campo-invalido` row:** read the stored value from the row,
then delete the field or set it to an array by hand, then run `--apply` again,
which adds the conta.

## Running it

Run from the repo root. `--project` is required and is matched against the
service account (`src/admin.ts`), so a credential for another project refuses
to run.

1. **Right before the first dry run, after the import:** prove the walk rides
   its key index. Run from `tools/migrations`:

   ```bash
   node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only prodshopee
   ```

   Exit 0 means the walk seeks. ⚠️ Before the import the group is empty and the
   checker exits 2 ("unverified"), so this probe means nothing earlier. The
   index itself deploys with the other indexes, before the import.

2. The pre-flight count, no rows, without read 4:

   ```bash
   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <project-id> --report-only --sem-filhos
   ```

3. The dry run, with every row in
   `tools/migrations/out/<stamp>-shopee-integracoes-com-produto-dryrun.jsonl`.
   This is the one run that pays for read 4:

   ```bash
   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <project-id>
   ```

4. **Only if** the gate reads anything but `0 0`, **and on the operator's
   explicit go after reading the dry run**: fix the `shopee-campo-invalido` rows
   by hand, then apply (read 4 is never run here):

   ```bash
   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <project-id> --apply
   ```

5. **The dry run again**, without read 4. It must read
   `GATE shopee: ausente=0 campo-invalido=0` with the same `contas-shopee` and
   an `anuncios-vivos` at or near the first run's. That is the idempotence
   check, and the proof that the census and the trigger's survivor read agree:

   ```bash
   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <project-id> --sem-filhos
   ```

Record the gate lines of steps 3 and 5 (and, if step 4 ran, its
`adicionados=` line) on #1910: the issue stays open until the run is recorded.

**How to verify beyond the gate:** spot-check one produto per Shopee conta: the
`/produtos` Canais column shows the Shopee conta. After the step-22 flip, an
Enviar estoque on that produto reaches the Shopee conta (a row in the progress
dialog, not "Produto não tem integrações").

## Ordering

- **After the Phase 2 import, and after `functions:shopee` is deployed** (the
  trigger is live): the census converges the array once, and the trigger keeps
  it converged. If the census runs before that deploy, every link write in
  between re-opens a gap. `functions:shopee` itself waits for the Phase 2b
  Shopee `int_frete` pass (#1889).
- **Right after the Mercado Livre `integracoesComProduto` reconcile (#944)**, in
  #1208's Phase 3.
- ⛔ **Never while the Mercado Livre reconcile's `--apply` is running.** That
  script writes the whole array from a page read, in a batch with no
  precondition (#2124), so an add of this census landing between its read and
  its commit is lost. In sequence the two are safe in either order: the
  reconcile passes every non-Mercado Livre id through.
- **Either order with the Loja Integrada census** (`li-integracoes-com-produto`):
  both only add, through the same guarded core. That census reports
  `shopee-ausente` as a cross-check; it should read 0 once this one has run.
- **Before the Shopee stock and price valves are relied on.**

## Out of scope

- The reverse gap (a Shopee conta in the array with no live listing) is not
  reported: this census never removes, the trigger's remove owns it, and a
  false positive costs one skipped sweep row.
- Other channels' links: the Mercado Livre reconcile and the Loja Integrada
  census own theirs. Amazon's window work owns its anchor.
- The legacy `marketplace[]` / `marketplaceIds[]` arrays are not link evidence.
- Adding a conta to a child (`shopee-filho-sem-conta`): see the known limit
  above.

## Rehearsal

Every step is the owner's (root `CLAUDE.md` rule 8: the index deploy, the hand
edits, the runs). Staging carries none of the production history, so a `0`
there proves nothing about production; the rehearsal proves the mechanics.

1. If staging holds no live Shopee listing, write one test link by hand (the
   `sem-anuncios-vivos` refusal stops a run that judges none).
2. Remove that test produto's Shopee conta from its array by hand.
3. Dry run (`ausente` at least 1, the test produto among the rows), `--apply`,
   dry run (`0 0`).
4. **The per-produto read measurement (reads 4 and 5).** Explain, through the
   SDK's pipeline translation with `analyze` (Enterprise refuses the classic
   `explain()`; `scripts/check-key-walks.mjs` shows how), outside any
   transaction, in a database where the groups hold docs of MORE than one
   produto:
   - read 4: `produtos where paiId == <root>` with its `select` mask;
   - read 5: `db.pipeline().createFrom(produtoShopeeLinkCollection.ref(db, { produtoId: P }))`,
     no projection, as the survivor read runs it.

   Pass: an index seek on `paiId` for read 4, and a partition-bounded access (a
   non-root `partition:`) for read 5, with rows scanned at or near the answer's
   own size. Record the plans on #1910.
   - Read 4 wide: pass `--sem-filhos` on every window run (the class is
     report-only).
   - Read 5 wide: declare `prodshopee (__name__ ASC)` at **COLLECTION** scope as
     a permanent index (the runtime trigger's remove uses the same read), pin it
     in a test, and route its production deploy through #1208. Ask before
     opening its issue.

⛔ **Agents never run this.** It runs in the migration window only (root
`CLAUDE.md` rule 8, ADR 0013).
