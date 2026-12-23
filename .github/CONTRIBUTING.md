# Contributing

Thanks for considering a contribution. This monorepo is in active development; expect rough edges.

## Development setup

Prerequisites:

- Node 24 (the major in `.nvmrc`)
- pnpm — run `corepack enable` once and the right version is fetched for you.
  It is pinned by `packageManager` in `package.json` (the single source of
  truth), so there is no need to install pnpm globally.
- A Firebase project for testing (your own; the maintainers' staging project is reserved for CI)

```bash
pnpm install
cat .env.example .env.secrets.example > .env.local   # ONE root template SET (config + secrets) — fill in
pnpm dev
```

`apps/web`'s `dev`/`build`/`start` scripts load this root `.env.local` via
`dotenv-cli`; there is no per-app `.env` file.

## Workflow

1. Open an issue describing the change before large work.
2. Branch off `main`. Use `feat/`, `fix/`, `refactor/`, `docs/` prefixes.
3. Run `pnpm turbo run lint typecheck test` before pushing.
4. Follow Conventional Commits (`feat:`, `fix:`, `refactor:`, `feat(integrations):`, …).
5. PRs require all CI checks green and one maintainer review.

## Code style

- Text files use LF on every platform. `.gitattributes` overrides Git for
  Windows' `core.autocrlf=true` to match Prettier and EditorConfig; binary files
  and the vendored CRLF Consulta Cadastro XSDs retain their original bytes.
- After updating an existing Windows checkout, run
  `node packages/config-eslint/normalize-line-endings.mjs`, then `pnpm format:check`. The repair
  replaces only CRLF bytes in tracked files already stored as LF and governed
  by `eol=lf`. It preserves local edits and the index, skips symlinks and
  credential files, and never touches untracked files. Adding Git attributes
  alone does not rewrite files already on disk; `git add --renormalize` only
  updates the index. No global Git configuration change is needed.
- TypeScript strict — no `any`, no `as` casts without comment, no `// @ts-ignore`.
- React 19. **`apps/web` is client-first** (per ADR-0002): default to `'use client'`. Server Components, Server Actions, route handlers, and middleware are exceptions that need PR justification. The three standing exceptions are the thin root `app/layout.tsx` (Next requires `metadata` there), the public Terms of Use / Privacy Policy in `app/(legal)/` — Server Components prerendered at build (`export const dynamic = 'error'`) that never import Firebase, auth, TanStack Query or Mantine — and the `app/recuperar-carregamento/route.ts` handler (a cache and site-data reset served outside the client bundle, so it works when that bundle fails). Server compute still never goes in `apps/web`.
- Forms: react-hook-form + Zod via `@hookform/resolvers/zod`.
- Validation at boundaries: route handlers in the channel apps (`apps/<channel>`) and the callables in `apps/functions` `safeParse` Zod schemas.
- Mantine via `Controller` for form inputs.
- No barrel re-exports across package boundaries (slows tree-shaking).

## Testing

- Unit/component: Vitest + React Testing Library.
- Integration / e2e: Playwright against your Firebase project (or the maintainers' staging project for CI).
- No Firebase emulators — they are unstable for our use case. Use a real project.

Commands:

```bash
pnpm turbo run test                     # unit/component (Vitest) — no env needed
pnpm turbo run lint typecheck build     # no env needed
pnpm --filter @delfrance/web test:e2e   # Playwright e2e
```

Unit tests, lint, typecheck and build run with nothing but `pnpm install`.
The e2e suite additionally needs the Firebase env vars in the root
`.env.local`, a service-account key, and the Playwright browser installed
(`pnpm --filter @delfrance/web exec playwright install chromium`). See the
[Running tests](apps/docs/src/content/docs/getting-started/running-tests.md)
guide for the full walkthrough.

## Adding an integration (marketplace / payment / freight / fiscal)

⚠️ **None of them is a plugin — there is no plugin system.** Start at
`apps/docs/src/content/docs/guides/integration-authoring.md`, which routes each case.
In short: a marketplace is one App Hosting backend (`apps/<channel>`) declared by a
row in `MARKETPLACE_TIPO_CAPS` — see ADR 0015 and the `marketplace-integration`
skill; a freight provider is a `FREIGHT_TIPO_CAPS` row plus a provider module — see
the `freight-integrations` skill; a payment provider mirrors `apps/mercado-pago` (a
functions codebase, not an App Hosting backend), following the procedure on
`tipoIntegracaoPgtoSchema`; fiscal behaviour lives in
`packages/integrations/nfe` paired with `apps/nfe`.

Five plugin contracts were declared here over time and all five were deleted —
`FreightProvider` (#262), `MarketplaceChannel` (#815), `PaymentGateway` (#1429),
`TaxProvider` and `InvoiceProvider` (#1444) — because a registry interface in
`packages/core` cannot express work that needs Firestore, Storage and a token
refresher. `@delfrance/plugin-sdk` and `PluginRegistry` went with them.

## Reporting security issues

Do **not** open a public issue. See `SECURITY.md`.
