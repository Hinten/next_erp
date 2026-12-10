---
title: 0002 — apps/web is client-first
description: Default to 'use client' to keep server compute minimal and reduce cost.
---

:::note[Amended — 2026-12-03 (#2264)]
`apps/web` now also serves the **public** Terms of Use and Privacy Policy, as static
Server Components in the `app/(legal)/` route group. That is an explicit, bounded
exception to "no SEO, no public crawling" below — see the **Amendment** section at the
end.
:::

## Context

The internal ERP is behind authentication. No SEO. No public crawling. Most data is consumed via real-time `onSnapshot`, not initial server fetches. Firebase App Hosting bills compute time.

## Decision

In `apps/web`:

- Default to `'use client'` for all pages and components.
- No `middleware.ts`. Auth guard is `useRequireAuth()` (`onAuthStateChanged` + redirect).
- Server Actions, route handlers, and Server Components are **opt-in only with PR justification**.
- All Firestore reads/writes happen client-side via the JS SDK + TanStack Query for one-shot; custom `useSnapshot` hooks for real-time.

`apps/integrations` keeps server runtime since webhooks require it. (Retired 2026-12-03, #2264, into the per-channel backends and `apps/functions` callables.)

## Consequences

Easier:
- Server compute on `apps/web` is near-zero (only serves shell + bundle).
- No middleware/session-cookie machinery.
- Real-time fits naturally with the SDK on the client.

Harder:
- Initial bundle larger than RSC. Mitigated via Next.js dynamic imports per route + Mantine tree-shaking.
- Brief auth flicker on first load. Mitigated by Firebase IndexedDB persistence + skeleton in shell.
- Lose server-side route protection. Acceptable: Firestore rules are the security boundary; client guard is UX.

## Alternatives considered

- **RSC default**: higher compute cost, complexity for negligible benefit on this app.
- **Static export (`output: 'export'`)**: zero compute but loses Server Actions/route handlers entirely if we ever want them.
- **Hybrid (static default, SSR per route)**: more configuration burden than warranted.

## Amendment — 2026-12-03: public legal pages (#2264)

App Hosting allows **10 backends per region**, and that quota cannot be raised
(`NOT_SUPPORTED`, measured 2026-12-01). To fit every backend in one region,
`apps/integrations` was retired and `apps/legal` — the public PT-BR Terms of Use and
Privacy Policy (#560) — was folded into `apps/web` as the `app/(legal)/` route group
(`/governanca`, `/termos-de-uso`, `/politica-privacidade`).

Those pages are public and meant to be crawled, so the Context's "no SEO, no public
crawling" does not hold for them, and they are Server Components. The exception is
bounded so that the rest of this decision still stands:

- **Prerendered at build.** Every page exports `dynamic = 'error'`, so a dynamic API
  fails `next build` instead of quietly making the page per-request. The three
  `LEGAL_*` identity values are read at build, so changing one is a web rebuild, not
  a restart. What `apps/web` serves there is static HTML: its server compute stays
  near-zero.
- **Isolated from the ERP providers.** The root `app/layout.tsx` is thin — `<html>`,
  `<head>` with Mantine's inline color-scheme script, `<body>` and the generic
  metadata. Mantine, Notifications, TanStack Query and the Firebase `AuthProvider`
  live in one client component mounted only by the `(auth)` and `(app)` layouts, so
  the legal pages never initialise the ERP's authentication service — which the
  Privacy Policy itself states. Guarded by an ESLint import block in `apps/web`,
  `packages/config-eslint/rules/legal-pages-isolated.test.js` and
  `apps/web/e2e/legal-publico.smoke.spec.ts`.
- **Not a precedent.** The rest of `apps/web` stays client-first: a new Server
  Component, Server Action or route handler still needs PR justification, and server
  compute still belongs in the channel apps and `apps/functions`.

Cost accepted: the providers now remount when navigation crosses the `(auth)` ↔
`(app)` boundary (login → `/inicio`), since each group mounts its own copy.

## Amendment — 2026-12-10: the load-recovery route handler (#2368)

The root `error.tsx` and `global-error.tsx` boundaries offer a way out of a broken
load: `app/recuperar-carregamento/route.ts`. It has to be a route handler, not a page,
because what failed may be the Next client bundle itself, and a page would need that
bundle to render. `GET` returns a standalone confirmation page with no script; a
same-origin `POST` (checked through `Sec-Fetch-Site`, otherwise `403`) returns
`Clear-Site-Data: "cache", "storage"` and one CSP-hashed script that clears
`sessionStorage` and returns to the sanitised path it came from. On the server it
only checks that header and sanitises the return path; it imports neither Firebase
nor auth and touches no data, so server compute stays near-zero. A successful `POST`
signs the operator out, since `"storage"` clears the IndexedDB that holds the Firebase
Auth session. It is the third standing exception, and like the legal pages it is not
a precedent.

## Status

Accepted. Amended 2026-12-03 (#2264): the public static `app/(legal)/` pages. Amended
2026-12-10 (#2368): the load-recovery route handler.
