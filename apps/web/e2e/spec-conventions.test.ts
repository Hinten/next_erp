import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SMOKE_EXCLUDED_ROUTES, STATIC_ROUTES } from './helpers/static-routes';

/**
 * #722: an e2e spec must assert a BEHAVIOUR, never a DEPLOYMENT STATE.
 *
 * `produto-preco.cadastros.e2e.spec.ts` once carried a test literally named
 * "shows the empty state in the cost-history modal (no trigger deployed on
 * staging)". It asserted a fact about the environment, not about the code — so
 * the day the `storage` codebase shipped `onProdutoChanged` (for #308), the
 * modal grew rows and that assertion became permanently false. It then failed on
 * EVERY PR until `5c682b5d` deleted it, and cost PR #719 a full investigation
 * because a stale branch reran the old copy against the new backend.
 *
 * The rule, and the tell: if a test's NAME has to explain what is or is not
 * deployed, it is the wrong test. Assert what the code does; if you need the
 * real trigger output, assert it deterministically in the emulator lane
 * (`*.emulator.e2e.spec.ts`), which owns its own backend.
 *
 * This runs under Vitest (`e2e/**\/*.test.ts`), not Playwright — offline, in
 * ci.yml's `CI test` job. See apps/web/CLAUDE.md rule 8.
 */

/**
 * Deliberate exceptions, matched against the full title. Adding an entry means
 * "this title names a deployment fact ON PURPOSE and I accept that it will rot
 * when the deployment changes" — which is almost never what you want. Prefer
 * rewriting the test to assert behaviour.
 */
export const ALLOWED_DEPLOYMENT_TITLES: string[] = [];

/** Phrases that betray an assertion about deployment state rather than behaviour. */
const DEPLOYMENT_FACT = /\bdeploy(?:ed|s|ing|ment|ado|ada|ados|adas)?\b|\b(?:no|sem)\s+trigger\b/i;

/**
 * `test(...)`, `test.describe(...)`, `test.describe.serial(...)`, `it.skip(...)`
 * and friends — capture the first string-literal argument, which is the title.
 */
const TITLE_CALL = /\b(?:test|describe|it)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));

function specFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return specFiles(full);
    return entry.isFile() && entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

/** Every file below a directory, as a `/`-separated path relative to it. */
function filesBelow(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) return filesBelow(path.join(dir, entry.name), relative + '/');
    return entry.isFile() ? [relative] : [];
  });
}

function titlesIn(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const found: string[] = [];
  for (const match of source.matchAll(TITLE_CALL)) {
    const title = match[2];
    if (title) found.push(title);
  }
  return found;
}

describe('e2e spec conventions', () => {
  const files = specFiles(E2E_DIR);

  // A meta-test that scans nothing passes vacuously — which is exactly how this
  // guard would rot. Anchor it to the suite actually existing.
  it('finds the Playwright specs it is supposed to police', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('has no test title asserting a deployment state instead of a behaviour', () => {
    const offenders = files.flatMap((file) =>
      titlesIn(file)
        .filter((title) => DEPLOYMENT_FACT.test(title))
        .filter((title) => !ALLOWED_DEPLOYMENT_TITLES.includes(title))
        .map((title) => `${path.relative(E2E_DIR, file)} → ${title}`),
    );

    expect(
      offenders,
      [
        'An e2e spec must assert a BEHAVIOUR, never a DEPLOYMENT STATE (#722).',
        'These titles name what is or is not deployed, so they will pass until the',
        'deployment changes and then fail on every PR:',
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        'Rewrite the test to assert what the code does. If you need the real',
        'trigger output, assert it in the emulator lane (*.emulator.e2e.spec.ts),',
        'which owns its own backend. See apps/web/CLAUDE.md rule 8.',
      ].join('\n'),
    ).toEqual([]);
  });
});

/**
 * The specs that run on the real staging project, each with the reason the
 * emulator cannot stand in. Every run of one is billed (reads, writes and the
 * trigger fan-out its fixtures cause), on every PR that touches the web app: the
 * vendas lane cost ~R$ 9.60 on 2026-12-22 while all of it ran there. Adding an
 * entry means "I checked that the emulator cannot answer this assertion".
 */
export const STAGING_ONLY_SPECS: Record<string, string> = {
  'pedidos-estado.staging.e2e.spec.ts':
    'asserts the real signed-in uid in the event auth context; the emulator ' +
    'hardcodes authId to fake-auth-id@gmail.com (firebase-tools#7609)',
};

describe('specs that run on the paid staging project', () => {
  it('are exactly the ones listed with a reason in STAGING_ONLY_SPECS', () => {
    const found = specFiles(E2E_DIR)
      .map((file) => path.basename(file))
      .filter((name) => name.endsWith('.staging.e2e.spec.ts'))
      .sort();

    expect(
      found,
      [
        'A `*.staging.e2e.spec.ts` file runs on the real staging project, and every',
        'run is billed. Prefer `.vendas.` or `.cadastros.`, which run on emulators.',
        'If the emulator really cannot answer the assertion, add the file to',
        'STAGING_ONLY_SPECS with the reason; remove the entry when the file goes.',
      ].join('\n'),
    ).toEqual(Object.keys(STAGING_ONLY_SPECS).sort());
  });
});

/**
 * The filename suffix is the only wiring from a spec to a Playwright project, and
 * Playwright ignores a file no project matches without a word: a typo such as
 * `.cadastro.e2e.spec.ts` is a spec that runs nowhere while every gate is green.
 * The patterns come from `playwright.config.ts` itself, so they cannot drift;
 * `ci-lane-gates.test.js` owns the other half, project to lane.
 */

/**
 * Specs that run in no CI lane on purpose, each with the reason. An entry must
 * still match a project that `playwright.config.ts` adds on request.
 */
export const LOCAL_ONLY_SPECS: Record<string, string> = {
  'despacho-checkout-1000.local.spec.ts':
    'machine-dependent 1000-scan timing against the dev-only harness route ' +
    '(CHECKOUT_PERF=1, project local-perf); CI gates the scan algorithm in ' +
    'checkoutEngine.perf.test.ts',
};

type ProjectPatterns = { name: string; testMatch: RegExp[]; testIgnore: RegExp[] };

/** Only regular expressions are modelled: a glob here must fail, not match nothing. */
function regExps(value: unknown, what: string): RegExp[] {
  return (value === undefined ? [] : [value].flat()).map((pattern) => {
    if (pattern instanceof RegExp) return pattern;
    throw new Error(`${what} is not a RegExp: teach spec-conventions.test.ts to read it`);
  });
}

/** The projects `playwright.config.ts` declares under one `CHECKOUT_PERF` value. */
async function playwrightProjects(checkoutPerf: '' | '1'): Promise<ProjectPatterns[]> {
  vi.stubEnv('CHECKOUT_PERF', checkoutPerf);
  vi.resetModules();
  const { default: config } = await import('../playwright.config');
  // A top-level pattern applies to every project and is not modelled here.
  if (config.testMatch !== undefined || config.testIgnore !== undefined) {
    throw new Error('playwright.config.ts gained a top-level testMatch/testIgnore');
  }
  return (config.projects ?? []).map((project) => {
    const name = project.name ?? '';
    // Without its own testMatch a project collects every spec, and this guard says nothing.
    if (project.testMatch === undefined) throw new Error(`project "${name}" has no testMatch`);
    // The patterns are applied to files under e2e/ only.
    if (project.testDir !== undefined) throw new Error(`project "${name}" has its own testDir`);
    return {
      name,
      testMatch: regExps(project.testMatch, `testMatch of "${name}"`),
      testIgnore: regExps(project.testIgnore, `testIgnore of "${name}"`),
    };
  });
}

/** The projects that collect a spec file, by Playwright's own match-then-ignore rule. */
function projectsRunning(file: string, projects: ProjectPatterns[]): string[] {
  return projects
    .filter(
      ({ testMatch, testIgnore }) =>
        testMatch.some((pattern) => pattern.test(file)) &&
        !testIgnore.some((pattern) => pattern.test(file)),
    )
    .map(({ name }) => name);
}

function specsNoProjectRuns(files: string[], projects: ProjectPatterns[]): string[] {
  return files.filter((file) => projectsRunning(file, projects).length === 0);
}

/**
 * Named like a Playwright spec, whatever the extension: `x.spec.tsx` and
 * `x.cadastros.e2e.ts` match no project either. Vitest runs the `.test.` ones.
 */
function looksLikeSpec(name: string): boolean {
  return /\.(?:spec|e2e|smoke)\./.test(name) && !/\.test\.tsx?$/.test(name);
}

describe('spec filename suffixes', () => {
  const files = filesBelow(E2E_DIR)
    .filter((file) => looksLikeSpec(path.basename(file)))
    .map((file) => path.join(E2E_DIR, file));
  /** What every plain run and every CI lane can select. */
  let laneProjects: ProjectPatterns[] = [];
  /** What exists only when asked for (`local-perf`). */
  let optInProjects: ProjectPatterns[] = [];

  beforeAll(async () => {
    laneProjects = await playwrightProjects('');
    const always = new Set(laneProjects.map(({ name }) => name));
    optInProjects = (await playwrightProjects('1')).filter(({ name }) => !always.has(name));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('reads the projects it is supposed to police out of playwright.config.ts', () => {
    expect(laneProjects.length).toBeGreaterThan(3);
  });

  it('matches then ignores, and one matching project is enough', () => {
    const projects: ProjectPatterns[] = [
      { name: 'a', testMatch: [/\.a\.spec\.ts$/], testIgnore: [/slow\.a\.spec\.ts$/] },
      { name: 'a-slow', testMatch: [/slow\.a\.spec\.ts$/], testIgnore: [] },
      { name: 'b', testMatch: [/\.b\.spec\.ts$/, /\.a\.spec\.ts$/], testIgnore: [] },
    ];
    expect(projectsRunning('/e2e/x.a.spec.ts', projects)).toEqual(['a', 'b']);
    expect(projectsRunning('/e2e/slow.a.spec.ts', projects)).toEqual(['a-slow', 'b']);
    // Near-misses: a typo in the suffix, and a file only an ignore pattern names.
    expect(projectsRunning('/e2e/x.aa.spec.ts', projects)).toEqual([]);
    expect(
      specsNoProjectRuns(['/e2e/slow.a.spec.ts', '/e2e/x.b.spec.ts'], projects.slice(0, 1)),
    ).toEqual(['/e2e/slow.a.spec.ts', '/e2e/x.b.spec.ts']);
  });

  it('polices every file named like a spec, not only the well-formed ones', () => {
    expect(files).toEqual(expect.arrayContaining(specFiles(E2E_DIR)));
    expect(files.length).toBeGreaterThan(30);
    for (const name of ['x.cadastros.e2e.spec.tsx', 'x.cadastros.e2e.ts', 'x.smoke.spec.js']) {
      expect(looksLikeSpec(name), name).toBe(true);
    }
    // Near-misses: a helper, a setup module, and a Vitest file about specs.
    for (const name of ['table-view.ts', 'global-setup.ts', 'x.smoke.test.ts', 'spec-x.test.ts']) {
      expect(looksLikeSpec(name), name).toBe(false);
    }
  });

  it('flags a misspelt suffix against the real config, and not a real spec', () => {
    const real = files.find((file) => !(path.basename(file) in LOCAL_ONLY_SPECS)) ?? '';
    const typos = [
      path.join(E2E_DIR, 'x.cadastro.e2e.spec.ts'),
      path.join(E2E_DIR, 'x.e2e.spec.ts'),
      path.join(E2E_DIR, 'x.spec.ts'),
      path.join(E2E_DIR, 'x.cadastros.e2e.spec.tsx'),
      path.join(E2E_DIR, 'x.cadastros.e2e.ts'),
    ];
    expect(specsNoProjectRuns([real, ...typos], laneProjects)).toEqual(typos);
  });

  it('route every spec to a project, except the ones in LOCAL_ONLY_SPECS', () => {
    const unrouted = specsNoProjectRuns(files, laneProjects)
      .map((file) => path.relative(E2E_DIR, file))
      .sort();

    expect(
      unrouted,
      [
        'A spec whose filename matches no project in playwright.config.ts runs in NO',
        'lane, and nothing else fails. Name it `<x>.cadastros.e2e.spec.ts`,',
        '`<x>.vendas.e2e.spec.ts`, `<x>.emulator.e2e.spec.ts` or `<x>.smoke.spec.ts`.',
        'If it is meant to run only by hand, list it in LOCAL_ONLY_SPECS with the',
        'reason; remove the entry when the file goes.',
      ].join('\n'),
    ).toEqual(Object.keys(LOCAL_ONLY_SPECS).sort());
  });

  it('keeps every LOCAL_ONLY_SPECS entry runnable by hand, with a reason', () => {
    const dead = Object.entries(LOCAL_ONLY_SPECS)
      .filter(
        ([name, reason]) =>
          reason.trim() === '' ||
          projectsRunning(path.join(E2E_DIR, name), optInProjects).length === 0,
      )
      .map(([name]) => name);
    expect(dead, 'no opt-in project in playwright.config.ts collects these').toEqual([]);
  });
});

/**
 * Every `e2ePrefix` tag is unique within its Playwright project.
 *
 * The prefix is run + worker + tag, so two specs with the same tag seed the SAME
 * document ids whenever one worker runs both. They run one after the other, but
 * the delete triggers of the first arrive late and delete the document itself:
 * `pedidos-confirmar-entrega` and `pedidos-devolucao` shared `pedent`, and the
 * second lost its freshly seeded integração (3 of 11 staging runs) or produto (the
 * first emulator run) on 2026-12-23. The retry passed: a new worker, a new prefix.
 *
 * The filename suffix decides the project. The same tag in two projects is fine:
 * each project has its own backend or its own run id.
 */
const E2E_PREFIX_CALL = /\be2ePrefix\(([^)]*)\)/g;

/** Every tag a source passes to `e2ePrefix`, including both arms of a ternary. */
function prefixTags(source: string): string[] {
  return [...stripComments(source).matchAll(E2E_PREFIX_CALL)].flatMap((call) =>
    [...(call[1] ?? '').matchAll(/(['"`])([^'"`]+)\1/g)].map((literal) => literal[2] ?? ''),
  );
}

function duplicateTags(specs: { name: string; source: string }[]): string[] {
  const owners = new Map<string, string[]>();
  for (const { name, source } of specs) {
    const project = /\.(\w+)\.(?:e2e\.)?spec\.ts$/.exec(name)?.[1] ?? name;
    for (const tag of prefixTags(source)) {
      const key = `${project}: '${tag}'`;
      owners.set(key, [...(owners.get(key) ?? []), name]);
    }
  }
  return [...owners]
    .filter(([, names]) => names.length > 1)
    .map(([key, names]) => `${key} → ${names.join(', ')}`);
}

describe('e2ePrefix tags', () => {
  const specs = specFiles(E2E_DIR).map((file) => ({
    name: path.basename(file),
    source: readFileSync(file, 'utf8'),
  }));

  it('finds the tags it is supposed to police', () => {
    expect(specs.flatMap(({ source }) => prefixTags(source)).length).toBeGreaterThan(50);
  });

  it('reads a tag that follows a route glob, and none from a docblock', () => {
    const source = [
      "await page.route('http://localhost:8888/**', stub);",
      "const prefix = e2ePrefix('x');",
      "/** not e2ePrefix('y') */",
    ].join('\n');
    expect(prefixTags(source)).toEqual(['x']);
  });

  it('flags a shared tag in one project, and only that', () => {
    const spec = (name: string, source: string) => ({ name, source });
    expect(
      duplicateTags([
        spec('a.vendas.e2e.spec.ts', "e2ePrefix('x')"),
        spec('b.vendas.e2e.spec.ts', "e2ePrefix(saida ? 'x' : 'y')"),
      ]),
    ).toEqual(["vendas: 'x' → a.vendas.e2e.spec.ts, b.vendas.e2e.spec.ts"]);
    // Near-misses: another project, a longer tag, and a tag named in a comment.
    expect(
      duplicateTags([
        spec('a.vendas.e2e.spec.ts', "e2ePrefix('x')"),
        spec('b.cadastros.e2e.spec.ts', "e2ePrefix('x')"),
        spec('c.vendas.e2e.spec.ts', "e2ePrefix('x-lista') // not e2ePrefix('x')"),
      ]),
    ).toEqual([]);
  });

  it('are unique within each Playwright project', () => {
    const duplicates = duplicateTags(specs);
    expect(
      duplicates,
      [
        'These specs seed the same document ids when one worker runs both, and the',
        'late delete triggers of the first then delete the documents of the second:',
        '',
        ...duplicates.map((line) => `  - ${line}`),
        '',
        'Give each spec its own `e2ePrefix` tag.',
      ].join('\n'),
    ).toEqual([]);
  });
});

/**
 * A seed/cleanup helper with no consumer is a spec that never got committed.
 *
 * `seedShopeeFixtures` / `cleanupShopeeFixtures` were committed while their sole
 * importer — `canais-shopee.vendas.e2e.spec.ts` — stayed UNTRACKED (a
 * `git commit -am` skips a new file). Nothing anywhere said so: both helpers
 * are `export`ed, and an unused *export* trips neither
 * `@typescript-eslint/no-unused-vars` nor `noUnusedLocals`. The
 * `.vendas.e2e.spec.ts` suffix is the ONLY thing that routes a spec to the
 * `E2E gate (vendas)` lane, so the lane simply had one spec fewer and reported
 * green over a screen it never opened — the silent-pass class the whole
 * `ci-lanes` design exists to prevent.
 *
 * The check runs against the CHECKED-OUT tree, which is exactly why it works:
 * in a worktree holding the uncommitted spec it passes, and in CI — where only
 * tracked files exist — it fails until the spec is committed. Deleting the
 * helpers instead (a deliberately deferred spec) satisfies it just as well.
 */

/**
 * Fixture helpers that are exported for a reason other than a spec importing
 * them. Adding an entry means "this export is deliberately consumed by nothing
 * in `e2e/`" — which, for a seed helper, is almost never true.
 */
export const ALLOWED_UNUSED_FIXTURE_HELPERS: string[] = [];

/** `export async function seedFooFixtures(` / `export function cleanupFooFixtures(`. */
const FIXTURE_HELPER_DECL = /^export\s+(?:async\s+)?function\s+((?:seed|cleanup)\w*Fixtures)\b/gm;

const SEED_DATA = path.join(E2E_DIR, '_helpers', 'seed-data.ts');

/** This file, excluded from its own scan — see the `consumers` comment below. */
const SELF = fileURLToPath(import.meta.url);

/** An `import … from` whose specifier ends in `seed-data`, in any relative form. */
const IMPORTS_SEED_DATA = /from\s+['"][^'"]*\bseed-data['"]/;

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsFiles(full);
    return entry.isFile() && entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('e2e fixture helpers', () => {
  const declared = [...readFileSync(SEED_DATA, 'utf8').matchAll(FIXTURE_HELPER_DECL)]
    .map((match) => match[1])
    .filter((name): name is string => Boolean(name));

  // Same anchor as above: a scan that finds nothing passes vacuously.
  it('finds the exported fixture helpers it is supposed to police', () => {
    expect(declared.length).toBeGreaterThan(10);
  });

  it('has no exported seed/cleanup helper without a consumer', () => {
    // Two exclusions, both load-bearing. The declaring file itself, obviously —
    // and THIS file, which names the two Shopee helpers in the docblock above
    // and even quotes an import specifier as an example: scanning itself made
    // the guard pass vacuously against the exact case it was written for.
    // Requiring a real `import … from '…/seed-data'` narrows the rest, so a
    // helper reached through another helper still counts while prose never does.
    const consumers = tsFiles(E2E_DIR)
      .filter(
        (file) =>
          path.resolve(file) !== path.resolve(SEED_DATA) &&
          path.resolve(file) !== path.resolve(SELF),
      )
      .map((file) => readFileSync(file, 'utf8'))
      .filter((source) => IMPORTS_SEED_DATA.test(source));

    const orphans = declared
      .filter((name) => !ALLOWED_UNUSED_FIXTURE_HELPERS.includes(name))
      .filter((name) => {
        const used = new RegExp(String.raw`\b${name}\b`);
        return !consumers.some((source) => used.test(source));
      });

    expect(
      orphans,
      [
        'These fixture helpers are exported from e2e/_helpers/seed-data.ts and',
        'imported by nothing in e2e/ — almost always a spec that was written but',
        'never committed (an unused EXPORT fails neither ESLint nor tsc):',
        '',
        ...orphans.map((name) => `  - ${name}`),
        '',
        'Commit the spec that uses them, or delete the helpers if the spec is',
        'deliberately deferred. Until then the E2E lane its filename suffix',
        'selects runs one spec fewer and still reports green.',
      ].join('\n'),
    ).toEqual([]);
  });
});

/**
 * No `recursiveDelete` on a path that reaches the staging project (#728/#729).
 *
 * `db.recursiveDelete(ref)` issues one kindless all-descendants query per call —
 * `COLLECTION_GROUP * SELECT __name__ LIMIT 5000` — which Firestore Enterprise
 * cannot index, so it full-scans the WHOLE database and bills every document it
 * scanned. `stale-sweep.test.ts` guards the sweep, but nothing guarded the specs:
 * `inicio-dashboard.vendas.e2e.spec.ts` called it in an `afterAll` from #1499
 * until 2026-12, and in the week of 2026-12-14 that one line ran 263 times, scanned
 * ~430k documents per call and billed 72.7M read units — 58% of staging's reads.
 * The cost also grows on its own, because the staging database does.
 *
 * Use `deleteDocumentSubtree` (`@delfrance/data/admin`) instead. Emulator specs
 * (`*.emulator.e2e.spec.ts`, a free offline backend) and Vitest files (`*.test.ts`,
 * which never reach Firestore) are out of scope.
 */
const RECURSIVE_DELETE_CALL = /\.recursiveDelete\s*\(/;

/**
 * Comments are prose: a docblock may NAME the banned call, only code may make it.
 * A block comment counts only when it starts a line: a route glob such as
 * `'http://localhost:8888/**'` contains the same opening characters, and reading
 * it as a comment hides all the code up to the next docblock.
 */
function stripComments(source: string): string {
  return source.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function callsRecursiveDelete(source: string): boolean {
  return RECURSIVE_DELETE_CALL.test(stripComments(source));
}

describe('e2e cleanup cost', () => {
  const stagingFiles = tsFiles(E2E_DIR).filter(
    (file) => !file.endsWith('.emulator.e2e.spec.ts') && !file.endsWith('.test.ts'),
  );

  it('finds the staging-facing e2e files it is supposed to police', () => {
    expect(stagingFiles.length).toBeGreaterThan(30);
  });

  it('flags a real call and ignores the name in a comment', () => {
    expect(callsRecursiveDelete('await db().recursiveDelete(db().doc(id));')).toBe(true);
    expect(callsRecursiveDelete('await db()\n  .recursiveDelete (ref);')).toBe(true);
    // Near-misses: the shapes `stale-sweep.ts` legitimately carries in prose.
    expect(callsRecursiveDelete('// never db.recursiveDelete(ref) here')).toBe(false);
    expect(callsRecursiveDelete('/** went through `database.recursiveDelete(ref)` */')).toBe(false);
    expect(callsRecursiveDelete('await deleteDocumentSubtree(db(), ref);')).toBe(false);
  });

  it('never calls recursiveDelete against staging (#728/#729)', () => {
    const offenders = stagingFiles
      .filter((file) => callsRecursiveDelete(readFileSync(file, 'utf8')))
      .map((file) => path.relative(E2E_DIR, file));

    expect(
      offenders,
      [
        'These staging-facing e2e files call `recursiveDelete`, whose kindless',
        '`COLLECTION_GROUP *` query full-scans the whole Enterprise database on',
        'every call (#728/#729):',
        '',
        ...offenders.map((file) => `  - ${file}`),
        '',
        "Use `deleteDocumentSubtree` from '@delfrance/data/admin' instead, and",
        'assert its `failedDeletes === 0` and `truncated === false`.',
      ].join('\n'),
    ).toEqual([]);
  });
});

/**
 * `all-pages.smoke.spec.ts` is the only load, permission, page-error and theme
 * check some screens get, and its route list is written by hand: five pages were
 * added without it and nothing failed. Tie the list to the `app/(app)` tree.
 */
const APP_GROUP_DIR = path.join(E2E_DIR, '..', 'app', '(app)');

/**
 * The URL an App Router page file serves when it needs no parameter, else null.
 * Route groups `(x)` do not reach the URL; a `_private` folder is not routable.
 */
function staticRouteOf(file: string): string | null {
  const segments = file.split('/');
  if (!/^page\.(?:tsx|ts|jsx|js)$/.test(segments.pop() ?? '')) return null;
  if (segments.some((segment) => segment.startsWith('[') || segment.startsWith('_'))) return null;
  return '/' + segments.filter((segment) => !/^\(.*\)$/.test(segment)).join('/');
}

describe('all-pages smoke route list', () => {
  const onDisk = filesBelow(APP_GROUP_DIR)
    .map(staticRouteOf)
    .filter((route): route is string => route !== null)
    .sort();
  const excluded = Object.keys(SMOKE_EXCLUDED_ROUTES);

  it('finds the static (app) pages it is supposed to police', () => {
    expect(onDisk.length).toBeGreaterThan(50);
  });

  it('derives a route from a page file, and only from a static one', () => {
    expect(staticRouteOf('clientes/page.tsx')).toBe('/clientes');
    expect(staticRouteOf('nfe/(nfe)/exportar/page.tsx')).toBe('/nfe/exportar');
    // Near-misses: a parameter anywhere in the path, a test beside the page, a
    // private folder, and a component that is not a page.
    expect(staticRouteOf('clientes/[id]/page.tsx')).toBeNull();
    expect(staticRouteOf('produtos/[id]/editar/page.tsx')).toBeNull();
    expect(staticRouteOf('clientes/page.test.tsx')).toBeNull();
    expect(staticRouteOf('clientes/_components/page.tsx')).toBeNull();
    expect(staticRouteOf('clientes/layout.tsx')).toBeNull();
  });

  it('visits every static (app) route that is not excluded with a reason', () => {
    const expected = onDisk.filter((route) => !excluded.includes(route));
    const drift = {
      'missing from STATIC_ROUTES': expected.filter((route) => !STATIC_ROUTES.includes(route)),
      'in STATIC_ROUTES with no static page (or also excluded)': STATIC_ROUTES.filter(
        (route) => !expected.includes(route),
      ),
      'listed twice': STATIC_ROUTES.filter((route, i) => STATIC_ROUTES.indexOf(route) !== i),
    };

    expect(
      drift,
      [
        'e2e/helpers/static-routes.ts must list every page.tsx under app/(app) that',
        'renders without a parameter. Add a new page to STATIC_ROUTES so the smoke',
        'loads it; if the smoke cannot visit it, add it to SMOKE_EXCLUDED_ROUTES with',
        'the reason instead.',
      ].join('\n'),
    ).toEqual({
      'missing from STATIC_ROUTES': [],
      'in STATIC_ROUTES with no static page (or also excluded)': [],
      'listed twice': [],
    });
  });

  it('excludes only routes that exist, each with a reason', () => {
    const stale = Object.entries(SMOKE_EXCLUDED_ROUTES)
      .filter(([route, reason]) => !onDisk.includes(route) || reason.trim() === '')
      .map(([route]) => route);
    expect(stale, 'remove the entry when its page goes').toEqual([]);
  });
});
