---
title: 0013 — Firebase project migration (legacy prod → a new Enterprise project)
description: How the production data leaves the legacy Flutter project for a new Firestore Enterprise project with its own billing — the phase order, the still-open region decision, why the freeze can be short, what an export silently leaves behind, and what this licenses during development.
---

> **Historical decision.** Next ERP is now in production. The migration below
> is complete. Follow current repository guidance in `CLAUDE.md` rule 8 for
> production changes. Do not replay the cutover.

## Context

This repo runs against the **staging** Firebase project. The business data does
not live there. It lives in the **legacy Flutter production project**, on
Firestore **Standard** edition, where the Flutter app is its **sole** live writer.
⚠️ That is a fact about *that* project only. The two apps never share a document,
there is no dual run, and the cutover turns the legacy app off rather than running
the two side by side — root `CLAUDE.md` rule 8. (ADR 0011 originally read this as
a concurrent writer on *our* documents; see its Correction.)

That data has to move exactly once, and the destination cannot be the project it
is already in. A database's **edition is fixed at creation** — there is no
in-place Standard → Enterprise conversion — and this codebase is built on
Enterprise semantics: the Pipelines API, `FieldValue.maximum`/`minimum`, zero
auto-created indexes, billing by data scanned. A separate project also buys the
thing that motivated the move in the first place: **its own billing account**, so
the ERP's real running cost is a number someone can read rather than a share of a
line item.

So the shape is fixed: a **new project**, Firestore **Enterprise**, dedicated
billing, and a one-time cutover. Staging is not a source and not a destination —
it is unchanged and stays the CI/e2e target.

| Project | Firestore | Role |
|---|---|---|
| `legacy-prod` | Standard, Flutter live writer | source; frozen, then retired |
| `staging` | Enterprise | untouched — CI/e2e target |
| **new prod** | **Enterprise**, own billing account | destination |

What makes this hard is not the data. Google's managed export/import moves
documents reliably. What is hard is everything an export **does not** carry, and
the order the rest has to happen in: indexes, TTL policies, PITR and backup
schedules do not travel; Cloud Tasks queues are created by a functions deploy;
`NEXT_PUBLIC_*` values are inlined at build time, so nine App Hosting backends
need rebuilding rather than reconfiguring; and four providers hold webhook URLs
that carry the project id.

## Decision

Managed **export/import** for Firestore, **Storage Transfer Service** for the
bucket, **`auth:export`/`auth:import`** for users, and a short freeze made short
by a PITR snapshot. Four operational phases (plus the pre-window Phase 0). **Agents never run any of this** — it is a
coordinated human operation, and every step below is a step a person takes.

### Phase 0 — before the window, no downtime

Do this weeks early. Nothing here is reversible in a hurry, and one item
(the dress rehearsal) is what turns the freeze length from a guess into a number.

1. **Create the project**, attach the dedicated billing account, and set budget
   and alert thresholds on day one. Cost visibility is the point of the exercise;
   wiring it after the first invoice is wiring it too late.
2. **Create the database**:
   `gcloud firestore databases create --database=default --edition=enterprise --location=<region> --enable-firestore-data-access --enable-realtime-updates --no-enable-mongodb-compatible-data-access`.
   ⚠️ *Corrected 2026-11-26* — the three data-access flags were missing, and
   without them the database is unusable from the Firebase SDKs. See the
   Amendment, correction 7.
   The id is literally `default`, not `(default)` — see the root `CLAUDE.md`
   Critical rule 1, and everything that passes it explicitly to `getFirestore()`.
   ⚠️ **`<region>` is a placeholder, not shorthand for a value already agreed.
   The region has NOT been decided** — the shortlist, the trade-off and the check
   to run first are *The region is not yet decided* below, and issue #1115 is
   where the choice gets made and recorded. Do not run this command before that
   issue carries an answer: the location is effectively permanent.
   The **Storage bucket must be created in that same region** or the gen2 Eventarc
   storage triggers break *silently*, with no error surfaced anywhere
   (`apps/functions/src/options.ts`).
3. **Deploy `firestore.indexes.json` before any data lands.** Enterprise
   auto-creates zero indexes and an unindexed query does not fail — it full-scans
   and bills data scanned, so the mistake surfaces on the invoice. The **TTL
   policies ride this same deploy**: they are `fieldOverrides` entries (`"ttl":
   true`) in `firestore.indexes.json`, verified on the Enterprise staging database
   in PR #1639, with `TTL_POLICIES` in `@delfrance/schemas` as the registry. Set
   **PITR and backup schedules** here too: an export carries none of them.
4. **Deploy `firestore.rules`** — the production ruleset. Never
   `firestore.e2e.rules`, which opens every `e2e_`-prefixed collection.
5. **Enable PITR on `legacy-prod`.** This is what makes a consistent
   `--snapshot-time` export possible, and it is the single reason the freeze can
   be measured in minutes rather than in "however long the export takes".
6. **Recreate Secret Manager entries, service accounts and IAM.** Cloud Tasks
   queues are not created by hand — the `onTaskDispatched` deploy provisions them.
7. **Put a custom domain in front of every webhook receiver.** This is the
   highest-leverage item on the list. App Hosting URLs carry the project id, so
   without a domain in front, Mercado Livre, Mercado Pago, Meta/WhatsApp and
   Melhor Envio each need a URL re-registration *inside* the window — four
   external consoles, on the clock, with provider-side propagation delays nobody
   controls. With it, the cutover is a DNS repoint and the next migration is free.
8. **Ship the drain valve** — a mode that forces every receiver to *park* 100% of
   inbound notifications instead of processing them. Build it on
   `defineNotificationPipeline` (`packages/data/src/admin/notifications/`) by
   forcing the disposition to `park`, so the existing `reprocessNotifications`
   sweep — durable cursor, per-doc isolation, in-run dedup, delete-on-resolve,
   park-at-cap — *is* the replay engine. Do not hand-roll a parking lot.
   ⚠️ **Melhor Envio is the outlier.**
   `apps/melhor-envio/app/api/webhooks/melhor-envio/route.ts` updates the pedido
   directly: no `notificacoes*` collection, no queue, no sweep. A label-status
   webhook lost during the window is simply gone. Onboarding it onto the pipeline
   is a prerequisite, not a nice-to-have.
9. **Dress rehearsal into a throwaway project.** The measured export → import
   wall clock *is* the downtime budget.

### ⚠️ The region is not yet decided

This is an **open decision**, tracked in issue #1115, and it blocks Phase 0 step 2.
Nothing below is a choice already made — it is the groundwork so the choice can be
made quickly and once. The location of a Firestore database cannot be changed after
creation, and an App Hosting backend's region is fixed when the backend is created,
so this is one of the few items in this ADR with no second attempt. (The backend's
Node runtime is also chosen at creation, but that one can be changed later; see
Phase 3 step 2.)

⚠️ **Nothing in the codebase may pre-empt it.** No `build.mjs` default, `.env*`
example, `apphosting.yaml` or workflow moves to a candidate region before #1115 is
answered. The current `us-east1` / `us-east5` split is the #1108 workaround and is
load-bearing for the live project — reverting it early breaks a working deploy to
settle a question that is not settled.

#### Run this first

The repo carries no `.firebaserc` and no Terraform, so it cannot answer where the
*current* project actually lives. A human runs:

```bash
gcloud firestore databases list --project <current-project-id>
gcloud storage buckets describe gs://<bucket> --format='value(location)'
firebase apphosting:backends:list --project <current-project-id>
```

⚠️ This also bounds what can be fixed *before* the window. If the current project's
Firestore sits in `us-east1` or `southamerica-east1` — neither of which has App
Hosting — then no arrangement of backends can be co-located with it, and its
inter-region data-transfer charge is **structural**. Only the new project can end it.

#### The shortlist, and why it is only two

Verified against Google's own location tables (August 2026). The binding constraint
is **Firebase App Hosting, which exists in six regions worldwide** — `us-central1`,
`us-east4`, `us-east5`, `asia-east1`, `asia-southeast1`, `europe-west4` — and nine
backends need it. It also caps a project at **10 backends per region**, a quota that
cannot be raised (`NOT_SUPPORTED`, measured 2026-12-01, #2264): retiring
`apps/integrations` and folding `apps/legal` into `apps/web` brought the count from
eleven to nine, so every backend fits in a single region — `us-central1` under the
direction below — with one to spare.

The full service matrix across the realistic candidates. Every row here is an
**availability** fact checked against Google's location tables — these are what decide
the shortlist, and they are not estimates:

| | `us-central1` Iowa | `us-east1` S. Carolina | `us-east4` N. Virginia | `us-east5` Columbus | `southamerica-east1` São Paulo |
|---|---|---|---|---|---|
| **App Hosting** — 9 backends | ✅ | ❌ | ✅ | ✅ | ❌ |
| **Cloud Tasks** — 10 queues | ✅ | ✅ | ✅ | ❌ | ✅ |
| **Cloud Scheduler** — 12 jobs | ✅ | ✅ | ✅ | ❌ | ✅ |
| **Firestore Enterprise + Pipelines** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Cloud Functions gen2** | ✅ Tier 1 | ✅ Tier 1 | ✅ Tier 1 | ⚠️ not listed Tier 1; deploys in practice | ✅ |
| **Eventarc · Cloud Storage · Secret Manager** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Viable for this project** | ✅ **yes** | ❌ | ✅ **yes** | ❌ | ❌ |

Two of the five survive, and both failures are single-service gaps rather than anything
about the regions themselves.

`us-east5` is not a hypothetical: it is what failed **11 of 15** Mercado Livre
functions on 2026-08-19 — the 5 `onTaskDispatched` plus the 6 `onSchedule`, while the
4 Firestore triggers deployed cleanly, and that asymmetry was the diagnosis. The repo
provisions **10 Cloud Tasks queues and 12 Cloud Scheduler jobs** in total.

⚠️ **`us-east1` is the expensive exclusion, and it is worth understanding why.** It
has Cloud Tasks, Cloud Scheduler, Firestore Enterprise and Tier-1 Functions; it sits on
the US East Coast, so its latency to Brazil is comparable to `us-east4`'s; and it is
one of the three **baseline-priced** US regions (with `us-central1` and `us-west1` — the
trio Google's Always Free quotas apply to), so it does **not** carry `us-east4`'s ~15%
premium. On every axis that matters it is `us-east4`'s equal or better — it is simply
not an App Hosting region, and nine backends need one. That is also where most of the
functions already run today, which is why the current layout looks so nearly right.
**If App Hosting ever reaches `us-east1`, this decision should be reopened.**

Both survivors cover everything this project uses: Firestore Enterprise **with the
Pipelines API**, the 128 declared composite indexes, App Hosting, Cloud Functions gen2
(both are Tier 1), Cloud Tasks, Cloud Scheduler, Eventarc + Pub/Sub, Cloud Storage,
Secret Manager, Artifact Registry and Cloud Build — and BigQuery, which nothing uses
today but which would have to be co-located if a Firestore→BigQuery stream is ever
added.

**Vertex AI is not a constraint in either direction.** `DEFAULT_AI_LOCATION` is
`'global'` (`packages/ai/src/admin/provider.ts`) because the shipped Gemini 3.x models
are served only at global/multi-region and **404 on any regional endpoint**,
`us-central1` included — a property of that model family, not of a region. So the
project region can neither remove AI capability nor add any, and AI traffic is billed
by tokens rather than by inter-region egress. The one thing `global` does not offer is
tuning, batch prediction and context caching; should those ever be wanted, `us-east4`
is a supported regional Vertex AI location (Vector Search yes, RAG Engine subject to
allowlisting).

#### The tie-break

Both pass every gate, so the decision is cost against latency:

| | `us-east4` — N. Virginia | `us-central1` — Iowa |
|---|---|---|
| Latency from São Paulo | **~115–130 ms** — the best any App Hosting region offers | ~150–165 ms |
| Cloud Functions / Cloud Run | Tier 1 — **identical price** | Tier 1 |
| Firestore Enterprise write units | `$0.30` / M (list) — **≈ +15%** | **`$0.26` / M — the base rate every published figure quotes** |
| Firestore Enterprise read units | scales with the same multiplier | `$0.05` / M |
| Cloud Storage Standard | `≈ $0.023` / GB-month — **≈ +15%** | `$0.020` / GB-month |
| `getFunctions().taskQueue()` fallback | fallback stays `us-central1`, so the #1108 **silent task drop** stays possible | fallback **is** the real region, so that failure mode becomes a no-op |
| New Firebase / Firestore features | usually later | usually first |

⚠️ **Confirm the rates in the console's pricing calculator before committing.** The
figures above come from published pricing summaries, not from a rate card read at
decision time, and the choice is permanent.

Two things the table is saying that are easy to miss. **Compute is a tie** — both are
Cloud Run Tier 1 and price identically, so the whole delta lands on Firestore and
Cloud Storage. And on Enterprise the billing unit is **data scanned**, which is this
project's dominant cost line, so a ~15% regional multiplier applies to the largest
number on the invoice, permanently.

The `us-central1` row deserves its weight too: when an enqueuer's region is missing or
mismatched the Admin SDK resolves `us-central1`, the queue does not exist there, and
the task is **silently dropped while the route still returns 200**
(`tools/deploy-env/preflight.mjs`, #1108). Choosing `us-central1` turns that trap into
a harmless default; choosing `us-east4` leaves it live and keeps the preflight
cross-check load-bearing.

So the trade is explicit: **`us-central1` is the cheaper region and the safer one;
`us-east4` buys ~30 ms per round trip for Brazilian operators and pays ~15% on
Firestore and Storage for it.** Neither is wrong — but "cheapest" and "lowest latency"
are not the same answer here, and the decision should not be recorded as though they
were.

⚠️ **Keep the magnitudes straight.** Consolidating into *one* region — whichever one —
is the change that removes the inter-region data-transfer charge entirely, because
same-region traffic between Google Cloud services is free. The `us-central1` vs
`us-east4` delta is a second-order ~15% on a subset of lines. Do not let the tie-break
delay the consolidation.

**Direction as of 2026-08-21: `us-central1`, to be tested.** The cheaper region and
the safer one; the ~30 ms is the price paid, and it is paid on a client-first app whose
steady state is served from Firestore's local cache. Still not the final word — record
the outcome in #1115 before running Phase 0 step 2.

⚠️ **This is a direction, not a deployed fact**, and the codebase should not record it
as one. The region belongs in the environment, with the code **throwing** when it is
unset — so revisiting the choice costs an env change rather than a sweep through the 23
source files that currently carry a hardcoded fallback. Making that true is the
follow-up work; until it lands, a literal in `build.mjs` is what actually decides the
region at deploy time.

### Phase 1 — the freeze

1. Announce, then put the Flutter app read-only (or stop operators).
2. **Flip the drain valve.** Parked payloads are written **into the new project**,
   under a collection that does not exist in the source export. That is safe by
   construction: a Firestore import only writes documents present in the export
   and never deletes, so a fresh collection name cannot be clobbered by step 4.
3. **Export at a PITR timestamp** at or after the freeze:

   ```
   gcloud firestore export gs://<bucket> \
     --project=<legacy> --database=default --snapshot-time=<T0>
   ```

   ⚠️ A plain export is **not** a point-in-time snapshot — it may include writes
   made while it runs. `--snapshot-time` is what makes the result consistent, and
   therefore what lets the freeze end before the export does.
4. Grant the **new** project's Firestore service agent
   (`service-<NEW_PROJECT_NUMBER>@gcp-sa-firestore.iam.gserviceaccount.com`) read
   access on the export bucket. Cross-project export/import is supported; it is
   this grant that makes it work.

### Phase 2 — the move

1. **Firestore import**:

   ```
   gcloud firestore import gs://<bucket>/<prefix>/ \
     --project=<new> --database=default
   ```

   ⚠️ **An import fires no Cloud Functions triggers.** (Snapshot listeners *do*
   see the writes.) That is mostly a relief — no trigger storm, no double-charged
   side effects, no `onPedidoChanged` re-deriving history for every pedido
   at once. But it cuts the other way too: **nothing is recomputed on arrival**,
   so any state a trigger would normally derive has to already be in the export.
   Cost: one read per document exported, one write per document imported.
2. **Storage → Storage Transfer Service**, bucket to bucket. Run a seed transfer
   days early and a second pass inside the window; STS transfers are incremental
   by default, so the second pass moves only the delta. Preserve custom metadata
   so `firebaseStorageDownloadTokens` survives.
3. **Auth** → `firebase auth:export` from legacy, then `firebase auth:import`
   into the new project **with the legacy project's password hash parameters**
   (`--hash-algo=SCRYPT --hash-key --salt-separator --rounds --mem-cost`, read
   from the legacy console's *Password Hash Parameters*). Firebase generates
   these per project, so without them every existing password stops working.
   UIDs are preserved, which is not optional — Firestore documents and the
   permission claims both key off them. Re-mint custom claims afterwards.
4. **Rewrite the stored download URLs.** It runs after step 2's final transfer
   pass, and **before** `storage.rules` is published:
   `migrate:arquivo-url-bucket --bucket <project>.firebasestorage.app`
   (runbook `tools/migrations/arquivo-url-bucket.README.md`).
   - **What it rewrites.** Each `arquivos.url` becomes
     `firebaseDownloadUrl(bucket, object, token)`, the shape every upload in this
     app stores.
   - **The legacy URL needs more than a bucket swap.** It never carried a token:
     the Flutter upload helper dropped `&token=`, and legacy rendered through
     `getDownloadURL()` instead. So the token comes from the object's
     `firebaseStorageDownloadTokens` metadata. About 22% of the objects have none
     (the server-written `resize*px` derivatives), and the script mints one for each.
   - **Measured on the 2026-11 rehearsal copy,** no other persisted field holds a
     Storage URL. `mensagem.anexo_url` and both `urlAvatar` fields were empty, and
     the `referral.*_url` fields are Meta ad URLs.
   ⚠️ The new project's default bucket is `<project>.firebasestorage.app`, **not**
   `<project>.appspot.com` — so the `.appspot.com` fallback still sitting at the
   BOTTOM of `resolveStorageBucketName()` names a bucket that does not exist here.
   The two halves are no longer symmetric:
   - **Server side, handled.** `resolveStorageBucketName()` now reads
     `FIREBASE_CONFIG.storageBucket` above that fallback, and App Hosting /
     Cloud Functions inject `FIREBASE_CONFIG` with the correct bucket. So
     `FIREBASE_STORAGE_BUCKET` does **not** need setting on the new project; it
     stays an override. (`apps/functions` never needed it — its bare
     `initializeApp()` makes firebase-admin load the same blob itself.)
   - **Client side, still manual and permanently so.**
     `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` **must** be set explicitly: it is
     inlined into the browser bundle by `next build`, and there is no
     `FIREBASE_CONFIG` in a browser. Same for every other `NEXT_PUBLIC_FIREBASE_*`.

### Phase 3 — cut the traffic over

The order is load-bearing.

1. **Functions first**, all eight codebases. That deploy is what provisions the
   Cloud Tasks queues. Point a receiver at the new project before its queue
   exists and every enqueue fails into the persist-for-the-sweep fallback — the
   `*_TASKS_DISABLED=1` valves exist for exactly this gap. The `storage` codebase
   also serves the access-administration callables (#2264) that the rebuilt
   `apps/web` calls: its `ALLOWED_ADMIN_ORIGINS` must name the new web origin
   (`apps/functions/DEPLOY.md`), or every admin screen fails its CORS preflight —
   and it is read at load, so a correction needs a redeploy. The same list gates
   the product assistant's callables, which also need the Vertex AI API enabled
   and `roles/aiplatform.user` on the new project's Functions runtime service
   account (same file).
2. **Rebuild and deploy all nine App Hosting backends** (one per
   `apps/*/apphosting.yaml`), all in the single region #1115 settles
   (direction: `us-central1`) — the quota is 10 per region, so one is spare.
   `NEXT_PUBLIC_*` values
   are inlined by Next at build time, so this is a rebuild, not an env swap.
   `turbo.json`'s `globalEnv` lists them and should bust the cache; confirm it
   did rather than assuming.
   ⚠️ **Create each backend on `nodejs24`**:
   `firebase apphosting:backends:create … --runtime nodejs24`, or pick Node.js
   24 in the console. Never the versionless `nodejs` ("Not specified"): it
   switches off automatic base image updates and leaves the Node version to
   whatever the buildpack resolves. `apphosting.yaml` has no runtime field, so
   this line is the only place the repo records it, and `.nvmrc`, every
   `setup-node` step and every functions `runtime` say the same major
   (`packages/config-eslint/rules/node-runtime-unified.test.js` checks all of
   them, this line included). Unlike the region, the runtime can be changed
   later in the backend's Settings tab. The functions in step 1 need nothing
   extra: each `firebase.<codebase>.deploy.json` already says `nodejs24`.
   ⚠️ **The web backend also serves the public legal pages** (#2264): set
   `LEGAL_CONTROLLER_NAME` / `LEGAL_CONTROLLER_CNPJ` / `LEGAL_PRIVACY_EMAIL` on it,
   available at build, **before its first build** — the pages are prerendered, so a
   value set later is unseen until the next rollout — then re-point every provider's
   Terms of Use / Privacy Policy URL to the web origin's `/termos-de-uso` and
   `/politica-privacidade`.
3. **Storage CORS.** `cors.json` carries localhost origins only today.
4. **Re-register webhook and OAuth URLs** with each provider — or repoint DNS, if
   Phase 0 step 7 landed.
5. **Rotate** GitHub secrets, `.env.example`, operator `.env.local`.
   ⚠️ Leave the emulator lanes' hardcoded `demo-erp` alone (`e2e-emulator.yml`,
   `ci-storage.yml`) — those are offline by design.

### Phase 4 — drain and verify

1. **Flip the drain valve off** and let `reprocessNotifications` replay the
   backlog.
   ⚠️ Replayed payloads are hours old and re-drive the same handlers as fresh
   events. That is precisely ADR 0011 tier (2): a handler without an event-clock
   watermark will apply stale provider state over fresh state, and the replay is
   the largest burst of stale events this system will ever see. **Audit the
   handlers before flipping, not after.**
2. **Verify**: per-collection document counts legacy versus new, Auth user count,
   the STS job's object and byte report, and at least one pedido spot-checked end
   to end — document, its arquivos, its rendered URLs.
3. **Watch data scanned** for the first days. On Enterprise a missing index does
   not raise; it bills.

### Rollback

`legacy-prod` is never mutated, so rollback is "repoint the apps and re-register
the URLs" — right up until the first operator write lands in the new project.
That write is the point of no return, and it should be named out loud on the day
rather than discovered afterwards.

## Consequences

The window's existence is a **licence**, not only a cost. Because a cutover is
planned, development can settle data-shape changes with **one-time
`tools/migrations` scripts** and skip the gradual machinery — dual-shape reads,
compat branches, lazy backfill-on-read, a derived field kept in sync by a trigger
— that only earns its keep when there is no cutover to rely on. The root
`CLAUDE.md` turns that into a standing rule.

The price is a queue. Every such script is inert until a human runs it, so each
one needs a `needs-migration-window` issue or it is dead code that quietly rots;
and the queue is *ordered* — indexes, then rules, then data, then functions, then
apps.

What gets harder: the freeze is real downtime for a business that takes orders,
and its length is bounded by the export/import wall clock plus the Storage delta,
which is why the dress rehearsal is not optional. Four external provider consoles
sit on the critical path unless the custom domains land first. And the parked-
notification replay concentrates every stale-event hazard in ADR 0011 into a
single burst.

What gets easier, permanently: cost becomes legible, the Enterprise semantics the
code already assumes become true in production, and `guides/coexistence.md` stops
describing an arrangement that no longer exists.

## Alternatives considered

- **Dataflow `firestore-to-firestore` template** (`SOURCE_PROJECT_ID`,
  `DESTINATION_PROJECT_ID`, `READ_TIME`) — Google's other supported
  Standard → Enterprise path, cross-project and cross-region, and the right call
  if partial migration or in-flight transforms were needed. Rejected as the
  default: managed export/import has fewer moving parts, and the one transform we
  need (the URL rewrite) is better as a dry-runnable, unit-tested
  `tools/migrations` pass than as pipeline code. Worth keeping in the back
  pocket. Note it fails after one hour if PITR is off on the source — another
  reason Phase 0 step 5 is not optional.
- **Convert the existing database in place** — impossible. Edition is fixed at
  creation.
- **Dual-write or live replication during the window** — there is no first-party
  Firestore-to-Firestore CDC. A hand-rolled dual-write means two writers racing
  across two projects with no shared transaction, which is more risk than a short
  freeze buys back.
- **Keep the webhooks live and reconcile afterwards** — rejected. Melhor Envio
  has no replay path at all, and the Mercado Livre / Mercado Pago retry windows
  are short enough that "reconcile afterwards" means "reconstruct by polling".

## Status

Accepted. Amended 2026-11-26 — see below.

## Amendment (2026-11-26): seed + one-way mirror, tested first

The original text above stands as the record of what was decided in August. This
section changes the **Phase 1/2 mechanics**, adds a **full test migration**
before the real one, and corrects seven facts. Everything it does not mention —
the custom domains, the drain valve, Auth, the URL rewrite, the Phase 3 order,
the rollback — is unchanged. The region is still open in #1115 (direction
`us-central1`).

### The decision change

The alternative **"Dual-write or live replication during the window"** is
reopened, for a **one-way mirror only: legacy → new**. Dual-write stays rejected.

- **Flutter stays the sole writer** of the real data. The mirror copies what
  Flutter already wrote. It derives nothing, decides nothing and never writes
  back to legacy. So root `CLAUDE.md` rule 8 still holds: there is no dual run,
  and the cutover is still one switch that turns Flutter off.
- **Why:** it takes the export/import out of the freeze. The original freeze was
  bounded by the export → import wall clock. Now the **seed runs days early**, a
  Cloud Functions trigger deployed **into the legacy project**
  (`apps/legacy-mirror`, built in a separate PR) keeps the destination current,
  and the freeze shrinks to **drain the mirror + the final Storage delta + the
  app deploys**.
- **It runs twice.** First a **test migration** into a throwaway project, with
  the **full stack** deployed against the mirrored data. It is deleted afterwards.
  Then the **real migration** into the final project, with the same mechanics
  plus what the test taught. The test replaces Phase 0 step 9's dress rehearsal
  and goes further: it exercises Phases 0–4 end to end, not only the data copy.

The original objection — "no first-party Firestore-to-Firestore CDC" — is still
true. A Firestore trigger is not CDC either: delivery is at-least-once and
unordered. The mechanics below are what make that safe.

### Mirror mechanics

- **Triggers.** `onDocumentWritten` on every path at depths 1–3
  (`{c}/{d}`, `{c}/{d}/{s}/{e}`, `{c}/{d}/{s}/{e}/{t}/{f}`) on the legacy
  database `(default)`. **One destination at a time**: the mirror's target
  project is configuration, and moving from the test run to the real run is a
  redeploy that changes it.
- **The handler never trusts the event payload.** It re-reads the source
  document and applies **what is there now**: a `set` of the current data, or a
  `delete` when the document is absent. A late or duplicate event then carries
  no stale state; it re-applies the latest one.
- **Per-path watermark, ADR 0011 tier 2.** Inside a transaction on the
  destination, the handler reads `_mirrorWatermarks/<encoded path>` and compares
  the stored clock with the incoming one. The clock is the source document's
  **`updateTime`**, or the re-read's **`readTime`** when the document is absent.
  It **applies if incoming `>=` stored**, and the write that wins always advances
  the watermark. `>=` and not `>` because a retry of the same event must still be
  able to apply: the re-read makes the retry idempotent.
- **A path deny-list.** Paths the destination must not receive are skipped (see
  *The test migration* below). Empty for the real run unless the test says
  otherwise.
- **The replay script.** The import writes the T0 version of every document over
  whatever is there, including documents the mirror had already brought past T0.
  So a `tools/migrations` script runs **after the import** and re-applies every
  path whose watermark is newer than T0: re-read the source, apply it under the
  same watermark rule. It follows the package contract (`--project` required,
  dry run by default, JSONL log, a pure `transform.ts` with tests) and is
  idempotent by construction. It is built in its own PR.
- `_mirrorWatermarks` is mirror bookkeeping, not business data. It needs no
  schema. The generated rules do not list it, so clients are denied by default,
  and the mirror writes with Admin credentials. It is deleted after the switch.

### Order (both runs)

The mirror must already be running when T0 is taken.

1. Create the destination project and database, with the data-access flags of
   correction 7:

   ```bash
   gcloud firestore databases create --project=<destination> \
     --database=default --edition=enterprise --location=<region> \
     --enable-firestore-data-access --enable-realtime-updates \
     --no-enable-mongodb-compatible-data-access
   gcloud firestore databases describe --project=<destination> --database=default
   ```

   The `describe` output must show Firestore data access **enabled**, realtime
   updates **enabled** and MongoDB-compatible data access **disabled**. Check it
   before anything else lands, because a wrong mode means deleting the database.
   Then **indexes and rules** — the move-data page says to create indexes before
   importing "to avoid having to process each document multiple times".
2. **Deploy the mirror into legacy**, targeting the destination. It starts
   writing at once.
3. **Take T0 after the deploy** and export with `--snapshot-time=T0`. Every write
   after T0 is then caught by the mirror, so nothing falls between the export and
   the mirror.
4. Copy the export to a bucket in the destination's location (correction 3
   below), import it, then run the replay script.
5. Storage seed and the event-driven job (*Storage* below).
6. The freeze (real run) or its simulation (test run): Flutter read-only → the
   mirror drains (the newest watermark stops moving and the trigger backlog is
   empty) → final Storage batch → Phase 3.

### The test migration

A throwaway Enterprise project receives the seed and the mirror exactly as the
real one will. Then **all eight functions codebases and all eleven App Hosting
backends are deployed against it**. Its purpose is to make every step of this
ADR fail once where failing is free, and to turn each freeze step into a measured
number: mirror drain time, final Storage batch, functions deploy, App Hosting
rebuilds. It can also sit in the candidate region, so latency for #1115 is
measured instead of estimated.

Running the full stack on a live copy of production data has hazards the real
run does not have, because there nothing runs before the switch. Each needs a
decision **before** the first deploy into the test project:

1. ⚠️ **The data carries live provider credentials.** Legacy stores OAuth refresh
   tokens in Firestore — see the Flutter token pages under
   `.old/lib/canaisDeVenda/*/pages/` and `.old/lib/pagamento_integracoes/`, and
   the shapes `packages/schemas/src/{integracao,intFrete,credenciaisMetodoPgto}.ts`
   model. A function in the test project that refreshes one **spends the refresh
   token the legacy app is using**: Shopee's refresh token is single-use, so one
   refresh there breaks the production integration. A function that calls a
   provider with them acts on the **real** seller account — stock, prices,
   messages to real customers. So every credential path goes on the mirror's
   deny-list for this run, the seed's copies are deleted right after the import
   and **before any functions deploy**, and the test project gets sandbox or
   homologação credentials of its own. Inventory those collections against the
   legacy data first; the schema files are a starting point, not the list.
2. **No production secrets, no production endpoints.** Secret Manager in the
   test project holds test values only. NF-e stays in homologação. No provider
   webhook or custom domain points at it.
3. **Triggers fire on every mirrored write.** That is part of what the test
   observes: how each trigger behaves on legacy-shaped data. Expect
   trigger-derived fields (the pedido audit trails, for example) to differ from
   legacy, so verification compares source-owned fields only. With hazard 1
   handled, a trigger with a side effect fails closed instead of reaching a
   provider.
4. **Orphan sweeps.** The `storage` codebase's sweeps can delete transferred
   objects whose `arquivos` documents have not arrived yet. Nothing real is lost
   in a throwaway, but the result is falsified. Deploy that codebase, or resume
   its Cloud Scheduler jobs, only after the Storage seed and the replay have both
   converged.
5. **Test writes are not durable.** The watermark compares source clocks only,
   so a document edited in the test project is overwritten by the next change
   Flutter makes to it. Test edits on documents Flutter is not touching, and
   never treat the test database as data.
6. **It is a full copy of production personal data.** Restrict IAM as tightly as
   production, and keep the copy no longer than the test needs.

**Teardown, in order:** retarget or remove the mirror in legacy, delete the STS
jobs and the legacy bucket's Pub/Sub notification, then delete the test project.
Nothing in legacy changes except the mirror deploy itself.

### The real migration

The same order into the final project, with one rule the test run breaks on
purpose:

⚠️ **No functions and no App Hosting in the final project until the switch.**
Every mirrored write is a real write there, so any deployed trigger would fire on
it: `onPedidoChanged` would re-derive history the export already carries, and
every side effect would run once per mirrored change. The orphan sweeps could
delete transferred objects before their `arquivos` documents arrive. So the
Phase 0 items that need a deploy wait for Phase 3. Secrets, IAM and the custom
domains can still go early, but not the deploy that creates the Cloud Tasks
queues. Until the switch the final database is a **read-only replica** that no
app reads or writes.

### Storage

1. **STS batch seed**, legacy bucket → destination bucket, days early. Preserve
   custom metadata, as before.
2. **STS event-driven job** until the switch, fed by a Pub/Sub notification on
   the legacy bucket.
3. ⚠️ Event-driven transfers **do not propagate deletes** — Google's page says
   object deletions "are not detected". So the **final batch** inside the freeze
   runs with `--delete-from=destination-if-unique`, which removes what legacy
   deleted in the meantime.

STS GCS → GCS has **no service fee**. You pay only for the Storage operations and
the inter-region transfer.

### Corrections to the original text

1. **The legacy database id is `(default)`, not `default`.**
   `.old/triggers_eventarc/*.yaml` names `databases/(default)`. The Phase 1
   export command's `--database=default` is wrong for legacy: use
   `--database='(default)'` (or omit the flag). `default` is right only for the
   **new** databases.
2. **The tie-break's "+15% on writes" is out of date.** The Enterprise price table
   read on 2026-11-25 shows `us-east4` read and write units at the **same** price
   as `us-central1`: `$0.05` / M reads, `$0.26` / M writes. Only storage
   (~`$0.264` vs `$0.240` / GiB-month), PITR and backups are ~10% higher in
   `us-east4`. The region choice now weighs latency against ~10% on storage
   lines, not against the operations bill. The other `us-central1` arguments (the
   #1108 task-queue fallback, earlier features) are unchanged.
3. **A cross-region move needs a bucket copy.** Google's move-data page: if the
   source bucket's location differs from the destination's Firestore location,
   "you must move your data files to a Cloud Storage bucket in the same location
   as your destination project". Legacy (`us-east1`) to `us-central1` is
   cross-region, so the export is copied bucket-to-bucket (STS or
   `gcloud storage cp`) before the import. The original Phase 1 step 4 grant
   still applies, but to the bucket the import reads.
4. **TTL, backups and PITR go on the destination after the copy.** Google
   suggests configuring them after the data lands, for import speed. This moves
   them out of Phase 0 step 3. **Indexes and rules still go first.**
   ⚠️ TTL rides the indexes deploy (`fieldOverrides`), so either deploy the TTL
   overrides as a second pass, or accept that the policy is active during the
   import. That is harmless only because legacy documents carry no `expiraEm`
   stamps.
5. **`--snapshot-time` does not shorten the freeze.** It makes the export
   consistent against stray writers during the export. That is all it does. The
   original text said it "lets the freeze end before the export does", and that
   was wrong. Writes after T0 are not in the export, so a freeze ending at T0
   loses them. It was always the import that bounded the freeze. Under this
   amendment the mirror, not the snapshot, is what carries post-T0 writes.
6. **The legacy region is `us-east1`** (Lucas, 2026-11-26). This answers the
   *Run this first* question: legacy has no App Hosting region, so its
   inter-region transfer charge is structural, as the original text predicted.
7. **Phase 0 step 2's create command made an unusable database.** Measured on
   2026-11-26 on the test project: the original command (`--database=default
   --edition=enterprise --location=us-central1`, nothing else) created the
   Enterprise database in **MongoDB-compatible mode**. The Admin SDK then failed
   on its first read with `9 FAILED_PRECONDITION ... 'firestore_data_access_mode'
   is set to 'DATA_ACCESS_MODE_DISABLED'` (reason
   `FIRESTORE_DATA_ACCESS_DISABLED`). `gcloud firestore databases create --help`
   confirms the Enterprise defaults: MongoDB-compatible data access **on**,
   Firestore API data access **off**, realtime updates **off**. The command needs
   all three flags: `--enable-firestore-data-access`,
   `--enable-realtime-updates` (the web app runs on `onSnapshot` listeners) and
   `--no-enable-mongodb-compatible-data-access`. Phase 0 step 2 now carries
   them, and *Order* step 1 adds the `describe` check.
   ⚠️ **Data access modes cannot be changed after creation.** On the final
   project, a wrong mode costs a delete and recreate of the database, plus
   redeploying all 224 composite indexes in `firestore.indexes.json`. The test
   project already paid that once.

### Cost note

Example, per run: 10 GiB / 5M documents in Firestore, 20k writes/day, a 2-week
mirror, 50 GiB in Storage, legacy `us-east1` → destination `us-central1`.

| Line | Rough cost |
|---|---|
| Seed export (one Standard read per document) | ~$1.50 |
| Seed import (~2 write units per ~2 KiB document at `$0.26` / M) | ~$3 |
| Export bucket copy across regions + its short-lived storage | < $0.50 |
| Mirror, 2 weeks: ~280k events × (one Standard re-read + a watermark transaction: ~1 read unit and ~3 write units on Enterprise); invocations inside the free tier | < $1 |
| Replay script (only paths newer than T0) | cents |
| Storage: STS service fee | $0 |
| Storage: 50 GiB inter-region transfer + destination operations | ~$1.50 |
| Destination database and bucket at rest, legacy PITR retention | ~$4–5 |
| **Total per run** | **≈ $15**, rounded up |

So both runs together cost about $30 in data movement. The test run adds the
full stack's running cost for as long as it lives: Cloud Functions, App Hosting,
Cloud Scheduler and the data scanned by triggers firing on mirrored writes. Keep
minimum instances at zero and the test short. That line depends on how long the
test runs, so it is not estimated here. ⚠️ As with the tie-break, **confirm the
rates in the pricing calculator** before each run. Sources: the Firestore
pricing page for both editions (<https://cloud.google.com/firestore/pricing>),
Cloud Storage pricing (<https://cloud.google.com/storage/pricing>) and Storage
Transfer Service pricing (<https://cloud.google.com/storage-transfer/pricing>).

### What changes in the consequences

- The freeze no longer scales with the database size. It scales with the mirror's
  drain time, the Storage delta and the deploys, and the test run measures all
  three before the real window is scheduled.
- New risk: the mirror runs in the legacy project, which this repo never deployed
  to before. It is a deploy into the live source project, twice, and agents never
  run it. Its blast radius is bounded: it only reads legacy and only writes the
  destination.
- New risk, test run only: a full stack on a copy of live data. The six hazards
  above are the price of a rehearsal that covers more than the data copy.
- Rollback is unchanged. Until the first operator write in the final project, the
  final database is disposable: if the mirror misbehaves, stop it and re-seed.
