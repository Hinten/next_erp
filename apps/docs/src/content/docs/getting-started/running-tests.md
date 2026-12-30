---
title: Running tests
description: Run the unit, lint/typecheck/build and Playwright e2e suites on your machine.
---

The same suites that CI runs (`.github/workflows/ci.yml` and the e2e workflows
`e2e-cadastros.yml` / `e2e-vendas.yml` / `e2e-emulator.yml`) can all run locally.
Unit tests, lint, typecheck and build need nothing but a clean install; only the
e2e suite needs Firebase credentials or the Firebase Emulator Suite.

## Prerequisites

- Node 24 (matches CI and `.nvmrc`; `engines.node` is `>=24`, so pnpm refuses to
  install on an older Node).
- pnpm 11.2.2 — provided via Corepack: `corepack enable`. Corepack takes the
  version from `packageManager` in the root `package.json`, so never pin one
  yourself; `engines.pnpm` pins the same version for the App Hosting buildpack,
  which reads that field instead.
- `pnpm install` at the repo root.
- For e2e only: a Firebase project, a service-account key, and the Playwright
  browser (see [E2E tests](#e2e-tests)).

## Unit tests

Vitest across every package and app. Pure logic — **no env, no Firebase**.

```bash
pnpm turbo run test                       # whole monorepo
pnpm --filter @delfrance/web test         # one package
pnpm --filter @delfrance/web test:watch   # watch mode
```

## Lint, typecheck & build

Also env-free — this is exactly what `ci.yml` runs.

```bash
pnpm turbo run lint typecheck build
```

## E2E tests

Playwright drives `apps/web`. The steps below run it against a **real Firebase
project**: point local runs at the staging project. The `emulator` project is the
exception: it runs only against the Firebase Emulator Suite (see
[Emulator specs](#emulator-specs)). In CI, `e2e-cadastros.yml` and
`e2e-vendas.yml` also serve their projects from emulators; only the `staging`
project (`*.staging.e2e.spec.ts`) uses the staging project.

### 1. Environment variables

All e2e variables live in the **single `.env.local` at the repo root**.
`apps/web`'s `dev`/`build`/`start` **and** `test:e2e` scripts load it via
`dotenv-cli`, so once the file exists the suite picks it up automatically.

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | yes | Web SDK config — consumed by the dev server |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | yes | " |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | yes | " |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | yes | " |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | yes | " |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | yes | " |
| `FIREBASE_PROJECT_ID` | yes | Admin SDK target project (staging) |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | yes | Path to the service-account JSON key |
| `FIREBASE_DATABASE_ID` | optional | Firestore database id (default `default`) |

`FIREBASE_SERVICE_ACCOUNT_PATH` is preferred over the inline
`FIREBASE_SERVICE_ACCOUNT` (used by CI): the JSON's `private_key` is multiline
and awkward to embed in a `.env` file.

### 2. Get the service-account key

Firebase Console → **Project settings** → **Service accounts** → **Generate new
private key**. Save the downloaded JSON to `.secrets/serviceAccount.json` —
`.secrets/` is already in `.gitignore`, so the key never gets committed. Then in
`.env.local`:

```bash
FIREBASE_SERVICE_ACCOUNT_PATH=.secrets/serviceAccount.json
```

### 3. Install the Playwright browser

```bash
pnpm --filter @delfrance/web exec playwright install chromium
```

### 4. Run

```bash
pnpm --filter @delfrance/web test:e2e

# filter to one Playwright project:
pnpm --filter @delfrance/web exec playwright test --project smoke
pnpm --filter @delfrance/web exec playwright test --project crud-cadastros
pnpm --filter @delfrance/web exec playwright test --project crud-vendas
```

Playwright starts `pnpm dev` on `:3000` itself. If you already have `pnpm dev`
running it is reused (`reuseExistingServer` is on outside CI). The HTML report
lands in `apps/web/playwright-report/`.

### Suites & lifecycle

A plain `playwright test` runs every project, but the `emulator` specs need the
Emulator Suite, so against staging pick projects with `--project`. CI splits them
across three workflows (`e2e-cadastros.yml`, `e2e-vendas.yml`,
`e2e-emulator.yml`) that run concurrently with `ci.yml` (not gated on it), each
serving a production build:

- **`smoke`** — unauthenticated specs (`*.smoke.spec.ts`): login page,
  auth-guard redirects. _(e2e-cadastros)_
- **`crud-cadastros`** (+ **`crud-cadastros-recalculo`**) — master-data CRUD
  specs (`*.cadastros.e2e.spec.ts`): clientes, enderecos, categorias,
  depositos, filiais. _(e2e-cadastros)_
- **`crud-vendas`** — sales/fiscal/config CRUD specs (`*.vendas.e2e.spec.ts`):
  pedidos, pedidos-nfe-snapshot, canais-balcao, bandeiras-cartao,
  motivos-incidente. _(e2e-vendas)_
- **`staging`** — the few specs whose assertion the emulator cannot answer
  (`*.staging.e2e.spec.ts`). Each run is billed, so the list is closed in
  `apps/web/e2e/spec-conventions.test.ts`. _(e2e-vendas, `vendas-staging` job)_
- **`emulator`** — flows through the `storage` Functions codebase's callables
  and triggers (`*.emulator.e2e.spec.ts`), among them User + Cargo CRUD
  (`configuracoes.emulator.e2e.spec.ts`), which drives the access callables
  with its own ephemeral superuser actor. _(e2e-emulator)_

The filename suffix decides the project (and CI workflow) — a new spec named
with the right suffix is collected automatically.

`globalSetup` runs once per run: it seeds the namespaced tenant and mints an
**ephemeral** Firebase Auth user (`e2e-user-<runId>@example.com`) with all
permission bits, then captures its session. `globalTeardown` deletes that user
afterwards — there is no shared persistent test account.

### Emulator specs

The `emulator` project needs the Firebase Emulator Suite (JDK 21+ and
`firebase-tools`), never a real project: `firebase.e2e.json` serves
`apps/functions` from source. Build both apps in emulator mode, then let
`emulators:exec` hand the emulator hosts to Playwright. `e2e-reusable.yml` is
the reference for the exact build env (CI splits this project over five jobs:
`theme-readability` alone, and four `--shard=i/4` shards for the rest; locally
one run is enough):

```bash
pnpm --filter @delfrance/functions build
# NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true plus the demo-erp config from
# e2e-reusable.yml's "Configure the Firebase emulators" step:
pnpm --filter @delfrance/web exec next build
firebase emulators:exec --config firebase.e2e.json --project demo-erp \
  --only auth,firestore,storage,functions \
  "PLAYWRIGHT_WEB_CMD='pnpm exec next start --port 3000' pnpm --filter @delfrance/web exec playwright test --project=emulator"
```

The emulator delivers Firestore triggers **one at a time**, in commit order, for
the whole suite. A function's first event would also wait for its worker to
start (5 to 13 seconds on a CI runner) and hold up every event behind it, so
`globalSetup` starts all the Firestore triggers and callables before the first
test. A spec
that polls for what a trigger wrote is still waiting behind every write made
before its own, by any worker. Keep fixtures in triggered collections (`pedidos`,
`produtos`, …) small. A spec that needs hundreds of documents there and does
not assert on trigger output writes them to its own emulator database, as
`product-sales.emulator.e2e.spec.ts` does: the triggers are bound to `default`,
so those writes fire none, while the rules and the Enterprise edition still
apply.

### Troubleshooting

- **Authenticated specs all fail at `/login`.** `globalSetup` could not find
  the Admin SDK env (`FIREBASE_PROJECT_ID` + `FIREBASE_SERVICE_ACCOUNT_PATH`).
  It logs `skipping auth setup — missing env` and degrades gracefully: only the
  `smoke` specs pass. Check `.env.local` and the key path.
- **`globalSetup` fails with `unable to verify the first certificate`** (or
  `UNABLE_TO_VERIFY_LEAF_SIGNATURE`). A corporate proxy / antivirus is doing
  TLS interception with a root CA that Node's bundled CA list doesn't trust.
  Node 22.15+ can read the OS certificate store instead — add
  `NODE_OPTIONS=--use-system-ca` to your root `.env.local` (it propagates to
  `globalSetup`, the workers and the dev server). The browser already trusts
  the OS store, so only the Node-side Admin SDK calls need this.
- **Every spec times out on the first `page.goto` (~30s+ per navigation).**
  `next dev` is being throttled — almost always antivirus / endpoint-security
  software scanning the many files Turbopack touches per compile. Add the repo
  folder and the pnpm store to the AV exclusion list; route compiles drop from
  ~30s to ~200ms.
- **`ERR_CONNECTION_RESET` / 40s compiles partway through the run.** Too many
  Playwright workers cold-compiling routes against the single Next dev server
  at once. `playwright.config.ts` already pins local runs to one worker for
  this reason; don't raise `--workers` unless your machine is fast.
- **First-run timeouts.** Next 16 cold-compiles each route on first hit; the
  spec timeout is already 60s and the dev server gets 180s to boot. A second
  run is fast.
