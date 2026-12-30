# apps/mercado-livre

API-only Firebase **App Hosting** backend for the Mercado Livre sales-channel
integration — one deployable backend per channel (deploy/scale/failure
isolation, mirroring the legacy per-channel Cloud Run services). It **imports**
the channel logic from `packages/integrations/mercado-livre` (the library) and
hosts the channel's HTTP routes + a nested Cloud Functions codebase. Modeled on
`apps/melhor-envio` (App Hosting backend) + `apps/nfe` (nested `functions/`).

## Layout

`lib/marketplace/` is **organised by theme**, one folder per domain, each with
its own `README.md` — read `lib/marketplace/README.md` first, it indexes them
all and records the cross-theme edges. There is deliberately **no barrel
`index.ts`**; importers reach concrete files
(`@/lib/marketplace/pedidos/orderImport`).

| Folder | Owns |
| --- | --- |
| `core/` | channel context, token store, HTTP responder, link refs — the shared sink |
| `conta/` | OAuth connect, PKCE state, ML test users |
| `notificacoes/` | webhook ingestion, Cloud Tasks queue, backstop sweeps |
| `pedidos/` | the order → pedido import pipeline |
| `claims/` | claims & mediations |
| `devolucoes/` | "Auditar devolução no marketplace" — the ML verdict builder, reader and daily re-check |
| `chat/` | perguntas, post-sale mensagens, outbound send |
| `importacao/` | product import, ML → ERP |
| `mass-import/` | the resumable "importar todos os anúncios" job |
| `reparo-uptin/` | #2094 one-time repair of inherited UPtin links (`reparo:uptin` CLI) — its `README.md` is the runbook |
| `pedidos-a-despachar/` | cutover catch-up of paid orders still to ship (`pedidos:a-despachar` CLI) — its `README.md` is the runbook |
| `anuncios/` | publishing & listing lifecycle, ERP → ML |
| `estoque/` | stock sync |
| `preco/` | price sync |
| `size-charts/` | grades de tamanho |
| `categorias/` | category tree & catalog metadata |
| `nfe/` | NF-e upload to ML |
| `frete/` | `int_frete` ⇆ ML conta sync — a binding of `@delfrance/data/admin/frete` |

⚠️ Three things bind to these paths from **outside** the app and red CI on a
move: `tools/deploy-env/preflight.mjs` (reads `estoque/bulkEstoquePlan.ts` from
disk), and the two path-keyed inventories
`packages/config-eslint/rules/{firestore-transaction,reserva-arithmetic}-inventory.test.js`.

The per-surface notes below stay the authority on behaviour.

- `app/api/health` — uptime check (no auth).
- `app/api/marketplace/mercado-livre/devolucao/auditoria` (+ `/ciente`) — `PERM.pedido.write`-gated
  "Auditar devolução no marketplace": one check of a devolução's origin sale (fees from the
  billing report, reputation from `affects-reputation`) through the shared core
  `@delfrance/data/admin/auditoria-devolucao`; `200 { auditoria }`, `422 { error: <motivo> }` for a
  target that is not auditable. `/ciente` stamps `cienteEm` and resolves the aviso (404 when there is
  no audit). Logic in `lib/marketplace/devolucoes/` — read its README for the honesty rules.
- `app/api/marketplace/mercado-livre/rastreio` — **#759**: `PERM.frete.read`-gated
  carrier tracking link for a persisted pedido. Resolves the current ML shipment
  and account, then calls `GET /shipments/{id}/carrier`; no freight writes.
  The Frete tab and order-row action share the browser control. Unavailable
  tracking is `409 ML_RASTREIO_INDISPONIVEL`; unsafe URLs are `502 ML_BAD_RESPONSE`.
- `app/api/marketplace/mercado-livre/oauth/start` — **#291**: `PERM.integracao.write`-gated;
  mints a signed `state` and returns the ML consent URL (`channel.oauthFlow.start`).
  **#821**: it also RECORDS the attempt (`putOauthState`) before handing out the URL —
  the state's `nonce` plus, when `MERCADO_LIVRE_PKCE_ENABLED=1`, a fresh PKCE
  `code_verifier` whose S256 challenge rides the consent URL.
- `app/api/marketplace/mercado-livre/conta` — `PERM.integracao.read`-gated connection
  status (`/users/me` identity, or `connected: false` when the credential is dead).
- `app/api/oauth/mercado-livre/callback` — **#291**: public browser redirect target;
  the signed `state` is the only trust anchor → verify → **redeem the attempt** →
  exchange code → persist. ⚠️ **#821/T3**: verifying the HMAC is not enough — it proves
  integrity, not freshness-of-use, so a captured `state` used to be replayable for the
  whole 10-minute window and a replay OVERWROTE the account's credential with whoever
  drove the second callback. `consumeOauthState` is the anchor that makes it single-use;
  it runs BEFORE the exchange and its failure is `reason=bad_state`, never `exchange`.
- `app/api/webhooks/mercado-livre` — **#290**: ML notification receiver (`topic`+`resource`
  callbacks — ML does NOT HMAC-sign; contrast Shopee); validates + enqueues onto the
  `processMercadoLivreNotification` Cloud Tasks queue and acks 200 fast (no Firestore
  write on the happy path — see `lib/marketplace/notificacoes/mlTasks.ts` + `functions/DEPLOY.md`).
- `lib/marketplace/notificacoes/webhookOrigin.ts` — **#811**: the receiver's only inbound origin check.
  There is no signature to verify (confirmed against the 03/08/2026 Notificações reference:
  no `x-signature`, no manifest, no shared secret — the `ts=…,v1=…` scheme people find is
  **Mercado Pago**), so this is an `application_id` comparison against `MERCADO_LIVRE_CLIENT_ID`
  (foreign ⇒ 403 before any enqueue or write). A self-silencing header-name inventory
  rode along until the first live run (2026-08-19) settled the signature question from real
  traffic — **no signature header of any kind**, matching the written reference — after which
  it was removed. ⚠️ Do not re-add it: the question is answered, and the remaining follow-up
  is a secret path segment on the callback URL. It fails OPEN only when unconfigured — a misconfigured
  backend must not be able to stall the stream, since ML disables a topic after ~1h of non-200.
  Since 2026-12-18 a notification it would enqueue with NO `application_id` is refused like a
  foreign one (403, logged `disposition="recusado"`); pings and ignored topics without it still ack 200.
  ML's published notification source IPs were considered and **declined** (an undocumented
  rotation would reject every genuine notification). Follow-up if the logs show no signature
  header: a secret path segment on the registered callback URL.
- `lib/marketplace/notificacoes/notificacao.ts` — this channel's webhook adapter: `parseNotificationBody`,
  the dispatch-by-topic `processNotificationPayload`, and a `defineNotificationPipeline({...})`
  binding. The resilience behaviour (retry disposition, failures-only persistence, the
  durable-cursor sweep) is the SHARED core in `@delfrance/data/admin/notifications` — see the
  `webhook-notifications` skill. This channel is the one that needs a PHASE-aware
  `toDisposition` (an unparseable `resource` drops in the task but parks in the sweep).
  It is also the channel that motivated the **DEFERRED lane** (#808): a notification whose
  seller has not connected their account is `defer`, not `fail`, so it leaves the hourly pool
  entirely, is re-driven once a DAY for `MAX_TENTATIVAS_DEFERRED` days, and is pulled back into
  the hot lane by `redriveDeferredForUserId` the moment `onIntegracaoMercadoLivreChanged` sees
  that seller's `user_id` land on an active integração. As `fail` it parked terminally ~6h in,
  so a seller connecting the next business day lost the whole backlog. ⚠️ The re-drive query
  needs the `(status, user_id)` composite index. Guard C in
  `notificationGuardrails.test.ts` only checks `(status, processedAt)`; **guard D** in the same
  file covers this one generically — it reads the re-drive query out of this file's source,
  derives the required index from it, and compares with `indexSatisfies`, which honours `order`.
  (The hand-rolled block that used to sit in `notificacao.test.ts` compared `fieldPath` only, so
  flipping `user_id` to `DESCENDING` passed it while breaking the query — #823.)
  ⚠️ `docIdOf` is `p.id ?? derivedDocId(p)` (**#807**). Three producers hand the store a
  payload ML gave no `_id`/`id` for — the order backfill (synthesised, so there IS no ML
  event), a `missed_feeds` entry whose `_id` is absent or path-shaped, and a body carrying
  neither — and an auto doc id means `store.create`'s ALREADY_EXISTS collision, the whole
  dedup mechanism, never fires. The fallback is `<topic>:<resource>` (slashes to `_`, then
  back through `asDocId`): `topic` because `orders_v2`/`orders` share `/orders/<id>`, the
  WHOLE resource because `<topic>:<last segment>` would collide `/orders/7` with
  `/shipments/7`. The doc's `id` FIELD stays null — the derived value keys the document, it
  is not a claim ML issued one.
- `lib/marketplace/notificacoes/missedFeedsSweep.ts` — **#812 / #1292**: the daily
  05:00 application-wide missed-delivery backstop. `missedFeedsAccess.ts` enumerates
  active ML integrations in document-ID order and selects the first refreshable
  token that can read `items` for the first configured site. Seller-only 401/403s
  are skipped without revoking grants; outages are failures, never "no account".
  It pages the feed ONCE per app, preserving each entry's `user_id` for the existing
  queue's seller routing and deferred lane. `items` is always read per site
  (`MERCADO_LIVRE_MISSED_FEEDS_SITE_IDS`, default MLB); an unfiltered stream adds
  the other topics. Only an explicit missing-site 400 switches that stream to
  separate non-ignored known-topic streams. Unknown topics and ignored topics
  are counted separately. `actions` survives; `request`/`response` do not.
  No cursor: late-filed entries and 48h retention require daily complete drains.
  All streams share in-tick dedup; failed enqueues do not consume a dedup key.
  Health is `missedFeedsMercadoLivre/app-<appId>`, protected against older
  overlapping runs, with `lastSuccessAtUs` advanced only on complete coverage.
  Missing access, stream errors, page caps and time exhaustion fail the scheduled
  invocation. Ships OFF behind `MERCADO_LIVRE_MISSED_FEEDS_ENABLED`.
  `probe:missed-feeds --project <id>` reports sanitized live contract evidence
  without enqueueing; token refresh may persist a fresh credential. Live provider
  verification remains required before acceptance; agents do not deploy.
  ⚠️ The first live answer (2026-12-15) was an EMPTY feed sent as
  `{"messages":null}`, not `[]` — it failed discovery as `ML_BAD_RESPONSE` until
  `mlMissedFeedsSchema` folded null to empty; a non-empty page is still unobserved.
- `lib/marketplace/core/mercadoLivre.ts` — resolves an `integracao` account into a
  `ChannelContext` (newest valid token or a concurrency-safe refresh) + the plugin channel.
- `lib/marketplace/core/tokenStore.ts` — the durable-token store over the admin-only
  `integracao/{id}/tokenDuravel` subcollection (the OLD Flutter wire shape — kept
  because the migrated corpus carries it, not because a second app writes it;
  leased refresh).
- `lib/marketplace/conta/oauthState.ts` — **#821**, the connect flow's two trust anchors.
  The implementation is the SHARED module `@delfrance/data/admin/oauth-state`
  (extracted in #1034 and now serving all three OAuth channels); this file is a thin
  binding holding only what is per-channel — the `integracao/{id}/oauthState`
  subcollection and the `MERCADO_LIVRE_PKCE_ENABLED` flag. The shared module signs and
  verifies the HMAC state (RETURNING its `nonce`), keeps the per-attempt record at a
  FIXED `current` doc id so a new attempt overwrites the previous one (one doc per
  integração — no TTL policy, no sweep), and redeems it inside a transaction,
  re-deriving every branch from the `tx.get` snapshot (root `CLAUDE.md` rule 7): two
  callbacks racing one nonce contend on OCC and the loser is REJECTED, which is the
  intended outcome for a single-use value. ⚠️ Do NOT reintroduce logic here.
  ⚠️ PKCE is a per-application toggle in ML's DevCenter and its docs are explicit that
  once it is on the parameters become MANDATORY — so the flag and the toggle are flipped
  together for a given `client_id`. The prod application is shared with the legacy Flutter
  connect screen, which sends no `code_challenge`; staging has its own application.
- `app/api/marketplace/mercado-livre/usuarios-teste` + `lib/marketplace/conta/testUsers.ts`
  + `testUserStore.ts` — the dev-only bootstrap for an end-to-end run: mint ML's
  seller/buyer **test users** and store them under `integracao/{id}/usuariosTeste`
  (admin-only, deliberately OUT of `ALL_DOMAINS` — it holds a password in the clear —
  so rules-gen emits nothing and Firestore default-denies). ML has no sandbox; these
  are real production accounts, capped at **10 per real account**, never listed by any
  endpoint, and the password is shown **once and never reissued**.
  ⚠️ That last fact is the whole design. A mint whose result is not persisted has
  permanently spent a slot and produced nothing, so: persist each user before minting
  the next, reuse anything already stored (doc id = the role, so a retry costs zero
  slots — rule 7 tier 0), and **revoke the bootstrap conta's credential only once both
  are durable**. `testUsers.test.ts` asserts the INTERLEAVING, not the final state;
  all three orderings are mutation-proven.
  ⚠️ **A `role` in the POST body switches to `modo: 'novo'` — ONE fresh account,
  reusing nothing** (#1087: Mercado Pago stops accepting purchases from a buyer and it
  has to be replaced without re-minting the working seller). That suspends rule 2 and
  **nothing else**: the write still lands the instant ML answers, the revocation still
  runs last. What replaces rule 2 is the doc id — `${role}-${mlUserId}` (`docIdAdicional`),
  derived from ML's own response so it cannot collide, written with `store.create`
  rather than `put` so a collision FAILS (`ML_USUARIO_TESTE_DUPLICADO`) instead of
  overwriting a password nothing reissues. ⚠️ Do not collapse `put` and `create`: `put`
  is IDEMPOTENT for the same ML account (re-writing identical content is what makes a
  partial re-run of the PAIR safe) and `create` refuses any existing document. Neither
  can replace a stored credential — `put` was a bare `set`, safe only by the argument
  that `reutilizavel` had just read the role as absent, and that argument lived outside
  the write; it now re-derives the check from its own `tx.get` (class A in the
  transaction inventory).
  ⚠️ **`list()` carries the DOC ID out to the wire, and that is load-bearing.** Every
  buyer record says `role: 'comprador'` whether it sits at the pair's bare `comprador`
  document or an additional mint's `comprador-<mlUserId>`, so the records alone cannot
  tell "the new buyer landed beside the old one" from "it landed on top of it" from "it
  was never created". Nothing may write `docId` back: the stored schema is strict,
  `toRecord` is the only producer of a written record and returns a bare record, and
  the doc id is attached only AFTER a read.
  ⚠️ **`credencialRevogada` is also apps/web's CAPABILITY PROBE — never drop it, never
  make it optional.** Before the single-role mint this route ignored its body entirely,
  so a backend older than that answers a `{role}` POST by running the PAIR bootstrap:
  it reuses both stored accounts, mints nothing, revokes the credential anyway and
  returns **200**. `apps/web` calls the DEPLOYED backend even in local dev and its
  `call<T>()` casts rather than validates, so all of that arrived as a success — the
  list did not change, and the reveal modal showed `usuarios[0]`, which for the pair is
  the SELLER, under a "Comprador" badge with the seller's password. `exigirMintAvulso`
  in `apps/web/lib/mercado-livre/client.ts` now refuses any response that is not
  exactly one freshly-minted account of the requested role, and dates the backend from
  that field's absence. ⚠️ The check cannot move here: the half that is wrong is the
  half not running this code.
  ⚠️ **The ten-slot cap is now refused server-side** (`ML_LIMITE_USUARIOS_TESTE`, 409,
  before any mint) against `USUARIO_TESTE_LIMITE_POR_CONTA` in `packages/schemas` —
  shared with the counter apps/web shows. ⚠️ It compares what WE stored, which is a
  **floor**: ML lists nothing, so another integração or a hand-rolled `curl` spends from
  the same ten invisibly. Both the error and the UI say so rather than presenting the
  number as exact.
  ⚠️ `POST` deletes every `tokenDuravel` doc on the conta it used — intended (that
  account is a real seller account and must not stay connected), but it is why the
  gate is an explicit `MERCADO_LIVRE_TEST_USERS_ENABLED=1` rather than a `NODE_ENV`
  check: apps/web calls the DEPLOYED backend even in local dev, and #1059 is the
  worked example of a `NODE_ENV` escape disabling a guard in the one job that needed
  it. Unset ⇒ 404, checked before auth.
  ⚠️ **That revocation is why the NEXT mint needs a reconnect, and it is a
  precondition rather than a fault.** `resolveChannelContext()` runs BEFORE every guard
  in `criarUsuariosTeste`, so once the credential is gone the route answers 409
  `ML_REAUTH_REQUIRED` even for a call that would have minted nothing. The additional
  mint therefore takes `manterCredencial` to opt out — ⚠️ **defaulting to FALSE (i.e.
  revoke)**, refused outright when sent without a `role`, and validated by a
  `z.strictObject` so an unknown key, a wrong type or an absent field all fail CLOSED.
  A security step a typo can switch off is #1059's shape. The pair bootstrap keeps its
  unconditional revocation and ignores nothing.
  ⚠️ `criarUsuarioTeste` in the integrations package bypasses `parseOk` on purpose:
  that helper puts the RAW BODY into `MercadoLivreValidationError`, and `respond.ts`
  logs a validation error's payload straight to the log stream — the exact route #1015
  leaked an OAuth token response by.
- `app/api/marketplace/mercado-livre/chat/{responder,pergunta-acao}` +
  `lib/marketplace/chat/chatOutbound.ts` — **#533**: answering a pergunta or a post-sale
  thread from the unified inbox, plus ML's two question-moderation actions.
  ⚠️ **HTTP, not a Firestore trigger, and that is the design.** WhatsApp sends by
  writing a mensagem and letting `sendOutbound` transmit it, which buys free retries —
  worth it when failures are TRANSIENT. ML's are not: a reply is single-shot and its
  refusals are terminal and operator-actionable (already answered, thread blocked,
  mediation open, grant dead), so the operator must see the real reason with their
  text still on screen. A refusal is `ChatOutboundRefusedError` → **409 carrying its
  own code**, which the composer renders verbatim.
  ⚠️ `conversa.respostaBloqueada` is a UI hint written by the importer and STALE BY
  CONSTRUCTION — a question can be answered on ML's own site between the last import
  and the click. The spine never trusts it: it re-reads the question or the pack and
  that read is the authority (it is also where the LIVE `seller_max_message_length`
  comes from, so nothing hardcodes 350).
  ⚠️ **Send FIRST, write second.** A mensagem written before the ML call leaves a
  phantom reply whenever ML refuses — #817 inverted: instead of a message that never
  sends, a message that never existed.
  ⚠️ `pergunta-acao` is gated on **`PERM.mensagem.delete`**, not `.write`: a deleted
  question leaves the listing for everyone and a blocked buyer cannot ask on any of
  the seller's items, and neither is undoable from here. Neither action writes to the
  thread — ML changes the question's `status` and the importer is the one writer of
  that state.
  ⚠️ **A post-sale reply's `to.user_id` is DERIVED per thread, never a constant.**
  ML's messaging-Agent architecture (02/02/2026) rolls out *progressively* — its own
  reference says "começando pela logística Full" — so at any moment some threads route
  through the agent and some still through the buyer, and nothing outside a thread
  says which. The two mistakes fail differently, which is why this cost a live test to
  find: the agent on a NOT-yet-migrated thread is a hard `400 to_user_id … does not
  belong to pack` (observed on pack `2000018143664980`), while the real buyer id on a
  migrated one is a **200 that reaches nobody**. `postSaleRecipientUserId`
  (`orderMessageMapping.ts`) answers it from the pack the send path already reads:
  the newest counterparty message's `from.user_id` — the address ML itself just
  delivered from, correct under both flows and self-correcting as the rollout
  advances — then `conversation_status.path` naming a `/conversations/` segment.
  ⚠️ **`/conversations/` is the ONLY discriminator.** `sellers` (plural) appears on
  ordinary legacy threads too — the 400 above quotes it — so reading the plural as
  the tell re-breaks exactly the threads this fixed.
  ⚠️ Nothing resolves ⇒ **409, never a guessed agent**. A thread reaching that point
  is by construction one we have no evidence about, so either default is a coin flip;
  and since the buyer must start every post-sale conversation the population is
  near-empty, which makes the refusal a *sensor* rather than a cost. The recipient is
  written **nowhere** — `sender_id` means "the human counterparty" and
  `acaoPerguntaMercadoLivre` reads it back to call `blockUserFromQuestions`.
- `lib/marketplace/claims/claim{Import,Mapping,Ids,Attachments,Actionability,Cliente}.ts` —
  **Step 14 + #768**: one ML claim → an Incidente on the pedido, plus a chat Conversa
  and its Mensagens, at the BYTE-EXACT legacy doc ids so re-processing a claim the
  Flutter app already imported UPDATES those docs instead of forking them.
  ⚠️ **The Incidente and the Conversa are gated DIFFERENTLY, and that asymmetry is
  the design.** The incidente is pedido business history — refunds, returns, the
  mediation outcome — and stays valuable long after the claim closes, so it is
  written for EVERY claim. The conversa is a surface an attendant is expected to
  answer in, so it is created (and kept answerable) only while
  `players[role=respondent].available_actions` still holds a `send_message_to_*` —
  `claimActionability.ts`. A thread nobody can reply on is #817 with extra steps.
  ⚠️ It closes, it never deletes: a claim that stops being answerable keeps every
  message it ever had and gains `respostaBloqueada` + `atendido`. The close — and
  the REOPEN, when a send action comes back — ride the ordinary conversa update:
  ONE transaction gated on the provider watermark `ultimaModificacaoIntegracao`
  (ms, `claim.last_updated` and nothing else). The gate is `>=`, because ML does not
  reliably bump `last_updated` when the actions drain away, so an equal snapshot
  must still apply; a strictly older one is refused in BOTH directions. ⚠️ Never
  gate it on `ultima_modificacao` again: operators write that on every rename and
  etiqueta change, so an edited conversa looked permanently newer than the wire —
  and the out-of-band close that used to sit outside that gate could only ever
  close, never reopen. `estadoConversa` is operator triage state and is never
  touched by any of it.
  ⚠️ **The incidente write is watermarked too (#1772)** — `claimIncidenteTx.ts`, one
  transaction on `relogioProvedorUs` (µs, the field Shopee's returns already use).
  It used to be a bare get → merge, so an OLDER snapshot landing last reopened a
  closed claim and re-blocked despacho / NF-e / finalizar. Never gate it on
  `ultimaModificacao`: operators stamp wall-clock µs there.
  ⚠️ **Identity is a CLIENTE** (#768). `claimUsuario.ts` — which minted a sem-auth
  `usuarios` doc per ML buyer — is deleted; `usuarios` is now only for people who can
  log in. The pedido already names the cliente, so `claimCliente.ts` does exactly one
  thing: stamp `idMercadoLivre` when absent, so the cliente a pre-sale QUESTION
  created and the cliente the ORDER created converge instead of forking. It is
  fill-only-when-absent — a disagreeing stored id is logged and left for a human.
  ⚠️ `estadoEnvio` on a claim mensagem comes from `sender_role`, NOT a constant.
  Legacy stamped `enviado` on every message including the buyer's, and it only
  rendered right because the synthetic usuario satisfied `MensagemBubble`'s second
  test (`user_id === customerUid`). Nothing writes `user_id` now, so direction rests
  on `estadoEnvio` alone. A `rejected`/`moderated` message of OURS lands as `erro` —
  ML never delivered it.
  ⚠️ **That last sentence was only half true until #1320, and it is the shape of
  mistake to watch for.** The synthetic usuario was load-bearing in BOTH
  directions: `user_id === customerUid` for inbound *and* `user_id === myUid` for
  outbound. The port fixed the inbound half with `recebido` and left the outbound
  half with no rule at all, because `MensagemBubble` took the SIDE from `user_id`
  alone — so every ML reply we sent rendered on the buyer's side, grey and without
  a delivery tick, on all three ML origens at once. The renderer now takes the side
  from `ehEstadoDeSaida` when a message has no author. Writing the state correctly
  is necessary and was never sufficient: a contract asserted in a comment on the
  producer side is not one the consumer is keeping.
  ⚠️ The mensagem doc id stays the legacy five-field digest even though ML now
  publishes a per-message `hash`. Re-keying would rewrite every already-imported
  message under a new id — a thread-wide duplication of history — to fix a collision
  case ML itself flags with `repeated`. The field is modelled, not used.
- **Claim RESPOND** (#768) — `chatOutbound.ts` gained an `mlclaims` branch and
  `packages/integrations/mercado-livre/src/incidentRespond.ts` implements
  `respondIncidentMl`. ⚠️ It used to be described as "the last unimplemented
  `MarketplaceChannel` member"; that contract was deleted in #815 (ADR 0015) and
  `claimResolve.ts` calls the function directly. ⚠️ `refundAmount` changed units
  with it — see the partial-refund ⚠️ below, the ONE authoritative statement of
  that in this file. Do not restate it here: a unit rule written twice is the
  #1369 shape, and both copies read correct while disagreeing.
  ⚠️ Every action is gated on `players[role=respondent].available_actions`, read
  LIVE on each call — ML decides what a seller may do from the stage and status,
  and the list empties as the claim closes. An unavailable action is a 400, so
  the gate refuses first and names what IS available.
  ⚠️ **`receiver_role` is derived, never assumed.** Once a mediation opens ML
  routes the seller through the mediator and REFUSES a message aimed at the
  complainant, so `send_message_to_mediator` outranks
  `send_message_to_complainant` wherever both appear.
  ⚠️ **Partial refund is a PERCENTAGE off an allow-list, never an amount — and
  `refundAmount` is in REAIS.** (It read "minor units like every other channel"
  until #815; there is no plugin contract, and no "every other channel", any more.
  The `/reclamacao/acao` wire still carries centavos as `valorReembolsoMinor`, and
  `claimResolve.ts` is the SINGLE place that converts — moving that conversion
  outward changes a live refund's wire format, so a web deploy landing before this
  backend would refund 100x wrong. `incidentRespond.test.ts` pins the unit with a
  near-miss: a centavos value must be REFUSED, never matched.) ML accepts only the
  percentages `GET …/partial-refund/available-offers` returns, rejects 100% on
  that endpoint, and — the dangerous part — **defaults a MISSING percentage to
  50%**. So an amount with no exact offer is refused with the list of real ones
  rather than rounded to the nearest: a refund is not a value worth approximating.
- **Claim RESOLUTION routes** (#364) — `app/api/marketplace/mercado-livre/reclamacao/`
  `{estado,acao}` over `lib/marketplace/claims/claimResolve.ts`: the surface that
  finally REACHES the verbs above. `respondIncidentMl` had existed since #768 with
  no caller at all — refund, partial refund, allow-return and open-dispute were
  implemented and unreachable.
  ⚠️ `claimResolve.ts` deliberately takes **no** `db`, and that absence IS the
  enforcement: `claimImport.ts` stays the single writer of incidente state, so root
  `CLAUDE.md` rule 7 tier **0** applies — the race is made impossible rather than
  guarded. A module holding no Firestore handle cannot become a second writer by
  accident.
  ⚠️ Availability is a SNAPSHOT, re-read LIVE on every call, so the UI must never
  cache it — the list empties as the claim closes.
- `lib/marketplace/chat/orderMessageAttachments.ts` — **#1162**: post-sale message
  attachments downloaded into Storage as `Arquivo`s, the `mlped` sibling of
  `claims/claimAttachments.ts`. Before it, an attachment arrived as TEXT only and the
  operator had to leave the ERP to see it; that `[n anexos]` note stays as the
  FALLBACK, because silently dropping one is worse than not having it.
  ⚠️ **Not symmetric with the claims endpoint**, in three ways that each cost a
  round trip: `site_id` is a REQUIRED query param (omitting it is a documented
  400); the limits differ (25 MB and TXT allowed, vs the claim endpoint’s 5 MB
  and no TXT — hence a separate `ML_POST_SALE_ANEXO`); and ML documents **no 404**
  for this route, only 400 and 500, so a permanently missing file arrives as a
  **500** and MUST classify as deterministic or the task retries forever.
  ⚠️ The attachment mensagem takes its PARENT message’s direction — stamping every
  one `enviado` renders the buyer’s photos as our own outgoing messages, the exact
  bug the claims path had to fix. `bucket: null` degrades to skip-all with ONE warn
  per message: losing the customer’s message because Storage was unavailable would
  be far worse than losing the photo.
- `lib/auth` binds the shared verifier in `@delfrance/data/admin/auth`;
  `lib/firebase` owns this backend's SDK initialization. Shared primitives keep
  deployments and logs independent without copying security decisions (#1431).
- `functions/` — the nested Cloud Functions codebase (deploy-artifact sub-build; see
  `functions/DEPLOY.md`). Covered by this app's typecheck/lint/test tasks.

## Testing

Four suites, deliberately separated by filename (each config includes only its
own suffix, and `vitest.config.ts` excludes the other three):

- **Offline** — `pnpm --filter @delfrance/mercado-livre-app test` (`*.test.ts`). Run by
  `ci-mercado-livre.yml` in `ML offline (unit)`, **not** by `ci.yml`: that workflow
  excludes this workspace and `@delfrance/integrations-mercado-livre` from
  `turbo run test` (`ci.yml:95-102`), an exclusion this lane owns. ⚠️ It used to say
  the opposite here — "runs in `ci.yml` on every PR, which has no `paths:` filter, so
  this coverage can never develop a hole". The `paths:` half is true and the
  conclusion does not follow: `ci.yml` filters by **workspace**, so an assertion in
  this suite runs only when `ci-mercado-livre.yml`'s scope job says the ML app is
  affected, and that scope is the `workspace:*` closure of
  `@delfrance/mercado-livre-app` — which contains no sibling APP. A test here that
  asserts something about `apps/web` therefore runs nowhere on a web-only PR (#1255
  shipped one and had to split it). Assert about a workspace from inside that
  workspace; `ci.yml` still lints, typechecks and builds the full graph unfiltered.
- **Firestore integration** — `test:firestore` (`*.firestore.test.ts`), run by
  `ci-mercado-livre.yml` under
  `firebase emulators:exec --config firebase.mercado-livre.json --only firestore`.
  Not a turbo task, so `turbo run test` cannot reach it. It exists because the offline
  suite mocks Firestore away entirely: it covers the real `createTokenDuravelStore`
  (including the dual-lineage read across Flutter's auto-id docs and this app's
  `current`, and the leased refresh under real contention), the notification store's
  ALREADY_EXISTS/NOT_FOUND semantics, the receiver writing a real failure doc via the
  `MERCADO_LIVRE_TASKS_DISABLED` valve, `exchangeAndPersist`, and the test-user store
  (role doc ids, `create` refusing an existing doc id rather than overwriting a stored
  password, and `deleteAll` clearing BOTH tokenDuravel lineages — the offline suite
  mocks Firestore away, so neither a `current`-only delete nor a `set`-shaped "create"
  can be caught there).

- **Cloud Tasks round trip** — `test:tasks` (`*.tasks.test.ts`), run by the same workflow
  under `--config firebase.mercado-livre.tasks.json --only firestore,functions,tasks`.
  It serves the REAL functions codebase (built first by `prepare-deploy.mjs`, since
  `predeploy` hooks do not run under `emulators:exec`) and drives
  receiver → `mlTasks.ts` enqueue → tasks emulator → the real
  `processMercadoLivreNotification` → a real Firestore write. ⚠️ The enqueuer's region and the TASK
  functions' region MUST match — a mismatch is the silent drop `mlTasks.ts` warns about,
  and it is what this test detects. Both are `MERCADO_LIVRE_TASKS_REGION` (inlined into
  the bundle), which is deliberately NOT `FUNCTIONS_REGION`: Cloud Tasks and Cloud
  Scheduler do not exist in every region, so where they are absent the fourteen queue/schedule
  functions (5 `onTaskDispatched` + 9 `onSchedule`, counted from `functions/src/index.ts`)
  live one region away from the six Firestore triggers. See `functions/DEPLOY.md`. It uses a seller with no integração so the path needs no ML API call, no
  token and no real secret, and executes only classic queries (the Pipelines API does not
  run in the emulator; `bulkEstoquePlan.ts` is bundled but never executed on this path).

- **Staging, Enterprise** — `test:staging` (`*.staging.test.ts`, `vitest.staging.config.ts`),
  run by the same workflow's `ML staging Enterprise queries` job with the
  `FIREBASE_*_STAGING` secrets (`optional:not_fork`: a fork PR cannot read them, and the gate
  names that skip); locally it reads `FIREBASE_PROJECT_ID` + `FIREBASE_SERVICE_ACCOUNT[_PATH]`
  from the repo-root `.env.local` and skips without them — in CI `ML_STAGING_REQUIRED=1`
  turns a missing credential into a failure, never a silent green. It exists because every
  other suite runs Firestore as a fake or as the STANDARD-edition emulator, and the staging
  database is ENTERPRISE: an unindexed query there full-scans and bills instead of failing, and
  classic `explain()` is refused. `auditoriaNaoEnumerados.staging.test.ts` (#1200) drains the
  link audit's collection-group walk — one stored ref form at a time, as the audit runs it —
  over real `DocumentReference` cursors (every link read exactly once), checks the pre-resolve
  re-read agrees with it, runs the tier-1 `adicionarContaSeViva` heal on a real transaction,
  runs the run's ONE open-avisos read on real docs (open rows only, and the in-memory filter
  keeps exactly one conta's), and judges the plan of both queries' SDK pipeline translation
  (`db.pipeline().createFrom(…)` of the production builder's PROJECTION-LESS half —
  `consultaDaVarreduraSemProjecao` / `consultaDosAvisosAbertosSemProjecao` — never a hand-built
  copy) with `lib/firebase/explainPlan.mjs` — the one copy of those verdicts, shared with
  `scripts/check-stock-indexes.mjs` and unit-tested in `explainPlan.test.ts` against REAL plans
  captured on staging (`lib/firebase/__planos__/`). ⚠️ Never explain the projected query:
  `createFrom` emits its `select` BEFORE the `exists(__name__)`/`sort(__name__)` stages it
  derives, the key is dropped, and the proxy returns zero rows and no plan (measured
  2026-10-08). ⚠️ A `contaOuterRef` push-down over an unbounded range (a bare `ranges: /`) and a
  cursor tested per entry print the same lines as the walks they must rule out, so neither
  passes on its shape: only on read counters under a ceiling the suite's seeded neighbours
  provably exceed (it asserts that, too). ⚠️ "Neighbours" includes one BELOW the range: an
  unbounded scan that stops at its Limit reads only what sorts before the ref form plus the
  page, so page 1 of a walk of every conta's links reads inside any ceiling unless something
  is seeded just below — the suite's conta `…-w`, three closed links per ref form. ⚠️ **Every
  plan case asserts a PASS, and it was not always going to**: on 2026-10-08 the walk proxy's
  `contaOuterRef in [both ref forms]` was sorted by a `MajorSort` (page 1 of an 8-link conta
  read all 8 index rows to return 2 — every page read the conta's whole remainder), and the
  avisos KEY RANGE the audit then read had no seekable access path (no avisos index leads with
  `__key__`: it scanned the whole collection). Those two proxy-plan findings are why the audit
  walks one ref form at a time (`==`, a `• Limit` that reads exactly the page) and reads the
  open avisos once per run (`avisos(resolvidoEm)` as the closed `[null]` point, scanning exactly
  the rows it returns — a range that ran on into the resolved history would scan the suite's
  seeded RESOLVED row too). A red there is a regression of one of those decisions — never a
  verdict to relax. ⚠️ A proxy PASS proves the index is READY and serves the predicate, not
  the classic query's own plan (Query Insights confirms that after a real run). ⚠️ It **never
  runs the full audit** (`runAuditoriaNaoEnumerados` enumerates every real staging conta and
  resolves tipo-wide) and **never creates an `integracao`** — the conta is a bare per-run
  string, so no real sweep can pick it up. Every id carries a per-run `e2e-ml1200-<8 hex>`
  prefix. ⚠️ The open-avisos cases need OPEN avisos, and an open row is what the staging bell
  reads: the suite's are addressed to a per-run `destinatarioUid` no operator has, and THAT
  is what hides them — the bell drops a row addressed to somebody else, and on a bell holding
  fewer than 50 open rows (staging's) they sit inside its window. Their early `criadoEm` only
  keeps them from displacing a real row from a newest-first page (the bell's 50, Shopee pass
  (b)'s 200). They live only for the suite's own run: `afterAll` deletes every produto
  subtree and aviso it wrote and FAILS if anything is left — or if the stale sweep's reads
  could not reach it — and `beforeAll` reclaims this suite's own leftovers older than 2h
  through the CG `contaOuterRef` prefix and two `avisos(resolvidoEm)` points (`[null]`, and
  the resolved witness's fixed sentinel), never a document-key range: neither `produtos` nor
  `avisos` has an index LEADING with `__key__`, so on the plan proxy a key range scanned the
  whole collection (2026-10-09). The deployed
  `onProdutoMercadoLivreLinkChanged` trigger heals the seeded class-2 drift as soon as its
  link lands, so the seed waits for that heal (≤30s) and undoes it before any case reads the
  drift — a case whose precondition was rewritten says so instead of passing vacuously.

⚠️ **Not covered, so do not read a green lane as more than it is:**
`scheduleDelaySeconds` — the emulator's dispatch loop is pure FIFO with no `scheduleTime`
predicate (`firebase-tools#8254`, open, triaged upstream as a feature request), so the
receiver's 10s order-family refetch delay cannot be observed; `mlTasks.test.ts` pins it
statically and the round trip uses a no-delay topic. Also uncovered: the nested
`functions/` **Firestore triggers** (the lane loads them but drives none), composite
**index declaration** (the emulator
auto-creates them; that is guard C/D in `notificationGuardrails.test.ts` — the staging suite
observes READINESS for the #1200 audit's two queries and the price job's anchors page only), Firestore
rules (the Admin SDK bypasses them — `ci-rules.yml` owns those), the Enterprise Pipelines
API (the emulator is Standard edition and still exposes `db.pipeline()`), and the ML API
itself. ML has **no sandbox** and its `refresh_token` is single-use and rotating, so no
lane may ever hold real ML credentials — a CI refresh would invalidate the token the
deployed backend is holding.

## Stock sweep tiers — read ADR 0014 first

The stock sweep (`lib/marketplace/estoque/bulkEstoquePlan.ts` + `estoqueSweep.ts`) runs three
tiers — a 15-minute incremental, a 02:00 daily and a monthly force-all — and it
**deliberately under-sends**. A kit whose component moved but which did not itself
sell is not a candidate on the first two tiers; the monthly pass corrects it.

That is not an oversight. The catalogue is mostly printed t-shirts modelled as a
kit of `{blank shirt, print}`, and **thousands of kits share the same two
components**, so propagating a component movement to the kits containing it costs
~2000 writes per sale — built, measured, rejected. Only per-order-line work is
affordable, which is why `sincronizarEstoquePedido` stamps `ultimaModificacao`
solely on kits named directly on a pedido line.

`apps/docs` → **ADR 0014, "Kit stock propagation and the tiered stock sweep"**,
carries the full arithmetic, the tier table, the `min(anterior, atual)` guard and
the rejected alternatives. Check any change in this area against it.

⚠️ **The monthly link audit is NOT a fourth tier — it sends nothing (#1200).**
All three tiers enumerate through the same two anchor terms (S1: `paiId == null`
AND `integracoesComProduto array-contains <conta>`), and a live anúncio whose
produto falls outside them is a candidate on none of them and leaves no skip row:
the array lost the conta (#804 class 2 — a lost trigger event; the cutover import
fires no triggers at all), or the link sits on a variation child (class 3).
`sweepMercadoLivreAnunciosNaoEnumerados` (02:30 on the 1st,
`estoque/auditoriaNaoEnumerados.ts`) walks each active conta's LINKS through
`anuncios/linksNaoEnumerados.ts` — the walk the price job's reconciliation already
ran, now shared, one stored ref form at a time (`contaOuterRef ==`, for both consumers
since #1862) — HEALS class 2 with the tier-1 `adicionarContaSeViva` so the
03:00 force-all enumerates the family again, and raises one
`anuncioForaDaSincronizacao` aviso per produto for what needs a human, resolved
only by a later COMPLETE walk plus a fresh re-read. Its avisos come from ONE read
per run of every open aviso (`resolvidoEm == null`, capped; a listing past the cap
resolves nothing), filtered in memory by tipo, canal and id. Firestore-only: no ML call, no
ML secret, gated by the master flag alone — never by `..._RECONCILIACAO_ENABLED`,
which is an ML-quota valve. ⚠️ The force-all is a force-all for ENUMERATION only:
`deveEnviarFamiliaCore` still skips a family with no net ERP movement since
`lastReconciliacaoAtUs`, so what a heal actually gets re-sent, and the documented
gaps, are in `functions/DEPLOY.md` → "The monthly link audit". Do not "fix" class 2
by widening S1 — the two-term shape is the measured economical one (#431/#890) —
and keep the audit's classifier and S1 together: `bulkEstoquePlan.test.ts`
evaluates the S1 `where` actually recorded against it, so a term added to either
reds there.

⚠️ **Wherever `MERCADO_LIVRE_STOCK_SYNC_ENABLED` is on, the COLLECTION_GROUP index
`produtoMercadoLivre(contaOuterRef ASC, __name__ ASC)` must be READY.** The audit's
walk rides it, and on Enterprise a missing index does not fail — it full-scans the
collection group and bills the bytes, every month. It needs no new deploy: #1191
declared it (`de225899e`, merged 2026-08-20) in the same commit as the
`produtos(paiId, integracoesComProduto, __name__)` anchor composite, so any index
deploy from a later tree carries both — but verify READY rather than assume it. The
audit's open-avisos read rides the declared single-field `avisos(resolvidoEm ASC)`
entry the same way (READY on staging, 2026-10-09).

⚠️ **`buildSendTasks`' `'conta-fora-do-produto'` rung is BY-IDS-ONLY.** S1
filters that same field server-side, in the execution that projects it, so no
sweep row can reach the rung; it fires only on the manual push
(`fetchStockFamiliesByIds` carries no anchor terms), and there it names one of
three states — trigger lag right after a publish, every link of the conta closed or
never published, or denorm drift (the state the audit heals). Keep both it and its
S6 projection: dropping the projection alone silently disables the check.

## Status

The channel is **code-complete** against the ML port master plan (Steps 1-14).
OAuth connect is live — code exchange + persistence (tokenDuravel) + the
concurrency-safe refresh + the conta status route, driven by apps/web's
`/canais/mercado-livre` UI. The webhook receiver enqueues onto the
`processMercadoLivreNotification` Cloud Tasks queue and acks fast, with an
`onSchedule` reprocess sweep behind it.

Per-topic handlers, as of the `processNotificationPayload` dispatch in
`lib/marketplace/notificacoes/notificacao.ts` — check that function, not this list, when it
matters:

| Topic | Disposition | Handler |
|---|---|---|
| `items` | `handled` | listing status-sync + the UP-migration takeover (#440/#441) + ML's category (#847) |
| `orders_v2`, `orders` | `handled` | order → pedido import (Step 9) |
| `payments` | `handled` | payment sync onto the pedido's embedded pagamento (Step 9); since #1087 it also BOOTSTRAPS a missing pedido |
| `shipments` | `handled` | shipment/`freteInicial` sync (Step 9) |
| `post_purchase`, `claims` | `handled` | incidente ALWAYS; conversa/mensagens only while answerable (Step 14 / #768). **Two keys, one handler** (#1322) — see the ⚠️ below |
| `questions` | `handled` | pre-sale question → chat conversa/mensagem import (#532) |
| `messages` | `handled` | post-sale pack thread → chat conversa/mensagem import (#532) |
| `items_prices` | `ack` | **permanent no-op** (#803) — persists nothing |
| `orders_feedback`, `stock-location`, `stock-locations` | `ack` | nothing to do; persists nothing |
| `public_offers`, `public_candidates`, `user-products-families` + `user_products_families` | `ignore` | never enqueued, never persisted (#813); live traffic sends the underscore spelling |

⚠️ **The ERP owns `estado` on the link doc — for User-Products listings too.**
`itemsStatusSync` used to defer on `isUserProductModel` and on `estado === 'am'`,
because the Flutter app drove those during a dual run. **There is no dual run and
there never will be one** (root `CLAUDE.md` rule 8) — so that guard stood down for a
writer that will not exist, and since `isUserProductModel` is true for every listing
a `user_product_seller` publishes, it silently skipped the entire future catalogue
(#1087). ML's own migration **tags** are now the only reason to defer, and each
deferral reports its own `ItemsSyncOutcome` so a skip is never again mistakable for
a sync. Do not reintroduce a link-only guard here.

⚠️ **A recategorization is NOT its own topic either — it arrives on `items` (#847).**
Mercado Livre moves listings between categories on its own ("recategorização
automática" for items published via API, since 29/10/2025, plus splits of its category
tree) and says so only through an ordinary `items` delivery with no field naming what
changed. `category_id` is **create-only** on our wire (`itemPayload.ts`), so a stale
stored value never reverts ML's change — it misleads every READER instead: the
size-chart binding on publish (which can block it), a new UP member's `POST /items`,
the editor's attribute grid. So `itemsStatusSync` and `reverificarAnuncio` write ML's
`category_id` onto the link, fill-only (an omitted field never nulls a stored one). On
a User-Products FAMILY each member's category is recorded on its own link and the
parent takes `foldFamilyCategoria` — **unanimity, never "latest member wins"**, inside
the same transaction as the status fold: members are delivered concurrently, and a
last-writer rule would flip the parent on every delivery while they disagree. The
category moves on its own evidence, even when the status fold cannot conclude.
⚠️ **Only LIVE members vote** (the status ladder's terminal rung — `closed` or removed
by moderation — is excluded, falling back to all when every member ended): ML need not
recategorize an item that no longer sells, so an ended member's last-known category
would otherwise veto every later move and freeze the parent on a stale value.

⚠️ **A moderation is NOT its own topic — it arrives on `items`.** ML publishes no
`moderations` notification topic (checked against its topic list); a policy pause
reaches us as an ordinary `items` delivery, and ML's *Gerenciar moderações* derives
the `moderation_reference_id` straight from it (`id` + **`-ITM`**). So the reason
lives in `itemsStatusSync`, not in a new receiver, and `TOPIC_DISPOSITION` is
unchanged. The sync reads `GET /moderations/last_moderation/{id}-ITM` only when the
fetched item's status says there is one (`precisaConsultarModeracao` in
`packages/schemas/src/produto/collection/mercadoLivreLink.ts`, beside the field it
gates — it moved out of this app in #1239 so `apps/web` could reach it) —
`under_review`, or a moderation `sub_status` —
so a healthy listing still costs exactly one `GET /items/{id}`, and a
moderation-endpoint outage cannot stall the `items` stream. A **404 is data**
("not moderated"); everything else rethrows, because persisting `[]` after a
failed read records "not moderated" and is indistinguishable from healthy.

⚠️ **The IMPORT is the third writer of `moderacoes`, and it diverges on failure
deliberately.** It reads through the same gate — so a healthy listing still costs
one `GET /items/{id}` — but places the call ABOVE every write (`importCategoriaChain`
and `resolveTaxonomia` both write Firestore before `assembleImportPlan` runs, so a
read below them could orphan docs), and it does **not** rethrow: for the other two
writers the status write IS the unit of work, while here a throw discards a produto,
its extraData, its stock, its photos and its children over a diagnostic. It degrades
to `null` — the field's **third value, "never asked"**, distinct from `[]` = "asked,
none" — which omits the key so the stored reason stands. ⚠️ The **mass import**
(`lerModeracoes: false`) takes the same `null` path on purpose: a catalogue drain must
not pay a lookup per moderated listing. What neither skips is the free half — a
listing whose own `status`/`sub_status` warrant no moderation is written `[]` with no
ML call at all, so even a full re-import clears every stale reason. Both `null` cases
self-heal through an `items` delivery or "Reverificar anúncio".

⚠️ **`moderacoes` is a SEPARATE field from `errors`/`causas`, and the reason is the
#781 stock re-arm.** `errors` is cleared whenever `podeEnviarEstoque(...).enviar` —
deliberately, so a `closed`/`under_review` listing keeps its diagnosis. Moderation
needs the opposite on both sides: it must SURVIVE on a listing ML still calls
`active` (`poor_quality_thumbnail` — live, but losing exposure) and VANISH the moment
ML stops reporting one, even mid-review. Sharing `errors` would have wiped the first
case on the very write that set it. The invariant that replaces the clearing rule:
`moderacoes` is written in the **same patch** as the `status` it explains — never on
its own, never left behind by a writer that moved the status. ⚠️ It holds
**unconditionally in the clearing direction**, which is the half that produces the
bug: `precisaConsultarModeracao` is pure, so a listing ML calls healthy is written
`[]` on every path with no ML call at all, and a lifted reason cannot outlive its
state. It is **qualified in the other** by the third value — `null` = "never asked"
omits the key rather than inventing `[]`. Both `null` cases are the importer's; see
the import ⚠️ above rather than restating them here.

⚠️ **`clearFalha()` deliberately does NOT clear `moderacoes`, and the field moves
only on ML's authority — never on a caller's success.** Two groups qualify (#1252).
A writer that ASKED ML may write any value: `itemsStatusSync`, `reverificarAnuncio`,
the **importer**. A writer that merely holds a fresh `status`/`sub_status` may write
`[]` and nothing else, because `precisaConsultarModeracao` is pure — when it reports
no moderation that IS ML's verdict, obtained for free — and omits the key otherwise:
**publish**, the **UP member publish**, the **stock send** and the **price send** —
the stock send on BOTH its success writeback and its terminal-4xx verification path,
which reads a real `GET /items` and so holds the strongest evidence of any of them.
Seven writers, one invariant. `errors`/`causas` record OUR failed write, so a later success
invalidates them; a moderação is ML's verdict and nothing we do lifts it. The stock
writeback is the case that makes the distinction concrete — it fires on a successful
`PUT /items`, and a `poor_quality_thumbnail` listing is `active` and accepts stock
updates **while moderated**, so clearing on the SEND's authority would erase a live
reason and show a clean listing that is really still penalised. What makes its gated
clear safe is that `poor_quality_thumbnail` is one of the sub_statuses the gate
matches: on exactly that listing the predicate returns TRUE, the key is omitted and
the reason survives. Only a response reporting no moderation at all clears. ⚠️ `reverificarAnuncio` therefore **re-fetches**: it clears
unconditionally, so clear-only would erase the reason the operator pressed the button
to see. ⚠️ On a UP FAMILY the moderation is stored per MEMBER, and what the PARENT
takes depends on the path. On the **`items` sync** it takes the **fold winner's**
(`upFamilyStatus.ts`) — never a union, or the parent would show a reason for a sibling
it is not reporting; siblings' values come off disk, so the fold costs no extra ML
call. The **importer** deliberately diverges: it writes the IMPORTED member's onto the
parent, matching the `estado`/`status` that same member already sets there
(`upFamilyStatus.ts`'s own header blesses that convention — "the importer does the
same with whichever member it happened to import"). That keeps the parent internally
consistent: one listing, one status, one reason. Folding on the import path would
read every sibling on the hot path and change `estado` semantics, which feed
`linkHasLiveListing` → `integracoesComProduto`, the anchor pre-filter both sweeps
open with.

⚠️ **A User-Products FAMILY's `estado` is a FOLD of its members, never one member's
status.** A family's parent link carries the FAMILY id, so a member's `items`
delivery matches no parent by `id` — `resolveLink` has a second stage that comes in
through `variacaoMercadoLivre.itemId` and hops up the parent ref (#1142). Each
member's raw `status`/`sub_status` is recorded on its OWN link and the parent takes
the fold (`upFamilyStatus.ts`). The rule that matters: `estado 'c'` is written only
when **every observed member is closed**, and never while one was never observed —
`estado` feeds `linkHasLiveListing` → `integracoesComProduto`, the anchor pre-filter
both sweeps open with, so one member closing could otherwise drop a produto whose
siblings are still selling out of the stock and price sweeps, silently. The denorm
is keyed on the parent link's own `id`, matching what publish and import stamped;
member ids belong to the CHILD produtos.

⚠️ **The `items` webhook is NOT the only surface that learns one member's status
— there are THREE, and all three land on the same fold.** `buildSendTasks` emits
one `kind: 'variationItem'` task per UP member carrying the **family's**
`linkDocId` next to the **member's** `itemId`, so `estoqueSend`'s terminal 4xx
branch (#781) verifies a MEMBER and used to write that verdict straight to the
parent through `applyItemStatusToLink` — one member speaking for the family,
which for `closed` is the silent sweep drop the paragraph above describes. The
third is **`reverificarAnuncio`**, which learns EVERY member's status at once.
`applyMemberStatusAndFold` (one member) and `applyFamilyStatusAndFold` (N, the
same transaction body) are the one writer of a member's status, and the member
path never reaches `applyItemStatusToLink` at all — so the denorm can never be
keyed on a member id. A member whose link cannot be resolved takes the
conservative `estado 'E'` stop instead, which is loud and bounded; `estado 'c'`
from one member is not an option.
#1285 narrows the healthy-member payload latch to the member's own nullable
`estado` (`E` or null), with `errors`/`causas` beside it. After the queue's three
attempts it verifies the member and, when sendable, tries ONE last time. Network,
408, 429, version conflicts and unavailable verification never create this latch.
The pipeline projects only `estado`; neither membership nor the lifecycle fold
reads it. A successful ordinary task gains ZERO reads, writes or ML calls.
Healthy `items` refreshes clear only their own member, even with unchanged status;
manual re-verification clears only observed, version-matched members. Publish and
import clear with a native snapshot precondition. Already queued tasks may finish;
the gate prevents new drafts, not dispatches. A sibling's success cannot erase a
member's diagnosis.

⚠️ **"Reverificar anúncio" on a family re-reads it MEMBER BY MEMBER, and the
naive version of that button was a silent catalogue outage (#1142).** The route
takes its item id from the parent link's `id`, which under User Products is
`familyId ?? itemIds[0]` (`publish.ts`) — so it is either ML's **numeric** family
key or **member 0's** item id. `GET /items/{numeric family key}` answers **404**,
and this module's 404 branch records `closed`: on a family that is `estado 'c'`,
the conta dropped from `integracoesComProduto`, and the produto out of BOTH
sweeps, from an operator pressing a button to diagnose ONE listing. So
`reverificarAnuncio` asks the member links FIRST (one indexed group query on
`produtoMercadoLivreOuterRef`, no ML call), reads every member
(`getItemsByIds` — ⚠️ since #2646 that is ONE `GET /items/{id}` per member, at most
4 in flight, because ML retired the `/items?ids=` multiget for this application
with 403 `ResourceDeprecated` / 429; `chamadasMl` counts those requests), and folds
once. Two refusals hold it together: a family id with **no member links on disk**
throws `ReverificacaoFamiliaSemMembrosError` (409) rather than falling back to the
item endpoint, and a member ML **could not read** is never assumed closed — a
403/429/5xx on ANY member now fails the whole re-verification (nothing is
recorded, the operator retries), where the multiget used to leave just that member
unobserved. Only a **404** records `closed`, and even then only for that member. This is also the ONLY thing that
clears the un-concludable backlog `upFamilyStatus.ts` documents — a family
concludes only once every member is observed, and a listing that never changes
never fires the `items` notification that would observe it.

⚠️ **A stage-1 hit on a User-Products link is NOT automatically a simple
listing.** The `family_id`-less family (ML omitted it at publish, so the parent's
`id` is member 0's item id) matches `resolveLink` stage 1, and treating that as a
simple listing wrote member 0's status onto the parent un-folded AND never wrote
member 0's own link — poisoning every sibling's fold for the life of the listing.
A UP stage-1 hit therefore pays one more indexed lookup to ask whether the item is
also a member of the family it just matched. ⚠️ Its fold runs **below** the
migration-tag branches, unlike a stage-2 member's: the argument that lets stage 2
skip those tags is that a stage-2 resolution is already User-Products and so can
never be a migration SOURCE, and a stage-1-attached member matched exactly the way
a legacy listing does, so it enjoys no such guarantee.

⚠️ **A member's own `status`/`sub_status` gate its send — on BOTH child loops, and
that is what makes #707's prune do anything.** `membroPodeEnviar` is called from
the legacy `variations[]` builder AND the User-Products per-member loop, with the
same two arms as the parent link: a PRESENT status goes through the documented
whitelist, an ABSENT one sends **optimistically** (#780). Gating only ONE branch is
the trap — the prune writes its mark on LEGACY links, so a gate that lived only on
the UP branch made the whole self-heal a no-op: the phantom went straight back into
`variations[]` and re-earned the identical rejection. The `THE SEAM` spec in
`estoqueSend.test.ts` joins the two halves so that cannot pass again. Both fields
ride the `varLinks` subcollection projection in `stockJoinBuilders`; dropping them
there silently disables both rungs.

⚠️ **The price sender follows the SAME member rule as the stock sender (#1252).**
`precoDraftSend` used to stamp `estado`/`status`/`sub_status` on the FAMILY's parent
link from a MEMBER's `PUT /items` response — a `variationItem` draft carries the
member's `itemId` next to the parent's `linkDocId`, exactly like a `variationItem`
stock task — and unlike `estoqueSend` it had no `ehMembro` guard. Its own comment
blessed it ("variation sends stamp status only"), so the two senders disagreed and
one of them was wrong. A member price send now writes `ultimaModificacao` and nothing
else. ⚠️ Do not restore either half without changing both senders: a family's status
has exactly one writer per path, and only the `items` webhook's fold spans members.

⚠️ **A variation link is NOT backfilled by a successful send, unlike the parent.**
`estoqueSend`'s happy-path writeback is family-scoped, and for a `variationItem`
task it deliberately writes NO status — and, since #1252, no `moderacoes` either:
the clear sits INSIDE that same guard, or one member's verdict would clear the
whole family's reason. `resp` describes one member while
`linkDocId` names the family, so writing either there is the same over-reach in the
success direction (a member returning `paused` on an accepted PUT would make the
next sweep skip every sibling as `status-nao-enviavel`). It writes only
`ultimaModificacao` + `clearFalha()`, both legitimately family-wide. Reaching the
MEMBER's own link would cost a subcollection read on the hot path — one per member
task, 96× a day across the catalogue — to record a status that is `active` by
construction, so it is left to the three surfaces that already write one: the
`items` webhook, #707's prune, and the terminal-4xx fold. Consequence:
`membroPodeEnviar`'s optimistic arm converges only through those three, which is
the safe direction since it sends.

⚠️ **A legacy `variations[]` PUT is NOT a patch — it DELETES every variation the
array omits (#831).** ML's own *Guia para produtos → Variações* says so three
times: §Modificar preço — *"No caso de não enviar todos os IDs das variações,
serão apagadas aquelas que não tenham sido enviadas"*; §Remover variações —
omission **is** the documented removal mechanism (*"listando somente os Ids das
variações que quer manter"*); and §Modificar estoque's own example PUTs one entry
against an item the same page shows holding two, and prints a response containing
only the one it sent. ⚠️ That section's PROSE reads as if partial were fine — it
is contradicted by its own example, so do not reopen this from the prose. The
verification this issue asked for is **answered by the docs**; it never needed the
legacy test listing the #1087 seller could not create.
⚠️ **`buildSendTasks` emits a partial array routinely**, and two of its four drop
reasons are ordinary configuration rather than errors: `kit-virtual` (a normal
produto shape — and since #1399 the sweep SENDS virtual kits) and
`status-nao-enviavel` firing on a member **ML itself** paused. So `estoqueSend`
reads the listing before any bulk PUT and completes the array with the live ids
and quantities of the variations it is not changing
(`estoque/variacoesReconciliacao.ts`). Attempt zero still uses the payload's own
numbers verbatim. A real Cloud Tasks retry or pause re-enqueue first refreshes
those numbers through at most two deterministic BatchGets (#693), with no query,
scan, depósito read or cache. The sweep carries the exact estoque document ids
it already joined, including legacy auto-ids, plus explicit `null` locators for
rows that were absent. A changed depósito skips; a newly participating component
without a locator, or an ambiguous pre-snapshot task, falls back to the complete
original stock intent so a bulk never mixes fresh and stale values. This is only
the quantity-source fallback; the complete live `variations[]` reconciliation
below still has no fallback. Only the legacy bulk `kind` pays the extra
`GET /items` needed to preserve the complete live variation list.
⚠️ **A planner-side completeness check could NOT have covered this, and that is
what decided where the fix lives.** A variation existing on ML with no local
`variacaoMercadoLivre` link produces no child row at all — nothing is skipped,
`variations.length === row.children.length`, and every local measure reads green
while the PUT deletes it. Only ML's live array sees it.
⚠️ **There is no fallback and there must not be one.** A body that cannot be
proven complete is not sent (`skipped`, never a latch — nothing was attempted).
Degrading to the partial array on a failed read reinstates the destructive path
in the branch least likely to be exercised.
⚠️ The 409 arm now covers this path too: `PUT /items` answers 409 *"item
optimistic locking error"*, the send already retried once against a **fresh**
read (re-deriving the whole body — resending the captured one deletes a variation
ADDED in the window), and ML's remedy for a second is to wait, which is the
queue's backoff. Letting it fall to the generic 4xx ladder would latch a healthy
listing `estado 'E'`.
⚠️ **The #707 prune below gained a SECOND, evidence-led trigger, and it had to.**
Completing the array filters a stale id out of the body, so ML can no longer
answer `item.variations.invalid` about it and the rejection that used to drive
the prune is never earned — completing the array would otherwise have traded a
self-heal for a log line. The completion therefore prunes directly, from the item
it just read: it SEES the stale id instead of inferring it from a refusal. The
cause check consequently moved OUT of `podarVariacoesFantasma` to its two
callers; only the terminal-4xx one has a rejection to inspect.
⚠️ **`planejarPoda` is idempotent, which makes the latch arm a trap.** A member
the completion just marked `closed` is skipped by the terminal prune, so that
branch's "did we repair the payload?" test reads ZERO and would latch
`estado 'E'` on a listing we had already fixed — the self-heal-that-does-not-heal
its own comment warns about. The completion's count therefore rides into
`registrarRejeicaoFinal` as `podadasAntes` and is ADDED, never re-derived.
⚠️ **A send that dropped part of its intent must not report a heal.** ML accepts
the completed body happily, so a stale id used to ride out as `sent` while
`clearFalha()` erased #781's diagnosis on the same write — and in the limit where
EVERY payload id is stale the body is ML's own values echoed back, a write that
changes nothing and reports success. So: `clearFalha()` is suppressed while any
id was dropped (temporary — the prune has just fixed the payload, and the next
sweep's clean send clears), and an all-stale payload is refused before the PUT
(`skipped`/`todas-variacoes-fantasma`) rather than spending a no-op write.
⚠️ Do not read the #707 specs as evidence about how often the prune fires from a
REJECTION — every one of them throws unconditionally from a mock.

⚠️ **`item.variations.invalid` self-heals; it is LEGACY-MODEL ONLY (#707).** When a
bulk `PUT /items/{id}` is refused with that cause, the terminal branch diffs the
family's `variacaoMercadoLivre` links against the live `variations[].id` from the
verification GET it already made, and marks the phantoms `status: 'closed'` +
`sub_status: ['deleted']` — it does **not** delete them (the link carries the
member's `sku` + `attributes`, and legacy only ever rewrote the child's dead-weight
`marketplace` denorm array, never a `VariacoesML` doc). Two things not to
"simplify": the diff is guarded on `item.family_name == null`, exactly as
`.old/…/utils/produtos.dart:454` is — under User Products there is no `variations[]`
array and members are keyed by `itemId`, so a legacy-shaped diff would mark live
members closed. And a prune that marked something SKIPS the `estado 'E'` latch, so
the next sweep re-sends the corrected payload; a prune that marked nothing keeps
#781's latch, so the 96×/day loop cannot reopen.

⚠️ The same sync is now the **producer** of `estado 'am'`, not a reader of it. That
value never had a writer in this repo — it only ever arrived from Flutter — yet
`publishCore.ts` blocks publish on it and `precoPlan.ts`/`bulkEstoquePlan.ts` skip on
it. Of the send paths only the price one re-reads ML's tags itself, so this sync
stamps its verdict (it is the only component holding the fetched item) and those
three gate without a fetch of their own.

⚠️ The authority is `TOPIC_DISPOSITION` in `lib/marketplace/notificacoes/notificacao.ts`, not
this table. The four dispositions differ in what they COST: `handled` and `ack`
persist nothing on success, `park` writes one document per delivery (the price
of a replayable record while an importer is pending), and `ignore` is refused at
the **receiver** so it never becomes a Cloud Task at all. `ack` vs `ignore` is
the distinction #813 turned on — both write nothing, but `ack` reports `done`,
which is indistinguishable from work actually performed, while `ignore` reports
`dropped/ignorado`. A topic ABSENT from the table still parks, deliberately:
that is the only signal a new ML topic appeared.

### Publishing: two models coexist, and one of them cannot order variations

Once a seller carries the `user_product_seller` tag, **new** items must go out in
the User-Products shape (`family_name`, no `variations` array); items already
published under the legacy model and not yet migrated stay editable with the
legacy payload. Both paths are live for the whole migration, which is why
`isUserProductModel` is per-link and flips only via the UPtin takeover.

⚠️ **A User-Products produto is ALWAYS a family — parent produto + at least one
child (#1087).** ML auto-generates a family for every user product ("a família é
autogerada"), so a produto with no ERP variations is a family of ONE, not a
simple item, and that is what the importer has always written. Publish used to
write a root produto with no children instead, so the two sides disagreed for
exactly that case and a produto did not survive delete → re-import: it came back
with a different shape, a different `sku` and a different `link.id`. Publish now
materialises the sole member first (`anuncios/upSoleMember.ts` decides it,
`upSoleMemberWrite.ts` writes it) and every UP produto takes the family fan-out.

⛔ The dangerous half is the ALREADY-PUBLISHED produto. Its member link must be
seeded with the existing `link.id` BEFORE the fan-out runs, or `findVariacaoLink`
finds nothing, `createItem` POSTs a SECOND item, and `sweepRemovedMembers` then
confirms the original as an orphan and pauses-then-closes it — a live, selling
listing with its sales history and ranking. `publish.test.ts` asserts
`createItem` is never called on that path; do not delete that assertion.

⚠️ `publishModeIssues` still runs against the ORIGINAL child count, above the
materialisation. Move it below and its `childrenCount === 0` arm stops firing —
and that arm is the one childless state publish must REFUSE rather than repair
(a family id on the link means live ML members a new POST would orphan).

⚠️ Stock moves to the child, because the sweep prices a family off its children
and a child with no estoque row reads ZERO. Only the AVAILABLE units move: an
open pedido's reservation is keyed on the produto its LINE names — the parent —
so the reserved remainder stays there for the release to decrement, applied as
`FieldValue.increment(-movido)` so an *entrada* booked in the window is not
erased. The residual is that those units sit on the parent once the pedido ships
and have to be moved by hand; they are visible in the Balanço rather than lost,
and this is the only tier that neither blocks a publish nor oversells.

⚠️ **The reshape is ONE atomic `WriteBatch`, and it must stay one.** Publish only
reaches `garantirMembroUnico` while the produto has NO children, so the instant
the child exists this code is never entered again — which makes a PARTIAL write
permanent, not untidy: stock stranded on the parent for ever, or counted twice,
with no later run able to finish the job. The batch removes the intermediate
states instead of trying to recover from them. ⛔ Whoever LOSES the create race
must still end up with a member link, because the batch that would have written
it is the one that just failed — without that recovery the loser's fan-out POSTs
a duplicate item and the sweep closes the original.

⚠️ **The materialisation sits ABOVE every later throw site** — `assemblePublishInput`'s
issue list, the picture uploads, every ML 4xx. So a publish the operator sees
**fail** has still converted the produto into a family of one and moved its stock
onto the child. That is the intended end shape and nothing is corrupted, but the
parent's available quantity is now 0 for anything in the ERP that still names the
parent (a manual pedido line, a future entrada), with no message saying the shape
changed. Moving it below the cheap validations is the open follow-up.

⚠️ **The FAMÍLIA parent's own sku has no native slot on ML, and the family id is
not a substitute (#1400).** Each member item carries exactly one `SELLER_SKU` —
the MEMBER's (`buildUserProductItemPayload` lets member attributes override
family ones by id), so the parent's sku reaches ML only as a fallback on a member
that has none. The import used to paper over that with
`sku: up.familyId ?? mapped.sku`, which put a 16-digit ML key in the produto's
sku column, polluted sku search and showed an operator a number instead of their
own code. It was legacy parity (`models.dart:1226` orders the same `??` chain the
same wrong way) and load-bearing for nothing: família identity is `link.id`, the
deterministic produtoId, and `resolveExistingUpParent`'s family-id step — which
is passed the REAL sku, not that value. The parent sku is now an ordered chain,
and every rung that cannot PROVE an answer yields `null`, because a blank sku is
honest while a wrong one is an identity the resolver matches produtos by:

1. the parent-sku **custom characteristic** (below);
2. **peel the variant códigos** off the member's `SELLER_SKU` (`skuPaiPorSufixo`
   in `@delfrance/schemas` — the inverse of `cartesianVariations`);
3. the member's own `SELLER_SKU`, but **only for a família of one** (no combos at
   all, so the member IS the produto);
4. `null`.

⚠️ **Rung 2 cannot serve a first-ever import, and that is not a bug.**
`planTaxonomia` creates variantes with `codigo: null`, so there is nothing to
peel — the ERP does not yet know where the parent sku ends and the variant code
begins. Rung 2 is the ROUND-TRIP case; rung 1 is the fresh one. Do not "fix" it
by falling back to the value_name or to the member's sku: both hand the parent
one of its children's identities.

⛔ **The custom characteristic's PRESENCE must be uniform across a família; its
VALUE is free.** ML computes a família from `family_name`, `domain_id`, `user_id`
and the attributes, and a custom attribute contributes its **name** to that hash
while values may vary between members. ⚠️ Free to VARY is not free to EDIT: since
ML's 21/12/2026 change a custom is a grouping attribute, so a member UPDATE no
longer carries it and an edited parent sku is REFUSED by the publish pre-flight
(see "Grouping attributes" below) instead of republishing. *Adding* the
attribute to a família that lacks it moves its members
into a different família — and creating ONE new member with it beside siblings
without it hashes that member into a família of its own, silently splitting a
live listing. That is what "add one more variation to an existing produto" walks
into, which is why `resolveSkuPaiAtributo` tests **every member's `itemId`**, not
the parent link's `id` alone.

⚠️ **There is no env flag — the characteristic is sent for every família this app
CREATES**, and `familiaNova` is what remains. It is NOT a leftover rollout gate,
so do not "simplify" it away: ML names both failures it prevents —
`user_products.miss_match_attribute` (*"é obrigatório enviá-la para todos os
membros"*) and `family_id.collision`. Famílias already live never gain it; the
only supported retrofit is `POST /user-products-families/{family_id}/tasks`,
which rewrites EVERY member at once and is a feature of its own.

⚠️ The name (`Código de referência`) is **frozen** at first publish, since it
feeds the family hash. ML offers no seller-settable alternative: the `hidden` tag
is metadata ML *returns* for attributes IT defines and rides no request body, and
`PUT /user-products-families/{id}` takes only PARENT_PK/ITEM_CONDITION
(*"Não são permitidos atributos custom"*). Nor is there a parent slot for a
`SELLER_SKU`: a User Product IS the variation, so a sku there is the member's.

⭐ **Measured 2026-09-03 on `MLB5183026663`, and it settled two open questions.**
ML echoes the characteristic back **`id: null`** (it assigns no id), and the
listing page does **not** render it to buyers — `SELLER_SKU` rides the same
`attributes` array and is not shown either, so ML clearly curates what it
displays. ⚠️ One listing, one category, a `test_item` account: treat "invisible"
as likely, not guaranteed, and keep the name buyer-safe.

⚠️ That first half is why `skuPaiFromAttributes` matches **id-LESS only**. It is
the whole safety of the reader: ML's own attributes always carry an id, so a name
collision with a real ML attribute is harmless. The match used to ignore `id`
because nothing proved what ML returns, and that cost two things — rung 1 read a
foreign value as the parent sku, and `attributesFromItem` dropped that attribute
from `link.attributes` (on simple items too). Both are now impossible, so **no
category sweep is needed**. If ML ever starts echoing an id, rung 1 stops
matching and the sku falls through — blank, never wrong.

⚠️ **The evidence lives on the MEMBER links (`variacaoMercadoLivre.skuPaiAtributo`),
never on the família's parent link**, and the two reasons are really one — the
parent link is written ONCE, at the end, from a value read at the beginning:

 - the fan-out is sequential and `writeMemberLink` persists each member the
   instant ML confirms it, precisely so everything before a failure is recorded.
   A run that created member 1 and then died on member 2 leaves member 1's ITEM
   carrying the characteristic while `stampErrorLinkDoc` records none of it — so
   a parent flag would make the retry see "not recorded" plus "a member already
   has an itemId", conclude the família is not new, and create members 2..n
   WITHOUT it. That is a split no later publish repairs. Asking the members
   finishes the família uniformly instead;
 - a parent flag would also be a read-modify-write spanning every ML round trip,
   so a concurrent publish that read `false` first could store it over a `true`
   (root `CLAUDE.md` rule 7). A member's value is decided by what THAT call just
   sent for THAT member, so there is nothing to lose a race with — tier 0.

The família-wide answer is the **OR** of the members. It is written `true` only:
a publish that did not send the characteristic OMITS the key rather than storing
`false`, because nothing here can strip the attribute from an item that has it —
the same three-valued discipline `moderacoes` uses.
⚠️ Rung 1 stays an ADDITION to the chain above and never its replacement, because
it is absent from every família published before it shipped. Everything else this
paragraph used to assert — that the characteristic is publicly visible, that ML's
echo shape is unverified, and that the reader ignores any id — was measured and
is **false**; the ⭐ block above is the single description of what ML does, and
`skuPaiFromAttributes` matches **id-LESS only**.

⛔ **Grouping attributes never ride a member UPDATE (ML, 21/12/2026).** From that
date `PUT /items/{id}` errors when it edits an "atributo de agrupamento" on a
listing created in or migrated to User Products (DevCenter news of 09/12/2026;
reference `pt_br/preco-variacao`). Grouping = the família record's PARENT_PK
`attributes[]` and `child_attributes_ids` (`GET /user-products-families/{id}` —
NOT the `/sites/MLB/…` resource), plus, whatever that record says, every id-less
custom, `ITEM_CONDITION` and the member's own axes (`userProductGrouping.ts` in the
package). `anuncios/agrupamentoUp.ts` reads each member being updated + its
família BEFORE the first write; a republish whose intended grouping value differs
from ML's throws `MercadoLivrePublishError` (422, nothing sent), and every PUT that
does go out has them stripped by `buildUserProductItemPayload`, which THROWS on an
update without a classification. A failed read fails the publish — it is never
"no grouping". A member ML returns with no `family_id` gets the structural floor
only. Members being CREATED are unaffected (`POST /items` is not part of the
change). ⚠️ The member's own AXES compare with `mesmoValorDeEixo`, which also accepts
the importer's loose spellings ("Azul Marinho" ≡ ML's "Azul-marinho"): the ERP side is a
shared option's name, not an edit. Marca and modelo stay strict. The MCP's
`propor_anuncio` refuses the same edit up front, from `agrupamento` in `mcpPreflight.ts`. ⚠️ Not yet done: routing a real edit through
`PUT /user-products-families/{id}` (PARENT_PK) and `…/user-products` (CHILD_PK /
custom — asynchronous, every member in the body, `family_id.collision` possible);
ML asks for that to be validated with a test user first. Stock and price senders
were never affected — they send only `available_quantity` / `price`.

Four facts from the ML docs that the payload builder now encodes (#797) — check
these before "fixing" what looks wrong in `publishCore.ts`:

- **`family_name` is CREATE-ONLY on BOTH User-Products paths.** ML takes it on
  the create and answers `400 BODY_INVALID_FIELDS` /
  *"The field family name is invalid"* on a `PUT /items/{id}` that carries it, so
  both builders strip it from an update: `buildUserProductItemPayload` (the
  family fan-out) always did, and `buildItemPayload` (the SINGLE-ITEM half — a UP
  produto with no children) did not, which 400'd every republish of such a
  listing. An update therefore sends no name field at all, never a `title`
  either, and `titleEditability` in apps/web disables the título on a published
  UP listing rather than accept an edit publish would drop. Why ML refuses is
  not yet settled (sales lock vs `max_title_length` vs the field simply not
  being writable there) — that is the follow-up issue.
- **Variation display order does not exist under User Products.** No ordering
  field appears anywhere in that surface, so `produto.ordem` is legacy-only and
  is lost the moment a listing migrates. The full note is the ⚠️ in
  `packages/integrations/mercado-livre/src/mapping/itemPayload.ts`.
- **A grupo outside ML's taxonomy is a *custom characteristic*** — sent as
  `name` + `value_name` with **no `id`**, and ML allows exactly ONE per product,
  counted over ALL variations. ML also requires every variation to combine the
  **same** attributes; both are checked once across the children by
  `validateCombinationsAcrossChildren`, never per child. The old port uppercased
  the group name into an invented id (`'Sabor'` → `{id:'SABOR'}`).
- **This port never creates an ML virtual kit, so BOTH paths send a quantity
  (#1087).** ML's Virtual Kits are User-Products-only (`POST /items/kits`,
  `bundle.components[]` of `user_product_id`s), immutable once published, and
  derive their stock from the components; because a component is already
  variation-level, a produto **with variations cannot be an ML kit at all**.
  On this wire a virtual kit is therefore just an ordinary kit, and publish has
  always treated it as one — `quantidadeParaPublicar` sends the component-min,
  because omitting the field `POST /items` **requires** would make the produto
  unpublishable rather than make ML derive anything.
  ⚠️ **The stock SWEEP used to disagree, and that was the bug.**
  `quantidadeParaEnvio` returned `null` for `ehKitVirtual` — legacy parity
  (`functions.dart:286-289`) resting on the premise publish had already refuted
  *in this repo*: it assumed ML keeps the quantity current from the components,
  which it does only for a kit we never create. So a virtual kit published a
  real number and then **never updated again**, advertising it for ever, which
  oversells. Both sides now run ONE function — `quantidadeParaPublicar` is
  `quantidadeParaEnvio` with the escape hatch pinned off — so they cannot drift
  apart again by comment. ⚠️ The `ehKit || ehKitVirtual` OR inside it is
  load-bearing independently of the `null`: keying the kit branch on `ehKit`
  alone computes no min and falls back to the produto's OWN stock, a wrong
  number rather than a refusal, and nothing reports it.
  ⚠️ The refusal survives only behind `MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED`
  (default OFF), an **escape hatch** for reverting a misbehaving live sweep —
  not a rollout gate. ON restores pre-#1087 behaviour exactly, including that
  rung's family-wide `return`: one virtual anchor silences every listing and
  variation child of its família.
  ⚠️ **That "exactly" is MAINTAINED, not free**, and the thing that threatens it
  is `kitNaoVerificavel` — widening `componentesNaoResolvidos` made it reachable
  for a virtual kit for the first time, so both of its consumers had to be
  checked under the hatch. `quantidadesAnteriores` was already equivalent (the
  member ends up absent either way, by a different route). The **alarm** was
  not: it fired `publicando 0` about a virtual CHILD under a NON-virtual anchor
  — which the anchor rung cannot catch — for a produto the next stage skips and
  publishes nothing for, so the line was FALSE, aimed at whoever reached for the
  hatch mid-incident. It is now gated on `quantidades.has(member.produtoId)`:
  the alarm may only speak about a member this call actually sends. Both paths
  have tests; keep them if you touch that predicate again. It must be set on **both** surfaces (the
  functions codebase for the sweeps, `apphosting.yaml`/console for the manual
  push) or the two disagree about the same produto.

⚠️ **A `payments` notification can now CREATE a pedido — indirectly (#1087).**
ML fires `orders_v2` only for *"vendas confirmadas"*, and the seller-scoped
`/orders/search` filters on `hidden_for_seller`. So a `payment_in_process` order
**exists**, notifies nothing, and searches empty — while its Mercado Pago payment
notifies immediately. The payment used to be dropped (`pedido-nao-encontrado`,
acked `done`), which meant no pedido, therefore **no stock reservation**, while the
buyer held the unit and another channel could sell it.
`pedidos/pendingOrderBootstrap.ts` now enqueues a synthetic `orders_v2` for
`/orders/{payment.order_id}`, so **`orderImport.ts` is still the only pedido
creator** — the payments path creates nothing, it only addresses the order topic.
⚠️ The retry is bounded by INHERITANCE, not by a new counter: the synthetic is an
ordinary notification task (`TASK_MAX_ATTEMPTS`, then `MAX_TENTATIVAS` hot-sweep
re-drives, then `parked`), and because it carries `id: null` the pipeline keys its
failure doc on `orders_v2:_orders_<id>` — the **order**, not the payment, of which
ML sends several per order. The `orders_v2` handler cannot re-enter the payments
branch, so no cycle exists.
⚠️ Three guards refuse the bootstrap and each reports **`dropped`, not `done`**: a
payment older than `MERCADO_LIVRE_PEDIDO_BOOTSTRAP_MAX_AGE_H` (default 72h — the
hot sweep re-drives hour-old payloads and `missed_feeds` replays up to 48h, and
neither may reserve stock for a long-closed order), a terminally dead payment
status, and a key ML knows as neither an order nor a pack (404 on both — some
payments carry a SHIPMENT id there; transient errors still retry). The age bound
ships with a FUTURE-SKEW half; without it a forward-dated `date_created` keeps
`now - created` negative and can never expire.

⚠️ **A pedido created before payment needs the estado PROMOTION arm, or it is a
dead end.** `estado` is written only on pedido CREATE (`orderPedidoTx.ts`) and
`podeAvancarParaPago` requires `emProcessamento`, so a pedido born at
`aguardandoConfirmacaoDePagamento` — which HOLDS a stock reservation — could never
move, never reach `pago`, and never be dispatched or invoiced. `orderImport.ts`'s
pago transaction gained a promotion arm up the ML pre-payment ladder, gated on the
same ML-order-clock watermark as the downgrade. Do not widen it past
`emProcessamento`: from there on `estado` belongs to the business.
⚠️ **The ladder needs BOTH directions, and the second one leaks stock if missed.**
An order that DIES (`cancelled`/`invalid`/`pending_cancel`) also has to release the
reservation, and the population this bootstraps — card under review, unpaid boleto
— is precisely the one that most often dies. Two surfaces cover it: `orderImport`
releases when an `orders_v2` arrives, and `orderPaymentImport` releases on a
terminal payment (the reliable one — a never-seller-visible order fires no
`orders_v2` even to say it was cancelled). ⚠️ The terminal estado set is
ENUMERATED, never derived as "not on the ladder": `estadoPedidoFromOrderStatus`
returns `iniciado` for any unrecognised status, so the shortcut would drop a live
pedido's reservation the first time ML invented a status string.

⚠️ **The ONLY time-based release is `pedidos/pedidoTravadoSweep.ts`** — a weekly
`onSchedule` (Mon 04:00). Both arms above are event-driven, so a reservation whose
terminal ML event never arrives is held forever: the notification can PARK
(terminal — nothing re-drives a parked doc), ML may never fire one for a silently
expired boleto, and `importMercadoLivreOrders` cannot rescue it because its
seller-scoped `/orders/search` filters exactly these orders. The sweep is mostly a
RE-DRIVER — it asks ML and enqueues a synthetic `orders_v2` so the existing arms
decide — and writes `pagamentoNaoRealizado` itself only when ML still reports the
order pre-payment past the horizon.
⚠️ It ENDS SALES, so: doubly flag-gated
(`MERCADO_LIVRE_PEDIDO_TRAVADO_SWEEP_ENABLED` + a `..._DRY_RUN` rehearsal mode), it
never acts on an unverifiable ML read (a 5xx or dead grant is `nao-verificavel`,
never a release), and it re-derives every input inside the transaction.
⚠️ **`integracaoPedidoOuterRef` is NOT the marketplace discriminator** — a
human-created pedido is REQUIRED by the form to set it, so gating on it would
sweep manual sales. The gate is `lastMarketplaceUpdate` (sole writer
`discoverPedidoMercadoLivre`) plus an `orderML` mirror, `hasUserInteraction`, and a
refusal while any pagamento is `aprovado` — a human reaches
`aguardandoConfirmacaoDePagamento` legitimately through a PARTIAL payment.

⚠️ **Post-sale arrives under TWO topic names, and claims reached NOTHING for
months under one of them (#1322).** ML migrated to the subtopic model —
`topic: "post_purchase"` with the kind in `actions` (`["claims"]` /
`["claims_actions"]`) — while `TOPIC_DISPOSITION` still keyed on `claims`. Every
delivery routed to `unknown-topic` and PARKED, so claims, mediations and
post-sale messages were not ingested at all while the pedido stayed a
healthy-looking `pago`. `claimImport.ts` was written and reachable the whole
time; nothing routed to it. Both keys now sit in the table for the same reason
`stock-location`/`stock-locations` both do (#1129): ML migrates per-account and
its published reference is not a reliable guide to what a given application
receives on a given day.
⚠️ **The resource parser is `parseClaimResourceId`, NOT `parseOrderResourceId`.**
A claim's SUB-RESOURCES arrive as their own deliveries — the live run recorded
`/post-purchase/v1/claims/<id>/actions-history`, whose last segment is not
numeric — so the order parser rejects them and a topic-only fix merely trades
`unknown-topic` for `malformed-resource`. It anchors on the `claims/<digits>`
segment, so whatever sub-resource ML invents next resolves to the same claim.
⚠️ An **unrecognised** `post_purchase` action PARKS. A subtopic we do not know is
data-bearing by construction (ML files returns, changes and cancellations under
this entity), and acking one is the silent drop #813 exists to prevent — which
is also how #1322 became visible at all.
⚠️ **An open claim now BLOCKS work on the pedido**, via the overlay the importer
feeds: `claimImport` writes `claimStatus`/`claimStage`/`entregue` on the
incidente, and the `onIncidenteBloqueioSync` trigger (apps/functions) folds those
into `pedido.disputaAbertaEm` / `devolucaoAbertaEm`, which refuse despacho, NF-e
emission and the advance to `finalizado`. The claims path still writes NO pedido
`estado` and no `status_pagamento` — `pago` is still the last rung this channel
may reach.

⚠️ `items_prices` is not "pending" — it is closed by decision #803: the ERP owns
both price tables, so a price notification has nothing to do. It stays in the
disposition table only so it acks instead of parking a document per delivery.
**Do not attach a handler to it.** Being the one permanently-`ack` topic also
makes it the inert fixture the notification suite keys ~20 tests on
(`INERT_TOPIC` in `notificacao.test.ts`, pinned by its own guard) — every other
quiet-looking topic is a handler waiting to happen.

### Per-SKU fiscal data for ML's Faturador (#745)

Every publish ends by registering each SKU with `items/fiscal_information` and
linking it to its item; `POST /dados-fiscais` re-sends from the stored links.
Reasoning: `lib/marketplace/anuncios/README.md`. The rules a change must keep:

- ⚠️ **Send what OUR nota says.** The `Imposto` comes from the NF-e's own cascade
  (`@delfrance/data/admin/imposto`) through the conta's `operacaoOuterRef`, and
  the per-field operação fallback + cEAN rule from `camposProdutoFiscal` /
  `gtinFiscal` (`@delfrance/schemas`). A local copy of either is the drift the
  root `CLAUDE.md` names.
- ⚠️ **Best-effort toward ML** — it runs last, and no ML refusal fails a publish
  (a Firestore error or a bug still throws, rule 6); a refusal
  is `dadosFiscaisEstado: 'erro'` on the SKU's link, a FIELD beside `errors`,
  which it must never touch (the #781 latch reads those).
- Simples only (`csosn`); Regime Normal's `tax_rule_id` waits for the NF-e to
  support CRT 3. A kit is ONE `single` SKU. `origin_type` is derived from the
  resolved CFOP, never guessed. No operação on the conta ⇒ zero calls.

### ML recategorized a listing: the `anuncioCategoriaAlterada` aviso (#847)

Mercado Livre moves listings between categories on its own, and the produto's ERP
category — named after ML's by the importer (`categorias/<MLB id>`) — is what picks
the price list's formulas (`formulasPorCategoria`: commission, frete) and the NF-e
taxes. It is **never moved automatically**; an aviso asks a human instead.
Logic: `lib/marketplace/anuncios/categoriaAnuncio.ts`; producer:
`avisoCategoria.ts`; triggers: `functions/src/on{Anuncio,Produto}CategoriaAlterada.ts`.

- ⚠️ **Decided on the committed LINK write, not inside the `items` sync.** Four
  writers store ML's category on the link (the `items` sync, "Reverificar anúncio",
  publish's echo, a re-import) and whichever runs first absorbs the change — a check
  inside one of them misses every change another stored.
- ⚠️ **Raised NARROWLY**: only when the produto's ERP category is still the one ML
  just LEFT, and not when ML's `percentage_fee` is identical for both categories. A
  curated ERP category raises nothing — there is no dismiss button, so a broad raise
  would leave rows nothing could close. ⚠️ "Not raised" is not "forgotten": a
  same-commission move is RECORDED as a row closed `mesma-comissao`, and a row closed
  without review (`mesma-comissao`, `anuncio-encerrado`) keeps tracking its ERP
  category — otherwise `A → B` (same fee) then `B → D` (different fee) raised
  nothing, since `anterior` no longer names `A`.
- **Closes itself** when the operator changes the produto's ERP category (the produto
  trigger), when ML moves the listing back, or when the listing stops being live.
  The producer re-reads the produto after writing, so it and the produto trigger
  converge without a transaction. Enrichment (names, the new category's chain
  created in `categorias`, the fee preview) is best-effort: an ML failure degrades
  to ids, never loses the aviso.

### ML stopped, demoted or removed a listing: its `problemasAnuncio` row

Producer: `lib/marketplace/anuncios/problemaDoAnuncio.ts`, called by the two link
triggers (`functions/src/on{Produto,Variacao}MercadoLivreLinkChanged.ts`). The
operator reads it on `/produtos/problemas`; the bell shows nothing about listings.

- **What a link says is `problemaDoLinkMl`** (`@delfrance/schemas`): `parado`,
  `penalizado` or `removido`. A state that waits on ML opens nothing and closes nothing.
- ⚠️ **One row per ML ITEM, not per produto.** A family parent's folded status hides one
  paused member, so members speak for themselves and the parent only for an item no
  member link holds.
- **Closes itself** when the listing leaves that state or its link goes away. It decides
  again after every write, so replayed and concurrent events converge.
- Only a CHANGE opens a row. Listings already in trouble at the first deploy come from
  `tools/migrations/src/2026-12-problemas-anuncio`.

## Env

See the repo-root `.env.example` (Mercado Livre section; the OAuth client SECRET and
the state HMAC key are in `.env.secrets.example` — one root template set is the
repo convention, #730) + `apphosting.yaml`. App-wide ML app credentials
(`MERCADO_LIVRE_CLIENT_ID/SECRET`, `..._STATE_SECRET`) live in env / Secret
Manager — one registered ML app serves every connected account (so
`MERCADO_LIVRE_CLIENT_ID` is also the `application_id` every notification carries,
which is what the webhook origin check compares against). The optional
`MERCADO_LIVRE_PKCE_ENABLED` is a plain env var, not a secret — see the PKCE ⚠️ above
before flipping it. `ALLOWED_ADMIN_ORIGINS`
became REQUIRED in production with #821/T5: localhost is no longer implicitly allowed,
so an unset value leaves the CORS allow-list empty and every browser call fails.
The per-account OAuth token lives in the admin-only `integracao/{id}/tokenDuravel` subcollection
(the legacy wire shape, kept so the migrated corpus resolves natively; the move to
the encrypted `credenciais` store is a tracked post-migration follow-up).

Deploy of the App Hosting backend + the functions codebase is **manual and
coordinated** — see root `CLAUDE.md`, Critical rules. Functions deploy: `functions/DEPLOY.md`.
