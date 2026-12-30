# Deploying `apps/functions` (codebase `storage`)

These are the **Cloud Functions** of the codebase `storage` — every export, not
just the storage pipeline; `src/index.ts` is the list.
`firebase.functions.json` at the repo root exists **only** for the emulator suite
(`ci-storage.yml`) and is deliberately kept away from `firebase deploy`.

⚠️ **This document does not know what is deployed, and must never claim to.**
It said "they have never been deployed" for months after they were, which sent a
thumbnail investigation looking for a missing deploy that had in fact shipped
(#1315). Deployment state lives in one place, and it answers in seconds:

```bash
firebase functions:list --project <project-id>
```

For the record of a single verification — **not** a claim about today: on
2026-08-27 that listing showed twenty-seven of the twenty-nine exports live in
`us-east1` on `nodejs22`, `resizeProductImage` among them (trigger
`google.cloud.storage.object.v1.finalized`), and a fresh product import was
observed generating all three derivatives per photo. The two exports absent from
that listing were `recalcularDimensoesKit` (since deleted, #2358 — see
[Removed functions](#removed-functions)) and `onConversaDeleted`. Re-run the
command rather than trusting this paragraph.

Hand deploys are **manual and coordinated** — see the Deploying section in
`apps/functions/CLAUDE.md`. **Production** deploys run from CI once it is switched on:
a push to `production` runs `.github/workflows/deploy-functions-production.yml`
(`tools/deploy-env/CI-DEPLOY.md`). This doc stays the lane for staging and for
anything CI refuses (it never passes `--force`); never run it against production
while a CI deploy is in progress.

## Prerequisites

- Firebase CLI logged in (`firebase login`) with deploy rights on the **staging**
  project.
- A clean `pnpm install` (workspace deps resolved).

No secrets are needed to build/deploy. The only build-time value is the function
region, a non-secret constant — and it has **no default**: `build.mjs` calls
`requireBuildRegion('FUNCTIONS_REGION')`, which **throws**, so a missing value
stops the build instead of inlining a region nobody chose (that is the whole
point — a wrong region deploys cleanly and then silently never fires). Supply it
by exporting `FUNCTIONS_REGION` or via the repo-root `.env.functions`.
**`.env.local` is never read by the deploy** — it holds secrets that
must not reach the build/deploy process. Set the region for another
environment via the `FUNCTIONS_REGION` env var.

## `ALLOWED_ADMIN_ORIGINS` — browser origins for the access and assistant callables

`lerAcesso`, `comandarAcesso` and `criarUsuarioAcesso` (`src/access/accessApi.ts`)
and the product assistant's `sugerirProdutoAssistente`, `pesquisarProdutoAssistente`
and `modelosProdutoAssistente` (`src/produtos/assistente/assistente.ts`) answer
CORS only for the origins in `ALLOWED_ADMIN_ORIGINS` (one list,
`src/lib/adminOrigins.ts`), a comma-separated list of every `apps/web` origin that
administers access or registers products. Each entry is exactly
`scheme://host[:port]`, lowercase, with no path, no trailing slash and no wildcard.
Any other entry is dropped, with a warning in the function's log, because the
installed `cors` reads a lone `*` as "any origin". It is a **runtime** value, not a
build define, and not a secret. It reaches the functions through the deploy env
file:

```bash
# apps/functions/.env.deploy              → every project
# apps/functions/.env.deploy.<project-id> → that project only
ALLOWED_ADMIN_ORIGINS=https://<web-origin>,https://<other-web-origin>
```

`prepare-deploy.mjs` copies those files into the artifact as `.env` /
`.env.<project-id>` (`tools/deploy-env/env-files.mjs`), and firebase-tools applies
them as the functions' environment at deploy time. Both names are gitignored
(`.env.deploy*`).

- **Unset or empty refuses every browser origin** — the callables still deploy,
  and every call from the web fails its preflight.
- `http://localhost:3000` is added **only** under the emulator
  (`FUNCTIONS_EMULATOR=true`); a deployed function never admits it unless you list
  it. A staging e2e that drives the web from `localhost:3000` therefore needs it
  in that project's `.env.deploy.<project-id>`.
- The list is read when the function instance loads, so a change ships only with
  a redeploy.

## Product assistant — Vertex AI access and `PRODUTO_ASSISTENTE_AI_MODEL`

The assistant callables call Vertex AI (Gemini, and Google Search grounding for the
public research) as the **Functions runtime service account**, through its
Application Default Credentials; no key or secret is involved. The project comes
from the `FIREBASE_CONFIG` the runtime injects, the location from
`GOOGLE_CLOUD_LOCATION` (default `global`, where the shipped models are served —
`packages/ai/src/admin/provider.ts`).

- **One-time setup, per project**: the Vertex AI API (`aiplatform.googleapis.com`)
  enabled — off on a fresh project — and `roles/aiplatform.user` for that account,
  the `<projnum>-compute@developer.gserviceaccount.com` default unless the
  codebase sets another (it sets none). Without either, the callables deploy
  cleanly and every review answers `AI_INDISPONIVEL` (the refusal is logged as
  `VertexApiError`); the settings page's model list falls back to the shipped one.

  ```bash
  gcloud services enable aiplatform.googleapis.com --project=<project-id>
  gcloud projects add-iam-policy-binding <project-id> \
    --member="serviceAccount:<projnum>-compute@developer.gserviceaccount.com" \
    --role="roles/aiplatform.user"
  ```

- **Optional fallback model**: `PRODUTO_ASSISTENTE_AI_MODEL` is used only while
  `configIa/<CONFIG_IA_PRODUTO_DOC_ID>` has no `modelo` — a model chosen on the
  settings page takes precedence (`resolveModelo`: config doc → env → shipped
  default), and the page shows origem `env` only in that first case. It cannot
  override a stored choice. A runtime value like `ALLOWED_ADMIN_ORIGINS`, in the
  same files:

  ```bash
  # apps/functions/.env.deploy[.<project-id>]
  PRODUTO_ASSISTENTE_AI_MODEL=gemini-3.6-flash
  ```

## Deploy lane

**One command.** The deploy config carries a `predeploy` hook that runs
`scripts/prepare-deploy.mjs`, regenerating the deploy artifact in `.deploy/functions/`
first — so the build can't be skipped and a stale/missing bundle can't ship:

```bash
firebase deploy --only functions:storage \
  --config firebase.functions.deploy.json \
  --project <staging-project-id>     # same project id as FIREBASE_PROJECT_ID / e2e staging
```

`--config firebase.functions.deploy.json` is **functions-only** (no firestore/storage
rules keys), so it cannot push the Flutter-owned rules even by accident; `--only
functions:storage` scopes to this codebase.

> **Never** point this at the production project until the functions phase is
> coordinated. The config is functions-only by design, but the `--project` flag is
> still yours to get right.

To regenerate the artifact by hand (e.g. to inspect it before deploying), the
predeploy command is: `node apps/functions/scripts/prepare-deploy.mjs`. (A plain
`pnpm --filter @delfrance/functions build` writes `dist/index.js` for local
inspection only — the deploy does not use `dist/`.)

## Why the deploy uploads a generated `.deploy/functions` folder

The deploy `source` is **not** `apps/functions` but a generated `.deploy/functions/`
(at the repo root, gitignored) holding just two files: the esbuild bundle
(`index.js`) and a **minimal `package.json`**. esbuild bundles everything except
`firebase-admin`, `firebase-functions`, `@google-cloud/firestore` and `sharp` (the
only `external`s) — so `@delfrance/data` / `@delfrance/schemas` / `@delfrance/ai`
(with `@google/genai`) are inlined and the cloud needs only those runtime packages.

This indirection is required: Firebase's gen2 buildpack runs `npm install`, and that
cloud `npm` does **not** understand pnpm's `workspace:*` protocol — it even parses
devDependency specs with `--omit=dev`, so the workaround of merely moving deps to
devDependencies does not help. The real `apps/functions/package.json` carries
`workspace:*` specs (`@delfrance/config-tsconfig` / `data` / `schemas`), so uploading
it fails with `Unsupported URL Type "workspace:"` (`EUNSUPPORTEDPROTOCOL`). The
generated `package.json` (`scripts/prepare-deploy.mjs`) carries **only the three real
`dependencies` — no devDependencies, no `workspace:*`, no build script** — so the
cloud install resolves cleanly and runs no build.

⚠️ **The artifact carries a committed lockfile**
(`tools/deploy-env/locks/storage/package-lock.json`), which `prepare-deploy.mjs`
copies in, so the cloud `npm ci` installs that exact tree instead of resolving one
at deploy time. After any change to `dependencies` in `apps/functions/package.json`,
run `pnpm functions:lock` and commit the refreshed lockfile: `prepare-deploy.mjs`
refuses to build the artifact when the two disagree. See
`tools/deploy-env/CI-DEPLOY.md` → "Locked dependencies".

`firebase-admin` and `firebase-functions` stay pinned **exact** in
`apps/functions/package.json` (not `^` ranges). The lockfile is generated from those
specs, so a range would let a refresh move an SDK to a version no CI lane ever
tested — `firebase-functions@7.3.2` moved `express` 4→5 in a _patch_ release, which
reached production that way when the artifact had no lockfile. Bump them together
with `pnpm-workspace.yaml`'s catalog and the other eight artifact manifests;
`packages/config-eslint/rules/runtime-deps-pinned.test.js` fails on any drift.

`prepare-deploy.mjs` also junctions the workspace's `node_modules` into
`.deploy/functions/`, because firebase-tools' **local** trigger analysis locates and
spawns the Functions SDK by looking for `<source>/node_modules/.bin/firebase-functions`
and does not walk up to parent `node_modules`. The artifact is placed at
`.deploy/functions` — the **same directory depth** as `apps/functions` — on purpose:
pnpm's symlinks inside `node_modules` are _relative_, so they only resolve through the
junction when referenced from a path at that same depth (`apps/functions/.deploy`
would be one level too deep and the links would overshoot). The
`ignore: ["node_modules"]` entry keeps that junction out of the upload — it is only
there so the local analysis step can run.

## Verify (on staging, after the deploy)

1. Upload one product photo in the produto editor (`/produtos/<id>/editar`,
   Imagens/Fotos tab).
2. In Storage, confirm the **200px / 400px / jpeg** derivatives appear under the
   product's path. Then upload a PNG with a transparent area: its three derivatives
   are white there, and each derivative doc has `larguraPx`/`alturaPx` matching its
   image. Derivatives rendered before the deploy have neither field, and keep black
   where a non-JPEG original was transparent.
3. Confirm the derivative `Arquivo` docs exist — the `arquivo200pxOuterRef`
   (and 400px/jpeg) refs built by `buildFotoRefs` resolve to real docs.
4. The thumbnail **auto-upgrades** to the 200px derivative (no code change — PR #103
   already prefers the derivative when it exists).
5. **Legacy wire shape:** confirm the derivative refs the resize wrote match the
   shape the legacy reader expects (`buildFotoRefs`), so a migrated produto and a
   newly-uploaded one are indistinguishable on read. ⚠️ This used to say "open the
   same product in the Flutter app" — you cannot: the two apps are on different
   projects and there is no dual run (root `CLAUDE.md` rule 8).

Once step 5 passes, close **#137**. The same lane will later ship the deletion-
lifecycle functions (#136 / #95) — see ADR 0010, the produto deletion lifecycle
ADR added in PR #170 (`apps/docs/src/content/docs/adr/0010-produto-deletion-lifecycle.md`;
it lands with that PR, so the path resolves once both merge to main).

## ⚠️ First deploy of a newly retried trigger — by hand

firebase-tools asks for confirmation the first time a live function gains
`retry: true`, and a non-interactive deploy without `--force` aborts. So the CI
production deploy **fails for this whole codebase** until the function is retried in
the project. Deploy that one function by hand, from the commit to be released,
**BEFORE the push to `production`**, with no CI deploy running:

```bash
firebase deploy --only functions:storage:onProdutoChanged \
  --config firebase.functions.deploy.json --project <project-id>
```

Answer `y` to "will newly be retried in case of failure". Do **not** pass `--force`:
it also skips every other confirmation. Check it with `gcloud functions describe
onProdutoChanged --region <FUNCTIONS_REGION> --project <project-id>
--format="value(eventTrigger.retryPolicy,serviceConfig.availableMemory)"`: expect
`RETRY_POLICY_RETRY` and `512Mi`. The push then deploys normally.

Rolling back: revert the commit and push. Turning retry off needs no confirmation.

## `onProdutoPrecoCustoChanged` (price/custo history + child propagation)

Ships in this same `functions:storage` codebase — no config change, no new
deploy command; it goes out with the next `firebase deploy --only
functions:storage` run above. It moves `historicoDePrecos`/`historicoDeCusto`
recording and parent→children `precos` propagation server-side (previously the
Next produto editor's `onAfterSave`).

**Deploy this trigger BEFORE OR WITH the web release that removes the
client-side history/propagation writes** — until it's live, an edit made while
only the OLD client code runs would record no history and propagate nothing.
Deploying the trigger first is safe on its own (both the old client writes and
the new trigger writes for a while, which is the accepted overlap — see the
schema/trigger PR notes), so when in doubt deploy the function first and ship
the client change after.

## ⚠️ One-time IAM - two Cloud Tasks targets live here

This codebase hosts **two** `onTaskDispatched` functions, all enqueued via
`firebase-admin`'s `taskQueue()`:

| Function (= queue)        | Cloud Run service         | Source                                 | Enqueued by                                                                             |
| ------------------------- | ------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| `processarBalanco`        | `processarbalanco`        | `src/estoques/aplicarBalanco.ts`       | apps/web's balanço flow (the `finalizarBalanco` callable) + itself                      |
| `processarOperacaoAcesso` | `processaroperacaoacesso` | `src/access/processAccessOperation.ts` | the `onAccessOperationCreated` trigger, the `recoverAccessOperations` schedule + itself |

Each needs **three** grants, and this file documented none of them until the
first Mercado Livre live run hit the third. Run the block below **once per
function** — substitute the function's Cloud Run SERVICE name in step 3.

⚠️ **A queue name and its Cloud Run service name differ in CASE.** Cloud Tasks
keeps the function's name (`processarBalanco`). The gen2 function's Cloud Run
service is that name LOWERCASED (`processarbalanco`): Google's
[Cloud Run functions deploy guide](https://docs.cloud.google.com/functions/docs/deploy)
documents that the service name turns uppercase letters into lowercase (and `_`
into `-`). A `gcloud tasks queues …` command takes the queue name, and a
`gcloud run services …` command takes the service name; a camelCase name there
names no service. firebase-tools does not derive a gen2 function's service
name: it reads it from the Cloud Functions API (`serviceConfig.service`). This
file has never recorded the names a deploy produced, so confirm them on the next
deploy before running step 3 or the verification below:

```bash
gcloud run services list --region=<region> --project=<project-id>
```

```bash
PROJECT=<project-id>
CALLER_SA=<the runtime SA that enqueues>
FN_RUNTIME_SA=<functions runtime SA>   # default: <projnum>-compute@developer.gserviceaccount.com

# 1+2 - permission to CREATE the task, and to act as the function's identity.
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:$CALLER_SA" --role="roles/cloudtasks.enqueuer"
gcloud iam service-accounts add-iam-policy-binding "$FN_RUNTIME_SA" --project="$PROJECT" \
  --member="serviceAccount:$CALLER_SA" --role="roles/iam.serviceAccountUser"

# 3 - permission to DISPATCH. Cloud Tasks presents an OIDC token whose principal
# is the caller's own identity, and a gen2 function is a Cloud Run service, so it
# needs run.invoker ON THE SERVICE. Skip this and the task is created and
# delivered and 403s `run.routes.invoke` - with the enqueue reported as a
# success, so nothing anywhere records the failure except the function's own log.
#
# ⚠ SINCE #1133 THE DEPLOY DOES THIS FOR YOU when TASKS_INVOKER_SA is set (see
# below). Run it by hand only for a deploy without that variable. It takes the
# SERVICE name, the function name lowercased (above).
gcloud run services add-iam-policy-binding processarbalanco --region=<region> \
  --project="$PROJECT" \
  --member="serviceAccount:$CALLER_SA" --role="roles/run.invoker"
```

### The deploy aborts if `TASKS_INVOKER_SA` is missing (#1133)

`predeploy` runs `node tools/deploy-env/preflight.mjs storage` **before** the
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
node tools/deploy-env/preflight.mjs storage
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
firebase deploy --only functions:storage \
  --config firebase.functions.deploy.json \
  --project <project-id>
```

⚠️ **Name every enqueuer, comma-separated** — drop the duplicate when the two are
the same identity. A deploy **replaces** the members of both bindings, so an
identity left out **loses** the role.

Both **re-enqueue themselves** — `processarBalanco` at the time-budget
boundary, `processarOperacaoAcesso` for every slice — as the functions runtime
SA, so `$FN_RUNTIME_SA` belongs in the list alongside `$CALLER_SA`.
`processarOperacaoAcesso` is enqueued only by functions in this codebase (a
trigger and a schedule) running as that same identity, so for it the two are one
and the same.

⚠️ **Unset ⇒ the option is omitted entirely.** The build prints a warning and the
manual `gcloud run services add-iam-policy-binding` above stays required. It
never guesses a value: a wrong one would lock out the legitimate caller, and a
permissive one would be far worse. Failing toward the documented status quo is
the intended behaviour.

⚠️ A redeploy with **no** `invoker` declared does not clear an existing binding —
firebase-tools skips `setInvokerUpdate` when the option is absent — but a service
**create**, i.e. a new or renamed task function, leaves no binding at all. That
silent case is what this variable exists for.

Verify it took, with nobody having run gcloud — **once per function**, by its
service name (the IAM section above):
`gcloud run services get-iam-policy processarbalanco --region=<region> --project=<project-id>`
and
`gcloud run services get-iam-policy processaroperacaoacesso --region=<region> --project=<project-id>`.

## Known gotchas

Watch for: `sharp` native-binary platform resolution in the Cloud Build image;
the gen2 (Eventarc) trigger requiring the Eventarc / Pub/Sub APIs enabled and the
runtime service account having the right roles (a `storage.buckets.get` 403 right
after those APIs are first enabled is usually IAM-propagation lag — re-run); and
the region, which **must match the Storage bucket's region**, because a mismatch
deploys cleanly and then silently never fires. Surface any of these back as a
follow-up rather than forcing the deploy.

Both halves of the region check are one command each:

```bash
gcloud storage buckets list --project <project-id> --format="table(name,location)"
```

`firebase functions:list` prints the function's region beside it; the two must
agree. (On 2026-08-27 both were `us-east1` — see the note at the top about not
trusting a dated observation.)

⚠️ A redeploy is **not** a no-op re-push: it ships every change merged since the
last one, and creates any export the listing does not already show. Diff
`src/index.ts` against `firebase functions:list` before running it, and check
whether the new arrivals need infrastructure first — a query a new export runs
wants its index in `firestore.indexes.json` deployed ahead of it, since this
Enterprise edition creates none automatically and an unindexed query full-scans
while billing data scanned instead of failing. The inverse — an export the
listing shows and `src/index.ts` no longer has — is a deletion, and the next
section is how it ships.

## Removed functions

A function deleted from `src/index.ts` is still live in the project until a
deploy deletes it, and **the CI production deploy never passes `--force`**, so it
refuses to delete anything: the storage leg fails (after ~7 minutes) and nothing
in this codebase ships. Delete the function by hand **BEFORE the push to
`production`** that carries its removal. Staging hand deploys of this lane pass
`--force` and delete it themselves.

- **`recalcularDimensoesKit`** (#2358). The queue worker that recomputed a kit's
  stored weight and box when a component changed. The code that removes it also
  makes every send/quote path compute those values on demand from the components
  (#2358 PR A), so the rollup and its `KIT_ROLLUP_TASKS_*` env are gone; stored
  values on existing kits were left as they are.

  ⚠️ **Ordering prerequisite — the readers must be live before the rollup stops.**
  "Nothing reads a kit's stored weight and box" is true of the CODE, and only
  becomes true IN PRODUCTION once every surface that sends or quotes runs the
  on-demand readers. Those are not all in this codebase: they live in `apps/web`
  (the pedido Frete tab's weight and default volume, the ML editor, PesoField),
  in the `mercado-livre`, `shopee` and `loja-integrada` publish paths, and in
  the nested `loja-integrada` functions codebase. CI deploys only the functions
  codebases; **the four App Hosting backends `web`, `mercado-livre`, `shopee`
  and `loja-integrada` roll out by hand**. If the rollup stops while any of
  them still runs older code, a component edit leaves its kits' stored values
  stale, and that backend keeps quoting and publishing the stale weight, with
  nothing left that would ever recompute it. So, in this order:

  1. Push the on-demand readers (PR A) to `production` **on their own** and let
     CI deploy the functions codebases.
  2. Roll out `web`, `mercado-livre`, `shopee` and `loja-integrada` from that
     commit, and check each backend's **live** revision is that commit or later,
     not merely that the rollout was started.
  3. Only then run the delete below, and push the removal (PR B).

  If both must ship in ONE push, the delete has to wait for the rollouts
  instead: push without running the delete, so the storage leg fails and the old
  `onProdutoChanged` keeps feeding the still-live rollup; roll out the four
  backends from that commit; then run the delete and "Re-run failed jobs". That
  failure opens a `functions-deploy-red` issue and holds back everything else in
  this codebase until the re-run, so prefer the two pushes.

  ```bash
  firebase functions:delete recalcularDimensoesKit \
    --region <FUNCTIONS_REGION> --project <project-id> --force
  ```

  This deletes the Cloud Run service and disables its queue. Until the push that
  removes the enqueue lands, the old `onProdutoChanged` only logs a swallowed
  enqueue error on a component edit. Verify with `firebase functions:list` (the
  function is gone) and that the enqueue error stops appearing once the push has
  deployed. If production was pushed first, first make sure step 2 above holds
  (every backend's live revision carries the readers), then run the delete and
  "Re-run failed jobs". To roll back, revert the removal and redeploy; the stored
  values it would recompute were never cleared, though a component edited while
  it was gone left its kits' stored values stale until the restored rollup next
  runs for that component.

  Optional, later: delete the queue — irreversible, and the name stays reserved
  for days — and drop `KIT_ROLLUP_TASKS_*` from the `FUNCTIONS_ENV_STORAGE`
  secret, which redeploys every storage function once.

  ```bash
  gcloud tasks queues delete recalcularDimensoesKit \
    --location <FUNCTIONS_REGION> --project <project-id>
  ```

- **`onProdutoMediaChanged`** (2026-12). The trigger that marked a product's
  removed photos, videos and attachments for deletion. `onProdutoChanged` now runs
  the same step (`reconcileProdutoMediaMarks`), so a product save starts one
  function less. On 2026-12-29 a bulk price recalculation started the old
  function 102,216 times, and none of those runs had anything to do.

  ⚠️ **Ordering prerequisite: the step inside `onProdutoChanged` must be live
  first.** It shipped in its own change, before this removal. Check it in
  production before the delete: remove one photo from a test product and save.
  Its `arquivos` document gets `markedForDeletionAt`, and the
  `onProdutoChanged` log (not the old function's) shows a `reconcileMediaMarks:`
  line ending in `(removed 1, added 0)`. Its count may be `0 marked`: both
  functions are live here, and the old one may have marked first. Add the photo
  back and save: the mark clears, and the log shows `(removed 0, added 1)`.

  In this order:

  1. Merge the removal. **Do not push it to `production` yet.**
  2. Delete the old function, with no CI deploy of this codebase running:

     ```bash
     firebase functions:delete onProdutoMediaChanged \
       --region <FUNCTIONS_REGION> --project <project-id> --force
     ```

     `<FUNCTIONS_REGION>` is the region `firebase functions:list` shows for it.

  3. Check it is gone. This prints no rows:

     ```bash
     gcloud functions list --project <project-id> \
       --filter="name~onProdutoMediaChanged"
     ```

  4. Push to `production`. The deploy of this codebase passes.

  If a step is skipped:

  | Mistake                                                             | What happens                                                                                                                                                   | Fix                                                                   |
  | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
  | Push without the delete                                             | The deploy of this codebase fails and nothing in it ships; a `functions-deploy-red` issue opens. Photo marking keeps working, because both functions are live. | Run the delete, then "Re-run failed jobs" on that run, or push again. |
  | Delete before the step in `onProdutoChanged` is live                | Nothing marks removed photos until that deploy. No file is lost: the 48-hour unreferenced sweep collects them later.                                           | Deploy the commit that carries the step.                              |
  | Delete, then a deploy from a commit that still exports the function | The deploy creates it again.                                                                                                                                   | Delete again, right before the push of the removal.                   |
  | The push also carries an urgent change to this codebase             | That change does not ship either until the delete is done.                                                                                                     | Keep the removal in a push of its own.                                |

  Staging hand deploys pass `--force` and delete it themselves. To roll back,
  revert the removal and push: the deploy creates the function again, and both
  run and agree (the second one finds the mark already there and writes nothing).
