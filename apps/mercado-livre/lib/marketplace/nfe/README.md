# nfe — NF-e upload to ML

Sending an approved production sale NF-e XML to Mercado Livre for an order that requires one.
NF-e _generation_ is a different app entirely (`apps/nfe`); this is only the
upload leg.

- `nfeUpload.ts` — the upload itself and `shouldUploadForPedido`.
  The trigger and manual resend use `decideNfeSaleUploadDispatch` from
  `@delfrance/schemas` before reading the pedido. The task checks the sale
  purpose again against the NF-e it reads for the upload.
  ⚠️ Stamps `freteInicial.estado = "error"` after an attempt through a
  monotonic **µs** watermark, so the stamp can only move forward.
  ⚠️ A shipment ML holds for a later day (`pending`/`buffered`, an order
  checked out early) cannot take the invoice yet: the task re-schedules itself
  for `lead_time.buffering.date` + 5 min (`horarioDoReagendamento`) instead of
  burning its retries. The label route answers `ML_ETIQUETA_AGENDADA` with the
  same release time, read through the one shared reader `liberacaoDoEnvio`.
  ⚠️ From 01/01/2027 Flex / Turbo / ME1 take the NF-e without
  `invoice_pending` (`importaNfeSemInvoicePending`, ML's new import flow): the
  task uploads them in `handling` / `ready_to_ship` after asking ML what the
  shipment already holds, since no status gate deduplicates them.
- `mlNfeUploadTasks.ts` — the task-queue scheduler (`scheduleTime` optional). No direct test sibling;
  covered by `enviar-nfe/route.test.ts`.
