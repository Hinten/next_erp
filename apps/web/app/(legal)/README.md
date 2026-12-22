# Delfrance governance — the `(legal)` route group

Public Terms of Use and Privacy Policy in PT-BR, implemented for issue #560 as
the separate `apps/legal` backend and folded into `apps/web` by #2264 (App
Hosting allows 10 backends per region). These pages have no Firebase
dependency, authentication, forms or analytics, and they never mount the ERP's
providers.

```sh
pnpm --filter @delfrance/web dev     # http://localhost:3000/governanca
pnpm --filter @delfrance/web build
```

## Routes and canonical text

- `/governanca`: Governança document directory (web owns `/`).
- `/termos-de-uso`: Terms of Use.
- `/politica-privacidade`: Privacy Policy.
- `/termosdeuso` and `/termo-de-uso`: permanent redirects to Terms of Use.
- `/politicadeprivacidade`: permanent redirect to Privacy Policy.

The redirects live in `apps/web/next.config.ts`. The login screen links to the
two documents on its own origin, in a new tab, so the login form survives. A
path that matches no route gets the app-wide 404 (Next's built-in page, as for
any unknown ERP path), so the group has no `not-found.tsx`: one here would
render only for a `notFound()` thrown inside the group, and nothing throws one.

`apps/web/lib/legal/documents.tsx` is the only canonical text source. The
authored revision is 2026-10-01, a **fixed** `REVISION` constant: update it
whenever the documents change, and never derive it from the clock. **Never copy
text or personal information from either legacy document version.**

Change the text only when a statement in it becomes false. Section 7 of the
Privacy Policy says these pages do not initialize the ERP's authentication
service, so their isolation is a published promise, not a style preference.

## Isolation from the ERP

- `layout.tsx` is a group layout, not a root layout: `<html lang="pt-BR">` and
  `<body>` come from the thin `app/layout.tsx`, which renders only them, the
  metadata and Mantine's inline `ColorSchemeScript` (it reads the saved theme
  from `localStorage`, writes nothing, and styles nothing here).
- The ERP providers (Mantine CSS and theme, notifications, TanStack Query, the
  Firebase auth context) live in `app/ErpProviders.tsx`, mounted only by
  `(auth)/layout.tsx` and `(app)/layout.tsx`.
- `apps/web/eslint.config.mjs` bans Firebase, `@/lib/auth`, `@/lib/firebase`,
  `@/lib/query`, `@mantine/*`, `@tanstack/*`, `next/script` and
  `@next/third-parties` imports from `app/(legal)/**` and `lib/legal/**` (direct
  imports only). The transitive backstop is
  `packages/config-eslint/rules/legal-pages-isolated.test.js`, which also reads
  the stylesheets it reaches: only relative `@import`s, and no `url()` on another
  origin. `apps/web/e2e/legal-publico.smoke.spec.ts` checks the served pages: no
  request to another origin, no Mantine stylesheet, and nothing stored (IndexedDB,
  Web Storage, Cache Storage, service workers, cookies).
- `legal.css` scopes every selector under `.legal-root`, the wrapper the layout
  renders. What used to style `:root` and `body` sits on that wrapper, plus
  `body:has(.legal-root)` for the body margin and the canvas colour.

## Public configuration — read at BUILD

| Variable                | Backend / timing | Purpose                                |
| ----------------------- | ---------------- | -------------------------------------- |
| `LEGAL_CONTROLLER_NAME` | web / build      | Controller's name or legal entity name |
| `LEGAL_CONTROLLER_CNPJ` | web / build      | Controller's public CNPJ               |
| `LEGAL_PRIVACY_EMAIL`   | web / build      | Public privacy contact                 |

The pages are Server Components **prerendered at `next build`**, and each page
exports `dynamic = 'error'`, so a dynamic API (`cookies()`, `headers()`,
`connection()`, …) fails the build instead of silently making the page
per-request. They read the three values through
`readLegalConfig(process.env)` (`apps/web/lib/legal/config.ts`) while being
prerendered, so the values must be available to the web backend **at build**:
a runtime-only value is never seen, and changing one needs a web rebuild and
rollout, not a restart. They are public information — configure them as plain
environment values, never as secrets. Locally, `next dev` renders every request
afresh, but the values come from the root `.env.local`, which `dotenv` reads
once when `pnpm dev` starts: restart it after editing them (text and code
changes still show on reload).

Whitespace-only values count as missing. With `NODE_ENV=development`, each
missing variable is identified in a visible configuration notice. With
`NODE_ENV=production` (every `next build`), missing fields are omitted
independently, and a completely empty identification block is removed. Test mode
does not show debug notices.

## Content and legal references

The documents describe the actual ERP features and distinguish them from these
public pages. Integrations and AI are conditional on use. No automatic consent,
absolute security promise, blanket liability exclusion or restriction of the
Apache-2.0 software license is introduced.

- [LGPD, especially arts. 6–9, 16, 18–20, 33 and 46–48](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm).
- [ANPD: data subjects and controller/operator roles](https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados).
- [ANPD: cookies and personal data protection](https://www.gov.br/anpd/pt-br/centrais-de-conteudo/materiais-educativos-e-publicacoes/guia_orientativo_cookies_e_protecao_de_dados_pessoais).
- [ANPD Resolution 19/2024: international transfers](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024).
- [ANPD: security incident communication](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis).

The requested production omission does not fulfill the controller identification
and contact duties in LGPD art. 9. The organization must supply current identity,
contact and operational information and assess the actual legal bases, retention
and transfer safeguards before treating publication as complete compliance.
The privacy contact is not presented as a formally appointed DPO.

## Tests

Vitest, in the web workspace (`pnpm --filter @delfrance/web test`), each file
under `// @vitest-environment node` and rendering with `react-dom/server`:

- `_components/LegalDocument.test.tsx` — document rendering, production
  omission, development notices, escaping, and the layout's navigation.
- `public-pages.test.tsx` — each page renders the environment it is given,
  exports `dynamic = 'error'`, and the legacy paths redirect.
- `apps/web/lib/legal/config.test.ts` — `readLegalConfig` semantics.

No network, Firebase credentials or fixtures. Hosting and the actual
controller/contact values are configured by a human; this code deploys nothing.
