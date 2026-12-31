import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import {
  INERT_PATTERNS,
  WORKSPACE_GLOB_ROOTS,
  attributeFile,
  closureOf,
  decide,
  decideByPaths,
  isInert,
  loadWorkspaces,
  parseArgs,
} from '../../../.github/scripts/e2e-affected.mjs';

/**
 * The scope decider behind every e2e lane (`.github/scripts/e2e-affected.mjs`).
 *
 * WHY IT IS TESTED HERE. This script decides whether a lane runs. If it answers
 * "skip" when it should answer "run", unverified code ships behind a green check —
 * which is the exact defect the whole e2e-gate design exists to remove, just
 * relocated from a `paths:` list into a script. So the skip direction is what
 * these tests hammer.
 *
 * The live-repo anchor at the bottom is the direct regression test for the
 * original bug: `apps/web` imports `@delfrance/integrations-nfe`,
 * `@delfrance/integrations-freight-br` and `@delfrance/storage`, and the old
 * hand-written `paths:` list named none of them.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A throwaway monorepo on disk, so the graph walk is tested on shapes we choose. */
function fixture(manifests) {
  const root = mkdtempSync(path.join(tmpdir(), 'e2e-affected-'));
  for (const [dir, json] of Object.entries(manifests)) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(json));
  }
  return root;
}

const temps = [];
const scratch = (manifests) => {
  const root = fixture(manifests);
  temps.push(root);
  return root;
};
/** An empty throwaway directory, torn down with the fixtures. */
const scratchDir = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'e2e-affected-cli-'));
  temps.push(root);
  return root;
};
afterAll(() => temps.forEach((t) => rmSync(t, { recursive: true, force: true })));

const GRAPH = {
  'apps/web': { name: 'web', dependencies: { mid: 'workspace:*' } },
  'apps/other': { name: 'other', dependencies: { lonely: 'workspace:*' } },
  'packages/mid': { name: 'mid', dependencies: { deep: 'workspace:*' } },
  'packages/deep': { name: 'deep' },
  'packages/lonely': { name: 'lonely' },
  'packages/integrations/chan': { name: 'chan' },
};

describe('e2e-affected: the dependency closure', () => {
  it('is transitive, so an indirect dependency still triggers the lane', () => {
    const ws = loadWorkspaces(scratch(GRAPH));
    expect([...closureOf(ws, ['web'])].sort()).toEqual(['deep', 'mid', 'web']);
  });

  it('excludes workspaces nothing in the closure depends on', () => {
    const ws = loadWorkspaces(scratch(GRAPH));
    const closure = closureOf(ws, ['web']);
    expect(closure.has('lonely')).toBe(false);
    expect(closure.has('other')).toBe(false);
  });

  it('grows when a lane declares extra roots', () => {
    const ws = loadWorkspaces(scratch(GRAPH));
    expect([...closureOf(ws, ['web', 'other'])].sort()).toEqual([
      'deep',
      'lonely',
      'mid',
      'other',
      'web',
    ]);
  });

  it('THROWS on an unknown root rather than resolving to nothing', () => {
    const ws = loadWorkspaces(scratch(GRAPH));
    // A typo'd root would otherwise make every path look "outside the closure",
    // so the lane would skip forever while reporting green. Loudest possible
    // failure is the only safe behaviour.
    expect(() => closureOf(ws, ['wbe'])).toThrow(/unknown --roots: wbe/);
  });

  it('attributes a nested package by LONGEST directory prefix', () => {
    const ws = loadWorkspaces(scratch(GRAPH));
    expect(attributeFile(ws, 'packages/integrations/chan/src/x.ts')?.name).toBe('chan');
  });
});

describe('e2e-affected: the verdict', () => {
  const ws = () => loadWorkspaces(scratch(GRAPH));

  const verdict = (files, roots = ['web']) => {
    const workspaces = ws();
    return decide({ workspaces, closure: closureOf(workspaces, roots), files });
  };

  it('runs when a closure member changed', () => {
    expect(verdict(['packages/deep/src/a.ts']).runE2e).toBe(true);
  });

  it('skips when every path belongs outside the closure', () => {
    expect(verdict(['apps/other/x.ts', 'packages/lonely/y.ts']).runE2e).toBe(false);
  });

  it('runs when ANY path is in the closure, even among many that are not', () => {
    expect(verdict(['apps/other/x.ts', 'packages/mid/y.ts', 'packages/lonely/z.ts']).runE2e).toBe(
      true,
    );
  });

  it('runs for a path belonging to no workspace at all', () => {
    // Root configs, firestore rules, CI definitions. Unattributable is never a
    // reason to skip — it is a reason to admit we do not know.
    for (const file of [
      'firestore.rules',
      'firestore.indexes.json',
      'pnpm-lock.yaml',
      'firebase.e2e.json',
      '.github/workflows/e2e-cadastros.yml',
      'some-new-toplevel-thing/x.ts',
    ]) {
      expect(verdict([file]).runE2e, `${file} must force a run`).toBe(true);
    }
  });

  it('treats documentation and agent tooling as inert', () => {
    expect(verdict(['README.md', '.claude/settings.json', 'LICENSE']).runE2e).toBe(false);
  });

  it('lets inert win over attribution, so a README inside the closure still skips', () => {
    expect(isInert('apps/web/README.md')).toBe(true);
    expect(verdict(['apps/web/README.md']).runE2e).toBe(false);
  });

  it('does NOT treat .github as inert, so a workflow edit self-tests', () => {
    expect(isInert('.github/workflows/e2e-vendas.yml')).toBe(false);
  });

  it('reports the path that forced the run, for the job summary', () => {
    const { reason, rows } = verdict(['apps/other/x.ts', 'packages/deep/b.ts']);
    expect(reason).toContain('packages/deep/b.ts');
    expect(rows.find((r) => r.file === 'apps/other/x.ts').kind).toBe('outside');
    expect(rows.find((r) => r.file === 'packages/deep/b.ts').kind).toBe('run');
  });
});

/**
 * VERSION SKEW — the CLI's behaviour when it cannot answer the question.
 *
 * These run the real script in a child process, because the thing under test is
 * what lands in `$GITHUB_OUTPUT` and what the process exit code is. Both are
 * invisible to an in-process import: the CLI block is guarded on
 * `process.argv[1]`, and the fail-safe lives in its `catch`.
 *
 * WHY IT MATTERS. GitHub runs a pull_request's workflow YAML from the MERGE REF
 * while the lanes check out the PR HEAD, so the caller is always >= this script and
 * never older. A branch predating a flag — or predating the whole file — is normal,
 * not exotic; it cost two red lanes on runs 31719660542 and 31704153529.
 */
describe('e2e-affected: the CLI fails safe in the direction its MODE declares', () => {
  const SCRIPT = resolve(REPO_ROOT, '.github/scripts/e2e-affected.mjs');

  /**
   * Run the CLI and return `{ status, outputs }`, where `outputs` is the parsed
   * `$GITHUB_OUTPUT` file.
   *
   * ⚠️ `GITHUB_STEP_SUMMARY` is deleted, not overridden with a temp path: on a CI
   * runner it is a real file, and the script appends its attribution table to it.
   * Leaving it set would splatter these fixtures across the job summary.
   */
  const runCli = (args, { script = SCRIPT } = {}) => {
    const dir = scratchDir();
    const outPath = path.join(dir, 'github-output.txt');
    writeFileSync(outPath, '');
    const env = { ...process.env, GITHUB_OUTPUT: outPath };
    delete env.GITHUB_STEP_SUMMARY;

    const proc = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
    const outputs = Object.fromEntries(
      readFileSync(outPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const eq = line.indexOf('=');
          return [line.slice(0, eq), line.slice(eq + 1)];
        }),
    );
    return { status: proc.status, outputs, stderr: proc.stderr };
  };

  /** A `--files` path that does not exist — the cheapest way to make it throw. */
  const MISSING_FILES = ['--files', path.join(tmpdir(), 'e2e-affected-no-such-file.txt')];

  it('POSITIVE CONTROL: a missing script exits non-zero and writes NOTHING', () => {
    // This is the failure the workflow-side `if !` guard exists for, and the reason
    // the script's own `catch` cannot cover it: node dies at module resolution, so
    // no JavaScript in this file ever runs. If this test ever goes green-with-output,
    // the guard in every lane has become unnecessary — check before removing it.
    const { status, outputs } = runCli(['--roots', '@delfrance/web', ...MISSING_FILES], {
      script: resolve(REPO_ROOT, '.github/scripts/does-not-exist.mjs'),
    });

    expect(status).not.toBe(0);
    expect(outputs).toEqual({});
  });

  it('a crash in --roots mode RUNS the lane', () => {
    // A wrong skip ships unverified code, so uncertainty must cost a CI run.
    const { status, outputs } = runCli(['--roots', '@delfrance/web', ...MISSING_FILES]);

    expect(status).toBe(0);
    expect(outputs.run_e2e).toBe('true');
    expect(outputs.reason).toContain('fail safe');
  });

  it('a crash in --only-paths mode does NOT run the live suite', () => {
    // The inversion. `--only-paths` serves `nfe-live` alone, which emits test
    // documents at SEFAZ homologação against a rate-limited endpoint
    // (cStat=656) — and `NFE_CI_LIVE_ENABLED=true` on this repo, so this is a
    // real emission path. The offline NF-e suite has already run and the gate
    // states out loud that live did not, so skipping is the cheap mistake here.
    // Before this rule the catch emitted `run_e2e=true` unconditionally, which
    // `ci-nfe.yml` maps straight onto `run_live`.
    const { status, outputs } = runCli(['--only-paths', 'apps/nfe', ...MISSING_FILES]);

    expect(status).toBe(0);
    expect(outputs.run_e2e).toBe('false');
    expect(outputs.reason).toContain('SEFAZ');
  });

  it('rejects an unrecognised flag instead of swallowing it as a value', () => {
    // The generalised skew: a flag added to the merge-ref YAML reaches an older
    // copy of this script. Silently absorbing `--brand-new-flag` as a value for
    // whichever flag preceded it is how a skewed run produces a WRONG verdict
    // rather than a loud one.
    expect(() => parseArgs(['--roots', 'a', '--brand-new-flag', 'z'])).toThrow(
      /unknown flag --brand-new-flag/,
    );
    // ...and legitimate values that merely LOOK odd still parse.
    expect(parseArgs(['--lane', 'nfe (live)', '--only-paths', 'apps/nfe']).onlyPaths).toEqual([
      'apps/nfe',
    ]);
  });

  it('routes that rejection through the mode-correct fail-safe, both ways', () => {
    // The throw is only useful if it lands in the same direction rule as any other
    // crash — otherwise a new flag would force SEFAZ traffic on every stale branch.
    const roots = runCli(['--roots', '@delfrance/web', '--brand-new-flag', 'z', ...MISSING_FILES]);
    expect(roots.outputs.run_e2e).toBe('true');

    const live = runCli(['--only-paths', 'apps/nfe', '--brand-new-flag', 'z', ...MISSING_FILES]);
    expect(live.outputs.run_e2e).toBe('false');
  });

  it('applies the same direction rule to an EMPTY changed-file list', () => {
    // Not a crash — a clean run that learned nothing. `collect` short-circuits only
    // on a non-`pull_request` event, a failed `gh api`, or the 3000-path truncation,
    // so a SUCCESSFUL `gh api` returning zero paths (a fully-reverted branch, an
    // empty commit) reaches `main()` with an empty list. That branch hardcoded
    // `true`, so it emitted at SEFAZ on a PR that changed nothing — the same
    // inversion as the catch, one function earlier.
    const dir = scratchDir();
    const empty = path.join(dir, 'empty.txt');
    writeFileSync(empty, '');

    const roots = runCli(['--roots', '@delfrance/web', '--files', empty]);
    expect(roots.outputs.run_e2e).toBe('true');

    const live = runCli(['--only-paths', 'apps/nfe', '--files', empty]);
    expect(live.outputs.run_e2e).toBe('false');
    expect(live.outputs.reason).toContain('SEFAZ');
  });

  it('still answers normally when nothing is wrong', () => {
    // Anti-vacuity: every assertion above is about failure paths. If the CLI were
    // broken outright they would all still pass.
    const dir = scratchDir();
    const files = path.join(dir, 'changed.txt');
    writeFileSync(files, 'apps/web/app/page.tsx\n');

    expect(runCli(['--roots', '@delfrance/web', '--files', files]).outputs.run_e2e).toBe('true');
    expect(runCli(['--only-paths', 'apps/nfe', '--files', files]).outputs.run_e2e).toBe('false');
  });
});

describe('e2e-affected: anchored to the real repo', () => {
  const workspaces = loadWorkspaces(REPO_ROOT);

  it("sees this monorepo's workspaces", () => {
    // Anti-vacuity: every assertion below is trivially true against an empty map.
    expect(workspaces.size).toBeGreaterThan(20);
    expect(workspaces.get('@delfrance/web')?.dir).toBe('apps/web');
  });

  it("puts the three packages the old paths: list forgot INSIDE apps/web's closure", () => {
    const closure = closureOf(workspaces, ['@delfrance/web']);

    // These are the actual defect. `apps/web` imports @delfrance/integrations-nfe
    // in 33 files, @delfrance/integrations-freight-br in 15 and @delfrance/storage
    // in 12 — and the hand-written `paths:` filter that used to gate the staging
    // lanes named none of them, so a change to any one shipped with zero e2e.
    for (const pkg of [
      '@delfrance/integrations-nfe',
      '@delfrance/integrations-freight-br',
      '@delfrance/storage',
      // Reached via tools/test-fixtures. A ruleset change breaks every staging
      // spec, so it has to be in the closure too.
      '@delfrance/rules-gen',
    ]) {
      expect(closure.has(pkg), `${pkg} must be in apps/web's dependency closure`).toBe(true);
    }
  });

  it('keeps the channel apps OUT, so their PRs still skip correctly', () => {
    const closure = closureOf(workspaces, ['@delfrance/web']);

    // The fix must not degenerate into "run everything". These are separate
    // deployables that apps/web does not import; PRs confined to them skipped e2e
    // before this change and must go on skipping it.
    for (const pkg of [
      '@delfrance/mercado-livre-app',
      '@delfrance/mercado-pago-app',
      '@delfrance/whatsapp-app',
      '@delfrance/nfe-app',
      '@delfrance/integrations-mercado-livre',
      '@delfrance/docs',
    ]) {
      expect(closure.has(pkg), `${pkg} must NOT be in apps/web's closure`).toBe(false);
    }
  });

  it('gives the emulator lane its functions root, which apps/web alone would miss', () => {
    expect(closureOf(workspaces, ['@delfrance/web']).has('@delfrance/functions')).toBe(false);
    expect(
      closureOf(workspaces, ['@delfrance/web', '@delfrance/functions']).has('@delfrance/functions'),
    ).toBe(true);
  });
});

/**
 * Every `--roots` invocation of the scope script, read off the real workflows:
 * `lanes` holds one `{ lane, roots, self }` each, where `lane` is the workflow's
 * file name, and `rootsFlags` counts the `--roots` flags seen, so a caller can
 * tell an invocation this regex could not parse from one that does not exist.
 *
 * Read from the YAML rather than restated here, so the assertions below follow
 * a lane whose roots change and cover a lane added later. Comment lines are
 * dropped first; the flags sit on continuation lines of one shell command.
 */
function laneInvocations() {
  const dir = path.join(REPO_ROOT, '.github', 'workflows');
  const lanes = [];
  let rootsFlags = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.yml'))) {
    const code = readFileSync(path.join(dir, file), 'utf8')
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    rootsFlags += [...code.matchAll(/--roots\b/g)].length;
    for (const match of code.matchAll(
      /--roots((?:\s+@[\w/-]+)+)\s*\\\s*--self((?:\s+[\w./-]+)+)/g,
    )) {
      lanes.push({
        lane: file,
        roots: match[1].trim().split(/\s+/),
        self: match[2].trim().split(/\s+/),
      });
    }
  }
  return { lanes, rootsFlags };
}

/**
 * The two INERT_PATTERNS entries that are not documentation: `.codex/` and the
 * `*.test.js` files under `packages/config-eslint/rules/`.
 *
 * Each skips EVERY lane for a path that used to run every lane, so each is only
 * sound while its premise holds: no lane executes those files. The premise is
 * pinned here against the real repo, next to the behaviour.
 */
describe('e2e-affected: backstop tests and .codex are inert', () => {
  const workspaces = loadWorkspaces(REPO_ROOT);
  const { lanes, rootsFlags } = laneInvocations();

  const BACKSTOP = 'packages/config-eslint/rules/ci-lane-gates.test.js';
  const RULE_SOURCE = 'packages/config-eslint/rules/no-focused-test.js';

  /** One lane's verdict for a change set, with that lane's own roots and `--self`. */
  const verdictFor = ({ roots, self }, files) =>
    decide({ workspaces, closure: closureOf(workspaces, roots), files, selfPaths: self });

  it('reads every lane out of the workflows (anti-vacuity)', () => {
    // A regex that stopped matching would hand every `for (const lane of lanes)`
    // below an empty list — and a `--roots` invocation it cannot parse (flags in
    // another order, say) would be a lane these assertions silently leave out.
    expect(lanes.length).toBe(rootsFlags);
    expect(lanes.length).toBeGreaterThanOrEqual(11);
    expect(lanes.map((l) => l.lane)).toEqual(
      expect.arrayContaining(['ci-rules.yml', 'ci-storage.yml', 'e2e-vendas.yml']),
    );
    for (const { lane, roots, self } of lanes) {
      expect(roots.length, `${lane} roots`).toBeGreaterThan(0);
      expect(self, `${lane} --self`).toContain(`.github/workflows/${lane}`);
    }
  });

  it('treats the backstop tests and .codex as inert', () => {
    for (const file of [
      BACKSTOP,
      'packages/config-eslint/rules/e2e-affected.test.js',
      // `rules/lib/*.test.js` are collected by the same vitest include.
      'packages/config-eslint/rules/lib/repo-scan.test.js',
      '.codex/config.toml',
      '.codex/verify-codex-push.mjs',
      '.codex/skills/github-workflow-routing/agents/openai.yaml',
    ]) {
      expect(isInert(file), file).toBe(true);
    }
  });

  it('keeps the rule sources, the shared helpers and every near-miss attributable', () => {
    for (const file of [
      // What every workspace's lint loads.
      RULE_SOURCE,
      'packages/config-eslint/index.js',
      'packages/config-eslint/react.js',
      // Imported by index tests in apps/web, apps/shopee, packages/schemas, …
      'packages/config-eslint/rules/lib/required-index.js',
      'packages/config-eslint/rules/lib/required-index.d.ts',
      'packages/config-eslint/rules/__fixtures__/indexes-ok.json',
      // The manifest and the config that decide what `CI test` collects.
      'packages/config-eslint/package.json',
      'packages/config-eslint/vitest.config.ts',
      // Not `.test.js`, not under `rules/`, or not that workspace at all.
      'packages/config-eslint/rules/x.test.ts',
      'packages/config-eslint/rules/x.test.js.snap',
      'packages/config-eslint/x.test.js',
      'packages/config-eslint-extra/rules/x.test.js',
      'apps/web/packages/config-eslint/rules/x.test.js',
      'apps/web/lib/x.test.js',
      '.codexrc',
      'tools/.codex/x.mjs',
    ]) {
      expect(isInert(file), file).toBe(false);
    }
  });

  it('skips every lane for a change set of only backstop tests and .codex', () => {
    for (const lane of lanes) {
      const verdict = verdictFor(lane, [BACKSTOP, '.codex/config.toml']);
      expect(verdict.runE2e, lane.lane).toBe(false);
      expect(verdict.rows.map((r) => r.kind)).toEqual(['inert', 'inert']);
    }
  });

  it('still runs every lane when a lint rule SOURCE changes', () => {
    // `@delfrance/config-eslint` is in every lane's closure: each root workspace
    // declares it to lint with. No lane runs that lint (ci.yml's `CI lint` does),
    // so this is the conservative direction, pinned so that widening the inert
    // pattern past the test files is a decision and not an accident.
    for (const lane of lanes) {
      expect(verdictFor(lane, [RULE_SOURCE]).runE2e, lane.lane).toBe(true);
      expect(verdictFor(lane, [BACKSTOP, RULE_SOURCE]).runE2e, lane.lane).toBe(true);
    }
  });

  it('still runs a lane whose own workflow is edited together with a backstop', () => {
    // The usual shape of a CI change: a workflow plus the backstop that pins it.
    // The inert backstop must not mask the workflow edit for the lane that owns
    // it — and must not drag the other lanes in.
    for (const lane of lanes) {
      const own = `.github/workflows/${lane.lane}`;
      expect(verdictFor(lane, [BACKSTOP, own]).runE2e, `${lane.lane} with its own workflow`).toBe(
        true,
      );
      const other = lanes.find((l) => !lane.self.includes(`.github/workflows/${l.lane}`));
      expect(
        verdictFor(lane, [BACKSTOP, `.github/workflows/${other.lane}`]).runE2e,
        `${lane.lane} with ${other.lane}`,
      ).toBe(false);
    }
    // The reusable engine belongs to the three E2E lanes and to nobody else.
    const withEngine = lanes
      .filter((lane) => verdictFor(lane, [BACKSTOP, '.github/workflows/e2e-reusable.yml']).runE2e)
      .map((l) => l.lane);
    expect(withEngine.sort()).toEqual(['e2e-cadastros.yml', 'e2e-emulator.yml', 'e2e-vendas.yml']);
  });

  it('still runs on a closure member or an unattributable path in the same change set', () => {
    for (const lane of lanes) {
      const member = `${workspaces.get(lane.roots[0]).dir}/src/x.ts`;
      expect(verdictFor(lane, [BACKSTOP, '.codex/hooks.json', member]).runE2e, lane.lane).toBe(
        true,
      );
      expect(verdictFor(lane, ['.codex/hooks.json', 'pnpm-lock.yaml']).runE2e, lane.lane).toBe(
        true,
      );
      // The scope script itself is unattributable, so its own edits run everything.
      expect(
        verdictFor(lane, [BACKSTOP, '.github/scripts/e2e-affected.mjs']).runE2e,
        lane.lane,
      ).toBe(true);
    }
  });

  it('runs when --self is missing, inert files or not', () => {
    // An empty `--self` must keep falling back to "unattributable therefore run".
    const verdict = decide({
      workspaces,
      closure: closureOf(workspaces, ['@delfrance/rules-gen']),
      files: [BACKSTOP, '.github/workflows/ci-shopee.yml'],
      selfPaths: [],
    });
    expect(verdict.runE2e).toBe(true);
  });

  it('leaves --only-paths mode deciding on the declared prefixes alone', () => {
    const prefixes = ['packages/integrations/nfe', 'apps/nfe'];
    expect(decideByPaths({ files: [BACKSTOP, '.codex/config.toml'], prefixes }).runE2e).toBe(false);
    expect(decideByPaths({ files: [BACKSTOP, 'apps/nfe/lib/x.ts'], prefixes }).runE2e).toBe(true);
  });

  // ---- The premise: no lane executes what the two patterns skip --------------

  it("matches exactly what @delfrance/config-eslint's vitest config collects", () => {
    // The pattern is that workspace's `include` glob, rooted at the repo. If the
    // include moves or widens, the inert pattern has to move with it.
    const config = readFileSync(
      path.join(REPO_ROOT, 'packages/config-eslint/vitest.config.ts'),
      'utf8',
    );
    expect(config).toContain("include: ['rules/**/*.test.js']");
    expect(INERT_PATTERNS.map(String)).toContain(
      String(/^packages\/config-eslint\/rules\/.*\.test\.js$/),
    );
  });

  it('is only sound while no workflow names either workspace in a filter', () => {
    // ci.yml's `CI test` runs both suites by NOT filtering them out, and every
    // lane passes an explicit `--filter` list. A workflow that names
    // `@delfrance/config-eslint` or `@delfrance/codex-config` either excludes the
    // suite from `CI test` (it then runs nowhere on a backstop-only PR) or runs it
    // in a lane (which the inert pattern would then wrongly skip).
    const named = namesAgentToolingWorkspace(
      Object.fromEntries(
        readdirSync(path.join(REPO_ROOT, '.github', 'workflows'))
          .filter((f) => f.endsWith('.yml'))
          .map((f) => [f, readFileSync(path.join(REPO_ROOT, '.github', 'workflows', f), 'utf8')]),
      ),
    );
    expect(
      named,
      'a workflow names a workspace whose files INERT_PATTERNS skips — revisit the pattern',
    ).toEqual([]);
  });

  it('is only sound while every ci.yml --filter names one whole workspace', () => {
    // The check above catches the two names. It cannot see a filter that drops
    // the suites WITHOUT naming them (`'!./packages/*'`, `'!@delfrance/config-*'`),
    // and ci.yml is the one place that matters: `CI test` is the only job that
    // runs them. So every `--filter` there has to be a plain, optionally negated,
    // package name — the only form whose effect on these two workspaces the
    // name check can read off the line.
    const ci = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const { filters, unreadable } = ciFilters(ci);
    // Anti-vacuity: the exclusion list of `CI test` is being read at all.
    expect(filters).toContain("'!@delfrance/web'");
    expect(filters.length).toBeGreaterThanOrEqual(9);
    expect(
      unreadable,
      'a ci.yml --filter is a pattern, a path or a dependency range — check that `CI test` still runs @delfrance/config-eslint and @delfrance/codex-config, then widen this assertion',
    ).toEqual([]);
  });

  it('reports a ci.yml filter that is not one whole workspace name (synthetic)', () => {
    const source = [
      '          pnpm turbo run test \\',
      "            --filter '!@delfrance/web' \\",
      "            --filter '!./packages/*' \\",
      "            --filter '!@delfrance/config-*' \\",
      '            --filter=@delfrance/nfe-app... \\',
      '            --filter "...@delfrance/schemas"',
      '        # pnpm --filter ./apps/* test',
      '        run: pnpm --fail-if-no-match --filter @delfrance/web exec vitest run --shard=1/2',
    ].join('\n');
    expect(ciFilters(source)).toEqual({
      filters: [
        "'!@delfrance/web'",
        "'!./packages/*'",
        "'!@delfrance/config-*'",
        '@delfrance/nfe-app...',
        '"...@delfrance/schemas"',
        '@delfrance/web',
      ],
      unreadable: [
        "ci.yml:3 '!./packages/*'",
        "ci.yml:4 '!@delfrance/config-*'",
        'ci.yml:5 @delfrance/nfe-app...',
        'ci.yml:6 "...@delfrance/schemas"',
      ],
    });
  });

  it('reports a workflow that does name one, and ignores a comment (synthetic)', () => {
    expect(
      namesAgentToolingWorkspace({
        'ci.yml':
          "          pnpm turbo run test \\\n            --filter '!@delfrance/config-eslint'\n",
        'ci-x.yml': '        run: pnpm --filter @delfrance/codex-config test\n',
        'ok.yml':
          '    # packages/config-eslint/rules/x.test.js pins this\n' +
          '    # pnpm --filter @delfrance/config-eslint test\n' +
          '        run: pnpm turbo run lint --filter @delfrance/config-eslint-extra\n',
      }),
    ).toEqual(['ci-x.yml:1', 'ci.yml:2']);
  });
});

/**
 * `file:line` of every non-comment workflow line naming `@delfrance/config-eslint`
 * or `@delfrance/codex-config` as a whole package name.
 */
function namesAgentToolingWorkspace(workflows) {
  const hits = [];
  for (const [file, source] of Object.entries(workflows)) {
    source.split(/\r?\n/).forEach((line, i) => {
      if (line.trim().startsWith('#')) return;
      if (/@delfrance\/(?:config-eslint|codex-config)(?![\w-])/.test(line)) {
        hits.push(`${file}:${i + 1}`);
      }
    });
  }
  return hits.sort();
}

/**
 * Every `--filter` argument on a non-comment line of ci.yml, as written, and the
 * `ci.yml:line argument` of each one that is not exactly one workspace name,
 * optionally negated and optionally quoted.
 */
function ciFilters(source) {
  const filters = [];
  const unreadable = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (line.trim().startsWith('#')) return;
    for (const [, argument] of line.matchAll(/--filter(?:=|\s+)(\S+)/g)) {
      filters.push(argument);
      if (!/^(['"]?)!?@delfrance\/[\w-]+\1$/.test(argument)) {
        unreadable.push(`ci.yml:${i + 1} ${argument}`);
      }
    }
  });
  return { filters, unreadable };
}

/**
 * `tools/deploy-env` is a build input of every functions codebase.
 *
 * All nine `build.mjs` / `prepare-deploy.mjs` import it by relative path, which
 * the graph walk cannot see: seven app manifests did not declare it, so a change
 * there skipped every lane but `ci-amazon` and `ci-loja-integrada`. The edge is
 * now a `devDependencies` line in each; `cross-workspace-relative-imports.test.js`
 * is what stops the next undeclared relative import.
 */
describe('e2e-affected: tools/deploy-env selects the lanes that build with it', () => {
  const workspaces = loadWorkspaces(REPO_ROOT);
  const { lanes } = laneInvocations();
  const runs = (file) =>
    lanes
      .filter(
        ({ roots, self }) =>
          decide({
            workspaces,
            closure: closureOf(workspaces, roots),
            files: [file],
            selfPaths: self,
          }).runE2e,
      )
      .map((l) => l.lane)
      .sort();

  it('runs every lane that builds or serves a functions bundle', () => {
    expect(workspaces.get('@delfrance/deploy-env')?.dir).toBe('tools/deploy-env');
    for (const file of ['tools/deploy-env/build-env.mjs', 'tools/deploy-env/deploy-lock.mjs']) {
      expect(runs(file), file).toEqual(
        expect.arrayContaining([
          // `prepare-deploy.mjs`, served to the tasks emulator.
          'ci-amazon.yml',
          'ci-loja-integrada.yml',
          'ci-mercado-livre.yml',
          'ci-shopee.yml',
          // `pnpm --filter @delfrance/functions build`, served to the emulators.
          'ci-storage.yml',
          'e2e-cadastros.yml',
          'e2e-emulator.yml',
          'e2e-vendas.yml',
          // Their apps carry a functions codebase that builds the same way.
          'ci-freight.yml',
          'ci-nfe.yml',
        ]),
      );
    }
  });

  it('still skips the one lane that builds no functions bundle', () => {
    // The fix must not degenerate into "deploy-env runs everything".
    expect(runs('tools/deploy-env/build-env.mjs')).not.toContain('ci-rules.yml');
    expect(closureOf(workspaces, ['@delfrance/rules-gen']).has('@delfrance/deploy-env')).toBe(
      false,
    );
  });

  it('declares the edge in devDependencies, never in dependencies', () => {
    // It is a build-time tool everywhere. In `apps/functions` the difference is
    // load-bearing: that manifest's `dependencies` block is copied verbatim into
    // a deploy artifact that plain `npm install` resolves, so a `workspace:*`
    // spec there breaks the deploy (`runtime-deps-pinned.test.js` reds on it).
    for (const dir of [
      'apps/amazon',
      'apps/functions',
      'apps/loja-integrada',
      'apps/melhor-envio',
      'apps/mercado-livre',
      'apps/mercado-pago',
      'apps/nfe',
      'apps/shopee',
      'apps/whatsapp',
    ]) {
      const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, dir, 'package.json'), 'utf8'));
      expect(manifest.devDependencies?.['@delfrance/deploy-env'], dir).toBe('workspace:*');
      expect(manifest.dependencies?.['@delfrance/deploy-env'], dir).toBeUndefined();
    }
  });
});

/**
 * The `packages:` globs of `pnpm-workspace.yaml`, read with a line-anchored
 * regex (no YAML dependency here, the `runtime-deps-pinned.test.js` precedent):
 * the block is a flat list of `  - 'glob'` lines, and it ends at the first line
 * that is not one.
 */
function workspaceGlobs(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const start = lines.findIndex((l) => /^packages:\s*$/.test(l));
  if (start === -1) return [];
  const globs = [];
  for (const line of lines.slice(start + 1)) {
    const match = line.match(/^\s+-\s+'?([^'\s]+)'?\s*$/);
    if (!match) break;
    globs.push(match[1]);
  }
  return globs;
}

/**
 * Both directions of the mirror. Only `<root>/*` globs are scanned by
 * `loadWorkspaces`; the agent-tooling workspaces (`.claude/hooks`, `.codex`) are
 * single directories that no lane attributes, so they are left out.
 */
function mirrorGaps(globs, roots) {
  const fromYaml = globs
    .filter((g) => g.endsWith('/*'))
    .map((g) => g.slice(0, -'/*'.length))
    .filter((r) => !r.startsWith('.claude') && !r.startsWith('.codex'));
  return {
    missingFromScript: fromYaml.filter((r) => !roots.includes(r)),
    staleInScript: roots.filter((r) => !fromYaml.includes(r)),
    fromYaml,
  };
}

describe('e2e-affected: WORKSPACE_GLOB_ROOTS mirrors pnpm-workspace.yaml', () => {
  // Nothing else tests this mirror. A workspace glob missing from the script
  // makes every path under it unattributable, and an unattributable path runs
  // EVERY lane, the three staging E2E lanes included (#1928, the infra glob).
  const globs = workspaceGlobs(readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8'));

  it('parses the real packages: block (anti-vacuity)', () => {
    // A regex that stopped matching (a quoting change, say) would hand the
    // assertions below an empty list, which every mirror satisfies.
    const { fromYaml } = mirrorGaps(globs, WORKSPACE_GLOB_ROOTS);
    expect(fromYaml.length).toBeGreaterThanOrEqual(5);
    expect(fromYaml).toEqual(expect.arrayContaining(['apps', 'infra', 'packages', 'tools']));
  });

  it('names every workspace glob root in the script, and nothing else', () => {
    const { missingFromScript, staleInScript } = mirrorGaps(globs, WORKSPACE_GLOB_ROOTS);
    expect(missingFromScript, 'add these to WORKSPACE_GLOB_ROOTS').toEqual([]);
    expect(staleInScript, 'no pnpm-workspace.yaml glob has these roots').toEqual([]);
  });

  it('reports a glob root the script forgot, and a stale one (synthetic)', () => {
    const fake = ['.claude/hooks', '.codex', 'apps/*', 'infra/*', 'packages/*', 'tools/*'];
    expect(mirrorGaps(fake, ['apps', 'packages', 'tools']).missingFromScript).toEqual(['infra']);
    expect(mirrorGaps(fake, ['apps', 'infra', 'packages', 'tools', 'old']).staleInScript).toEqual([
      'old',
    ]);
    expect(mirrorGaps(fake, ['apps', 'infra', 'packages', 'tools']).missingFromScript).toEqual([]);
  });

  it('attributes a relay-only change to its workspace, so the web lanes skip it', () => {
    const workspaces = loadWorkspaces(REPO_ROOT);
    expect(workspaces.get('@delfrance/infra-amazon-relay')?.dir).toBe('infra/amazon-relay');
    const verdict = decide({
      workspaces,
      closure: closureOf(workspaces, ['@delfrance/web']),
      files: ['infra/amazon-relay/lib/relayStack.ts'],
    });
    expect(verdict.runE2e).toBe(false);
    expect(verdict.rows[0]?.kind).toBe('outside');
  });

  it('parses the quoted and the bare list forms, and stops at the next key', () => {
    expect(workspaceGlobs("packages:\n  - 'apps/*'\n  - tools/*\ncatalog:\n  - 'x/*'\n")).toEqual([
      'apps/*',
      'tools/*',
    ]);
  });
});
