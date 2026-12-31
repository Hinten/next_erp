# apps/whatsapp

API-only Firebase **App Hosting** backend for the WhatsApp Business Cloud API
channel — one deployable backend per channel (deploy/scale/failure isolation,
mirroring the legacy per-channel Cloud Run services). It **imports** the
WhatsApp client from `packages/integrations/whatsapp-cloud-api` (the library)
and hosts the channel's HTTP routes. Modeled on `apps/mercado-pago`'s former App
Hosting backend (since retired: its routes now run as Cloud Functions in that
app's `functions/`), adapted payments → whatsapp and **dropping the OAuth flow** — the
WhatsApp Cloud API token is a long-lived Meta Graph token, so there is no
consent URL / code exchange / refresh here (no `oauth` routes, no `state.ts`).

## Layout

- `app/api/health` — uptime check (no auth).
- `app/api/whatsapp/token` — `PERM.integracao.write`-gated. **POST** `{ integracaoId,
  token }` stores the operator-supplied permanent token; **DELETE** `?integracaoId=`
  revokes it. The token is written to the admin-only `credenciaisWhatsapp`
  subcollection and is **never logged or echoed back** (response is `{ ok: true }`).
- `app/api/whatsapp/conta` — `PERM.integracao.read`-gated connection status. A live
  Graph phone-number lookup (`display_phone_number` / `verified_name`) when a token
  is stored; `{ connected: false }` when there is no token or Graph rejects it
  (401 / error code 190). The token is never returned.
- `app/api/whatsapp/verificacao/solicitar` — `PERM.integracao.write`. **POST**
  `{ integracaoId, metodo: 'SMS' | 'VOICE' }` → requests a 6-digit verification
  code for the number (`request_code`). `{ ok: true }`.
- `app/api/whatsapp/verificacao/confirmar` — `PERM.integracao.write`. **POST**
  `{ integracaoId, codigo }` → verifies the code (`verify_code`); on success flags
  the account `verificado: true` (Admin SDK merge). `{ ok: true, verificado: true }`.
- `app/api/whatsapp/registro` — `PERM.integracao.write`. **POST** `{ integracaoId,
  pin? }` registers the number (`register`); an explicit 6-digit `pin` wins,
  otherwise the stored pin is reused (re-register). The pin is persisted into the
  admin-only `credenciaisWhatsapp` doc and **never echoed/logged/in a URL**.
  **DELETE** `?integracaoId=` deregisters (`deregister`), keeping the stored pin.
  `{ ok: true }`.
- `app/api/whatsapp/health` — `PERM.integracao.read`. **GET** `?integracaoId=` →
  the account-health aggregation (`lib/whatsapp/health.ts`) behind the "Saúde da
  conta" card. See the "PIN registration + account health" section below.
- `app/api/whatsapp/ia/{config,publicar,modelos}` — settings of the AI attendant (ADR
  0017), for `/configuracoes/ia/atendimento`. The two POSTs need `PERM.integracao.write`,
  carry the `revisao` the page was opened with and answer 409 `IA_CONFIG_CONFLITO` to an
  older one. `lib/ia/config.ts` is the only writer of `configAtendimentoIa`. An account can
  only be raised to a mode in `MODOS_DISPONIVEIS_IA`: add a mode there in the PR that makes
  it work. GET `modelos` needs Vertex access on this backend's service account; without it
  the page shows the shipped list. GET `revisao` (`PERM.mensagem.read`) lists what the AI
  wrote beside what a person answered. The turns themselves: "AI attendant" below.
- GET /api/whatsapp/templates?conversaId=… and POST /api/whatsapp/template-message
  require PERM.chat.write. See “Approved WhatsApp templates” below.
- `app/api/webhooks/whatsapp` — the inbound webhook receiver (#527). **GET** is
  Meta's verify handshake (`hub.mode`/`hub.verify_token`/`hub.challenge`); **POST**
  verifies the `X-Hub-Signature-256` HMAC over the raw body, then enqueues one lean
  payload per `entry[].changes[]` onto the `processWhatsappNotification` task queue
  and acks `200` fast. Server→server (no Bearer, OUT of the `proxy.ts` CORS matcher).
- `lib/whatsapp/{notificacao,processMessages,processStatus,waTasks}.ts` — the queue
  pipeline (see the "Inbound webhook + pipeline" section below).
- `lib/whatsapp/outbound.ts` — the **outbound** send disposition (#529, pure +
  trigger-agnostic): `dispatchOutbound` sends an operator/auto-reply `mensagem`
  via the Cloud API and re-anchors it to the wamid; `sweepStaleOutbound` is the
  stuck-`salva` backstop core. See the "Outbound sender + trigger" section below.
- `lib/signatures/hmac.ts` — `verifyMetaSignature(rawBody, header)` + `verifyHmac`.
- `lib/whatsapp/whatsapp.ts` — `loadWhatsappContext(db, integracaoId)`: validates the
  `integracao` doc exists and `tipo === INTEGRACAO_TIPO.whatsapp`, exposes `conta`,
  `hasToken()` / `resolveToken()`, `buildClient()` (a `WhatsAppClient` for the #529
  sender), plus `fetchWhatsappPhoneNumber()` (the injectable-fetch Graph probe) and
  the app-local error classes.
- `lib/whatsapp/credentialStore.ts` — the single-token store over the admin-only
  `integracao/{id}/credenciaisWhatsapp` subcollection (fixed `current` doc; strays
  deleted on save; `revoke()` clears it). Mirrors apps/mercado-pago's `credentialStore`.
  `save()` **carries a previously-stored `pin` forward** when the incoming cred
  has none (`pin == null`) — so a bare token replacement (the `token` POST route)
  never wipes the two-step registration PIN; an explicit pin (the `registro`
  route) always wins.
- `lib/whatsapp/health.ts` — the account-health aggregator (`buildWhatsappHealth`):
  a single phone-node probe (`getPhoneNumberStatus` → token / phone_status /
  quality / code_verification) plus webhook, inbound, and failed-notification
  checks, folded into check rows + `canSend` / `canReceive` verdicts. Every probe
  failure is a check row, never a route throw.
- `lib/whatsapp/respond.ts` — the error → HTTP mapper (`TokenMissing` /
  `TokenInvalid` → 409 reauth; `ContaNotConfigured` → 404; app-local `Graph` → 502).
  It also maps the client's `WhatsAppHttpError` / `WhatsAppNetworkError` (from the
  PIN/verify/register/status calls): upstream 401 or Graph code 190 → 409
  `WA_REAUTH_REQUIRED`; code 133016 (register cap) → 429 `WA_RATE_LIMIT`; upstream
  400 → 400 with `error_user_msg ?? message`; other HTTP → 502 `WA_GRAPH_ERROR`;
  network → 502.
- `lib/auth` binds the shared verifier in `@delfrance/data/admin/auth`;
  `lib/firebase` owns this backend's SDK initialization. Shared primitives keep
  deployments and logs independent without copying security decisions (#1431).
- `functions/` — the nested Cloud Functions codebase (deploy-artifact sub-build; see
  `functions/DEPLOY.md`). Covered by this app's typecheck/lint/test tasks. Mirrors
  `apps/mercado-pago/functions`.

## Rules specific to this app

1. **No UI code** beyond the placeholder root page. Thin route handlers.
2. **Auth is per-endpoint**: Firebase ID token (`verifyCaller`) for the callable
   `/api/whatsapp/*` routes. No Firebase Auth user sessions.
3. **All Firestore access via `@delfrance/data/admin/collections` handles** —
   raw `.collection()`/`.doc()`/`.collectionGroup()` is lint-banned (except the
   `lib/firebase/admin.ts` singleton).
4. **The permanent token AND the two-step PIN never reach the browser.** Both live
   only in the admin-only `integracao/{id}/credenciaisWhatsapp` subcollection
   (default-deny; only the Admin SDK reaches it) — the PIN as `credenciaisWhatsapp.pin`,
   NEVER on the client-readable `integracao` doc (legacy stored it there in
   plaintext; we do not — the old `integracao.pin` field is gone). Do **not** log
   either secret, echo it in a response, or put it in a URL/query string — the POST
   body is the only place they appear, and only inbound. The `register` client
   call keeps the pin out of any error (its `WhatsAppHttpError` carries the
   RESPONSE body only). Never copy the hardcoded legacy `access_token`/`phone_id`
   from `.old/lib/whatsapp/providers/provider.dart`.
5. **CORS** is handled by `proxy.ts` (Next 16 middleware) for `/api/whatsapp/*`
   only.

## The `wa_id` == `phone_number_id` quirk

Legacy `Conta_Whatsapp` carries **both** `wa_id` and `phoneNumberId`, and
populates both with the **same** value: the WhatsApp Cloud API **phone number
id** (Meta Graph), *not* the WhatsApp Business Account id its name implies. The
legacy inbound pipeline resolves an account by matching the webhook payload's
`metadata.phone_number_id` against `wa_id`. Both fields are kept separate for
wire parity. Do **not** "fix" the naming — #527's inbound resolution depends on
matching legacy exactly.

The **sending number** and the Graph lookup resolve it from `conta.phoneNumberId`
**only** — there is **no `wa_id` fallback**. Legacy `getPhoneNumberId()` throws
when `phoneNumberId` is null (it never falls back), and `wa_id`, despite usually
carrying the same value, is semantically a WhatsApp Business Account id (a
different Graph node); sending to it would be wrong. `phoneNumberId()` in
`lib/whatsapp/whatsapp.ts` throws `WhatsappContaNotConfiguredError` when the
número is unset, and the `conta` route degrades that to a 200
`{ connected: false, hasToken: true, reason: 'numero_nao_configurado' }`.

## Inbound webhook + pipeline (#527)

Mirrors `apps/mercado-pago`'s queue-based receiver structurally; the semantics are
ported from the legacy Flutter handler (`.old/.../whatsapp_cloud_api`). Flow:

1. **Receiver** (`app/api/webhooks/whatsapp/route.ts`) — reads the raw body ONCE,
   verifies Meta's signature over those exact bytes (**secret unset → 503**, never
   skipped; mismatch → 401), parses the envelope into one payload per change, and
   ENQUEUES each onto the `processWhatsappNotification` queue. **No Firestore write
   on the happy path.** Malformed/empty bodies are acked `200`. On an enqueue
   failure it persists the change as `failed` (for the sweep) rather than 5xx.
2. **`lib/whatsapp/notificacao.ts`** — this channel's adapter over the SHARED pipeline
   in `@delfrance/data/admin/notifications` (`defineNotificationPipeline`; see the
   `webhook-notifications` skill): `parseWebhookBody`, the field dispatch, and thin
   `handleNotificationTask` / `persistNotificationFailure` / `reprocessNotifications`
   wrappers. The disposition matrix and the sweep are NOT implemented here.
   Dispatches by `changes[].field`: only `messages` is processed; every other field
   is dropped. **Unlike MP there is no re-fetch anchor** — the message content lives
   only in the webhook body — so a persisted failure doc CARRIES the change `value`
   (an untyped passthrough field on the admin-only, default-deny
   `notificacoesWhatsapp` doc) so the sweep can REPLAY it. The failure doc is keyed
   by the WA `messageId`.
3. **`lib/whatsapp/processMessages.ts`** — resolves the owning account by
   `wa_id == metadata.phone_number_id` (`limit 2`; 0 or >1 → failed park),
   resolves identities to clientes and reserves one canonical chat per integration +
   cliente. An unknown contact is linked by its main phone in the cadastro or gets a
   cliente created automatically (see "Cliente identity" below); only the few contacts
   that still cannot be decided retain messages and media in administrative pending
   records for an operator. No usuario is created. Message IDs and conversation
   reservations make redelivery idempotent.
   **#1137**: it also REPORTS what the change did on the outcome's `detail` — a written
   mensagem, an idempotent redelivery, a spam skip, an outbound echo, a statuses-only
   change, or `vazio` (neither `messages` nor `statuses`, i.e. nothing happened). That
   value comes from `createOrUpdateMensagem`'s boolean, which used to be discarded at
   its only call site; it is REPORTED only and must never gate the `ultima_modificacao`
   bump (see the comment at that bump). ⚠️ `detail` names what happened to the
   MENSAGEM, not whether anything was written at all — `upsertConversa` runs BEFORE the
   echo/spam returns, so every value except `statuses`/`vazio` implies the conversa was
   touched.
   **The statuses half of that is separately reported.** `processStatuses` returns a
   `StatusesReport` — `{ aplicados, naoEncontrados, staleIgnorados, malformados,
   desconhecidos }` — carried out to the task log beside `detail`. The first FOUR are
   fates and sum to `statuses.length`; `desconhecidos` is an **overlay** on whichever
   fate the entry met (see the wire-tolerance section below). Counts rather than more `detail` members, because one
   `statuses[]` can carry entries with DIFFERENT fates, which no single enum value can
   express; and because they ride out whichever arm of the priority chain won, an
   `echo` no longer hides applied statuses and a `statuses` that landed nothing no
   longer overstates. The two skip reasons stay APART: a stale skip is working as
   designed and structurally common (the queue dispatches 3 concurrently, so statuses
   race), while a soft miss may be a real doc-id derivation bug — merging them buries
   the interesting one under a permanent noise floor. ⚠️ The SWEEP recomputes the report
   and discards it: `ReprocessResult.outcomes` is a `Record<string, number>` keyed by
   the constant disposition label, with no room for a nested object.
   **One residual remains, deliberately**: `redelivery` names the mensagem skip while
   the same run may have reopened the conversa and bumped `ultima_modificacao`. It stays
   unreported under the rule the statuses report is an instance of — *report in the log
   what leaves no other trace*. A soft-missed status writes nothing but a `console.warn`;
   the conversa story writes its own documents (`evento_nova`, `evento_reaberto_<wamid>`)
   and is derivable from `detail` besides.
   **Inbound media anchor contract:** `getAndUploadMedia` is create-first
   and deterministic: Arquivo id `wa_<mediaId>`, Storage
   `whatsapp/<contaId>/<mediaId>`. After the download, `createOrUpdateMensagem`
   reads every extracted arquivo anchor inside the same transaction that writes
   the mensagem. A missing anchor throws `WhatsappMediaAnchorMissingError`; the
   notification remains retryable and the next delivery downloads/reuses media
   again. This read pairs with the arquivo sweep's transactional refcount/delete,
   preventing either race order from committing a dangling reference.
4. **`lib/whatsapp/processStatus.ts`** — advances an OUTBOUND mensagem's
   `estadoEnvio` from a `statuses[]` entry, guarded by the exact legacy forward-only
   transition matrix + the `lastExternalUpdateDateTime` out-of-order guard, and
   appends `errors[]`.
5. **`lib/whatsapp/waTasks.ts`** — the enqueue seam (`WHATSAPP_TASKS_DISABLED` valve
   → persist-for-the-sweep; `WHATSAPP_TASKS_REGION` → region-qualified queue path).

### Wire tolerance: one bad element must never cost the delivery

⚠️ **The receiver validates only the ENVELOPE.** `webhookEnvelopeSchema` keeps
`changes[].value` as `z.unknown()`; the full `valuePayloadSchema` runs one layer
down, in `processMessagesField`. Do **not** "tighten" it back. A Zod array fails as
a **whole** when any element fails, so with the value schema mounted at the
receiver a single unrecognised `statuses[].status`, a new `messages[].type`, or
**any** non-`messages` event made `parseWebhookBody` return null — and the route
acked `200` with **no task, no failure document and no log line**. Meta saw a 200
and never retried, so the entire POST (every entry, every change, any customer
message riding along) was lost with no replayable record. `parseWebhookBody` reads
only `object`, `entry[].id`, `changes[].field` and three optional strings, so the
strictness bought nothing. Legacy agreed: `WebhookChangeGeneric.value` is `dynamic`
and only the `messages` change binds a metadata-bearing value type.

That also un-killed `DropOutcome.'campo-nao-suportado'`: WhatsApp **Business
Management** events (`account_update`, `phone_number_quality_update`,
`message_template_status_update`) carry **no `messaging_product` and no
`metadata`**, so the old envelope rejected them and the dispatcher never saw the
field. They now enqueue — one Cloud Task each, low and non-scaling volume — and are
dropped **with a log** in `processChangePayload`.

Three rules follow, all load-bearing:

1. **`statuses[].status` and `messages[].type` are plain strings on the wire**
   (legacy typed both `String`). `status` is narrowed at the point of use by
   `narrowWaStatus`, which keeps the literal union at both `processStatus` switches
   so `switch-exhaustiveness-check` still covers them. The fold is **exact** — no
   trim, no case-fold: `'Sent'` is `desconhecido`, never `'sent'`, because writing a
   confident wrong `estadoEnvio` is worse than the honest one. The
   mensagem tipo comes from which media key is present, never from `type`; the only
   readers are the `system` checks and `conteudoDaMensagem` (`conteudo.ts`), which
   turns every kind with no text, media or reaction into readable text, or into a
   notice naming the kind plus a warn. A customer message never lands as an empty bubble.
2. **`messages[]` and `statuses[]` are element-tolerant** — `.nullable().catch(null)`
   — and the nulls are **KEPT, not filtered**, so the consumers can count them.
3. **Tolerance is never silent.** Every coerced or dropped element lands in
   `StatusesReport.{malformados,desconhecidos}` or `MensagensReport.malformados`,
   both of which ride out to the single `logger.info` in `processNotification.ts`
   (`?? null` — Cloud Logging drops `undefined` keys). A `.filter()`, or a counter
   that stops incrementing, converts visible data loss into invisible data loss.

⚠️ **An unknown `status` NEVER writes `estadoEnvio`** — it advances only the
`lastExternalUpdateDateTime` watermark and increments `desconhecidos`. The arm used
to stamp `ESTADO_ENVIO.desconhecido`, whose stated reason ("rather than leaving
`estadoEnvio` unset") cannot apply: `processStatuses` returns early when the doc does
not exist, so the mensagem **always** has a state. The sentinel could therefore only
*destroy* a known one — on the **normal** path, since a status Meta adds later in the
lifecycle carries the newest timestamp and bypasses the stale guard — and nothing
backfills `estadoEnvio`. It also moved an outbound mensagem out of
`ESTADO_ENVIO_SAIDA`, which `mensagemEhNossa`'s unknown-origem fallback reads.
`processStatus.ts` was the repo's **only** writer of `ESTADO_ENVIO.desconhecido`; the
value now exists for READING legacy documents only. ⚠️ Consequence for the log:
`aplicados` means *patched*, not *advanced* — read it together with `desconhecidos`.

⚠️ **The two counters get DIFFERENT dispositions, and that asymmetry is the point.**
A change whose `mensagens.malformados > 0` returns **`fail`**, so the raw `value` is
persisted to `notificacoesWhatsapp` and can be re-driven after
`incomingMessageSchema` is widened; `statuses.malformados` alone still **resolves**.
A dropped status is re-derivable (the next callback for that wamid re-stamps
`estadoEnvio`), while a dropped message is a customer message that **exists nowhere
else** — this channel carries the replay body for exactly that reason, and resolving
would leave the recovery path unused in the one case it was built for. The messages
that DID parse are already written and every id is deterministic, so a replay
converges rather than duplicating.

### Locating an outbound mensagem for a status callback (PR-3 contract)

`processStatus` reads the administrative integration + wamid mapping in
`whatsappMensagens`, then updates the mapped message and event watermark
transactionally. Phone visibility and integration display-name changes never
change the path. The outbound sender writes this mapping when anchoring its
message to the provider ID. Migration creates mappings for imported messages.

### Auto-reply outbound contract (#529 sender trigger)

Legacy SENT the daily auto-reply inline via the Graph API. This pipeline instead
WRITES it as an OUTBOUND `mensagem` doc and lets the `sendOutbound` `onCreate`
trigger send it. **The trigger sends any freshly-created message where**

```
estadoEnvio === ESTADO_ENVIO.salva (1)  AND  tipo not in {'e','!'}  AND  mid == null
  AND  parent conversa origem === 'whatsapp'
```

(an operator's manual reply qualifies identically). Auto-replies are written as
`{ estadoEnvio: salva, tipo: 'c', mid: null }`. The lifecycle EVENTS this pipeline
writes (`nova conversa`, `reaberto`) are also `salva` but carry `tipo: 'e'` (and
error messages `tipo: '!'`), so the `tipo` clause keeps them from being sent;
inbound customer messages are `estadoEnvio: recebido (7)` and never match. The
`origem === 'whatsapp'` clause is the AUTHORITATIVE channel gate: the legacy webchat
widget ('site' conversas) wrote its own NON-null local `mid`. That widget was never
ported (dropped 2026-09-07), but the imported legacy corpus still holds those
conversas, and they are excluded by the origem gate regardless of their `mid`
convention — which is why the gate is on `origem`, not on `mid`.

**Holiday notice (`integracao.recesso`, not in legacy):** from `inicio` to `fim`, whole São
Paulo days, its text replaces both auto-replies (`recessoEmVigor`), even without a weekly
schedule. It stamps `recebido_fora_atendimento`; a greeting sent before `inicio` does not hold
it back. ⚠️ It must stay a fallback to the weekly schedule when the stored value is broken.

### The `estaAberto` UTC-hour quirk (models.dart:288-308)

`Horario_Whatsapp.abertura/.fechamento` encode a year-0-anchored LOCAL wall clock
(schema codec). Legacy `Periodo_Whatsapp.compareHoje` converts each to UTC
(`.toUtc().hour/.minute`) before building today's open/close instants and comparing
to now — a quirk that skews the comparison by the operator's timezone offset (an
08:00 typed by a UTC-3 operator compares as ~11:06). On the UTC deploy clock,
`decodeHorarioMs` (server-local read) yields exactly those `.toUtc()` values, so
`estaAberto` decodes ONLY via `decodeHorarioMs` and builds the comparison with
`Date.UTC(...)` — reproducing the legacy decision, quirk included. Never re-derive
the ms by hand.

## Outbound sender + trigger (#529)

The complement to the inbound pipeline — delivers operator replies + the daily
auto-reply through the Cloud API. Port of `_enviarMensagensWhatsapp` +
`markAnyMessageAsRead` (`.old/lib/chat/providers/conversaProvider.dart`).

1. **`sendOutbound`** (`functions/src/sendOutbound.ts`, `onDocumentCreated` on
   `chat/{conversaId}/mensagem/{mensagemId}`, **named `default` DB**, `retry: true`)
   → the pure `dispatchOutbound` (`lib/whatsapp/outbound.ts`).
2. **Disposition** (`dispatchOutbound`): cheap fast-path exits on the delivered
   snapshot (per the send discriminator above), then loads the conversa, derives
   `to = fromNumberFromSenderId(conversa.sender_id)` and `contaId =
   idFromRef(conversa.integracaoOuterRef)`, builds the account's `WhatsAppClient`
   (via `loadWhatsappContext`), sends **text** (`conteudo`) or **media**
   (`anexoStorage` → the `Arquivo` doc's public `url` as the Cloud API `link`;
   type from the arquivo `filetype`), then TRANSACTIONALLY re-anchors (create the
   `mensagemDocId(contaId, wamid)` doc with the full content + `mid = wamid` +
   `estadoEnvio = enviando` + `lastExternalUpdateDateTime = null`, delete the
   original) so `processStatus` can locate it, and `markRead`s the newest inbound
   (best-effort, non-fatal — one call marks the whole conversa read).
3. **Error vs retry**: missing token / misconfigured conta / unresolvable
   recipient / empty content / a Cloud API HTTP failure (`WhatsAppHttpError` — bad
   request / auth / permanent) → patch the ORIGINAL doc `estadoEnvio = erro (4)` +
   the `error` text (**terminal**, no retry — an operator resends). A **transient**
   failure **throws** so Eventarc (`retry: true`) redelivers: a Cloud API transport
   failure (`WhatsAppNetworkError`), a still-uploading media arquivo (create-first
   `url == null` → `OutboundTransientError`, NOT `erro`), or a transient Firestore
   read/write.
4. **Idempotency + at-least-once**: the `mid != null` fast-path skips the
   re-anchored doc when ITS create re-fires the trigger, and a **transactional
   CLAIM** right before sending flips `estadoEnvio` salva→enviando ONLY while it is
   still (`salva` && `mid == null`). Concurrent dispatchers (a still-retrying
   trigger + the sweep) serialize on it: exactly ONE wins and sends; every loser
   sees a non-`salva`/deleted doc and exits. The ONLY remaining double-**send**
   window is a CRASH between the claim and the re-anchor — the original is left
   `enviando`/`mid == null`, so the sweep re-drives it and that re-driven send can
   rarely duplicate (same at-least-once tail as legacy).
5. **`reprocessStaleOutbound`** (`functions/src/index.ts`, `onSchedule` every 15
   min) → `sweepStaleOutbound`: **two** collection-group queries on `mensagem`
   (`estadoEnvio == salva` and `estadoEnvio == enviando`, both `now-24h <=
   timestamp < now-10min`, snapshotted up front), each re-run through the disposition
   (non-WhatsApp conversas + already-anchored `enviando`/`mid != null` docs drop on
   the fast-path; only `enviando`/`mid == null` crashed claims are re-driven).
   ⚠️ Each pass PAGES through the whole window (cap 500): chat events (`tipo 'e'`)
   are written `salva` and never sent, so they stay candidates until they age out —
   with one oldest-first page of 50 they filled every run in production and no
   newer stuck send was ever reached. Past 24 h a send is left to the operator
   (the customer-service window has closed). The
   composite collection-group index `mensagem(estadoEnvio, timestamp)` is declared
   in `firestore.indexes.json` (Enterprise runs it unindexed as a scan otherwise —
   the index is a cost/latency guard).
6. **Client**: `WhatsAppClient.sendMedia({ to, type, link, caption?, replyTo? })`
   (`packages/integrations/whatsapp-cloud-api`) posts the media object by LINK,
   mirroring `sendText`. Caption is omitted for audio (Graph API ignores it there).
7. **Composer attachment anchor**: the inbox uses
   `uploadChatFile`, which keeps create-first/content dedup but writes Arquivo id
   `chat_<hash>` and Storage `chat/<hash>.<ext>` (legacy `chat/<hash>` docs remain
   readable). `persistWhatsappMensagens` reads every arquivo anchor before its
   mensagem writes in the same client transaction. If the sweep already won, the
   composer reports a clear retry/re-attach error and retains the draft content;
   if the mensagem wins, the sweep transaction retries and preserves the file.

## Approved WhatsApp templates

The picker loads approved static templates from the conversation’s WABA using
whatsapp_business_management. The POST adds modelo { id, nome, versao } to the
conversation, destination and integration snapshot. It checks the account catalog
again outside the transaction and rejects a changed preview or approval. The
outbox holds the approved content, language and WABA for trigger and sweep retries.
Only inbound customer activity renews the 24-hour free-form window.

**Persist before sending.** The route compares the operator's destination and
integration snapshot against the current chat in a transaction, then creates an
outbox record with `whatsappTemplate`. Route and trigger use the same transactional
sender claim; only one can authorize the Graph call. The claim rechecks the active
identity and revision. A changed destination fails explicitly without redirecting.
The claimed recipient stays attached to a Graph request already in flight.

## PIN registration + account health

Ports the legacy PIN/SMS number-registration sub-flow
(`RegistrarPinDialog`/`VerificarCodigoDialog`, `.old/lib/whatsapp/pages/conta.dart`)
plus a new health surface. The six new client methods
(`requestVerificationCode` / `verifyCode` / `register` / `deregister` /
`getPhoneNumberStatus` / `getSubscribedApps`) live in
`packages/integrations/whatsapp-cloud-api` on Graph **v23.0**; this app's routes
stay thin and map errors through `respond.ts`.

**Registration flow (operator, from the panel):**

1. `verificacao/solicitar` → Graph `request_code` sends a 6-digit code (SMS/VOICE).
2. `verificacao/confirmar` → Graph `verify_code`; on success the account is flagged
   `verificado: true` (Admin SDK).
3. `registro` (POST) → Graph `register` with the 6-digit `pin`. Meta requires the
   **SAME pin** to re-register once 2FA is set, so the pin is persisted in
   `credenciaisWhatsapp.pin` and reused when the POST body omits it. `registro`
   (DELETE) → Graph `deregister`, keeping the stored pin.

**Account health (`lib/whatsapp/health.ts`, `GET /api/whatsapp/health`):** a
best-effort aggregation — EVERY probe failure is a check ROW, never a route throw
(only a missing / non-WhatsApp account 404s). Checks: `token`, `phone_status`,
`quality`, `code_verification` (self-heals `verificado` when Graph says VERIFIED
but the doc lags), `webhook_subscription` (needs `integracao.waba_id` — the TRUE
WABA id, distinct from `wa_id`, which is the `phone_number_id`), `webhook_secret`
(env PRESENCE of `WHATSAPP_APP_SECRET` + `WHATSAPP_VERIFY_TOKEN`, never the
values), `inbound_recent` (newest `chat` conversa by `ultimaModificacaoIntegracao`,
now an ms int), `notificacoes_failed` (`count()` of `failed` notifications —
keyed by **`wa_id`**, not `phoneNumberId`: the failure docs carry the webhook's
`metadata.phone_number_id`, which inbound resolution matches against `wa_id`).
Verdicts: `canSend` = token ok && phone_status ok; `canReceive` = webhook_secret
ok && (subscription ok→true / fail→false / skip→null). The
`chat(integracaoOuterRef, ultimaModificacaoIntegracao desc)` composite index is
declared in `firestore.indexes.json` (Enterprise runs it unindexed otherwise —
the index is a cost/latency guard).

## Status

The account/token surface is **live** (`/api/whatsapp/token`, `/api/whatsapp/conta`),
as is the **PIN registration + verification + account-health** surface
(`/api/whatsapp/verificacao/*`, `/api/whatsapp/registro`, `/api/whatsapp/health`).
The inbound **webhook** receiver + pipeline (#527) are now **live** in this app,
including the nested Cloud Functions codebase (`functions/`) that hosts the
`processWhatsappNotification` `onTaskDispatched` consumer + the `reprocessWhatsappNotifications`
`onSchedule` sweep — deploy + the legacy Flutter cutover (`distribuidorWhastappCloudApi` /
`processarNotificacoesWhatsapp`) are documented in `functions/DEPLOY.md`. The
**outbound** sender (#529) is now **live**: the `sendOutbound` `onDocumentCreated`
trigger + the `reprocessStaleOutbound` `onSchedule` backstop (both in `functions/`,
delegating to `lib/whatsapp/outbound.ts`) — see "Outbound sender + trigger" above.
Deploy of the new functions + the `mensagem(estadoEnvio, timestamp)` index is
manual/coordinated — see root `CLAUDE.md`, Critical rules. The **template message** route
(`/api/whatsapp/template-message`, #PR-C4) is now **live** — see “Approved WhatsApp templates”.

## Env

See the repo-root `.env.example` (WhatsApp Cloud API section; `WHATSAPP_VERIFY_TOKEN`
and `WHATSAPP_APP_SECRET` are in `.env.secrets.example` — one root template set is
the repo convention, #730) + `apphosting.yaml`. The per-account permanent token is NOT an
env var — it is entered per integração and stored server-side. The app-wide
`WHATSAPP_VERIFY_TOKEN` (GET verify handshake) and `WHATSAPP_APP_SECRET` (the
**mandatory** `X-Hub-Signature-256` HMAC secret — unset → the POST returns 503) are
now consumed by the webhook route. `WHATSAPP_TASKS_DISABLED=1` forces the receiver's
persist-for-the-sweep fallback (no enqueue); `WHATSAPP_TASKS_REGION` (default
`FUNCTIONS_REGION`; no default — unset, the enqueue throws) is the region of the `processWhatsappNotification`
function/queue and MUST match its deploy region.

Set `NEXT_PUBLIC_WHATSAPP_URL=http://localhost:3008` so apps/web targets this
backend. Deploy of the App Hosting backend is **manual and coordinated**
— see root `CLAUDE.md`, Critical rules.

## Cliente identity, pending contacts and cutover (#1084)

- `contatos.ts`: identity claims (BSUID scoped to Meta portfolio, phone scoped to integration),
  canonical chat reservations and guarded provider transitions. Without a `portfolioId`
  the BSUID is skipped and the phone identifies the contact; only a phoneless one waits.
- **Automatic linking (Lucas, 2026-12-15)**: `resolverContatoWhatsapp` keeps the operator's
  work minimal, in the legacy `discover_user.dart` order:
  0. a contact with an `aguardando` queue entry keeps waiting there (never pre-empted);
  1. a known identity claim: an active BSUID wins (a phone the cadastro gives to another
     cliente is then left unclaimed); an active phone claim keeps its cliente ("same
     cliente, unless taken": when that cliente no longer has the number as its MAIN phone
     and another cliente does, an automatic claim follows the cadastro; a
     `confirmadaManualmente` one never moves). Routing through it re-stamps
     `telefoneClienteNoVinculo`, the proof the outbound guard asks for. A number retired by
     a transition is a new owner for messages after the change; an older one stays pending,
     also once the number is handed over. Every AUTOMATIC change of a phone's owner (a
     retired number re-used, a cadastro edit that moves it) stamps `vinculadaDesde` with the
     moving message's clock; a message strictly before it goes to an operator, a redelivery
     of the moving message does not. An operator's decision clears it. ⚠️ System events
     bypass the resolver, so `aplicarTransicaoWhatsapp` checks the same boundary on its
     predecessor: an older number change never rewrites the new owner's cadastro.
     `aplicarTransicaoWhatsapp` hands the cadastro guard the stored 9th-digit spelling.
     A `user_changed_number` naming a BSUID we never stored falls back to the phone claim
     it changed FROM (the cutover seeded phone identities only, so this is every migrated
     contact until their next message); a `user_changed_user_id` never does;
  2. `clientes.telefone` in every shape, both 9th-digit spellings included
     (`telefoneShapesWhatsapp`); several → migration rule 6 (`escolherClienteAmbiguo`);
  3. nobody → a cliente created in the same transaction under `clienteAutomaticoWhatsappId`
     (one per canonical phone, else per portfolio BSUID), so concurrent first messages
     converge on one. ⚠️ The id names the number the cliente was created FROM: an
     existing doc is reused only while its main phone is still this number. A cliente
     that moved away (number change, operator edit) leaves a recycled number to the queue.

  Every automatic choice but a plain match writes an `evento_vinculo_<identity>` chat event.
  An operator-decided replay (`validarReplay`) decides nothing automatically.
- **Names**: `nomePlaceholder` (`packages/schemas/src/clienteIdentity.ts`) is empty, `Anônimo`,
  ONE character, or a phone. A placeholder becomes the profile name or `profile.username`,
  else the formatted canonical phone, on both the cliente and the conversa; a real name is
  never replaced. The `tools/migrations` pass `cliente-nome-placeholder` applies the rule
  once to stored names.
- `vinculos.ts` and `vinculoReplay.ts`: retained media/messages, atomic client+identity+chat
  confirmation, request fingerprint, resumable replay. Manual decisions override the
  phone ambiguity they resolved; revoked identities remain guarded.
- An active BSUID already owned by cliente A cannot be transferred by the pending UI.
  If its phone is owned by B, confirming A records the reviewed phone alias in
  `aliasesTelefoneIgnorados` on that BSUID. The phone remains owned by B; phone-only
  traffic still resolves to B. A new contradictory number reaches A's chat through the
  BSUID without being claimed for A.
  A pure BSUID rotation carries this explicit decision to its successor.
- Retained messages that still cannot resolve after a manual decision can be restored
  as history only. The write transaction checks the operator decision, revision,
  canonical reservation and exact retained payload. It does not reactivate identities,
  change the reply destination/window, reopen service or trigger an auto-reply.
  `whatsappMensagens.historicoManual` preserves that restriction on later redeliveries.
- `GET /api/whatsapp/vinculos`, `GET /api/whatsapp/vinculos/[id]` and
  `GET /api/whatsapp/vinculos/[id]/previsao?clienteId=...` require chat.read and
  cliente.read. The preview projects the client, canonical conversation and identity
  conflict warning; confirmation revalidates those facts transactionally.
  POST additionally requires chat.write, plus cliente.write to create.
  Responses are projections; provider payloads and identity registries stay Admin-only.
- `GET /api/whatsapp/conversas/[id]/alias` requires chat.read and preserves old chat/message links.
- **Trocar cliente** (`trocarCliente.ts`, `POST /api/whatsapp/conversas/[id]/cliente`, chat.read +
  chat.write + cliente.read; the side panel's button): one transaction moves a conversa linked to
  the wrong cliente — its canonical reservation, every identity of the old cliente the resolver
  routes into it (`identidadeRoteiaCliente`: active phones in this integration, BSUIDs in this
  portfolio including a retired one with a successor; as `confirmadaManualmente`, boundary cleared)
  and the conversa's `clienteOuterRef`/`nome` — and writes an operator event. 409 when the conversa's
  cliente is no longer the one the operator saw, when it is not the canonical conversa, when the new
  cliente already has a conversa here (never a merge), when a moving BSUID would also reroute the
  old cliente's conversa in another integration of the same portfolio, or while a manual link is
  still recovering retained messages into it (`recuperando`/`erro`: its replay checks the binding's
  cliente, so it could never finish after a switch; the operator finishes it from the queue first). Past messages keep their `clienteMensagemOuterRef`;
  the old cliente stays. ⚠️ A moved conversa keeps its id, which was derived from the OLD cliente,
  so `prepararConversa` gives that cliente's next conversa the next id in a fixed sequence.
- Inbound messages carry clienteMensagemOuterRef and their original whatsappIdentidadeId;
  outbound messages retain operator authorship and a versioned whatsappDestino snapshot.
- Real transaction tests use vitest.firestore.config.ts under the existing e2e-emulator
  carve-out. Offline unit tests explicitly exclude *.firestore.test.ts.
- The one-time migration is tools/migrations/whatsapp-contato-cliente.README.md.
  Imported claims must exist before writers start. Agents never execute the production
  migration or deploy rules/triggers. No lazy migration, no synthetic-user deletion.

## AI attendant: from a customer message to a turn (ADR 0017)

```
processMessages (same transaction as the mensagem)  → conversa/controleIa/atual: seq + 1, prazoTurno
  → queue processarTurnoIa, 8 s later               → lease → audio → model + tools
  → closing transaction                             → turnosIa (shadow, suggestion) | a person
varrerAtendimentoIa, every 5 min                    → a person, for a turn that never closed;
                                                      the bell, for a chat that waits too long
```

- **A session starts only in `prepararSessaoIa`** (`lib/ia/sessao.ts`): when a conversa is
  created, and when a customer reopens one a person finished. No session, no AI: a
  conversa that was open at go-live is never touched. A replay never starts one.
- **`seq` rises in the transaction that stores the message**, so a redelivery cannot
  count twice. `prazoTurno` is not null exactly while a customer waits for the AI, and it
  is what the sweep looks for.
- **`processarTurno.ts` decides twice**, before and after the model, with the shared rules
  of `@delfrance/schemas` (`bloqueioTurno`). Whatever changed in between discards the
  answer. A turn never ends in silence: limit, failure or doubt calls a person.
- **Shadow writes only** the turn log, the counters, the transcription of a voice note and
  the status of the session. It sends nothing and does not touch what operators see.
- **A suggestion is a message of the person who sends it** (`lib/ia/sugestao.ts`): it carries
  their `user_id` and only the turn's id (`sugestaoIa`), never `autorIa`. So the model does
  not introduce itself there, and code adds no "assistente virtual".
- **One suggestion is open at a time, `controleIa.sugestaoId`.** A newer answer, a message a
  person typed, "Descartar" and "Trocar cliente" end it. What a person types ends it in the
  claim that sends it (`claimOutbound`), not when it is written: it may never leave.
- **`atendimentoIa.aguardandoPessoaDesde`** is the chat queue, the sound and the bell. It is
  set by a suggestion and by a hand-over, never while the account is in shadow mode, and
  cleared by an answer. A refused send (`failMensagem`) sets it again (`voltarAEsperar`).
  Entering a conversa is enough to leave the queue (`esperaPessoaDesde`).
- **Freight**: `lib/ia/frete.ts` asks `apps/melhor-envio` for carrier quotes, as this service
  and not as a user. The tool (`cotar_frete`, in `@delfrance/data`) exists only while
  `configAtendimentoIa.integracoesFrete` names an integration, and only quotes a CEP the
  customer wrote. ⚠️ A product with no weight or measures gets no carrier quote: nobody checks
  the price before a customer reads it.
- A customer's text is masked before it reaches Google and before it reaches the log. Logs
  of the function carry ids and codes only.
- **`scripts/avaliar-atendente.ts`** runs that same turn (`gerarTurno`, the real tools, the
  real answer check) over made-up cases, or over masked openings of old chats. Only Google
  is real and nothing is written. A person runs it before a new prompt or model
  (`scripts/README.md`); `pnpm test` runs every case offline with a scripted model. A new
  tool or rule brings its cases with it, in `scripts/avaliacao/casos.ts`.
