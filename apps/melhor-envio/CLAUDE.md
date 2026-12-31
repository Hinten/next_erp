# apps/melhor-envio — CLAUDE.md

API-only Next.js app for the **Melhor Envio** freight integration. Split out of
`apps/integrations` (since deleted, #2264) so its logs and deploy are isolated.
Runs on `:3005` in dev; deploys to its own Firebase App Hosting backend.

## What lives here

- `app/api/freight/melhor-envio/{oauth/start,calculate,conta,agencias,servicos,situacao-etiqueta,comprar,imprimir,rastrear}/route.ts`
  — authenticated (Bearer ID token → `PERM.frete`) routes the apps/web browser calls.
  `servicos` lists the account's carrier services for the service picker of a
  sales channel's freight mapping; it refuses an `intFreteId` that is not one
  document id (400), and reads Melhor Envio with `listServices({ estrito: true })`,
  so a 2xx that is not a list is a 502, never an empty list.
- `app/api/internal/atendimento/cotar/route.ts` — the quote of `calculate`, for the AI
  attendant of `apps/whatsapp` (ADR 0017). ⚠️ No user: the caller sends a Google ID token of
  its service account, minted for this URL (`urlCotacaoInterna`, shared with the caller), and
  the account must be in `ATENDIMENTO_IA_SERVICE_ACCOUNTS`. Read-only; closed when unset.
- `app/api/oauth/melhor-envio/callback/route.ts` — the OAuth redirect target (no
  Bearer; the signed `state` is the trust anchor) → verify → **redeem the attempt**
  → exchange → persist. ⚠️ **#1034**: verifying the HMAC is not enough — it proves
  integrity, not freshness-of-use, so a captured `state` used to be replayable for
  the whole 10-minute window and a replay OVERWROTE the account's ME token with
  whoever drove the second callback, after which labels are bought against — and
  billed to — a stranger's account. `melhorEnvioOauthState.consume` is the anchor
  that makes it single-use; it runs BEFORE the exchange and fails as `bad_state`.
- `app/api/webhooks/melhor-envio/route.ts` — ME status webhook (HMAC-signed; no Bearer).
- `functions/` — isolated task processor + ten-minute resilience sweep for the
  enqueue-first notification pipeline, and the 30-minute tracking poll
  (`lib/freight/rastreioPeriodico.ts`, the port of the legacy
  `rastreioMelhorEnvios`). ⚠️ The webhook alone is not enough: Melhor Envio
  sends a status change once, only to the webhook registered at that moment,
  and drops it after 5 failed attempts. The poll is what catches those up, and
  it writes through the webhook's own `processMelhorEnvioNotification`. See
  `functions/DEPLOY.md`.
- `lib/freight/*` — `loadMelhorEnvioContext`, the Firestore token store, the
  signed-state HMAC, and the error→HTTP mapper.
  ⚠️ **Every Melhor Envio call is bounded (#1679)** — `PRAZO_ME_MS` in the
  freight-br package; a stall is `MelhorEnvioTimeoutError`, answered
  `504 { code: 'ME_TIMEOUT', operacao, timeoutMs }` (CODED, so the browser never
  mistakes it for the platform's gateway 504). On `comprar` the step matters: a
  cart-insert timeout leaves no anchor (nothing paid, the next buy starts fresh);
  a `checkout`/`generate` timeout lands AFTER `freteInicial.printLabelId`, so the
  money outcome is unknown and a sequential re-buy resumes from the anchor.
  `lib/freight/prazos.test.ts` holds `DURACAO_MAXIMA_COMPRAR_MS` + 30 s under the
  SMALLEST `timeoutSeconds` in `apphosting*.yaml` (300 s when unpinned).
- `lib/freight/compraEtiqueta.ts` — ⚠️ **the comprar in-flight claim (#1677)**.
  ONE buy per pedido at a time: `comprar` holds an admin-only lease at
  `pedidos/{id}/compraEtiqueta/current` (360 s, never renewed, a corrupt or
  far-future claim reads as none), a second concurrent request gets **423
  `ME_COMPRA_EM_ANDAMENTO`** before any ME call, the anchor write is a
  compare-and-set, and `checkout`/`generate` are fenced (owner + a 240 s paid
  window from the request's arrival + the anchor). The claim is released on
  every exit EXCEPT a paid step that failed in transit (its own timeout, a
  dropped connection, a gateway-class 5xx — `ehDesfechoPagoIncerto`): the
  outcome is unknown, it holds until it expires, and the answer is the same
  coded `504 ME_TIMEOUT` the browser treats as "outcome unknown". A label PAID
  but no longer linked to the pedido (frete re-pointed mid-buy) is a coded
  `412 ME_ETIQUETA_DESVINCULADA` naming it — never a 200. It is NOT 409 on purpose: the browser client maps
  any 409 it doesn't know to "reconecte a conta". The body's `printLabelId` is
  ignored — the anchor comes from the pedido only. ADR 0011's 2026-10 addendum
  is why a lease is allowed here at all; the tests run the REAL claim and handles
  on `lib/freight/testing/fakeFirestore.ts` (the shared OCC engine).
- **Buying over a cancelled or expired label** (`substituirEtiqueta` on `comprar`,
  `lib/freight/substituicaoEtiqueta.ts`). ⚠️ The body's id is what the operator
  CONFIRMED: it is compared with the pedido's own anchor and never used to look
  anything up. Inside the same claim: compare → fresh `getOrder` of the old label
  (`situacaoDaEtiqueta` in freight-br; anything but `cancelada`/`expirada`, or a
  failed read, stops) → cart insert → ONE commit swaps the anchor and clears the
  old `codRastreio` (and the old agency, unless the new cart names one) → the usual fences → pay. Refusals are a coded `412
  ME_SUBSTITUICAO_RECUSADA`. `expired_at` alone is NOT expired: Melhor Envio
  documents neither the field nor an event for it. `situacao-etiqueta` is the
  read-only question the window asks first; it decides nothing. Incident labels
  (`compraIncidente.ts`) have their own claim and are not covered.
- `lib/freight/{state,oauthState}.ts` — **#1034**, thin bindings to the SHARED OAuth
  primitives in `@delfrance/data/admin/oauth-state`. `state.ts` re-exports the signed
  state (`FreightStateError` is an alias of the shared `OauthStateError`);
  `oauthState.ts` binds the per-attempt record to `int_frete/{intFreteId}/oauthState`
  (admin-only, FIXED `current` doc id, so a new attempt overwrites the previous one —
  no TTL policy, no sweep). ⚠️ Do NOT reintroduce logic here: three hand-copied
  per-channel copies is exactly what #1034 removed, and this channel is the one that
  paid for the drift — it had no clock-skew guard for months, so a forward-dated
  `iat` never expired.
  ℹ️ **No PKCE**: Melhor Envio documents none (its authorization reference lists only
  `client_id`, `redirect_uri`, `response_type`, `scope`, `state`), so this channel
  always stores a `null` verifier.

The platform-neutral ME core (OAuth/api/token-lifecycle/cart/buy pipeline) lives
in the shared package `@delfrance/integrations-freight-br`.

## Rules specific to this app

1. **No UI code** beyond the placeholder root page. Thin route handlers.
2. **Auth is per-endpoint**: Firebase ID token (`verifyCaller`) for the callable
   freight routes; signed OAuth `state` for the callback; HMAC `X-ME-Signature`
   for the webhook; a Google service identity (`checkServiceIdentity`) for
   `/api/internal/*`. No Firebase Auth user sessions.
3. **All Firestore access via `@delfrance/data/admin/collections` handles** —
   raw `.collection()`/`.doc()`/`.collectionGroup()` is lint-banned (except the
   `lib/firebase/admin.ts` singleton).
4. **Secrets in Cloud Secret Manager** (`MELHOR_ENVIO_CLIENT_ID`,
   `MELHOR_ENVIO_CLIENT_SECRET`, `MELHOR_ENVIO_STATE_SECRET`), mapped by the
   `env:` block of `apphosting.yaml` under the same secret ids the `functions/`
   bind. Never commit the values.
5. **CORS** is handled by `proxy.ts` (Next 16 middleware) for `/api/freight/*`
   only. The callback + webhook stay OUT of the matcher (no browser preflight).

## Dev

```bash
cd ../.. && cat .env.example .env.secrets.example > .env.local && cd apps/melhor-envio   # ONE root template set (#730) — fill in
pnpm --filter @delfrance/melhor-envio-app dev   # :3005
curl http://localhost:3005/api/health
```

Set `NEXT_PUBLIC_MELHOR_ENVIO_URL=http://localhost:3005` so apps/web's
`useFreightClient()` targets this app.

## Deploy

Firebase App Hosting, own backend (e.g. `melhor-envio-<org>`), root
`apps/melhor-envio`. Plain env via the Firebase console; the three secrets come
from `apphosting.yaml`, so grant the backend before its first rollout
(`firebase apphosting:secrets:grantaccess … --backend melhor-envio`) or the
build fails. The OAuth
`redirect_uri` registered in the Melhor Envio dashboard must point at this
backend: `https://<this-app>/api/oauth/melhor-envio/callback`.

The notification receiver also requires `MELHOR_ENVIO_TASKS_REGION` (or the
shared `FUNCTIONS_REGION`). Use `MELHOR_ENVIO_TASKS_DISABLED=1` only as a
rollout valve while enqueueing is unavailable; the fallback rows remain for
the sweep. Index, IAM, and Functions rollout are manual and are documented in
`functions/DEPLOY.md`.
