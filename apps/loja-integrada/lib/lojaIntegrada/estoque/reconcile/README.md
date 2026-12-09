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
| `contasPrecoReconcile.ts`     | Step 13: the uncached conta re-read with the folded tabelas, whether a conta is still the run's, and the release's tabela check (section 17).     |
| `fimPrecoReconcile.ts`        | Step 13: the price end: `ultimoReconcilePreco` and the price avisos.                                                                              |
| `orcamentoPrecoReconcile.ts`  | Step 13: the price units' time budget, beside the stock one.                                                                                      |
| `candidatosPrecoReconcile.ts` | Step 13, PR 13-f2: what the price store read decides, pure: the cursor, the batch, the verdicts, the byte-capped lists, the halving (section 15). |
| `faseLiPreco.ts`              | Step 13, PR 13-f2: the price store read `li-preco`, the ONLY price module that calls the store — by id, through the context loader (section 15).  |
| `memoriaPrecoReconcile.ts`    | Step 13, PR 13-f3: pure: the non-convergence memory's rules — the hold, `n`, the rewrite at the queue start and after a batch (section 16).       |
| `filaPrecoReconcile.ts`       | Step 13, PR 13-f3: the price queue phase `fila-preco`: the run start, the conta start, the batches on `slot-preco` (section 16).                  |

In `functions/src/`: `reconciliarEstoque.ts` (`onSchedule('23 4 * * *')`, America/Sao_Paulo,
`retryCount: 3`, 60 s), `depsReconcileEstoque.ts` (the ONE place a slice's deps are bound: the
environment passed whole and live, the clock, `inicioMs`, the pacer's sleep, the tier-0
`increment`, both producer roots built only when an enqueue is due, the logger, since PR 13-f2
the package's by-id price reader `lerPrecosPorIdLi` and since PR 13-f3 the price producer root
`agendadorPreco`, each pinned by identity in `depsReconcileEstoque.test.ts`), the
`estoque-reconcile` arm of `filaLeitura.ts` and the producer root in `agendador.ts`. The run
document's schema is `packages/schemas/src/reconcileEstoqueLojaIntegrada.ts`; the per-conta
documents' is `sincEstoqueLojaIntegrada.ts`, and the price arm's per-conta documents'
`sincPrecoLojaIntegrada.ts`.

## 1. How a run starts

Seven ways, each enqueuing ONE named first slice `{ tipo: 'estoque-reconcile', execucaoId, seq: 0 }`
on the reads queue `filaLeituraLojaIntegrada`, delay 0 ("Atualizar preços" alone adds its
`precoSolicitado`):

| Start                                            | Run id                                                             | Reads                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| The nightly schedule, 04:23 São Paulo            | `estoque-reconcile-<AAAAMMDD>`                                     | NOTHING                                                                                 |
| The conta trigger's depósito arm (section 10)    | `estoque-reconcile-deposito-<µs of the write>`                     | NOTHING                                                                                 |
| The conta trigger's tabela arm (section 17)      | `estoque-reconcile-tabela-<µs of the write>`                       | NOTHING                                                                                 |
| The operator route (PR 12-h, App Hosting)        | `estoque-reconcile-manual-<minute ms>`                             | the conta (uncached) and the run document's lease, masked to 4 fields                   |
| "Atualizar preços" (PR 13-g, App Hosting)        | `estoque-reconcile-preco-<minute ms>-<b\|n>-<16 hex of the conta>` | the conta (uncached), the lease and `slot-preco`, masked; in a drain, 1 or 2 aviso rows |
| A release that saw a depósito change (section 9) | `estoque-reconcile-redeposito-<µs>`                                | the release's one listing                                                               |
| A release that saw a tabela change (section 17)  | `estoque-reconcile-retabela-<µs>`                                  | the release's one listing (shared)                                                      |

- **The nightly start** (`agendamentoReconcile.ts`): BOTH valves `off` — the stock valve and,
  since step 13, the price valve (section 14) — ⇒ nothing; with either one set, ONE task
  `estoque-reconcile-<AAAAMMDD>` seq 0, the date being the SCHEDULE TIME's civil date in São
  Paulo, so a Cloud Scheduler retry of the same night names the same run and the same task (one
  run per night); only a schedule time that does not parse falls back to the clock, with ONE
  WARNING. An answered already-exists is success; the closed sweep-only valve is ONE WARNING; a
  transient enqueue failure rethrows for the Scheduler's retry. The minute 23 is one no other
  schedule of this codebase fires at (`functions/src/index.test.ts` computes it).
- **No start is GATED on the read switch** (the approved design; the two operator routes only REPORT
  it, as `chamadas` in their 202): with it off the run's ERP side still rebuilds the snapshot and the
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
  - `revisao` — `seq` one behind a RELEASED lease: the re-run its stored counters name (a
    depósito change first, section 17) is asked for again, nothing else (the repair of a release
    that landed behind an error);
  - anything else ⇒ `nada` (a stale chain, or a late duplicate of a run already released);
- ANOTHER run, only at seq 0 (any other ⇒ `nada`):
  - a document that does not parse ⇒ `assumir`, abandoned (ONE ERROR line); no run ever (a
    document the kit fan-out created for its slot alone) ⇒ `assumir`;
  - the stored run STARTED in the same minute window ⇒ `adiar`, a retryable throw — so two runs
    never share the stock queue's naming window;
  - the lease free ⇒ `assumir`; expired, or held by a run started more than 48 h ago ⇒ `assumir`,
    abandoned (ONE WARNING each); otherwise `ocupado` (one INFO line): the running chain wins. A
    slice carrying an "Atualizar preços" request writes ONE WARNING `pedido-de-preco-perdido`
    instead (PR 13-g; `../../preco/README.md`, section 21): the request is dropped, never retried.
    When the running chain serves that same request, nothing is lost: the INFO, `mesmoPedido: true`.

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
   (section 6), `fila` (section 8), `fim` (section 9). A run carrying the price arm also runs, after
   the stock queue phase, the price phases `pais-preco` (section 14), `li-preco` (section 15) and
   `fila-preco` (section 16), and its end runs each conta's stock end and price end as one pair
   (section 14).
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
listing and the release. Since PR 13-f4 a run still carrying price whose depósito counter is
still 0 then runs the tabela check on the SAME listing (made once per release, shared), and at
most ONE re-run follows the release: the depósito one first, else a `retabela` (section 17).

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
  starts over: no store phase ever runs on a half-built snapshot). An "Atualizar preços" request
  the run carried is not taken over by any later run: every last-attempt ERROR of such a run names
  its conta (`precoSolicitadoConta`), and the operator asks again;
- a run ONE `seq` ahead is handed off — with this slice's own delay when the stored document holds
  ITS end-of-slice patch, else as a courtesy at the conservative 60 s (that hand-off failing
  transiently releases it, ONE ERROR `tentativas-esgotadas`);
- a run this slice already RELEASED asks again for the re-run its counters name (a depósito one
  first).

Coding bugs stay loud on every attempt — rethrown, never swallowed — but on the last attempt the
lease is released first with ONE ERROR `falha-nao-retentavel` (the class only), so no
deterministic failure holds the lease for an hour. The same rule covers the two failures outside a
slice: the `continuacao` repair's hand-off (a transient failure releases the stored `seq` with ONE
ERROR `tentativas-esgotadas`; a coding bug releases it, then is rethrown) and a take that LANDED
behind its error (released with ONE ERROR, then the error rethrown). Every last-attempt release
logs its ERROR, and asks for the re-run its counters name, only once it LANDED (the closed valve's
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
walk, one batch per slice. It has four parts:

- the ERP side, this section (PR 13-f1): the gate, the arms a run carries, the price state, the walk
  arm, the parents phase and the price end;
- the by-id STORE read `li-preco`, section 15 (PR 13-f2);
- the QUEUE phase `fila-preco`, section 16 (PR 13-f3), which like the store read runs between the
  parents phase and the end;
- the tabela re-point arm and the release's `retabela` re-run, section 17 (PR 13-f4).

Only the queue phase enqueues price sends, and only under the price valve exactly `on` plus a canary
entry. Under `dry-run` a run makes ERP reads, price-state writes and — only once the read switch is
`on` — the by-id store reads, and enqueues nothing. This section's ERP side never calls the store.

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
  whichever flow can run. So stopping a running chain takes BOTH valves `off`. The conta trigger's
  tabela arm reads the price valve ALONE (section 17).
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
  limit, the last attempt, no reader bound — leaves the row untouched. Since PR 13-g a DRAINED
  conta (`drenagem`) leaves it untouched too: the lowerings a ticked "Atualizar preços" queued may
  still be waiting, and the row would ask for them again (a new one is reported after the drain);
- since PR 13-f3, the two `lojaIntegradaPrecoParado` rows, one per (conta, motivo) — the motivo is
  the key's entity and a param (`loja`, `motivo`, `produtos`, `amostra`):
  `divergencia-em-massa` (`candidatosNoPortao` when the queue phase's mass gate tripped, else 0,
  which resolves an open row) and `nao-converge` (`naoConverge`, the non-converging holds). Under
  the same gate, clock and INFO rule, decidable only after a FINISHED read, with the queue phase
  started for the conta (`filaIniciada`) and no drain skipping it (`drenagem` 0). Under `on` the
  queue phase decides a drain BEFORE its gate for every conta but the run's requested one and,
  since PR 13-f4, one re-pointed since its previous end (section 17), so a DRAINED conta is never
  weighed and leaves both rows untouched: a bootstrap's drain never raises nor reopens a divergence
  of a drained conta (section 16). An exempt conta is weighed and decides both rows like any
  night;
- since PR 13-g, one exception to "only after a finished read", RESOLVE only, for the run's
  REQUESTED conta (`precoSolicitado`) with `leituraCompleta` 0 and at least one send queued
  (`enfileirados`): an open `divergencia-em-massa` row resolves and, when the request may lower, an
  open NaoBaixado one; `nao-converge` stays undecided. The queue phase sends what an unfinished
  read found, and the open row is what lets the next click past the drain check
  (`../../preco/README.md`, section 21). Never for a run with no request: a nightly's part read can
  pass the gate on the few ids it evaluated, and would close a divergence it never weighed whole.
  And a requested conta that had something to send and queued none leaves those same rows as they
  were after a finished read too: `enfileirados` 0 with `naoEnfileirados`, `slotEsgotado`,
  `recusadosFila` (refused by the task's schema), `foraDoCanario` (outside the canary list) or
  `candidatosBloqueados` (the conta unavailable at the queue phase) above 0, or with the queue phase
  never started for it (`filaIniciada` 0).

### Budget and cost

| Unit          | What                                                                                                        | Worst case                    |
| ------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `paisPreco`   | one parents unit: ONE masked `getAll` of at most 300 parents, the targets computed in memory                | 20 s, nominal                 |
| `fimPreco`    | one conta's price end: up to four avisos (one read each, a write when one moves) and `ultimoReconcilePreco` | 20 s, nominal                 |
| `fimComPreco` | one conta's WHOLE end with price carried: the stock end unit and the price end unit                         | the stock `fim` + 20 s = 40 s |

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
to the per-document bound, and the conta's end rewrites it whole, lists and all — and since PR 13-f3
the queue phase rewrites the non-convergence memory `enviadosPreco`, which shares that bound (section
16). So the three phases that write a list-bearing root hold the roots to the share themselves
(`cabeRaizNoLotePrecoLi`): `li-preco` before a conta's first store-read unit in a slice, `fila-preco`
before EVERY queue unit (start and batch; a conta whose memory holds a row counts as list-bearing
there), and `fim` before each conta's end — checked with its time, before the stock end, so a
conta's two ends never split; a dirty memory counts as a list there — END the slice (the end-of-slice
checkpoint and the 2 s continuation, as for the time budget; nothing logged or counted) when the
bytes already pending — every other conta's price writes and this conta's own buckets — plus this
conta's root at its worst case would pass the share. The worst case is the per-document bound: once
the first bound ran, no root write passes it (a write never holds more than the root as stored, and
a root past the bound is cut or not written). Exactly the share fits. A unit with nothing else
pending always runs, so every slice ends at least one such unit; at the defaults a lone root always
fits (900 000 bytes under 4 MiB), and the slice after a hand-off starts with nothing pending. Not
weighed: a conta the run does not price (it writes nothing), and a conta's end when no store-read
list rides the commit — its own root loaded with both lists empty and no rewritten memory, and no
other pending root holding one — which is the commit PR 13-f1 made. A conta not loaded in the slice
may hold any list, so its end is weighed. `despachoReconcile.raizesPreco.test.ts` pins it through
the real dispatch, and `despachoReconcile.filaPreco.raizes.test.ts` through the queue phase.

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
(section 15), and since PR 13-f3 `reconcilePrecoFila.tasks.test.ts` the queue phase (section 16).

## 15. The price store read (`li-preco`, `faseLiPreco.ts`, PR 13-f2)

After the parents phase, per priced conta in the run's `contas` order, every askable snapshot
entry is asked of the store BY ID — `GET /v1/produto_preco/set/{id;…}` in its exact no-slash form,
at most `MAX_IDS_SET_PRECO_LI` (100) ids per call, never the price list — and each answer is
classified into the conta's candidates. The phase path is `pais-preco` → `li-preco` → `fila-preco`
→ `fim` (with no reader bound, `li-preco` goes straight to the end). `faseLiPreco.ts` is the ONLY
price module that calls the store; everything it decides is `candidatosPrecoReconcile.ts`'s, pure
(property-tested against an independent integer-centavos oracle, and walked with the trigger's
rules in `estrutura.test.ts`). The store read enqueues nothing and writes no bucket: the queue phase
(section 16) sends the candidates.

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
- Candidates past the byte cap are dropped, counted, and found again the next night; the queue
  phase's memory rewrite (section 16) keeps no row for them, so their non-convergence count
  restarts.
- A row with an unreadable current price is refused by the wire, so `atualIlegivel` is a defended
  branch that no store answer reaches today.
- With the read switch off — every environment until the window — every priced conta's read ends
  at the switch: no candidate and no refused-lowering decision.
- The read needs the functions binding: a build without it reads nothing, with ONE WARNING per run
  (pinned by `depsReconcileEstoque.test.ts`).
- The slice's shared root load keeps the FIRST mode it loaded a conta with; this read loads it
  without buckets, and the queue phase upgrades it in place when the conta has a candidate
  (section 16).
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
  A lone queue START also writes the buckets its in-transit flags mark; when those and its root
  could pass the share even alone, it defers only the buckets that fit (section 16), so the
  checkpoint never abandons the conta for its own flags.

## 16. The price queue phase (`fila-preco`, `filaPrecoReconcile.ts`, PR 13-f3)

After the store read, per priced conta in the run's `contas` order, the candidates the read left in
the conta's root become ids-only `preco` send tasks on the price queue `filaPrecoLojaIntegrada`,
through the real price producer (`../../preco/agendadorPreco.ts`; its root
`functions/src/agendadorPreco.ts`, which `depsReconcileEstoque.ts` binds as `agendadorPreco`,
pinned by identity) at instants reserved on the price slot (`../../preco/slotPrecoLi.ts`). The send
run re-derives everything when the task runs, from its own deciding GET: no price rides a task, and
the queue phase never calls the store. `estrutura.test.ts` walks it with the trigger's rules: it
reaches the pure producer and the slot writer, never the send run or a context loader.

⚠️ **Only the price valve exactly `on` plus a canary entry enqueues.** Under `dry-run` the phase
decides and logs everything, flags the deferred rows and rewrites the memory, and enqueues
NOTHING: no `slot-preco` read or write, no enqueue, no conta re-read.

### The run start (once per run)

At the run's first conta the phase works on (one it does not skip, below), counted in the run
counter `filaPrecoIniciada`. Under exactly `on`: ONE read of `slot-preco` masked to `proximoSlotMs`;
a stored instant in the future means a bulk drain is under way (an earlier run's tail — a night's,
or a same-day re-run's — or an "Atualizar preços" run's), so NO nightly price
is enqueued this run for any conta but the run's own requested one (and, since PR 13-f4, one
re-pointed since its previous end, section 17) — the run counter `drenagemPreco` and ONE INFO
`drenagem-em-curso` with the horizon.
Then the slice ENDS, one extra slice per `on` night: the end-of-slice checkpoint stores the decision
before this run reserves anything, so a retry after a lost later checkpoint never reads this run's
own reservation as a drain. That read failing on the queue's LAST attempt fails CLOSED:
`drenagemPreco` and ONE ERROR, read as a drain — nothing nightly enqueued but for the contas a
drain lets through (the requested one, and since PR 13-f4 a re-pointed one, section 17). A run
whose every priced conta is skipped reads no slot. Under `dry-run`: no read and no hand-off.

### The conta start (every valve mode)

Skipped with no line and no write: a conta not priced by this run, one whose price arm failed
(`armaFalhou`), one whose parents phase did not conclude. Otherwise, once the roots' hand-off and
the time budget admit the unit (below):

1. **The buckets.** The slice's shared root load keeps the FIRST mode it loaded a conta with, and
   the store read loads without buckets. A conta with at least one candidate gets its 32 buckets
   in place (`completarBaldesPrecoLi`: ONE `getAll`, the `'todos'` loader's rule — a bucket of
   another run replaced and marked to write); a conta with none reads none.
2. **In transit** (`emTransitoPrecoLi`): the entry's target moved since the previous run (`a` and
   `ap` differ), the previous run did not defer it (`tp`), and the previous run's end
   (`ultimoReconcilePreco`) priced with the SAME tabelas. The trigger's send for tonight's move is
   then likely queued already, so the candidate is deferred ONE night: `t: true` on its entry (its
   bucket written), out of the list. Never deferred: a new link (no `ap`), a re-pointed conta, a
   conta with no previous end, the run's requested conta. The set is decided BEFORE anything is
   marked, and the buckets its flags will mark are weighed with the conta's root in the roots'
   hand-off ("The commit's bytes", below). When those buckets and the root could pass the share
   even with nothing else pending, only the buckets that fit are deferred; the other ids in transit
   get no flag, stay in the list (enqueued under `on` like any row: at worst one more send, whose
   deciding read finds the price already set) and are counted `emTransitoNaoAdiados`.
3. **Held as non-converging** (`naoConvergePrecoLi`): the memory holds the candidate's key `h`
   with `n` at least 2 — enqueued on each of the last two runs and still different. Held: out of
   the list, its memory row kept, sampled `nao-converge`. Disjoint from transit: a moved target
   changes the key. The run's requested conta is held too. A conta re-pointed since its previous
   end (step 4) reads its memory as EMPTY, in every mode: nothing of it is held ("The memory",
   below).
4. **The drain, then the mass gate**, every conta but the requested one. Under exactly `on` a
   drain (above) comes FIRST: nothing of the conta (`drenagem`, `adiadosDrenagem`) and no gate —
   no ERROR, no sample, no gate counter — so its end leaves both Parado rows untouched (its INFO
   line still shows the gate's numbers). Exempt since PR 13-f4: a conta re-pointed since its
   PREVIOUS price end — that end exists and fixed other folded tabelas
   (`repontadaDesdeOFimAnteriorPrecoLi`) — is not drained and meets the gate like any night, its
   ERROR and its Parado rows included, its INFO line saying `drenagemDispensada: true` (section
   17). Otherwise the gate
   (`divergenciaEmMassaPrecoLi`): the rows
   left PLUS the candidates the store read's byte cap dropped (`candidatosDescartados`), against
   the ids evaluated (`avaliados`). More than `max(50, 10 %)` — `restantes > 50` and
   `restantes × 100 > 10 × avaliados`; exactly 10 % passes — and NOTHING of the conta is enqueued:
   `bloqueadoDivergencia`, `candidatosNoPortao`, the `divergencia-em-massa` sample, ONE ERROR
   `divergência em massa`. Deferred, held and not-deferred in-transit rows are out of the
   numerator; the dropped ones are in, so a full root cannot hide a mass divergence. Decided in
   every valve mode (no slot is read under `dry-run`, so no drain), so a dry-run forecasts it;
   expected on the first `on` night for a conta whose store differs widely.
5. **Exact `on`, no drain and an open gate only:** the run's contas read again uncached, once per
   slice
   (`contasPrecoReconcile.ts`) — a conta gone, inactive or re-pointed at other tabelas sends
   nothing (`candidatosBloqueados`, ONE WARNING per conta per run), and a re-point is recorded in
   the run counter `tabelaMudouEmUs` (the release asks one `retabela` run from it, section 17);
   then the canary per target, by the send run's own decision (`decidirAlvo` on
   `<conta>:<store id>`; outside ⇒ `foraDoCanario`);
   the rest SORTED by the candidates' one order (`d` descending, then the id numerically: the
   most under-priced store row first).
6. **The memory** rewritten (below); the list replaced by the rows to enqueue, `mantidos`
   emptied; `filaIniciada`, `emTransito`, `emTransitoNaoAdiados`, `naoConverge` counted; ONE INFO
   `fila de preço da conta`
   with the mode, the counts, the gate's bound, the block's motivo (or `null`) and the memory's
   size before and after — what a dry-run review reads.

### The memory (`enviadosPreco`, `memoriaPrecoReconcile.ts`)

The schema's contract (`sincPrecoLojaIntegrada.ts`), read literally. At the conta start the memory
becomes, one row per id, sorted numerically:

- every `mantidos` row, unchanged;
- every held id's row, unchanged;
- every candidate left to enqueue: its current row, unchanged (its batch computes `n`);
- when the read did NOT finish: every row of an id past THIS run's cursor (by bucket, then the id
  NUMERICALLY; no cursor of this run ⇒ every row, so a read that never started keeps the memory
  whole).

Every other row is dropped: reflected and refused-lowering ids, deferred rows, rows the gate, the
drain, the re-read or the canary took out, every candidate's row under a valve not exactly `on`
(nothing is left to enqueue then; the kept and held rows above stay) — and a
candidate the store read's byte cap dropped: it has no `mantidos` row, so its row is not kept and
its count restarts. Per batch, an enqueued row becomes `{i, h, n}` with `n + 1` on the same key and
1 on another; a row that leaves the list without an enqueue is dropped. So once a conta's list is
drained the memory is exactly the schema's set. An unreadable memory reads as empty and the valid
set is stored (a repair). The memory is WRITTEN only when it differs from the stored array, so a
read that never started — the read switch off, every environment until the window — writes none.

⚠️ `n` counts consecutive runs AT THE SAME TABELAS (PR 13-f4). A conta re-pointed since its
previous price end (`repontadaDesdeOFimAnteriorPrecoLi`, section 17) reads its memory as EMPTY, as
an unreadable one does, with no `mantidos` row: its rows count sends enqueued at the old tabelas,
which the send run drops once the conta is re-pointed (`tabela-mudou`). Counted, two re-points
inside one slot tail — a wrong promo tabela picked and corrected, each while the earlier sends were
still queued — would hold a key whose sends were all dropped, for good, under a false
`nao-converge` Parado row. Read as empty, nothing of the conta is held, each enqueue restarts at
`n: 1`, and the next run at the same tabelas counts from there. The price: a store that keeps
refusing a price is held at most two sends later after a re-point, never earlier. No schema change:
the contract applied to a memory read as empty.

### The batches (exact `on` only)

The head of the conta's list, at most 100 rows (`LOTE_FILA_PRECO_RECONCILE_LI`, the stock queue's
constant):

- the valve no longer exactly `on` (moved to `dry-run` mid-run) ⇒ the rest dropped
  (`naoEnfileirados`, ONE INFO `valvula`); the conta, read again in this slice, no longer the run's
  ⇒ the rest dropped (`candidatosBloqueados`);
- the producer resolved FIRST: absent ⇒ a `TypeError` before any slot operation, contained by the
  slice (below);
- ONE reservation of exactly the batch's size on `slot-preco`. The nightly's held to 12 h ahead
  (`HORIZONTE_FILA_PRECO_RECONCILE_LI_MS`, the stock queue's horizon): the rows past it, and every
  later row of the conta, deferred to the next night (`adiadosHorizonte`, ONE INFO). The requested
  conta's only to the 29-day schedule limit. Past that limit ⇒ ONE ERROR `slot-preco-esgotado`,
  nothing of the conta enqueued (`slotEsgotado`);
- the tasks, 20 at a time: `{contaId, produtoId, origem, geracao: 0, baixar, tabelaNormalId,
tabelaPromocionalId}` — `reconcile` with `baixar: false`, or for the requested conta
  `atualizacao` with its `permitirBaixar` — NAMED by the RUN's window (`janelaPrecoLi` of the run's
  start) and scheduled at exactly their instants, each parsed strict before anything is sent. An
  answered already-exists is this run's own earlier enqueue (a retried slice re-meets its sends by
  name). Enqueued ⇒ `enfileirados`, out of the list, its memory row counted; a `ZodError` ⇒
  `recusadosFila`, its row dropped; the sweep-only valve closed ⇒ ONE WARNING, the rest
  `naoEnfileirados`; the queue refusing a send the way only a broken deploy does — the Cloud
  Tasks client's own class (`FirebaseFunctionsError`) that the producer neither named transient
  nor read as already-exists: `functions/not-found` (no queue in the region),
  `permission-denied`, `invalid-argument`, the SDK's own config refusal ⇒ the round finishes, its
  enqueued rows counted, ONE ERROR `fila-preco-recusada` with the class and the code only (never
  the SDK's message, which quotes the answer's body), the rest `naoEnfileirados` and out of the
  memory; a transient Cloud Tasks failure, or an Admin SDK app failure the producer did not name
  (`FirebaseAppError`: the SDK reports an access token its credential failed to refresh as
  `app/invalid-credential`) ⇒ the batch finishes, then the failure (below), class and code only;
- the list empty ⇒ ONE INFO `fila de preço da conta concluída` with the conta's counts.

### The price slot (`slot-preco`)

`reconcileEstoqueLojaIntegrada/slot-preco.proximoSlotMs`, a SECOND document beside the stock slot
(`atual`), so a price drain never moves the stock slot and the reverse. Its writer is the stock
slot's own (`../slotEstoqueLi.ts`, naming the document and the interval): tier 1, advance-only, its
read masked to the one field, `create` when absent, else `update` under that read's `updateTime`, a
9 or a 6 re-read and re-derived (at most three attempts, then `LiSlotEstoqueEmConflitoError`), a
write that landed and lost only its reply recognised. The interval is 8 s
(`INTERVALO_SLOT_PRECO_LOTE_LI_MS`: two pacer intervals, the deciding GET and the PUT at the
per-call budget, plus a 2 s margin, pinned against the pacer in `slotPrecoLi.test.ts`), one bulk
send run, so an event send normally waits behind at most one bulk run (event sends are never
slotted; Cloud Tasks orders no ready tasks, so behind a ready bulk backlog it can wait longer). Its
floor (three minutes ahead) and its 29-day limit are the stock slot's. Its only writer is this
phase; a slice's batch writes neither slot, and price never writes `atual.proximoSlotMs`. ⚠️ Never
delete it while sends are queued: it is the drain's only signal.

### The run's requested conta (`precoSolicitado`)

For THAT conta only: no transit deferral, no mass gate, no drain, no horizon; `atualizacao` tasks
with the request's `permitirBaixar`. The exact `on`, the canary, the conta's re-read and the
non-converging holds still apply, and its Parado rows are decided like any conta's (the gate never
trips for it, so `divergencia-em-massa` resolves — after an unfinished read only once it queued a
send, and never when it had something to send and queued none: section 14). Every other conta of the
run sends `reconcile` with `baixar: false`.

### Failures (root `CLAUDE.md` rule 6)

A failure a retry may change — Firestore's (gRPC), a transient Cloud Tasks one, an Admin SDK app
failure on an enqueue (`FirebaseAppError`, a token refresh among them; rethrown with its class and
code only), the slot's contention (`LiSlotEstoqueEmConflitoError`) — is checkpointed at the same
`seq` and rethrown before the queue's LAST attempt. On it, the conta's rest is counted
`naoEnfileirados` and `tentativasEsgotadas`, its rows leave the memory, ONE ERROR
`tentativas-esgotadas`, and the run goes on. A `TypeError`, `RangeError` or `ZodError` the phase
rethrows meets the slice's price failure rule: contained per conta (`armaFalhou`, ONE ERROR
`arma-preco-falhou` with `fase: 'fila-preco'`); its end still writes `ultimoReconcilePreco` and
decides no aviso. A broken deploy's refusal is the conta's, contained in its batch on EVERY attempt
(above): it never reaches the slice, which would otherwise rethrow it with no checkpoint and, on the
queue's last attempt, release the run before the stock end. A root's missing region
(`MissingRegionError`) is rethrown: the slice's own hand-off resolves the same region and fails the
same way. A price failure never releases the lease, and never moves a stock write, enqueue, aviso or
counter (`despachoReconcile.filaPreco.espelho.test.ts`, the queue phase's mirror, the deploy refusal
on the last attempt included).

### The commit's bytes

**One document.** After the store read's last check the root is at most 867 232 bytes plus what
the 32 768-byte reserve holds, the stored memory included (an `update` keeps it). A conta start
never grows the root by more than its new counter entries: the memory it writes is a subset of the
memory as read, each kept row byte-identical; `mantidos` empties; the list only shrinks; and each
sampled produto id belongs to a candidate row it removes. A batch never grows it: an enqueued row
frees `51 + |i| + |p| + |h|` bytes from the list and adds at most `48 + |i| + |h|` to the memory.
The 17 counter names are fixed in code, so the reserve still holds the synthetic worst case with
every queue counter at its largest, counted twice (`filaPrecoReconcile.bytes.test.ts`). The
per-document cut (`conterRaizPendente`) drops a rewritten memory before it drops the root write;
the queue phase never makes it fire.

**One commit.** A queue unit writes the conta's root, whose write carries `enviadosPreco` whenever
the memory is rewritten — up to the per-document bound. So every queue unit, start and batch, is
weighed by `cabeRaizNoLotePrecoLi` with `memoria` before it runs (section 14, "The commit's
bytes"): it ends the slice when the price bytes already pending plus that root at the
per-document bound would pass the 4 MiB share, and a unit with nothing else pending always runs —
progress, no livelock. At the defaults a commit holds at most four roots AT the per-document
bound; smaller list-bearing roots ride in larger numbers, the 4 MiB share holding either way.

A conta START also writes buckets: the `t` flags dirty each bucket holding a deferred row, written
whole. So the start decides its transit set BEFORE marking anything, measures the buckets those
flags will mark as they will be written (`transitoPorBaldePreco`; a bucket already pending counts
only what its new flags add, 3 bytes each), and adds them to the pending bytes in the same check
(`baldesDaUnidade`): two starts on a night many targets moved hand off instead of passing the share
together, where the checkpoint's bucket bound would drop the second conta's arm
(`lote-preco-excedido`). With nothing else pending the start still runs — the progress rule:
handing it off would meet the same lone start next slice. When its buckets and its root could pass
the share even then, it defers only the buckets that fit the room the slice binds
(`folgaDoTransitoNoLotePrecoLi`: the share less the pending bytes and the root at the
per-document bound), bucket by bucket in bucket order (`transitoQueCabePrecoLi`), and the other ids
in transit are not deferred that night (`emTransitoNaoAdiados`, above), so the checkpoint never
abandons the conta's arm for its own flags.

### Persistence (root `CLAUDE.md` rule 7)

| Document / field                                                                                                                                        | Writer, when                                      | Class                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sincPrecoLojaIntegrada/{conta}`: `execucaoPreco.candidatos` (shrinks), `.mantidos` (emptied), `.contadores`, `.amostras`; `enviadosPreco` when changed | the conta start and each batch                    | tier 1: an `update` under the slice's own read of the root, in the checkpoint's LAST batch with the run document's patch                                                                        |
| `…/snapshot/{'00'..'31'}`: `t: true` on a deferred entry                                                                                                | the conta start                                   | tier 1: the bucket whole, under the slice's own read (the upgrade's); may ride an earlier batch, and a retry re-derives the same flag                                                           |
| `reconcileEstoqueLojaIntegrada/atual`: `fasePreco: 'fila-preco'`, `idxConta`, `filaPrecoIniciada`, `drenagemPreco`, `tabelaMudouEmUs`                   | each slice's end patch                            | tier 1, the lease holder's batch                                                                                                                                                                |
| `reconcileEstoqueLojaIntegrada/slot-preco`: `proximoSlotMs`                                                                                             | each batch's reservation, OUTSIDE the slice batch | tier 1, advance-only, on its own masked read; `create` when absent; a 9 or a 6 re-read and re-derived (at most three); a lost reply recognised. Neither slot is ever written by a slice's batch |
| the avisos `lojaIntegradaPrecoParado` (two per conta)                                                                                                   | the price end                                     | tier 2: clocked by the run's start; resolves only an open row                                                                                                                                   |
| the `preco` send tasks                                                                                                                                  | each batch                                        | tier 0: named by the RUN's window, so a retry re-meets its own                                                                                                                                  |

No transaction, no new index, rule, TTL, env variable, function, queue, schedule or secret.

### Budget and cost

The queue units sit in a third table (`orcamentoPrecoReconcile.ts`), so the earlier two stay
pinned: `filaPrecoInicio` 20 s, nominal (Firestore only: the buckets, the contas read again, the
slot's read), and `filaPrecoLote` the stock queue batch's own 30 s row (one reservation and at most
100 enqueues). A slice holds about two batches, and the order-intake co-tenant of the reads queue
still waits at most ONE slice.

With `D` sends in a night, a conta `c` having at least one candidate:

| What                         | Firestore reads                                                                     | Writes                                                                      | Enqueues |
| ---------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------- |
| the run start, `dry-run`     | 0                                                                                   | — (the run counter rides the slice's patch)                                 | 0        |
| the run start, `on`          | 1 masked `slot-preco` read, plus one extra slice                                    | —                                                                           | 0        |
| a conta start                | 32 bucket reads for `c` (0 with no candidate); under `on` the contas once per slice | the root (shared with the slice's other units); ≤ 1 bucket per deferred row | 0        |
| a batch (`on`)               | 1 masked slot read (up to 4 under contention) and the contas once per slice         | 1 slot write (up to 3); the root once per slice                             | ≤ 100    |
| an idle night (no candidate) | 0 bucket reads; under `on` the one slot read                                        | 0 slot writes                                                               | 0        |
| the end's two Parado rows    | under `on` + live, per conta the queue phase decided: one aviso read each           | one per row that moves (raised, or an open one resolved)                    | 0        |

So a night adds about `Σ 32·K_c` reads (`K_c` = 1 for a conta with a candidate), `Σ_c ⌈D_c/100⌉`
slot reads and writes (one reservation per batch of a conta's own list, `D_c` its sends), plus the
run start's one slot read and, under `on`, the run's contas once per slice that runs a queue unit
and two aviso reads per decided conta (the Parado rows, read even to resolve: only an open row is
resolved), and enqueues `D` (`Σ_c D_c`). A nightly conta sends at most `max(50, ⌊avaliados/10⌋)` (the
gate) and all nightly sends of a night at most 12 h / 8 s = 5 400 (the horizon on the shared slot);
the requested conta is bounded by the 29-day limit only. Each send then costs one send run on the
price queue — its deciding GET and its PUT, spaced 8 s by the slot. The queue phase itself makes no
store call.

### The emulator lane

`reconcilePrecoFila.tasks.test.ts` drives whole runs IN PROCESS on the real emulators, the price
valve `on` with the canary `*` and the read switch `on` as PARAMETERS only, the store scripted, the
sends through the REAL price producer root behind a recording wrapper: a run enqueues three sends
that the Cloud Tasks emulator accepts, named by the run's window and scheduled 8 s apart, CREATES
`slot-preco` holding only `proximoSlotMs` (read twice: no 9 re-read), leaves `atual.proximoSlotMs`
absent and stores the memory with `n: 1`; a second run an hour later UPDATES the slot from its new
floor and stores `n: 2`; and a run two minutes after another, while its sends still hold the slot
ahead, logs one drain INFO, enqueues nothing, leaves the slot's `updateTime` as it was and leaves
an open Parado row as it was (the first run, with no drain, resolves one). It keeps the price arm's isolation rules (`vitest.tasks.config.ts`). It cannot prove
named-task dedup, that the queue honours `scheduleTime`, or a store call.

### Residuals

- A lost checkpoint re-reserves instants for what the stored list still holds: latency on the price
  slot, never load (the stock queue phase's residual); the sends already enqueued re-meet their
  names.
- A run abandoned mid-queue (the lease lost, a crash, a last-attempt release) leaves the OLD memory
  rows of the candidates it had not reached: the next run counts from them as if it had not existed.
- A drain or `dry-run` night restarts its candidates' counts (no send that night, so the runs are
  not consecutive), and so does a candidate the byte cap drops.
- ⚠️ A drained run is not only a night's. A same-day RE-RUN meets the nightly's own sends still
  ahead on `slot-preco` — the depósito re-run the release enqueues at once, a depósito-arm,
  tabela-arm or `retabela` run, an "Atualizar preços" run for every conta but its own — and drains (a
  re-pointed conta is exempt, section 17). The nightly DID send, and its sent
  candidates are candidates again (the store has not changed yet), yet the re-run holds none
  pending, so it drops their memory rows: the next nightly counts `n: 1` again although it is
  consecutive with the one that sent, and a key is never held as non-converging while such
  re-runs recur. That is the schema's contract read literally. An open point for the owner:
  keep a drained run's candidates' rows unchanged, as the held rows are kept — an amendment of
  the `enviadosPreco` contract's text in `sincPrecoLojaIntegrada.ts`, no schema change.
- A trashed linked child keeps its price row, so it can be a candidate: its send run skips on
  `removido`, and it is held `nao-converge` on the third consecutive `on` run (a Parado row) until
  its key changes. The counts are per RUN: a same-day `on` run that does not drain advances them,
  so that can be the second night.
- A conta re-pointed at other tabelas during the run sends nothing from this phase; the release
  asks ONE `retabela` run for it (section 17).
- A build from before this phase meeting a stored `fasePreco: 'fila-preco'` goes to the end through
  its generic `fila` branch (read from code, not exercised); the memory it finds stays readable.

## 17. Tabela re-points (PR 13-f4)

A priced conta's tabelas are fixed at the take (section 14) and the run prices with them to its
end. Since PR 13-f4 a re-point no longer waits for the next night: the conta trigger starts a run
for it, a run it lands during asks for ONE re-run at its release, and the queue phase's drain lets
the re-pointed conta through.

### The arm (`../../preco/gatilhoTabelaPrecoLi.ts`)

The conta trigger's third arm, bound by `functions/src/onIntegracaoLojaIntegradaChanged.ts` after
the freight doc and the depósito arm. Its pure filter (`mudouTabelaDaContaLi`) fires on an UPDATE
of a Loja Integrada conta (both sides), not inactive after it (`ativo` absent counts as active),
with a depósito and a normal tabela after it, whose FOLDED tabelas (`tabelasDobradasLi` over
`tabelasDaContaLi`, `../../preco/tabelasLi.ts`) differ from the before side's, none → N included.
It never fires on:

- a create (the nightly run bootstraps a new conta) or a delete;
- a spelling change (`documents/listaDePrecos/N` ≡ `listaDePrecos/N`), or a promotional tabela
  naming the normal one (`{ N, N }` ≡ `{ N, — }`, the same pricing);
- N → none, a malformed normal ref (it folds to none), another channel's conta or a retyped one;
- an inactive conta, a conta with no depósito after the write;
- a write that also moves the depósito: that write is the depósito arm's (section 10), whose full
  run carries price whenever the price valve is set and fixes the tabelas current at its take, so
  the two arms never both enqueue and no write is answered by two runs.

Then the PRICE valve ALONE — the stock valve plays no part, the run exists for price: `off`, or
the clear's forma unreadable (no take would carry price) ⇒ nothing, the producer never built; an
unrecognised value is registered as the depósito arm registers its own. Otherwise ONE named first
slice `estoque-reconcile-tabela-<µs of the AFTER side's update time>` on the reads queue, delay 0,
so an Eventarc redelivery or the trigger's own retry (`retry: true`) re-meets the same task (an
answered already-exists is success). Zero reads, no write, no read-switch check. The closed
sweep-only valve is ONE WARNING; every other failure is rethrown. Its lines carry the conta id and
the run id only — never a tabela, the depósito or the conta's name.

The fold moved, verbatim, from `contasPrecoReconcile.ts` (which re-exports it) to the pure
`tabelasLi.ts`, so the arm never reaches `core/contas.ts` and through it the credential store:
`estrutura.test.ts` walks the arm with the reconcile start's rules and bans both.

The run it starts meets the slice's decision (section 2): `ocupado` while a run holds the lease
(one INFO; a running chain that carries price catches the re-point, below), `adiar` in the same
minute window, otherwise a full run carrying price, and stock when its valve is set.

### During a run

The running chain catches a re-point itself, whatever refused the arm's run, while it carries
price:

- under exact `on` with no drain, the queue phase's conta re-read blocks the conta's candidates
  (`candidatosBloqueados`) and records `tabelaMudouEmUs` (section 16, step 5);
- at `dry-run` and `on` alike, the release check records it (below);
- after the release, ONE `estoque-reconcile-retabela-<µs>`.

Sends already queued under the old tabelas are dropped by the send run (`tabela-mudou`). Worst
case: the rest of the chain plus one full run. A chain released on its last attempt asks only for
what its counters hold, and one a crash leaves to its lease's expiry asks for nothing (the
depósito precedent, section 10).

### The release check (`contasPrecoReconcile.ts`)

In the FINAL slice, before the checkpoint, only while the run still carries price (`armasDoRunLi`)
and its depósito counter is still 0 after the depósito check (section 9). It reads:

- the conta listing ONCE per release: the depósito check's when that one ran (a run carrying
  stock), else its own;
- the price roots of the run's contas the final slice did not load, masked to `execucaoPreco` (one
  `getAll`; none on the common one-slice end);
- the suspects' conta documents by id, uncached (one `getAll`; none in the steady state).

A conta is a suspect when it is active, has a depósito and names a normal tabela, and either its
folded tabelas differ from the ones the run fixed at its take, or the run did not price it and it
was written since its creation (a conta created during the run and never written since is not one:
the arm never fires on a create, and the next night bootstraps it). The newest stamp found goes
into the release patch's `tabelaMudouEmUs` as a max, so the queue phase's own record is kept.

After the release lands, at most ONE re-run, by precedence:

- `depositoMudouEmUs` set ⇒ the `redeposito` run (section 9), unchanged;
- else `tabelaMudouEmUs` set on a run still carrying price ⇒ ONE
  `estoque-reconcile-retabela-<newest µs>` on the reads queue, delay 0 — named, so every re-ask
  collides;
- else nothing.

A second re-run would only meet the first one's lease. A run whose price arm was abandoned
(`precoAbandonado`) asks for no `retabela`: the fault that dropped the arm is already one ERROR,
and the next night covers the conta. The `revisao` repair (section 2) and both last-attempt paths
(section 11) apply the same precedence to the stored counters. Its lines: one INFO on the enqueue;
the closed sweep-only valve ONE WARNING; a transient Cloud Tasks failure ONE ERROR
`revisao-nao-enfileirada`, never a rethrow (the run is already released); anything else rethrown.

### The drain exemption (`filaPrecoReconcile.ts`)

Under exact `on`, a drain night (section 16, "The run start") holds back every conta but the
requested one, except a conta re-pointed since its PREVIOUS price end: that end exists (another
run's `ultimoReconcilePreco`) and fixed other folded tabelas than this run did
(`repontadaDesdeOFimAnteriorPrecoLi`, pure, folded pair against folded pair). It goes on to the
mass gate and the batches, its INFO line saying `drenagemDispensada: true`.

The drain exists so a same-day re-run does not repeat sends still queued on `slot-preco`; a
re-pointed conta's queued sends name its OLD tabelas, and the send run drops them, so its new sends
double nothing and queue behind the slot's reservation. That holds whatever the slot says, so a run
start that failed CLOSED (its slot read exhausted on the last attempt, read as a drain) exempts the
conta too; its batches then reserve on the slot by their own read, and a slot still unreadable there
ends the conta `tentativasEsgotadas` with nothing sent. `drenagemDispensada` is reported only on a
drain night: on a night with no drain the re-pointed conta goes on like any other. Without the
exemption a `tabela` or `retabela` run — which almost always follows a nightly, and so meets a drain
— would do nothing for the very conta it exists for. The same conta reads its non-convergence
memory as EMPTY, on any night (section 16, "The memory"): its rows count those dropped sends. A conta with NO previous end stays drained: its
first pricing is the nightly's — a conta given its FIRST tabela (none → N) included: the end runs
only for a priced conta, so it has none. A stored `tabelas: null` counts as re-pointed: the schema
tolerates it, and no writer stores it today. The mass gate, the canary, the horizon and the origin
stay: a broad re-point is stopped by the gate (its ERROR logged and its Parado rows decided even on
a drain night), and raises Parado under `on`, until the operator asks for that conta ("Atualizar
preços", `../../preco/README.md`, section 21); until then the gate trips again every nightly.

### `dry-run`

The arm fires (the price arm is active at `dry-run`). Its run reads the ERP and writes the
reconcile state, `ultimoReconcilePreco` with the NEW tabelas included, so the review lines reflect
them; it enqueues no send and never touches `slot-preco`. The queue phase's re-read does not run
off exact `on`, the release check does: a mid-run re-point still asks ONE `retabela`. There is no
drain off exact `on`, so the exemption is moot.

### Costs

- **Per conta write event (the arm):** 0 Firestore operations, 0 store calls, at most ONE Cloud
  Tasks create — only on a tabela-moving update of an active conta with a depósito, the price arm
  active; the producer is built only then. Every other channel's conta write stops at `tipo`.
- **Per fired arm:** one full run, a nightly's cost; the re-pointed conta's sends go behind the
  slot, 8 s each, under the gate.
- **Per release** (price carried, the depósito counter 0): `(stock carried ? 0 : 1)` query of the
  `L` listed contas, plus `R` masked roots (0 on a one-slice end) and `S` suspects (0 in the steady
  state); at most ONE enqueue. A nightly carrying both arms adds `R`; a price-only one adds the
  listing too.
- **Per burst of re-points:** at most two full runs — the arm's, plus one `retabela` when a later
  re-point lands after that run's take. Every further re-point inside a run folds into its single
  `retabela`.
- **The drain exemption:** its decision reads nothing (state already loaded). An exempt conta that
  passes the gate pays its normal queue phase: the per-slice conta re-read (one `getAll` over the
  run's contas, shared), its batches' slot reservations and enqueues — a nightly's cost for that
  conta. The old tabelas' tail already queued is dropped by the send run, one conta read past the
  cache each.

### Persistence (root `CLAUDE.md` rule 7)

- The arm's Cloud Tasks `estoque-reconcile-tabela-<µs>`: tier 0, named by the after side's commit
  time; a redelivery or a retry re-meets the name.
- `tabelaMudouEmUs` in the release patch's counters: tier 1, riding the run document's chained
  precondition in the slice's last batch; a max, so a repeat never lowers it.
- The `estoque-reconcile-retabela-<µs>` task: tier 0, named by the stamp; every re-ask collides.
- The drain exemption writes nothing new.

No transaction and no write to `integracao`, so the trigger cannot loop on its own output. No new
index, rule, TTL, env variable, function, queue, schedule or secret.

### Failures (root `CLAUDE.md` rule 6)

The release check is contained like the price arm: a `TypeError`, `RangeError` or `ZodError` is ONE
ERROR `arma-preco-falhou` and no NEW stamp recorded; a stamp the queue phase already stored still
asks its `retabela`. A failure a retry may change is rethrown with no checkpoint before the queue's
LAST attempt; on it, ONE ERROR `tentativas-esgotadas`, the same way. The release itself, its stock
counters and the depósito re-run never depend on the check. The enqueue's lines are in "The release
check" above; the alert lines are listed in `functions/DEPLOY.md`.

### The emulator lane

`../../preco/gatilhoTabelaPrecoLi.tasks.test.ts`: re-pointing its own conta's normal tabela (an
UPDATE after a create) fires the DEPLOYED conta trigger, whose arm enqueues the named run on the
reads queue, and the deployed queue runs it to its end. Asserted: the run named by that write's
commit time, `fase: fim` and the lease released, its contas exactly that conta, the price arm
carried and no re-run asked, and the conta's price end of that run with the new tabelas. No
dispatched negative: a wrongly fired run would meet the same-minute `adiar`, be retried and walk
the emulator after the file, so the negatives (a create, a spelling change, no depósito, the price
valve off) are pinned offline. It cannot prove named-task dedup, Eventarc redelivery or a store
call.

### Residuals

- An A→B→A within one run: under exact `on`, when the queue phase's re-read saw B, its stored
  stamp still asks ONE `retabela` (a max the release's empty check cannot lower). That run fixes A,
  as the previous end did, so it is not exempt: on a drain night it is drained and the conta's
  prices wait for the next nightly (load only, never a wrong price); on a night with no drain it
  sends what the first run blocked. When the queue phase never saw B (the whole bounce before its
  re-read or after it), or off exact `on`, nothing is asked and the next nightly covers the conta.
- An A→B→A across re-runs inside one slot horizon can double that conta's sends: the same
  targets, so load, never a wrong price.
- An exempting run that ends WITHOUT the conta's price end (a lease left to expire, a takeover, the
  price arm dropped) leaves `ultimoReconcilePreco` at the OLD tabelas, so the next same-day re-run
  is exempt again while the first run's new-tabela sends are still queued: those sends can be
  doubled (the same targets: load, never a wrong price). Its memory reads as empty again, so the
  repeat counts nothing and nothing is held early.
- A re-point restarts the conta's non-convergence counts (section 16, "The memory"): a store that
  keeps refusing a price is held at most two sends later, never earlier.
- An abandoned price arm asks for no `retabela`; the next nightly covers the conta.
- A broad re-point is stopped by the mass gate until the operator asks for that conta
  ("Atualizar preços"); until then the gate trips again every nightly.
- A chain that never carried price (the price valve or its forma set after its take: an arm is
  never added mid-run) runs no tabela check and asks no `retabela`; a re-point landing while it
  holds the lease waits for the next nightly.
- A lease left to expire asks for nothing.
