# Deploying the WhatsApp Cloud Functions (codebase `whatsapp`)

> **Production** deploys of this codebase run from CI once it is switched on: a
> push to `production` runs `.github/workflows/deploy-functions-production.yml`
> (`tools/deploy-env/CI-DEPLOY.md`). The steps below stay for staging and for
> anything CI refuses (it never passes `--force`). Never run them against
> production while a CI deploy is in progress.

These functions are a **deploy-artifact sub-build** of `@delfrance/whatsapp-app`
— not a pnpm workspace package. `scripts/prepare-deploy.mjs` esbuild-bundles
`src/index.ts` into a single ESM file, writes a minimal workspace-free
`package.json`, and junctions the app's `node_modules` for local trigger
analysis. `firebase.whatsapp.deploy.json` points `source` at the generated
`.deploy/whatsapp-functions`. Mirrors `apps/mercado-pago/functions`, adapted
payments → whatsapp.

> Deploy is **manual and coordinated** — agents never run `firebase deploy` (root `CLAUDE.md`, Critical rules) — never let a
> stray `firebase deploy` push rules. This config has no `firestore`/`storage`
> block, so it can't.

## Prerequisites

- `pnpm install` at the repo root (the junction needs `apps/whatsapp/node_modules`).
- The App Hosting backend for `apps/whatsapp` created in the Firebase console
  (GCP-side; not declared in any repo config).
- Env / secrets on the deployed function: `FIREBASE_PROJECT_ID` + admin creds.
- **Region match**: the App Hosting backend must enqueue onto the queue in the
  function's region. The enqueuer resolves the region from
  `WHATSAPP_TASKS_REGION ?? FUNCTIONS_REGION ?? us-east5` (App Hosting / Cloud
  Run does NOT expose its own region as an env var — only the metadata server
  does — so it must be configured). Both the functions (build.mjs) and the
  enqueuer default to **us-east5**; if you deploy the functions to another region,
  set `WHATSAPP_TASKS_REGION` (or `FUNCTIONS_REGION`) on the App Hosting env
  to match. A wrong/absent region makes the Admin SDK target `us-central1` and the
  task **silently drops**.
- **One-time IAM** (see the dedicated section below) — required before the webhook
  cutover so the receiver can enqueue.

## Deploy

```bash
# from the repo root
firebase deploy --only functions:whatsapp \
  --config firebase.whatsapp.deploy.json \
  --project <project-id>
```

The `predeploy` hook builds the artifact automatically. To inspect the bundle
locally without deploying: `node apps/whatsapp/functions/build.mjs` (writes
`dist/index.js`).

### Firestore index for the #529 outbound sweep

`reprocessStaleOutbound` runs two collection-group queries over `mensagem`
(`estadoEnvio == salva|enviando AND timestamp < cutoff`). The composite
collection-group index `mensagem(estadoEnvio, timestamp)` in
`firestore.indexes.json` keeps both cost/latency-bounded (Enterprise otherwise
full-scans). Deploy it once, coordinated — agents never run `firebase deploy` (root `CLAUDE.md`, Critical rules) — never let a
stray deploy push rules; use an indexes-only config or the flag below):

```bash
# from the repo root
firebase deploy --only firestore:indexes --project <project-id>
```

## Functions in this codebase

| Export                           | Trigger                                                                                            | Purpose                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processWhatsappNotification`    | `onTaskDispatched` (Cloud Tasks queue)                                                             | #527 — process one queued WhatsApp webhook change (resolve `Conta_Whatsapp` by `phone_number_id`, discover/create the contact, create-or-reopen the chat, attach the mensagem, auto-reply, advance status). Rate-limited + retry-with-backoff; the receiver enqueues, this runs in-process. Persists to `notificacoesWhatsapp` ONLY on retry-exhaustion / unresolved account. |
| `reprocessWhatsappNotifications` | `onSchedule('every 10 minutes')`                                                                   | #527 — reprocess backstop for persisted `failed` notifications older than 1h (deletes on success, parks at the cap).                                                                                                                                                                                                                                                          |
| `processarTurnoIa`               | `onTaskDispatched` (Cloud Tasks queue)                                                             | ADR 0017 — one turn of the AI attendant: transcribes voice notes, asks Vertex, writes the turn log. It never sends anything itself: in suggestion mode a person does.                                                                                                                                                                                                         |
| `varrerAtendimentoIa`            | `onSchedule('every 5 minutes')`                                                                    | ADR 0017 — hands to a person every customer message whose AI turn never finished, and rings the bell for a chat that waits too long for one.                                                                                                                                                                                                                                  |
| `sendOutbound`                   | `onDocumentCreated` (`chat/{conversaId}/mensagem/{mensagemId}`, named `default` DB, `retry: true`) | #529 — send one outbound `mensagem` (operator reply / daily auto-reply) via the Cloud API and re-anchor it to the wamid. Delegates to `dispatchOutbound`; a TRANSACTIONAL claim (salva→enviando) makes concurrent redelivery send exactly once. Binds the **named `default`** DB (gotcha #8) — needs `FIREBASE_DATABASE_ID` inlined at build (see build.mjs).                 |
| `reprocessStaleOutbound`         | `onSchedule('every 15 minutes')`                                                                   | #529 — stuck-outbound backstop (`sweepStaleOutbound`): re-drives `mensagem` docs stuck in `salva` OR `enviando` (with `mid == null`, a claim that crashed pre-re-anchor) between 10 min and 24 h old, via two collection-group queries on the `mensagem(estadoEnvio, timestamp)` index, each paged through the whole window (cap 500 per pass).                               |

### Durability & the residual loss window

A notification is durable once it is either (a) processed, or (b) persisted as
`failed` for the sweep. There is one narrow residual-loss window: the task
handler persists a `failed` doc only on its **final** attempt, and if Firestore
is unavailable for that whole retry window (a _correlated_ outage — the same
Firestore the handler both reads and writes), the final persist also fails. The
handler then logs the dropped notification and re-throws so the failed final
attempt is visible in Cloud Tasks' error metrics, but the notification is lost
(nothing persisted → the sweep can't see it, and Meta already got its 200).
Unlike Mercado Pago's pipeline, WhatsApp has **no re-fetch anchor** — the
message content lives only in the webhook body, never re-derivable from a
remote API — so this window is the only way to lose an inbound message. This
requires a Firestore outage longer than the queue's backoff window. Alert on
`processWhatsappNotification`'s failed final attempts.

## AI attendant (ADR 0017): before an account goes to shadow mode

Nothing runs until someone turns the attendant on in `/configuracoes/ia/atendimento`
AND raises an account from "Desligada". Before that:

1. **Indexes and TTL first**: `turnosIa` (`estado`, `criadoEm`), `controleIa`
   (`prazoTurno`) and the expiry of `turnosIa` and `limitesIa`, from
   `firestore.indexes.json`. Without them the sweep and the "Conferir" tab scan the
   whole collection group.
2. **The functions runtime SA** needs `roles/aiplatform.user` (Vertex), read access to
   the Storage bucket (voice notes), `roles/cloudtasks.enqueuer`, and `roles/iam.serviceAccountUser`
   on itself. It must also be in `TASKS_INVOKER_SA`, or the queue accepts the task and
   the function answers 403: every conversa then goes to a person after 5 minutes.
3. **The lawyer's approval**: from shadow mode on, live chats go to Google.

To check: write to the account from a phone that never did. Within a minute "Conferir"
shows the answer, and the phone receives nothing from the AI.
To stop: turn the attendant off. The next turn reads it.

### Freight quotes (optional)

The attendant asks `apps/melhor-envio` for carrier quotes. Without this it still offers
motoboy and pickup, and calls a person when the customer wants a carrier.

1. **`apps/melhor-envio` first**: set `ATENDIMENTO_IA_SERVICE_ACCOUNTS` to the two accounts
   that will ask, separated by a comma: the runtime SA of this codebase and the one of the
   `apps/whatsapp` App Hosting backend (the "Testar" tab). They need no IAM role for it.
   Check that `MELHOR_ENVIO_PUBLIC_URL` there is the backend's public HTTPS origin. Deploy.
2. **Then here and in the `apps/whatsapp` backend**: `MELHOR_ENVIO_PUBLIC_URL` with that same
   value. The functions read it at runtime, from `.env.deploy`.
3. **Then the page**: in "Geral", choose the integrations the AI may quote. The products need
   weight and measures, or no carrier is quoted for them.

To check: in the "Testar" tab, ask for the freight of a product to a real CEP and open "Ver como
a IA chegou aqui". An `aviso` in `cotar_frete` means the carriers were not quoted, and says why.
Missing weight or measures: fix the product. "O serviço de cotação não respondeu": the cause is in
the log, under `[atendimento-ia] transportadora não cotada`; HTTP 401 or 403 there is step 1.
To stop: clear the list on the page. The next turn reads it.

### Before an account goes to suggestion mode

1. **Rules and indexes first**: `chat` (`estadoConversa`, `atendimentoIa.aguardandoPessoaDesde`)
   is behind the "IA" tab, its badge, the alert of every open page and the bell; `avisos`
   (`tipo`, `resolvidoEm`) is behind the bell. Without them each one scans its collection.
2. **Then the functions and the App Hosting backend of this app, and `apps/web` last.** Older
   functions drop the link between a message and its suggestion when they send it, and do not
   end a suggestion that a person answered.

To check: write to the account from a test phone. The suggestion shows in the chat, the "IA" tab
and the sound on another page; the phone receives nothing until a person sends it.
To stop: lower the account to "Sombra" or turn the attendant off. A suggestion that is already
on the screen can still be sent.

## ⚠️ One-time IAM — the App Hosting backend enqueues Cloud Tasks

The receiver route (`/api/webhooks/whatsapp`, on the App Hosting backend)
enqueues onto the `processWhatsappNotification` queue via `firebase-admin`'s
`getFunctions().taskQueue(...).enqueue(...)`. That requires the **App Hosting
runtime service account** to be able to enqueue tasks and act as the functions'
invoker SA — grant these **once**, before switching the webhook URL.

⚠️ **The queue name and its Cloud Run service name differ in CASE.** Cloud Tasks
keeps the function's name (`processWhatsappNotification`). The gen2 function's
Cloud Run service is that name LOWERCASED (`processwhatsappnotification`):
Google's
[Cloud Run functions deploy guide](https://docs.cloud.google.com/functions/docs/deploy)
documents that the service name turns uppercase letters into lowercase (and `_`
into `-`). Every `gcloud tasks queues …` line takes the queue name, and every
`gcloud run services …` line takes the service name; a camelCase name there
names no service. firebase-tools does not derive a gen2 function's service
name: it reads it from the Cloud Functions API (`serviceConfig.service`). This
file has never recorded the names a deploy produced, so confirm them on the next
deploy before running the `run.invoker` grant or the verification below:

```bash
gcloud run services list --region=<region> --project=<project-id>
```

```bash
# App Hosting runtime SA (the identity the receiver route runs as):
#   PROJECT_NUMBER-compute@developer.gserviceaccount.com  (or the backend's SA)
gcloud projects add-iam-policy-binding <project-id> \
  --member="serviceAccount:<apphosting-runtime-sa>" \
  --role="roles/cloudtasks.enqueuer"

gcloud iam service-accounts add-iam-policy-binding <functions-runtime-sa> \
  --member="serviceAccount:<apphosting-runtime-sa>" \
  --role="roles/iam.serviceAccountUser"
# ⚠ THE THIRD ROLE, and the one everyone forgets. Enqueuing is only half the
# trip: Cloud Tasks then DISPATCHES the task, presenting an OIDC token whose
# principal is the enqueuer's own identity - and a gen2 function is a Cloud Run
# service, so that principal needs run.invoker ON THE SERVICE. Without it the
# task is created and delivered and the service answers 403 run.routes.invoke,
# with NO failure document written anywhere.
#
# ⚠ SINCE #1133 THE DEPLOY DOES THIS FOR YOU when TASKS_INVOKER_SA is set (see
# below). Run it by hand only for a deploy without that variable. It takes the
# SERVICE name, the queue name lowercased (above).
gcloud run services add-iam-policy-binding processwhatsappnotification --region=<region> \
  --project=<project-id> \
  --member="serviceAccount:<apphosting-runtime-sa>" \
  --role="roles/run.invoker"
```

### The deploy aborts if `TASKS_INVOKER_SA` is missing (#1133)

`predeploy` runs `node tools/deploy-env/preflight.mjs whatsapp` **before** the
artifact is built. It prints every build-time value that is about to be baked into
the bundle — and whether each came from your shell or from a `build.mjs` default —
then refuses to continue if either of these is true:

- **`TASKS_INVOKER_SA` is unset or blank.** Without it `invoker` is omitted, no
  `roles/run.invoker` is granted, and the dispatch leg 403s _after_ the enqueue
  reported success — so nothing writes a failure document anywhere. This used to be
  a `console.warn` that scrolled past.
- **the task/schedule region has no Cloud Tasks** (`us-east5`). That deploy fails
  every queue and schedule function at once while the Firestore triggers succeed —
  the asymmetric failure list from #1108, now refused up front instead.

Run it by hand any time; it changes nothing:

```bash
node tools/deploy-env/preflight.mjs whatsapp
```

⚠️ It does **not** run in CI. `predeploy` hooks are skipped under
`emulators:exec`, which is deliberate — the emulators have no IAM layer, so the
lanes are unaffected either way.

### `TASKS_INVOKER_SA` — the third role, applied by the deploy (#1133)

Export it in the shell you run `firebase deploy` from. `build.mjs` inlines it
(esbuild `define`, exactly like `FUNCTIONS_REGION`) and every `onTaskDispatched`
in this codebase declares it as `invoker`; firebase-tools then applies the list
to **both** legs of the trip — `roles/run.invoker` on each function's Cloud Run
service **and** `roles/cloudtasks.enqueuer` on its queue.

```bash
export TASKS_INVOKER_SA="<apphosting-runtime-sa>,<functions-runtime-sa>"
firebase deploy --only functions:whatsapp \
  --config firebase.whatsapp.deploy.json \
  --project <project-id>
```

⚠️ **Name every enqueuer, comma-separated** — drop the duplicate when the two are
the same identity. A deploy **replaces** the members of both bindings, so an
identity left out **loses** the role.

The receiver route enqueues `processWhatsappNotification`, and the functions
runtime SA enqueues `processarTurnoIa` — list both rather than
rediscovering the 403 later.

⚠️ **Unset ⇒ the option is omitted entirely.** The build prints a warning and the
manual `gcloud run services add-iam-policy-binding` above stays required. It
never guesses a value: a wrong one would lock out the legitimate caller, and a
permissive one would be far worse. Failing toward the documented status quo is
the intended behaviour.

⚠️ A redeploy with **no** `invoker` declared does not clear an existing binding —
firebase-tools skips `setInvokerUpdate` when the option is absent — but a service
**create**, i.e. a new or renamed task function, leaves no binding at all. That
silent case is what this variable exists for.

Verify it took, with nobody having run gcloud, by the service name (the IAM
section above):
`gcloud run services get-iam-policy processwhatsappnotification --region=<region> --project=<project-id>`.

Until this is granted the enqueue fails; the receiver then **falls back** to
persisting the notification as `failed` (the reprocess sweep drains it) and still
acks 200 — so notifications are not lost, but the intended rate-limited queue path
is inactive. Verify the queue exists after the first deploy:
`gcloud tasks queues describe processWhatsappNotification --location=<region>`.

## ⚠️ Cutover — coordinate with the legacy Flutter WhatsApp functions

The legacy Flutter pipeline runs as two Cloud Run services (deployed via
`functions_framework` from `.old/packages/canais_de_venda/whatsapp_cloud_api`):

- `distribuidorWhastappCloudApi` — the webhook receiver (Meta's GET verify
  handshake + the POST fan-out, which hand-enqueues onto a raw Cloud Tasks
  queue `projects/.../locations/us-east1/queues/whatsapp-cloud-api`).
- `processarNotificacoesWhatsapp` — the queue consumer (`processarNotificacoes`)
  that this codebase's `processWhatsappNotification` replaces.

**Only one of the two pipelines may be registered as Meta's webhook callback
URL at a time.**

⚠️ **Whether only one _can_ be is NOT established, and everything below depends
on it.** A callback URL is configured per **Meta App**, and a WABA can have
several **subscribed apps** — Meta delivers each inbound event to every subscribed
app's own URL. This repo already encodes that plurality: `getSubscribedApps`
returns an **array**, and `health.ts:286-294` maps over it and joins multiple
names into the health row. The next paragraph's "(or unsubscribe its Meta App
subscription)" reads as though the legacy pipeline has a subscription of its own.

So there are two cases, with **opposite** orderings:

- **(a) Same Meta App.** One callback URL, so the two can never both receive:
  the risk is a **gap**, and the order below (repoint first, disable second) is
  correct.
- **(b) Legacy is a SECOND Meta App.** Both receive every message: the risk is a
  genuine **overlap**, and repointing first double-processes. There the order
  inverts — unsubscribe legacy, then subscribe this one, accepting a short gap
  rather than a double-write.

**Establish which before the window**: read the WABA's subscribed apps
(`getSubscribedApps`, or the health row) and check whether the legacy Cloud Run
service sits under the same app id as this backend. The rest of this section
assumes **(a)**.

⚠️ **Correction (2026-08-21).** This used to add that "both sides create/append
the same `Conversa`/`Mensagem` docs". **They cannot — there is no dual run**
(root `CLAUDE.md` rule 8); the legacy stack writes only the legacy project. The
rest of the original sentence was already right, and is the whole reason the step
survives: both stacks act **against the same WhatsApp Business Account**, so a
legacy service left running keeps sending and receiving on the real WABA.

**When you point the Meta App Dashboard's webhook callback URL at
`https://<this-app>/api/webhooks/whatsapp`, you MUST disable
`distribuidorWhastappCloudApi` (or unsubscribe its Meta App subscription) in
the same window** — **in that order: repoint first, disable second.**

⚠️ **Disabling first loses messages silently.** `distribuidorWhastappCloudApi`
(`.old/…/whatsapp_cloud_api/lib/functions.dart:37-81`) enqueues a Cloud Task and
**returns `Response.ok('OK')` immediately** — its own comment says the point is
to "responder a request em até 250ms". So while it is still the registered
callback it keeps acking 200 with nothing behind it, and Meta, having received a
200, never redelivers. Taking the receiver down instead is not the answer either:
Meta disables a subscription that keeps failing.

Until the cutover the webhook URL still points at the legacy Cloud Run service
and this backend's queue never runs, so there is no overlap either side of a
_correctly sequenced_ cutover. Verify by tailing this backend's receiver logs for
the first live inbound message before decommissioning
`processarNotificacoesWhatsapp`.
