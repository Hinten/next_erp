# devolucoes/ — "Auditar devolução no marketplace" (Mercado Livre)

When a devolução is created under an operação with `auditarDevolucaoMarketplace`
on and linked to an origin pedido this channel imported, the ERP asks Mercado
Livre about the ORIGIN sale: were fees charged (or refunded) because of the
return, and did it count against the seller's reputation?

This folder is the channel's ONLY contribution. Request validation, the
watermark-guarded write, the aviso and the sweep query are the shared core,
`@delfrance/data/admin/auditoria-devolucao`; the stored block and its verdict
enums are `@delfrance/schemas` (`auditoriaDevolucao.ts`).

| File                  | Owns                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `auditoria.ts`        | The PURE verdict builder — claims, reputation answers, returns, billing lines → the check's result.   |
| `auditoriaLeitura.ts` | The I/O reader (`ler(alvo)`): order ids, claims, per-claim reads, billing; failure → `motivo` codes.  |
| `auditoriaSweep.ts`   | The daily re-check core (`reconferirAuditoriasDevolucaoMercadoLivre` in `functions/` is the wrapper). |
| `auditoriaDeps.ts`    | `FieldValue.increment` + "now" in µs for the core — built per check (it is also the watermark).       |
| `rotaAuditoria.ts`    | Body parse + no-store responder shared by the two routes under `app/api/…/devolucao/auditoria`.       |

## Traps

- ⚠️ **Verdict honesty.** A 401/403, a 404 on an unconfirmed endpoint or a 5xx is
  `desconhecido` with a `motivo`, never `nenhuma` / `naoAfetada`. Absence of
  evidence (no claim, no billing line yet) is `pendente`, and so is a FAILED
  per-claim read (return or return-cost): only a 404 reads as "there is none".
- ⚠️ The origin's `numero` may be a PACK id: order ids come from the
  `pedidos/{id}/orderML` mirror's doc ids.
- ⚠️ Mercado Pago `shipping_return` / `reserve_for_bpp_shipping_return` are
  HOLDS, never fees — and never "none" either: a hold with no return charge
  keeps the fee half `pendente`.
- ⚠️ No wire shape here has been captured from a real MLB response yet
  (`affects-reputation`, returns v2, `return-cost`, billing order details). Every
  fixture is a mock; billing lines are classified by `detail_type` (CHARGE/BONUS)
  plus a narrow return-related label match, because no MLB sub-type list for
  returns is published. Re-check the classifier against the first capture.
- Billing needs the ML app's **"Faturamento"** functional permission (DevCenter);
  without it the fee half reads `sem-permissao-faturamento`.
