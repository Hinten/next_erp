# The daily FULL stock reconcile (step 12, PR 12-g)

One chain of time-boxed reads-queue slices covers every Loja Integrada conta: the ERP side
(`erp`), the store's stock list (`li`), the sends (`fila`), the avisos (`fim`). There is no light
mode: every run is FULL. Since step 13 the same run carries the PRICE arm too — one schedule, one
lease and run document, one ERP key walk — behind its own valve (section 14); with the price valve
unset, everything below is exactly the stock-only reconcile. This is the reconcile in depth; the
whole stock sync, and how this part fits it, is [`../README.md`](../README.md), and the whole
price sync is [`../../preco/README.md`](../../preco/README.md). The invariants an agent must not break are in
[`apps/loja-integrada/CLAUDE.md`](../../../../CLAUDE.md), "Stock sync (step 12)"; the operator
notes are in [`functions/DEPLOY.md`](../../../../functions/DEPLOY.md) ("The daily stock reconcile
… stops at the valve").

## 0. Files

| File                          | Role                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agendamentoReconcile.ts`     | The nightly start: both valves, then ONE named first slice.                                                                                       |
| `agendadorReconcile.ts`       | The reads-queue producer, pure: tasks `li-<execucaoId>-<seq>`, the three delays.                                                                  |
| `despachoReconcile.ts`        | ONE slice: payload, both valves, cap and forma, the decision, the phase machine, the checkpoint, the hand-off, the last attempt.                  |
| `execucaoReconcile.ts`        | The run document: the decision, the take, every batch, the lease.                                                                                 |
| `orcamentoReconcile.ts`       | The slice's time budget: the import's 70 + 30 s, one rule (`cabeNoOrcamentoMsLi`).                                                                |
| `caminhadaVinculos.ts`        | One page of the key walk over every link document.                                                                                                |
| `faseErp.ts`                  | One page of links evaluated for every conta at once.                                                                                              |
| `snapshotReconcile.ts`        | A slice's per-conta state, and the snapshot entries' precedence.                                                                                  |
| `mapaKitsReconcile.ts`        | The kits map writer (headers, shards, the sweep of another run's).                                                                                |
| `faseLi.ts`                   | The store phase, one unit at a time: the list walk, the lookups, the confirmations.                                                               |
| `candidatosReconcile.ts`      | The run's candidate list and its byte budget.                                                                                                     |
| `bytesFirestoreLi.ts`         | Firestore's storage formula (`@delfrance/schemas`' `shared/bytesFirestore.ts`) plus the Admin SDK's types: the ONE byte measure.                  |
| `filaReconcile.ts`            | The queue phase and the safety gate.                                                                                                              |
| `fimReconcile.ts`             | The end: avisos and `ultimoReconcile`.                                                                                                            |
| `contasReconcile.ts`          | The uncached re-read of the run's contas, and the release's depósito revision.                                                                    |
| `gatilhoDepositoLi.ts`        | The depósito-change arm of the conta trigger.                                                                                                     |
| `reconcileManualLi.ts`        | The operator's "reconcile now" (PR 12-h), the core of `POST …/conta/[id]/estoque/reconciliar`.                                                    |
| `armasReconcile.ts`           | Step 13: the both-valve gate, which arms a slice can run, and which arms a run carries (section 14).                                              |
| `estadoPrecoReconcile.ts`     | Step 13: a priced conta's price root and 32 buckets for one slice; a bucket of another run replaced at load.                                      |
| `armaPrecoErp.ts`             | Step 13: the PURE price arm of one walk page, per priced conta.                                                                                   |
| `paginaErpReconcile.ts`       | Step 13: one walk page for both arms over ONE produto read (the union mask); the price arm contained.                                             |
| `paisPrecoReconcile.ts`       | Step 13: the parents phase (`pais-preco`): each parent read once, every child's target.                                                           |
| `contasPrecoReconcile.ts`     | Step 13: the uncached conta re-read with the folded tabelas, and whether a conta is still the run's.                                              |
| `fimPrecoReconcile.ts`        | Step 13: the price end: `ultimoReconcilePreco` and the "no ERP price" aviso.                                                                      |
| `orcamentoPrecoReconcile.ts`  | Step 13: the price units' time budget, beside the stock one.                                                                                      |
| `candidatosPrecoReconcile.ts` | Step 13, PR 13-f2: what the price store read decides, pure: the cursor, the batch, the verdicts, the byte-capped lists, the halving (section 15). |
| `faseLiPreco.ts`              | Step 13, PR 13-f2: the price store read `li-preco`, the ONLY price module that calls the store — by id, through the context loader (section 15).  |

In `functions/src/`: `reconciliarEstoque.ts` (`onSchedule('23 4 * * *')`, America/Sao_Paulo,
`retryCount: 3`, 60 s), `depsReconcileEstoque.ts` (the ONE place a slice's deps are bound: the
environment passed whole and live, the clock, `inicioMs`, the pacer's sleep, the tier-0
`increment`, both producer roots built only when an enqueue is due, the logger, and since PR 13-f2
the package's by-id price reader `lerPrecosPorIdLi`, pinned by identity in
`depsReconcileEstoque.test.ts`), the
`estoque-reconcile` arm of `filaLeitura.ts` and the producer root in `agendador.ts`. The run
document's schema is `packages/schemas/src/reconcileEstoqueLojaIntegrada.ts`; the per-conta
documents' is `sincEstoqueLojaIntegrada.ts`, and the price arm's per-conta documents'
`sincPrecoLojaIntegrada.ts`.

## 1. How a run starts

Four ways, each enqueuing ONE named first slice `{ tipo: 'estoque-reconcile', execucaoId, seq: 0 }`
on the reads queue `filaLeituraLojaIntegrada`, delay 0:

| Start                                            | Run id                                         | Reads                                                                 |
| ------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------- |
| The nightly schedule, 04:23 São Paulo            | `estoque-reconcile-<AAAAMMDD>`                 | NOTHING                                                               |
| The conta trigger's depósito arm (section 10)    | `estoque-reconcile-deposito-<µs of the write>` | NOTHING                                                               |
| The operator route (PR 12-h, App Hosting)        | `estoque-reconcile-manual-<minute ms>`         | the conta (uncached) and the run document's lease, masked to 4 fields |
| A release that saw a depósito change (section 9) | `estoque-reconcile-redeposito-<µs>`            | the release's one listing                                             |

- **The nightly start** (`agendamentoReconcile.ts`): BOTH valves `off` — the stock valve and,
  since step 13, the price valve (section 14) — ⇒ nothing; with either one set, ONE task
  `estoque-reconcile-<AAAAMMDD>` seq 0, the date being the SCHEDULE TIME's civil date in São
  Paulo, so a Cloud Scheduler retry of the same night names the same run and the same task (one
  run per night); only a schedule time that does not parse falls back to the clock, with ONE
  WARNING. An answered already-exists is success; the closed sweep-only valve is ONE WARNING; a
  transient enqueue failure rethrows for the Scheduler's retry. The minute 23 is one no other
  schedule of this codebase fires at (`functions/src/index.test.ts` computes it).
- **No start is GATED on the read switch** (the approved design; the operator route only REPORTS
  it, as `chamadas` in its 202): with it off the run's ERP side still rebuilds the snapshot and the
  kits map every night — the stock trigger's eager kit sends and zero-crossing fan-out read that
  map (no header ⇒ `nenhum`), so gating the start on the switch would leave every kit listing
  without event-driven sends from the moment the switch goes `on` until a run completed after it —
  and every store phase stops at the switch. That is also how the run's cost is measured on
  staging before the window.
- **Task names** are `li-<execucaoId>-<seq>` (`idTarefaReconcileEstoqueLi`), derived from the
  payload, never passed in: a scheduler retry, a retried slice re-enqueueing its successor and the
  continuation repair all enqueue the SAME task. A duplicate that slips past the name finds the run
  document's `seq` already moved and does nothing.
- **Delays** are the import's three values, never a knob: `0` (a first slice), 2 s (an ordinary
  hand-off, so an order-intake task already waiting runs first) and 60 s (after a 429, and for
  every hand-off whose owner's delay is unknown — the repair). Anything else is refused before the
  queue is resolved (`RangeError`). The functions emulator ignores `scheduleDelaySeconds`
  (firebase-tools#8254): pinned offline only.
- **Rejections** follow the import's producer contract: an answered
  `functions/task-already-exists` is success; the closed valve is `LiTarefasDesligadasError`; a
  transient Cloud Tasks failure `LiTarefasTransitoriasError`; anything else rethrown as thrown.

## 2. The run document and the slice's decision

`reconcileEstoqueLojaIntegrada/atual` (ONE top-level document, admin-only) holds the run:
`execucaoId`, `iniciadoEmMs` (the avisos' clock), the lease `emExecucaoAteMs` (0 = free), `seq`
(the dispatch the next slice must carry), `fase`, `contas` (processing order), `idxConta`, the
walk's cursor `walk`, `candidatos`, the run's counters `contadores`, and the global stagger slot
`proximoSlotMs`, which the kit fan-out writes too (`../README.md`, section 8, "Kits: the map, the
eager path, the fan-out and the global slot").

A slice, after its payload, valve and cap (zero reads each; section 3), reads the document and
decides (`execucaoReconcile.ts`):

- the SAME run:
  - `executar` — `seq` equal and the lease held (an expired lease of our own run still runs:
    expiry only lets ANOTHER run take it);
  - `continuacao` — `seq` one behind while the lease is held: its end checkpoint landed and its
    hand-off may have failed, so the stored `seq` is re-enqueued at 60 s, nothing else;
  - `revisao` — `seq` one behind a RELEASED lease: the depósito re-run is asked for again from the
    stored counter, nothing else (the repair of a release that landed behind an error);
  - anything else ⇒ `nada` (a stale chain, or a late duplicate of a run already released);
- ANOTHER run, only at seq 0 (any other ⇒ `nada`):
  - a document that does not parse ⇒ `assumir`, abandoned (ONE ERROR line); no run ever (a
    document the kit fan-out created for its slot alone) ⇒ `assumir`;
  - the stored run STARTED in the same minute window ⇒ `adiar`, a retryable throw — so two runs
    never share the stock queue's naming window;
  - the lease free ⇒ `assumir`; expired, or held by a run started more than 48 h ago ⇒ `assumir`,
    abandoned (ONE WARNING each); otherwise `ocupado` (one INFO line): the running chain wins.

**The take** (`assumir`) lists the active Loja Integrada contas with a depósito, in the listing's
order (an active one without a depósito: one WARNING), and fixes each one's depósito in its root's
`execucao` (a run never reads two depósitos for one conta); the take resets the run's counters.
With no conta the run is released at once (`sem-contas`, one INFO line).

**Every write rides the run document's precondition** (one batch; root `CLAUDE.md` rule 7, tier
1): the run document `update(patch, { lastUpdateTime })` on the slice's own read, advance-only
(a chain that finds no document starts with a `create`), and every per-conta document the slice
changed in the SAME batch — a root or bucket `create`d when absent, else `update`d under the
slice's own read of it; a kits header or shard `set` whole or deleted with no precondition of its
own. At most 400 writes a batch. When the precondition is lost:

- a slot-only change by the kit fan-out ⇒ the SAME batch re-applied (the slot kept), up to 5
  attempts;
- our own landed batch with a lost reply ⇒ recognised (`guardaOPatchLi`), never re-advanced;
- the lease gone (another run took it, the slice's `seq` moved, released) ⇒ `parado`, nothing
  written, no throw;
- another dispatch of the same `seq` ⇒ `LiReconcileEstoqueConcorrenteError`.

⚠️ **A slice NEVER writes `proximoSlotMs`**, and nobody deletes the document: it holds the slot.

## 3. One slice

1. The payload, strict (`tarefaReconcileEstoqueLiSchema`): one that does not parse is DROPPED,
   zero reads.
2. The valves: the stock valve `LOJA_INTEGRADA_MODO_ESTOQUE` AND, since step 13, the price valve
   `LOJA_INTEGRADA_MODO_PRECO` both `off` — unset, blank, a typo (one WARNING each) — return with
   zero reads. `dry-run` and `on` run alike up to the queue phase. With one flow on, the slice goes
   on with that flow alone (section 14).
3. The settings, zero reads. With no price arm able to run, exactly the stock-only rule: the cap
   `LOJA_INTEGRADA_ESTOQUE_MAX` unreadable ⇒ ONE ERROR and zero reads (the diff applies it, and
   every send would refuse it). With a price arm able to run, an unreadable cap only keeps stock out
   of the run; an unreadable clear forma `LOJA_INTEGRADA_PRECO_PROMO_LIMPO` keeps price out
   (section 14).
4. The run document and the decision (section 2).
5. The PHASE MACHINE, one unit at a time while its worst case fits the budget
   (`orcamentoReconcile.ts`): `erp` (section 4; then, per conta, the kits map, section 5), `li`
   (section 6), `fila` (section 8), `fim` (section 9). A run carrying the price arm also runs the
   parents phase `pais-preco` after the stock queue phase, and its end runs each conta's stock end
   and price end as one pair (section 14).
6. ONE end-of-slice checkpoint: the run document (`seq + 1`, the lease extended by 1 h, or
   released at `fim`) and every per-conta document the slice changed, in ONE batch — past 400
   per-conta writes, the front of them in earlier batches that only extend the lease, the run
   document's patch in the last one (with the price arm, every price root too: section 14, "The
   checkpoint's batches"); then the NAMED continuation `(execucaoId, seq + 1)`, 2 s later — 60 s
   after a 429 PAUSE of the store phase.
   The release bumps `seq` too, so a late duplicate of a run's last slice is refused.

**The budget.** A slice rides the reads queue beside order intake and the product import, so it is
held to the import's own ceiling: a unit starts only while its WORST case still ends inside 70 s,
and the last 30 s are left to the checkpoint and the hand-off (100 s, the SAME constant;
`functions/src/index.test.ts` pins the intake ladder with ONE reconcile slice as a co-tenant, so an
intake attempt waits at most one slice whatever the number of contas). Elapsed time counts from
the slice's FIRST statement, the run document's read included.

| Unit       | What                                                                                                                                              | Worst case                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `erp`      | one page of the link walk: the key query, the page's produtos (masked), their records at every run conta's depósito, the never-had-stock listings | 20 s, nominal                    |
| `mapa`     | one batch of the kits map writer, with the lease                                                                                                  | 20 s, nominal                    |
| `chamada`  | one Loja Integrada call of the list walk: a page, or one product's stock detail                                                                   | 2 s pacer + 20 s deadline = 22 s |
| `consulta` | the lookups of ONE page's unknown rows and the evaluation of the produtos they find                                                               | 20 s, nominal                    |
| `lote`     | one queue-phase batch: ONE slot reservation of at most 100 instants, then the enqueues 20 at a time                                               | 30 s, nominal                    |
| `fim`      | one conta's end: its avisos and `ultimoReconcile`                                                                                                 | 20 s, nominal                    |

The nominal rows are budgets, not measurements: every Firestore call carries the SDK's deadline,
the queue's 300 s timeout is the hard ceiling, and a slice the platform cuts resumes from its last
checkpoint. The owner's staging run confirms or corrects them (`../README.md`, "Staging
measurements to record").

## 4. The ERP phase (`erp`)

- **The key walk** (`caminhadaVinculos.ts`): `select` + `orderBy(documentId())` +
  `startAfter('<full path>')` + 300 on the collection group `produtolojaintegrada (__name__ ASC)`,
  a PERMANENT index (pinned by `caminhadaVinculos.indexes.test.ts`, and listed permanent by
  `tools/migrations/src/keyWalks.indexes.test.ts`). The cursor is always the page's last link; a
  full page's trailing produto is completed by its own where-less listing and skipped on the next
  page; only `produtos/{p}/produtolojaintegrada/{l}` counts. `walk.concluida` says the walk read
  its last page (the kits map writer runs next).
- **Per page** (`faseErp.ts`, every conta at once): the links alone first (`pai` ⇒ the conta's
  `pais`, `nao-suportado` ⇒ `ns`, `vinculo-ambiguo` ⇒ `amb` per id, nothing read); ONE masked
  produtos `getAll` (≤ 300); parity ⇒ `par` (no record read); ONE `lerRegistrosNoDepositoLi` per
  depósito (the send run's reader, generalised: canonical ids by `getAll`, the join, the
  own-collection query, 20 at a time); the plan; the never-had-stock listing only on
  `consultar-estoques`.
- **Snapshot precedence** (`snapshotReconcile.ts`): two produtos on one store id meet in the
  snapshot ⇒ `dup` (an `x` never counts as a produto). A store kit's entry carries its composition
  (`q`, `e`), so the kits map is written from the snapshot alone.
- **The run's read-path counters** — `erpProdutosLidos`, `erpCanonicosAchados`,
  `erpCanonicosAusentes`, `erpJuncoes`, `erpConsultasProprias`, `erpListagensSemEstoque` (the
  records reader's `aoContar` sink) — say which path each produto took; the end line carries them,
  for the staging measurement.

## 5. The kits map writer (`mapaKitsReconcile.ts`)

Per conta, bounded and resumable (`execucao.mapa` is its cursor): components in id order, ONE
batch per unit with each component's header AND all its shards (≤ 400 writes and about 4 MB a
batch), so the read side's `completa` holds when it lands; then the sweep of every header and
shard of another run (listings projected to `execucaoId`); then ONE INFO line with the
kits-per-component histogram. ⚠️ The header is the map's commit point: a header and its shards are
never split across batches. Only the lease holder writes the map.

## 6. The store phase (`li`)

Per conta in `contas` order, Loja Integrada ONLY through the context loader (`estrutura.test.ts`
walks the task path):

- **The context FIRST** (its read switch): off ⇒ one `chamada-bloqueada` line, zero reads, the
  conta skipped and counted `c<idx>ChamadasDesligadas`, the chain goes on. The conta's other
  refusals skip it the same way (one WARNING).
- **The list walk**: one page per call (`lerPaginaEstoqueLi`), `limit` =
  `LOJA_INTEGRADA_ESTOQUE_LIMITE_PAGINA` (default 100, clamped to the schema's 100; unreadable ⇒
  100 and ONE WARNING per run), read when a conta's walk starts and kept in its cursor (the root's
  `reconcile { offset, limite, iniciadoEmMs }`): a cursor started at or after the run is THIS
  run's and resumes at its offset (a run cut at page 13 of 25 resumes at 13); any other is another
  run's, and the walk starts over at 0 with no store id seen. A page's `next` is never followed as
  a path: its validated offset is, and `null` ends the walk. A page counts only once complete.
- **Per row**: a parent's id ⇒ counted only. Otherwise SEEN (`execucao.vistos`) and diffed by the
  plan's one rule (`diffLinhaEstoqueLi`, the cap applied there): out of step on a `v` entry ⇒ a
  candidate `{c, i, p, d}` and ONE INFO line (ids and the row's numbers) in every valve mode.
- **Rows no entry names** ⇒ the page's lookups, a budget unit of their own; no room ⇒ the page is
  dropped whole and read again first by the next slice. `consultaVinculosDaContaPorIdsLi` (15 ids =
  30 values per stored conta form, the builder the send run's duplicate probe uses, on the declared
  `(contaLojaIntegrada, id)` group index); the produtos found are evaluated by the ERP phase's
  evaluator; none ⇒ `x` (cached, so the steady state looks nothing up).
- **The anomaly block**: more counting links found than max(50, 2% of the rows read) ⇒ the conta is
  BLOCKED (`c<idx>BloqueioForaDoSnapshot`), ONE ERROR, nothing of it enqueued.
- **An unreadable row is never "no row"**: with a produto it is seen; without one (or a readable
  row naming none) the conta's unseen check and `x` sweep are skipped this run.
- **Unseen linked entries**: the store's list is unordered and read by offset, so a row can shift
  across a page boundary while it is read — a linked child the walk never saw is UNKNOWN, never "no
  row". After the walk each linked entry never seen gets ONE paced detail GET (≤ 200 per conta, the
  rest counted `naoConfirmados`; 404 ⇒ `sem-linha-na-loja`, counted and sampled; a row of that
  product ⇒ diffed; another product's row, or a body off its schema, settles it unread). Each
  settled id is recorded as seen, so a resumed slice never asks twice. Then the unseen `x` entries
  are dropped: the store no longer lists those rows.
- **Failures**:
  - 429 ⇒ a pause (checkpoint, next slice at 60 s); past `MAX_PAUSAS_429_LI` (10) the conta is
    skipped;
  - 401/403 ⇒ the shared mapper parks the conta, skipped;
  - 5xx, the deadline, the network, a malformed envelope, a paging stop, Firestore ⇒ a progress
    checkpoint at the SAME `seq`, then the original error rethrown (the retry resumes at the
    failed page) — on the queue's last attempt that conta is ended instead (one ERROR) and the
    chain goes on;
  - a DETERMINISTIC refusal of the conta's request (a 404 or another 3xx/4xx on the list, another
    3xx/4xx on a confirmation's detail GET, a `LiConfigError`) ends that conta on EVERY attempt
    (one ERROR `recusa-da-loja` naming the `operacao`, counted) — ONE chain serves every conta, so
    a rethrow would stop every conta after it, every night; a refused detail id is never settled,
    so `sem-linha-na-loja` stays unresolved (conservative);
  - a coding bug stays loud.

## 7. The candidates (`candidatosReconcile.ts`)

The rows to send live in the run document under a 600 000-byte budget
(`MAX_BYTES_CANDIDATOS_RECONCILE_LI`), one per conta and store id: `c` (the conta's index), `i`
(the store id), `p` (the ERP produto), `d` (the store's effective quantity minus S; positive is
over-advertising). When full, the lowest `d` goes first. The send run re-derives everything; `d`
only orders.

The budget is counted by Firestore's own storage formula (`bytesFirestoreLi.ts`, the one measure
the reconcile sizes what it stores with): each candidate is a MAP, sized as a document is — its
four fields plus its own 32 bytes — so it takes 58 bytes plus its two ids' UTF-8 bytes, and the
array adds nothing of its own. That is 10 000 candidates at the shortest ids, about 7 700 where the
two ids take 20 bytes together, and it leaves 448 576 bytes of the 1 MiB document for everything
else, counted once (the name, the document's own 32, `contadores`, the walk cursor…).
`candidatosReconcile.test.ts` re-derives that margin by hand at a rest far past any run's. ⚠️ A
measure without the maps' 32 lets more than twice as many short-id candidates through, past
1 MiB: the run document's write then fails on every retry and the nightly stalls.

## 8. The safety gate and the queue phase (`fila`, `filaReconcile.ts`)

- **The safety gate** (once, at the queue phase's start, in EVERY valve mode): a conta whose
  `zeroPorDeposito × 100 > 5 × avaliados` — more than 5% of its evaluated children have a record
  elsewhere and none at its depósito, which would push 0 everywhere — gets NONE of its candidates
  enqueued: ONE ERROR `deposito-sem-registros` and, under `on`, the vinculo aviso of that motivo
  (count + sample; the web renders it). Exactly 5% passes. Held never-stocked children are not in
  the numerator. The store phase's anomaly block (`bloqueioForaDoSnapshot`) blocks the same way.
- **A valve not exactly `on`** ⇒ NOTHING enqueued, no slot write, ONE summary INFO line per conta
  (the per-candidate lines are the store phase's), the list cleared.
- **Under `on`**: the contas read again UNCACHED (before each slice too) — a conta gone, inactive
  or whose depósito moved since the take loses its candidates (ONE WARNING), and one re-pointed at
  ANOTHER depósito (not left with none) is recorded for the release's re-run; the canary by the
  send run's own `decidirAlvo` (candidates outside it counted `foraDoCanario`); the list SORTED
  once, over-advertising first.
- **Batches** of ≤ 100 of ONE kind (`LOTE_FILA_RECONCILE_LI`): ONE reservation of exactly the
  batch's size on the global slot (`reservarSlotGlobalEstoqueLi`, whose read is MASKED to
  `proximoSlotMs`), so the slot advances by exactly m × 17 s for m sends; each `estoque` send
  (`origem: reconcile`, ids only, a kit's `estoqueIds` from its entry's `e`, and the run's
  `depositoId` for the conta) named by the RUN's window and scheduled at exactly its instant
  (`../agendadorEstoque.ts`'s header carries the naming proof; the `adiar` rule makes the window
  unique per run).
- **The horizon**: a batch that does not over-advertise reserves only instants within 12 h
  (`ateHorizonteMs`, the slot's own horizon constant) and the rest is DEFERRED to the next night
  (`adiadosHorizonte`). Over-advertising batches always go, bounded only by the slot's 29-day
  limit: `slot-esgotado` ⇒ ONE ERROR, nothing enqueued.
- **Progress**: enqueued (and strictly refused) rows leave the list in the slice's checkpoint; a
  transient failure (Cloud Tasks, the slot's contention, Firestore) checkpoints what landed and
  rethrows — on the last attempt the rest is counted `naoEnfileirados` and the run goes to its end;
  the sweep-only valve closed ⇒ ONE WARNING, the list dropped.
- **Residual**: a slice whose end checkpoint does not land leaves its batches' instants reserved
  but unused; the retry re-reserves for every batch it re-meets (up to about 57 min of slot per
  lost checkpoint). Latency, never load. Persisting the list per batch would close it at one
  run-document write per batch; the staging measurement decides.

## 9. The end (`fim`, `fimReconcile.ts`) and the release

Per conta in `contas` order, one unit each. Every conta is read again, uncached, with its root:

- a conta GONE (or no longer a Loja Integrada one) gets nothing — no root write, no aviso; the
  expiry sweep's orphan pass closes its rows;
- an inactive or re-pointed conta gets its `ultimoReconcile` but NO aviso;
- otherwise, under `on` and a valve live for the conta (`valvulaLigadaParaContaLi`: `*` or a canary
  entry of the conta), each row is raised on a count or resolved — only when OPEN (one read; a
  write only on a real open → resolved transition, never a seeded resolved row) — on none, clocked
  by the RUN's start (`relogioDoEnvioDeEstoqueUs`), so an older run can neither reopen nor close a
  newer one's row. A raise replaces `params` (the count and the sample, up to 200 produto ids,
  sorted). Not live for the conta ⇒ no aviso read or written: ONE INFO line per non-zero row (count,
  sample), which is what a dry-run review reads.

| Aviso                                        | Count                                         | Resolved when                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lojaIntegradaEstoqueSemErp`                 | `retidos`                                     | 0                                                                                                                                                                |
| `lojaIntegradaEstoqueVinculo` `ambiguo`      | `ambiguos`                                    | 0                                                                                                                                                                |
| … `duplicado`                                | `duplicados`                                  | 0                                                                                                                                                                |
| … `ausente`                                  | `ausentes`                                    | 0                                                                                                                                                                |
| … `estoque-ambiguo`                          | `estoqueAmbiguo`                              | 0                                                                                                                                                                |
| … `deposito-sem-registros` (the safety gate) | `zeroPorDeposito`, only when the gate tripped | the gate did not trip                                                                                                                                            |
| … `sem-linha-na-loja`                        | `semLinhaNaLoja` (each confirmed by a 404)    | 0, and ONLY when the conta's list was read whole AND every unseen linked child confirmed; a conta whose store phase was skipped or cut short leaves it untouched |

`ultimoReconcile` — `{ execucaoId, iniciadoEmMs, concluidoEmMs, contadores }`, the conta's
counters of the run (`c<idx><Nome>`) with the prefix taken off (`c1` never takes `c10`'s) — and the
list cursor cleared (`reconcile: null`), in the slice's batch under the root's own read (through
the loaded state when the slice holds it, so the root is written once). The machine resolution's
motivo is `conferencia-sem-casos`.

**The release.** Its slice first LISTS the contas once more (`contasReconcile.ts`) — an active
conta whose depósito is not the one the run fixed, or an active conta with one that the run did not
take (never a conta created during the run and not written since) — and stores what it found in
the release patch's counters (`depositoMudouEmUs`, beside the queue phase's own record). AFTER the
release lands, ONE full run `estoque-reconcile-redeposito-<µs>` is enqueued (after, so its first
slice never meets this run's lease); a failure is one line, never a rethrow (the run is already
released). A release that landed behind an error is repaired by the retry's `revisao` (section 2).
The reads queue's one-at-a-time dispatch keeps any depósito-arm run out of the gap between the
listing and the release.

## 10. Depósito changes

**The depósito-change arm** (`gatilhoDepositoLi.ts`, bound by
`functions/src/onIntegracaoLojaIntegradaChanged.ts`): an UPDATE of a Loja Integrada conta, not
inactive after it, whose folded depósito (`depositoDaContaLi`, either stored form) becomes another
one — none → D included — with the two valves not BOTH `off` (section 14) ⇒ ONE named first slice
(`estoque-reconcile-deposito-<µs of the AFTER side's update time>`, so an Eventarc redelivery names
the same task), zero reads, no read-switch check (that is how the ERP side runs before the window).
It never fires on a create (the nightly run bootstraps a new conta, and every emulator suite that
seeds a conta with a depósito does so by a create), a spelling change, a removal (`D → none`), a
delete, another channel's conta, an inactive conta, or a write that moves no depósito. The closed
sweep-only valve is ONE WARNING; a transient Cloud Tasks failure rethrows (the trigger runs with
`retry: true`, and the name keeps a retry idempotent).

**During a run.** A run holding the lease refuses the arm's run (`ocupado`, one INFO line); the
running chain catches the change itself (sections 8 and 9): worst case the rest of that chain plus
one full run. A chain released on its last attempt asks only for what its counter holds, one a
crash leaves to its lease's expiry asks for nothing, and a change otherwise unseen waits for the
next night.

**Sends already queued** are bound to their run's depósito: the send run drops one whose conta
names another (`deposito-mudou`, ONE WARNING), after one read past the conta cache. Within that
cache's 15 minutes a re-point a warm instance has not seen still sends at the old depósito — the
staleness every send run has — and the change's own run, scheduled behind those sends on the
global slot, sends last.

## 11. The last attempt

On the queue's last attempt a failure a retry could have changed — Firestore's, Cloud Tasks',
another dispatch of the same slice — is answered from a FRESH read instead, since no retry follows:

- a run still at this `seq` is released with ONE ERROR `tentativas-esgotadas` (the next night
  starts over: no store phase ever runs on a half-built snapshot);
- a run ONE `seq` ahead is handed off — with this slice's own delay when the stored document holds
  ITS end-of-slice patch, else as a courtesy at the conservative 60 s (that hand-off failing
  transiently releases it, ONE ERROR `tentativas-esgotadas`);
- a run this slice already RELEASED asks again for its depósito re-run.

Coding bugs stay loud on every attempt — rethrown, never swallowed — but on the last attempt the
lease is released first with ONE ERROR `falha-nao-retentavel` (the class only), so no
deterministic failure holds the lease for an hour. The same rule covers the two failures outside a
slice: the `continuacao` repair's hand-off (a transient failure releases the stored `seq` with ONE
ERROR `tentativas-esgotadas`; a coding bug releases it, then is rethrown) and a take that LANDED
behind its error (released with ONE ERROR, then the error rethrown). Every last-attempt release
logs its ERROR, and asks for the re-run its counter names, only once it LANDED (the closed valve's
release at a hand-off logs its WARNING the same way); another dispatch holding the run ⇒ nothing
released, logged or asked. A Firestore failure of the release itself leaves the lease to its
expiry (at most one hour past the last write).

## 12. What 12-g added to the 12-a contracts

In `packages/schemas`: the root's `execucao` (the depósito fixed at the take, `vistos`, the aviso
samples, the kits map writer's cursor `mapa`), a kit entry's `q`/`e`, the walk's `concluida`; the
write protocol (every per-conta write rides the run document's batch and precondition — a root
under its own read, a kits header or shard `set` or deleted with no precondition of its own, the
single lease holder's); the `revisao` decision; and the stock send payload's `depositoId`, EXACTLY
on `origem: reconcile` (producer and consumer are one codebase, and no reconcile send existed
before it). The schemas are bare: both rulesets regenerate with a zero diff. The store phase needs
no further field: whether a conta's list is complete, the confirmations made and the pauses taken
are the run document's per-conta counters (`c<idx>ListaCompleta`, …), which the take resets with
the run.

## 13. Operating it

`functions/DEPLOY.md` ("The daily stock reconcile … stops at the valve") carries the operator
notes: how to stop a running chain (since step 13, BOTH valves `off`; the lease frees within an
hour), a crashed chain, `recusa-da-loja`, `falha-nao-retentavel`, the backlog horizon and the page
size.

## 14. The price arm (step 13)

The price reconcile is FOLDED into this one: one schedule, one lease and run document, one ERP key
walk, one batch per slice. What is built today is its ERP side — the gate, the arms a run carries,
the price state, the walk arm, the parents phase and the price end — and, since PR 13-f2, its
by-id STORE read `li-preco` between the parents phase and the end (section 15). The queue phase
comes in a later PR of step 13. Nothing enqueues a price send, so under the price valve `dry-run`
a run makes ERP reads, price-state writes and — only once the read switch is `on` — the by-id
store reads. This section's ERP side never calls the store.

⚠️ **With the price valve unset, the reconcile is the stock-only one, read for read and write for
write.** `reconcileEstoque.golden.test.ts` replays scenarios against file snapshots recorded
before the price arm existed: every read path, `getAll` field mask, query, write, enqueue and log
line (`testing/reconcilePrecoLi.ts` is the harness; Vitest refuses to write a missing snapshot
under CI, so a regenerated one shows in the diff). The price valve exactly `off` and an
unrecognised value reproduce the same trace. Every shipped stock suite stays as it was.

### The both-valve gate (`armasReconcile.ts`)

An arm is ACTIVE in a slice when its valve is not `off` and its setting reads: for stock the cap
`LOJA_INTEGRADA_ESTOQUE_MAX`, for price the clear's forma `LOJA_INTEGRADA_PRECO_PROMO_LIMPO`
(unset or blank = `nulo`; exactly `zero` or `igual-cheio` otherwise). A setting is read only when
its valve is not `off`, so an `off` valve never reports a misspelt setting.

- **Both valves `off`** ⇒ a slice, the nightly start and the depósito arm return at ZERO reads
  (each unrecognised value one WARNING). With either one set they run, and the run carries
  whichever flow can run. So stopping a running chain takes BOTH valves `off`.
- **Price not active** ⇒ the stock-only path, exactly: an unreadable cap is ONE ERROR and
  `teto-invalido`, zero reads. A price valve set over an unreadable forma adds ONE ERROR
  `forma-promo-invalida`; with the stock valve `off` too the slice returns `forma-invalida`, zero
  reads.
- **Price active, stock not** (its valve `off`, or the cap unreadable) ⇒ the run is price-only. An
  unreadable cap is logged ONCE per run — at the take, or by the slice that drops a carried stock
  arm — never every slice.

### The arms a run carries

Fixed at the take and recorded in the run document's counters, with no schema change:
`precoNoRun: 1` (the take carried price), `estoqueForaDoRun: 1` (stock not carried, or dropped
later), `precoAbandonado: 1` (price dropped later). None of them is ever written with the price
valve unset. A later slice that finds a carried arm inactive DROPS it — ONE WARNING `arma-parada`
(for an unreadable cap, the cap's ERROR) — and goes on with the other; an arm is never added
mid-run. Without stock: no stock state, no kits map, no `li`, no stock `fila`, no stock `fim`, no
depósito revision at the release.

### Which contas are priced, and the take

The run's conta list stays the stock list: the active Loja Integrada contas with a depósito, in the
listing's order. Of those, a conta naming a normal tabela at the take is PRICED: the take writes its
price root `sincPrecoLojaIntegrada/{conta}` with this run's `execucaoPreco` — its tabelas FOLDED
(`promocional` `null` when absent or equal to the normal one) and fixed for the whole run — in the
take's own batch, `create`d when absent, else `update`d under the take's read. Lines: ONE INFO per
conta with no normal tabela (nothing price-side for it), ONE WARNING per conta whose promotional
tabela is its normal one (`promoIgualNormal`: the promotion will be cleared). A conta with a normal
tabela but NO depósito is not priced by the nightly (its event sends still price it; the take's
existing WARNING names it).

The take writes the run's price fields (`fasePreco` and the operator's `precoSolicitado`) only when
either could be non-null: the run carries price, the task carries a request, or the STORED run
document holds either key — so a dead price run's values are always erased, and a stock-only take
writes exactly what it wrote before. A request naming a conta outside the run is ONE WARNING.

### The price state (`estadoPrecoReconcile.ts`)

Per priced conta: the root and its 32 buckets `snapshot/{'00'..'31'}`, bucketed by the stock
snapshot's own function, loaded lazily and at most once per slice. A conta whose root holds ANOTHER
run's `execucaoPreco` is not priced by this run (skipped, never a stop: a price problem never stops
the stock flow). A bucket of another run, off its schema or absent is REPLACED at first load — so
the first ERP slice writes all 32, and by the end of the walk every bucket carries this run's id —
and each of its valid entries' previous target `a` and deferral `t` moves into the bucket's
`anteriores` (from an entry that run never priced, the `ap` / `tp` it carried; for an id it never
re-wrote, its bucket's own carry — so an unfinished run never drops the one before it); the walk
takes them back as `ap` / `tp` when it writes that id again, and the parents
phase's end clears what is left. Buckets are written WHOLE, `anteriores` always included (an
`update` keeps a field it omits). Two produtos on one store id meet as `dup`, as in the stock
snapshot.

The price counters and samples live in the conta's ROOT (`execucaoPreco.contadores`, `.amostras`),
never in the run document: the stock `ultimoReconcile` never picks one up, and the run document
keeps the stock's byte budget. So the root is progress, as the run document's cursor is: it lands
with the run document's patch or not at all ("The checkpoint's batches" below). `snapshot/paisErp`
is reserved: nothing reads or writes it.

### The walk arm (`paginaErpReconcile.ts`, `armaPrecoErp.ts`)

Each walk page is read ONCE for both arms. With stock carried, the stock evaluator's produtos
`getAll` takes the UNION mask — the stock fields plus `paiId`, `precos` and
`propagatePriceToChildren` — and hands the price arm the masked raw data; without stock, a
price-only `getAll` (≤ 300, the price fields alone) of the produtos a priced conta links as a
child. The ERP custo is in neither mask. Then, per priced conta, the PURE arm (no I/O, no clock),
through the link reader stock and the send run use:

| Link verdict                                  | Entry per store id                       | Counter         |
| --------------------------------------------- | ---------------------------------------- | --------------- |
| `pai`                                         | `{ p, f: 'pai' }`                        | `pais`          |
| `nao-suportado`                               | `{ p, f: 'ns' }`                         | `naoSuportados` |
| `vinculo-ambiguo`                             | `{ p, f: 'amb' }`                        | `ambiguos`      |
| `vinculado`, the produto absent               | none (never asked)                       | `ausentes`      |
| `vinculado`, a parent id no document can have | `{ p, f: 'v', a: { r: 'pai-ausente' } }` | `paiInvalido`   |
| `vinculado` otherwise                         | `{ p, f: 'v', pai?, n, pr? }`            | `validos`       |

`n` and `pr` are the produto's OWN `precos` at the run's normal and promotional tabelas, in integer
centavos (`'il'` when unreadable) — read even under propagation, because whether the parent
propagates is known only once the parents phase reads it. Every entry is parsed by its schema
INSIDE the arm.

**Containment.** The stock evaluation completes in memory before the price arm runs, the arm only
returns values, and only an infallible apply touches the price state. So a `TypeError`,
`RangeError` or `ZodError` in the arm is contained per (page, conta) — the conta's `armaFalhou`
counted, ONE ERROR `arma-preco-falhou` — and can neither move the stock state nor leave a partial
page; a Firestore failure is not contained. A conta with `armaFalhou` runs no further price phase
and raises or resolves no price aviso (its end still writes `ultimoReconcilePreco`). The parents
phase and the price end follow the same rule per conta; a failure a retry may change — the load
of the conta's price state included — is checkpointed at the same `seq` and rethrown, and on the
queue's last attempt contained the same way (`tentativas-esgotadas`; a conta whose state never
loaded has nothing to count it on, and its end decides no aviso; a conta whose parents phase ended
that way has no `paisConcluido`, so its store read never starts). ⚠️ A price failure never
releases the lease: the stock end and the release always run. The one read outside that rule is
the ERP phase's price-state load, which belongs to the walk's own reads as the stock state's does:
its Firestore failure is the walk's. The arm's returned counters are validated with its entries,
so a counter off the root's schema is contained too, never left to fail the slice's batch. `reconcilePreco.espelho.test.ts` (MIRROR) injects faults into the arm and holds
every stock write, enqueue, aviso and counter equal to the run without them.

### The parents phase (`pais-preco`, `paisPrecoReconcile.ts`)

After the stock queue phase — or right after the walk, without stock — `fase` stays `fila` and
`fasePreco` is `pais-preco`. Per priced conta, one unit at a time:

1. the valid ROOTS' targets, with no read;
2. the next ≤ 300 distinct parents of the children still without a target, in ONE `getAll` masked
   to the three price fields (`paisLidos`, `paisAusentes`);
3. every child of those parents priced in the same unit: `precoAlvoLi` itself over the child
   rebuilt from its stored readings and the parent's raw masked data — a propagating parent prices
   it from the parent's entries, a parent that does not propagate leaves it its own, a missing one
   holds it `pai-ausente`;
4. none left ⇒ the conta's counters (`alvos`, `limpezas`, `promoNaoMenor`, `retidos`,
   `retidosSemPreco`, `retidosIlegiveis`, `retidosSemPai`), the `retido` sample, `anteriores`
   cleared, `paisConcluido: 1`, and ONE INFO `alvos da conta calculados`.

Incremental, so it keeps no state of its own: a resumed slice re-derives what is pending from the
buckets, each parent is read once per conta per run, and no parents document can grow toward 1 MiB
and stall the slice's one batch — which carries the stock writes too.

### The end (`fimPrecoReconcile.ts`)

Entering `fim` clears `fasePreco` in the same patch. Per conta, the stock end unit and then the
price end unit run as ONE pair against a 40 s budget, so a conta's two ends never split across
slices. The price end:

- not priced by this run ⇒ nothing; the conta GONE (re-read uncached, `contasPrecoReconcile.ts`) ⇒
  nothing written;
- otherwise `ultimoReconcilePreco = { execucaoId, iniciadoEmMs, concluidoEmMs, tabelas, contadores }`
  — `tabelas` the RUN's, never the conta's current ones — and the store read's cursor cleared, in
  the slice's batch under the root's own read;
- the aviso `lojaIntegradaPrecoSemErp` (count `retidos`; params `produtos`, `ilegiveis`, `semPai`,
  `amostra`), once the conta's parents phase finished: raised or resolved ONLY under the price
  valve exactly `on` and live for the conta, the conta still the one the run priced (active, its
  tabelas unchanged since the take) and no contained fault. Clocked by the run's start; 0 resolves
  only an OPEN row. Not live ⇒ ONE INFO `achado de preço da conta (sem aviso)` per non-zero row,
  which is what a dry-run review reads;
- since PR 13-f2, the aviso `lojaIntegradaPrecoNaoBaixado` (count `naoBaixados`; params
  `produtos`, `baixadosNoErp`, `amostra`) under the same gate, clock and INFO rule, decidable only
  for a conta whose parents phase AND by-id store read both FINISHED (`paisConcluido` and
  `leituraCompleta`, section 15): a read that stopped
  anywhere — the switch off, the conta parked or refused, interrupted, the root full, the 429
  limit, the last attempt, no reader bound — leaves the row untouched.

### Budget and cost

| Unit          | What                                                                                          | Worst case                    |
| ------------- | --------------------------------------------------------------------------------------------- | ----------------------------- |
| `paisPreco`   | one parents unit: ONE masked `getAll` of at most 300 parents, the targets computed in memory  | 20 s, nominal                 |
| `fimPreco`    | one conta's price end: its aviso (one read, a write when it moves) and `ultimoReconcilePreco` | 20 s, nominal                 |
| `fimComPreco` | one conta's WHOLE end with price carried: the stock end unit and the price end unit           | the stock `fim` + 20 s = 40 s |

With price carried (C run contas, Cp priced): an ERP slice reads the C price roots and the 32·Cp
buckets once (two `getAll`s), no extra produto document (the same `getAll`, three more masked
fields), and writes at most 33·Cp more documents in its batch — in practice every one of them,
since a page spreads its store ids over all 32 buckets and a bucket is written whole, so EVERY ERP
slice rewrites each priced conta's whole price snapshot; a price-only run pays the walk's key queries and the
price-masked produto reads itself. A parents unit reads at most 300 parent documents; the end reads
the price roots and makes one uncached contas `getAll` per slice. No new index (point reads,
`getAll`s by id and the shared key walk), no rules change, and the run document keeps the stock's
600 000-byte candidate budget. The costs and the staging measurements are in
[`../../preco/README.md`](../../preco/README.md).

### The commit's bytes

That rewrite rides the SAME commit as the stock writes and the run document, and Firestore refuses
a commit whole past its 10 MiB request limit, or past its 1 MiB limit on any ONE document it writes
— on every retry, until the last attempt releases the run, stock included. So two bounds hold
before every checkpoint, each document counted by Firestore's storage formula
(`bytesFirestoreLi.ts`, the measure the stock candidates use too: its name, its fields and the
fixed 32 bytes — and, the formula sizing a map value as it sizes a document, 32 more for every map
inside it at any depth: each bucket entry, each target and carry, each memory row), in run order:

- **One document**: none may pass 900 000 bytes (`MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI`) as
  Firestore will STORE it, the bound the root's own schema already sets for the root, 148 576
  bytes under the 1 MiB limit. A bucket is written whole; a root `update` keeps every field it
  does not name — `enviadosPreco`, and until the conta's end the store read's cursor and the
  previous run's end — so the root is measured as its write plus those fields as the slice read
  them (`bytesDaRaizPendente`), and the margin is a margin, never room for a field left out. The
  store-id partition does not bound a bucket — a skewed id set fills one — so a priced conta with
  ANY pending price document past it loses its bucket writes for that slice and its price arm for
  the run — `armaFalhou` and `documentoExcedido` counted, ONE ERROR `documento-preco-excedido` with
  the document (`raiz` or the bucket id), its bytes and the bound. When that document is the ROOT,
  it is CUT to what the run needs to know the conta is abandoned — its run, its tabelas and its
  counters (and the conta's end, when set); the samples and the store read's lists emptied — and
  still written, the same `update` under the slice's own read of it (a cut root that still cannot
  fit — kept fields near the bound on their own, or a hand-edited counter map — is not written at
  all).
- **One commit**: the price documents of one commit are held to 4 MiB
  (`MAX_BYTES_PRECO_LOTE_RECONCILE_LI`): a priced conta whose writes would pass it loses its bucket
  writes for that slice and its price arm for the run — `armaFalhou` and `loteExcedido` counted,
  ONE ERROR `lote-preco-excedido` — and its root still writes. A conta with NOTHING pending is never
  handed over, whatever the total: it adds no byte, and the count would mark its root to be written.

That second bound can drop only BUCKETS: a root is the conta's progress and always writes. Until
the store read (section 15) a root holds its tabelas, counters and samples — one per priced conta in
every slice, as PR 13-f1 committed them. The store read's lists make a root grow with the store, up
to the per-document bound, and the conta's end rewrites it whole, lists and all, so the two phases
that write a listed root hold the roots to the share themselves (`cabeRaizNoLotePrecoLi`): `li-preco`
before a conta's first store-read unit in a slice, and `fim` before each conta's end — checked with
its time, before the stock end, so a conta's two ends never split — END the slice (the end-of-slice
checkpoint and the 2 s continuation, as for the time budget; nothing logged or counted) when the
bytes already pending — every other conta's price writes and this conta's own buckets — plus this
conta's root at its worst case would pass the share. The worst case is the per-document bound: once
the first bound ran, no root write passes it (a write never holds more than the root as stored, and
a root past the bound is cut or not written). Exactly the share fits. A unit with nothing else
pending always runs, so every slice ends at least one such unit; at the defaults a lone root always
fits (900 000 bytes under 4 MiB), and the slice after a hand-off starts with nothing pending. Not
weighed: a conta the run does not price (it writes nothing), and a conta's end when no store-read
list rides the commit — its own root loaded with both lists empty, and no other pending root holding
one — which is the commit PR 13-f1 made. A conta not loaded in the slice may hold any list, so its
end is weighed. `despachoReconcile.raizesPreco.test.ts` pins it through the real dispatch.

A conta already abandoned is dropped again silently: ONE ERROR per conta per run — logged again
only by a retry of a checkpoint whose last batch failed, since the `armaFalhou` that silences it
rides that batch. Both bounds are decided at the checkpoint, after the slice's units ran, so when
the conta's price end ran earlier in the same slice, the aviso it raised or resolved stands; its
`ultimoReconcilePreco`, still pending, carries the counters of the drop. The stock share of the
commit is what it was before the price arm.
The bytes of the largest commit, and of the largest bucket and root, are among the staging
measurements.

### The checkpoint's batches

A checkpoint — the end of a slice, or the progress checkpoint before a rethrow — carries at most
400 per-conta writes beside the run document. Past that, the front of them goes first, in batches
that only extend the lease, and the run document's patch (its cursor, phase and counters) rides the
LAST one, so a retry after that last batch failed resumes from the stored cursor and writes again
what had gone ahead. The price arm keeps its counters, samples and `paisConcluido` in each conta's
ROOT, so every price root rides that LAST batch with the patch — the price progress lands with the
cursor or not at all — and only the price buckets may go ahead (`lotesDoCheckpointLi`). With the
price valve unset there is no price write, and the batches are the stock-only ones. The last batch
holds at most 400 per-conta writes and the run document — one root per priced conta, so a run with
more than 400 priced contas fails loud (a `RangeError`) rather than split the roots — and the
commit's price documents are held to its 4 MiB: the buckets by the checkpoint's bound, the roots,
which all ride this batch, by the hand-off above, decided before their units ran.

A bucket that went ahead is read back by the retry as this run's, and redone the same: a page
walked again gives each entry as it did, the carry already taken back re-taken from the entry
itself (never this run's own target fed back as the previous one), a target cleared with the
rewrite and set again by the parents phase, which prices only the entries still without one. So
nothing is counted twice and no target is skipped. ⚠️ What a landed bucket already records is not
NEW to the retry, so three diagnostic counters can come out LOWER than a run with no failure, never
higher: `duplicados` (a duplicate formed against an entry of an earlier page) and `paisLidos` /
`paisAusentes` (a parent whose children's targets all landed is not read again). ⚠️ Nor is a
bucket that went ahead PENDING at the retry's checkpoint unless the retry touches it, so the byte
bounds above can abandon another set of contas than a run with no failure — one more or one fewer,
either way. Short of those, every entry, target, sample and other counter comes out as a run with
no failure gives it, the ERP unchanged in between (`despachoReconcile.lotes.preco.test.ts`).

### Persistence (root `CLAUDE.md` rule 7)

Every price write is tier 1 and rides the slice's checkpoint under the run document's
`lastUpdateTime` — a root always in its LAST batch, with the patch: a price root or bucket
`create`d when absent, else `update`d under the slice's own read of it. The run document's price
fields and counters ride the same patch. No transaction.
⚠️ PR 13-f1's is the first build to store a non-null `fasePreco`, which an older take never resets:
before rolling the functions codebase back past it, clear that field (`functions/DEPLOY.md`, the
rollback item).

### The emulator lane

`reconcilePreco.tasks.test.ts` drives the chain IN PROCESS (the valves as parameters, the
hand-offs recorded) on the real emulators: a price-only run — the key walk over the real collection
group, the produtos through the price mask with the server answering those fields only, a price
root of another run updated at the take, all 32 buckets of this run with the carry taken back, the
parents' ONE masked read, every target, `ultimoReconcilePreco`, no stock document, the lease
released — and a run carrying both arms, whose walk reads each produto once through the union mask.
Its isolation rules are in `vitest.tasks.config.ts`.

Since PR 13-f2, `reconcilePrecoLeitura.tasks.test.ts` drives the by-id store read the same way
(section 15).

## 15. The price store read (`li-preco`, `faseLiPreco.ts`, PR 13-f2)

After the parents phase, per priced conta in the run's `contas` order, every askable snapshot
entry is asked of the store BY ID — `GET /v1/produto_preco/set/{id;…}` in its exact no-slash form,
at most `MAX_IDS_SET_PRECO_LI` (100) ids per call, never the price list — and each answer is
classified into the conta's candidates. The phase path is `pais-preco` → `li-preco` → `fim`.
`faseLiPreco.ts` is the ONLY price module that calls the store; everything it decides is
`candidatosPrecoReconcile.ts`'s, pure (property-tested against an independent integer-centavos
oracle, and walked with the trigger's rules in `estrutura.test.ts`). Nothing is enqueued and no
bucket is written: the queue phase that sends the candidates is a later PR of step 13.

### The reader, and its absence

The by-id reader is the slice's dependency `deps.lerPrecosPorIdLi`, bound by
`functions/src/depsReconcileEstoque.ts` to the package's own function (pinned by identity in
`depsReconcileEstoque.test.ts`; `estrutura.test.ts` checks that the binding's text names it). It is
OPTIONAL in the deps type, so every harness built before this phase — the frozen golden and mirror
worlds among them — keeps the earlier behaviour exactly. With no reader bound, the slice logs ONE
WARNING `leitor-ausente` at the transition into `li-preco`, BEFORE any read or budget check, and
goes straight to the end: zero reads, zero writes, every priced conta's read unfinished, so no
decision that needs a finished read is taken.

### One unit

1. The conta's root, from the slice's shared root load (the one the price end uses, `'nenhum'`: no
   bucket; a conta the slice already loaded with its buckets keeps them). Not priced by this run,
   its price arm already failed (`armaFalhou`), its parents phase not concluded (no
   `paisConcluido`: a failure contained on the queue's last attempt left targets missing, so no
   read of it could finish) or its read already over (`leituraEncerrada`) ⇒ the next conta, with
   no context and no line.
2. The budget: one call's worst case (`chamadaPreco`, below), else the slice ends; and on the
   conta's FIRST unit of the slice, the commit's price share — the slice's roots' hand-off (section
   14, "The commit's bytes"), a store-read unit always weighed since its call may add rows — else
   the slice ends the same way, before the context. Admitted once, a conta is not weighed again in
   that slice: until the read moves past it, only its own root changes.
3. The context FIRST, once per conta per slice: its first act is the read switch — off (every
   environment until the window) ⇒ its ONE `chamada-bloqueada` line, `chamadasDesligadas`, the
   conta's read over, zero Firestore reads past the root and zero calls. A refusal of the conta
   (gone, inactive, credential missing or corrupt, parked) ⇒ the stock store phase's counter name
   (`motivoDoPuloLi`, shared), ONE WARNING `conta indisponível`, the read over. Every request the
   context's client sends is counted `chamadasPreco` (its `aoUsarCredencial`), after the pacer.
4. The non-convergence memory `enviadosPreco` as read; unreadable ⇒ read as empty, counted
   `memoriaIlegivel` with ONE WARNING per conta per run.
5. The cursor (below): this run's resumed, else a new one stored at once.
6. The batch (below), from the buckets; a unit that must load buckets checks the larger worst case
   (`baldesPreco` + `chamadaPreco`) once.
7. Nothing askable left ⇒ the read is FINISHED: what it passed settled, the cursor past the last
   bucket, `leituraCompleta` and `leituraEncerrada`, the anomaly bound, ONE INFO `leitura de preços
da conta concluída` with the conta's counts.
8. Otherwise ONE call, `lerPrecosPorIdLi(contexto.cliente, ids)` — the context's client and nothing
   else — then the verdicts, the capped lists, the counters, the sample and the lines, and the
   cursor past the last id asked.

### The cursor

`reconcilePreco` in the conta's root: `{execucaoId, balde, apos, lote, iniciadoEmMs}`. This run's
is resumed; one of another run (even at the same bucket and id), none, or one off its schema is
replaced by `{execucaoId, balde: 0, apos: null, lote: 100, iniciadoEmMs: now}`. After an answered
call it moves past the last id asked and `lote` doubles, capped at 100. A finished read leaves
`{balde: 32, apos: null}`, and the price end clears the field (`null`). The cursor rides the
slice's checkpoint with the root, so a slice resumes exactly where the last checkpoint left it.

### The batch

The buckets `'00'..'31'` in numeric order and, inside a bucket, the ids in numeric order (never
lexical: `'9'` before `'10'`), strictly after the cursor, at most `lote` askable ids. Askable = a
valid entry with a target `{c, q}`. Never asked: a held entry (`{r}`), a store parent, `amb`, `dup`
and `ns`. A valid entry with no target is counted `semAlvo`, and every entry of a bucket of
another run `baldesDeOutraExecucao` (its ids never asked) — counted only when the cursor settles
past them, so a halved retry never counts one twice, with ONE ERROR each (`entrada-sem-alvo`,
`balde-de-outra-execucao`) the first time per conta per run.

The buckets come from memory FIRST when the slice loaded the conta with them earlier — the parents
phase did, in the same slice, and its targets are not stored yet, so Firestore's bucket would lack
them. Otherwise they are READ-ONLY loads of 4 consecutive buckets (`lerBaldesPrecoLi`: one `getAll`,
nothing marked to write; the earlier loader, which replaces a bucket of another run and marks it to
write, is never used here). ⚠️ **The store read writes NO bucket** — pinned offline by the fake's
writes and on the emulator by every bucket's `updateTime`.

### The verdicts (`classificarLotePrecoLi`)

Each asked id is judged from the answer's RAW `preco_cheio` / `preco_promocional` against the
entry's target in integer centavos, through the shared price rules only (`precoRefletidoLi`,
`decidirBaixaPrecoLi`, `efetivoPrecoLi`, `assinaturaEnvioPrecoLi`; no money arithmetic here beyond
one integer subtraction):

| What the store answered for the id                                                                                          | Verdict                    | Counters                                                                                                               | Its memory row             |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| a row that shows the target under the configured clear                                                                      | reflected                  | `avaliados`, `refletidos`                                                                                              | not kept                   |
| a row whose current price does not read (defended only: the wire refuses such a row, as `ilegivel`)                         | unevaluated                | `atualIlegivel`                                                                                                        | kept (`mantidos`)          |
| a LOWERING — a lower full price, a lower positive promotion or a lower effective price — the run may not make for the conta | refused                    | `avaliados`, `naoBaixados`, sample `nao-baixado`; `baixadosNoErp` too when the previous target `ap` was above this one | not kept                   |
| any other row (a clear always passes)                                                                                       | a CANDIDATE `{i, p, d, h}` | `avaliados`, `candidatos`                                                                                              | decided by the queue phase |
| not found                                                                                                                   | never a candidate          | `naoEncontrados` (never "no row")                                                                                      | kept                       |
| no answer for it at all                                                                                                     | never a candidate          | `semResposta`                                                                                                          | kept                       |
| an unreadable row, or the id repeated                                                                                       | never a candidate          | `ilegiveis`, `repetidos`                                                                                               | kept                       |

Answer-level anomalies are counted `naoPedidos`, `semProduto` and `naoEncontradosIlegiveis`.
`pedidos` counts the ids of ANSWERED calls only. A candidate's `d` is the target's buyer price
minus the store's, in integer centavos (an empty store price reads as 0): positive means the store
is UNDER-priced. Its `h` is the shared non-convergence key of the target and the store row. Only
the run's own request may lower, and only for the conta it names (`precoSolicitado` with
`permitirBaixar`); the nightly never does. Per answered call: ONE INFO `diferença de preço na loja`
per candidate (`idLi`, `produtoId`, `d`, `h`) in every valve mode — what a dry-run review reads; ONE
WARNING `ids-nao-lidos` when ids did not read and ONE `respostas-fora-do-pedido` when the answer
named what was not asked (ids and field paths, never a value).

### The byte-capped lists

The candidates and the kept memory rows (`mantidos`) live in the conta's ROOT
(`execucaoPreco.candidatos`, `.mantidos`), which is held to 900 000 bytes as stored ("The commit's
bytes"). By Firestore's storage formula a candidate row stores `51 + |i| + |p| + |h|` bytes and a
kept memory row `48 + |i| + |h|` (each a map with its own 32; the array adds nothing) — always
computed by `bytesArmazenadosLi`, never by these literals, which are the test's oracle. After every
call `base + Σ rows ≤ 867 232` (`LIMITE_BYTES_LISTAS_PRECO_LI` = 900 000 − 32 768), where `base` is
the root as its pending write will STORE it with both lists empty, plus the fields its `update`
keeps (`bytesDaRaizSemListasPreco`: the memory, the samples, the counters, the cursor, the previous
run's end) — an exact equality with the checkpoint's own measure, pinned by test.

- The call's kept rows go in first; then its candidates, ordered by `d` descending, then by id. While
  over, the LOWEST-ordered candidate (the most over-priced store row) is dropped, counted
  `candidatosDescartados`; it is found again the next night.
- When the call's kept rows alone do not fit: ONE ERROR `raiz-preco-cheia` (`raizCheia`), the batch
  NOT settled (no counter of it applied, the cursor where it was), the conta's read over,
  unfinished.
- The 32 768-byte reserve holds what the root can still gain after the lists' last check in a run:
  counters added later, the samples of one call and the end's `ultimoReconcilePreco` (a copy of the
  counters, the tabelas, the ids and the stamps). It is pinned against a synthetic worst case of
  25 202 bytes — 100 counter names of 64 characters counted twice (the run's and the end's), two
  tabela ids at the schema's 1 500-byte bound, 100 sample ids of 72 characters — so the checkpoint's
  `documento-preco-excedido` never fires because of the lists.

With a full memory, a valid child costs the root about 169 bytes across the three lists (the
schema's own figure), so past about `(867 232 − base) / 169` children the cap drops candidates,
counted: the cap is mandatory, never an edge case.

### Failures — each narrowed to its class (root `CLAUDE.md` rule 6)

| The call threw                                                                             | When                         | Effect                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LiThrottleError` (429)                                                                    | any attempt                  | a PAUSE: `pausas429`, the cursor and `lote` unchanged, the slice ends and the next comes 60 s later, no attempt consumed; past `MAX_PAUSAS_429_LI` pauses, `limiteDeChamadas` and ONE WARNING, the read over    |
| `LiAuthError` (401/403)                                                                    | any attempt                  | the shared read-failure mapper under the stock store phase's policy (a 403 parks like a 401): parked ⇒ counted, ONE WARNING, the read over; an OLDER token refused, or the park's contention ⇒ retried as below |
| the conta refused by the getter (another flow parked it, the token removed)                | any attempt                  | as step 3: counted, ONE WARNING, the read over                                                                                                                                                                  |
| `LiNotFoundError`, a non-transient `LiHttpError` (a 3xx, a 400, another 4xx)               | EVERY attempt                | HALVING (below)                                                                                                                                                                                                 |
| a transient `LiHttpError` (5xx), `LiNetworkError` (the deadline included), `LiSchemaError` | before the queue's last      | the slice writes what it completed at the same `seq` and rethrows the ORIGINAL error; the retry resumes at the same batch, `lote` unchanged                                                                     |
| the same                                                                                   | the LAST attempt             | HALVING                                                                                                                                                                                                         |
| a retry-shaped refusal (an older token's, the park's contention)                           | before / on the last attempt | retried / `tentativasEsgotadas`, ONE ERROR `tentativas-esgotadas`, the read over                                                                                                                                |
| `LiConfigError` (the package refused to build the request)                                 | any attempt                  | `recusasDaLoja`, ONE ERROR `recusa-da-loja` with the class and the operation, the read over: the ids are canonical by schema, so halving would only blame innocent ids                                          |
| anything else (Firestore's, a coding bug)                                                  | —                            | rethrown: the slice's price failure rule decides (below)                                                                                                                                                        |

**Halving** is decided from the FAILING call's size `n`, never from `lote`, so a short tail batch
wastes no call: `n > 1` ⇒ the next call asks the first ⌊n/2⌋ ids at the same cursor
(`metadesDeLote`); a lone id that still fails is SKIPPED for the run — counted `idsPulados`, its
memory row kept, the cursor past it, `lote` back to 100, ONE ERROR `id-recusado` naming the id, the
class and the status; a SECOND lone failing id ends the conta's read unfinished, the id NOT
settled — `leituraInterrompida`, ONE ERROR `leitura-interrompida`. One persistently failing id
costs at most 21 calls beyond `⌈N/100⌉` for N askable ids (simulated over every position), two at
most twice that, and a read whose every call fails stops after 14 calls. A path-level refusal (a 3xx,
or a 400 on every call) halves down to two innocent ids, which are named; the status in their lines
shows the cause.

A failure the store read rethrows meets the slice's price failure rule, as in the rest of the price
arm: a gRPC failure (a bucket load, the root load) before the last attempt ⇒ the checkpoint at the
same `seq` and the rethrow; on the LAST attempt ⇒ contained, `tentativasEsgotadas`, ONE ERROR, that
conta's read unfinished and the chain going on; a `TypeError`, `RangeError` or `ZodError` ⇒
contained, `armaFalhou`, ONE ERROR `arma-preco-falhou` with `fase: 'li-preco'`. A price failure
never releases the lease, and the stock end always runs.

### The anomaly bound

On a FINISHED read, `naoEncontrados + semResposta > max(50, ⌊2 % of pedidos⌋)` ⇒ `leituraSuspeita`
and ONE ERROR `leitura-suspeita` with the counts and the bound (exactly at the bound passes). It
blocks nothing: the ids that did not read are kept, and the line says the read deserves a look.

### Budget and cost

The store read's units sit in a table of their own (`orcamentoPrecoReconcile.ts`), so the earlier
price table stays pinned: `chamadaPreco` is the stock call row itself (22 s: the 2 s pacer and the
20 s read deadline) and `baldesPreco` 20 s, nominal (the bucket loads one batch needs, `getAll`s of
at most 4) — 42 s for a unit that loads.

| Unit                                  | Firestore reads                                                                                                     | Writes                                                                           | Store calls   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------- |
| a call, buckets in memory             | the credential (the getter, per request)                                                                            | — (the root rides the slice's batch)                                             | 1 (≤ 100 ids) |
| a call that loads buckets             | + at most 32 bucket documents in `getAll`s of at most 4                                                             | —                                                                                | 1             |
| per slice per conta read              | + the credential at the context load (and the conta on a cache miss); the roots in ONE `getAll` shared with the end | 1 root write (`execucaoPreco` and the cursor; the memory field is not rewritten) | —             |
| the read switch off, per priced conta | the shared root load only                                                                                           | 1 root write (the counters)                                                      | 0             |
| no reader bound                       | 0                                                                                                                   | 0                                                                                | 0             |

Per night, for a conta with `A` askable entries, `F` persistently failing ids met and `R` transient
incidents on non-last attempts: `⌈A/100⌉ + (≤ 21·F, ≤ 42) + R` store calls, nominally about
`⌊(48 s − t0) / (2 s + t)⌋ + 1` per slice at store latency `t` (one, at worst, when a unit loads
buckets), plus the 429 pauses; each slice writes the root once, at the size of its `execucaoPreco`
(at most 867 232 bytes by construction) — the dominant write-unit term, a measurement to record.
An idle store (no differing row) costs `⌈A/100⌉` calls and no candidate. The pacer's 2 s spacing
keeps the read at most 30 calls a minute.

### Persistence (root `CLAUDE.md` rule 7)

| Document / field                                                                                                                     | Writer, when                                     | Class                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sincPrecoLojaIntegrada/{conta}`: `reconcilePreco` (the cursor), `execucaoPreco.candidatos`, `.mantidos`, `.contadores`, `.amostras` | `li-preco`, every slice that touched the conta   | tier 1: the whole field rewritten by an `update` under the slice's own read of the root, in the checkpoint's LAST batch with the run document's patch |
| the same root: `ultimoReconcilePreco` (with the read's counters) and `reconcilePreco: null`                                          | the price end                                    | tier 1, unchanged                                                                                                                                     |
| `…/snapshot/{'00'..'31'}`                                                                                                            | NEVER by `li-preco`                              | —                                                                                                                                                     |
| `reconcileEstoqueLojaIntegrada/atual`: `fasePreco: 'li-preco'`, `idxConta`                                                           | each slice's end patch                           | tier 1, the lease holder's batch                                                                                                                      |
| the conta's credential (a 401/403 park)                                                                                              | the shared park                                  | tier 1 inside the shared core, unchanged                                                                                                              |
| the aviso `lojaIntegradaPrecoNaoBaixado`                                                                                             | the price end, under `on`, live, a FINISHED read | tier 2: clocked by the run's start; resolves only an open row                                                                                         |

No transaction, no new index, rule, TTL, env variable, function, queue, schedule or secret.

### The emulator lane

`reconcilePrecoLeitura.tasks.test.ts` drives the chain IN PROCESS on the real emulators with the
price valve at `dry-run` and the read switch `on` as a PARAMETER only: the REAL context loader reads
the conta and its seeded credential from the server (every request carries it), the package's own
reader asks an invented scripted store at the exact `set/` path only, and the global `fetch` is
watched. Its first call meets a 429, so the answered call always runs in a slice that starts inside
the read. It pins on the server: the pause (cursor and `lote` unchanged, the hand-off 60 s later),
the cursor stored between slices and the next slice asking only ids after it — each id answered
once, in bucket then numeric order — no bucket's `updateTime` moved by any slice that starts inside
the read, the end's counters, the one candidate and the cleared cursor; no aviso under `dry-run`,
zero ERROR lines, the lease released. It keeps the price arm's isolation rules
(`vitest.tasks.config.ts`).

### Residuals

- Two ids the store keeps refusing stop that conta's nightly read at the same point every night
  (their event sends are unaffected); each is named in its ERROR line.
- A path-level refusal is read as a batch failure: it halves down to two lone ids, named although
  innocent; the status in their lines shows the cause.
- Candidates past the byte cap are dropped, counted, and found again the next night; once the queue
  phase exists, such a row's memory is not kept, so its non-convergence count restarts.
- A row with an unreadable current price is refused by the wire, so `atualIlegivel` is a defended
  branch that no store answer reaches today.
- With the read switch off — every environment until the window — every priced conta's read ends
  at the switch: no candidate and no refused-lowering decision.
- The read needs the functions binding: a build without it reads nothing, with ONE WARNING per run
  (pinned by `depsReconcileEstoque.test.ts`).
- The slice's shared root load keeps the FIRST mode it loaded a conta with; the queue phase will need
  a conta's buckets after this read loaded it without them, so it must add that upgrade.
- The roots' hand-off (section 14) weighs the next root at the per-document bound, never at its
  size: a slice can end fewer contas than the share would hold — one more slice, never a lost write.
  It re-measures every pending price write once per conta per slice: CPU only, no read, growing with
  the square of the contas one slice ends.
- A commit with no store-read list in it is not weighed: its roots — tabelas, counters and samples,
  each bounded by its schema — ride as PR 13-f1 committed them, one per priced conta, with no sum
  bound of their own. Nor is `pais-preco` weighed: a slice whose parents units fill several contas'
  buckets past the share still abandons the later contas at the checkpoint, as in PR 13-f1.
- A lone root past the share — possible only with a share under one document, never at the
  defaults — still runs (progress) and the checkpoint's bound then abandons that conta's price arm.
