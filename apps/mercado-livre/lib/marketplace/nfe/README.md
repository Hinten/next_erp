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
- `notaNoEnvio.ts` — which note ML already holds for a shipment
  (`GET /shipments/{id}/invoice_data`), compared by chave.
  ⚠️ `invoice_pending` does not mean "ML has no note": ML can accept one and keep
  the shipment there for hours. The upload task asks before every POST and ends as
  `ja-enviado` / `nfe-ja-no-ml`; the label route answers
  `ML_ETIQUETA_EM_PROCESSAMENTO`, on which the browser does not re-send.
  A failed question falls back to sending. To look at one order (read-only):
  `pnpm --filter @delfrance/mercado-livre-app inspect:nota-envio --project <id> --pedidoId <id>`.
- `mlNfeUploadTasks.ts` — the task-queue scheduler (`scheduleTime` optional). No direct test sibling;
  covered by `enviar-nfe/route.test.ts`.
