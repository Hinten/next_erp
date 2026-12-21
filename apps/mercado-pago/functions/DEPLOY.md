# Deploying the Mercado Pago Cloud Functions (codebase `mercado-pago`)

> **Production** deploys of this codebase run from CI once it is switched on: a
> push to `production` runs `.github/workflows/deploy-functions-production.yml`
> (`tools/deploy-env/CI-DEPLOY.md`). The steps below stay for staging and for
> anything CI refuses (it never passes `--force`). Never run them against
> production while a CI deploy is in progress.

These functions are a **deploy-artifact sub-build** of `@delfrance/mercado-pago-app`
— not a pnpm workspace package. `scripts/prepare-deploy.mjs` esbuild-bundles
`src/index.ts` into a single ESM file, writes a minimal workspace-free
`package.json`, and junctions the app's `node_modules` for local trigger
analysis. `firebase.mercado-pago.deploy.json` points `source` at the generated
`.deploy/mercado-pago-functions`. Mirrors `apps/mercado-livre/functions`,
adapted marketplace → payments.

`apps/mercado-pago` itself is no longer a Next app nor an App Hosting backend: it
is a plain pnpm workspace holding `lib/` (the HTTP handlers and payment logic),
`functions/` (this codebase) and `scripts/`. There is no local dev server (no
`:3007`); local work is the unit tests, live checks run on staging. This codebase
is the channel's only deployable.

> Deploy is **manual and coordinated** — agents never run `firebase deploy` (root `CLAUDE.md`, Critical rules) — never let a
> stray `firebase deploy` push rules. This config has no `firestore`/`storage`
> block, so it can't.

## Prerequisites

- `pnpm install` at the repo root (the junction needs `apps/mercado-pago/node_modules`).
- **No App Hosting backend.** The `mercado-pago` backend is retired (see
  _Retiring the App Hosting backend_ below); nothing in this codebase depends on
  one, and none must be recreated for a deploy.
- Env / secrets on the deployed function: `FIREBASE_PROJECT_ID` + admin creds, and
  four **standalone Secret Manager secrets** — `mercado-pago-client-id`,
  `mercado-pago-client-secret`, `mercado-pago-state-secret`,
  `mercado-pago-webhook-secret`. They were created for the old App Hosting backend
  and outlived it as ordinary secrets: no copies, nothing to create on a project
  that already has them (on a fresh project the operator creates exactly these
  four). `src/secrets.ts` binds each under the env var the code reads:
  `MERCADO_PAGO_CLIENT_ID` ← `mercado-pago-client-id` and
  `MERCADO_PAGO_CLIENT_SECRET` ← `mercado-pago-client-secret` (the task and the
  sweep), `MERCADO_PAGO_WEBHOOK_SECRET` ← `mercado-pago-webhook-secret` (the
  receiver). The SDK's `secrets:` option can only bind a secret named like its env
  var, so `vincularSegredos` writes the `{ key, secret }` pair into each function's
  manifest (`mercadoPagoApi` binds the client pair plus `MERCADO_PAGO_STATE_SECRET` ←
  `mercado-pago-state-secret`, the OAuth state key); firebase-tools binds `secret` and grants the runtime service account
  access to it on deploy (the CI deployer may do that, never create a secret).
  `SEGREDOS_DO_CODEBASE` in `src/secrets.ts` is the one committed list of the
  four, and `src/secrets.test.ts` pins every function's bindings against it, so a
  rotation is one new version of one secret. Without the two client secrets the
  task crashes with `MercadoPagoConfigError` on every payment while the receiver
  still acks 200 (the first real payment in production, 2026-12-16). ⚠️ A renamed or
  deleted secret fails the whole codebase's deploy — the live functions keep
  running.
- **Region**: `FUNCTIONS_REGION` must be set for the build — `build.mjs` inlines
  it and has no default, so an unset value stops the build. The only enqueuer onto
  `processMercadoPagoNotification` is the receiver function
  `receiveMercadoPagoWebhook`, inside this codebase, and `src/options.ts` sets its
  `MERCADO_PAGO_TASKS_REGION` from the inlined `FUNCTIONS_REGION` — one value,
  nothing on another surface to keep in step. Do not set a
  `MERCADO_PAGO_TASKS_REGION` runtime override that disagrees with it: a wrong
  region makes the Admin SDK target a queue that does not exist.
- **IAM** for the receiver's enqueue (see the dedicated section below).

## Deploy

```bash
# from the repo root
firebase deploy --only functions:mercado-pago \
  --config firebase.mercado-pago.deploy.json \
  --project <project-id>
```

The `predeploy` hook builds the artifact automatically. To inspect the bundle
locally without deploying: `node apps/mercado-pago/functions/build.mjs` (writes
`dist/index.js`).

## Functions in this codebase

| Export                              | Trigger                                | Purpose                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `processMercadoPagoNotification`    | `onTaskDispatched` (Cloud Tasks queue) | #531 — process a queued MP notification (resolve `metodo_pgto` by collector `user_id`, verify-by-refetch, map, reconcile). Rate-limited + retry-with-backoff; the receiver enqueues, this runs in-process. Persists to `notificacoesMercadoPago` ONLY on retry-exhaustion / no-account / unresolvable pedido.            |
| `reprocessMercadoPagoNotifications` | `onSchedule('every 10 minutes')`       | #531 — reprocess backstop for persisted `failed` notifications older than 1h (deletes on success, parks at the cap).                                                                                                                                                                                                     |
| `verificarLinkPagamentoExpirado`    | `onTaskDispatched` (Cloud Tasks queue) | Expired payment links (2026-12-17): one task per link batch, enqueued by `links/criar` (`mercadoPagoApi`) for 5 min after the batch's deadline; releases the pedido to `pagamentoNaoRealizado` when every link lapsed unpaid. Gated by `MERCADO_PAGO_LINK_EXPIRADO_MODO`. No secrets. See _Expired payment links_ below. |
| `sweepMercadoPagoLinksExpirados`    | `onSchedule('30 3 * * *')`, São Paulo  | The daily backstop of the task above: every pedido still waiting on links that all lapsed unpaid (legacy links included). Same valve. No secrets.                                                                                                                                                                        |
| `receiveMercadoPagoWebhook`         | `onRequest` (public HTTPS)             | The channel's ONE webhook receiver — the Mercado Pago panel points here (`lib/payments/receptorWebhook.ts`, on plain Cloud Run, where the signed `x-request-id` survives). Enqueues onto `processMercadoPagoNotification`. See _Real signature check_ below.                                                             |
| `mercadoPagoApi`                    | `onRequest` (public HTTPS)             | The HTTP API `apps/web` calls (`conta`, `oauth/start`, `links/{criar,cancelar,sincronizar}`) + the OAuth callback — the handlers in `lib/http/`, at the paths and contracts the retired App Hosting backend served. See _The HTTP API_ below.                                                                            |

### Durability & the residual loss window

A notification is durable once it is either (a) processed, or (b) persisted as
`failed` for the sweep. There is one narrow residual-loss window: the task
handler persists a `failed` doc only on its **final** attempt, and if Firestore
is unavailable for that whole retry window (a _correlated_ outage — the same
Firestore the handler both reads and writes), the final persist also fails. The
handler then logs the dropped notification and re-throws so the failed final
attempt is visible in Cloud Tasks' error metrics, but the notification is lost
(nothing persisted → the sweep can't see it, and MP already got its 200). This
requires a Firestore outage longer than the queue's backoff window. Alert on
`processMercadoPagoNotification`'s failed final attempts.

## Expired payment links — `verificarLinkPagamentoExpirado` + `sweepMercadoPagoLinksExpirados`

Creating a payment link moves the pedido to `aguardandoConfirmacaoDePagamento`,
which reserves stock; nothing used to move it out when the links lapsed unpaid.
Now `links/criar` schedules one task per batch for 5 minutes after the batch's
deadline, and a daily sweep catches the rest. Both release the pedido to
`pagamentoNaoRealizado` (stock released; a late approved payment still moves it to
`pago`; a new link can still be created) with an `incidente` saying why — and only
when nothing was paid or is in flight, the pedido is not a marketplace one and no
NF-e locks its pagamentos (`lib/payments/links/expiracao.ts`, re-decided inside one
transaction in `linkStore.ts`).

**The valve** — `MERCADO_PAGO_LINK_EXPIRADO_MODO` in this codebase's runtime env
(`.env.deploy.<project-id>`, in production the `FUNCTIONS_ENV_MERCADO_PAGO` secret):

| Value                     | Effect                                                                     |
| ------------------------- | -------------------------------------------------------------------------- |
| unset / `desligado` / any | Off. The task logs `desligado` and reads nothing; the sweep reads nothing. |
| `simulacao`               | Every read and decision, NO write: the logs say what `ativo` would do.     |
| `ativo`                   | Releases.                                                                  |

`links/criar` always enqueues (it never reads the valve), so tasks
scheduled while the valve is off still fire later and act only if it is `ativo` by
then; the sweep covers the ones that already fired.

**Order** (each step is a human's):

1. Deploy `firestore.indexes.json` — the sweep's `pedidos (ehSaida, estado,
__name__)`. Enterprise creates no index; without it the sweep full-scans
   `pedidos` every day.
2. `functions:mercado-pago`, with `MERCADO_PAGO_LINK_EXPIRADO_MODO=simulacao` and
   `TASKS_INVOKER_SA` listing this codebase's own runtime SA — it is both the
   enqueuer (`links/criar`, served by `mercadoPagoApi`) and the handler's early
   re-enqueue. A new task function is a service CREATE: without
   `TASKS_INVOKER_SA` it has no `run.invoker` at all (see the section below).
   Until the queue exists, the enqueue fails, is logged, and the link is still
   created.
3. Read the logs: `[mercado-pago] expired-link check` per task (`veredicto` +
   `pedidoId`), and per day `[mercado-pago] expired-link sweep` (`veredictos`,
   counts only) plus `[mercado-pago] expired-link sweep pedidos`, whose
   `liberacoes` names every pedido (id + `numero`) that WOULD be released. Check
   that list — a pedido paid through a legacy Flutter link is invisible to the
   webhook, so press "Sincronizar com Mercado Pago" on any you doubt. Then set
   `ativo` and redeploy.

**Verify**: `gcloud tasks queues describe verificarLinkPagamentoExpirado
--location=<region>`; after a run in `ativo`, the released pedido shows
`Pagamento não realizado` and the incidente.

**Rollback**: set the valve back to `desligado` (or unset it) and redeploy — no
data to undo. A pedido already released is moved back by hand if it must be.

## Real signature check — `receiveMercadoPagoWebhook`

Mercado Pago signs `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`. **Firebase
App Hosting's edge removes every inbound header whose name starts with
`x-request-id`**, so on the old App Hosting route a real notification could never verify.
The same backend reached on its own Cloud Run URL received the header (both proven
against production on 2026-12-16; undocumented, and `apphosting.yaml` has no
setting for it). This function is that plain-Cloud-Run path, made public because
MP cannot present a Google identity token. It is now the **only** receiver: the
App Hosting route went with the backend.

**Status (production):** the switch below is **done** — the panel points at this
function, and `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1` is live since
2026-12-17. The steps stay as the runbook for a fresh project.

Before the first deploy that carries it — in production that means **before this
code reaches `production`**, because the CI deploy starts on its own
(`tools/deploy-env/CI-DEPLOY.md`):

- **The secret** is the standalone `mercado-pago-webhook-secret`, bound under
  `MERCADO_PAGO_WEBHOOK_SECRET` (see _Prerequisites_): a **Reset** in the Mercado
  Pago panel is one new version of that one secret. The function reads its latest
  version as of the deploy, so redeploy `functions:mercado-pago` after a Reset.
- **It enqueues from inside a function**, as the functions runtime service account
  (the default compute SA unless configured). That SA needs
  `roles/cloudtasks.enqueuer` on the queue and `roles/run.invoker` on
  `processmercadopagonotification` — both applied by the deploy when
  `TASKS_INVOKER_SA` names it — and `iam.serviceAccounts.actAs` on itself. A missing
  grant loses nothing (the receiver persists the notification for the sweep and
  logs `enqueue failed — persisting for the sweep`), but every notification then
  waits for the sweep.
- **`invoker: 'public'`** makes the deploy grant `allUsers` `roles/run.invoker`; a
  domain-restricted-sharing org policy would refuse it. It is also a **new HTTPS
  function**, so the CI deployer's role needs `cloudfunctions.functions.setIamPolicy`
  (`CI-DEPLOY.md`, the grant `erpMcp` needed first).

Then, in order:

1. Deploy `functions:mercado-pago`: in production, the CI deploy that runs when
   this reaches `production`; on staging, by hand (above).
2. Take the **`run.app`** URL — the path proven to keep the header:
   ```bash
   gcloud run services describe receivemercadopagowebhook --region=<region> \
     --project=<project-id> --format='value(status.url)'
   ```
3. Probe it with an unsigned no-op (plain-text body: unparseable, so acked and
   ignored, nothing enqueued or written):
   ```bash
   curl -sS -X POST "<url>?data.id=probe-1&type=payment" -H 'content-type: text/plain' \
     -H 'x-request-id: probe-1' --data 'probe-not-json'
   ```
   Expect `{"received":true}` and a `signature absent — accepted (not enforced)`
   entry with `jsonPayload.hasRequestId: true` in the function's log.
4. In the Mercado Pago panel (production tab), point the Webhooks URL at it and
   press **Simulate**: expect `signature ok` in the log.
5. Once real payments log `signature ok`, add
   `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED=1` to this codebase's
   `.env.deploy.<project-id>` and redeploy. In production CI writes that file from
   the `FUNCTIONS_ENV_MERCADO_PAGO` secret of the `functions-production` GitHub
   environment, so update the secret too, then _Run workflow_ with `codebases` =
   `mercado-pago` (a changed env var is a changed function, so it is not skipped).
   From then on a bad or absent signature is a 401, except on an unsigned legacy
   feed body (`{ resource, topic }`, no `data`), which is acked 200 and never
   enqueued (#2574).

**Rollback**: the old one — point the panel back at the App Hosting route
(`/api/webhooks/mercado-pago`) — **no longer exists**; the route was deleted with
the backend. The rollbacks now are:

- a bad receiver build → redeploy the previous `functions:mercado-pago` artifact
  (production: revert the change on `production` and let the CI deploy run, or
  _Run workflow_ with `codebases` = `mercado-pago` once the revert is there);
- real notifications 401ing under enforcement → remove
  `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED` from `.env.deploy.<project-id>` (and,
  in production, from the `FUNCTIONS_ENV_MERCADO_PAGO` secret) and redeploy, as in
  step 5. The receiver goes back to report-only; the payment refetch stays the
  anchor. A payment-link payment missed meanwhile can be re-driven with
  `links/sincronizar` on its pedido.

## The HTTP API — `mercadoPagoApi`

Firebase App Hosting allows 10 backends per region. To free the `mercado-pago`
slot, the routes that backend served moved here, as ONE public function serving
the very same handlers (`lib/http/`): same paths, methods, status codes and error
bodies, so `apps/web` changed nothing but `NEXT_PUBLIC_MERCADO_PAGO_URL` (unset ⇒
every call fails with `MP_URL_NAO_CONFIGURADA`; there is no localhost default).
Auth stays in the handlers (Bearer ID token + PERM mask; the signed single-use
`state` on the callback); CORS is hand-rolled in `src/api.ts` (preflight cached a
day by `Access-Control-Max-Age: 86400`) from the shared `@delfrance/core/origins`
allow-list (exact origins only, never a localhost dev origin outside the
functions emulator).

Three differences from the old Next routes, none reachable from `apps/web`: a
trailing slash is a 404 (Next answered 308), a HEAD is a 405, and a POST whose
body is not valid JSON gets the functions framework's own 400, without CORS
headers, before any of this code runs (Next reached `lerCorpo`, which answers
`LINK_BODY_INVALIDO`). `ALLOWED_ADMIN_ORIGINS` is read once per instance, so
changing it needs a redeploy.

**Env** — plain vars, in this codebase's `.env.deploy.<project-id>` (and, in
production, the `FUNCTIONS_ENV_MERCADO_PAGO` secret CI writes it from). Set them
**before** the deploy that first carries `mercadoPagoApi`:

| Var                                       | Value                                                                                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_APP_URL`                             | `apps/web`'s origin — the callback redirects back there                                                                                |
| `ALLOWED_ADMIN_ORIGINS`                   | CSV of `apps/web` origins allowed to call the API (unset ⇒ every browser call fails CORS — closed, not open)                           |
| `MERCADO_PAGO_PUBLIC_URL`                 | this function's root URL, `https://mercadopagoapi-<project-number>.<region>.run.app` (deterministic) — builds the OAuth `redirect_uri` |
| `MERCADO_PAGO_PKCE_ENABLED`               | `1` iff the MP app's PKCE toggle is on (they must match)                                                                               |
| `MERCADO_PAGO_LINK_COMPARTILHADO_ENABLED` | `1` to allow shared links (unset ⇒ per-person links only)                                                                              |

⚠️ These used to be App Hosting console vars, edited live. Here a change is: edit
the env file / secret **and** redeploy (_Run workflow_ with `codebases` =
`mercado-pago`) — editing the secret alone deploys nothing.

### Switching `apps/web` to the function

**Status:** the runbook for a project that still has the backend; on staging and
production it ran before the backend was retired. On a fresh project there is no
backend: skip the "keeping the App Hosting one" half of step 2, and steps 5 and
the rollback.

In order (staging first, then production):

1. Deploy `functions:mercado-pago` (production: the CI deploy on the push to
   `production`). Check the revision binds `mercado-pago-state-secret`
   (`run.googleapis.com/secrets` on `mercadopagoapi`).
2. In the Mercado Pago application (Suas integrações → the app → Redirect URLs),
   **add** `<MERCADO_PAGO_PUBLIC_URL>/api/oauth/mercado-pago/callback`, keeping the
   App Hosting one. A consent must finish on the surface that started it (the
   `redirect_uri` is re-sent at the code exchange); token refresh sends none, so
   connected accounts are unaffected.
3. Smoke it:
   ```bash
   curl -si -X OPTIONS "<url>/api/payments/mercado-pago/conta" \
     -H 'origin: <web origin>' -H 'access-control-request-method: GET'   # 204 + allow-origin
   curl -si "<url>/api/payments/mercado-pago/conta?metodoId=x"           # 401, no token
   curl -si "<url>/api/oauth/mercado-pago/callback"                       # 307 → …?mp=error&reason=missing_params
   ```
4. Point the web at it: `NEXT_PUBLIC_MERCADO_PAGO_URL` = the function root in the
   `web` App Hosting env (BUILD availability — it is inlined), then a `web`
   rollout. Verify the Conta panel shows _Conectada_, a re-connect ends at
   `?mp=connected`, and a link can be created, synchronised and cancelled.
5. Soak — at least one real paid link — before the App Hosting backend is
   deleted (a deleted backend cannot be restored).

**Rollback** (only until the backend is deleted): `NEXT_PUBLIC_MERCADO_PAGO_URL`
back to the App Hosting origin + a `web` rollout. Both redirect URIs stay
registered. After the deletion there is no App Hosting origin to go back to — see
the rollback below.

### Retiring the App Hosting backend (operator, staging first then production)

Agents never run these (root `CLAUDE.md` rule 8); each is an operator step. Run
them only after the switch above has soaked on that project.

1. Confirm the four secrets exist as standalone secrets:
   ```bash
   gcloud secrets list --project=<project-id> --filter='name~mercado-pago-'
   ```
   Expect `mercado-pago-client-id`, `-client-secret`, `-state-secret` and
   `-webhook-secret`.
2. Find the backend id (nothing in the repo records it; pick the one whose root
   directory is `apps/mercado-pago`), then delete it:
   ```bash
   firebase apphosting:backends:list --project <project-id>
   firebase apphosting:backends:delete <backend-id> --project <project-id>
   ```
   (or the Firebase console → App Hosting → the backend → Delete). If the backend
   carried a custom domain, it is freed with it. ⚠️ Touch nothing else: the App
   Hosting runtime service account's grants (Cloud Tasks enqueuer, `actAs`) are
   **shared** with the other App Hosting backends that still enqueue — never
   revoke them — and `TASKS_INVOKER_SA` stays exactly as it is (a shared deploy
   secret those backends' codebases rely on). Do not delete the four secrets.
3. Re-run the `gcloud secrets list` of step 1 — the four must still be there —
   then redeploy `functions:mercado-pago` (production: _Run workflow_ with
   `codebases` = `mercado-pago`). A bound secret that went missing fails the
   deploy loudly and the live functions keep running; it never deploys a function
   without its secret.
4. In the Mercado Pago application (Suas integrações → the app → Redirect URLs),
   remove the App Hosting `…/api/oauth/mercado-pago/callback` URL, keeping the
   function's.
5. Merge the PR that drops the Next app (its `app/`, `proxy.ts`,
   `next.config.ts` and `apphosting.yaml`), then push to `production`. It lands
   only after step 2 is done on **production**: a backend still wired to the
   branch would try to roll out an app that no longer exists.

**Rollback** after the deletion: a deleted backend **cannot be restored**. A bad
functions build rolls back by redeploying the previous `functions:mercado-pago`
artifact. Getting an App Hosting surface back would mean reverting that PR and
creating a **new** backend (new origin, new redirect URI in the MP app, a new
`NEXT_PUBLIC_MERCADO_PAGO_URL` + `web` rollout) — a new rollout, not a rollback.

## ⚠️ IAM — who enqueues onto `processMercadoPagoNotification`

**Today the only enqueuer is the receiver function `receiveMercadoPagoWebhook`**,
running as the **functions runtime service account** (the default compute SA
unless configured); the `mercado-pago` App Hosting backend no longer exists and
enqueues nothing. It enqueues via `firebase-admin`'s
`getFunctions().taskQueue(...).enqueue(...)`, so that SA needs
`roles/cloudtasks.enqueuer` on the queue and `roles/run.invoker` on the task
function's service — both applied by the deploy when `TASKS_INVOKER_SA` names it
(below) — and `iam.serviceAccounts.actAs` on itself (see _Real signature check_).

⚠️ **The App Hosting runtime service account's grants are SHARED** with the other
App Hosting backends, which still enqueue onto their own channels' queues. Retiring
this backend revokes nothing: never remove those grants, and leave
`TASKS_INVOKER_SA` as it is. The commands below grant the enqueuer of this
codebase, the receiver function's runtime SA `<functions-runtime-sa>`, and are for
a fresh project; on an existing one, check the bindings before granting anything.

⚠️ **The queue name and its Cloud Run service name differ in CASE.** Cloud Tasks
keeps the function's name (`processMercadoPagoNotification`). The gen2
function's Cloud Run service is that name LOWERCASED
(`processmercadopagonotification`): Google's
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
# Functions runtime SA (the identity receiveMercadoPagoWebhook runs as, and so
# the enqueuer): PROJECT_NUMBER-compute@developer.gserviceaccount.com by default.
gcloud projects add-iam-policy-binding <project-id> \
  --member="serviceAccount:<functions-runtime-sa>" \
  --role="roles/cloudtasks.enqueuer"

# actAs on ITSELF: the task carries an OIDC token for the same SA.
gcloud iam service-accounts add-iam-policy-binding <functions-runtime-sa> \
  --member="serviceAccount:<functions-runtime-sa>" \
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
gcloud run services add-iam-policy-binding processmercadopagonotification --region=<region> \
  --project=<project-id> \
  --member="serviceAccount:<functions-runtime-sa>" \
  --role="roles/run.invoker"
```

### The deploy aborts if `TASKS_INVOKER_SA` is missing (#1133)

`predeploy` runs `node tools/deploy-env/preflight.mjs mercado-pago` **before** the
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
node tools/deploy-env/preflight.mjs mercado-pago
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
firebase deploy --only functions:mercado-pago \
  --config firebase.mercado-pago.deploy.json \
  --project <project-id>
```

⚠️ **Name every enqueuer, comma-separated** — drop the duplicate when the two are
the same identity. A deploy **replaces** the members of both bindings, so an
identity left out **loses** the role.

Today the receiver function is the only enqueuer, so `<functions-runtime-sa>` must
**already** be one of the members of the shared `TASKS_INVOKER_SA`. Check the
binding rather than the secret:

```bash
gcloud run services get-iam-policy processmercadopagonotification \
  --region=<region> --project=<project-id>
```

If it is missing, raise it with the owner of that secret; never edit
`TASKS_INVOKER_SA` from this codebase's runbook, neither to add the functions SA
nor to drop `<apphosting-runtime-sa>` (other codebases' App Hosting receivers
still need it; here it only keeps a grant no backend uses any more).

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
`gcloud run services get-iam-policy processmercadopagonotification --region=<region> --project=<project-id>`.

Until this is granted the enqueue fails; the receiver then **falls back** to
persisting the notification as `failed` (the reprocess sweep drains it) and still
acks 200 — so notifications are not lost, but the intended rate-limited queue path
is inactive. Verify the queue exists after the first deploy:
`gcloud tasks queues describe processMercadoPagoNotification --location=<region>`.

## ⚠️ Cutover — coordinate with the legacy Flutter MP functions

> **Historical.** This section predates the receiver function and the retirement
> of the App Hosting backend. `https://<mp-backend>/api/webhooks/mercado-pago` no
> longer exists: wherever it appears below, read `receiveMercadoPagoWebhook`'s
> `run.app` URL (_Real signature check_).

This deploy is one step of the tracked chore in **#564** (backend creation,
secrets, webhook registration, cutover). Do not register the new webhook URL
with Mercado Pago until this functions codebase is deployed AND the IAM grants
above are in place.

**When you register `https://<mp-backend>/api/webhooks/mercado-pago` as the
notification URL for a connected account, you MUST disable the legacy Flutter
Cloud Run services (`distribuidorDeNotificacoesMercadoPago`,
`updateGrupoEconomicoMercadoPago`) for that same account in the same window.**
⚠️ **Correction (2026-08-21).** This used to justify the step with "both sides
reconcile the same `pedido`/payment state … running both concurrently
double-processes a notification". **That reason is void — there is no dual run**
(root `CLAUDE.md` rule 8). The legacy stack writes only the legacy project, so
the two never touch one document. What is genuinely shared is the **Mercado Pago
account**: both stacks hold live credentials for it, so a legacy service left
running keeps acting on the seller's real MP account and burning its rate limit.

⚠️ **MP's legacy receiver is a forwarding ROUTER, not an ack-fast enqueuer — do
not copy the ordering rule from the Mercado Livre runbook.**
`distribuidorDeNotificacoesMercadoPago`
(`.old/packages/pagamento/mercado_pago/lib/functions.dart:18-58`) resolves
`targetInstanceUid` against
`GrupoEconomcioPrivateData.mercadoPagoInstanceIdMercadoPagoUrlMap`, POSTs the body
to that per-instance URL, and **propagates the downstream status** (non-200 →
`Response.internalServerError()`).

⚠️ **Nothing in that router ever acks a message it did not deliver.** Every miss
path answers non-2xx, so MP retries rather than dropping — verified line by line:
no `targetInstanceUid` → `404` (bar the `test.created` ping, which is a real 200
for a real no-op); no matching `grupoEconomico` → `404`; a map entry missing for
the instance → the `!` on line 43 throws, i.e. a 500. **MP therefore has no
ack-and-drop hazard at all, on any path** — which is the whole reason its ordering
differs from ML's and WhatsApp's.

### ⚠️ Two possible flips — establish WHICH before the window

The URL MP is registered against may be the router's or this backend's, and the
two give **opposite** instructions. Executing the wrong one is an outage.

**(a) The registration is in MP's dashboard, pointing at the router.** Then the
flip is a **map edit**: repoint `mercadoPagoInstanceIdMercadoPagoUrlMap[instance]`
at `https://<mp-backend>/api/webhooks/mercado-pago`, verify a live delivery
arrives _through_ the router, and **leave
`distribuidorDeNotificacoesMercadoPago` running** — it is still the delivery path.
Only `updateGrupoEconomicoMercadoPago` (the map's writer) is disabled here.

**(b) The registration points at this backend directly.** Then the map is
irrelevant, and the MUST above applies as written: register the URL, then disable
both legacy services.

⚠️ **Under (a), obeying that MUST is an outage** — it takes down the router that
is still delivering. The bolded instruction assumes (b); do not run it until the
registration layer is confirmed. Tracked as an open question alongside the same
one for Mercado Livre.

Until the cutover the webhook URL still points at the legacy services and this
backend's queue never runs, so there is no overlap either side of a _correctly
sequenced_ cutover. See #564 for the full step-by-step (application creation,
secrets, webhook registration, re-consent, legacy service teardown).
