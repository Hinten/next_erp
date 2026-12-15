# Production Cloud Functions deploy from CI

`.github/workflows/deploy-functions-production.yml` deploys the Cloud Functions
codebases to production on every push to `production`, once it is switched on.
This page is the operator guide: what it does, the one-time setup, and how to run
it. The setup steps are **human steps**. No agent runs `gcloud`, `firebase deploy`
or a GitHub settings change for this.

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
skip, or a dry run. A codebase that passes only on attempt 2 or 3 shows a warning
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
the `production` branch, in the `functions-production` environment, and from this
workflow file:

```powershell
gcloud iam workload-identity-pools providers create-oidc next-erp --location=global --workload-identity-pool=github --issuer-uri="https://token.actions.githubusercontent.com" --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref,attribute.environment=assertion.environment,attribute.workflow_ref=assertion.workflow_ref" --attribute-condition="assertion.repository_id == '1237693829' && assertion.ref == 'refs/heads/production' && assertion.environment == 'functions-production' && assertion.workflow_ref == 'Hinten/next_erp/.github/workflows/deploy-functions-production.yml@refs/heads/production'" --project=<project-id> --account=<admin>
```

To also limit deploys to pushes and dispatches by the repository owner, append
`&& assertion.actor_id == '36963922'` to the condition.

```powershell
gcloud iam service-accounts add-iam-policy-binding github-functions-deployer@<project-id>.iam.gserviceaccount.com --role=roles/iam.workloadIdentityUser --member="principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository_id/1237693829" --project=<project-id> --account=<admin>
```

### 2. Google Cloud: what the deployer may do

A starting set, no Owner or Editor. The dry run in the rollout below proves it,
and a missing permission fails with a 403 that names it.

```powershell
foreach ($role in 'roles/cloudfunctions.developer','roles/run.admin','roles/cloudtasks.admin','roles/cloudscheduler.admin','roles/serviceusage.serviceUsageConsumer') { gcloud projects add-iam-policy-binding <project-id> --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --role=$role --condition=None --account=<admin> }
```

```powershell
gcloud iam roles create functionsCiDeployer --project=<project-id> --title="Functions CI deployer" --permissions="firebase.projects.get,resourcemanager.projects.get,resourcemanager.projects.getIamPolicy,serviceusage.services.get,serviceusage.services.list,artifactregistry.repositories.get,secretmanager.secrets.get,secretmanager.secrets.getIamPolicy,secretmanager.secrets.setIamPolicy,secretmanager.versions.get,secretmanager.versions.list" --account=<admin>
```

```powershell
gcloud projects add-iam-policy-binding <project-id> --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --role=projects/<project-id>/roles/functionsCiDeployer --condition=None --account=<admin>
```

Every codebase runs as the default compute service account, so the deployer may
act as that one only:

```powershell
gcloud iam service-accounts add-iam-policy-binding <project-number>-compute@developer.gserviceaccount.com --role=roles/iam.serviceAccountUser --member="serviceAccount:github-functions-deployer@<project-id>.iam.gserviceaccount.com" --project=<project-id> --account=<admin>
```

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

| secret                                                               | value                                                                                               |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `GCP_WIF_PROVIDER`                                                   | `projects/<project-number>/locations/global/workloadIdentityPools/github/providers/next-erp`        |
| `GCP_DEPLOY_SA`                                                      | `github-functions-deployer@<project-id>.iam.gserviceaccount.com`                                    |
| `FIREBASE_PROJECT_ID`                                                | `<project-id>`                                                                                      |
| `TASKS_INVOKER_SA`                                                   | the comma-separated list you export for hand deploys (App Hosting runtime SA, functions runtime SA) |
| `SHOPEE_EGRESS_PROXY_URL`, `SHOPEE_VPC_NETWORK`, `SHOPEE_VPC_SUBNET` | Shopee's static egress (`apps/shopee/EGRESS.md`); leave unset while `SHOPEE_EGRESS` is `off`        |
| `FUNCTIONS_ENV_STORAGE`                                              | content of `apps/functions/.env.deploy.<project-id>`                                                |
| `FUNCTIONS_ENV_NFE`                                                  | content of `apps/nfe/functions/.env.deploy.<project-id>`                                            |
| `FUNCTIONS_ENV_MERCADO_LIVRE`                                        | content of `apps/mercado-livre/functions/.env.deploy.<project-id>`                                  |
| `FUNCTIONS_ENV_MERCADO_PAGO`                                         | content of `apps/mercado-pago/functions/.env.deploy.<project-id>`                                   |
| `FUNCTIONS_ENV_MELHOR_ENVIO`                                         | content of `apps/melhor-envio/functions/.env.deploy.<project-id>`                                   |
| `FUNCTIONS_ENV_WHATSAPP`                                             | content of `apps/whatsapp/functions/.env.deploy.<project-id>`                                       |
| `FUNCTIONS_ENV_SHOPEE`                                               | content of `apps/shopee/functions/.env.deploy.<project-id>`                                         |
| `FUNCTIONS_ENV_LOJA_INTEGRADA`                                       | content of `apps/loja-integrada/functions/.env.deploy.<project-id>`                                 |
| `FUNCTIONS_ENV_AMAZON`                                               | only once `amazon` joins `DEPLOY_CODEBASES`                                                         |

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

**Variables** (environment variables):

| variable                | value                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY_CODEBASES`      | `storage,nfe,mercado-livre,mercado-pago,melhor-envio,whatsapp,shopee,loja-integrada`                                                                |
| `DEPLOY_FUNCTIONS_AUTO` | `false` until rollout step 5, then `true`                                                                                                           |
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

Guarded by `packages/config-eslint/rules/deploy-functions-production.test.js`.
