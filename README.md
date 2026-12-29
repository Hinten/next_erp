# Delfrance — Next.js ERP

Open-source ERP for business process automation: clients, products, orders, payments, invoicing (NFe), chat, and marketplace integrations. Next.js rewrite of the original Delfrance Flutter app, sharing the same Firebase backend.

> **Status**: Early development (WIP). Not production-ready. The full architectural plan will be mirrored under `apps/docs/src/content/docs/architecture/` once Phase 0 ships ADRs.

## Architecture

Multi-app Turborepo monorepo split by **persona/runtime**, not by ERP domain:

| App               | Persona                                                           | Runtime         | Hosting              |
| ----------------- | ----------------------------------------------------------------- | --------------- | -------------------- |
| `apps/web/`       | Internal staff (auth) + the public legal pages, `app/(legal)/`    | SSR             | Firebase App Hosting |
| `apps/<channel>/` | External systems (webhooks, OAuth callbacks), one app per channel | SSR API-only    | Firebase App Hosting |
| `apps/docs/`      | Contributors / users                                              | Astro Starlight | external (TBD)       |

Each channel backend (see [Domain integrations](#domain-integrations)) dispatches heavy work to **Cloud Functions** (Node 24 + the existing Python functions); `apps/functions` also serves the access-administration callables (users, cargos, claims) and the product registration assistant's callables (Vertex AI).

Shared code lives under `packages/`:

- `packages/schemas/` — Zod schemas + collection metadata (single source of truth).
- `packages/data/` — `defineCollection<T>` + cascade runtime, no codegen.
- `packages/auth/` — permission helpers, BigInt-encoded custom claims.
- `packages/ui/` — Mantine v9 theme + primitives.
- `packages/core/` — money, address, documents, tenant, wire, region.
- `packages/integrations/*/` — provider libraries, each imported directly by its app (NF-e, Mercado Livre, Mercado Pago, WhatsApp, freight, Shopee, Loja Integrada, Amazon).
- `packages/config-*` — shared ESLint/TS/Prettier configs.

## Stack

- Next.js 16 (App Router), React 19.2, TypeScript 6 strict
- Mantine v9
- Turborepo + pnpm workspaces
- react-hook-form + Zod
- next-intl (default `pt-BR`, `en` from day 1)
- Firebase (Firestore, Auth, App Hosting, Cloud Functions)
- Sentry, pino
- Vitest, Playwright (against `<your-firebase-project>` — no emulators)

## Quick start

```bash
pnpm install
pnpm dev
```

Boots all apps, including `apps/web` on :3000. The public legal documents are
part of `apps/web` — `/governanca`, `/termos-de-uso` and `/politica-privacidade`,
the static `app/(legal)/` route group, prerendered at build with no auth — so
`pnpm --filter @delfrance/web dev` serves them too. See
[the legal pages' README](<apps/web/app/(legal)/README.md>) for the public identity
variables.

## Domain integrations

Brazilian features (NF-e, Mercado Pago, marketplaces, freight) live in `packages/integrations/<channel>`, each paired with one App Hosting backend in `apps/<channel>` (Mercado Pago: the `mercado-pago` Cloud Functions codebase in `apps/mercado-pago/functions`). `packages/core` stays locale-agnostic.

⚠️ **There is no plugin system.** Five contracts were declared in `packages/core` over time and all five were deleted — `FreightProvider` (#262), `MarketplaceChannel` (#815, ADR 0015), `PaymentGateway` (#1429), and `TaxProvider` + `InvoiceProvider` (#1444) — because a registry interface there cannot express work that needs Firestore, Storage and a token refresher. An account is resolved **per request** from its Firestore document; see the integration authoring guide in `apps/docs`.

# Useful Commands:

pnpm --filter @delfrance/test-fixtures seed:pedidos
pnpm --filter @delfrance/test-fixtures seed:nfe # varied estados (all NFCell branches)
pnpm --filter @delfrance/test-fixtures seed:nfe --estado=a # all → Aprovada (run again with n, e, etc.)
pnpm --filter @delfrance/test-fixtures seed:nfe --clean # remove NFe docs, keep pedidos

## Contributing

See `.github/CONTRIBUTING.md`. Code of conduct: `.github/CODE_OF_CONDUCT.md`. Security disclosures: `SECURITY.md`.

## License

Apache-2.0.
