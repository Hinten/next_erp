import base, { baseRestrictedImportPaths, prettier, typeAware } from '@delfrance/config-eslint';
import react from '@delfrance/config-eslint/react';
import next from 'eslint-config-next';

/**
 * Every `no-restricted-imports` path this app enforces.
 *
 * ⚠️ Hoisted to a const because flat config replaces this rule by NAME, not by
 * entry: the scoped block below re-declares it to add the `firebase-admin`
 * pattern, and without spreading this list that block would silently switch the
 * NF-e and raw-Firestore-ref bans back off for `app/`, `lib/` and `components/`
 * — the exact surface they exist to protect.
 */
const restrictedImportPaths = [
  {
    // The root `@delfrance/integrations-nfe` specifier pulls server-only
    // modules (soap, node-forge, fs) that break the browser bundle. apps/web
    // must import from the `/http-provider` subpath instead, which exposes only
    // the typed HTTP client + error classes. See
    // `packages/integrations/nfe/CLAUDE.md` (Subpath exports).
    name: '@delfrance/integrations-nfe',
    message:
      'Use `@delfrance/integrations-nfe/http-provider` — the root specifier pulls server-only modules (soap, node-forge, fs) that break the browser bundle.',
  },
  {
    // Raw collection()/doc()/collectionGroup() build references WITHOUT the Zod
    // converter, so writes skip schema.parse() and lose type-checking. Get refs
    // from a defineCollection() handle instead, which pairs the path with its
    // schema and validates.
    name: 'firebase/firestore',
    importNames: ['collection', 'doc', 'collectionGroup'],
    message:
      'Do not build raw Firestore refs. Use a defineCollection() handle: `xCollection.ref(db, ctx)` / `xCollection.docRef(db, ctx, id)` (apps/web/lib/data/*), or `groupQuery(db, id, xCollection.converter)` from @delfrance/data for collection groups.',
  },
  // The base block's Cloud Storage ban, spread rather than re-typed. It used to
  // be a hand-copied duplicate here, and the five sibling backends that copied
  // nothing lost the ban entirely.
  ...baseRestrictedImportPaths,
];

/**
 * The `no-restricted-imports` patterns every file of APP code gets (the block
 * scoped to `app/`, `lib/`, `components/` below). Hoisted for the same reason as
 * `restrictedImportPaths`: the `(legal)` block narrows the rule further, which
 * REPLACES its value for those files, so it must restate these by reference.
 */
const appRestrictedImportPatterns = [
  {
    group: ['firebase-admin', 'firebase-admin/*'],
    message:
      'The Firebase Admin SDK must never reach the browser bundle. apps/web is client-first: read and write with the client SDK through a defineCollection() handle, and put server compute in the API-only sibling app for that channel or in apps/functions.',
  },
];

/**
 * What the public `(legal)` pages may never import (#2264).
 *
 * The Privacy Policy (section 7) tells the public these pages "não inicializam
 * o serviço de autenticação do ERP", and they are prerendered static HTML with
 * their own scoped stylesheet; the same section says they carry no analytics
 * tools. So an import of the Firebase SDK, the ERP's auth, firebase or query
 * modules, `ErpProviders`, Mantine or TanStack — or a workspace package that
 * carries one of them, or a third-party script loader — makes the published
 * text false or leaks the ERP's global CSS onto them. Direct imports only: the
 * transitive backstop is `packages/config-eslint/rules/legal-pages-isolated.test.js`.
 */
const LEGAL_ISOLATION_MESSAGE =
  'The public (legal) pages must not load the ERP or third-party scripts: no Firebase, auth, query, ErpProviders, Mantine, TanStack, next/script or @next/third-parties — the Privacy Policy (section 7) states that these pages have no analytics tools and do not initialize the ERP authentication service. See apps/web/app/(legal)/README.md.';
const legalIsolationPatterns = [
  {
    group: [
      'firebase',
      'firebase/*',
      '@mantine/*',
      '@tanstack/*',
      '@delfrance/auth',
      '@delfrance/auth/*',
      '@delfrance/data',
      '@delfrance/data/*',
      '@delfrance/storage',
      '@delfrance/storage/*',
      '@delfrance/ui',
      '@delfrance/ui/*',
      '@/lib/auth',
      '@/lib/auth/*',
      '@/lib/firebase',
      '@/lib/firebase/*',
      '@/lib/query',
      '@/lib/query/*',
      '@/app/ErpProviders',
      '@/app/MantineAppProvider',
      // How a tag manager or analytics snippet usually arrives in Next.
      'next/script',
      '@next/third-parties',
      '@next/third-parties/*',
    ],
    message: LEGAL_ISOLATION_MESSAGE,
  },
  {
    // The same modules spelled relatively — `../../../lib/auth` from a page,
    // `../auth` from `lib/legal/`, `../ErpProviders` from the group layout,
    // `../../app/ErpProviders` from `lib/legal/`.
    regex:
      '^\\.\\.?/(?:\\.\\./)*(?:(?:lib/)?(?:auth|firebase|query)|(?:app/)?(?:ErpProviders|MantineAppProvider))(?:/|$)',
    message: LEGAL_ISOLATION_MESSAGE,
  },
];

const config = [
  ...base,
  ...react,
  ...next,
  // registerPlugin: false — eslint-config-next already registers @typescript-eslint.
  ...typeAware(import.meta.dirname, { registerPlugin: false }),
  {
    rules: {
      // React Compiler-aware rules from eslint-plugin-react-hooks v7. The
      // project doesn't enable React Compiler yet; keep these as advisory
      // warnings instead of errors so existing patterns don't block CI.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',

      'no-restricted-imports': ['error', { paths: restrictedImportPaths }],
    },
  },

  // `firebase-admin` must never reach the browser bundle. apps/web is
  // client-first (root `CLAUDE.md` rule 5, `apps/web/CLAUDE.md` rule 1): server
  // compute belongs to the API-only sibling apps and `apps/functions`, and
  // security lives in Firestore rules rather than in a server surface here.
  //
  // Zero violations today, which is why this is `error` rather than a ratchet —
  // but nothing enforced it, and the failure is the silent kind: importing it
  // typechecks, lints and builds, and simply ships the Admin SDK to the browser.
  // Same shape as the `ai-root-entry-browser-safe` backstop.
  //
  // ⚠️ Scoped to APP code, and it must re-spread `restrictedImportPaths`:
  // `e2e/**` legitimately drives Firestore through the Admin SDK in its helpers
  // and in `pedidos-estado.staging.e2e.spec.ts` (Node under Playwright, never
  // bundled), so the ban cannot be global — and a block that narrows the rule
  // replaces its whole value for the files it matches.
  {
    files: ['app/**/*.{ts,tsx}', 'lib/**/*.{ts,tsx}', 'components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: restrictedImportPaths, patterns: appRestrictedImportPatterns },
      ],
    },
  },

  // The public `(legal)` pages: see `legalIsolationPatterns` above. ⚠️ This
  // block REPLACES the rule for these files, so it restates every path and
  // pattern the app block above applies to them, by reference — never by copy.
  {
    files: ['app/(legal)/**/*.{ts,tsx,js,jsx,mjs,cjs}', 'lib/legal/**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: restrictedImportPaths,
          patterns: [...appRestrictedImportPatterns, ...legalIsolationPatterns],
        },
      ],
    },
  },
  // eslint-config-prettier LAST — disables stylistic rules that conflict with
  // Prettier (formatting is owned by `prettier.config.mjs` / `pnpm format`).
  prettier,
];

export default config;
