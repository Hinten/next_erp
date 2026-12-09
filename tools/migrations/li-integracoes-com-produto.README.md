# `li-integracoes-com-produto` — the Loja Integrada anchor census

Finds every produto holding a Loja Integrada link whose link's conta is missing
from `produtos.integracoesComProduto`, and adds the missing **Loja Integrada**
contas. Add-only. Mercado Livre and Shopee gaps on the same produtos are
reported, never applied. Amazon is out of scope.

**Status: dry run by default.** `--apply` adds Loja Integrada contas only,
through the shared core's guarded add. The window issue is **#2112**, linked
from #1208.

## Why it exists

`produtos.integracoesComProduto` is the pre-filter the Mercado Livre and Shopee
stock and price sweeps open with (`paiId == null AND integracoesComProduto array-contains <conta>`).
A conta id in it means _"this account's sweeps visit this produto every run"_,
so for those channels a conta missing from it is a **silent stock and price
outage**: the produto is never selected and nothing logs a reason.

Loja Integrada's stock sync (master plan step 12) reads the links instead: its
stock trigger and nightly stock reconcile never read the array, so a gap here
no longer hides a produto from them. This channel's readers of the array are
the two manual pushes (stock and, since step 13, price) and the price trigger.

A push skips a produto whose array lacks the conta silently, never with an
error. A selected produto answers `sem-vinculo` when another selected produto
names the conta and gets no Loja Integrada row when none does (the web picks the
contas to call from the selection's arrays). A child of a selected root is never
found by the root's expansion, which filters on the array too: it is left out,
or, when no child of that root names the conta, the root itself becomes the
target and is usually answered `pai`.

The price trigger skips that produto's price events silently too. The nightly
reconcile reads the links and later sends a raise, but it never lowers a price,
so a price drop stays unsent until an operator runs "Atualizar preços na loja"
with "Permitir baixar preços" ticked. That run reads the links as well; the
manual price push does not help, since it skips the produto.

The Loja Integrada link trigger (`onProdutoLojaIntegradaLinkChanged`, in the
`loja-integrada` functions codebase) keeps the array in step with the link docs
from the day it is deployed. But a trigger fires only on a link WRITE, and a
Firestore import fires no triggers for any channel (root `CLAUDE.md` rule 8).
After the production data moves, nothing derives the array on arrival. This
census is the only thing that does it for Loja Integrada contas, on every
produto carrying a Loja Integrada link.

## What it reads

| #   | Read                                                                                                                                                                                                                                                                           | Index                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 1   | `integracao`, masked to `tipo`                                                                                                                                                                                                                                                 | none (a handful of docs)                                                                  |
| 2   | every `produtolojaintegrada` doc: a collection-group walk by document key, masked to `contaLojaIntegrada, id, removido`, pages of 300                                                                                                                                          | **`produtolojaintegrada (__name__ ASC)`, collection group** — permanent (stock reconcile) |
| 3   | the produtos those links name: point reads (`getAll`, 200 at a time) masked to `integracoesComProduto, paiId`                                                                                                                                                                  | none                                                                                      |
| 4   | for each produto that exists, its OWN `produtoMercadoLivre`, `variacaoMercadoLivre` and `prodshopee` docs: three unfiltered, unordered reads, 8 produtos at a time. `variashopee` and `prodAmazon` are never read. **Dry run and `--report-only` only, and skippable** (below) | none declared; plan unmeasured (below)                                                    |
| 5   | **`--apply` only:** per `li-ausente` pair, inside the guarded add's transaction, the produto's whole `produtos/<id>/produtolojaintegrada` subcollection, unfiltered (the shared survivor read)                                                                                 | none declared; plan unmeasured, expected partition-bounded (below)                        |

Why a key walk and not a per-conta query: the only composite on the link group
filters on the two canonical conta ref forms, so it would miss a ref the shared
reader folds (a leading slash) and every link of a conta whose doc is gone,
which is the silent direction. An `array-contains` per conta over `produtos`
would full-scan once per conta on Enterprise.

⚠️ **Read 4 is unmeasured, and its bad case is quadratic.** Nobody has measured
how Enterprise plans this classic unfiltered read of one parent's subcollection.
If it scans only that produto's docs, read 4 is linear. If it scans the whole
collection group instead, read 4 costs (produtos with a Loja Integrada link) ×
(the size of the three groups), billed as data scanned. `variacaoMercadoLivre`
and `prodshopee` have no COLLECTION-scope index at all, so they are the likelier
wide ones. So the measurement is a **precondition of the production run** (see
"Rehearsal" below).

**Read 4 is optional, so the window pays for it at most once.** It feeds only
the report-only `ml-*` / `shopee-*` cross-check classes: the gate, the plan and
every `li-*` row are decided from reads 1 to 3, identically with or without it
(`opcoes.ts` and its tests pin that).

- `--apply` never runs it: the dry run right before has just reported those
  classes, and the apply adds Loja Integrada contas only. An `--apply` JSONL
  therefore carries no `ml-*` / `shopee-*` rows.
- `--sem-outros-canais` skips it on a dry run or `--report-only`. The runbook
  passes it on the pre-flight count and on the verification dry run, and on the
  first dry run too when the Mercado Livre reconcile and the Shopee census have
  already run (their own gates cover those classes).
- A run that skips it prints
  `OUTROS-CANAIS ml/shopee: NAO-AVALIADO (<why>)` below the gate, so the missing
  `ml-*` / `shopee-*` lines in the count table are never read as zero.

The fallback, if the plan is wide and the cross-check must still run: walk each
other-channel group once by key and join in memory, bucketing a doc only when its
path is exactly `produtos/<id>/<group>/<doc>` and `<id>` is a Loja Integrada
produto. The two Mercado Livre groups have collection-group key indexes, but they
are the Mercado Livre reconcile's and migration-only (#1896 deletes them), and
`prodshopee` has none. Because this census is re-run after the cutover, that
fallback would need all three key indexes declared **permanent** (in
`keyWalks.indexes.test.ts` `PERMANENTES`), or every later re-run walks them with
no key index. The cheaper answer is the one above: skip it.

⚠️ **Read 5, the `--apply` survivor read, is unmeasured too, but expected to
be narrow.** For each `li-ausente` pair the core's guarded add re-reads the
produto's whole `produtolojaintegrada` subcollection inside its transaction
(`sobrevivemVinculosDoProdutoLi`, `packages/data/src/admin/produtos/sobreviventesLi.ts`)
and filters in code; the anchor trigger's guarded remove runs the same closure
at runtime. There is no COLLECTION-scope `produtolojaintegrada` index. The
repo's staging plans (gate run 2, 2026-07-28; the index ledger in
`apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.ts`) show a
no-`where` read of one parent's subcollection compiling to a
**partition-bounded** `TableScan` over that parent's docs only, which needs no
index. That was the pipeline `subcollection()` stage, not this classic query
through `tx.get`, and it predates the collection-group
`produtolojaintegrada (__name__ ASC)` key index, which the planner could now
prefer for the implicit key order. So it is measured in the rehearsal (step 4)
rather than assumed. Its bad case is bounded: (pairs) × (group size) index rows,
roughly a few minutes and well under a dollar at the production sizes guessed
for #2112.

The rest is an estimate, not a measurement: one key-walk page per 300 links,
one `getAll` per 200 produtos, three small queries per produto, most of them
empty. The run prints the real counts.

## What it decides

A conta belongs on the produto **whose own subcollection holds the link**,
never on a parent or a child (every link trigger's rule). The readers are
imported from `@delfrance/schemas`, so there is one copy of each rule:

- **Loja Integrada:** a link counts when `vinculoLiConta` says so (a store
  product id, as a number or its canonical decimal text, not in the trash;
  hidden and blocked links count), and its conta is `contaDoLinkLi` (both stored
  ref forms and a leading slash read the same conta). These are the two readers
  the Loja Integrada trigger plans with.
- **Mercado Livre:** `linkHasLiveListing` on a parent link,
  `variacaoLinkHasListing` on a variation link, the conta from
  `contaDoLinkMercadoLivre`: the link's OWN `contaOuterRef`. The Mercado Livre
  variation trigger also falls back to its parent link's conta; this census
  deliberately does not, so a variation without a readable conta of its own is
  `ml-variacao-sem-conta`, never a gap.
- **Shopee:** `anuncioShopeeVivo`, the conta from `contaDoLinkShopee`.

A gap (`*-ausente`), and so an add, names a conta only when it is an existing
`integracao` doc of that channel's `tipo`; every other reading is its own
ungated class. ⚠️ That check is load-bearing: an id of another tipo added here
because a Loja Integrada link names it would be removed by that channel's own
reconcile, and the two scripts would flip the array back and forth.

Membership is checked with **no fold on the stored side**: the exact
`array-contains` the sweeps run. `' C1'` or `integracao/C1` in the array does
not hold `C1`.

## The classes

Every row of the JSONL is one finding. Rows are sorted by path, then conta,
then class, so two dry runs over the same data are byte-identical.

| Class                               | Gated   | Applied | Meaning                                                                                                                                                                                                                                                              |
| ----------------------------------- | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `li-ausente`                        | **yes** | **yes** | a Loja Integrada conta with a counting link on the produto, missing from the array (absent, `null` or an array without it)                                                                                                                                           |
| `li-campo-invalido`                 | **yes** | no      | the stored field is neither absent, `null` nor an array. A union would overwrite it, so a person fixes it (below)                                                                                                                                                    |
| `li-conta-inexistente`              | no      | no      | a counting link whose conta doc does not exist. Printed as a WARNING beside the gate                                                                                                                                                                                 |
| `li-conta-de-outro-tipo`            | no      | no      | a counting link whose ref names a conta of another channel                                                                                                                                                                                                           |
| `li-conta-ilegivel`                 | no      | no      | a counting link whose conta ref reads as no conta at all (malformed, absent, another collection's). Invisible to the trigger, the sweeps and the order import alike: a person reads the ref                                                                          |
| `li-produto-ausente`                | no      | no      | an orphan link: its produto doc does not exist                                                                                                                                                                                                                       |
| `li-caminho-inesperado`             | no      | no      | a link doc that is not at `produtos/<id>/produtolojaintegrada/<doc>`                                                                                                                                                                                                 |
| `li-raiz-sem-vinculo`               | no      | no      | a child holds a counting link of the conta, its root holds none: either manual push of the root skips the family (the stock trigger and the nightly reconcile still reach its linked children). The product import's link pass (`soVincular`), or a person, fixes it |
| `li-id-texto`                       | no      | no      | a counting link whose `id` is stored as TEXT. It keeps its conta in the anchor, but the order import looks links up by the NUMBER id, and the text matches nothing there                                                                                             |
| `li-dono-duplicado`                 | no      | no      | two existing produtos hold a link with the same (conta, stored number id), trashed or not: the order import answers "ambiguous" for that store product. One row per store product, naming every produto                                                              |
| `entrada-em-forma-de-caminho`       | no      | no      | the array holds an `integracao/<id>`-shaped entry. Inert for every sweep, and left in place                                                                                                                                                                          |
| `ml-ausente`, `ml-variacao-ausente` | no      | no      | a live Mercado Livre link whose conta is missing. Owner: `migrate:ml-integracoes-com-produto`                                                                                                                                                                        |
| `ml-variacao-sem-conta`             | no      | no      | a counting variation link whose own `contaOuterRef` is absent or unreadable. Owner: the same script's backfill when it is absent (from the parent link, when that still names a conta); a person when it is malformed                                                |
| `shopee-ausente`                    | no      | no      | a live Shopee listing whose conta is missing. Owner: `migrate:shopee-integracoes-com-produto` (#1910)                                                                                                                                                                |
| `ml-conta-*`, `shopee-conta-*`      | no      | no      | the `-ilegivel`, `-inexistente` and `-de-outro-tipo` classes above, for those channels (for a variation link, the unreadable case is `ml-variacao-sem-conta`)                                                                                                        |

Row shapes (the runner's):

- `li-ausente` is a `change`: `path` = `produtos/<id>`, `field` =
  `integracoesComProduto`, `from` = the stored value, `to` = the conta id.
- Every other class is a `skip`: `reason` = the class, `value` = `{ conta, valor }`
  (stored fields only).
- On `--apply`: a `change` with `field: "aplicado"` per add that committed, and
  a `skip` with `reason: "divergente"` per add the core declined (below).

## The gate

```
GATE li: ausente=<n> campo-invalido=<m> contas-li=<c> vinculos-que-contam=<k> produtos=<p> => PASSA|BLOQUEIA
```

- It passes only with `ausente=0 campo-invalido=0`, **and** `contas-li` and
  `vinculos-que-contam` above 0. Every other class prints a count and gates
  nothing.
- `vinculos-que-contam` counts the links actually judged: counting, of a Loja
  Integrada conta, at a well-formed path, under a produto that exists. The
  summary splits it per conta (`li conta=<id> vinculos-que-contam=<n>`).
  Compare each against that store's own product count in the Loja Integrada
  panel, and a re-run's against the first run's.
- ⛔ **`GATE li: NAO-AVALIADO <motivo>` is a stop, not a pass.** The script
  exits 1 before writing any row, in every mode:
  - `sem-contas-li` — no `integracao` of the Loja Integrada tipo (refused
    before the walk);
  - `sem-vinculos-que-contam` — Loja Integrada contas exist, but no link was
    judged (refused before read 4, which only the report-only classes need).

  The plausible causes are the wrong project, the wrong database or an
  incomplete import, and on every one of them the plain counts would read
  `0 0`. One more for `sem-vinculos-que-contam`: every counting link names a
  conta id that no longer exists (a re-created or renamed conta). That refusal
  still prints the count table and the `AVISO` line below, and the table names
  the id the links point at.

- `AVISO li: conta-inexistente=<n>` beside the gate: a bulk count there with a
  gate of `0 0` (or `NAO-AVALIADO`, when every counting link points at it) is
  what links pointing at a re-created conta id look like. The count table gives
  the id, a dry run's JSONL every link. Read them before going on.
- `OUTROS-CANAIS ml/shopee: NAO-AVALIADO (<why>)` when read 4 was skipped
  (`--apply`, or `--sem-outros-canais`): the `ml-*` / `shopee-*` classes were
  not read, not zero. The gate does not depend on them.
- For `--apply`: `adicionados=<k> divergentes=<d>`, then the reminder to re-run
  the dry run; the runner's closing `<k> writes` matches `adicionados=`.
- For an aborted `--apply`:
  `ABORTADO adicionados=<k> divergentes=<d> falharam=<f> nao-tentados=<n>`,
  then the error, then the runner's own `ABORTED` line (see "What `--apply`
  writes").

Exit code: `0` for a completed run, findings or not; `1` on a refusal or a
crash.

## What `--apply` writes

For each `li-ausente` pair, one call of the core's **guarded, read-derived add**
(`adicionarContaSeViva`, `@delfrance/data/admin/produtos`), bound to the shared
Loja Integrada survivor read (`sobrevivemVinculosDoProdutoLi`, the same one the
trigger's remove runs). Never the trigger's unguarded add: this census's
evidence is a walk page read earlier, and a stale union landing after the link
was trashed would stay listed for good, because the trash's own trigger already
ran and ignores every later write to a link that no longer counts. The core
re-reads the produto's links and adds only while one still counts.

- A `divergente` row means the core declined: the link stopped counting, or the
  produto is gone. It is not a change. A re-run classifies it afresh.
- Anything the core throws aborts the run. It is idempotent: run it again.
  Before it exits, every add already in flight (up to 8) settles, and no new
  add starts, not even the next conta of a produto already in flight. Every add
  that started gets its row, in plan order: `aplicado`, `divergente`, or a
  `skip` with `reason: "falhou"` for the add that threw. A `falhou` add may or
  may not have committed (a deadline can expire after the commit landed); the
  next dry run says which. The partial `ABORTADO …` line counts them, and
  `nao-tentados` is what the next `--apply` still has to do. The runner closes
  the JSONL with its `aborted` record before the process exits.
- Each write is one `arrayUnion` of one id. The script never removes an id,
  never rewrites the array (foreign ids, duplicates and path-shaped entries
  survive), and writes no link doc.
- Produtos run 8 at a time; one produto's contas run in sequence.
- The core writes on its own, outside the runner's `BatchWriter`, and each add
  that committed is reported to it (`registrarCommitExterno`), so the runner's
  closing `writes` figure and an `aborted` record's `committedWrites` equal
  `adicionados=`. The JSONL is the record.
- `--apply` does not run read 4 (above): its JSONL has the `li-*` rows and the
  add rows, no `ml-*` / `shopee-*` rows.

**Fixing a `li-campo-invalido` row:** read the stored value from the row, then
delete the field or set it to an array by hand, then run `--apply` again, which
adds the conta.

## Running it

Run from the repo root. `--project` is required and is matched against the
service account (`src/admin.ts`), so a credential for another project refuses
to run.

1. **Right before the first dry run, after the import:** prove the walk rides
   its key index. Run from `tools/migrations`:

   ```bash
   node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only produtolojaintegrada
   ```

   Exit 0 means the walk seeks. ⚠️ Before the import the group is empty and the
   checker exits 2 ("unverified"), so this probe means nothing earlier. The
   index itself deploys with the other indexes, before the import.

2. The pre-flight count, no rows, without read 4:

   ```bash
   pnpm --filter @delfrance/migrations migrate:li-integracoes-com-produto --project <project-id> --report-only --sem-outros-canais
   ```

3. The dry run, with every row in `tools/migrations/out/<stamp>-li-integracoes-com-produto-dryrun.jsonl`.
   This is the one run that pays for read 4 (the `ml-*` / `shopee-*`
   cross-check). Add `--sem-outros-canais` when the Mercado Livre reconcile
   and the Shopee census have already run, or when the rehearsal measured read
   4 wide:

   ```bash
   pnpm --filter @delfrance/migrations migrate:li-integracoes-com-produto --project <project-id>
   ```

4. If the gate reads anything but `0 0`, fix the `li-campo-invalido` rows by
   hand, then apply (read 4 is never run here):

   ```bash
   pnpm --filter @delfrance/migrations migrate:li-integracoes-com-produto --project <project-id> --apply
   ```

5. **The dry run again**, without read 4. It must read
   `GATE li: ausente=0 campo-invalido=0` with the same `contas-li` and a
   `vinculos-que-contam` at or near the first run's. That is the idempotence
   check, and the proof that the census and the trigger's survivor read agree:

   ```bash
   pnpm --filter @delfrance/migrations migrate:li-integracoes-com-produto --project <project-id> --sem-outros-canais
   ```

The `ml-*` and `shopee-ausente` counts are a cross-check. They should read 0
once their own scripts have run, but they never block the Loja Integrada valves:
those channels' valves have gates of their own. A run that skipped read 4 says
so (`OUTROS-CANAIS ml/shopee: NAO-AVALIADO`); its missing counts are not zeros.

## Ordering

- **After `functions:loja-integrada` is deployed** (the trigger is live): the
  census converges the array once, and the trigger keeps it converged. If the
  census runs before that deploy, every link write in between re-opens a gap.
  Always after the import.
- **After the Mercado Livre reconcile (`migrate:ml-integracoes-com-produto`) and
  the Shopee census (#1910), when they have already run. Never wait for them.**
  The Loja Integrada gate depends on neither. If they have not run, run this
  anyway and read its `ml-*` and `shopee-*` counts as pre-repair.
- ⛔ **Never while the Mercado Livre reconcile's `--apply` is running.** That
  script writes the whole array from a page read, in a batch with no
  precondition (#2124), so an add of this census landing between its read and
  its commit is lost. In sequence the two are safe in either order: the
  reconcile passes every non-Mercado Livre id through.
- **Before the Loja Integrada stock and price valves reach `on`.**
- **Re-runs** (after each conta's first product import) need a **quiet
  conta**: no import job `pendente` or `executando` for it. The trigger is
  asynchronous, so a link the import wrote moments before the walk can read as
  `li-ausente` before its own add lands. A transient row that slips through is
  harmless to `--apply`: the guarded add only confirms a link that counts.

## The key index is permanent

`produtolojaintegrada (__name__ ASC)` was declared for this walk, and since
#2185 (master plan step 12) it is **permanent**: the Loja Integrada daily stock
reconcile walks every link doc by key on it every night while its stock valve
is not `off` (`apps/loja-integrada/lib/lojaIntegrada/estoque/reconcile/caminhadaVinculos.ts`).
`src/keyWalks.indexes.test.ts` lists it in `PERMANENTES`, so #1896's
post-cutover cleanup keeps it although its `key-walks.json` rows name it, and
every re-run, after each conta's first import, rides it however many weeks
later it comes.

## Out of scope

- **Amazon.** No `prodAmazon` read and no Amazon class. Amazon's own window work
  owns its anchor.
- Magalu and Facebook links are not read.
- The legacy `marketplace[]` / `marketplaceIds[]` arrays are not link evidence.
- The reverse gap (a Loja Integrada conta in the array with no counting link)
  is not reported: this census never removes, and the trigger's remove owns it.

## Rehearsal

Every step is the owner's (root `CLAUDE.md` rule 8: the index deploy, the hand
edits, the runs). Staging carries none of the production history, so a `0`
there proves nothing about production; the rehearsal proves the mechanics.

1. If staging holds no Loja Integrada link, write one test link by hand (the
   `sem-vinculos-que-contam` refusal stops a run that judges none).
2. Remove that test produto's Loja Integrada conta from its array by hand.
3. Dry run (`ausente` at least 1, the test produto among the rows), `--apply`,
   dry run (`0 0`).
4. **The per-produto read measurement (reads 4 and 5).** Explain four reads
   for one produto `P` that holds links, through the SDK's pipeline translation
   with `analyze` (Enterprise refuses the classic `explain()`;
   `scripts/check-key-walks.mjs` shows how), outside any transaction, in a
   database where each group holds docs of MORE than one produto (otherwise a
   group-wide scan and a per-parent one read the same):
   - read 4: `produtos/P/produtoMercadoLivre`, `produtos/P/variacaoMercadoLivre`
     and `produtos/P/prodshopee`, each with its `select` mask;
   - read 5: `db.pipeline().createFrom(produtoLojaIntegradaLinkCollection.ref(db, { produtoId: P }))`,
     no projection, as the survivor read runs it.

   Pass: a partition-bounded access (a non-root `partition:`, the verdict the
   checker already prints), and index or entity rows scanned at or near `P`'s
   own doc count. Record the four plans in #2112.
   - Read 4 wide: pass `--sem-outros-canais` on every window run (the ML and
     Shopee censuses own those classes), or adopt the fallback in "What it
     reads" with its permanent indexes, before the window.
   - Read 5 wide: declare `produtolojaintegrada (__name__ ASC)` at
     **COLLECTION** scope beside the collection-group entry, as a permanent
     index (the runtime trigger's remove uses the same read; not a
     `key-walks.json` row, since it is not a key walk), pin it in a test, and
     route its production deploy through #1208. Ask before opening its issue.

⛔ **Agents never run this.** It runs in the migration window only (root
`CLAUDE.md` rule 8, ADR 0013).
