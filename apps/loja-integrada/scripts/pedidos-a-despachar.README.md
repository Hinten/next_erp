# `pedidos:a-despachar`: bring in the orders still waiting to ship

A one-time script for the days around the cutover. It lists the Loja Integrada orders that are
paid and not shipped yet, and imports each one into the ERP (or updates it), so operators can
ship it from here. The shell is
`pedidos-a-despachar.ts`; the logic is `lib/lojaIntegrada/pedidos/pedidosADespachar.ts` (pure)
and `pedidosADespacharExecucao.ts` (I/O).

⚠️ It calls the real Loja Integrada API with each conta's saved token. Agents never run it
against a real project (root `CLAUDE.md` rule 8): the store owner does.

## What "a despachar" means

An order whose situação codigo is `pedido_pago`, `faturado`, `em_producao` or
`pedido_em_separacao`: paid, and not shipped yet. Codigos are matched exactly.

Left out on purpose:

- `pronto_para_retirada`: the buyer collects at the store, so there is nothing to dispatch;
- `pagamento_em_disputa`: a disputed payment must not ship;
- `pedido_enviado`, `pedido_entregue`: already shipped;
- the unpaid codigos (`pedido_efetuado`, `aguardando_pagamento`, `pagamento_em_analise`) and
  every cancellation or reversal.

The search is the poller's own: `GET /v1/pedido/search/?since_atualizado=…`, orders MODIFIED in
the last `--dias` days (default 15, at most 60), in São Paulo time. An order paid earlier and not
touched since falls outside the window: widen `--dias`.

## What a run does

1. For each active conta (or each `--conta`), in name order: the context loader (read switch,
   conta, saved credential), then the search, every call paced 2 s apart. Read-only.
2. The plan: each row classified, its pedido id derived (`idPedidoLi`, the importer's own),
   the existing pedidos read by id. It prints, per conta, how many orders it found, how many
   are to dispatch, how many pedidos it would create and how many it would update, and why the
   rest were left out.
3. With `--apply`, each order to dispatch goes through the order notification pipeline
   (`criarPipelineLi(...).handleTask`), the same entry the reads queue and the panel's manual
   import use. So `importarPedidoLi` stays the only writer of a Loja Integrada pedido. The task is
   `origem: manual` with no request id, attempt 0:
   - the situação history is read strictly first; only if it has a hole is the order imported
     again at once in the degraded mode the queue reaches on its third attempt;
   - the outcome is tallied as `criado`, `atualizado`, `sem mudança`, `ignorado` or `falha`.
     `ignorado` covers `obsoleto` (the stored pedido is newer, so nothing is written), `hub`,
     `adiado/<motivo>` (written as a `deferred` row in `notificacoesLojaIntegrada`, which the
     daily sweep and a token save re-drive) and the parked refusals;
   - a transient failure (429, 5xx, network, a paid order with no CEP, a lost batch
     precondition, gRPC) is a `falha` with its error class. Nothing is persisted for it: run
     the script again;
   - our own misconfiguration (`LiConfigError`) or an unknown error aborts the run. The
     evidence file then ends with `aborted`, and the run can be repeated.

## Idempotent and re-runnable

- The pedido id is the importer's deterministic digest of the conta and the numero, so a
  re-run finds the same pedido.
- The importer keeps its watermark: an order already imported answers `sem-mudanca` (nothing
  new) or `obsoleto` (the stored pedido is newer). Neither writes.
- A `deferred` or `parked` row has the id `<conta>:<numero>:manual:-`, and a re-run's create
  ignores an existing one.
- Running beside the deployed poller or reads queue is safe: the importer writes the pedido
  and its pagamentos in one batch under preconditions and re-derives when it loses.

## Before running

- The target project's service account: set `FIREBASE_SERVICE_ACCOUNT_PATH` (or
  `FIREBASE_SERVICE_ACCOUNT`) in the shell. A value set in the shell wins over `.env.local`.
  `--project` must equal the service account's `project_id`, or the script refuses.
  The database is `default`: leave `FIREBASE_DATABASE_ID` unset.
- `LOJA_INTEGRADA_CHAMADAS=on` in this shell, for this run only. The dry run needs it too,
  because it reads Loja Integrada. Without it the script stops before touching anything.
- No other secret. The Personal Token is read per conta from Firestore
  (`integracao/{id}/credenciaisLojaIntegrada/current`). A conta without one is reported
  (`LiCredencialAusenteError`): save the token in the conta's panel first.
- Time: about 2 s per search page of 50 orders, and at least two paced calls per order on
  `--apply` (the detail and its situação history), so about 4–6 s per order.

## Commands (PowerShell, from the repository root)

Set the environment for this shell only:

```powershell
$env:FIREBASE_SERVICE_ACCOUNT_PATH = '<path-to-the-service-account.json>'
$env:LOJA_INTEGRADA_CHAMADAS = 'on'
```

**Step 1, dry run.** It reads Loja Integrada and writes nothing. Add `--conta <integracao-id>`
(repeatable) for some contas only, and `--dias <n>` for another window.

```powershell
pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id>
```

**Step 2, review** the console summary and
`apps/loja-integrada/out/<stamp>-pedidos-a-despachar-loja-integrada-dryrun.jsonl`.

**Step 3, apply.**

```powershell
pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id> --apply
```

**Step 4, dry run again.** Every order that was imported now counts under `atualizaria`, and
`criaria` is 0 except for an order the apply ignored or failed.

```powershell
pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id>
```

**Step 5, close the read switch** in this shell:

```powershell
Remove-Item Env:LOJA_INTEGRADA_CHAMADAS
```

## Output

- stdout: the definition, the window, one line per conta
  (`conta <id>: N encontrados · M a despachar (P pedidos) · criaria C · atualizaria U · fora: …`),
  with `--apply` one more (`criados … · falhas …`), and the totals. A conta that could not be
  read prints `NÃO LIDA (<class>)` plus what to do.
- stderr: the context's per-call JSON lines (redacted, `fluxo: pedidos-a-despachar`) and the
  importer's own lines (ids and counts).
- `apps/loja-integrada/out/<ISO stamp>-pedidos-a-despachar-loja-integrada[-dryrun].jsonl`
  (gitignored) holds the `contas`, `plano`, `resultado` and `conta-erro` lines, then
  `concluido` or `aborted`. It has ids, counts, codigos and error classes, never a buyer's
  data. Keep it on the machine.
- Exit code 1 when the arguments are refused, the read switch is off, a conta could not be
  read or an import failed. Otherwise 0, and `--help` exits 0 too.

## Decisions (for review)

- `pronto_para_retirada` and `pagamento_em_disputa` are left out (above).
- The search has no situação filter: one search by modification time, classified here. That
  is the filter the owner's captures confirmed, and the platform orders its rows by numero,
  so nothing relies on order.
- A 401/403 during the SEARCH is reported, and the conta is not parked: parking is the
  poller's and the importer's job. A 401 during an import parks the conta, as the pipeline
  always does.
- Attempt 0, so a transient failure leaves no `failed` row for the hourly sweep. The run's
  own `falha` line is the record, and a re-run retries it.
- `origem: manual` with no request id: no `importacoesManuaisPedidoLojaIntegrada` request
  document is created, so the panel's manual-import status does not show these imports.
