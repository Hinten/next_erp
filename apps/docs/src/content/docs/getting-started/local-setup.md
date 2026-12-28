---
title: Local setup
description: Get the monorepo running on your machine.
---

## Prerequisites

- Node 24 (the major in `.nvmrc`; `engines.node` is `>=24`, so pnpm refuses an older Node)
- pnpm 11, through Corepack (`corepack enable`)
- A Firebase project (your own — the maintainers' staging project is reserved for CI)

## Install

```bash
pnpm install
```

## Configure

There is a **single** env file, at the repo root — `apps/web`'s
`dev`/`build`/`start` scripts load it via `dotenv-cli`. It is built from two
committed templates: `.env.example` holds non-secret configuration and
`.env.secrets.example` holds credential material (OAuth client secrets, HMAC keys,
the service account, the A1 certificate password). Concatenate them by hand —
nothing automated may read either one.

```bash
cat .env.example .env.secrets.example > .env.local
# Fill in NEXT_PUBLIC_FIREBASE_* and FIREBASE_PROJECT_ID values from your project.
```

## Run

```bash
pnpm dev
# apps/web        http://localhost:3000, also the public legal pages
#                 (/governanca, /termos-de-uso, /politica-privacidade)
# apps/docs       http://localhost:3003
# apps/<channel>  http://localhost:3004 … :3011, one API-only backend per channel
#                 (nfe, melhor-envio, mercado-livre, whatsapp, shopee,
#                 loja-integrada, amazon); :3007 is unused
```

Mercado Pago has **no local server**. `apps/mercado-pago` is a Cloud Functions
codebase, not a Next app: its HTTP API is the `mercadoPagoApi` function. To use the
Mercado Pago screens locally, set `NEXT_PUBLIC_MERCADO_PAGO_URL` to the root URL of
a deployed `mercadoPagoApi` (staging, or your own project) — and that deployment's
`ALLOWED_ADMIN_ORIGINS` must list `http://localhost:3000`, since outside the
emulator the function's CORS admits no dev origin. Left empty, those screens show a
"não está configurada" error instead of calling anything. The code itself is covered
by unit tests (`pnpm --filter @delfrance/mercado-pago-app test`) and verified on
staging.

## Verify

```bash
curl http://localhost:3005/api/health
# {"status":"ok","service":"melhor-envio","timestamp":"..."}
```

## Next steps

To run the unit and e2e suites locally, see [Running tests](/getting-started/running-tests/).
