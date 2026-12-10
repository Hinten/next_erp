# apps/web — CLAUDE.md

Internal ERP UI. **Client-first.**

## Rules specific to this app

1. **Default to `'use client'`**. The ERP is behind auth, no SEO, no indexing. Server runtime exists (Firebase App Hosting) but only serves the shell + static bundle. Server Components/Actions/route handlers are exceptions that need PR justification. Two standing exceptions, neither of which fetches data or runs logic on the server: the **thin root `app/layout.tsx`** (a Server Component because Next requires `export const metadata` there — it renders only `<html>`, `<head>` with `ColorSchemeScript`, which `e2e/login.smoke.spec.ts` needs inline, and `<body>`), and the **public static `app/(legal)/` group** (rule 10) — the one surface here meant to be public and crawlable. Server **compute** still never lands in this app: it belongs in the API-only sibling apps and `apps/functions`.
2. **No `middleware.ts`**. Auth guard is `useRequireAuth()` from `lib/auth/`. The hook listens to `onAuthStateChanged` and redirects to `/login` if user is null. Loading flicker is mitigated by Firebase's IndexedDB persistence.
3. **Reads/writes go directly to Firebase JS SDK** from client components. Wrap one-shot reads in TanStack Query (`useQuery`); wrap real-time in custom hooks built on `onSnapshot`. **Partial updates go through the collection handle's `merge()`** (`defineCollection`), never `setDoc(docRef, patch, { merge: true })` on a converted ref — the converter full-parses the patch, so schema defaults fill in and the merge mask overwrites the stored sibling fields. A `merge()` is last-write-wins, and this app is never the only writer (every webhook handler, Cloud Functions trigger and second operator tab touches the same docs) — apply root `CLAUDE.md` Critical rule 7 / ADR 0011. Note the client SDK has `increment`/`arrayUnion` but **no** `FieldValue.maximum`/`minimum` and **no** `lastUpdateTime` precondition, so tier 1 is unreachable here: a browser write that must not lose either goes through a callable in `apps/functions` or surfaces the conflict to the operator (tier 3).
4. **Forms**: react-hook-form + Zod resolver. Mantine inputs via `Controller`. With `@hookform/resolvers` v5 + Zod v4, schemas whose input/output types differ (e.g. fields with `.default()`) need the 3-generic `useForm<Input, Context, Output>` form so the resolver and `handleSubmit` callback line up. For standard list/detail/create screens prefer `TableView` / `ObjectView` from `@delfrance/ui` (derived from the Zod schema, organized into tabs via the `sections` prop and overridden per-field via the `fields` prop — see `app/(app)/produtos/` for a multi-tab example). Write a custom form only when the generics don't fit.
5. **Permissions**: `usePermission(0b00001000n)` (BigInt literal — claims are encoded as BigInt strings to dodge the JS 53-bit number limit).
6. **This app is SINGLE-TENANT — no query filters by tenant, and none should start.** ADR 0016 closed the multi-tenancy question (issue #14) as won't-fix: there is one tenant, no per-document `grupoEconomico` field, no path prefix, no second database. `useTenant()` reads the `grupoEconomico` custom claim and `useGrupoEconomico()` subscribes to `grupoEconomico/<claim>`, but the **only** thing either feeds is the `TenantBadge` header display and the configurações card — the surface is vestigial and deliberately kept, not a scoping mechanism. ⚠️ This line used to read *"All queries filter by it"*, which had been **false** since the User+Cargo review PR stripped the field: `cargos`/`usuarios` are unfiltered, the `callerGE` check in the admin users endpoints is gone, and the single generated rule (`EXTRA_MATCH_BLOCKS` → `match /grupoEconomico/{grupoId}`) only lets you read your **own** tenant doc. Access control here is permission bits in Firestore rules and nothing else. A second tenant needs a **new ADR before any code**, not a filter added by hand.
7. **Staged deletion in editors**: destructive removal of items inside an editor (array fields, sub-records) is **never immediate**. Clicking delete **marks** the item — keep it visible with a clear cue (dimmed / "Será excluída") and an **undo** affordance — and apply the removal **only when the parent record is saved**. Mechanism: mark items in-place with `DELETE_MARK` and wire the field's `FieldConfig.prepareForSave = stripMarkedForDeletion` (both from `@delfrance/ui`); `ObjectView` runs `prepareForSave` at save time. See `components/photo-manager/PhotoManager.tsx` (the owner-agnostic gallery used by produtos + medidas) for the reference implementation.
8. **e2e specs assert a BEHAVIOUR, never a DEPLOYMENT STATE.** The tell: if a test's *name* has to explain what is or is not deployed, it is the wrong test. It will pass right up until the deployment changes, then fail on **every** PR. `produto-preco.cadastros.e2e.spec.ts` once held `'shows the empty state in the cost-history modal (no trigger deployed on staging)'`; the day the `storage` codebase shipped `onProdutoChanged` (#308) the modal grew rows, and that assertion was dead — `5c682b5d` deleted it, but not before it cost PR #719 a full investigation. Assert what the code does; when you need the real trigger output, assert it deterministically in the **emulator lane** (`*.emulator.e2e.spec.ts`), which owns its own backend. Staging specs must also tolerate rows written by whichever concurrent spec touched the same doc. Enforced by `e2e/spec-conventions.test.ts` (Vitest, runs in `ci.yml`), which greps spec titles for deployment-fact phrasing.
9. **Component tests render through `MantineTestProvider`, never a hand-written `<MantineProvider>`.** Import it from `@/lib/testing/mantine` (`../testing/mantine` in `packages/ui`) and drop it wherever the bare provider used to sit — the outer element of a `render()`, a `wrapper:` option, inside a local `Host`/`Harness`, or in a `rerender()`. Nesting with `QueryClientProvider` stays exactly as each test had it. The prop had drifted onto 33 of 56 files here and off the other 23, and the drift **hid** the real bug: `env="test"` was believed to disable Mantine's transition timer and **does not** — `Transition` calls `useTransition` *before* its `env === 'test'` early return, so the timer fired after jsdom teardown and reported `ReferenceError: window is not defined` from `Timeout._onTimeout` **with every test green**, costing #1025 and #1089 an investigation each. What actually stops it is `vitest.setup.ts`, which sets `DEFAULT_THEME.respectReducedMotion = true` and answers `matchMedia('(prefers-reduced-motion: reduce)')` with `matches: true` — together these force every transition duration to 0 and the synchronous branch, so no timer is ever scheduled. `env="test"` only normalises rendering (overlays inline instead of portalled, no `<Activity>`). Both facts are pinned by `lib/testing/mantine-transitions.test.tsx` — the one documented exemption, since `env="test"` would make its assertion vacuous — and enforced across both workspaces by `packages/config-eslint/rules/mantine-test-provider.test.js`. See #1150.
10. **`app/(legal)/` never imports Firebase, auth, query, Mantine or a script loader.** It holds the public PT-BR Governança index, Terms of Use and Privacy Policy (`/governanca`, `/termos-de-uso`, `/politica-privacidade`), folded in from the retired `apps/legal` (#2264). Its pages are Server Components **prerendered at `next build`**, each with `export const dynamic = 'error'`, so a dynamic API (`cookies()`, `headers()`, `connection()`, …) fails the build instead of silently turning the page per-request. The three `LEGAL_*` values are therefore read at **build** through `readLegalConfig(process.env)` (`lib/legal/`): changing one needs a web rebuild and rollout. The group has its own layout — not a root layout, no `<html>`/`<body>` — and a `legal.css` with every selector scoped under its wrapper's `.legal-root` class. The ERP providers live in the `ErpProviders` client component, mounted only by `(auth)/layout.tsx` and `(app)/layout.tsx`, so these pages never initialise the ERP's authentication service (the root's inline `ColorSchemeScript` still reaches them, and boots nothing) — which the Privacy Policy (section 7) **states**: an import that breaks the isolation makes the published text false. Three guards: an ESLint block in `eslint.config.mjs`, `packages/config-eslint/rules/legal-pages-isolated.test.js`, and `e2e/legal-publico.smoke.spec.ts` (served pages: no other origin, no Mantine CSS, nothing stored). A URL that matches no route gets the app-wide 404, so the group has no `not-found.tsx`. The legal-text rules (fixed revision date, no personal data from the legacy documents, blank-means-missing env semantics) are in `app/(legal)/README.md`.

## Structure

```
app/
  layout.tsx              THIN root: <html>/<head> ColorSchemeScript/<body> + metadata — no providers, no Mantine CSS
  ErpProviders.tsx        'use client': Mantine CSS + MantineAppProvider + Notifications + QueryProvider + AuthProvider
  (auth)/
    layout.tsx            <ErpProviders> (providers remount crossing (auth) ↔ (app) — accepted)
    page.tsx              /  → redirects to /inicio (logged in) or /login
    login/page.tsx        signInWithEmailAndPassword
    recuperar/page.tsx    sendPasswordResetEmail
  (legal)/                PUBLIC + static, NO ERP providers (rule 10); rules in README.md
    layout.tsx            group layout (not a root): skip link, header, footer, title "%s | Delfrance"
    legal.css             every selector scoped under .legal-root (the layout's wrapper)
    governanca/ termos-de-uso/ politica-privacidade/   prerendered, dynamic = 'error'
    _components/          LegalDocument, LegalIdentity
  (app)/
    layout.tsx            <ErpProviders> + useRequireAuth + AppShell sidebar/header
    inicio/page.tsx       Dashboard placeholder
    clientes/             Phase 1
    produtos/             Phase 3
    pedidos/              Phase 3
    pagamentos/           Phase 3
    nfe/                  exportar/ + comunicacoes/ only — no /nfe index (a pedido's NF-e is the /pedidos NF column); emission lives in apps/nfe
    chat/                 Phase 4 — THE unified inbox (all channels)
    whatsapp/             redirect stubs → /chat (inbox unified there)
    canais/               Phase 5
    relatorios/           Phase 3
    configuracoes/        Phase 2+
lib/
  firebase/client.ts      Singletons: getFirebaseApp, getFirebaseAuth, getFirebaseFirestore
  auth/                   AuthProvider, useAuth, useRequireAuth, useTenant, usePermission
  query/QueryProvider.tsx TanStack Query provider
  legal/                  documents.tsx (canonical legal text, fixed REVISION) + config.ts (readLegalConfig)
```

## Dev

```bash
cd ../.. && cat .env.example .env.secrets.example > .env.local && cd apps/web   # ONE root template set (#730) — fill in Firebase config
pnpm dev                           # run ALL apps in parallel from the repo root
```

`pnpm dev` at the root starts all apps, including web (:3000) and docs (:3003); web itself serves the legal pages (`/governanca`, `/termos-de-uso`, `/politica-privacidade`). The admin screens (users, cargos) and the product assistant need no extra dev server: they call the access callables `lerAcesso` / `comandarAcesso` / `criarUsuarioAcesso` (`apps/functions/src/access/accessApi.ts`) and the assistant's `*ProdutoAssistente` (`apps/functions/src/produtos/assistente/`) of the `storage` Functions codebase in `NEXT_PUBLIC_FUNCTIONS_REGION`, through the one transport `lib/firebase/callable.ts`, so `pnpm --filter @delfrance/web dev` against staging needs that codebase deployed there with `http://localhost:3000` in its `ALLOWED_ADMIN_ORIGINS` (`apps/functions/DEPLOY.md`), or every such call fails its CORS preflight. The emulator e2e lane serves the callables from source, where the emulator's `enableCors` reflects any origin (the allow-list itself is tested only by `accessApi.test.ts` and `assistente.test.ts`). The login screen links to `/termos-de-uso` and `/politica-privacidade` on its own origin.

## Deploy

Firebase App Hosting. Site: configured per-deployment (e.g. `app-<your-org>`). Config: `apphosting.yaml` here. Secrets via Firebase console (Cloud Secret Manager). The three `LEGAL_*` values are plain public env, not secrets, and must be available at **build** (rule 10).
