# devolucoes/ — "Auditar devolução no marketplace" (Mercado Livre)

When a devolução is created under an operação with `auditarDevolucaoMarketplace`
on and linked to an origin pedido this channel imported, the ERP asks Mercado
Livre about the ORIGIN sale: were fees charged (or refunded) because of the
return, and did it count against the seller's reputation?

This folder is the channel's ONLY contribution. Request validation, the
watermark-guarded write, the aviso and the sweep query are the shared core,
`@delfrance/data/admin/auditoria-devolucao`; the stored block and its verdict
enums are `@delfrance/schemas` (`auditoriaDevolucao.ts`).

| File                     | Owns                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `auditoria.ts`           | The PURE verdict builder — claims, reputation answers, returns, billing lines → the check's result.      |
| `auditoriaLeitura.ts`    | The I/O reader (`ler(alvo)`): order ids, claims, per-claim reads, billing; failure → `motivo` codes.     |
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

## Capturar as respostas reais (`capturar:auditoria-devolucao`)

Every wire shape above is still a MOCK. This script is how a human captures the
REAL responses of exactly the requests the audit makes, for 2–3 real returned
sales, so the schemas, the billing-line classifier and the mocks can be compared
with MLB. ⚠️ **A human runs it, never an agent** (root `CLAUDE.md` rule 8): it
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
  `capture:fixtures`). On disk, in `<pasta>/<nome>/`: one file per request with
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
