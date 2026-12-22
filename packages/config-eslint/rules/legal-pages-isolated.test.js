import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Repo invariant: the public legal pages in `apps/web` never reach the ERP's
 * authentication or data stack, at any depth.
 *
 * #2264 folded `apps/legal` (Termos de Uso, Política de Privacidade) into
 * `apps/web` as the static `app/(legal)/` route group, to free an App Hosting
 * backend. The Privacy Policy (section 7, `apps/web/lib/legal/documents.tsx`)
 * tells every reader that these pages do not initialize the ERP's
 * authentication service. As a separate app that was true by construction:
 * `apps/legal` had no Firebase dependency at all. Inside `apps/web` it holds
 * only because of what the group's modules happen to import, in an app where
 * Firebase Auth, the persistent Firestore cache and TanStack Query are one
 * import away.
 *
 * ## Why this is a test and not a lint rule
 *
 * Same reason as `ai-root-entry-browser-safe.test.js`: the invariant is
 * TRANSITIVE. A legal component that imports a harmless-looking helper, which
 * imports `@/lib/auth`, breaks the promise without any line in `app/(legal)/`
 * naming Firebase, and ESLint sees one file at a time. Nothing else fails
 * either: the change typechecks, lints and builds, and the page looks exactly
 * the same. It just opens `firebaseLocalStorageDb` in the reader's browser
 * while the text on screen says it does not. The browser half of this guard is
 * `apps/web/e2e/legal-publico.smoke.spec.ts`, which inspects the storage; this
 * half catches the import before anything is built.
 *
 * ## What is walked
 *
 * Every non-test code file under `app/(legal)/`, plus every file Next wraps
 * AROUND all routes: the root `app/layout.tsx` (kept thin on purpose, because
 * the ERP providers moved to the `(auth)` and `(app)` layouts), any root-level
 * `template`/`loading`/`error`/`not-found`/`global-error`/`default` boundary,
 * every code file of a root parallel-route slot (`app/@<slot>/`, which the
 * root layout renders beside every page), and `instrumentation-client`.
 * Relative and tsconfig-alias (`@/…`) imports are followed inside `apps/web`;
 * bare package specifiers are checked against the lists below.
 *
 * Stylesheets the walk reaches are read too: a relative `@import` is followed,
 * any other `@import` (a package such as Mantine's, or another origin) is
 * refused, and so is a `url()` on another origin — a CDN font sends every
 * reader's request to a third party, which no import walk of the code shows.
 *
 * ⚠️ Workspace packages (`@delfrance/*`) are refused rather than walked, unless
 * listed in `WORKSPACE_PACKAGES_ALLOWED`. The walk stops at a package boundary,
 * and `@delfrance/ui`, `@delfrance/data` and `@delfrance/storage` depend on
 * `firebase`, so "the walk saw nothing past this import" would be a false
 * all-clear. This is deliberately stricter than the `(legal)` ESLint block in
 * `apps/web/eslint.config.mjs`, which names only the packages that carry
 * Firebase today: a package that gains the dependency later passes that list
 * silently, and fails this one.
 *
 * ⚠️ Comments are scanned too, like the sibling guard does. A comment that
 * quotes an import specifier (`from 'firebase/auth'`) reads as an import; drop
 * the quotes rather than weakening the scan.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const WEB = resolve(repoRoot, 'apps/web');

/** `import … from 'x'`, `export … from 'x'`, `import 'x'` and `import('x')`. */
const SPECIFIER = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

/** `@import 'x'`, `@import "x"` and `@import url(x)` in a stylesheet. */
const CSS_IMPORT = /@import\s+(?:url\(\s*)?['"]?([^'"()\s;]+)/g;
/** A whole `@import …;` statement, removed before `url()` is scanned. */
const CSS_IMPORT_STATEMENT = /@import[^;]*;?/g;
/** Every `url(x)` in a stylesheet, quoted or not. */
const CSS_URL = /\burl\(\s*['"]?([^'"()\s]+)/g;
/** A reference that leaves the page's origin: `//host`, or any scheme but `data:`. */
const OFF_ORIGIN = /^(?:\/\/|(?!data:)[a-z][a-z0-9+.-]*:)/i;

const CODE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Root-level files Next composes around EVERY route, including `(legal)`. */
const ROOT_BOUNDARIES = [
  'template',
  'loading',
  'error',
  'not-found',
  'global-error',
  'global-not-found',
  'forbidden',
  'unauthorized',
  'default',
];

/**
 * Workspace packages a public page may import. Empty on purpose: nothing needs
 * one today. Adding an entry means you checked that the package, and every
 * package IT depends on, reaches no Firebase, TanStack or Mantine module, and
 * that nobody will add one there later without re-reading this list.
 */
const WORKSPACE_PACKAGES_ALLOWED = [];

/** Bare packages nothing reachable from a public page may import, and why. */
const FORBIDDEN_PACKAGES = [
  [
    (s) => s === 'firebase' || s.startsWith('firebase/') || s.startsWith('@firebase/'),
    'the Firebase client SDK',
  ],
  [(s) => s.startsWith('firebase-'), 'a server-side Firebase SDK'],
  [(s) => s.startsWith('@tanstack/'), "TanStack Query, the ERP's data layer"],
  [
    (s) =>
      s === 'next/script' || s === '@next/third-parties' || s.startsWith('@next/third-parties/'),
    'a third-party script loader — section 7 also says these pages carry no analytics tools',
  ],
  [
    (s) =>
      s.startsWith('@delfrance/') &&
      !WORKSPACE_PACKAGES_ALLOWED.some((p) => s === p || s.startsWith(`${p}/`)),
    'a workspace package, which this walk cannot see into (@delfrance/ui, ' +
      '@delfrance/data and @delfrance/storage depend on firebase); if it is truly ' +
      'Firebase-free at every depth, add it to WORKSPACE_PACKAGES_ALLOWED',
  ],
];

/** `apps/web` modules that ARE the ERP's session and data stack. */
const FORBIDDEN_LOCAL = ['lib/auth', 'lib/firebase', 'lib/query'];

/** The only Mantine bindings the thin root layout may import. */
const ROOT_MANTINE_ALLOWED = ['ColorSchemeScript', 'mantineHtmlProps'];

/** Every `import <clause> from '@mantine/core'` statement, capturing the clause. */
const MANTINE_CORE_IMPORT = /\bimport\s+([^;'"]*?)\s*from\s*['"]@mantine\/core['"]/g;

/** What the final tree must hold; also the walk's anti-vacuity anchors. */
const REQUIRED_LEGAL_ENTRIES = [
  'app/(legal)/layout.tsx',
  'app/(legal)/governanca/page.tsx',
  'app/(legal)/termos-de-uso/page.tsx',
  'app/(legal)/politica-privacidade/page.tsx',
];

const isFile = (p) => existsSync(p) && statSync(p).isFile();
const isCode = (p) => CODE_EXT.some((ext) => p.endsWith(ext));
const isCss = (p) => p.endsWith('.css');
const posix = (p) => p.split(sep).join('/');

function specifiersOf(file) {
  return [...readFileSync(file, 'utf8').matchAll(SPECIFIER)].map((m) => m[1]);
}

/**
 * `compilerOptions.paths` as `{ prefix, target }` pairs. Only the `x/*` → `y/*`
 * shape is understood; anything else throws, so a new alias style fails this
 * guard loudly instead of silently resolving to nothing.
 */
function readAliases(appRoot) {
  const tsconfig = JSON.parse(readFileSync(join(appRoot, 'tsconfig.json'), 'utf8'));
  return Object.entries(tsconfig.compilerOptions?.paths ?? {}).map(([pattern, targets]) => {
    if (!pattern.endsWith('/*') || targets.length !== 1 || !targets[0].endsWith('/*')) {
      throw new Error(
        `legal-pages-isolated: unsupported tsconfig path "${pattern}" — teach readAliases`,
      );
    }
    return { prefix: pattern.slice(0, -1), target: resolve(appRoot, targets[0].slice(0, -1)) };
  });
}

/** The unresolved on-disk base an import points at, or `null` for a bare package. */
function localBase(fromFile, specifier, aliases) {
  if (specifier.startsWith('.')) return resolve(dirname(fromFile), specifier);
  const alias = aliases.find(({ prefix }) => specifier.startsWith(prefix));
  return alias ? resolve(alias.target, specifier.slice(alias.prefix.length)) : null;
}

/** The file a base resolves to: itself (e.g. a `.css`), a code suffix, or an index. */
function resolveFile(base) {
  const candidates = [
    base,
    ...CODE_EXT.map((ext) => `${base}${ext}`),
    ...CODE_EXT.map((ext) => join(base, `index${ext}`)),
  ];
  return candidates.find(isFile) ?? null;
}

function codeFilesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return codeFilesUnder(full);
      return entry.isFile() && isCode(entry.name) && !TEST_FILE.test(entry.name) ? [full] : [];
    })
    .sort();
}

/** Every policed entry that exists. A missing one is the anchor test's business. */
function entriesOf(appRoot) {
  const app = join(appRoot, 'app');
  const firstCode = (base) => CODE_EXT.map((ext) => `${base}${ext}`).find(isFile) ?? null;
  const legalDir = join(app, '(legal)');
  // A root slot is rendered by the root layout beside EVERY page, so all of its
  // code is policed, whether or not the slot matches the current URL.
  const slots = existsSync(app)
    ? readdirSync(app, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('@'))
        .flatMap((entry) => codeFilesUnder(join(app, entry.name)))
    : [];
  return {
    rootLayout: firstCode(join(app, 'layout')),
    wrappers: [
      ...[
        ...ROOT_BOUNDARIES.map((name) => join(app, name)),
        join(appRoot, 'instrumentation-client'),
        join(appRoot, 'src', 'instrumentation-client'),
      ]
        .map(firstCode)
        .filter(Boolean),
      ...slots,
    ],
    legal: existsSync(legalDir) ? codeFilesUnder(legalDir) : [],
  };
}

/**
 * The `@import` and `url()` references of a stylesheet. A relative `@import`
 * gets a `base` so the walk follows it; anything else is judged by `verdict`.
 */
function cssEdgesOf(file) {
  const source = readFileSync(file, 'utf8');
  const imports = [...source.matchAll(CSS_IMPORT)].map(([, spec]) => {
    const base = /^\.\.?\//.test(spec) ? resolve(dirname(file), spec) : null;
    return { from: file, spec, base, target: base && resolveFile(base), css: 'import' };
  });
  const urls = [...source.replace(CSS_IMPORT_STATEMENT, '').matchAll(CSS_URL)].map(([, spec]) => ({
    from: file,
    spec,
    base: null,
    target: null,
    css: 'url',
  }));
  return [...imports, ...urls];
}

/**
 * Breadth-first from `entries`. Returns each reached file's parent (null for an
 * entry), and every import edge seen. A forbidden local module is recorded as an
 * edge but not entered: its own imports would only repeat the same finding.
 */
function walk(entries, appRoot, aliases) {
  const parent = new Map();
  const edges = [];
  const queue = entries.map((file) => [file, null]);
  while (queue.length > 0) {
    const [file, via] = queue.shift();
    if (parent.has(file)) continue;
    parent.set(file, via);
    if (isCss(file)) {
      for (const edge of cssEdgesOf(file)) {
        edges.push(edge);
        if (edge.target) queue.push([edge.target, file]);
      }
      continue;
    }
    if (!isCode(file)) continue; // JSON and other assets are leaves
    for (const spec of specifiersOf(file)) {
      const base = localBase(file, spec, aliases);
      const target = base === null ? null : resolveFile(base);
      const edge = { from: file, spec, base, target };
      edges.push(edge);
      if (target && !forbiddenLocal(appRoot, base)) queue.push([target, file]);
    }
  }
  return { parent, edges };
}

function forbiddenLocal(appRoot, base) {
  const rel = posix(relative(appRoot, base));
  return FORBIDDEN_LOCAL.find((dir) => rel === dir || rel.startsWith(`${dir}/`)) ?? null;
}

/** Why this edge breaks the invariant, or `null`. */
function verdict(edge, appRoot, rootLayout) {
  const { from, spec, base, css } = edge;
  if (css === 'import') {
    return base === null
      ? 'a stylesheet from outside these pages (a package such as Mantine, or another ' +
          'origin) — legal.css styles them alone, so @import only relative files'
      : null;
  }
  if (css === 'url') {
    return OFF_ORIGIN.test(spec)
      ? 'a request to another origin from every public page (a CDN font or image) — ' +
          'serve the asset from this origin'
      : null;
  }
  if (base !== null) {
    const dir = forbiddenLocal(appRoot, base);
    return dir ? `${dir} is the ERP's session and data stack` : null;
  }
  const hit = FORBIDDEN_PACKAGES.find(([matches]) => matches(spec));
  if (hit) return hit[1];
  if (spec.startsWith('@mantine/') && !(from === rootLayout && spec === '@mantine/core')) {
    return (
      'Mantine — the public pages are plain HTML styled by legal.css; Mantine needs the ' +
      'ERP providers and stylesheet, and the root layout may import only ColorSchemeScript ' +
      'and mantineHtmlProps from @mantine/core'
    );
  }
  return null;
}

/** What the root layout takes from `@mantine/core` beyond the two allowed bindings. */
function rootMantineOffences(source) {
  const out = [];
  const reached = [...source.matchAll(SPECIFIER)].filter((m) => m[1] === '@mantine/core').length;
  const clauses = [...source.matchAll(MANTINE_CORE_IMPORT)].map((m) => m[1].trim());
  if (clauses.length !== reached) {
    out.push(
      `@mantine/core reached ${reached - clauses.length} time(s) other than by ` +
        "`import { … } from '@mantine/core'` (a re-export, side-effect or dynamic import)",
    );
  }
  for (const clause of clauses) {
    if (/^type\s/.test(clause)) continue; // erased at build time
    const named = /^\{([^}]*)\}$/.exec(clause);
    if (!named) {
      out.push(`import ${clause} from '@mantine/core' (only named imports)`);
      continue;
    }
    for (const part of named[1].split(',')) {
      const binding = part.trim();
      if (!binding || /^type\s/.test(binding)) continue;
      const name = binding.split(/\s+as\s+/)[0];
      if (!ROOT_MANTINE_ALLOWED.includes(name)) out.push(`{ ${name} } from '@mantine/core'`);
    }
  }
  return out;
}

/** Run the whole check over an app tree rooted at `appRoot`. Never throws on a missing entry. */
function audit(appRoot) {
  const aliases = readAliases(appRoot);
  const { rootLayout, wrappers, legal } = entriesOf(appRoot);
  const entries = [rootLayout, ...wrappers, ...legal].filter(Boolean);
  const { parent, edges } = walk(entries, appRoot, aliases);
  const rel = (file) => posix(relative(appRoot, file));

  const chain = (file) => {
    const hops = [];
    for (let at = file; at !== null; at = parent.get(at) ?? null) hops.unshift(rel(at));
    return hops.join(' → ');
  };

  const offences = [];
  const unresolved = [];
  for (const edge of edges) {
    const why = verdict(edge, appRoot, rootLayout);
    const verb = edge.css === 'url' ? 'references' : 'imports';
    if (why) offences.push(`${chain(edge.from)} ${verb} '${edge.spec}' — ${why}`);
    else if (edge.base !== null && edge.target === null) {
      unresolved.push(`${rel(edge.from)} imports '${edge.spec}'`);
    }
  }

  return {
    rootLayout: rootLayout && rel(rootLayout),
    legal: legal.map(rel),
    reached: [...parent.keys()].map(rel),
    offences,
    unresolved,
    rootBindings: rootLayout ? rootMantineOffences(readFileSync(rootLayout, 'utf8')) : [],
  };
}

const INVARIANT =
  'The Privacy Policy (section 7) says the public legal pages carry no analytics tools ' +
  "and do not initialize the ERP's authentication service. Keep app/(legal)/ and the " +
  'root layout free of the ERP stack and of third-party scripts and assets: providers ' +
  'belong in the (auth)/(app) layouts, never in app/layout.tsx.';

describe('apps/web — the public legal pages stay isolated from the ERP stack', () => {
  it('reach no Firebase, TanStack, script loader, workspace package, ERP auth/data module or off-origin asset, at any depth', () => {
    const { offences } = audit(WEB);
    expect(offences, INVARIANT).toEqual([]);
  });

  it('the thin root layout takes only ColorSchemeScript and mantineHtmlProps from Mantine', () => {
    const { rootBindings } = audit(WEB);
    expect(rootBindings, INVARIANT).toEqual([]);
  });

  it('the walk finds the entries it exists to police and resolves every local import', () => {
    // Guards the guard. Missing entries do not crash the checks above, they make
    // them check less; this is where a missing or renamed page turns red, and
    // where a resolver that silently returns null for every alias would show.
    const { rootLayout, legal, reached, unresolved } = audit(WEB);

    expect(rootLayout).toBe('app/layout.tsx');
    expect(legal.length).toBeGreaterThanOrEqual(REQUIRED_LEGAL_ENTRIES.length);
    expect(legal).toEqual(expect.arrayContaining(REQUIRED_LEGAL_ENTRIES));
    // Reached only through `@/lib/legal/…` aliases, so the alias resolution is live;
    // legal.css is the stylesheet whose `@import`/`url()` references get read.
    expect(reached).toEqual(
      expect.arrayContaining([
        'lib/legal/config.ts',
        'lib/legal/documents.tsx',
        'app/(legal)/legal.css',
      ]),
    );
    expect(unresolved).toEqual([]);
  });
});

describe('the walk itself, on a synthetic app tree', () => {
  const scratch = [];
  afterAll(() => {
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  });

  /** A tree shaped like apps/web after #2264, clean of any offence. */
  const CLEAN = {
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }),
    'app/layout.tsx': [
      "import type { ReactNode } from 'react';",
      "import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core';",
      "import { COLOR_SCHEME_STORAGE_KEY } from '@/lib/theme/colorScheme';",
    ].join('\n'),
    'lib/theme/colorScheme.ts': "export const COLOR_SCHEME_STORAGE_KEY = 'k';",
    'app/(legal)/layout.tsx': "import Link from 'next/link';\nimport './legal.css';",
    'app/(legal)/legal.css': '.legal-root a { color: inherit; }',
    'app/(legal)/termos-de-uso/page.tsx': [
      "import { LegalDocument } from '../_components/LegalDocument';",
      "import { termsOfUse } from '@/lib/legal/documents';",
    ].join('\n'),
    'app/(legal)/_components/LegalDocument.tsx':
      "import { readLegalConfig } from '@/lib/legal/config';",
    'lib/legal/documents.tsx': "import type { ReactNode } from 'react';",
    'lib/legal/config.ts': 'export const LEGAL_FIELDS = [];',
    // A test under (legal) is never shipped, so it is not an entry.
    'app/(legal)/public-pages.test.tsx': "import { AuthProvider } from '@/lib/auth';",
    // The ERP stack, present so that reaching it would resolve.
    'lib/auth/index.ts': "export { AuthProvider } from './AuthProvider';",
    'lib/auth/AuthProvider.tsx': "import { onAuthStateChanged } from 'firebase/auth';",
    'lib/firebase/client.ts': "import { initializeAuth } from 'firebase/auth';",
    'lib/query/QueryProvider.tsx': "import { QueryClient } from '@tanstack/react-query';",
    // Not an ancestor of (legal): Next never composes it around a legal page.
    'app/(app)/layout.tsx': "import { useRequireAuth } from '@/lib/auth';",
    'app/_erp/ErpProviders.tsx': "import { AuthProvider } from '@/lib/auth';",
  };

  function tree(overrides = {}) {
    const root = mkdtempSync(join(tmpdir(), 'legal-isolation-'));
    scratch.push(root);
    for (const [rel, body] of Object.entries({ ...CLEAN, ...overrides })) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
    return root;
  }

  it('passes the clean tree, reaching the legal modules and nothing of the ERP', () => {
    const result = audit(tree());
    expect(result.offences).toEqual([]);
    expect(result.rootBindings).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.reached).toEqual(
      expect.arrayContaining([
        'lib/legal/config.ts',
        'lib/legal/documents.tsx',
        'app/(legal)/legal.css',
      ]),
    );
    expect(result.reached).not.toContain('app/(legal)/public-pages.test.tsx');
    expect(result.reached).not.toContain('app/(app)/layout.tsx');
    expect(result.reached.some((f) => f.startsWith('lib/auth/'))).toBe(false);
  });

  it('catches a firebase import two hops away, through an alias then a relative import', () => {
    const { offences } = audit(
      tree({
        'lib/legal/config.ts': "import { formatCnpj } from './format';",
        'lib/legal/format.ts': "import { getApp } from 'firebase/app';",
      }),
    );
    expect(offences).toHaveLength(1);
    expect(offences[0]).toMatch(
      /app\/\(legal\)\/_components\/LegalDocument\.tsx → lib\/legal\/config\.ts → lib\/legal\/format\.ts imports 'firebase\/app' — the Firebase client SDK/,
    );
  });

  it('catches ERP modules by alias, relative path and dynamic import, TanStack and workspace packages', () => {
    const { offences } = audit(
      tree({
        'app/(legal)/_components/LegalDocument.tsx': [
          "import { useAuth } from '@/lib/auth';",
          "const lazy = () => import('../../../lib/query/QueryProvider');",
          "import { getFirebaseAuth } from '../../../lib/firebase/client';",
          "import { useQuery } from '@tanstack/react-query';",
          "import { TableView } from '@delfrance/ui';",
          "import { getAuth } from 'firebase-admin/auth';",
        ].join('\n'),
      }),
    );
    const specs = offences.map((o) => /imports '([^']+)'/.exec(o)?.[1]);
    expect(specs.sort()).toEqual(
      [
        '@/lib/auth',
        '../../../lib/query/QueryProvider',
        '../../../lib/firebase/client',
        '@tanstack/react-query',
        '@delfrance/ui',
        'firebase-admin/auth',
      ].sort(),
    );
  });

  it('catches the pre-#2264 root layout: providers and Mantine CSS reached from app/layout.tsx', () => {
    const { offences, rootBindings } = audit(
      tree({
        'app/layout.tsx': [
          "import '@mantine/core/styles.css';",
          "import { ColorSchemeScript, MantineProvider, mantineHtmlProps } from '@mantine/core';",
          "import { Notifications } from '@mantine/notifications';",
          "import { ErpProviders } from './_erp/ErpProviders';",
        ].join('\n'),
      }),
    );
    expect(offences.join('\n')).toMatch(/app\/layout\.tsx imports '@mantine\/core\/styles\.css'/);
    expect(offences.join('\n')).toMatch(/app\/layout\.tsx imports '@mantine\/notifications'/);
    expect(offences.join('\n')).toMatch(
      /app\/layout\.tsx → app\/_erp\/ErpProviders\.tsx imports '@\/lib\/auth'/,
    );
    expect(rootBindings).toEqual(["{ MantineProvider } from '@mantine/core'"]);
  });

  it('refuses any Mantine under (legal), and walks the root boundaries and client instrumentation', () => {
    const { offences } = audit(
      tree({
        'app/(legal)/termos-de-uso/page.tsx': "import { Title } from '@mantine/core';",
        'app/error.tsx': "'use client';\nimport { useAuth } from '@/lib/auth';",
        'instrumentation-client.ts': "import { initializeApp } from 'firebase/app';",
      }),
    );
    const text = offences.join('\n');
    expect(text).toMatch(
      /app\/\(legal\)\/termos-de-uso\/page\.tsx imports '@mantine\/core' — Mantine/,
    );
    expect(text).toMatch(/app\/error\.tsx imports '@\/lib\/auth'/);
    expect(text).toMatch(/instrumentation-client\.ts imports 'firebase\/app'/);
  });

  it('flags a root layout that reaches @mantine/core other than by a named import', () => {
    const { rootBindings } = audit(
      tree({
        'app/layout.tsx': [
          "import * as Mantine from '@mantine/core';",
          "export { Button } from '@mantine/core';",
        ].join('\n'),
      }),
    );
    expect(rootBindings).toEqual([
      "@mantine/core reached 1 time(s) other than by `import { … } from '@mantine/core'` (a re-export, side-effect or dynamic import)",
      "import * as Mantine from '@mantine/core' (only named imports)",
    ]);
  });

  it('refuses a third-party script loader under (legal)', () => {
    const { offences } = audit(
      tree({
        'app/(legal)/layout.tsx': [
          "import Script from 'next/script';",
          "import { GoogleAnalytics } from '@next/third-parties/google';",
          "import './legal.css';",
        ].join('\n'),
      }),
    );
    const text = offences.join('\n');
    expect(text).toMatch(/app\/\(legal\)\/layout\.tsx imports 'next\/script' — a third-party/);
    expect(text).toMatch(/imports '@next\/third-parties\/google' — a third-party/);
  });

  it('reads the stylesheets it reaches: follows a relative @import, refuses packages and other origins', () => {
    const result = audit(
      tree({
        'app/(legal)/legal.css': [
          "@import './fonts.css';",
          '.legal-root { background: url(data:image/png;base64,AAAA) no-repeat; }',
          ".legal-root .logo { background: url('./logo.svg'); }",
        ].join('\n'),
        'app/(legal)/fonts.css': [
          "@import '@mantine/core/styles.css';",
          '@import url("//fonts.googleapis.com/css2?family=Inter");',
          "@font-face { font-family: X; src: url('https://fonts.gstatic.com/x.woff2'); }",
        ].join('\n'),
      }),
    );
    expect(result.reached).toContain('app/(legal)/fonts.css');
    expect(result.unresolved).toEqual([]);
    const via =
      'app/\\(legal\\)/layout\\.tsx → app/\\(legal\\)/legal\\.css → app/\\(legal\\)/fonts\\.css';
    expect(result.offences).toHaveLength(3);
    expect(result.offences.join('\n')).toMatch(
      new RegExp(`${via} imports '@mantine/core/styles\\.css' — a stylesheet from outside`),
    );
    expect(result.offences.join('\n')).toMatch(
      new RegExp(`${via} imports '//fonts\\.googleapis\\.com/css2\\?family=Inter' — a stylesheet`),
    );
    expect(result.offences.join('\n')).toMatch(
      new RegExp(
        `${via} references 'https://fonts\\.gstatic\\.com/x\\.woff2' — a request to another origin`,
      ),
    );
  });

  it('walks a root default boundary and every file of a root parallel-route slot', () => {
    const { offences } = audit(
      tree({
        'app/default.tsx': "import { getApp } from 'firebase/app';",
        'app/@modal/default.tsx': 'export default function Modal() { return null; }',
        'app/@modal/(.)login/page.tsx': "import { useAuth } from '@/lib/auth';",
      }),
    );
    const text = offences.join('\n');
    expect(text).toMatch(/^app\/default\.tsx imports 'firebase\/app'/m);
    expect(text).toMatch(/^app\/@modal\/\(\.\)login\/page\.tsx imports '@\/lib\/auth'/m);
  });
});
