# devolucoes/ — "Auditar devolução no marketplace" (Mercado Livre)

When a devolução is created under an operação with `auditarDevolucaoMarketplace`
on and linked to an origin pedido this channel imported, the ERP asks Mercado
Livre about the ORIGIN sale: what did ML charge the seller on this returned sale,
what did it give back, and did it count against the seller's reputation?

`tarifas.itens` carries two kinds of money, told apart by `fonte`
(`FONTE_AUDITORIA_ML` in `auditoria.ts`): `billing` — a charge the RETURN caused
(`CDSDB` "Tarifa de devolução") — and `venda-nao-estornada` — a fee of the SALE
that ML did not give back after a total, refunded return. `estornadas` lists
every credit (BONUS) ML posted.

This folder is the channel's ONLY contribution. Request validation, the
watermark-guarded write, the aviso and the sweep query are the shared core,
`@delfrance/data/admin/auditoria-devolucao`; the stored block and its verdict
enums are `@delfrance/schemas` (`auditoriaDevolucao.ts`).

| File                     | Owns                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `auditoria.ts`           | The PURE verdict builder — claims, reputation answers, returns, billing lines → the check's result.      |
| `auditoriaLeitura.ts`    | The I/O reader (`ler(alvo)`): order ids, claims, per-claim reads, billing; failure → `motivo` codes.     |
| `escopoAuditoria.ts`     | PURE: which ML orders of the sale this devolução returns, and which claims are another order's.          |
| `auditoriaSweep.ts`      | The daily re-check core (`reconferirAuditoriasDevolucaoMercadoLivre` in `functions/` is the wrapper).    |
| `auditoriaDeps.ts`       | `FieldValue.increment` + "now" in µs for the core — built per check (it is also the watermark).          |
| `rotaAuditoria.ts`       | Body parse + no-store responder shared by the two routes under `app/api/…/devolucao/auditoria`.          |
| `capturaAuditoriaCli.ts` | The tested half of `capturar:auditoria-devolucao` — the READ-ONLY capture of the real responses (below). |

## Traps

- ⚠️ **Verdict honesty.** A 401/403, a 404 on an unconfirmed endpoint or a 5xx is
  `desconhecido` with a `motivo`, never `nenhuma` / `naoAfetada`. Absence of
  evidence (no claim, no billing line yet) is `pendente`, and so is a FAILED
  per-claim read (return or return-cost): only a 404 reads as "there is none".
- ⚠️ The origin's `numero` may be a PACK id: order ids come from the
  `pedidos/{id}/orderML` mirror's doc ids.
- ⚠️ **An audit is about the RETURNED ITEMS, not the sale** (`escopoAuditoria.ts`).
  A pack holds several ML orders and the buyer may return them one at a time, each
  as its own devolução; reading every order put the sale's total on each of them.
  Each returned line is placed on its order by recomputing the import's
  `makeItemEnsureUniqueId` from the mirror, and only those orders' claims and billing
  are read. **Narrowing must be proven**: a line that matches nothing, an unreadable
  mirror, the same listing or produto in two orders, or a devolução of several sales
  reads the whole sale. The block's `escopo` says which (`pedidos` / `venda`;
  `null` = checked before it existed) and the web warns about repeated amounts on
  anything but `pedidos`. A claim is dropped only when its return (or, without one,
  its own `resource`) names OTHER orders of this sale; an unplaceable one is kept, and
  one left out while its return could not be read marks the claim set incomplete. All
  the sale's orders are searched for claims, since a sibling's return may cover ours.
  - Limits: two devoluções that split the units of ONE ML order both get that order's
    amounts (the web says so when it has both audits), and it is not confirmed that ML always bills `CDSDB` on the returned
    item's own order.
- ⚠️ Mercado Pago `shipping_return` / `reserve_for_bpp_shipping_return` are
  HOLDS, never fees — and never "none" either: a hold with no return charge
  keeps the fee half `pendente`.
- ⚠️ **What the real MLB responses showed** (read-only captures of three returned
  sales, December 2026 — the tests use MOCKS shaped like them, never the captures):
  - **Billing lines are linked, not labelled.** Every line is `CHARGE` or `BONUS`
    with a POSITIVE `detail_amount`, a short `detail_sub_type` code and a
    Portuguese `transaction_detail`. A `BONUS` carries `charge_bonified_id` = the
    `detail_id` of the CHARGE it cancels. Seen: CHARGE `CVVML` "Custo por vender
    no Mercado Livre", `CVVPRC` "Custo por cobrar no Mercado Pago", `CVVFN` "Taxa
    de parcelamento", `CXDE` "Tarifa de envio extra ou intermunicipal", `CDSDB`
    "Tarifa de devolução"; BONUS `BVVML`, `BVVPRC`, `BVVFN`, `BXDE`
    ("Cancelamento do/da …"). The first classifier looked for "Tarifa de venda" in
    the label, matched none of them, and so never listed a refund. Lines are now
    classified STRUCTURALLY: a BONUS is a refund; a CHARGE named by some BONUS is
    given back; an un-cancelled `CDSDB` (or return-related label) is the return's.
  - **A refunded fee can be charged AGAIN.** ML cancelled a sale's `CVVML` /
    `CVVPRC` at refund time and later posted NEW `CVVML` / `CVVPRC` charges with
    no BONUS — real money kept, so they are items (`venda-nao-estornada`). A
    sale's `CXDE` was also left un-cancelled after a total return.
    ⚠️ Open question: that claim closed with `resolution.applied_coverage: true`
    (ML's coverage applied), so the re-charge may be ML taking its fees back from
    sale money its coverage paid the seller rather than a loss the return caused.
    The decision stands (it is listed), but such a kept fee's label carries
    `NOTA_COBERTURA_ML_APLICADA`, telling the operator to check the Mercado Pago
    statement first.
  - **BONUS amounts are netted, not assumed.** Every real BONUS equalled its
    CHARGE, but the builder subtracts the BONUS lines naming a CHARGE from its
    amount and lists any positive remainder under the CHARGE's code — a partial
    bonification never hides the kept rest.
  - **Total vs partial lives in the return.** v2 returns carry `orders[]` with
    `total_quantity` / `return_quantity` as decimal STRINGS (`"1.0"`); `subtype`
    was `return_total` or `null`; `shipments[].type` was `return` or
    `return_from_triage`; `status_money` `refunded`. On an order returned in part the
    kept fees are the un-returned part's, so `venda-nao-estornada` is never added for
    it — only the return's own charges. `subtype: return_partial` speaks for the whole
    return, so it counts only when `orders[]` does not answer per order. A pack sibling no refunded return covers keeps
    its fees out of the audit too.
  - **Wait for the return to CLOSE, not just the refund.** ML posted the BONUS
    lines minutes after the return charge, on the claim's resolution — but the
    sale-fee RE-CHARGE came days later, on the day the return's own `date_closed`
    was set. So a return counts as settled only once `date_closed` is set (on top
    of every claim closed, every return read, none `retained`). An un-cancelled
    sale fee before that, or with the coverage unreadable, keeps the fee half
    `pendente` (with the items known so far) — `cobradas` is final in the shared
    fold, so a premature one would never record what posts next.
  - **Kept sale fees alone do not settle the return's own charge.** With only
    `venda-nao-estornada` items, a return cost ML quotes but has not billed, a
    failed return-cost read or a Mercado Pago return hold keeps the verdict
    `pendente` — the `CDSDB` may still post.
  - **Rate limits are common.** The v2 returns GET answered
    `429 too_many_requests_error` in half the reads of one capture, and billing
    once answered a `400 BAD_REQUEST_ERROR` whose message ends in `[429]` (an
    upstream rate limit). The reader retries both (3 retries, 1 s / 2 s / 4 s or a
    numeric `Retry-After` capped at 10 s, at most 15 s of pauses per check — which
    keeps the daily sweep inside its 120 s tail); still limited ⇒ `erro-do-canal`.
  - Confirmed as documented: `affects-reputation` is
    `{affects_reputation: affected | not_affected, has_incentive: false,
due_date: null}` on MLB; `return-cost` is `{currency_id, amount}`; the claims
    search `resolution` carries `reason`, `benefited`, `closed_by`,
    `applied_coverage`. Billing's envelope is
    `{offset, limit, total, last_id, results, errors}`, each result
    `{order_id, payment_info, sale_fee, details}` — only `results[].details[].charge_info`
    is read.
- Billing needs the ML app's **"Faturamento"** functional permission (DevCenter);
  without it the fee half reads `sem-permissao-faturamento`.

## Capturar as respostas reais (`capturar:auditoria-devolucao`)

This script is how a human captures the REAL responses of exactly the requests
the audit makes, for 2–3 real returned sales, so the schemas, the billing-line
classifier and the mocks can be compared with MLB (the first such comparison is
the "What the real MLB responses showed" trap above). ⚠️ **A human runs it, never an agent** (root `CLAUDE.md` rule 8): it
reads the PRODUCTION account. The code is `capturaAuditoriaCli.ts` (pinned by its
test over a stubbed `fetch`) and `scripts/capturar-auditoria-devolucao.ts`.

Create the folder first (e.g. `C:\capturas-ml`, outside every checkout), then run
it as ONE line — the same line works in PowerShell, cmd and Git Bash:

```text
pnpm --filter @delfrance/mercado-livre-app capturar:auditoria-devolucao --project <id> --integracao <id> --pedido <id da venda de origem> --pasta "C:/capturas-ml" --nome devolucao-1
```

⚠️ Keep `--pasta` QUOTED and on the same line: a `\` line continuation is not one
in PowerShell or cmd, and Git Bash turns an unquoted `C:\capturas-ml` into the
drive-relative `C:capturas-ml`, which the path guard refuses.

- **Env** — the repo-root `.env.local` (the script runs under `dotenv -e
../../.env.local`): the production service account
  (`FIREBASE_SERVICE_ACCOUNT_PATH` or `FIREBASE_SERVICE_ACCOUNT`, whose
  `project_id` must equal `--project`) and the PRODUCTION ML app's
  `MERCADO_LIVRE_CLIENT_ID` + `MERCADO_LIVRE_CLIENT_SECRET` — required even when
  the stored token is still valid (the channel context is built with them; a
  missing one stops the run before any request). Nothing else; the token is the
  conta's own, read through `loadMercadoLivreContext`.
- **Args** — `--project` (required, never inferred); `--integracao`, the ML conta;
  `--pedido`, the doc id of the ORIGIN pedido (the sale that was returned — no
  devolução is needed); `--pasta`, an EXISTING folder given as an ABSOLUTE path
  OUTSIDE every checkout (checked as typed and behind junctions, before any
  credential is read); `--nome`, `[a-z0-9-]{1,40}`, the subfolder it creates
  exclusively (an existing one is refused — never overwritten).
- **What it reads** — Firestore: the origin pedido, the integração, the
  `orderML` mirror and the pedido's incidentes (the same checks
  `carregarAlvoAuditoria` makes on the origin). Mercado Livre: ONLY `GET` on the
  six audit paths (claims search, claim, affects-reputation, v2 returns,
  return-cost, billing order details) at `api.mercadolibre.com`, with
  `redirect: 'error'`. Anything else is refused by the guard before it leaves and
  reported (once, with the client's retry attempts counted). A redirect is
  refused by `fetch` itself — it REJECTS, like a network failure — and both are
  recorded by the guard and reported under "Sem resposta" with a cause code
  (`redirecionamento-recusado`, `ECONNRESET`, …): no file, exit `1`.
- **What it writes** — nothing to Mercado Livre and nothing to Firestore (never
  the core's writers or an aviso). ⚠️ ONE honest exception: an EXPIRED token is
  refreshed and the rotated credential persisted (the shared one-wins path, as in
  `capture:fixtures`), and a token ML refuses is marked expired, so the next call
  refreshes it. On disk, in `<pasta>/<nome>/`: one file per request with
  the bytes ML sent — `NN-<leitura>.json`, `NN-<leitura>.<status>.json` for any
  non-200 (a 403 on billing or affects-reputation is DATA and is saved too) —
  plus `requisicoes.json` (which request produced which file) and
  `veredito.json` (`resultado`: the builder's output; `blocoQueSeriaGravado`: the
  fold the core would store on a first check made now).
- **What it prints** — one line per request (template path with `{id}`, status,
  file), a sentence for each 401/403/404 (`faturamento: 403 → app sem a permissão
Faturamento`), and for every 2xx whether the client's OWN schema accepts the
  saved body (`esquema: ok`, or `esquema: REJEITADO (campos: …)` with field paths
  only) — the reader folds a refused body into `erro-do-canal`, so a `200` next
  to `erro-do-canal` IS schema drift, and a drift on claims search or claim also
  means that claim's per-claim reads were never made. Then the verdict's enums
  and cent total. Never a URL, query, token, body or buyer datum. Exit `0` only
  when nothing was blocked, no request went unanswered and every file was saved
  (a schema refusal is still `0`: that body is exactly what we wanted).
- **What to send back** — ONLY the folder path. The files hold real buyer data:
  never paste them into an issue, a PR or a chat, and never put them in the repo.

## The consulta — a sale with no devolução in the ERP

A claim reaches the ERP by itself, while the devolução pedido is a person's step
that may come days later. `devolucao/auditoria/consulta` asks ML about the sale
alone: the same reader and verdicts, over the whole sale (there is no devolução to
narrow a pack by), and it **stores nothing** — no incidente, no aviso, no re-check.
The stored audit still starts with the devolução, so one return never has two.

`temDevolucao` decides between "here is what ML shows" and "ML shows none" (422
`sem-devolucao-no-canal`). `false` needs a complete claim search over order ids the
`orderML` mirror confirms. An incomplete search is `null`, and so is one by `numero`
(no mirror): on a pack sale that is the PACK id, so no real order was asked about.
The window then says a return was not confirmed, and hides a half that is only waiting.
