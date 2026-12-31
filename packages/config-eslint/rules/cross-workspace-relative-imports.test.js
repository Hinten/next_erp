import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { attributeFile, isInert, loadWorkspaces } from '../../../.github/scripts/e2e-affected.mjs';
import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';

/**
 * Repo invariant: a file that imports ANOTHER workspace's file by relative path
 * belongs to a workspace whose manifest declares that workspace.
 *
 * ## Why a relative import needs a manifest line
 *
 * `.github/scripts/e2e-affected.mjs` decides whether a lane runs by walking the
 * `workspace:*` specs of the manifests, and nothing else. A relative import that
 * leaves its workspace (`../../../tools/deploy-env/build-env.mjs`) works at
 * runtime with no manifest entry at all, so the graph the scope script walks
 * simply does not contain the edge: a change to the imported file is attributed
 * to a workspace outside the importer's closure, and every lane that executes the
 * importer SKIPS, green.
 *
 * That is not hypothetical. All nine functions codebases build through
 * `tools/deploy-env` (`build.mjs`, `scripts/prepare-deploy.mjs`), and seven of
 * the nine app manifests did not declare it. A change to `tools/deploy-env`
 * therefore skipped every lane but `ci-amazon` and `ci-loja-integrada` — among
 * them the three E2E lanes and `ci-storage` (`pnpm --filter @delfrance/functions
 * build`), `ci-mercado-livre` and `ci-shopee` (`prepare-deploy.mjs`), each of
 * which builds a functions bundle with it and serves that bundle to an emulator.
 * Nothing failed, which is why this is a test.
 *
 * ## What "declared" means here
 *
 * Exactly what the scope script reads (`loadWorkspaces`): a `workspace:` spec in
 * the importer's `dependencies` or `devDependencies`. The fix is almost always a
 * **devDependencies** line.
 *
 * ⚠️ Never `dependencies` for a build-time edge. `apps/functions`' `dependencies`
 * block is copied verbatim into a deploy artifact that a plain cloud `npm install`
 * must resolve, and the committed lockfiles under `tools/deploy-env/locks/` are
 * generated from it. `runtime-deps-pinned.test.js` and `pnpm functions:lock:check`
 * both go red on a `workspace:*` line there (the lockfile has no such entry).
 *
 * ## What is scanned, and what is not
 *
 * Every tracked or untracked-but-not-ignored `.js/.mjs/.cjs/.jsx/.ts/.mts/.cts/.tsx`
 * file that sits inside a workspace `loadWorkspaces` knows (git already leaves
 * out `node_modules`, `.next` and the generated `.deploy` artifacts). The nested
 * `apps/<channel>/functions` directories are not workspaces of their own, so their
 * files count as their parent app's, which is the manifest pnpm resolves for them.
 *
 * Specifiers come from the TypeScript scanner (`ts.preProcessFile`): static
 * `import`, `import type`, `export … from`, `import x = require()`, `require()`
 * and `import()` with a string literal. A specifier inside a comment or a string
 * is not an import and is not reported.
 *
 * ⚠️ NOT covered, because they are not import syntax: a path handed to
 * `new URL(…, import.meta.url)`, `readFileSync`, `vi.mock()` or a config alias.
 * Several tests read another workspace's fixtures that way. This guard says
 * nothing about them.
 *
 * A file the scope script calls inert (`isInert` — today the backstops in this
 * directory) is exempt as an IMPORTER: no lane ever runs because of it and none
 * executes it, so it cannot make a lane depend on anything. The reverse is the
 * second assertion: a scoped file must not import an inert path, or an edit to
 * that path would skip a lane that executes it.
 *
 * ⚠️ That second assertion reads TWO spellings, because the one other workspaces
 * actually use to reach this directory is not relative: tests in `apps/web`,
 * `apps/shopee`, `packages/schemas` and others import
 * `@delfrance/config-eslint/rules/lib/required-index.js` through the package
 * name. A backstop imported the same way
 * (`@delfrance/config-eslint/rules/x.test.js`) is an inert path a lane could
 * execute, and a relative-only scan would never see it. A package specifier is
 * mapped onto the workspace directory as written (`<name>/<subpath>` →
 * `<dir>/<subpath>`), which is exact for `@delfrance/config-eslint` (its
 * `exports` maps `./rules/*` to itself) and says nothing about a subpath an
 * `exports` map renames.
 */

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * The module five of the rows below reach for.
 *
 * `apps/mercado-livre/lib/firebase/explainPlan.mjs` holds the query-plan readers
 * that several operator scripts share by relative path. Declaring the edge is
 * not the cheap fix it is for `tools/deploy-env`: it would make
 * `@delfrance/mercado-livre-app` a dependency of `@delfrance/functions`,
 * `@delfrance/web` and `@delfrance/migrations`, putting an APP and its whole
 * closure into the three E2E lanes and `ci-storage`, so every Mercado Livre PR
 * would run them. The honest fix is to move the module into a shared package.
 */
const EXPLAIN_PLAN =
  'imports the shared query-plan readers in apps/mercado-livre/lib/firebase/explainPlan.mjs. ' +
  'No lane executes this file: it is ';
const OPERATOR_SCRIPT =
  'an operator script run by hand: no workflow or package script names it and no test imports it.';

/**
 * Edges left undeclared on purpose, one row per importing FILE, so a second file
 * adding the same edge is still reported.
 *
 * A row is sound only while no path-scoped lane executes the importer. Every row
 * says who does run it; re-check that sentence before copying a row.
 */
const ALLOWED = [
  {
    file: 'apps/functions/scripts/check-estoque-indexes.mjs',
    to: '@delfrance/mercado-livre-app',
    why: EXPLAIN_PLAN + OPERATOR_SCRIPT,
  },
  {
    file: 'apps/functions/scripts/check-sweep-indexes.mjs',
    to: '@delfrance/mercado-livre-app',
    why: EXPLAIN_PLAN + OPERATOR_SCRIPT,
  },
  {
    file: 'apps/functions/scripts/check-text-search-index.mjs',
    to: '@delfrance/mercado-livre-app',
    why: EXPLAIN_PLAN + OPERATOR_SCRIPT,
  },
  {
    file: 'apps/web/scripts/check-top-products-indexes.mjs',
    to: '@delfrance/mercado-livre-app',
    why:
      EXPLAIN_PLAN +
      "an operator script, loaded in CI only by apps/web/e2e/top-products-*.test.ts, which are vitest files in ci.yml's always-on `CI test web` shards (Playwright collects *.spec.ts only).",
  },
  {
    file: 'tools/migrations/scripts/check-key-walks.mjs',
    to: '@delfrance/mercado-livre-app',
    why:
      EXPLAIN_PLAN +
      "an operator script, loaded in CI only by tools/migrations/src/checkKeyWalks.*.test.ts in ci.yml's always-on `CI test`.",
  },
  {
    file: 'tools/test-fixtures/src/mlChartSend.test.ts',
    to: '@delfrance/mercado-livre-app',
    why: "a regression that joins the web save with the Mercado Livre sync on purpose, without an app-to-app dependency. It runs only in ci.yml's always-on `CI test`; declaring the edge would put the Mercado Livre app in every E2E lane's closure (apps/web depends on this workspace).",
  },
  {
    file: 'tools/test-fixtures/src/mlChartSend.test.ts',
    to: '@delfrance/web',
    why: "the other half of the same regression. apps/web already depends on @delfrance/test-fixtures, so declaring this edge would make the two workspaces cyclic; the file runs only in ci.yml's always-on `CI test`.",
  },
];

/** `./x`, `../x`, `.` and `..` — a path, as opposed to a package name or an alias. */
const isRelative = (specifier) => /^\.\.?(?:\/|$)/.test(specifier);

/**
 * Every module specifier in `text`, read by the TypeScript scanner so that
 * comments, strings and templates never count.
 */
function moduleSpecifiers(text) {
  return ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
}

/** The relative ones: a path resolves with no manifest entry, which is the hazard. */
const relativeSpecifiers = (text) => moduleSpecifiers(text).filter(isRelative);

/**
 * The repo-relative path a workspace PACKAGE specifier names
 * (`@delfrance/config-eslint/rules/x.js` → `packages/config-eslint/rules/x.js`),
 * or null when the specifier is not a subpath of a known workspace.
 *
 * The subpath is appended to the workspace directory unchanged — see the header
 * for what that does and does not cover. The trailing `/` is the whole match, so
 * `@delfrance/config-eslint-extra/…` is not a path inside `@delfrance/config-eslint`.
 */
function packageTarget(workspaces, specifier) {
  for (const [name, { dir }] of workspaces) {
    if (specifier.startsWith(`${name}/`)) return `${dir}/${specifier.slice(name.length + 1)}`;
  }
  return null;
}

/**
 * Is `target` (a resolved, repo-relative path) inert for the scope script?
 *
 * A TypeScript importer may leave the extension off, so the `.js` form is tried
 * as well: `../config-eslint/rules/x.test` names the inert `x.test.js`.
 */
const targetIsInert = (target) => isInert(target) || isInert(`${target}.js`);

/**
 * Classify the imports of `entries` (`[repoRelativePath, source]`).
 *
 *  - `undeclared`: the importer's manifest does not declare the target's workspace.
 *  - `declared`: a cross-workspace relative import whose edge is declared. Kept
 *    because it is the anti-vacuity anchor — proof the scanner sees real edges.
 *  - `inertTargets`: a scoped file importing a path the scope script calls inert,
 *    by relative path or through its workspace's package name.
 *  - `viaPackage`: every path reached through a workspace package subpath. Kept
 *    for the same anti-vacuity reason as `declared`.
 */
function classifyImports(workspaces, entries) {
  const undeclared = [];
  const declared = [];
  const inertTargets = [];
  const viaPackage = [];
  let specifiers = 0;

  for (const [file, text] of entries) {
    const owner = attributeFile(workspaces, file);
    if (!owner || isInert(file)) continue;
    for (const specifier of moduleSpecifiers(text)) {
      if (!isRelative(specifier)) {
        // A package specifier resolves through node_modules, so it cannot be an
        // UNDECLARED edge that works at runtime; it can still name an inert path.
        const viaName = packageTarget(workspaces, specifier);
        if (viaName === null) continue;
        viaPackage.push(viaName);
        if (targetIsInert(viaName)) inertTargets.push({ file, specifier, target: viaName });
        continue;
      }
      specifiers += 1;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
      // Climbed out of the repository: nothing here can attribute it.
      if (target === '..' || target.startsWith('../')) continue;

      if (targetIsInert(target)) inertTargets.push({ file, specifier, target });

      const targetOwner = attributeFile(workspaces, target);
      if (!targetOwner || targetOwner.name === owner.name) continue;
      const edge = { file, specifier, from: owner.name, fromDir: owner.dir, to: targetOwner.name };
      const deps = workspaces.get(owner.name)?.workspaceDeps ?? [];
      (deps.includes(targetOwner.name) ? declared : undeclared).push(edge);
    }
  }
  return { undeclared, declared, inertTargets, viaPackage, specifiers };
}

const allowedRow = (edge) => ALLOWED.find((row) => row.file === edge.file && row.to === edge.to);

/** The real repository, scanned once for every assertion below. */
const workspaces = loadWorkspaces(REPO_ROOT);
const listedFiles = gitLsFiles([
  '*.js',
  '*.mjs',
  '*.cjs',
  '*.jsx',
  '*.ts',
  '*.mts',
  '*.cts',
  '*.tsx',
]);
/**
 * `git ls-files` without `-z` C-quotes a path holding a non-ASCII byte
 * (`"apps/web/lib/a\303\247\303\243o.ts"`, quotes included). Such an entry ends
 * in `"`, so `CODE_FILE` would drop it and the file would go unscanned without a
 * word. There is none today; the first assertion below keeps it that way.
 */
const quotedFiles = listedFiles.filter((file) => file.startsWith('"'));
const sourceFiles = listedFiles
  .filter((file) => CODE_FILE.test(file))
  // `git ls-files` still lists a tracked file that is deleted in the working tree.
  .filter((file) => existsSync(path.join(REPO_ROOT, file)));
const repo = classifyImports(
  workspaces,
  sourceFiles.map((file) => [file, readFileSync(path.join(REPO_ROOT, file), 'utf8')]),
);

describe('a cross-workspace relative import is a declared workspace dependency', () => {
  it('scans the real repository (anti-vacuity)', () => {
    // An empty file list, an empty workspace map or a scanner that stopped
    // returning specifiers would satisfy every assertion below.
    expect(workspaces.size).toBeGreaterThan(20);
    expect(sourceFiles.length).toBeGreaterThan(3000);
    expect(repo.specifiers).toBeGreaterThan(8000);
    expect(
      quotedFiles,
      'git quoted these paths (a non-ASCII byte in the name), so they were NOT scanned — rename the file, or read the list with `-z`',
    ).toEqual([]);

    // The package-name spelling is seen too: the index tests reach this
    // directory's helper that way, and it is the route a backstop would take.
    expect(repo.viaPackage).toContain('packages/config-eslint/rules/lib/required-index.js');

    // The edge this guard was written for, seen and seen as DECLARED: all nine
    // functions codebases build through tools/deploy-env.
    const buildsWithDeployEnv = new Set(
      repo.declared.filter((e) => e.to === '@delfrance/deploy-env').map((e) => e.from),
    );
    expect([...buildsWithDeployEnv].sort()).toEqual(
      expect.arrayContaining([
        '@delfrance/amazon-app',
        '@delfrance/functions',
        '@delfrance/loja-integrada-app',
        '@delfrance/melhor-envio-app',
        '@delfrance/mercado-livre-app',
        '@delfrance/mercado-pago-app',
        '@delfrance/nfe-app',
        '@delfrance/shopee-app',
        '@delfrance/whatsapp-app',
      ]),
    );
  });

  it('has no undeclared edge outside the allow-list', () => {
    const offenders = repo.undeclared
      .filter((edge) => !allowedRow(edge))
      .map(
        (e) =>
          `${e.file} imports '${e.specifier}' — a file of ${e.to}, which ${e.fromDir}/package.json does not declare`,
      );
    expect(
      offenders,
      [
        'A relative import reaches into another workspace that the importer does not declare,',
        'so `.github/scripts/e2e-affected.mjs` cannot see the edge and a lane that executes the',
        'importer skips when the imported file changes.',
        '',
        'Fix: add `"<that workspace>": "workspace:*"` to the importer\'s **devDependencies**',
        '(never `dependencies` — see the header) and run `pnpm install`. If declaring it would',
        'be wrong, add a row to ALLOWED in this file saying who runs the importer.',
        '',
        ...offenders,
      ].join('\n'),
    ).toEqual([]);
  });

  it('carries no stale allow-list row', () => {
    // A row whose edge is gone (the import was removed, or the dependency was
    // declared) would silently re-admit the same edge later.
    const live = new Set(repo.undeclared.map((e) => `${e.file} -> ${e.to}`));
    const stale = ALLOWED.filter((row) => !live.has(`${row.file} -> ${row.to}`)).map(
      (row) => `${row.file} -> ${row.to}`,
    );
    expect(stale, 'remove these rows from ALLOWED: the edge no longer exists').toEqual([]);
    for (const row of ALLOWED) expect(row.why.length, `${row.file}: say why`).toBeGreaterThan(40);
  });

  it('lets no scoped file import a path the scope script calls inert', () => {
    // `INERT_PATTERNS` is sound only while nothing a lane executes imports an
    // inert path: an edit to such a path triggers no lane at all.
    const offenders = repo.inertTargets.map(
      (e) => `${e.file} imports '${e.specifier}' (${e.target})`,
    );
    expect(
      offenders,
      'these imports resolve to a path `isInert` (.github/scripts/e2e-affected.mjs) skips every lane for',
    ).toEqual([]);
  });
});

describe('the allow-list', () => {
  it('covers one importing file and one target workspace per row', () => {
    const [row] = ALLOWED;
    expect(allowedRow({ file: row.file, to: row.to })).toBe(row);
    // The same file reaching for ANOTHER workspace is a new edge...
    expect(allowedRow({ file: row.file, to: '@delfrance/not-the-allowed-target' })).toBeUndefined();
    // ...and so is another file reaching for the same one.
    expect(allowedRow({ file: `${row.file}.other.mjs`, to: row.to })).toBeUndefined();
  });
});

describe('the import classifier (synthetic)', () => {
  const graph = new Map([
    ['app', { dir: 'apps/app', workspaceDeps: ['lib'] }],
    ['lib', { dir: 'packages/lib', workspaceDeps: [] }],
    ['tool', { dir: 'tools/tool', workspaceDeps: [] }],
    ['tool-extra', { dir: 'tools/tool-extra', workspaceDeps: [] }],
    ['@delfrance/config-eslint', { dir: 'packages/config-eslint', workspaceDeps: [] }],
  ]);
  const classify = (file, text) => classifyImports(graph, [[file, text]]);
  const targets = (result) => result.undeclared.map((e) => `${e.from} -> ${e.to}`);

  it('reads every import form, and keeps only the relative specifiers', () => {
    const text = [
      "import a from '../static/a.js';",
      "import type { B } from '../type/b';",
      "export * from '../star/c.js';",
      "export { d } from '../named/d.js';",
      "import '../side-effect/e.js';",
      "const f = require('../require/f.cjs');",
      "const g = await import('../dynamic/g.mjs');",
      "import h = require('../import-equals/h');",
      "import i from './same-dir/i.js';",
      "import j from 'bare-package';",
      "import k from '@scope/pkg/sub';",
      "import l from '@/alias/l';",
    ].join('\n');
    expect(relativeSpecifiers(text)).toEqual([
      '../static/a.js',
      '../type/b',
      '../star/c.js',
      '../named/d.js',
      '../side-effect/e.js',
      '../require/f.cjs',
      '../dynamic/g.mjs',
      '../import-equals/h',
      './same-dir/i.js',
    ]);
  });

  it('ignores a specifier in a comment, a string or a template', () => {
    const text = [
      "// import a from '../comment/a.js';",
      "/* import b from '../block/b.js'; */",
      'const c = "import c from \'../string/c.js\'";',
      "const d = `import('../template/d.js')`;",
    ].join('\n');
    expect(relativeSpecifiers(text)).toEqual([]);
  });

  it('flags an undeclared edge whichever syntax carries it', () => {
    for (const line of [
      "import { x } from '../../../tools/tool/x.mjs';",
      "import type { X } from '../../../tools/tool/x';",
      "export { x } from '../../../tools/tool/x.mjs';",
      "const x = require('../../../tools/tool/x.cjs');",
      "const x = await import('../../../tools/tool/x.mjs');",
    ]) {
      expect(targets(classify('apps/app/scripts/build.mjs', line)), line).toEqual(['app -> tool']);
    }
  });

  it('accepts a declared edge, and reports it as seen', () => {
    const result = classify(
      'apps/app/src/a.ts',
      "import { y } from '../../../packages/lib/src/y';",
    );
    expect(result.undeclared).toEqual([]);
    expect(result.declared.map((e) => `${e.from} -> ${e.to}`)).toEqual(['app -> lib']);
  });

  it('leaves near-misses alone', () => {
    // Same workspace, however far the path climbs first.
    expect(targets(classify('apps/app/a/b/c.ts', "import z from '../../../app/lib/z';"))).toEqual(
      [],
    );
    // A path owned by no workspace is unattributable, which RUNS every lane.
    expect(
      targets(classify('apps/app/a.ts', "import z from '../../.github/scripts/z.mjs';")),
    ).toEqual([]);
    // Climbing out of the repository.
    expect(targets(classify('apps/app/a.ts', "import z from '../../../outside/z.js';"))).toEqual(
      [],
    );
    // An importer in no workspace is not this guard's subject.
    expect(
      targets(classify('.github/scripts/plan.mjs', "import z from '../../tools/tool/z.mjs';")),
    ).toEqual([]);
  });

  it('attributes by directory, not by name prefix', () => {
    // `tools/tool-extra` starts with `tools/tool`; they are different workspaces.
    expect(targets(classify('tools/tool/a.mjs', "import z from '../tool-extra/z.mjs';"))).toEqual([
      'tool -> tool-extra',
    ]);
    expect(targets(classify('tools/tool-extra/a.mjs', "import z from './z.mjs';"))).toEqual([]);
  });

  it('exempts an inert importer, and reports a scoped file importing an inert path', () => {
    const backstop = classify(
      'packages/config-eslint/rules/x.test.js',
      "import { y } from '../../../tools/tool/y.mjs';",
    );
    expect(backstop.undeclared).toEqual([]);
    // The rule SOURCE beside it is not inert, so the same import is reported.
    expect(
      targets(
        classify(
          'packages/config-eslint/rules/x.js',
          "import { y } from '../../../tools/tool/y.mjs';",
        ),
      ),
    ).toEqual(['@delfrance/config-eslint -> tool']);

    for (const [specifier, target] of [
      ['../../../.codex/setup-worktree.mjs', '.codex/setup-worktree.mjs'],
      ['../../../packages/config-eslint/rules/x.test.js', 'packages/config-eslint/rules/x.test.js'],
      // Extensionless, the way a TypeScript file may spell it.
      ['../../../packages/config-eslint/rules/x.test', 'packages/config-eslint/rules/x.test'],
    ]) {
      const result = classify('apps/app/src/a.ts', `import z from '${specifier}';`);
      expect(
        result.inertTargets.map((e) => e.target),
        specifier,
      ).toEqual([target]);
    }
    // A rule helper is NOT inert: index tests across the repo import it.
    expect(
      classify(
        'apps/app/src/a.ts',
        "import z from '../../../packages/config-eslint/rules/lib/required-index.js';",
      ).inertTargets,
    ).toEqual([]);
  });

  it('reports an inert path reached through the workspace package name', () => {
    // The spelling other workspaces really use for this directory.
    for (const [specifier, target] of [
      ['@delfrance/config-eslint/rules/x.test.js', 'packages/config-eslint/rules/x.test.js'],
      ['@delfrance/config-eslint/rules/lib/y.test', 'packages/config-eslint/rules/lib/y.test'],
    ]) {
      for (const line of [
        `import z from '${specifier}';`,
        `export { z } from '${specifier}';`,
        `const z = await import('${specifier}');`,
        `const z = require('${specifier}');`,
      ]) {
        const result = classify('apps/app/src/a.test.ts', line);
        expect(
          result.inertTargets.map((e) => e.target),
          line,
        ).toEqual([target]);
        // Not an undeclared edge: node_modules resolution fails without the dependency.
        expect(result.undeclared).toEqual([]);
      }
    }

    // The helper, a rule source, the package root and a near-miss name are not inert.
    for (const specifier of [
      '@delfrance/config-eslint/rules/lib/required-index.js',
      '@delfrance/config-eslint/rules/no-focused-test.js',
      '@delfrance/config-eslint',
      '@delfrance/config-eslint-extra/rules/x.test.js',
      // A name that merely STARTS with the workspace's: cutting it at the name's
      // length instead of at the `/` would land on `rules/x.test.js`.
      '@delfrance/config-eslint-rules/x.test.js',
      'vitest/config',
    ]) {
      expect(
        classify('apps/app/src/a.test.ts', `import z from '${specifier}';`).inertTargets,
        specifier,
      ).toEqual([]);
    }
    // ...and the helper is recorded as seen, which the real-repo anchor relies on.
    expect(
      classify(
        'apps/app/src/a.test.ts',
        "import z from '@delfrance/config-eslint/rules/lib/required-index.js';",
      ).viaPackage,
    ).toEqual(['packages/config-eslint/rules/lib/required-index.js']);
  });
});
