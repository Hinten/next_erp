# claims — claims & mediations

One ML claim becomes an Incidente on the pedido, plus a chat Conversa and its
Mensagens, at the **byte-exact legacy doc ids** so re-processing a claim the
Flutter app already imported updates those docs instead of forking them
(Step 14 + #768).

⚠️ **The Incidente and the Conversa are gated differently, and that asymmetry is
the design.** The incidente is pedido business history and is written for every
claim; the conversa is a surface an attendant answers in, so it is created and
kept answerable only while a `send_message_to_*` action survives.

⚠️ **Coupled with `chat/` in both directions** — `chat/` imports `claimIds.ts`
and `claimActionability.ts`; this folder imports `chat/mensagemProvisoria.ts`.
That is a property of today's code, not an accident of this layout.

- `claimImport.ts` — the `claims` topic handler. The CONVERSA is tier-2 guarded
  in **ms** on `ultimaModificacaoIntegracao`; the gate is `>=`, not `>`.
- `claimIncidenteTx.ts` — the INCIDENTE write (#1772): one transaction, tier-2
  guarded in **µs** on `relogioProvedorUs` (the field Shopee's returns already
  use). Older ⇒ nothing, equal ⇒ only if the content differs, newer ⇒ write
  and advance. ⚠️ Never `ultimaModificacao` — operators stamp wall-clock µs
  there. Before it, a stale `opened` snapshot landing last reopened a closed
  claim and re-blocked the pedido.
- `claimMapping.ts` — pure Incidente / Conversa / Mensagem builders.
- `claimIds.ts` — deterministic digest ids. **Also used by `chat/`** for
  questions and post-sale messages.
- `claimCliente.ts` — stamps `idMercadoLivre` on the cliente when absent, so the
  cliente a pre-sale question created and the one the order created converge.
  Fill-only-when-absent; a disagreeing stored id is logged for a human.
- `claimDevolucao.ts` — the codes on the claim's RETURN label. ML has no lookup
  from a return shipment to its order, so the last step of the import reads
  `GET /post-purchase/v2/claims/{id}/returns` and adds every `shipment_id` and
  `tracking_number` to `incidente.codigosDevolucao`, which the pedidos search
  reads. Tier 0: `arrayUnion` only, so no delivery can lose a code. ⚠️ Keep it
  LAST on both exits: the endpoint answers 429 often, and that fails the delivery
  on purpose so the queue retries it.
- `codigosDevolucaoRetroativo.ts` — the same for claims imported before that. See
  the runbook below.
- `claimAttachments.ts` — downloads and caches a claim message's attachment.
- `claimActionability.ts` — pure: what the seller can still do on a claim.
- `claimResolve.ts` — reads one claim and RESOLVES it (#364): the domain half of
  the two `/reclamacao/*` routes, and the first caller `respondIncidentMl` has
  ever had. Deliberately holds **no** `db` handle — `claimImport.ts` stays the
  single writer of incidente state, so a resolução cannot be written from here.

## Runbook: return codes of older claims

A claim imported before the importer saved return codes gets them only when ML
sends another notification for it. `scripts/codigos-devolucao.ts` fills the rest.

Before it: the three `incidentes` indexes that end in `__name__`
(`codigosDevolucao`, `resolucao.frete.codRastreio`,
`resolucao.frete.codigoDevolucao`) must be **READY**.

It needs the production ML application's credentials in the shell, exactly as in
[`pedidos-a-despachar/README.md`](../pedidos-a-despachar/README.md) → "Running it".

```powershell
# 1. Dry run: lists each return with its pedido and codes
pnpm --filter @delfrance/mercado-livre-app devolucoes:codigos --project <project-id> --dias 60

# 2. Save them
pnpm --filter @delfrance/mercado-livre-app devolucoes:codigos --project <project-id> --dias 60 --apply
```

Options: `--conta <integracao-id>` (repeatable), `--dias <n>` (1–60, by the
claim's opening date), `--help`. Without `--apply` no incidente changes, but an
expired token is still refreshed and saved, as in any other ML call.

| Outcome         | Meaning                                                             |
| --------------- | ------------------------------------------------------------------- |
| `a-gravar`      | Dry run only: `--apply` would add these codes.                      |
| `gravado`       | Codes added.                                                        |
| `sem-mudanca`   | The incidente already has them all.                                 |
| `sem-codigo`    | ML has the return, but none of its shipments carries a code yet.    |
| `sem-pedido`    | The sale is not in the ERP.                                         |
| `sem-incidente` | The sale is, the claim is not. It is reported, never created here.  |
| `falha`         | ML did not answer for this claim. The run goes on and exits with 1. |

Running it again is safe: codes are only added. Run it again too for a
`tracking_number` that ML filled in later without a notification. The evidence
file, `apps/mercado-livre/out/<stamp>-codigos-devolucao-mercado-livre[-dryrun].jsonl`,
holds claim ids, pedido ids and shipment codes, no buyer data.
