# Production deploys from CI

Two workflows deploy to production on every push to `production`, once each is
switched on:

- `.github/workflows/deploy-functions-production.yml` deploys the Cloud Functions
  codebases (most of this page);
- `.github/workflows/deploy-rules-production.yml` deploys the Firestore rules,
  the Firestore indexes and TTL policies, and the Storage rules
  ([Rules, indexes and Storage rules](#rules-indexes-and-storage-rules)).

They share one GitHub environment, one deployer service account and one Workload
Identity provider. This page is the operator guide: what they do, the one-time
setup, and how to run them. The setup steps are **human steps**. No agent runs
`gcloud`, `firebase deploy` or a GitHub settings change for this.

## What a run does

| job                                        | what it does                                                                                                                                                                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Plan functions deploy (production)`       | Decides whether this run deploys and which codebases (`.github/scripts/functions-deploy-plan.mjs`).                                                                                                                                    |
| `Deploy functions <codebase> (production)` | One per codebase, two at a time. Writes that codebase's `.env.deploy` from its secret, authenticates with Workload Identity Federation, and runs `firebase deploy` with up to 3 attempts (`.github/scripts/functions-deploy-run.mjs`). |
| `Report functions deploy (production)`     | Opens, comments on or closes the `functions-deploy-red` issues (`.github/scripts/functions-deploy-alert.mjs`).                                                                                                                         |

**One deploy at a time, and a backlog collapses.** The workflow's `concurrency`
group keeps one run going and at most one waiting. A newer push replaces the
waiting run, which then shows as _cancelled_. A burst of pushes therefore ends in
a single deploy of the newest commit, which contains all the earlier ones.

**Unchanged functions are skipped** by firebase-tools: it labels every function
with a hash of its source, env vars and secret versions, and skips any function
whose hash matches and which is `ACTIVE`. The first CI deploy redeploys every
function once, because a Linux build differs byte-wise from a Windows one.

**Never `--force`.** Without it a non-interactive deploy _aborts_ instead of
deleting functions, so a build aimed at the wrong region cannot delete production
(it nearly did on 2026-12-13). The cost: CI also refuses anything else
firebase-tools wants `--force` for (a newly retried trigger, raising min
instances, a missing Artifact Registry cleanup policy, an unsafe event-type
update). Those runs fail on the first attempt with firebase's own message; deploy
that codebase by hand, as its `DEPLOY.md` describes.

### When a run deploys nothing

| situation                                               | result                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------- |
| a push while `DEPLOY_FUNCTIONS_AUTO` is not `true`      | plan says "automatic deploy is OFF"; no deploy, no issue                |
| the run's commit is no longer the tip of `production`   | plan says the run was superseded; no deploy, no issue                   |
| a dispatch from a branch other than `production`        | plan fails (and the environment refuses it anyway)                      |
| "Re-run failed jobs" on a run that is no longer the tip | the leg fails at "Refuse a stale re-run": it would roll production back |

### Retries

Each codebase gets up to **3 attempts**, waiting **2 minutes** and then
**5 minutes** between them. A retry redeploys only the functions that failed,
because the ones that succeeded already carry the new hash.

No retry when retrying cannot help: a predeploy failure (the preflight refused or
the build broke), any firebase message mentioning `--force`, the unsafe-update
skip, a permission that firebase-tools checks before it changes anything
(`Missing required permission on project …` and
`Missing permissions required for functions deploy`), or a dry run. Other
permission errors are still retried, because a freshly created service agent
(Eventarc, Pub/Sub) can answer "permission denied" for a few minutes while its
grants propagate. A codebase that passes only on attempt 2 or 3 shows a warning
in the run and in the job summary, so a flaky deploy stays visible.

### Alerts

A failed or cancelled codebase opens one issue titled
`🚨 Production functions deploy failed — <codebase>`, labelled
`functions-deploy-red` and assigned to whoever pushed. A plan that does not finish
opens the `plan` issue. Further failures comment on the open issue; the next
successful deploy of that codebase closes it. A dry run, and a run that deployed
nothing on purpose, never open or close an issue.

The issue holds the commit, the run link and the failing step, never firebase's
output: the repository is public. Read the error in the run's log.

### The firebase-tools it runs

Both deploy workflows install firebase-tools from `.github/firebase-cli`: an
exact version in its `package.json` and its whole dependency tree locked in a
committed `package-lock.json`. They install it with
`npm ci --ignore-scripts`. Nothing is resolved from the registry at deploy time,
and no install script runs. That matters because the deploy jobs hold
`id-token: write`, which gives every step, installs included, the means to
request the deploy identity. Installing before authenticating does not protect
against that.

To bump it, edit the version in `.github/firebase-cli/package.json`, then
refresh the lockfile and commit both files:

```powershell
npm install --package-lock-only --ignore-scripts --prefix .github/firebase-cli
```

Prove a bump with a dry run of each workflow before the next push deploys it.

## Locked dependencies

Every deploy artifact carries a `package-lock.json`, so the cloud build installs
one known dependency tree instead of resolving it at deploy time. This applies to
every deploy of a codebase, by CI or by hand.

The lockfiles are committed at
`tools/deploy-env/locks/<codebase>/package-lock.json`, one per codebase. Each is
generated from the `package.json` that the codebase's `prepare-deploy.mjs` emits
(`deployManifest` in `tools/deploy-env/deploy-lock.mjs`), not from the manifest in
the package directory. They are not beside each codebase because
`apps/functions/package.json` is a pnpm workspace manifest: a `package-lock.json`
next to it would look like a stale lock of the wrong file.

`prepare-deploy.mjs` copies the lockfile into the artifact byte for byte
(`copyDeployLock`). It **refuses to build the artifact** when the lockfile is
missing or does not match the emitted manifest, and names the codebase and the
command below.

### What the cloud build does with it

Read from the Node.js buildpack's source on its `main` branch
(`GoogleCloudPlatform/buildpacks`), on 2026-12-23:

- `pkg/nodejs/npm.go`, `EnsureLockfile`: when the source has no
  `package-lock.json` (or `npm-shrinkwrap.json`), the build first runs
  `npm install --package-lock-only --quiet`. That step resolved the tree at
  deploy time. With a lockfile in the source it is skipped.
- `pkg/nodejs/npm.go`, `NPMInstallCommand`: returns `ci` on a current npm. Its
  comment reads "By default we prefer "npm ci" because it handles transitive
  dependencies determinstically."
- `cmd/nodejs/npm/lib/lib.go`, `BuildFn`: runs
  `npm ci --quiet --no-fund --no-audit`.

So the install command was already `npm ci`. What changes is the lockfile it
reads: the committed one, not one generated during the build. `npm ci` fails when
the lockfile and `package.json` disagree, and checks every tarball against its
recorded `integrity`.

Limits of the lockfile:

- **Install scripts still run.** The buildpack passes no `--ignore-scripts`.
  Three locked packages have one today (`sharp`, `protobufjs`, `@firebase/util`).
- **`@google-cloud/functions-framework` is not in these lockfiles.** No artifact
  declares it, so the buildpack installs it into its own layer, from a
  `package.json` and `package-lock.json` that ship inside the buildpack
  (`cmd/nodejs/functions_framework/lib/lib.go`). Its version follows the
  buildpack, not this repository.
- **A build that reuses its dependency cache** runs `npm install --quiet` over the
  restored `node_modules` (same file). The cache key includes the lockfile, so a
  changed lockfile never takes that path.
- **The locked tree is npm's resolution, not pnpm's.** The tests run on the
  workspace install from `pnpm-lock.yaml`; the artifact installs from these
  lockfiles. The two agree on `firebase-admin` and `firebase-functions`, and not
  on every package below them: measured on 2026-12-28, 59 of the 206 packages
  shared by all nine lockfiles were at a newer version here (`express` 5.3.0
  here, 5.2.1 in the workspace). That gap is older than the lockfiles, which
  resolved it again at every deploy. Now it moves only when a lockfile is
  refreshed.
- This was read from the source, not seen in a build log. The first deploy with a
  lockfile should confirm it: see "Operating it".

### Refreshing

Refresh after **any** change to `dependencies` in one of the nine artifact
manifests (`apps/functions/package.json`, `apps/<app>/functions/package.json`),
and commit the lockfiles with that change:

```powershell
pnpm functions:lock
```

One codebase only (`storage` is `apps/functions`):

```powershell
pnpm functions:lock nfe
```

A refresh keeps every version that still satisfies the manifest, so the diff shows
only what the change required. It runs
`npm install --package-lock-only --ignore-scripts` in a temporary folder outside
the repository, against the public registry, and refuses to write a lockfile that
fails the check below.

To move every transitive dependency to the newest version its range allows, which
is a dependency upgrade of the whole tree and should be reviewed and deployed as
one:

```powershell
pnpm functions:lock --fresh
```

### Checking

```powershell
pnpm functions:lock:check
```

It runs offline and exits 1 when a lockfile is missing, does not match its
emitted manifest, holds an entry without a sha512 `integrity` or resolved from a
host other than `registry.npmjs.org`, or lacks a package that another locked
package needs. The same check runs in three places:

- every `prepare-deploy.mjs`, so in each deploy and in the CI lanes that build an
  artifact for the emulators;
- `packages/config-eslint/rules/runtime-deps-pinned.test.js`, in `CI test` on
  every pull request, which also requires the locked `firebase-admin` and
  `firebase-functions` to equal the catalog pins;
- `tools/deploy-env/deploy-lock.test.js`.

The lockfiles do not make the transitive versions equal to the ones
`pnpm-lock.yaml` resolves for local runs and CI. They make the deployed tree
fixed, reviewed in a diff, and the same on every deploy until someone refreshes
it.

## One-time setup

Replace `<project-id>`, `<project-number>` and `<admin>` (the account that
administers the production project). Each command is one line for PowerShell;
**always pass `--account`**, because the active gcloud account may be another
project's, and keep comma lists inside quotes.

### 1. Google Cloud: a deployer service account reachable only from this workflow

```powershell
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project=<project-id> --account=<admin>
```

```powershell
gcloud iam service-accounts create github-functions-deployer --display-name="GitHub Actions functions deployer" --project=<project-id> --account=<admin>
```

```powershell
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions" --project=<project-id> --account=<admin>
```

The provider accepts a token only from this repository (id `1237693829`), from
the `production` branch, in the `functions-production` environment, and from one
of the two deploy workflow files:

```powershell
gcloud iam workload-identity-pools providers create-oidc next-erp --location=global --workload-identity-pool=github --issuer-uri="https://token.actions.githubusercontent.com" --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref,attribute.environment=assertion.environment,attribute.workflow_ref=assertion.workflow_ref" --attribute-condition="assertion.repository_id == '1237693829' && assertion.ref == 'refs/heads/production' && assertion.environment == 'functions-production' && (assertion.workflow_ref == 'Hinten/next_erp/.github/workflows/deploy-functions-production.yml@refs/heads/production' || assertion.workflow_ref == 'Hinten/next_erp/.github/workflows/deploy-rules-production.yml@refs/heads/production')" --project=<project-id> --account=<admin>
```

If you created the provider before the rules workflow existed, widen its
condition in place:

```powershell
gcloud iam workload-identity-pools providers update-oidc next-erp --location=global --workload-identity-pool=github --attribute-condition="assertion.repository_id == '1237693829' && assertion.ref == 'refs/heads/production' && assertion.environment == 'functions-production' && (assertion.workflow_ref == 'Hinten/next_erp/.github/workflows/deploy-functions-production.yml@refs/heads/production' || assertion.workflow_ref == 'Hinten/next_erp/.github/workflows/deploy-rules-production.yml@refs/heads/production')" --project=<project-id> --account=<admin>
```

To also limit deploys to pushes and dispatches by the repository owner, append
`&& assertion.actor_id == '36963922'` to the condition.

```powershell
gcloud iam service-accounts add-iam-policy-binding github-functions-deployer@<project-id>.iam.gserviceaccount.com --role=roles/iam.workloadIdentityUser --member="principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository_id/1237693829" --project=<project-id> --account=<admin>
```

### 2. Google Cloud: what the deployer may do

A starting set, no Owner or Editor. The dry run in the rollout below proves it.
A missing permission usually fails with a message that names it; the exception
is the Storage bucket lookup, described under the rules setup below.

```powershell
foreach ($role in 'roles/cloudfunctions.developer','roles/run.admin','roles/cloudtasks.admin','roles/cloudscheduler.admin','roles/serviceusage.serviceUsageConsumer') { gcloud projects add-iam-policy-binding <project-id> --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --role=$role --condition=None --account=<admin> }
```

```powershell
gcloud iam roles create functionsCiDeployer --project=<project-id> --title="Functions CI deployer" --permissions="firebase.projects.get,resourcemanager.projects.get,resourcemanager.projects.getIamPolicy,serviceusage.services.get,serviceusage.services.list,artifactregistry.repositories.get,secretmanager.secrets.get,secretmanager.secrets.getIamPolicy,secretmanager.secrets.setIamPolicy,secretmanager.versions.get,secretmanager.versions.list,cloudfunctions.functions.setIamPolicy" --account=<admin>
```

`cloudfunctions.functions.setIamPolicy` is for **new HTTPS functions**. Before
it creates one, firebase-tools checks that the deployer may set who can call it,
and refuses otherwise with `Missing required permission on project … to deploy
new HTTPS functions`. The first automatic production deploy failed there when
the storage codebase gained `erpMcp`. The permission adds no reach:
`roles/run.admin` already lets the deployer change who may call any Cloud Run
service, and every gen2 function is one. If you created the role before this
line, add the permission in place:

```powershell
gcloud iam roles update functionsCiDeployer --project=<project-id> --add-permissions="cloudfunctions.functions.setIamPolicy" --account=<admin>
```

```powershell
gcloud projects add-iam-policy-binding <project-id> --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --role=projects/<project-id>/roles/functionsCiDeployer --condition=None --account=<admin>
```

Every codebase runs as the default compute service account, except the two
catalog MCP functions (below), so the deployer may act as that one:

```powershell
gcloud iam service-accounts add-iam-policy-binding <project-number>-compute@developer.gserviceaccount.com --role=roles/iam.serviceAccountUser --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --project=<project-id> --account=<admin>
```

The catalog MCP (`apps/functions/MCP.md`) runs as its own account once
`ERP_MCP_ML_SERVICE_ACCOUNT` is set. The deployer must be able to act as it before
that secret exists, or the storage deploy fails:

```powershell
gcloud iam service-accounts add-iam-policy-binding erp-mcp@<project-id>.iam.gserviceaccount.com --role=roles/iam.serviceAccountUser --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --project=<project-id> --account=<admin>
```

No function runs as the App Engine default service account, but the deployer
must be able to act as it too. Before every functions deploy, firebase-tools
checks `iam.serviceAccounts.actAs` on `<project-id>@appspot.gserviceaccount.com`
and refuses with `Missing permissions required for functions deploy` without it.
The first production dry run failed on exactly that. If the project has no such
account, skip this command.

```powershell
gcloud iam service-accounts add-iam-policy-binding <project-id>@appspot.gserviceaccount.com --role=roles/iam.serviceAccountUser --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --project=<project-id> --account=<admin>
```

Check what these two accounts may do before you grant this. Google gives default
service accounts `roles/editor` unless an organisation policy blocks it. When
they have it, whoever deploys code that runs as either one acts as an Editor,
and that, not the role list above, is the deployer's real reach. The second grant
widens nothing the first did not. Giving each codebase its own narrower runtime
account is what would shrink it.

What it deliberately cannot do: change project IAM
(`resourcemanager.projects.setIamPolicy`) or read a secret's value
(`secretmanager.versions.access`; it can bind a secret to a function, not read
it). If a deploy needs a new project-level grant (a first Firestore trigger, new
service-agent roles), that deploy fails with a 403 and is done by hand once.
Shopee's VPC egress may also need `roles/compute.networkViewer`.

### 3. GitHub: the `functions-production` environment

Settings → Environments → **New environment** `functions-production`. Under
**Deployment branches and tags**, choose _Selected branches and tags_ and add
`production`. Leave required reviewers off for automatic deploys; turning them on
later needs no code change.

**Secrets** (environment secrets, not repository secrets):

| secret                                                               | value                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GCP_WIF_PROVIDER`                                                   | `projects/<project-number>/locations/global/workloadIdentityPools/github/providers/next-erp`                                                                                                                                                                                        |
| `GCP_DEPLOY_SA`                                                      | `github-functions-deployer@<project-id>.iam.gserviceaccount.com`                                                                                                                                                                                                                    |
| `FIREBASE_PROJECT_ID`                                                | `<project-id>`                                                                                                                                                                                                                                                                      |
| `TASKS_INVOKER_SA`                                                   | the comma-separated list you export for hand deploys (App Hosting runtime SA, functions runtime SA)                                                                                                                                                                                 |
| `ERP_MCP_ML_SERVICE_ACCOUNT`                                         | optional; the runtime account email of the catalog MCP (`apps/functions/MCP.md`). Unset, the MCP is deployed closed                                                                                                                                                                 |
| `SHOPEE_EGRESS_PROXY_URL`, `SHOPEE_VPC_NETWORK`, `SHOPEE_VPC_SUBNET` | Shopee's static egress (`apps/shopee/EGRESS.md`); leave unset while `SHOPEE_EGRESS` is `off`                                                                                                                                                                                        |
| `FUNCTIONS_ENV_STORAGE`                                              | content of `apps/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                                |
| `FUNCTIONS_ENV_NFE`                                                  | content of `apps/nfe/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                            |
| `FUNCTIONS_ENV_MERCADO_LIVRE`                                        | content of `apps/mercado-livre/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                  |
| `FUNCTIONS_ENV_MERCADO_PAGO`                                         | content of `apps/mercado-pago/functions/.env.deploy.<project-id>` — since `mercadoPagoApi`, also `WEB_APP_URL`, `ALLOWED_ADMIN_ORIGINS`, `MERCADO_PAGO_PUBLIC_URL`, `MERCADO_PAGO_PKCE_ENABLED`, `MERCADO_PAGO_LINK_COMPARTILHADO_ENABLED` (`functions/DEPLOY.md` § _The HTTP API_) |
| `FUNCTIONS_ENV_MELHOR_ENVIO`                                         | content of `apps/melhor-envio/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                   |
| `FUNCTIONS_ENV_WHATSAPP`                                             | content of `apps/whatsapp/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                       |
| `FUNCTIONS_ENV_SHOPEE`                                               | content of `apps/shopee/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                         |
| `FUNCTIONS_ENV_LOJA_INTEGRADA`                                       | content of `apps/loja-integrada/functions/.env.deploy.<project-id>`                                                                                                                                                                                                                 |
| `FUNCTIONS_ENV_AMAZON`                                               | only once `amazon` joins `DEPLOY_CODEBASES`                                                                                                                                                                                                                                         |

Read each `.env.deploy` file before pasting it: one-off switches that were right
for a single deploy (a cutover backfill, for example) would stay on for every
deploy after it. These values are not a vault either: they end up in plain text
on the Cloud Run revision. Real credentials stay in Secret Manager.

To paste a file without it touching the clipboard:

```powershell
Get-Content -Raw apps/nfe/functions/.env.deploy.<project-id> | gh secret set FUNCTIONS_ENV_NFE --env functions-production
```

An empty `FUNCTIONS_ENV_*` secret fails that codebase's deploy on purpose: a
deploy without the file would remove every env var the live functions have.

The workflow reads each `FUNCTIONS_ENV_*` by name, one line per codebase, never
by a computed `secrets[...]` index. GitHub cannot tell which secret a computed
index reads, so it sends the runner every secret the repository holds, the NF-e
certificate included. A new codebase therefore needs its line in the workflow
too; `deploy-functions-production.test.js` fails until it has one.

**Variables** (environment variables):

| variable                | value                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY_CODEBASES`      | `storage,nfe,mercado-livre,mercado-pago,melhor-envio,whatsapp,shopee,loja-integrada`                                                                |
| `DEPLOY_FUNCTIONS_AUTO` | `false` until rollout step 5, then `true`                                                                                                           |
| `DEPLOY_RULES_AUTO`     | the rules workflow's own switch: `false` until its rollout step 4, then `true`                                                                      |
| `SHOPEE_EGRESS`         | `on` (all three Shopee egress secrets set) or `off` (none set). Anything else fails the Shopee deploy, because a blank egress silently turns it off |

### 4. GitHub: protect the `production` branch

Today `production` has no protection, and with this workflow a push to it is a
production deploy. Add a branch ruleset (Settings → Rules → Rulesets → **New
branch ruleset**) named `protect-production`, targeting `production`, with:
_Restrict deletions_, _Block force pushes_, _Require a pull request before
merging_ (0 approvals, so you can merge your own "bump prod" PR), and the
_Repository admin_ role as a bypass actor for emergencies. Requiring the CI checks
there too means nothing untested can deploy.

## Rollout

1. Merge the workflow to `main`; the next "bump prod" carries it to `production`.
   With `DEPLOY_FUNCTIONS_AUTO` unset, that push deploys nothing and says so.
2. Do the setup above.
3. Actions → **Deploy functions (production)** → _Run workflow_ on `production`
   with **dry_run** ticked. This proves the token exchange, the IAM reads, every
   build and every trigger analysis, and changes nothing.
4. Run it again for real with `codebases` = `melhor-envio`, check
   `firebase functions:list` and that codebase's logs, then run it with the
   `codebases` input blank. That is the one-off full redeploy.
5. Set `DEPLOY_FUNCTIONS_AUTO` to `true`. From then on every push deploys.

## Operating it

- **Stop automatic deploys:** set `DEPLOY_FUNCTIONS_AUTO` to `false`. Cancelling a
  run that is deploying can leave a codebase half-deployed; the report opens an
  issue for it.
- **Deploy one codebase now:** _Run workflow_ with `codebases` set, e.g. `nfe`.
- **Redeploy everything, changed or not:** tick `redeploy_unchanged`.
- **Re-run failed jobs** works on the newest run. On an older run it refuses,
  because it would deploy an older commit.
- **Hand deploys** stay for staging, for what CI refuses (`--force`), and for
  Amazon until it joins `DEPLOY_CODEBASES`. Never run one against production while
  a CI deploy is in progress: the concurrency group only queues CI runs.
- **Moving production to another region** is a PR: `FUNCTIONS_REGION` and
  `MERCADO_LIVRE_TASKS_REGION` are literals in the workflow, never secrets.
- **After a lockfile change** ([Locked dependencies](#locked-dependencies)), open
  the Cloud Build log of the first deploy of one codebase and confirm two things:
  the install step is `npm ci` with no `npm install --package-lock-only` before
  it, and the installed versions are the lockfile's. To undo a lockfile change,
  revert its commit and deploy again.

## Rules, indexes and Storage rules

`.github/workflows/deploy-rules-production.yml` deploys `firestore.rules`,
`firestore.indexes.json` (composite indexes, field overrides and TTL policies) and
`storage.rules` with the production `firebase.json`. It reuses the environment,
the deployer service account, the provider and the secrets above, and has its own
switch, `DEPLOY_RULES_AUTO`.

| job                                | what it does                                                                                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Plan rules deploy (production)`   | Decides whether this run deploys and which targets (`rules`, `indexes`, `storage`).                                                                                              |
| `Deploy rules (production)`        | Regenerates `firestore.rules`, authenticates, runs the preflight, then `firebase deploy` with up to 3 attempts, 1 and then 3 minutes apart (`.github/scripts/rules-deploy.mjs`). |
| `Report rules deploy (production)` | Opens, comments on or closes the `rules-deploy-red` issues (`.github/scripts/rules-deploy-alert.mjs`).                                                                           |

It queues and collapses exactly like the functions workflow, in a concurrency
group of its own: the two workflows run side by side on the same push.

**`firestore.rules` is regenerated first.** The deploy runs
`pnpm --filter @delfrance/rules-gen gen:rules` (which also runs the size gate),
before any credential exists on the runner. The schemas are the source of truth,
so when the result differs from the committed file, the regenerated one is what
deploys. The run then warns and shows the diff in its summary: regenerate and
commit it. That can only happen when two PRs merged into each other, because the
`CI gate (rules)` drift check runs on every PR. The staging variant
(`firestore.e2e.rules`) is never generated or deployed here.

**The preflight refuses two deploys firebase-tools would get silently wrong:**

- The `default` database must exist and be **Enterprise**. A real deploy answers
  a missing database by _creating_ one, Standard edition, delete protection off.
- When `indexes` is a target, every text-search index in `firestore.indexes.json`
  must match a live index the way firebase-tools matches them (scope, API scope,
  density, multikey and every field config). Anything else, it creates, and it
  sends no `searchIndexOptions`, so the index would be built on
  `textLanguage: und`, and a language cannot be changed afterwards. Create a new
  text index out of band first
  (`packages/config-eslint/rules/firestore-text-index.test.js`,
  `apps/functions/scripts/set-text-index-language.mjs`), then run the workflow.

**Nothing is ever deleted.** Without `--force`, a live index, field override or
TTL policy that the file no longer lists stays in place, and the run warns with
the count. Delete those by hand after checking nothing uses them. A TTL policy is
turned off with `"ttl": false` _first_ (root `CLAUDE.md`); deleting its entry
alone leaves it deleting documents. Note that a **new** TTL entry starts expiring
stamped documents as soon as the push that adds it deploys.

**Retries and alerts.** Every attempt is cheap: firebase-tools skips a ruleset
identical to the live one and every index that already exists. A rules file that
does not compile, or a missing permission, fails on the first attempt. A failure
opens `🚨 Production rules deploy failed — deploy` (or `— plan`), labelled
`rules-deploy-red`. The next successful deploy of **every** target closes it: a
manual run of a subset (`targets=storage`) leaves it open, because it says
nothing about the targets it skipped.

### Setup, on top of the functions setup

1. Widen the provider condition to the rules workflow file (the `update-oidc`
   command in step 1 above).
2. Let the deployer deploy rules and indexes. A starting set, which the dry run
   below proves:

   ```powershell
   foreach ($role in 'roles/firebaserules.admin','roles/datastore.indexAdmin','roles/firebasestorage.viewer') { gcloud projects add-iam-policy-binding <project-id> --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --role=$role --condition=None --account=<admin> }
   ```

3. Let it read two kinds of metadata. Neither permission reads a document or a
   file:
   - **The database.** The preflight reads its edition, and
     `firebase firestore:databases:get` checks for `datastore.databases.get`
     first.
   - **The Storage bucket** (`storage.buckets.get`). firebase-tools finds the
     default bucket through the Firebase Storage API. For a caller that cannot
     read the bucket, that API answers 404, which firebase-tools prints as
     `Firebase Storage has not been set up on project …`. Storage is set up; the
     deployer just cannot see the bucket. `firebasestorage.defaultBucket.get`
     from `roles/firebasestorage.viewer` is not enough on its own: the first
     production dry run failed with it, and passed once this permission was
     added.

   ```powershell
   gcloud iam roles update functionsCiDeployer --project=<project-id> --add-permissions="datastore.databases.get,datastore.databases.getMetadata,storage.buckets.get" --account=<admin>
   ```

4. Add the environment variable `DEPLOY_RULES_AUTO` = `false`. No new secrets.

### Rollout

1. Merge the workflow to `main`; the next "bump prod" carries it to `production`.
   With `DEPLOY_RULES_AUTO` unset, that push deploys nothing and says so.
2. Do the setup above.
3. Actions → **Deploy rules (production)** → _Run workflow_ on `production` with
   **dry_run** ticked. This proves the token exchange, both rules compiles, the
   preflight and the Storage bucket lookup, and changes nothing.
4. Run it for real with `targets` blank. Read the summary: which rulesets were
   released, and whether live indexes were left in place. Then set
   `DEPLOY_RULES_AUTO` to `true`.

### Operating it

- **A rules change goes live minutes after the push.** One that takes away
  something the live web still uses must merge after the web rollout, not with it.
- **Deploy one part now:** _Run workflow_ with `targets`, e.g. `indexes`.
- **Stop automatic deploys:** set `DEPLOY_RULES_AUTO` to `false`.
- **Hand deploys** stay for staging (`firebase.staging.json`, never against
  production) and for deletions. Never run one against production while a CI
  deploy is in progress.

Guarded by `packages/config-eslint/rules/deploy-functions-production.test.js` and
`packages/config-eslint/rules/deploy-rules-production.test.js`.
