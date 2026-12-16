# tools/migrations/

One-time, re-runnable scripts that reshape data that already exists. This is the
repo's answer to a schema change on live data — **not** a dual-shape read, a
compat branch, a lazy backfill-on-read, or a derived field kept in sync by a
trigger. Those all buy "survive indefinitely without a cutover", and there **is**
a cutover (root `CLAUDE.md` rule 8 / ADR 0013), so they pay for something already
bought and leave permanent compat code nobody deletes.

Forty-nine dated subfolders live under `src/` today — thirty-seven that write
(`migrate.ts`, or `backfill.ts`; `2026-09-produto-sem-variacoes` also carries an
`audit.ts`), ten read-only audits (`audit.ts` alone, or `auditar.ts`), and two read-only
measurement probes (`medir.ts`): `2026-12-medir-caminhadas-pedidos`, which times
the whole-`pedidos` walks and plans the queries proposed to speed them up
([`medir-caminhadas-pedidos.README.md`](medir-caminhadas-pedidos.README.md)), and
`2026-12-medir-leituras-por-pai`, which plans the app's per-parent subcollection
reads against the migration-only group key indexes
([`medir-leituras-por-pai.README.md`](medir-leituras-por-pai.README.md)). Most
carry a runbook beside this file — `telefone-e164.README.md`,
`historico-estoque-v2.README.md`, and so on — with the reasoning, the target
ordering and the verification for that one job. This file is only the contract
they share.

⚠️ One does not, and does not satisfy point 5 below as written:
`2026-08-ml-precos-ghost-keys` has no runbook. It is the exception, not the
pattern.

Two undated folders sit beside them. `src/intFreteAdocao/` is the `int_frete`
adoption pass that three dated folders bind — `2026-10-shopee-int-frete`,
`2026-10-li-int-frete` and `2026-10-amazon-int-frete`, each a thin
`transform.ts` + `backfill.ts` over the same plan (`plano.ts`) and I/O
(`executar.ts`), so the STOP verdict exists once. `src/cutover/` is not a
migration at all: it is the `cutover` command that runs the data move and every
pass of the window overnight, in order, behind guards, and resumably after a
crash — [`cutover.README.md`](cutover.README.md). One migration of the window is
deliberately not in it: `2026-12-nfe-config-default` copies each filial's legacy
NF-e numbering to the document the services read, and a person runs it after the
night and compares the numbers before the first invoice
([`nfe-config-default.README.md`](nfe-config-default.README.md)).

Two one-time Mercado Livre tools follow this contract from OUTSIDE this
package, in `apps/mercado-livre/scripts/`: `backfill:int-frete` (#1888) and
`reparo:uptin` (#2094, runbook `apps/mercado-livre/lib/marketplace/reparo-uptin/README.md`).
They need the app's token refresh, its link rules and its in-process stock push,
none of which this package can import. `reparo:uptin` keeps the whole
contract: `--project` matched against the service account
(`getAdminFirestoreDoProjeto` in the app's `lib/firebase/admin.ts`), dry-run by
default, JSONL evidence in the app's `out/`, and a pure planner with tests.
⚠️ `backfill:int-frete` predates that helper and only pins
`FIREBASE_PROJECT_ID`, so a service account of another project with access to
the target would still pass it.

## The contract

1. **Idempotent and re-runnable.** Not optional: the legacy app keeps writing
   the source project until the window switches it off, so a run before the
   migration window is superseded and the authoritative run is the one
   _inside_ it.
2. **`--project <id>` is required and is matched against the service account.**
   The runner never infers the target from the environment, and `migrationDb`
   refuses when the credentials name a different project (`src/admin.ts`) — so a
   stray `FIREBASE_PROJECT_ID` cannot silently point a destructive backfill at
   production.
3. **Dry-run by default; `--apply` writes.** `--report-only` classifies and
   counts stored shapes without writing at all, and cannot be combined with
   `--apply`. It is a **per-script opt-in**: a script passes
   `runMigration(name, run, argv, { reportOnly: true })` only when its body
   branches on `ctx.reportOnly`, or when it is a read-only audit (for which the
   label is honest by construction). Every other script **refuses** the flag
   with a `MigrationArgError` before any credential is read — it used to run an
   ordinary dry-run under a `mode=REPORT-ONLY` label instead.
4. **Every intended change and skip is logged to a timestamped `.jsonl` in
   `out/`** (gitignored), suffixed `-dryrun` when nothing was written. By default the
   log records INTENT: a `change` line is written when the write is queued on
   the shared `BatchWriter`, not when it commits. Scripts that write through
   `updateGuardedMany`, `emPiscinaOrdenada` or their own transactions log a
   `change` only once that write settled, and count it with
   `BatchWriter.registrarCommitExterno` when it bypassed the shared writer. A run that throws — in the body or in the final flush —
   ends its log with
   `{"kind":"aborted","committedWrites":N,"loggedChanges":C,"loggedSkips":S}`,
   prints an `ABORTED` line instead of `done`, does **not** flush the pending
   batch, and rethrows the original error. `committedWrites` counts documents
   written, `loggedChanges` counts field changes: different units. The run is
   idempotent (point 1), so the answer to an abort is to re-run it.
5. **The decision lives in a pure module with unit tests beside it** —
   `transform.ts` for a write, `predicate.ts` for an audit. `migrate.ts` does
   the Firestore I/O and nothing else, so the part that can be wrong is the part
   `vitest` can reach.

## Writing one

`src/runner.ts` is the shared harness — `parseArgs`, `runMigration`,
`BatchWriter`, `ChangeSink`, `isMainModule` — and `src/admin.ts` builds the
project-bound Firestore handle. A script ends with
`if (isMainModule(import.meta.url)) { … }`, never an `argv[1].endsWith(…)` test
or a `file://` template; a source scan in `src/runner.test.ts` fails on either.
Copy the shape of
`src/2026-08-telefone-e164/` (`migrate.ts` + `transform.ts` +
`transform.test.ts`), add a `migrate:<name>` script to `package.json`, and write
the runbook as `<name>.README.md` here.

```bash
pnpm --filter @delfrance/migrations migrate:<name> --project <staging-id>
pnpm --filter @delfrance/migrations migrate:<name> --project <staging-id> --apply
```

### Concurrency

These scripts run inside the cutover freeze, where every minute is downtime, so
a strictly sequential loop of one round trip per document is a cost, not a
style. And the round trip is long: from a laptop, `pedido-itens-chaves`
measured ≈0.2–0.3 s per guarded write on the production copy (2026-12-03), not
the ≈30 ms these notes once assumed. `src/runner.ts` has three primitives for
it, and `src/caminhada.ts` a fourth — use them rather than hand-rolling a pool:

- `emPiscinaOrdenada(items, limite, fn)` — at most `limite` in flight, results
  in INPUT order, no new item after the first failure, every started item
  waited for, and it never rejects because an item did. Log `resultados` in
  input order, THEN rethrow `primeiraFalha.reason`, so the JSONL records exactly
  what settled.
- `BatchWriter.updateGuardedMany(items, limite = 16)` — `updateGuarded` (rule 7
  tier 1, per document) over many DISTINCT documents through that pool. A lost
  precondition is a `false` verdict, not a failure.
- `BatchWriter.commitAtomic(build)` — one unit's writes in a batch of its own
  (0..500 ops, refused otherwise), for per-unit atomicity under concurrency.
  Never mix it with the shared buffered batch for the same documents.
- `caminharComEscritas(paginas, planejar, escrever, opcoes)` (`src/caminhada.ts`)
  — a whole key walk whose reads OVERLAP its writes: page N+1 is read while page
  N's writes run, and ONE pool (`PiscinaContinua`, the streaming sibling of
  `emPiscinaOrdenada`) serves every page, so nothing drains at a page boundary.
  `planejar` returns the page's writes and an `emitir(resultados)` that is
  called strictly in page order once that page's writes settled — the same
  `resultados` shape `updateGuardedMany` returns — so the JSONL stays exactly
  the per-page loop's. Same abort contract: nothing new starts after the first
  failure, every started write settles, every planned page is logged, then the
  caller rethrows. Pass a `PiscinaContinua` instead of a number as
  `escritasEmVoo` and several concurrent walks share one write budget and one
  abort, taking turns (`outer-ref-formato` walks four collections that way).
- `caminharEscrevendo(paginas, planejar, escrever, { escritas, andamento, … })`
  (`src/caminhada.ts`) — the above, finished: it times reads and writes through
  an `Andamento` (the progress meter), prints the progress line, and rethrows the
  first failure itself, after every landed write is logged. **This is the shape
  for a new in-window walk with per-document writes.** The width comes from
  `escritasDe(ctx)`: `--escritas <n>` is parsed ONCE, by `parseArgs` (an integer
  1–256, anything else refused), and defaults to `ESCRITAS_PADRAO` (96). Like
  `--report-only` it is a per-script opt-in — `runMigration(…, { escritas: true })`
  — so a script with a fixed width refuses the flag instead of ignoring it.

- `aplicarAdicoesNaAncora` (`src/ancora/aplicarAdicoes.ts`) — the `--apply` leg
  of an `integracoesComProduto` anchor census: one guarded, read-derived add per
  planned (produto, conta), bound by the census to the core's
  `adicionarContaSeViva` and its channel's survivor read. It carries the abort
  contract the three runbooks describe (settle, log in plan order, `ABORTADO …`,
  rethrow), so each census reuses it rather than copying it
  ([`li-integracoes-com-produto.README.md`](li-integracoes-com-produto.README.md),
  [`shopee-integracoes-com-produto.README.md`](shopee-integracoes-com-produto.README.md),
  [`amazon-integracoes-com-produto.README.md`](amazon-integracoes-com-produto.README.md)).

**Size the width for the RATE it gives, not by habit.** Throughput is Little's
law — writes in flight ÷ round trip — so at ≈0.3 s, 16 in flight is ≈50
writes/s: `pedido-itens-chaves` took 56 min for 170,893 writes that way, and
the walk now defaults to 96 (`--escritas`). The ceiling to respect is the
RATE: the target is a freshly imported database walked in key order, so
adjacent writes land on one range not yet split for load, and Firestore's
500/50/5 guidance is ≤500 writes/s to start. The same width from a machine
closer to the region is a higher rate, so read the achieved writes/s off the
run. Concurrency is safe only across disjoint write sets, or for writes that
guard themselves; and a pass whose writes fire triggers moves its bottleneck to
the functions fleet.

**The progress line.** Every walk on `caminharEscrevendo` prints, every 20 pages
(`pedido-itens-chaves`: every 6 pages of 1000) and on the console only (never the
JSONL):

```
[drop-embeddings clientes] 6000 lidos · 5700 escritos · 0 conflitos · 318 escritas/s · escrita p50 301 ms p95 388 ms · leitura 540 ms/página · fila 380 · 0m19s
```

`escritas/s`, the percentiles and `leitura` cover the time since the previous
line; `escritas/s` is the number to hold under ≈500 on a fresh import. `fila` is
writes waiting for a slot: near 0 means the reads bind and a wider `--escritas`
will not help. `conflitos` is writes that settled without landing (a lost
precondition, a document deleted under the walk). A completed walk ends with
`… tempo da caminhada: 9m12s (306 escritas/s, 96 em voo)`.

**Who uses it (2026-12).** The in-window passes that walk a whole collection
with one write per document, formerly 16 per page unless the row says otherwise:

| pass                                                      | measured before (16/page)    | expected at 96              |
| --------------------------------------------------------- | ---------------------------- | --------------------------- |
| `pedido-itens-chaves` (#2303)                             | 56 min (170,893 writes)      | ≈ 9 min (its runbook)       |
| `drop-embeddings`                                         | 60 min 26 s (168,906 writes) | ≈ 9–15 min (its runbook)    |
| `cliente-ultima-modificacao`                              | 35 min 14 s (130,575 writes) | ≈ 5–8 min (its runbook)     |
| `cliente-busca` (the pool drains at each page)            | not measured                 | ≈ 12 min                    |
| `conversa-cliente-outer-ref`                              | 3 min 55 s (1,580 writes)    | ≈ 3.5 min (the reads bind)  |
| `nfe-totais` (was 400-op batches)                         | not measured                 | ≈ 9–27 min (the reads bind) |
| `produto-ultima-modificacao`, `telefone-e164`             | not measured                 | `max(T_dry, W × L / 96)`    |
| `outer-ref-formato` (4 targets at once, 160 wide, ≤450/s) | 40 min 25 s (0 writes)       | 3 min 05 s (measured)       |

Each runbook carries its formula: from a run at the old shape,
`L = 16 × (T_old − T_dry) / W`, and the new time is `max(T_dry, W × L / escritas)`
plus a round trip.

**Not moved, and why.**

- `arquivo-url-bucket` — a page's plan reads the previous pages' Storage mint
  verdicts (`mintPerdido`: a lost mint makes every later document naming that
  object a skip), and the mints must land before the page's `url` writes.
  Planning page N+1 while page N's mints are in flight would read that state
  early. It needs its own design, not this walk.
- `pedido-pagamento-micros`, `historico-estoque-v2`, `deposito-outer-ref` —
  blind (tier 0) 400-op `WriteBatch`es committed inline in the walk: one RPC per
  400 writes, so the width does not apply; only read-ahead would.
- `kit-dimensoes` pools its whole write phase in one go after the walk, and its
  write set is kits only; `ml-lastmarketplaceupdate` and `produto-sem-variacoes`
  write per-unit transactions or atomic batches, not one guarded
  update per document; `claims-remint` writes Auth claims, not Firestore;
  `whatsapp-contato-cliente` has its own walk (`walk.ts`) and commits atomic
  100-op batches with a native precondition on every operation, paced by a ramp
  (`lotes.ts`, `--ritmo`).

Concurrency tests park every fake RPC on `src/agendaVirtual.ts` and release
them one at a time when the program is idle — never staggered `setTimeout`s,
whose order collapses under a loaded CI runner (#2266).

⚠️ **With a `BulkWriter`, never await a write's promise before `flush()` or
`close()`.** A partial batch is only sent on flush, so that await never resolves
and Node exits 13 with the run half-done. The shape is
`const settled = Promise.allSettled(pending); await writer.close(); const outcomes = await settled;`.

### Walking a whole collection: declare its key index

Almost every script here pages a whole collection (or collection group) with
`orderBy(FieldPath.documentId()).limit(PAGE_SIZE).startAfter(cursor)`. On
Firestore **Standard** that order is native. On **Enterprise**, which is where
these run (staging rehearsals, then the NEW project after the import), there is
**no implicit document-key index**. Without a declared one, each page walks some
other index — or the whole table — end to end and sorts in memory, so a walk
costs N²/page instead of N. Nothing fails. Measured on staging, 2026-10-13
(#1874, #1895):

- `collection('pedidos')` read all 1,665 index rows on page 1 **and** the cursor
  page, to return 300;
- `collectionGroup('enderecos')`, which has no index at all, table-scanned all
  6,342 documents (2.2 MiB) on every page.

So a key walk needs exactly one index, and it must be declared:

1. Add a row to [`key-walks.json`](key-walks.json): script, collection, and
   `COLLECTION` or `COLLECTION_GROUP` scope. A walk that pages one subcollection
   per parent (`<parent>/{id}/<collection>`) also names its `parent`.
2. Declare `{ collectionGroup, queryScope, fields: [{ fieldPath: "__name__", order: "ASCENDING" }] }`
   in the repo-root `firestore.indexes.json`, unless that (collection, scope)
   already has one. `src/keyWalks.indexes.test.ts` fails until both exist, and
   when a key-only index has no listed reader.
3. After the index deploy, prove the planner uses it:
   `node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id>`
   (exit 1 = a page that scans, a page whose rows came back with no plan at any
   limit tried (`PLAN LOST` — unproven, not proven bad; the SDK drops explain
   stats sent in a row-less message, see the script's header), or a usage error
   such as an unknown flag or an `--only` naming no collection in
   `key-walks.json`; 2 = a collection whose page 1 returned 0 rows; 0 = every
   probed walk seeks). A row with `parent` is not probed: the checker
   builds a root `collection(<collection>)`, which plans nothing for a per-parent
   subcollection walk. It prints that row as `NOT PROBED`, counts it toward no
   exit code, and its index is confirmed **READY** in the project's index list
   instead ([`amazon-tokenoaut-legado.README.md`](amazon-tokenoaut-legado.README.md)).

Filtering stays in code on the fetched page: the key index is the only index a
walk needs, and no filter or composite index should be added for a one-time
script. These key indexes are **migration-only**: once the window's walks have
run they have no reader, and #1896 deletes them after the cutover, each
collection-group one with its COLLECTION-scope twin (the twin bounds a
per-parent read; see the header of `src/keyWalks.indexes.test.ts`). The
exceptions are the key-only indexes with a reader after the cutover, listed in
`PERMANENTES` (`src/keyWalks.indexes.test.ts`, which also checks that each one
is declared) and never deleted. Three are not in `key-walks.json` at all:
`CMUN`, `itens` and `prodAmazon (__name__ ASC)` at COLLECTION scope. That last
one is the twin of a collection-group index scripts here walk, and it is
**permanent**: the produto's Amazon tab in `apps/web` reads one produto's whole
`prodAmazon` partition (#1923). The twin bounds that read to the produto, and
with no key index at all the read's cost is unmeasured (experiment B in
[`medir-leituras-por-pai.README.md`](medir-leituras-por-pai.README.md)), so the
twin stays when #1896 deletes the group index. Two are in `key-walks.json`,
because scripts here walk them: `arquivos` (COLLECTION), which the arquivo
orphan sweep in `apps/functions` also pages by key, and
`produtolojaintegrada (__name__ ASC)` (collection group), which since #2185 is
**permanent**: the Loja Integrada daily stock reconcile walks every link doc by
key on it every night while its stock valve is not `off`
(`estoque/reconcile/caminhadaVinculos.ts` in `apps/loja-integrada`), and the
anchor census's re-runs ride it too
([`li-integracoes-com-produto.README.md`](li-integracoes-com-produto.README.md)),
so its twin stays with it. So #1896 deletes the key indexes `key-walks.json`
lists and the COLLECTION-scope twins of its collection-group rows, minus
`PERMANENTES` and the twin of a permanent group index. Other twins have
per-parent readers too (the produto delete guard probes every marketplace
subcollection with `limit(1)`); whether #1896 keeps any of them is decided
there, not by `PERMANENTES`.

⚠️ **Agents never run these against production.** Staging is a rehearsal —
dry-run counts, then a clean second pass as the idempotence check — and staging
data is disposable and re-seedable from `tools/test-fixtures`, so a script only
has to be correct against _production_ shapes. The production run belongs to the
migration window; surface it, ask, and open a `needs-migration-window` issue.

⚠️ **A merged script nobody runs is a no-op** — the script is not done until its
issue exists.
