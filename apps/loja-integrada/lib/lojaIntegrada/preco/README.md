# Loja Integrada price sync (master plan step 13)

The price sync sends the price the ERP gives a LINKED store CHILD (a variation; the ERP produto
itself may be a child or a root with no parent) to that product in Loja Integrada — a store
simple product is skipped (`nao-suportado`): one `PUT /v1/produto_preco/{produto id}` per send run, through the write
engine (`../core/escrita.ts`), with the full price, the promotion (or the configured clear) and the
store's own custo and `sob_consulta` echoed back from the deciding read.

This file covers the whole price sync. Its code is complete since PR 13-g:

- the send run and its queue (PR 13-d, sections 4 to 6);
- the trigger on an ERP produto write (PR 13-e, section 7);
- the price arm of the nightly stock reconcile: its ERP side (PR 13-f1, section 17), its store read
  by id (PR 13-f2, section 18) and its queue phase (PR 13-f3, section 19);
- the tabela re-point (PR 13-f4, section 20);
- the operator's two routes, "Enviar preços" and "Atualizar preços" (PR 13-g, section 21).

Section 1 is the short version. The price function, the fold and the aviso tipos are
`@delfrance/schemas`' (PR 13-a); the wire and the body builder are the package's (PR 13-b); the
engine's two price kinds and the produto detail's restore projection are PR 13-c's.

It ships INERT. The price valve `LOJA_INTEGRADA_MODO_PRECO`, its canary list and the read switch
`LOJA_INTEGRADA_CHAMADAS` are unset today, so every produto write returns at the trigger's
zero-read gates and every run returns `desligado` with zero reads. No test can call the store: this
app's two vitest setups make a `fetch` to any non-local host throw, the suites that script the store
pass a `deps.fetch`, and in the emulator lane a dispatched send run stops at the read switch
(section 11). Every test value is INVENTED (`../testing/precoLi.ts`); no capture of the store's
prices is committed.

The rules an agent must not break before touching price code are the short list in
[`apps/loja-integrada/CLAUDE.md`](../../../CLAUDE.md), "Price sync (step 13)". Also:

- deploy, IAM, the runtime env block and the operator notes:
  [`functions/DEPLOY.md`](../../../functions/DEPLOY.md);
- the write engine's price kinds: the "Write engine" section of the same `CLAUDE.md`;
- the stock sync, whose send run this one mirrors step for step:
  [`../estoque/README.md`](../estoque/README.md);
- the step's plan text:
  [the master plan](../../../../../.master_plans/loja-integrada/loja-integrada-marketplace-integration.md),
  step 13.

## 1. At a glance

The ERP is the source of the price. A _conta_ is one connected store. A _tabela_ is an ERP price list
(`listaDePrecos`): a conta names a normal one and, optionally, a promotional one.

Two queues do the work. The PRICE queue `filaPrecoLojaIntegrada` runs ONE send run of ONE linked
child per task. The READS queue `filaLeituraLojaIntegrada` runs the reconcile, which compares every
linked child with the store and enqueues what differs. No task carries a price: each send run derives
it from the ERP when it runs.

**Who enqueues a price send** (one task on the price queue):

| origin        | who                                                                                                                                      | surface                | named by               | may lower a price                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ---------------------- | ---------------------------------- |
| `evento`      | the trigger `onPrecoLojaIntegrada`: a tabela price, the propagation flag or the parent moved (section 7)                                 | functions              | the enqueue's minute   | yes; a parent move, no             |
| `deriva`      | a send run whose read-back differs or could not be made (section 5); never a second one                                                  | functions              | the enqueue's minute   | as the send it follows             |
| `manual`      | the operator's "Enviar preços" (section 21), at most 30 children a request; the listing Enviar's step of an existing variation (step 11) | App Hosting; functions | the enqueue's minute   | only if the operator ticks the box |
| `reconcile`   | the reconcile's queue phase (section 19), one send every 8 s                                                                             | functions              | the run's start minute | never                              |
| `atualizacao` | the same phase, for the conta an "Atualizar preços" run names                                                                            | functions              | the run's start minute | only if the operator ticks the box |
| `publicacao`  | a publish (master plan step 11): no producer yet                                                                                         | —                      | the enqueue's minute   | yes                                |

The task name is a hash of the origin, the conta, the produto, "may lower" and that minute, so a
repeat inside the minute is the same task (section 6).

**Who starts a reconcile run** (its first slice, task `li-<run id>-0`, on the reads queue):

| run id                                         | who                                                           | surface     | needs (the functions valves, unless said) |
| ---------------------------------------------- | ------------------------------------------------------------- | ----------- | ----------------------------------------- |
| `estoque-reconcile-<AAAAMMDD>`                 | the nightly schedule, 04:23 São Paulo                         | functions   | the stock OR the price valve not `off`    |
| `estoque-reconcile-deposito-<µs>`              | the conta trigger: a conta's depósito moved                   | functions   | the stock OR the price valve not `off`    |
| `estoque-reconcile-tabela-<µs>`                | the conta trigger: a conta's price tabelas moved (section 20) | functions   | the price valve not `off`                 |
| `estoque-reconcile-redeposito-<µs>`            | the end of a run during which a depósito moved                | functions   | that run carried stock                    |
| `estoque-reconcile-retabela-<µs>`              | the end of a run during which a tabela moved, and no depósito | functions   | that run still carries price              |
| `estoque-reconcile-manual-<ms>`                | the stock "reconcile now" route                               | App Hosting | App Hosting's stock valve not `off`       |
| `estoque-reconcile-preco-<ms>-<b\|n>-<16 hex>` | the operator's "Atualizar preços" (section 21)                | App Hosting | App Hosting's price valve not `off`       |

A run covers every active conta with a depósito. It carries price when the functions price valve is
not `off` and `LOJA_INTEGRADA_PRECO_PROMO_LIMPO` is unset or holds a known value. That setting is the
clear's forma: how a removed promotion is sent (section 3). The run's price phases are the ERP walk
and the parents (section 17), the store read by id (section 18), the queue phase (section 19) and the
end.

**One send run** (`processarPreco.ts`, section 5):

```text
 payload → valve → clear forma → conta + tabelas → produto + links → parent
 → target (precoAlvoLi) → duplicate probe → target decision → write context
 → deciding GET /v1/produto/{id}/ → plan (planoPrecoLi.ts)
 → ONE PUT /v1/produto_preco/{id} → read-back (not for a bulk origin) → ≤ 1 deriva
```

**The valves** (section 10). `LOJA_INTEGRADA_MODO_PRECO`, one copy per surface:

- `off` (unset, as today): the price side does nothing, and both operator routes answer 503;
- `dry-run`: price events still enqueue their sends, each send run and each reconcile run decides and
  logs, and nothing is sent; the reconcile enqueues no send;
- `on`: only the targets in the canary list `LOJA_INTEGRADA_CANARIO_PRECO` are written, and only they
  are enqueued by the reconcile (exactly `*` = all).

The read switch `LOJA_INTEGRADA_CHAMADAS` is apart: unless it is exactly `on` there is no store call
in any mode. A send run then stops at its write context, and a reconcile run does its ERP side only.

**Three rules that surprise people:**

- **A price or a promotion set by hand in the store's panel does not last.** The produto's next price
  event replaces it, and so may the `on` nightly (section 16, the first residual).
- **The nightly never lowers a price.** It lists what it would have to lower in the aviso
  `lojaIntegradaPrecoNaoBaixado`. A lowering goes out with the price event itself, or with one of the
  two operator actions with "Permitir baixar preços" ticked.
- **A bad or repeated tabela changes what is sent.** An unreadable entry of either tabela HOLDS the
  child: nothing is sent, and the store keeps its price (section 4). A promotional tabela that is the
  normal one counts as none, so every send clears the store's promotion (section 3).

## 2. Files

| file                                             | what                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `processarPreco.ts`                              | ONE send run, in the stock run's order and shape; the outcomes the queue's line reads                   |
| `planoPrecoLi.ts`                                | pure: the write kind by origin, the guard on the deciding read, the no-lower and reflected decision     |
| `leituraPrecoErp.ts`                             | the ERP reads: the masked produto and parent, and the stock flow's link listing and duplicate probe     |
| `tabelasLi.ts`                                   | pure: the tabela refs folded to bare ids, the bulk send's check, the run's folded pair (PR 13-f4)       |
| `configPrecoLi.ts`                               | the clear's forma, read from the environment the entry point passes                                     |
| `avisosPreco.ts`                                 | the run's ONE aviso tipo, `lojaIntegradaPrecoRecusado`                                                  |
| `agendadorPreco.ts`                              | the price-queue PRODUCER (pure; the transport handed in): window, name, schedule, strict payload        |
| `slotPrecoLi.ts`                                 | the bulk price sends' slot `slot-preco` (8 s apart): the stock slot's writer, and the drain's read      |
| `relevanciaPrecoLi.ts`                           | pure: the trigger's relevance from the payload alone, each tabela key through the shared fold           |
| `mapaTabelasLi.ts`                               | the trigger's cached conta map (active contas naming a normal tabela) and the payload's anchor          |
| `gatilhoPreco.ts`                                | the trigger's work: the gates, the parent read, the family query, the enqueues (section 7)              |
| `gatilhoTabelaPrecoLi.ts`                        | the conta trigger's tabela arm: its pure filter, the price valve, ONE named run (section 20)            |
| `envioManualPrecoLi.ts`                          | the operator's push: the price adapter of the shared engine `../produtos/envioManualLi.ts` (section 21) |
| `contaDoPrecoLi.ts`                              | the two routes' conta gate: one uncached read, the normal tabela, the depósito when asked               |
| `atualizacaoPrecoLi.ts`                          | "Atualizar preços": the lease, the drain, ONE named run carrying its request (section 21)               |
| `avisosDoPedidoPrecoLi.ts`                       | a leaf: which avisos such a request answers, and what an open one is                                    |
| `processarPreco.tasks.test.ts`                   | the send run's emulator round trip (section 11)                                                         |
| `gatilhoPreco.tasks.test.ts`                     | the trigger's work against the emulators (section 11)                                                   |
| `gatilhoTabelaPrecoLi.tasks.test.ts`             | the tabela arm DISPATCHED end to end against the emulators (section 11)                                 |
| `../../../functions/src/filaPreco.ts`            | the queue: `tipo` dispatch, the dispatch-start stamp, one line per dispatch                             |
| `../../../functions/src/agendadorPreco.ts`       | the producer's composition root (the region and the sweep-only valve through the reads root)            |
| `../../../functions/src/depsEscrita.ts`          | `depsDePrecoLi`: the run's deps, bound beside the writes and stock queues'                              |
| `../../../functions/src/onPrecoLojaIntegrada.ts` | the trigger: `onDocumentWritten` on `produtos/{produtoId}`, its deps bound per event                    |

## 3. The data

- **The task** (`packages/schemas/src/tarefaPrecoLojaIntegrada.ts`): a STRICT ids-only payload —
  `contaId`, `produtoId`, `origem`, `janela`, `geracao` (1 exactly for a `deriva`), `baixar` (may
  this run lower what the buyer pays), and the tabela ids exactly on a bulk origin (`reconcile`,
  `atualizacao`). A price, a custo or any other key is refused (`payload-invalido`, zero reads). So
  a new payload field ships to the consumer (the functions codebase) before any producer sends it.
- **The conta's tabelas** (`tabelasLi.ts`): `tabelaNormalOuterRef` and `tabelaPromocionalOuterRef`,
  each stored canonical (`documents/listaDePrecos/<id>`) or bare (`listaDePrecos/<id>`), fold to the
  same bare id; anything else names no tabela. A conta with no normal tabela is skipped
  (`sem-tabela`). **A promotional tabela that IS the normal one counts as no promotional tabela**:
  every send of that conta clears the store's promotion. The send run hands the pair as stored to
  `precoAlvoLi`, which decides exactly that. The bulk check (on both sides), the nightly run, its
  release check and the tabela arm fold such a promotional tabela to `null`: the same pricing.
- **The clear's forma** (`configPrecoLi.ts`, `LOJA_INTEGRADA_PRECO_PROMO_LIMPO`): how a CLEARED
  promotion goes on the wire — `nulo` (JSON `null`, the default for unset or blank), `zero` (0) or
  `igual-cheio` (the full price, a window-only fallback). Spelled exactly; anything else refuses
  every run that passed the valve, `dry-run` or `on` (`forma-invalida`, one ERROR line, zero
  reads). With the valve off the run returns before reading it, so a misspelling says nothing
  until the valve moves: check the value before flipping the valve.

## 4. The target and the plan

- **The target** is `precoAlvoLi` (`@delfrance/schemas`): the child's own normal-tabela price, or
  its parent's when the parent propagates (the child rule), the promotion likewise, both in integer
  centavos. A produto it cannot price is HELD (`retido`: `sem-preco`, `ilegivel`, `pai-ausente`):
  the store keeps its own price. The ERP reads are masked to exactly what it reads (`paiId`,
  `precos`, `propagatePriceToChildren`) — no custo, no kit fields.
- **An unreadable entry of EITHER tabela holds the whole child.** An entry that is not an object, or
  whose `valor` is not a finite number or is negative, is `ilegivel`, and nothing is sent. It is
  never read as "no promotion": that would clear one the operator meant to keep. An ABSENT
  promotional entry, or one that rounds to 0, IS "no promotion", and the send clears it. The owner
  may still change this rule and the one on equal tabelas (section 3): the master plan's section
  2.1.
- **The kind by origin** (`tipoEscritaDaOrigemPrecoLi`): `evento`, `manual`, `publicacao` and
  `deriva` write `preco-produto`, read back by their own GET; `reconcile` and `atualizacao` write
  `preco-produto-lote`, with no read-back call (the engine's `eco` line is the only same-run
  evidence; the next nightly by-id read is their read-back, section 18).
- **The guard on the deciding read**, first hit wins: the detail's `id` is not the product asked
  (`linha-divergente`, one ERROR); not a variation (`nao-e-variacao`); `removido` or `bloqueado`
  true (dropped) or not a boolean (`guarda-ilegivel`, fail closed); `preco_sob_consulta` not a
  boolean (`sob-consulta-ilegivel` — the engine would refuse the write as a `TypeError`). `ativo`
  is NOT read: an inactive child is priced.
- **The decision**, in integer centavos against the deciding read: an unreadable current price ⇒
  `atual-ilegivel` (skipped, whatever `baixar`); the store already shows the target ⇒ `refletido`
  (custo and `sob_consulta` never compared); with `baixar` false, a lower full price, a lower
  positive promotion or a lower EFFECTIVE price (min of the full price and a positive promotion —
  so a new promotion where the store shows none) ⇒ `nao-baixado`, with the leaves that went down; a
  clear always passes. Otherwise the builder inputs: the target, the forma, and the deciding read's
  OWN `preco_custo` and `sob_consulta`, echoed. Both verdicts are the shared `precoRefletidoLi` and
  `decidirBaixaPrecoLi`: no price code in this app does money arithmetic of its own.
- **The custo is never the ERP's.** The store's own custo is echoed: `null` ⇒ the key is omitted
  (the common case); one the package's builder cannot echo (a negative number, or decimal text) ⇒ omitted, still sent,
  with ONE WARNING `custo-omitido`; one the restore line cannot carry verbatim (non-decimal text, a
  boolean, an object) ⇒ the engine answers `sem-restauracao`, no PUT, ONE ERROR naming the produto —
  that produto's price is blocked until its store custo changes.
- **A publish (master plan step 11, not built) binds `precoAlvoLi` and `planoPrecoLi`**, never a
  copy. It never leaves a child ACTIVE in the store before that child's price has landed and been
  read back: it prices the child inside the publish, or creates it inactive and activates it after
  the read-back. Otherwise the store shows a product with no price while the price queue is busy. A
  `publicacao` task only re-prices a child that already has its price. The whole contract is in the
  master plan, step 11.

## 5. The send run (`processarPreco.ts`)

Every skip before the write context costs zero credential reads and zero store calls. A run makes
at most ONE PUT, and a successful one writes nothing to Firestore unless it resolves an open refusal
aviso (below).

| #   | step                                                                      | stops with                                                                                                     |
| --- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | the payload, strict                                                       | `payload-invalido`                                                                                             |
| 2   | the valve (`iniciarEscritaLi`, the `preco` flow)                          | `desligado`                                                                                                    |
| 3   | the clear's forma                                                         | `forma-invalida` (ERROR `forma-promo-invalida`)                                                                |
| 4   | the conta (cached; a stale bulk send re-reads it; a manual push uncached) | `conta-inexistente`, `conta-inativa`, `sem-tabela` (WARNING), `tabela-mudou` (WARNING)                         |
| 5   | the produto and its own links, together                                   | `produto-inexistente`                                                                                          |
| 6   | the links alone (`vinculoDaContaLi`)                                      | `sem-vinculo`, `pai`, `nao-suportado`, `vinculo-ambiguo`                                                       |
| 7   | only now the parent, for a valid parent id                                | —                                                                                                              |
| 8   | the target (`precoAlvoLi`)                                                | `retido` (WARNING with the reason)                                                                             |
| 9   | the duplicate-link probe                                                  | `vinculo-duplicado` (WARNING)                                                                                  |
| 10  | the target `<conta>:<store id>` and its decision                          | `alvo-invalido` (ERROR)                                                                                        |
| 11  | the write context (the read switch first, then the conta, the credential) | its refusals drop (`chamadas-desligadas`, `credencial-ausente`, …)                                             |
| 12  | the deciding GET of the produto detail                                    | `ausente` on a 404 (WARNING)                                                                                   |
| 13  | the plan                                                                  | the guard's outcomes, `atual-ilegivel`, `refletido` (resolves the refusal row), `nao-baixado`                  |
| 14  | the ONE write, by origin                                                  | `nao-enviado` (dry-run, canary), `sem-restauracao` (ERROR), the error table                                    |
| 15  | a landed lote resolves; a landed `preco-produto` is read back             | `escrito-lote`; `escrito` with its follow-up (`nenhum`, `enfileirado`, `tarefas-desligadas`, `sem-seguimento`) |

**The read-back and the ONE follow-up.** A read-back is VERIFIED only when it read the detail and
that detail names the product asked. Verified and as written ⇒ the refusal row resolves
(`nenhum`). A drift — or a read-back that could not be made, or names another product (fail open:
a reflected follow-up costs one read, a missed drift a wrong price) — on generation 0 enqueues ONE
`deriva` (generation 1, `baixar` inherited, the window read after the read-back); the sweep-only
valve closed ⇒ one WARNING, the write stands. On generation 1 it never enqueues another (one ERROR
`deriva-sem-seguimento`), and under `on`, only when the read-back was VERIFIED, raises the aviso
`nao-refletido` — without resolving the row first, because the aviso clock drops a raise behind a
same-run resolve. So no loop is possible.

**The refusal aviso** (`lojaIntegradaPrecoRecusado`, one row per produto, `atencao`) is raised and
resolved only when the target decision is `on`. It is RESOLVED exactly by `refletido`,
`escrito/nenhum` and `escrito-lote` — read first, written only when open — and never by a skip, a
refused lowering, a drift or a dry-run.

## 6. The queue and the task names

- **`filaPrecoLojaIntegrada`** (`functions/src/filaPreco.ts`) is the fourth task queue of the
  functions codebase, with options IDENTICAL to the stock queue's (`functions/src/index.test.ts`
  pins the equality): one dispatch at a time, one instance serving one request, 3 attempts with a
  flat 300 s backoff, a 300 s timeout. A queue of its own: a whole-catalogue reprice would hold the
  status write-back for about a day on the writes queue, and every stock send on the stock queue.
- It dispatches on the RAW `tipo`: `preco` runs one send run, anything else is dropped
  (`tipo-desconhecido`) with one line. Its ONE line per dispatch carries the raw ids one by one,
  `baixar`, the attempt, the outcome's kind and its detail; a run that throws writes no line.
- ⚠️ **The export name IS the queue name** (`FILA_PRECO_LI`, asserted at module load): renaming it
  creates a NEW queue and strands the old one's tasks.
- **Names are the dedup** (`agendadorPreco.ts`): `preco-` + sha256 of
  `preco:<origem>:<conta>:<produto>:<b|n>:<janela>`, the window ⌊now / 60 s⌋ of a clock read right
  before the enqueue — the stock producer's window and schedule, by import. A task that may not
  lower a price never swallows one that may (the `b|n` bit); a follow-up never collides with the
  event that caused it. The bulk producer — the nightly's queue phase (section 19) — names by its
  RUN's window and passes a not-before bound, its `slot-preco` instant. An answered already-exists
  is success.
- **The tabela re-point starts RUNS, not price tasks** (PR 13-f4, section 20): the conta trigger's
  tabela arm enqueues `estoque-reconcile-tabela-<µs of the write>` and a release that saw a
  re-point `estoque-reconcile-retabela-<µs>`, each a full reconcile run's first slice on the READS
  queue (task `li-<execucaoId>-0`); their price sends come from that run's queue phase. "Atualizar
  preços" starts a run the same way, `estoque-reconcile-preco-…` (section 21).

## 7. The trigger (PR 13-e, `gatilhoPreco.ts`)

`onPrecoLojaIntegrada` (`functions/src/onPrecoLojaIntegrada.ts`) is an `onDocumentWritten` on
`produtos/{produtoId}`, database `default` (inlined at build time: an `onDocument*` bound to
`(default)` deploys fine and NEVER fires), `retry: true`, no secrets, no `region:`, and no
`maxInstances` of its own (the codebase's 10). It shares the path with `apps/functions`' produto
triggers and Mercado Livre's category trigger, in other codebases; they are independent. It fires
on EVERY ERP produto write of every channel, so its gates run from the cheapest up:

1. **Relevance, from the payload alone** (`relevanciaPrecoLi.ts`): zero reads, no line. It reads
   the produto's own `precos`, `propagatePriceToChildren` and `paiId` — the send run's mask — and
   nothing else. A create, a delete, and an update that moves no tabela reading, no folded
   propagation flag and no parent stop here: the anchor's array writes, a new counting link, the
   custo, the name, the photos, `publicado`, a kit rollup, a mirror field. Each tabela key is read
   through the shared `leituraTabelaPrecoLi` and compared in integer centavos, so float residue
   (10 → 10.004) and a key that can name no tabela stop here too; 49.99 → 50, and an unreadable
   value against a readable one (fail-open), go on. The custo is not a signal (the ERP custo is
   never sent), and neither is a new counting link: an "only link" import must not become an
   unreviewed mass price change.
2. **The valve** `LOJA_INTEGRADA_MODO_PRECO`: `off` (unset, blank, a typo) ⇒ zero reads; an
   UNRECOGNISED value logs ONE WARNING per instance (latched); `dry-run` and `on` go on alike. The
   trigger reads no canary list and no read switch.
3. **The anchor**: the contas the produto's `integracoesComProduto` lists, before ∪ after, from the
   payload, matched exactly. None ⇒ return, still zero reads.
4. **The conta map** (`mapaTabelasLi.ts`, below): the anchor ∩ the cached map of ACTIVE contas that
   name a normal tabela. No conta concerned ⇒ return: a conta with no normal tabela, or an inactive
   one, is inert.
5. **A child** (a parent on either side):
   - the parent moved ⇒ ONE task per concerned conta, `baixar: false`, zero reads. It wins over a
     price that moved in the same write;
   - otherwise only the contas one of whose OWN tabelas moved go on (the normal one, and the
     promotional one when it is not the normal one again), and for them ONE masked read of the
     parent (its flag and its anchor), shared by every conta. The parent propagates AND its anchor
     names the conta ⇒ NO task: under propagation the child's own map never prices it, and the
     parent's own event owns the family — this is what removes the duplicates the ERP's propagation
     echo would cause. It propagates but its anchor lacks the conta, or it does not propagate, or it
     is missing ⇒ ONE task, `baixar: true`. A parent id that names no document costs no read and
     counts as missing; a ref is never built from a raw `paiId`.
6. **A root** (no parent on either side: absent, `''`, or itself), per concerned conta: it affects
   its children when (the flag is on after AND one of the conta's tabelas moved) OR the flag
   flipped, and itself when one of the conta's tabelas moved. If either, ONE family query (below).
   Children found and affected ⇒ ONE task each; none found and the root affected ⇒ the root's own
   task; children found and only the root's own price moved (a parent that does not propagate) ⇒
   nothing. Every one `baixar: true`.

**The family query** (`lerFilhosDaRaizPrecoLi`): `produtos where paiId == <root> and
integracoesComProduto array-contains <conta>`, projected to `paiId`, `limit` 51, built from the
manual stock push's own index constant (`CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI`) on the declared
COLLECTION index `produtos (paiId, integracoesComProduto, __name__)` — no new index. The per-conta
queries run concurrently. A 51st child ⇒ ONE WARNING `familia-excede-limite` and only the first 50,
in document-id order (the store's variation cap); the nightly covers the rest under the price valve
exactly `on` (section 19), except a price it would have to lower. A root's own document never counts
as its child (a self-parent matches its own query), and a `''` root is queried by its id, never read
at `produtos/''`.

**`baixar`** is `true` exactly when an ERP PRICE decision moved the target (a concerned tabela, or
the flag, which switches which map prices the family), `false` for a structural parent move.

**The enqueues come after EVERY read**, through the price producer (`agendadorPreco.ts`): origin
`evento`, generation 0, ids only (a non-bulk origin carries no tabela id), deduplicated and sorted,
at most 8 at a time, each named by the minute window of a clock read right before ITS enqueue —
never the event's time, never a value read before the reads. Rejections: an answered already-exists
is success; the closed sweep-only valve is ONE WARNING and the event's remaining enqueues are
skipped; a payload the strict schema refuses is ONE WARNING with field names, and only that task is
skipped; a transient Cloud Tasks failure, or anything else, is rethrown once its round settled, for
Eventarc's retry (a retry inside the window re-meets its names; one in a later window is one more
run, never a loss). A conta-map load, a parent read or a family query that throws is rethrown too,
with nothing enqueued.

**One INFO line** (`[loja-integrada/preco] gatilho decidido`, ids and counts) for each event that
read a parent, ran a family query or enqueued — so the echoes that read the parent and enqueued
nothing can be counted; none for an event that stopped at the relevance gate, the valve, the anchor
or the map. The run's own lines share the `[loja-integrada/preco]` prefix.

**It never** writes to Firestore (so it cannot trigger itself or anything else, and root rule 7
holds at tier 0: the names are deterministic by window, and every send run re-reads), calls Loja
Integrada or builds a client, reads the produto document, the credential, the canary or the switch,
or logs a price, a tabela id or an environment value.

**The conta map** (`mapaTabelasLi.ts`) caches `listarContasLojaIntegrada` — ONE query on the
declared `integracao (tipo, nome)` index — through a module-scope `createReadCache`, TTL
`READ_CACHE_TTL.config` (15 min) per warm instance; an EMPTY map is cached too (a project with no
conta pays one query per TTL, not one per produto write). It keeps a conta exactly when it is ACTIVE
and names a normal tabela (`core/contas.ts` folds both stored ref forms to bare ids on the same row,
at no extra read; the promotional one is kept as stored). Unlike the depósito map, inactive contas
are DROPPED: a reactivation is seen within the TTL per instance, and the events in between wait for
the produto's next event or the nightly (which never lowers). A conta created or re-pointed to another tabela is seen
within the TTL too; the re-point's immediate full run is the tabela arm's (PR 13-f4, section 20).
Its answer decides only whether to ENQUEUE: the run reads the conta again itself.

⚠️ **The anchor is load-bearing for price.** The trigger pre-filters on `integracoesComProduto`, so
a counting link whose conta is missing from that array makes it skip that produto's price events
silently — the window's anchor census (`functions/DEPLOY.md`, Prerequisites) runs before the price
valve reaches `on`. The other direction is cheap: a conta listed with no counting link costs one
send run that skips (`sem-vinculo`).

## 8. Costs (Firestore operations / credential reads / store calls)

### One send run

Pinned in `processarPreco.test.ts`, child (a produto with a parent) and root (no parent: one ERP
read less after the links). Writes and enqueues are 0 unless stated.

| outcome                                                                                                                                              | child                | root                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------- |
| `payload-invalido`, `desligado`, `forma-invalida`                                                                                                    | 0/0/0                | 0/0/0                |
| `conta-inexistente`, `conta-inativa`, `sem-tabela`                                                                                                   | 1/0/0                | 1/0/0                |
| `tabela-mudou` (the eviction and one re-read)                                                                                                        | 2/0/0                | 2/0/0                |
| `produto-inexistente` and the link skips                                                                                                             | 3/0/0                | 3/0/0                |
| `retido` `pai-ausente` for a parent id that names no document (no parent read)                                                                       | 3/0/0                | —                    |
| `retido` after the parent read                                                                                                                       | 4/0/0                | 3/0/0                |
| `vinculo-duplicado` (the two probe queries)                                                                                                          | 6/0/0                | 5/0/0                |
| `chamadas-desligadas`                                                                                                                                | 6/0/0                | 5/0/0                |
| the other context refusals                                                                                                                           | 6/1/0                | 5/1/0                |
| dry-run, outside the canary, no canary                                                                                                               | 6/2/1                | 5/2/1                |
| after the GET, nothing sent (`ausente`, the guard, `atual-ilegivel`, `nao-baixado`, `leitura-ilegivel`, `sem-restauracao`, `refletido` outside `on`) | 6/2/1                | 5/2/1                |
| `refletido` under `on` (+ the refusal row's read)                                                                                                    | 7/2/1                | 6/2/1                |
| an event-origin PUT read back as written (`escrito/nenhum`)                                                                                          | 7/4/3                | 6/4/3                |
| an event-origin PUT, generation-0 drift                                                                                                              | 6/4/3, 1 enqueue     | 5/4/3, 1 enqueue     |
| an event-origin PUT, generation-1 verified drift under `on`                                                                                          | 6/4/3, 1 aviso write | 5/4/3, 1 aviso write |
| a bulk PUT (`escrito-lote`, + the refusal row's read)                                                                                                | 7/3/2                | 6/3/2                |
| a PUT refused on the LAST attempt (`recusado`)                                                                                                       | 6/3/2, 1 aviso write | 5/3/2, 1 aviso write |

An OPEN refusal row adds one write on a resolving outcome. The worst run is
`PIOR_EXECUCAO_PRECO_LI_MS` = 68 s (the deciding GET 4 s + 20 s, the PUT 20 s, the read-back 4 s +
20 s), measured by the run's timed grid; the PUT starts at most 24 s after the dispatch began.

### The trigger, per event

Pinned row by row in `gatilhoPreco.test.ts`. Every event is one invocation, and every row makes
ZERO credential reads, ZERO store calls and ZERO Firestore writes. "Map" is the cached conta
enumeration: zero queries on a warm instance, ONE `integracao (tipo, nome)` query per 15 min per
instance otherwise (at most 10 instances). `k` = the concerned contas; `k'` = those one of whose own
tabelas moved; `m_c` = the root's children whose anchor names conta `c`.

| event                                                                                                                                                                                         | map | parent reads       | family queries (documents)                   | tasks (`baixar`)                                         | lines                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------ | -------------------------------------------- | -------------------------------------------------------- | ----------------------------------- |
| a create or a delete                                                                                                                                                                          | 0   | 0                  | 0                                            | 0                                                        | none                                |
| an update moving no tabela reading, flag or parent (an anchor write, a new counting link, the custo, the name, photos, `publicado`, a kit rollup, a mirror field, float residue, a ghost key) | 0   | 0                  | 0                                            | 0                                                        | none                                |
| relevant, the valve off (unset, blank, a typo)                                                                                                                                                | 0   | 0                  | 0                                            | 0                                                        | one WARNING per instance for a typo |
| relevant, the anchor empty on both sides                                                                                                                                                      | 0   | 0                  | 0                                            | 0                                                        | none                                |
| relevant, the anchor names no active conta with a normal tabela                                                                                                                               | map | 0                  | 0                                            | 0                                                        | none                                |
| concerned contas, but only another tabela (or a child's own flag) moved                                                                                                                       | map | 0                  | 0                                            | 0                                                        | none                                |
| a child, its parent moved                                                                                                                                                                     | map | 0                  | 0                                            | `k` (`false`)                                            | one INFO                            |
| a child's price move, the parent propagating and anchored to every conta in `k'`                                                                                                              | map | 1                  | 0                                            | 0                                                        | one INFO                            |
| … the parent propagating, its anchor lacking `j` of them                                                                                                                                      | map | 1                  | 0                                            | `j` (`true`)                                             | one INFO                            |
| … the parent not propagating                                                                                                                                                                  | map | 1                  | 0                                            | `k'` (`true`)                                            | one INFO                            |
| … the parent missing                                                                                                                                                                          | map | 1 (not found)      | 0                                            | `k'` (`true`)                                            | one INFO                            |
| … a parent id that names no document                                                                                                                                                          | map | 0                  | 0                                            | `k'` (`true`)                                            | one INFO                            |
| a root, flag on, its own concerned tabela moved, anchored children                                                                                                                            | map | 0                  | 1 per such conta (min(`m_c`, 51), projected) | Σ min(`m_c`, 50) (`true`)                                | one INFO                            |
| a root with no anchored child, its own concerned tabela moved                                                                                                                                 | map | 0                  | 1 per such conta (0)                         | 1 per such conta (`true`)                                | one INFO                            |
| a root, flag off, its own tabela moved, anchored children                                                                                                                                     | map | 0                  | 1 per such conta (min(`m_c`, 51))            | 0                                                        | one INFO                            |
| a root, the flag flipped                                                                                                                                                                      | map | 0                  | 1 per concerned conta                        | `m_c` per conta (`true`), or 0 with none and no own move | one INFO                            |
| a root with a 51st anchored child                                                                                                                                                             | map | 0                  | 1 (51)                                       | 50 (`true`)                                              | one WARNING + one INFO              |
| a propagating root's price edit with `m` anchored children: the root's event and its `m` echo events                                                                                          | map | `m` (one per echo) | 1 per conta                                  | `m` per conta, about 0 duplicates                        | 1 + `m` INFO                        |

The index entries one family query scans on `produtos (paiId, integracoesComProduto, __name__)` are
about the family's entries for that conta plus one; the planner may pick another index and apply
the array as a residual filter (then up to the family's size): the staging `explain` (section 14)
records which. Each task the trigger enqueues then costs one send run (the table above): while the
read switch is off it stops at its write context (a child: 6/0/0); at `dry-run` with the switch on
it makes one deciding GET (6/2/1) and sends nothing.

### The nightly's by-id store read (PR 13-f2)

| Per priced conta and night                               | Firestore reads                                                                   | Writes                        | Store calls                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| the read switch `on`, `A` askable entries                | one credential read per call and per slice, the buckets read-only (≤ 32 per call) | one root write per slice      | `⌈A/100⌉` + the halvings and transient retries (section 18) |
| the read switch off (every environment until the window) | the shared root load only                                                         | one root write (the counters) | 0                                                           |
| no reader bound                                          | 0                                                                                 | 0                             | 0                                                           |

The store read enqueues nothing in any mode. The detail is section 18 and
`../estoque/reconcile/README.md`, section 15.

### The nightly's queue phase (PR 13-f3)

| Per night                                    | Firestore reads                                                            | Writes                                                    | Enqueues |
| -------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- | -------- |
| `dry-run`, per priced conta with a candidate | its 32 buckets once (none for a conta with no candidate)                   | the root (shared); ≤ 1 bucket write per deferred row      | 0        |
| `on`, the run start                          | ONE masked `slot-preco` read, and one extra slice                          | —                                                         | 0        |
| `on`, per batch of at most 100 sends         | ONE masked slot read (up to 4 under contention); the contas once per slice | ONE `slot-preco` write (up to 3); the root once per slice | ≤ 100    |
| `on`, an idle night (no candidate)           | the one slot read                                                          | 0                                                         | 0        |
| `on` + live, per conta the phase decided     | the end's two Parado aviso reads (even to resolve)                         | one per Parado row that moves                             | 0        |

Each send then costs one bulk send run (the `escrito-lote` row above, or a skip). The queue phase
itself makes no store call.
The detail is section 19 and `../estoque/reconcile/README.md`, section 16.

### The tabela arm, per event (PR 13-f4)

ZERO Firestore operations, credential reads and store calls; at most ONE Cloud Tasks create on the
READS queue, only for an update re-pointing an active conta with a depósito at other folded tabelas
with the price valve not `off` (the producer is built only then). The run it starts costs one full
reconcile run, a nightly's. A release still carrying price adds at most the listing (a price-only
run), the masked roots the final slice did not load, the suspects by id and ONE `retabela` enqueue.
The detail is section 20 and `../estoque/reconcile/README.md`, section 17.

## 9. Failures and the last attempt

The stock run's table, mirrored function by function (the stock module stays untouched):

| failure                                                                                                          | outcome                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 429, 5xx, network, the write deadline, the credential pin, our `LiConfigError`, gRPC, the builder's `RangeError` | THROWN: the retry re-derives everything from a fresh read (the PUT is absolute)                |
| the PUT refused with another 3xx/4xx                                                                             | rethrown until the queue's LAST attempt, then `recusado`, one ERROR and, under `on`, the aviso |
| 401/403 on a deciding read                                                                                       | the conta PARKS and the run drops (a 401 for an older token rethrows)                          |
| 401/403 on the PUT                                                                                               | the next deciding read on the same credential decides: refused ⇒ park; reads ⇒ the row above   |
| the deciding read off its schema (`formato`)                                                                     | `leitura-ilegivel`, one ERROR; an empty or non-JSON 200 rethrows                               |
| another 3xx/4xx on a read                                                                                        | rethrown until the last attempt, then `leitura-recusada`, one ERROR, no aviso                  |

There is no failure store: a task whose three attempts all meet a 429 or a 5xx is dropped (the
platform's error log is its only trace). Under the price valve exactly `on` the next nightly sends
it again (section 19), unless it was a LOWERING, which the nightly never sends (section 16). Under
any other value, only the produto's next event runs it again.

## 10. Environment and valves

Each entry point passes its environment in (`deps.ambiente`; the functions codebase passes
`process.env` whole and live, per event). See `functions/DEPLOY.md` for the runtime env block.

- The valve is read by the trigger, the send run, every reconcile slice, the nightly start, the conta
  trigger's depósito and tabela arms and, from App Hosting's own copy, the operator's two routes.
- The canary list is applied by the send run and by the reconcile's queue phase and end.
- The clear's forma is read by the send run, every reconcile slice and the tabela arm.

| variable                           | rule                                                                                                                                                                                                                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOJA_INTEGRADA_MODO_PRECO`        | the valve: only the exact `on` writes, the exact `dry-run` diffs; anything else (unset too) is `off`. The trigger enqueues at `dry-run` and `on` alike. Since PR 13-f1 it also gates the nightly reconcile's price arm, and with the stock valve it STARTS the nightly and the depósito arm (section 17) |
| `LOJA_INTEGRADA_CANARIO_PRECO`     | the targets an `on` valve writes to: unset = none, `*` = every target, else `<contaId>:<store id>,…`; the nightly's queue phase enqueues only the targets in it (section 19)                                                                                                                             |
| `LOJA_INTEGRADA_CHAMADAS`          | the read switch: only the exact `on` lets the write context build a client                                                                                                                                                                                                                               |
| `LOJA_INTEGRADA_PRECO_PROMO_LIMPO` | the clear's forma (section 3): unset = `nulo`. Unreadable, it also keeps the price arm out of every nightly run (ONE ERROR, section 17)                                                                                                                                                                  |
| `LOJA_INTEGRADA_TASKS_DISABLED`    | exactly `1` closes the producer: the trigger logs one WARNING and skips the event's enqueues; a drift follow-up is one WARNING, the write stands; the nightly's queue phase drops the rest of a conta's list with one WARNING                                                                            |

Since PR 13-f4 the conta trigger's tabela arm decides on the price valve and the clear's forma
alone — never the stock valve, the canary or the read switch (section 20); its one enqueue goes
through the reads-queue producer root, so `LOJA_INTEGRADA_TASKS_DISABLED=1` turns it into ONE
WARNING (and a release's `retabela` re-run too). Set to `dry-run`, a re-point starts a full run
that sends nothing.

Since PR 13-g the App Hosting backend reads its OWN copy of `LOJA_INTEGRADA_MODO_PRECO`, in the
operator's two routes: not exactly `dry-run` or `on` ⇒ 503 before any read. It stays UNSET there
before the window (the decision below is functions only), and both surfaces are then set alike. It
parses the canary list with the valve and never applies it, and reads no other price variable.

**Before the window — decided by the owner (2026-11-27).**
`LOJA_INTEGRADA_MODO_PRECO=dry-run`, functions only, is the ONE price value allowed before the
window: set first in `.env.deploy.<staging-project-id>` for the staging measurements (section 14),
and carried by the deploy that opens operations, so the first-deploy check (`functions/DEPLOY.md`,
"Verifying a first deploy", item 11) watches a real price edit enqueue its tasks before any switch
is flipped. That mirrors the stock valve. With the read switch off and no token saved it calls
nothing and writes nothing to a store: each relevant event enqueues tasks that stop at their write
context. With the read switch on, each such task makes one deciding GET (reads only) and sends
nothing. The alternative, leaving the price valve unset until its ramp in the window, was not
taken. `on`, any canary entry, the clear forma and the read switch stay window decisions.

⚠️ **Since PR 13-f1 that same `dry-run` makes EVERY nightly reconcile run carry the price arm's ERP
side** (section 17): the walk's produto read takes three more masked fields, each priced conta's
price state is read and written in each ERP slice, its parents are read, and its targets are
written. It enqueues nothing, and it calls the store only once the read switch is `on` (the by-id
read, section 18). And the nightly STARTS when only the price valve is set (the stock valve unset),
so stopping it takes both valves `off`.

## 11. The emulator lane

`processarPreco.tasks.test.ts` runs ONE send run IN PROCESS against the emulators
(`.github/workflows/ci-loja-integrada.yml`), the valve, canary and read switch on as a PARAMETER
only, against a scripted store: the real masked produto and parent reads, the where-less links
listing, the collection-group duplicate probe, and its one `deriva` follow-up through the real
producer root onto `filaPrecoLojaIntegrada` — the enqueue resolves only if the artifact registers
the queue. The lane's job env sets the price valve to `dry-run`, so that dispatched follow-up runs
its ERP reads and stops at its write context on the read switch, writing nothing: that hop is
unobservable by design, and the queue's options and dispatch are pinned offline. The suite seeds
its conta by a create, its own produtos and links (the anchor rules), and no stock record. The
emulator ignores the schedule (firebase-tools#8254).

`gatilhoPreco.tasks.test.ts` runs the TRIGGER's work IN PROCESS (the valve `dry-run` as a
PARAMETER, the map's cache reset per case, each event's before and after handed in): the conta
map's real `integracao` query (a conta storing its normal tabela BARE and its promotional one
canonical), the masked parent read (an echo under a propagating anchored parent, a parent with no
link, one that does not propagate, a parent id no document has), the family query (only the
ANCHORED children of the root; a childless root; a root stored with `paiId: ''`), and every enqueue
through the real price producer root — each accepted only if the artifact registers the queue. The
deployed trigger's map is a 15-minute cache in the emulator's worker, warmed by whichever suite
writes a produto first, which is why the work is driven in process.

`../estoque/reconcile/reconcilePreco.tasks.test.ts` (PR 13-f1) drives the NIGHTLY reconcile's price
arm IN PROCESS (the valves as PARAMETERS, the hand-offs recorded): a price-only run (stock `off`,
price `dry-run`) over the real collection group, its produto and parent reads watched by a Proxy
that records each `getAll`'s field mask and the fields the server answered with, every bucket and
the price root on the server, the end; and a run carrying both arms, whose walk reads each produto
once through the union mask (section 17). Its conta has a depósito AND a normal tabela, so it keeps
a rule set of its own (`vitest.tasks.config.ts`): seeded by a create, deleted at the teardown.

`../estoque/reconcile/reconcilePrecoLeitura.tasks.test.ts` (PR 13-f2) drives the nightly's by-id
STORE read the same way, with the read switch `on` as a PARAMETER only (the lane's environment keeps
it off, so a dispatched run still stops at the switch): the REAL context loader reads the conta and
its seeded credential from the server, the package's own reader asks an invented scripted store
(`deps.fetch`) at the exact `set/` path only, and the global `fetch` is watched. It pins a 429
pause, the cursor stored between slices, each id answered once in bucket then numeric order, no
bucket's `updateTime` moved by the read, and the end's counters and candidate (section 18). It keeps
the same rule set; its conta also holds a credential, deleted with the conta.

`../estoque/reconcile/reconcilePrecoFila.tasks.test.ts` (PR 13-f3) drives the nightly's QUEUE phase
the same way, with the price valve `on`, the canary `*` and the read switch `on` as PARAMETERS
only, and its sends through the REAL price producer root (section 19): `slot-preco` created, then
updated with no re-read, the schedules 8 s apart, the stock slot untouched, the memory `n: 1` then
`n: 2`, and a drain that enqueues nothing. The sends it enqueues dispatch to send runs that stop at
their write context (the lane's switch is off) and write nothing.

`gatilhoTabelaPrecoLi.tasks.test.ts` (PR 13-f4) is the lane's second DISPATCHED reconcile run:
re-pointing its own conta's normal tabela (an UPDATE after a create) fires the DEPLOYED conta
trigger, whose tabela arm enqueues ONE named run that the deployed reads queue runs to its end at
the lane's `dry-run`. It asserts the run's name (that write's commit time), its contas, no re-run
asked, and the conta's price end of that run with the new tabelas. Its negatives are offline only
(section 20). Since that arm, no other suite re-points a seeded conta's tabela
(`vitest.tasks.config.ts`).

**What fires on every suite's writes.** Since PR 13-e the deployed PRICE trigger fires on every
suite's `produtos/*` writes (the anchor's own array writes included). Its relevance gate stops a
create, a delete and an update that moves no price field at zero reads; past it, at the lane's
`dry-run`, it may enqueue send runs (which write nothing), and only for a produto whose anchor names
an ACTIVE conta with a NORMAL tabela — a conta with no normal tabela is inert. So a suite that writes
produtos seeds them by a CREATE (after a delete) and never updates `precos`,
`propagatePriceToChildren` or `paiId` on a produto anchored to a conta with a normal tabela (only
the six price suites above seed such a conta, under ids no other suite uses, by a create, and none
edits a produto's price field in the emulator), and asserts only what its own in-process run decides
(`vitest.tasks.config.ts`).

The lane cannot prove the deployed trigger end to end, its gate order or its costs (pinned offline:
`gatilhoPreco.test.ts`, `functions/src/onPrecoLojaIntegrada.test.ts`), the map's TTL, named-task
dedup, or the declared indexes (the emulator auto-creates every one; `gatilhoPreco.test.ts` and
`mapaTabelasLi.test.ts` pin both queries against `firestore.indexes.json`).

## 12. Guards

| what                                                                                                           | pinned by                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| every cost of section 8's send-run table, child and root; ≤ 1 PUT in every scenario                            | `processarPreco.test.ts`                                                      |
| the trigger's gate order, every row of its cost table, the clock after every read, the rejection contract      | `gatilhoPreco.test.ts`                                                        |
| the relevance's per-key fold and its near-misses; a move of `precoAlvoLi` never judged irrelevant              | `relevanciaPrecoLi.test.ts`, `relevanciaPrecoLi.propriedade.test.ts`          |
| the conta map: active, a normal tabela, the exact anchor match, cached (an empty map too)                      | `mapaTabelasLi.test.ts`                                                       |
| both trigger queries ride a declared index (the family query on the manual push's constant)                    | `gatilhoPreco.test.ts`, `mapaTabelasLi.test.ts`                               |
| the trigger's options: database `default`, `retry`, its path, no secret, the inherited region and instance cap | `functions/src/index.test.ts`, `functions/src/onPrecoLojaIntegrada.test.ts`   |
| the trigger calls nothing outside the ERP: no context, park, pacer, engine or send run                         | `estrutura.test.ts`                                                           |
| the no-lower and reflected decisions against an independent oracle                                             | `planoPrecoLi.test.ts`, `planoPrecoLi.propriedade.test.ts`                    |
| the mask is sufficient for `precoAlvoLi`                                                                       | `leituraPrecoErp.test.ts`                                                     |
| the queue's options, their equality with the stock queue's, the export name                                    | `functions/src/index.test.ts`                                                 |
| the dispatch, the bindings (the PRICE producer, the live env, the attempt)                                     | `functions/src/filaPreco.test.ts`                                             |
| the producer root's queue path, region and valve                                                               | `functions/src/agendadorPreco.test.ts`                                        |
| five producer roots, each binding only its own queues                                                          | `estrutura.test.ts`                                                           |
| the lane refuses the price valve `on` and a price canary; the job env itself                                   | `testing/guardaDaLaneDeTarefas.test.ts`                                       |
| the queue's `invoker`                                                                                          | `packages/config-eslint/rules/tasks-invoker-inventory.test.js`                |
| what `planoPrecoLi.ts` and `relevanciaPrecoLi.ts` treat as the same price                                      | `packages/config-eslint/rules/equivalence-fold-inventory.test.js`             |
| the env variable is documented, never an `env:` row                                                            | `configPrecoLi.test.ts`                                                       |
| the nightly with the price valve unset (or `off`, or unrecognised) is the stock-only reconcile, byte for byte  | `../estoque/reconcile/reconcileEstoque.golden.test.ts`                        |
| a fault in the nightly's price arm leaves every stock write, enqueue, aviso and counter unchanged              | `../estoque/reconcile/reconcilePreco.espelho.test.ts`                         |
| the both-valve gate, at zero reads; the arms a run carries and drops; the end pair never split                 | `armasReconcile.test.ts`, `despachoReconcile.preco.test.ts` (reconcile)       |
| a split checkpoint: every price root in its last batch, a retry counts nothing twice and skips no target       | `despachoReconcile.lotes.preco.test.ts`, `estadoPrecoReconcile.test.ts`       |
| one price document's bound: exactly at it fits, one byte over contains the conta, the stock side unchanged     | `despachoReconcile.lotes.preco.test.ts`, `estadoPrecoReconcile.test.ts`       |
| the nightly's price arm calls nothing outside the ERP, and rides the reconcile's task path                     | `estrutura.test.ts`                                                           |
| the queue phase's rules: the gate, transit, holds, drain, canary, horizon, origins                             | `filaPrecoReconcile.test.ts` (reconcile)                                      |
| the queue phase in the slice: its path, a dry-run that enqueues nothing and touches no slot                    | `despachoReconcile.filaPreco.test.ts` (reconcile)                             |
| the memory's rewrite (the schema's contract) and `n`, with near-misses and a property sweep                    | `memoriaPrecoReconcile.test.ts` and its property sweep (reconcile)            |
| `slot-preco`: 8 s against the pacer, never `atual`, the masked read                                            | `slotPrecoLi.test.ts`                                                         |
| a queue-phase fault leaves every stock write, enqueue, aviso and counter unchanged                             | `despachoReconcile.filaPreco.espelho.test.ts` (reconcile)                     |
| the roots through the queue phase: the 4 MiB share held, no livelock                                           | `despachoReconcile.filaPreco.raizes.test.ts` (reconcile)                      |
| a queue start or batch never grows the root; the per-document reserve still holds                              | `filaPrecoReconcile.bytes.test.ts` (reconcile)                                |
| a drain decided before the gate: a drained conta is never weighed and its Parado rows never move               | `filaPrecoReconcile.drenagemPortao.test.ts` (reconcile)                       |
| an Admin SDK app failure on an enqueue is retried, never read as a broken deploy                               | `filaPrecoReconcile.falhaDoApp.test.ts` (reconcile)                           |
| a lone start defers only the transit buckets that fit, the others sent like any row                            | `filaPrecoReconcile.transito.test.ts` (reconcile)                             |
| a lone start's transit flags never make the checkpoint abandon its conta                                       | `despachoReconcile.filaPreco.transito.test.ts` (reconcile)                    |
| production binds the price producer root for the queue phase                                                   | `functions/src/depsReconcileEstoque.test.ts`, `estrutura.test.ts`             |
| the tabela arm's filter (every fold and near-miss), its valve, its name, its failures                          | `gatilhoTabelaPrecoLi.test.ts`                                                |
| the conta trigger's third arm: bound, the after side's time, never with the depósito arm                       | `functions/src/onIntegracaoLojaIntegradaChanged.tabela.test.ts`               |
| the tabela arm reaches neither `core/contas.ts` nor the credential store                                       | `estrutura.test.ts`                                                           |
| the release's tabela check: the folded pairs, the suspects, the shared listing                                 | `contasPrecoReconcile.liberacao.test.ts` (reconcile)                          |
| ONE re-run per release, a depósito one first; the repair and last-attempt paths                                | `despachoReconcile.retabela.test.ts` (reconcile)                              |
| the push's refusal ladder, its 30-child bound, its payload and its rows                                        | `enviar-precos/route.test.ts`, `envioManualPrecoLi.test.ts`                   |
| "Atualizar preços": its run id, its whole first slice, the lease before the drain, the avisos that lift it     | `atualizacaoPrecoLi.test.ts`, `preco/atualizar/route.test.ts`                 |
| a request resolves the rows that asked for it after an unfinished read; a drained conta keeps NaoBaixado       | `fimPrecoReconcile.pedido.test.ts`, `despachoReconcile.pedidoParcial.test.ts` |
| a lost request is ONE WARNING; a slice with no request logs what it did                                        | `despachoReconcile.pedidoPerdido.test.ts` (reconcile)                         |
| the two routes only enqueue, and read no credential (`ROTAS_DE_ENFILEIRAMENTO_PRECO_LI`)                       | `estrutura.test.ts`, `prazos.test.ts`                                         |
| the drain exemption: a re-pointed conta is not drained, an equal pair still is                                 | `filaPrecoReconcile.drenagemTabela.test.ts` (reconcile)                       |

## 13. Deploy, IAM, indexes (listed, owner-run)

None of this is an agent's to run (root `CLAUDE.md` rule 8):

- deploy three surfaces, in this order: `functions:loja-integrada`, the App Hosting backend,
  `apps/web` (the last bullet). No rules, index or TTL deploy. The functions codebase brings the
  price queue (PR 13-d) and its trigger `onPrecoLojaIntegrada` (PR 13-e), the codebase's sixth
  Firestore trigger. Nothing is sent or enqueued while the price valve is unset: every produto write
  returns at the trigger's zero-read gates, every run returns `desligado`, and both operator routes
  answer 503;
- the trigger's binding: `gcloud eventarc triggers list --project <project-id>` shows a trigger for
  `onprecolojaintegrada`, event type `google.cloud.firestore.document.v1.written`, database
  `default`, path `produtos/*`; confirm that the Eventarc and Firestore service-agent grants serving
  the other five Firestore triggers serve it too. One bound to `(default)` deploys fine and never
  fires (`functions/DEPLOY.md`, "Verifying a first deploy", item 11);
- the new queue's enqueuer grant, per project, for each identity in `TASKS_INVOKER_SA` (the first
  deploy of a new queue crashes on that binding: `functions/DEPLOY.md`), then the same deploy
  re-run; verify both the queue's and the service's IAM policy;
- the index the duplicate probe rides, already declared for the stock flow:
  `produtolojaintegrada (contaLojaIntegrada, id)` READY; and the two the trigger rides, declared
  too: `produtos (paiId, integracoesComProduto, __name__)` (the manual stock push's) and
  `integracao (tipo, nome)`. No new index;
- since PR 13-f1 the same `functions:loja-integrada` deploy changes the reads queue's reconcile
  slice and the nightly start: with the price valve unset nothing changes (the stock-only
  reconcile, byte for byte); with the decided `dry-run`, every nightly also runs the price arm's
  ERP side (section 17). No new function, queue, schedule, secret, index, rule, TTL or IAM grant;
- since PR 13-f3 the same deploy ships the queue phase and the slice's `agendadorPreco` binding
  (section 19). Nothing new is provisioned: the functions runtime SA already enqueues on
  `filaPrecoLojaIntegrada` through the trigger, and `slot-preco` is created by the first bulk
  reservation, under `on` only. At `dry-run` with the switch off, each priced conta's queue start is
  one INFO line and a counter on the root the store read already writes: no bucket read, no slot,
  no enqueue. Rolling back to a build without the queue phase is safe (read from code): a stored
  `fasePreco: 'fila-preco'` goes to the end, and the memory written stays readable;
- since PR 13-f4 the same deploy ships the conta trigger's tabela arm (on the existing
  `onIntegracaoLojaIntegradaChanged`: no new function, binding or grant), the release's tabela
  check with its one `retabela` re-run, and the queue phase's drain exemption (section 20). With
  the price valve unset nothing changes: the arm returns `desligado` at zero reads, and the release
  checks only a chain that carries price. Nothing new is provisioned: no function, queue, schedule,
  secret, index, rule, TTL or IAM grant;
- since PR 13-g three surfaces ship, in this order: functions, App Hosting, web. The App Hosting
  runtime SA enqueues on `filaPrecoLojaIntegrada` too, so `TASKS_INVOKER_SA` must name it when that
  queue is deployed, and both grants are verified (`functions/DEPLOY.md`, the App Hosting section):
  without `cloudtasks.enqueuer` the enqueue itself is refused (a push answers 500), and without
  `run.invoker` a push answers `enfileirado` while each of its dispatches is refused. No new
  function, queue, schedule, secret, index, rule or TTL.

## 14. Staging measurements to record

None is recorded at HEAD. The owner measures them on staging, in the #785 style, after the merge
and before the window, with the price valve at `dry-run` on staging only, the read switch unset,
seeded produtos and no token saved:

- irrelevant produto writes (a name, an anchor write, a custo, float residue) ⇒ zero trigger reads;
- the family query's `explain` for a family of one linked child, a mid-sized one and one at the
  50-child cap (the store's variation cap): the index chosen, the entries scanned, the documents
  returned;
- a child edit under a parent that does not propagate ⇒ one parent read and one task; an anchored
  echo under a propagating parent ⇒ one parent read and zero tasks;
- a staged reprice of seeded propagating families ⇒ at most one family query per family per conta,
  one parent read per echo, tasks ≈ children, and the event lag with `maxInstances` 10;
- the nightly with the price arm's ERP side (PR 13-f1, section 17), stock and price at `dry-run`,
  the read switch off, a conta with a depósito and both tabelas seeded with a propagating family, a
  non-propagating one, a `''` root, a parent link and a produto with no normal price:
  - against the previous stock-only night, the key-walk entries and the produto documents read do
    not move (the same `getAll`, three more fields: record the bytes the wider mask adds); the
    parent documents read are at most the distinct parents; at most C + 32·Cp price-state
    documents read per ERP slice (C run contas, Cp of them priced), and every slice stays within
    its 100 s;
  - the six ERP read-path counters of the run's end line equal the previous stock-only night's;
  - the largest bucket and the price root in bytes, at a recorded entry count, extrapolated
    linearly against the bound of one price document (900 000 bytes, under the 1 MiB limit; no
    `documento-preco-excedido` ERROR expected);
  - the largest end-of-slice commit in bytes — its stock and its price documents apart — at a
    recorded entry count, extrapolated linearly against Firestore's 10 MiB request limit and the
    price share of one commit (4 MiB; no `lote-preco-excedido` ERROR expected);
  - the write units per KiB for a bucket and for the root;
  - `[loja-integrada/preco] reconcile alvos da conta calculados` once per priced conta,
    `sincPrecoLojaIntegrada/{conta}.ultimoReconcilePreco` naming the run, and no
    `arma-preco-falhou`, `documento-preco-excedido` or `lote-preco-excedido` ERROR.
- the nightly's by-id store read (PR 13-f2, section 18): staging keeps the read switch off, so there
  each priced conta's read stops at the switch — one `chamada-bloqueada` line and one root write
  per priced conta, zero store calls and zero credential reads, `leituraCompleta` absent. The read
  itself is first observed in the window's Day-0 run (section 15).
- the nightly's queue phase (PR 13-f3, section 19): with the switch off each priced conta's queue
  start is one `fila de preço da conta` INFO line with no candidate — no bucket read, no memory
  write, no `slot-preco`, no enqueue. The bulk send run's wall time against the slot's 8 s is first
  measured in the window, after the first `on` night (section 15).

## 15. Window items

**The order.** Each step is a person's, never an agent's. The bullets under it are the detail.

1. Deploy functions, App Hosting and web, in that order (section 13), with
   `LOJA_INTEGRADA_MODO_PRECO=dry-run` on the functions only. The web build is the one that shows the
   price buttons.
2. The legacy app is OFF, and the links' anchor census has run.
3. Day 0: one `dry-run` nightly with the read switch `on`, reviewed per conta.
4. The canary, per conta. Put two or three linked children in the functions' copy of
   `LOJA_INTEGRADA_CANARIO_PRECO` (`<contaId>:<store id>,…`), and set the valve `on` on both surfaces.
   - Choose one child whose ERP promotion has cents, and one whose store promotion must be cleared
     because the ERP has none (its buyer price rises). On a store that shows no promotion, check the
     clear on the first child, once its ERP promotion ends. One of them should have an empty custo in
     the store.
   - Send them with "Enviar preços" and "Permitir baixar preços" TICKED. The dialog opens with it
     off, and a new promotion below the store's price counts as a lowering: unticked, it would
     not be sent.
   - Check the `restauracao` line; the PUT's status (no 3xx, no 401 or 403); the `eco` line against
     the read-back; the cents kept; the cleared promotion read back as `null` or 0 and gone from the
     storefront; the custo unchanged.
   - Cents cut off: STOP. Go back to `dry-run`, never to `*`, and undo the send
     (`functions/DEPLOY.md`, "Undoing a price send"). A refused clear:
     `LOJA_INTEGRADA_PRECO_PROMO_LIMPO=zero`, and one more try.
5. Set the canary list to exactly `*`, then "Atualizar preços" per conta (the bootstrap). From here
   every ERP price edit reaches the store, lower ones too.
6. In the first week, check the billing (read and write units, Cloud Run) and the store calls per
   queue.

The detail:

- the migrated links' anchor census runs before the valve reaches `on`: the trigger pre-filters on
  `integracoesComProduto` (section 7);
- the deploy that opens operations carries `LOJA_INTEGRADA_MODO_PRECO=dry-run` (functions only,
  the owner's decision, section 10), so the next real price edit of a linked produto enqueues what its family shape gives (`functions/DEPLOY.md`, item 11): a
  propagating root one task per child anchored to the conta, a simple produto its own task, a
  non-propagating root with anchored children none, the ERP's echo onto the children of an
  anchored propagating parent none (one parent read and one INFO line each), and a child's own
  write one task only when its parent does not propagate or is not anchored to the conta. Each
  dispatch line shows the run stopping at the read switch while it is off, or, with it on, one
  deciding GET and its diff line with nothing sent — never hand-edit a real price to check it;
- that same `dry-run` makes every nightly reconcile run carry the price arm's ERP side (section
  17), and starts the nightly even with the stock valve unset: stopping a running chain takes BOTH
  valves `off`. The clear forma must read (unset, or exactly `zero` / `igual-cheio`) before any
  price-carrying nightly, or every run drops its price arm with ONE ERROR `forma-promo-invalida`;
- a Firestore import fires no trigger: the migrated prices reach a store only through a send run
  (the nightly's queue phase, section 19, and the operator's routes, section 21), and the
  trigger covers the ERP price edits after the switch-over;
- **`slot-preco` and the drain** (section 19): the first bulk price reservation CREATES
  `reconcileEstoqueLojaIntegrada/slot-preco`, holding only `proximoSlotMs`; an instant in the
  future there is a bulk drain, and the nightly then enqueues no price for any conta but an
  "Atualizar preços" one and, since PR 13-f4, one re-pointed since its previous price end
  (`drenagem-em-curso`; section 20). After the first `on` night, check that the document
  exists and advances 8 s per send, and that `atual.proximoSlotMs` is untouched by price; record a
  bulk send run's wall time against those 8 s. Never delete it while sends are queued;
- **the first `on` nightly and the bootstrap order**, after the canary entry and its widening to
  `*`: a conta whose store differs widely trips the mass gate on the first `on` night (ONE ERROR
  `divergência em massa`, the Parado row `divergencia-em-massa`, nothing of it enqueued), and
  "Atualizar preços" per conta is then the bootstrap, on the price slot. Two things to confirm per
  conta before `on`: a store showing live promotions its promotional tabela does not reproduce gets
  the clear (a clear never lowers, so those buyer prices rise); a store showing no promotion meets
  every positive ERP promotion as a NEW one — a lowering, refused without "permitir baixar preços"
  and listed in `lojaIntegradaPrecoNaoBaixado`. Then watch the Parado and NaoBaixado rows and the
  price queue draining;
- the queue phase's alerts: `slot-preco-esgotado`, `fila-preco-recusada` (a broken deploy: the
  line's `classe` and `codigo`; fix the deploy, and the next `on` night re-covers the conta),
  `tentativas-esgotadas` and `arma-preco-falhou` with `fase: 'fila-preco'` (ERROR);
  `divergencia-em-massa` is expected on the first `on` night and after a broad tabela re-point, a
  signal otherwise (a drain night logs it only for a conta re-pointed since its previous end,
  `drenagemDispensada`; a drained conta is not weighed);
- **Day 0: a price `dry-run` nightly with the read switch `on`** (PR 13-f2, section 18), per
  priced conta. Read `sincPrecoLojaIntegrada/{conta}.ultimoReconcilePreco.contadores` and the run's
  `[loja-integrada/preco] reconcile` lines: `chamadasPreco`, `pedidos`, `avaliados`, `refletidos`,
  `candidatos`, `candidatosDescartados`, `naoBaixados`, `baixadosNoErp`, `naoEncontrados`,
  `semResposta`, `ilegiveis`, `repetidos`, `naoPedidos`, `idsPulados`, `metadesDeLote`,
  `leituraCompleta`, `leituraSuspeita`, a sample of the `diferença de preço na loja` lines, and the
  conta's `fila de preço da conta` line (`restantes`, `limite`, `emTransito`, `naoConverge`, and
  `bloqueio` — `divergencia-em-massa` there means the first `on` night would send nothing for it).
  Pass: `leituraCompleta: 1` for every priced conta, not-found plus unanswered near zero (no
  `leitura-suspeita` ERROR) and no `id-recusado` ERROR. Otherwise stop before the price valve
  reaches `on`: a persistent id is named in its ERROR line. Record the root's size, each
  slice's write units (the dominant cost term) and the largest end-of-slice commit's price bytes,
  with the slices `li-preco` and `fim` took (no `lote-preco-excedido` ERROR expected: the roots are
  held to the share by the hand-off, section 18). Until the window, staging's nightly ends `li-preco`
  at the switch (section 14);
- at `dry-run` with the read switch on, a whole-catalogue reprice is one deciding GET per linked
  child on the price queue (reads only, one at a time, for hours on a large catalogue): keep it in
  mind before a bulk change of prices in the window;
- the legacy app is off before the valve reaches `on`; the first real writes are the canary above,
  through the operator's manual push (section 21);
- the web build that shows the price buttons (the channel's price capability, flipped in step 22)
  must be live before the price valve reaches `on`: "Atualizar preços" is the bootstrap's only way
  past the mass gate;
- `LOJA_INTEGRADA_PRECO_PROMO_LIMPO` stays unset (`nulo`) unless the canary shows the store refusing
  it — then `zero`, and `igual-cheio` only as the last resort, set by a person.

## 16. Accepted residuals

- A price or a promotion set by hand in the store's panel does not last, by the owner's decision: the
  ERP is the source of the price. The produto's next price event replaces it, a push that may lower
  replaces it, and so does a PUT whose deciding GET came just before the edit. The `on` nightly, a
  push that may not lower and an event that moved the parent replace it only when nothing goes down
  (the full price, a promotion, the price the buyer pays). So a lower hand-set price is raised, and a hand-set promotion the ERP does
  not have is cleared. A higher hand-set price stays, listed in `lojaIntegradaPrecoNaoBaixado`, until
  a price event or an operator's send that may lower.
- The echoed custo and `sob_consulta` can revert a store-panel edit landing in that same gap.
- A task whose three attempts all meet a 429 or a 5xx is dropped. The next `on` nightly sends it
  again (section 19), except a LOWERING: the nightly never lowers, so it lists the produto in
  `lojaIntegradaPrecoNaoBaixado`, and the lower price goes out with the produto's next price event,
  or with "Enviar preços" or "Atualizar preços" with lowering allowed. A conta with no depósito is
  outside the nightly and "Atualizar preços": only the produto's next event or "Enviar preços" covers
  it.
- A store custo the restore line cannot carry verbatim blocks that produto's writes until it
  changes (one ERROR per run).
- A refusal row of a produto unlinked after the refusal stands until the aviso retention closes it.
- A target past the builder's exact round trip (centavos far above any real price) is the builder's
  `RangeError`, thrown on every attempt and then dropped.
- A write that moves the parent and a price together sends `baixar: false`: a lowering in it waits
  for a later price event, or for "Enviar preços" or "Atualizar preços" with lowering allowed.
- A family whose root's link no longer counts gets its children's tasks only from the echo path (a
  propagating parent); a flag turned OFF on such a root reaches no child until the nightly, which
  never lowers.
- The conta map is up to 15 min stale per warm instance (a conta created, re-pointed or
  reactivated).
- A counting link whose conta is missing from the anchor is skipped silently (the census gate,
  section 15).
- More than 50 linked children of one root in one conta: the first 50 are enqueued and ONE WARNING
  is written; a self-parent root (legacy data) with more than 50 may enqueue 50 with no WARNING.
- The nightly's price arm (section 17): after a checkpoint split over more than one batch whose last
  batch failed, the retry can count `duplicados`, `paisLidos` and `paisAusentes` LOWER than a run
  with no failure, never higher, and its byte bounds can drop another set of contas (one more or
  one fewer: a bucket that landed is no longer pending), each such drop logging its ERROR again;
  short of those, every entry, target and other counter comes out the same
  (`../estoque/reconcile/README.md`, "The checkpoint's batches"). A conta a byte bound drops at a
  checkpoint keeps the aviso its price end raised or resolved earlier in that same slice; that
  end's `ultimoReconcilePreco` counts the drop.
- The nightly's by-id store read (section 18): two ids the store keeps refusing stop that conta's
  read at the same point every night (each named in its ERROR line; their event sends are
  unaffected); a path-level refusal halves down to two innocent ids, named, the status in their
  lines showing the cause; candidates past the root's byte cap are dropped, counted and found again
  the next night — and the queue phase keeps no memory row for them, so their non-convergence
  count restarts.
- The nightly's queue phase (section 19): a lost checkpoint re-reserves instants on `slot-preco`
  for what the stored list still holds (latency, never load); a run abandoned mid-queue leaves the
  old memory rows of the candidates it had not reached, and the next run counts from them; a drain
  or `dry-run` night restarts its candidates' counts; a trashed linked child keeps its price row,
  so it can be a candidate — its send run skips on `removido`, and it is held `nao-converge` on the
  third consecutive `on` run (a Parado row; a same-day run that does not drain counts, so it can be
  the second night) until its key changes; a conta re-pointed at other tabelas during the run
  sends nothing from this run's queue phase, and the release asks ONE `retabela` run for it, or
  the `redeposito` one, which wins (section 20). ⚠️ A same-day RE-RUN that meets the nightly's
  sends still ahead on `slot-preco` (the depósito re-run, a depósito-arm, tabela-arm or `retabela`
  run, an "Atualizar preços" run for every conta but its own) drains and drops the memory rows of the candidates
  the nightly just sent, so the next nightly counts them `n: 1` again and nothing is held while
  such re-runs recur (the schema's contract read literally; an open point for the owner,
  `../estoque/reconcile/README.md`, section 16). A conta re-pointed since its previous price end
  is exempt from that drain, and its counts restart: a store that keeps refusing a price is held
  at most two sends later (section 20).
- ⚠️ Under any price valve but exactly `on` (the decided `dry-run` included), nothing re-covers a
  missed event — a task dropped after three 429/5xx attempts, a period with the valve off, the cases
  above — except the produto's next event: only the `on` nightly's queue phase does (section 19),
  and never for a lowering (above).

## 17. The nightly reconcile's price arm: its ERP side (PR 13-f1)

The price reconcile is FOLDED into the daily stock reconcile: one schedule, one lease and run
document, one ERP key walk, one batch per slice. The design in depth — the gate, the arms, the price
state, the walk arm, the parents phase, the end, containment, persistence — is
[`../estoque/reconcile/README.md`](../estoque/reconcile/README.md), section 14. In short:

- **The both-valve gate.** A slice, the nightly start and the depósito arm return at zero reads
  only when BOTH `LOJA_INTEGRADA_MODO_ESTOQUE` and `LOJA_INTEGRADA_MODO_PRECO` are `off`. The price
  arm is active when its valve is not `off` and the clear's forma reads; an unreadable cap keeps
  only the stock arm out (ONE ERROR per run), an unreadable forma only the price arm (ONE ERROR
  `forma-promo-invalida`). With the price valve unset, the nightly is the stock-only reconcile, read
  for read and write for write (`reconcileEstoque.golden.test.ts`).
- **Which contas.** The run's contas stay the stock list (active, with a depósito); a conta naming
  a normal tabela at the take is priced, its tabelas folded and fixed for the run in its root
  `sincPrecoLojaIntegrada/{conta}`. A conta with a normal tabela but no depósito is not priced by
  the nightly; its events still are.
- **The walk.** Each page's produtos are read ONCE for both arms (the stock mask widened by `paiId`,
  `precos` and `propagatePriceToChildren`; a price-only read when stock is not carried — never the
  ERP custo). A PURE arm per priced conta writes the page's entries into the conta's 32 buckets
  (the produto's own readings, in centavos), contained per (page, conta): a bug or a value off its
  schema costs that conta its price arm for the night, never the stock flow.
- **The parents phase** (`pais-preco`): each distinct parent read ONCE per conta per run, at most
  300 per masked `getAll`, and every child's target computed by `precoAlvoLi` itself — the same
  rule the send run applies.
- **The end**: `ultimoReconcilePreco` (the run's tabelas and counters) per priced conta, and the
  aviso `lojaIntegradaPrecoSemErp` (children the ERP cannot price: no normal price, an unreadable
  one, a missing parent) only under the price valve exactly `on` and live for the conta; at
  `dry-run`, ONE INFO line per conta instead.

Nothing here calls the store or enqueues a send: the by-id store read and its candidates are
section 18, and the queue phase that sends them section 19.

### Costs

Per night with price carried, beside today's stock costs (C run contas, Cp of them priced; P walk
pages): the walk's produto reads are the SAME documents (three more masked fields, so more bytes,
never more reads); each ERP slice reads the C price roots and the 32·Cp buckets once (two
`getAll`s) and writes up to 33·Cp more documents in its one batch — in practice all of them, every
ERP slice: a walk page spreads its store ids over all 32 buckets and a bucket is written whole, so
each slice rewrites every priced conta's whole price snapshot, in the same commit as the stock
writes; the parents phase reads each conta's distinct parents once (≤ 300 a unit) and writes its
buckets once more with the targets; the end reads the price roots, one uncached contas `getAll` per
slice, and under `on` at most one aviso read per conta for this side, up to four with sections 18
and 19 (a write only when one moves). A price-only
run (stock `off`) pays the walk itself: one key query per page and its price-masked produto reads.
No store call, no enqueue, no new index, rule, TTL, function, queue or schedule.

A bucket holds about one in 32 of the conta's linked entries, at about 150 bytes each as Firestore
stores them (an entry and its target are maps, and every map carries 32 bytes of its own) plus about
100 bytes of carry while the walk runs; the root holds counters and samples. Both are among the
staging measurements (section 14), and so is the commit they ride: Firestore refuses a commit past
10 MiB whole, on every retry, and refuses one past 1 MiB on any document it writes, so the price
documents of one commit are held to 4 MiB together and to 900 000 bytes each as stored (the root
with the fields its `update` keeps; `../estoque/reconcile/README.md`, "The commit's bytes") — a
conta past either loses its price arm for the night with ONE ERROR (`lote-preco-excedido`,
`documento-preco-excedido`), and the stock writes keep their commit. That commit bound drops
buckets only; the roots, which the by-id read makes grow, are held to the 4 MiB by a hand-off before
the unit that would write one (section 18). When a checkpoint needs more than one batch, every price
root rides the last one, with the run document's cursor ("The checkpoint's batches"), so a retry
never counts a page twice nor skips a target.

### Environment

No new variable. The price valve now gates the nightly's price arm and, with the stock valve,
starts the nightly and the depósito arm (section 10); the clear's forma must read before any
price-carrying nightly; `dry-run` is the decided opening value (section 10). Stopping a running
chain takes BOTH valves `off` (`functions/DEPLOY.md`).

### The emulator lane

`../estoque/reconcile/reconcilePreco.tasks.test.ts` (section 11) drives a price-only run and a run
carrying both arms IN PROCESS on the real emulators. It cannot prove the indexes (none is new), the
schedule, named-task dedup or a store call (none on this side).

## 18. The nightly's by-id store read (PR 13-f2)

After the parents phase, the same nightly run reads each priced conta's linked children's prices
from the store BY ID — `li-preco`, `../estoque/reconcile/faseLiPreco.ts`; the design in depth is
[`../estoque/reconcile/README.md`](../estoque/reconcile/README.md), section 15. In short:

- **What it asks.** Every valid snapshot entry with a target, bucket by bucket in numeric order,
  at most 100 ids per `GET /v1/produto_preco/set/{ids}` call (the exact no-slash form, never the
  price list), through the context loader only — the read switch is its first act — with the
  package's own reader, which the functions codebase binds (`functions/src/depsReconcileEstoque.ts`,
  pinned by identity). A held entry, a store parent and the other non-askable flags are never
  asked. A cursor in the conta's root lets the read span slices.
- **What it decides.** Each answered id is reflected, a refused lowering (the nightly never lowers:
  a lower full price, a lower positive promotion or a lower effective price; a clear always
  passes), or a CANDIDATE with its buyer-price difference `d` in integer centavos — all through the
  shared price rules (`precoRefletidoLi`, `decidirBaixaPrecoLi`, `efetivoPrecoLi`). A not-found,
  unanswered, unreadable or repeated id is counted and its memory row kept — never a candidate.
  The candidates and kept rows live in the conta's ROOT, capped by BYTES under its 900 000-byte
  bound (the lowest-ordered candidate dropped first, counted).
- **What it writes.** The conta's root only (the cursor, the lists, the counters, the
  refused-lowering sample), tier 1 in the slice's last batch with the run document's cursor. No
  bucket, no enqueue, no aviso of its own: the price end decides `lojaIntegradaPrecoNaoBaixado`
  only for a conta whose read FINISHED and that no drain skipped (a request's own exception:
  section 21), and only under the price valve exactly `on`.
- **The commit's bytes.** A root it fills can grow to the per-document bound, and the conta's end
  rewrites it whole, while every root rides one batch and the checkpoint can drop only buckets. So
  the read, before a conta's first unit in a slice, and the end, before a conta's two ends, END the
  slice (the continuation 2 s later, as for the time budget) when that root at the per-document
  bound, beside what is already pending, could pass the commit's 4 MiB price share — a slice with
  nothing pending always runs its first unit. No root is dropped and, at the defaults, no conta is
  abandoned for it (`../estoque/reconcile/README.md`, "The commit's bytes").
- **Failures.** A 429 pauses the slice (60 s); a 401/403 parks the conta like every reader; a
  refusal of the batch halves it, a lone refused id is skipped with ONE ERROR, a second ends the
  conta's read; a transient failure is retried by the queue and halves only on its last attempt;
  more not-found and unanswered ids than `max(50, 2 %)` of the ids asked is ONE ERROR
  `leitura-suspeita` that blocks nothing. The ERROR lines worth an alert are listed in
  `functions/DEPLOY.md`.

### Costs

Per priced conta and night, with `A` askable entries: `⌈A/100⌉` store calls plus the halvings (at
most 21 per persistently refused id, two at most) and the transient retries; one credential read
per call; the buckets read-only, at most 32 per call when the slice does not hold them; ONE root
write per slice, at the size of its `execucaoPreco` — the dominant write-unit term, to record on
Day 0 (section 15). The pacer keeps it at most 30 calls a minute. With the read switch off (every
environment until the window): per priced conta the shared root load, one `chamada-bloqueada` line
and one root write; zero store calls and zero credential reads. No new index (point reads and
`getAll`s by id), rule, TTL, function, queue or schedule.

### Environment

No new variable. The read switch `LOJA_INTEGRADA_CHAMADAS` gates the read: with it exactly `on` and
the price valve not `off`, every nightly reads by id — reads only; at `dry-run` nothing is sent and
no aviso is written. The reader binding needs nothing set: a build without it reads nothing, with
ONE WARNING `leitor-ausente` per run.

### The emulator lane

`../estoque/reconcile/reconcilePrecoLeitura.tasks.test.ts` (section 11).

## 19. The nightly's sends: the queue phase (PR 13-f3)

After the store read, the same nightly run turns each priced conta's candidates into price SENDS —
`fila-preco`, `../estoque/reconcile/filaPrecoReconcile.ts`; the design in depth is
[`../estoque/reconcile/README.md`](../estoque/reconcile/README.md), section 16. In short:

- **Only the exact `on` plus a canary entry sends.** Under `dry-run` the phase decides and logs
  everything — ONE INFO `fila de preço da conta` per priced conta — flags the deferred rows and
  rewrites the memory, and enqueues nothing: no `slot-preco` read or write, no enqueue.
- **Origins and names.** Each send is an ids-only `preco` task through the real producer
  (`agendadorPreco.ts`, its root bound by `functions/src/depsReconcileEstoque.ts` as
  `agendadorPreco`): `reconcile` with `baixar: false`, or — for the conta the run's own "Atualizar
  preços" request names — `atualizacao` with its `permitirBaixar`, both carrying the tabelas the run
  fixed. Named by the RUN's window, so a retried slice re-meets its own sends, and scheduled at
  exactly a reserved instant.
- **`slot-preco`** (`slotPrecoLi.ts`): the bulk sends' own slot document, beside the stock one, 8 s
  per send (two pacer intervals, the deciding GET and the PUT, plus 2 s), so an event send normally
  waits behind at most one bulk run; one reservation per batch of at most 100, through the stock slot's
  own tier-1, advance-only writer. Its only writer is the queue phase.
- **The drain.** Under `on`, once per run, ONE masked read of `slot-preco`: an instant in the
  future means a bulk drain is under way, and the night enqueues no price for any conta but the
  requested one and, since PR 13-f4, a conta re-pointed since its previous price end (section
  20); ONE INFO `drenagem-em-curso`. The slice then ends, so the decision is stored
  before the run reserves anything. A drained conta is decided BEFORE the mass gate: never weighed,
  so no gate ERROR and its Parado rows stay as they were.
- **The horizon.** A nightly conta's sends reach at most 12 h ahead; the rest wait for the next
  night. The requested conta's reach the slot's 29-day limit.
- **The mass gate**, every conta but the requested one and a drained one, in every valve mode: the
  rows left plus the candidates the store read's byte cap dropped, against the ids evaluated — more
  than `max(50, 10 %)` and nothing of the conta is sent (ONE ERROR, the Parado row
  `divergencia-em-massa`).
- **Transit and non-convergence.** A candidate whose ERP target moved since the previous run, with
  the same tabelas, is deferred one night (its trigger send is likely queued) — unless its bucket's
  flag would not fit the commit even with nothing else pending: a lone start defers only the buckets
  that fit, and the rest are sent like any row (`emTransitoNaoAdiados`); a candidate whose key
  was enqueued on each of the last two runs is held (`nao-converge`). The memory `enviadosPreco` is
  rewritten by the schema's contract: the rows of candidates enqueued or held, the kept rows, and
  the rows past an unfinished read's cursor — a candidate the byte cap dropped keeps none. Since PR
  13-f4 a conta re-pointed since its previous price end reads its memory as empty (section 20).
- **Parado** (`lojaIntegradaPrecoParado`, one row per conta and motivo, `divergencia-em-massa` and
  `nao-converge`): decided at the price end only after a FINISHED read (a request's own exception:
  section 21), with the queue phase started for the conta and no drain skipping it, and only under
  the price valve exactly `on`, live for the conta; otherwise ONE INFO line per non-zero row, or
  nothing.
- **Failures.** A transient failure (Firestore, Cloud Tasks, an Admin SDK app failure such as a
  token refresh the credential could not make — `app/invalid-credential` — the slot's contention)
  is retried by the queue and contained on its last attempt (`tentativas-esgotadas`); a coding bug
  is contained per conta (`arma-preco-falhou`, `fase: 'fila-preco'`); the sweep-only valve closed
  drops the rest of a conta's list with ONE WARNING; Cloud Tasks refusing a send the way only a
  broken deploy does (`FirebaseFunctionsError`: `functions/not-found`, `permission-denied`…) drops
  it with ONE ERROR `fila-preco-recusada`, on every attempt, the slice never seeing it. A fault here never moves the stock flow, and never
  releases the lease.

### Costs

Section 8, "The nightly's queue phase". Per night: about 32 bucket reads per conta with a
candidate, `Σ_c ⌈D_c/100⌉` slot reads and writes for `D_c` sends of conta `c` (one reservation per
batch of a conta's own list), one more slice and one slot read for the run start under `on`, and
under `on` the run's contas once per slice that runs a queue unit; an idle night reads no bucket
and, under `on`, the one slot read. Every send
then costs one bulk send run on the price queue: the deciding GET and the PUT, 8 s apart on the
slot.

### Environment

No new variable. The price valve and its canary list decide whether the nightly sends
(`LOJA_INTEGRADA_MODO_PRECO` exactly `on`, `LOJA_INTEGRADA_CANARIO_PRECO` naming the target);
`LOJA_INTEGRADA_TASKS_DISABLED=1` stops its enqueues. The binding needs nothing set; a build
without it fails each price batch as a coding bug, contained per conta.

### The emulator lane

`../estoque/reconcile/reconcilePrecoFila.tasks.test.ts` (section 11).

## 20. The tabela re-point (PR 13-f4)

A run prices a conta with the tabelas fixed at its take; since PR 13-f4 a re-point no longer waits
for the next night. The design in depth is
[`../estoque/reconcile/README.md`](../estoque/reconcile/README.md), section 17. In short:

- **The arm** (`gatilhoTabelaPrecoLi.ts`, the conta trigger's third arm): an UPDATE of an
  active Loja Integrada conta with a depósito whose FOLDED tabelas (`tabelasLi.ts`) move — never
  a create, a spelling change, `{ N, N }` against `{ N, — }`, a conta without a depósito, or a
  write that also moves the depósito (the depósito arm's) — with the price valve not `off`
  ⇒ ONE named full run `estoque-reconcile-tabela-<µs of the write>` on the reads queue. Zero
  reads, no write.
- **During a run** the arm's run is refused `ocupado`; a running chain that carries price blocks
  the conta's sends under exact `on`, its release records the re-point at `dry-run` and `on` alike,
  and after the release ONE `estoque-reconcile-retabela-<µs>` follows — never beside a depósito
  re-run, which wins. A chain taken before the price valve (or its forma) was set carries no price
  and asks nothing: that re-point waits for the next nightly.
- **The drain.** A conta re-pointed since its previous price end is not drained: its old queued
  sends are dropped by the send run (`tabela-mudou`), so its new ones double nothing. The mass
  gate, the canary and the horizon still apply.
- **The memory.** The same conta reads its non-convergence memory as empty, on any night: its rows
  count those dropped sends, so two re-points inside one slot tail never hold a key no send
  reached. A store that keeps refusing is held at most two sends later.
- **`dry-run`** runs the arm and the release check and sends nothing.
- **Alerts** (`functions/DEPLOY.md`): `revisao-nao-enfileirada`, the release check's
  `arma-preco-falhou` and `tentativas-esgotadas`, and the arm's closed-valve WARNING.

## 21. The operator's two routes (PR 13-g)

Both live on the App Hosting backend, need `PERM.integracao.write`, and only ENQUEUE, through
`lib/firebase/filasLi.ts`: no store call, no credential read, no Firestore write. A named enqueue is
tier 0: an answered already-exists is success. Both refuse at `off` or unset and accept `dry-run`
and `on` alike. The STOCK valve and the clear's forma are not gates: the functions codebase decides
from its own copies.

### "Enviar preços": `POST …/enviar-precos`

Body `{ contaId, produtoIds (1 to 200), baixarPreco? }`, strict. In order: caller, body, price valve
(503 `LI_PRECO_DESLIGADO`), read switch (503 `LI_CHAMADAS_DESLIGADAS`: every send run it would
enqueue needs its deciding GET), Cloud Tasks valve (503), region (500) — zero reads so far — the
conta (404, inactive 409, no normal tabela 409; a price send needs NO depósito), then the engine the
stock push shares (`../produtos/envioManualLi.ts`): a selected root expands to its children anchored
to the conta, a selected child is its own target, and more than 30 targets refuse the WHOLE request
(400, nothing enqueued). One named `manual` task per linked child, `baixar` = the checkbox, at the
window's schedule, never on `slot-preco` (behind a ready bulk backlog it can still wait: Cloud Tasks
orders no ready tasks). The classification asks only for ONE sendable link: the propagation flag and
the ERP price are the send run's to judge. A row is `enfileirado`, never `enviado`; a transient
Cloud Tasks failure is ONE `falha` row, anything else a 500. The send run of a `manual` task reads
the conta past the cache (section 5, step 4), so a push made right after a tabela re-point is priced
from the NEW tabela.

Costs: 1 conta read, one masked `getAll` of the selection, one family query per selected root, one
link listing and one enqueue per target (34 s worst case, `prazos.test.ts`).

### "Atualizar preços": `POST …/conta/[id]/preco/atualizar`

Body `{ permitirBaixar? }`, strict; an empty body is a 400. In order: caller, id, body, price valve,
Cloud Tasks valve, region — zero reads so far — then:

| step                  | reads                           | refusal                                                            |
| --------------------- | ------------------------------- | ------------------------------------------------------------------ |
| the conta, uncached   | 1                               | 404; 409 inactive, no normal tabela, no depósito (a run needs one) |
| the reconcile lease   | 1, masked                       | 409 `LI_RECONCILE_EM_ANDAMENTO` with the running `execucaoId`      |
| `slot-preco`          | 1, masked                       | none: an absent or malformed instant fails open                    |
| the avisos it answers | 1 or 2, masked, only in a drain | 409 `LI_PRECO_DRENANDO` with the time, rounded up to the minute    |
| ONE enqueue, no delay | 0                               | 503 (the valve closed meanwhile); 500 (unknown outcome: repeat)    |

The 202 names ONE full reconcile run — every active conta with a depósito, stock included when the
functions codebase has it on — whose first slice carries `precoSolicitado { contaId, permitirBaixar }`.
For that conta alone the run skips the mass gate, the drain and the 12 h horizon, and its sends are
`atualizacao` with that `baixar` (section 19). The read switch is reported, not a gate: the run's
ERP side works with it off.

- **The run id**: `estoque-reconcile-preco-<ms of the minute>-<b|n>-<16 hex of sha256(conta)>`. A
  double click is one task; another conta, the other choice, the next minute and the stock button
  of the same minute are other runs.
- **The drain**. The slot is one GLOBAL instant and does not say whose sends are queued. A second
  run would queue another copy of the same sends: load and latency, never a wrong price (each send
  derives its own when it runs). So a future instant refuses — unless an OPEN aviso of THIS conta
  tells the operator to make this very request: `divergencia-em-massa` always,
  `lojaIntegradaPrecoNaoBaixado` only with the lowering box ticked.
- **What closes that door again** (`../estoque/reconcile/fimPrecoReconcile.ts`). A run let through
  resolves the row that let it through: on a finished read as ever, and, for the run's REQUESTED
  conta once it queued sends, on an unfinished one too. A request that had something to send and
  queued NONE (a queue refusal, the closed enqueue valve, the attempts or the slot exhausted, every
  candidate outside the canary list or refused by the task's schema, the conta unavailable at the
  queue phase, or that phase never started for it) answers nothing and leaves the row open, so the
  next try still passes. And a drained night leaves NaoBaixado as it was: the lowerings it would
  count may be the ones still queued. So one drain takes at most one unticked and one ticked pass
  that queued a send per conta. For a conta re-pointed during the drain that count starts over: its
  own run is exempt from the drain (section 20) and may raise either row again, and the old tabela's
  queued sends are dropped (`tabela-mudou`).
- **The copy** speaks of this request and of this backend only: never of what the functions
  codebase will send, nor of what another request, a push or a price event may lower.

### A lost request

Another run can take the lease between the route's read and the first slice; that slice then drops
(`ocupado`). Nothing stores or retries the request — the other run holds the lease to its end — and
`despachoReconcile.ts` writes ONE WARNING instead of the INFO:
`[loja-integrada/preco] reconcile pedido de atualização de preços descartado`, `motivo:
'pedido-de-preco-perdido'`, `causa: 'outra-execucao'`, `emCurso` naming the run. No aviso is raised.
The operator's way out is to ask again once that run ended. The likeliest sequence: save a
tabela re-point, then click — the save starts a `tabela` run of its own (section 20), and a click
before that run takes the lease gets a 202 and is then dropped.

Two more causas carry the same motivo, at most ONE line with it per slice:

- `preco-inativo`: a functions codebase whose price valve is off or whose clear forma does not read;
- `conta-fora-da-execucao`: between the route's read and the take the conta was deactivated or lost
  its depósito (the run does not hold it, or holds no conta at all), or it lost its normal tabela
  (the run holds it and does not price it). When the run holds other contas but not this one, the
  line keeps its own text, `… para conta fora da execução — ignorado`. Fix the conta, then ask
  again.

Not lost, so no WARNING: the running chain carries this very request — the same conta and lowering
choice, its price arm still carried, the conta in the run. Two clicks in different minutes do that
when the first slice waits behind another task of the reads queue: the second one's INFO says
`mesmoPedido: true`.

A request the take accepted can still be lost with its run: released on the queue's last attempt
(the ERROR names the conta, `precoSolicitadoConta`) or by the enqueue valve closed at a hand-off, or
left to its lease's expiry. The next nightly is no replacement — it is held by the mass gate and
never lowers — so the operator asks again.

Noise: a late duplicate delivery of a finished request, met by another running chain, writes the
line too, and a `preco-inativo` one repeats on a redelivery.

### Residuals

- A run whose price arm failed after some batches, or whose chain was abandoned before the price
  end, leaves its row open: a further click passes the drain and adds a copy (repeated, it can hold
  keys early as `nao-converge`, until the store changes).
- A NIGHTLY part read that queued sends under the gate leaves an older open row open: one more copy
  of at most the gate's share.
- Under a canary list that names only SOME of the conta's candidates, a request that queued at least
  one of them closes the rows; the next nightly with no drain raises them again.
- A requested conta with more differing children than its root's byte cap holds
  (`candidatosDescartados` above 0 in its `ultimoReconcilePreco`, `descartados` in the line
  `fila de preço da conta`) queues the rows that fit, the most under-priced first, so LOWERINGS are
  the part left out first. Its end still closes the two rows: a repeat during the drain would queue
  the same rows again. Ask again once the drain has ended (the route accepts it then, open aviso or
  not); otherwise the next nightly with no drain sends what it may of the rest, or raises the rows
  again.
- A batch reserves its instants BEFORE it enqueues, so a request that queued nothing can leave the
  slot in the future. With no open row asking for it, the next try is refused until the stated time.
- A re-pointed conta with no open row is refused during a drain in two cases: its automatic
  `tabela` run never reached its price end (the next nightly exempts the conta), or that run's store
  read did not finish (the conta is then drained until the stated time).
- One conta's long requested drain refuses another conta that has no open aviso asking for its
  request, until the stated time; the per-produto push is the way around.
- During a drain a NEW refused lowering is reported only after the drain.
