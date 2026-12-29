import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { jobBlocks, stripComments } from './lib/workflow-scan.js';

/**
 * Repo invariant: every workflow job that BUILDS a Cloud Functions bundle must
 * supply `FUNCTIONS_REGION`.
 *
 * This is the mirror image of `delfrance/no-hardcoded-gcp-region`. That rule bans a
 * region literal in source, because a hardcoded fallback is how this project ended
 * up running functions, queues and Firestore in three regions with nothing ever
 * failing — an enqueue against the wrong region is DROPPED while the route still
 * returns 200 (#1108), so the first signal was the inter-region transfer bill.
 *
 * Removing those fallbacks fixes the silence and creates one new way to break: a
 * build with no region now REFUSES (`requireBuildRegion`, tools/deploy-env). That is
 * the intended trade — loud beats silent — but it means every surface that builds a
 * bundle has to supply the value, and a workflow that forgets goes red for a reason
 * that reads like an unrelated build error.
 *
 * Not hypothetical either. `ci-storage.yml`'s emulator lane carried the comment "the
 * function region resolves from the FUNCTIONS_REGION param default — no env needed
 * here". It happened to survive, because the JOB sets one; the comment was simply
 * wrong, and nothing would have caught it if it had been right.
 *
 * This is a test rather than an ESLint rule because the invariant lives in workflow
 * YAML, which ESLint never sees. Failing it fails CI exactly like a lint error would.
 *
 * ⚠️ Not a YAML parse, deliberately — same reason `ci-lane-gates.test.js` gives:
 * `on:` is a YAML 1.1 boolean, so a naive parse keys that block as `true` and a test
 * reading it sees `undefined` for every file and passes vacuously. A line scan cannot
 * develop that failure mode.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Commands whose job needs a region, and the variable each one needs.
 *
 * ⚠️ **MEASURED, not enumerated.** Every entry here corresponds to a run that
 * actually went red — the same standard `REGIONS_WITHOUT_TASKS` sets in
 * `preflight.mjs`. A speculative list would rot; this one grows only when something
 * breaks, which is also the only way to know a command really resolves a region.
 *
 *  - `functions build` / `prepare-deploy` inline FUNCTIONS_REGION into the bundle
 *    (prepare-deploy calls build.mjs one level down).
 *  - `test:firestore` drives the real ML webhook route, which enqueues through
 *    `mlTasksRegion()`.
 *  - `test:tasks` drives the enqueue AND the task function, which must agree.
 *  - `playwright test` builds apps/web, whose callables read
 *    NEXT_PUBLIC_FUNCTIONS_REGION — inlined at build time, so it is the BUILD that
 *    needs it, not the test run.
 *
 * ⚠️ **`filter` makes a row WORKSPACE-scoped, and it exists because the command
 * string stopped identifying the variable.** `test:tasks` is a script NAME, not a
 * lane: `ci-mercado-livre.yml` runs `@delfrance/mercado-livre-app`'s and reads
 * `MERCADO_LIVRE_TASKS_REGION`, `ci-shopee.yml` runs `@delfrance/shopee-app`'s and
 * reads `SHOPEE_TASKS_REGION`, `ci-loja-integrada.yml` runs
 * `@delfrance/loja-integrada-app`'s and reads `LOJA_INTEGRADA_TASKS_REGION`, and
 * `ci-amazon.yml` runs `@delfrance/amazon-app`'s and reads `AMAZON_TASKS_REGION`.
 * Without a scope the rows would each demand EVERY channel's variable of EVERY
 * job, so every lane would have to set a region belonging to another channel's
 * enqueuer — a value that is read nowhere and reads to the next person as if it
 * were. A row WITHOUT `filter` stays file-wide on purpose (the
 * three build shapes really do apply to every job that runs them).
 */
const REGION_COMMANDS = [
  { command: 'functions build', variable: 'FUNCTIONS_REGION' },
  // ⚠️ `ci.yml` is the lane with no `paths:` on `pull_request:` — it runs on
  // EVERY PR — and its `turbo run build` compiles apps/functions through
  // `node build.mjs` → `requireBuildRegion('FUNCTIONS_REGION')`, which throws.
  // The dependency was measured (ci.yml's own `env:` comment records it); it
  // simply is not a shape the entries above match.
  { command: 'turbo run build', variable: 'FUNCTIONS_REGION' },
  { command: 'prepare-deploy', variable: 'FUNCTIONS_REGION' },
  {
    command: 'test:firestore',
    variable: 'MERCADO_LIVRE_TASKS_REGION',
    filter: '@delfrance/mercado-livre-app',
  },
  {
    command: 'test:tasks',
    variable: 'MERCADO_LIVRE_TASKS_REGION',
    filter: '@delfrance/mercado-livre-app',
  },
  {
    command: 'test:tasks',
    variable: 'SHOPEE_TASKS_REGION',
    filter: '@delfrance/shopee-app',
  },
  {
    command: 'test:tasks',
    variable: 'LOJA_INTEGRADA_TASKS_REGION',
    filter: '@delfrance/loja-integrada-app',
  },
  {
    command: 'test:tasks',
    variable: 'AMAZON_TASKS_REGION',
    filter: '@delfrance/amazon-app',
  },
  { command: 'playwright test', variable: 'NEXT_PUBLIC_FUNCTIONS_REGION' },
  // `functions-deploy-run.mjs deploy` runs `firebase deploy`, whose predeploy hooks
  // run `tools/deploy-env/preflight.mjs` FIRST — and that refuses outright, before
  // any build, when FUNCTIONS_REGION is unset (every codebase) or
  // MERCADO_LIVRE_TASKS_REGION is (the mercado-livre leg). Measured against the
  // preflight's own `inlined` table, where both defaults are `null`. The ML row
  // stays file-wide rather than filtered: the leg is a matrix value, so the job
  // body never names the codebase.
  { command: 'functions-deploy-run.mjs deploy', variable: 'FUNCTIONS_REGION' },
  { command: 'functions-deploy-run.mjs deploy', variable: 'MERCADO_LIVRE_TASKS_REGION' },
];

/**
 * Workflows known to run at least one of those commands. An anchor list, so the
 * pathspec below cannot quietly stop matching and leave this suite passing over an
 * empty set — the failure mode every glob-driven guard in this directory has to
 * defend against.
 */
const KNOWN_BUILDERS = [
  '.github/workflows/ci.yml',
  '.github/workflows/ci-amazon.yml',
  '.github/workflows/ci-loja-integrada.yml',
  '.github/workflows/ci-mercado-livre.yml',
  '.github/workflows/ci-shopee.yml',
  '.github/workflows/ci-storage.yml',
  '.github/workflows/deploy-functions-production.yml',
  // Not e2e-emulator.yml: since it shards through the engine below it only
  // delegates, and it builds no functions bundle of its own.
  '.github/workflows/e2e-reusable.yml',
];

/** Tracked + untracked, so a new workflow counts before it is committed. */
function findWorkflows() {
  const ls = (...args) =>
    execFileSync('git', [...args, '--', ':(glob).github/workflows/*.y*ml'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);

  return [...new Set([...ls('ls-files'), ...ls('ls-files', '--others', '--exclude-standard')])];
}

/**
 * ⚠️ Normalize line endings. `core.autocrlf=true` checks these files out as CRLF on
 * Windows while CI sees LF, and every scan below is line-oriented. A vacuous local
 * green is exactly what these guards exist to prevent.
 */
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

/**
 * A reusable workflow's caller supplies no env, so `uses:` inherits the callee's.
 * Treat a job that only delegates as covered — the callee is checked on its own.
 */
const delegates = (body) => /^\s*uses:\s*\.\/\.github\/workflows\//m.test(body);

const runsRegionCommand = (source) =>
  REGION_COMMANDS.some(({ command }) => source.includes(command));

/**
 * The single per-job walk every assertion below reads through.
 *
 * Returns the offenders AND, per REGION_COMMANDS index, whether that row matched
 * a job at all. Sharing one walk is what makes the fourth floor honest: a scanner
 * that stopped matching produces an empty `offenders` list AND an all-false
 * `matched` list, so the floor fires instead of the offender assertion passing
 * over nothing.
 */
function scanJobs() {
  const offenders = [];
  const matched = REGION_COMMANDS.map(() => false);

  for (const file of findWorkflows()) {
    for (const [id, rawBody] of Object.entries(jobBlocks(read(file)))) {
      // ⚠️ Comments stripped FIRST. Anchoring `jobBlocks` to `jobs:` fixed the
      // comment-above-`jobs:` shape, but a comment at job indent BETWEEN two jobs
      // still lands in the preceding job's body — `jobBlocks` cannot know it
      // documents the next one. `includes(command)` would then match prose and
      // blame a job that really exists. A command named in a comment is not a
      // command, so scanning the stripped body settles it positionally-blind.
      const body = stripComments(rawBody);
      if (delegates(body)) continue;
      REGION_COMMANDS.forEach((entry, i) => {
        const { command, variable, filter } = entry;
        if (!body.includes(command)) return;
        // A workspace-scoped row only speaks for the job that runs THAT
        // workspace's script — see the `filter` note on REGION_COMMANDS.
        if (filter && !body.includes(filter)) return;
        matched[i] = true;
        if (new RegExp(`^\\s*${variable}\\s*:`, 'm').test(body)) return;
        offenders.push(`${file} › ${id} runs \`${command}\` without ${variable}`);
      });
    }
  }

  return { offenders, matched };
}

describe('a workflow that builds a functions bundle supplies its region', () => {
  it('finds every known builder', () => {
    const found = new Set(findWorkflows());
    const missing = KNOWN_BUILDERS.filter((p) => !found.has(p));

    expect(
      missing,
      [
        'These workflows were not found by the git pathspec. Either they moved',
        '(update KNOWN_BUILDERS) or `:(glob).github/workflows/*.y*ml` stopped matching',
        '— in which case this whole guard silently stopped checking anything:',
        ...missing.map((p) => `  - ${p}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('still parses jobs out of every known builder', () => {
    // ⚠️ Third anti-vacuity floor, and the one this file lacked. The two beside it
    // pin the git pathspec and REGION_COMMANDS, but BOTH read the file text — so
    // neither notices the PARSER. Mutation-tested: stub `jobBlocks` to `return {}`
    // and the assertion below passes 4/4 having examined no jobs at all.
    //
    // That matters more now that the parser lives in a shared module owned by
    // another guard: `jobBlocks` will next be edited for `ci-lane-gates`' benefit,
    // and nothing here would notice. `ci-lane-gates.test.js` pins ci.yml's real job
    // list, so a TOTAL break reds somewhere — but a break that empties only one
    // file's jobs would red nowhere.
    const unparsed = KNOWN_BUILDERS.filter((p) => Object.keys(jobBlocks(read(p))).length === 0);

    expect(
      unparsed,
      [
        '`jobBlocks` found NO jobs in these workflows, so the per-job scan below',
        'examines nothing and passes vacuously:',
        '',
        ...unparsed.map((p) => `  - ${p}`),
        '',
        'Either the workflow genuinely has no `jobs:` block (then drop it from',
        'KNOWN_BUILDERS), or lib/workflow-scan.js stopped parsing this shape.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('still recognises those builders by their commands', () => {
    // Guards the scan itself: if REGION_COMMANDS drifts from how the workflows
    // actually invoke things, the assertion below passes over an empty set.
    const unrecognised = KNOWN_BUILDERS.filter((p) => !runsRegionCommand(read(p)));

    expect(
      unrecognised,
      [
        'These are known to run a region-consuming command, but none of',
        `REGION_COMMANDS (${REGION_COMMANDS.map((c) => c.command).join(', ')})`,
        'appears in them. The assertion below would skip them and pass without',
        'checking anything:',
        ...unrecognised.map((p) => `  - ${p}`),
      ].join('\n'),
    ).toEqual([]);
  });

  /**
   * ⚠️ JOB level is the whole point. The first version of this guard asked whether
   * the FILE mentioned the variable anywhere, and that is exactly how two failures
   * got through: `ci-mercado-livre.yml` sets a region in its tasks job while the
   * firestore job — a sibling in the same file — set none, and the file-level scan
   * saw a match.
   *
   * ⚠️ A WORKFLOW-level `env:` block (indent 0) is attributed to no job, so a region
   * hoisted there reads as missing. That is the intended reading rather than a gap:
   * the failure message says to put it on the job, because a reader checking one job
   * should not have to scan the file to learn whether it is covered. No workflow uses
   * a top-level `env:` today.
   *
   * ⚠️ `jobBlocks` is anchored to the `jobs:` block, which this guard's own local
   * copy was not — see the note on the import and `lib/workflow-scan.js`. Do not
   * "simplify" it back to a bare indent match: `on:`'s sub-keys are at the same
   * indent as a job id, and blaming a comment on a job named `pull_request` is worse
   * than not checking at all.
   */
  it('every JOB that needs a region sets it', () => {
    const { offenders } = scanJobs();

    expect(
      offenders,
      [
        'These JOBS run a command that resolves a Google Cloud region, but never',
        'set the variable it reads. There is no default any more — the build or the',
        'enqueue REFUSES — so the lane fails with what reads like an unrelated',
        'error. Add it to that job’s own `env:` block; a sibling job in the same',
        'file having it does not help.',
        '',
        '  env:',
        '    FUNCTIONS_REGION: us-central1',
        '',
        '⚠️ A lane that hits REAL staging (e2e-reusable.yml) takes the region those',
        'functions are actually DEPLOYED to, which is not necessarily the region the',
        'rest of the repo targets — see ADR 0013.',
        '',
        'Offenders:',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('every REGION_COMMANDS entry matched at least one job', () => {
    // ⚠️ FOURTH anti-vacuity floor, and the one the `filter` field made
    // necessary. The three floors above all read the FILE: they prove the
    // pathspec still finds the workflows, that `jobBlocks` still parses them,
    // and that some REGION_COMMANDS string still appears somewhere in each known
    // builder. None of them notices a row that matches nothing at the JOB level
    // — which is exactly what a stale `filter` produces. Rename
    // `@delfrance/shopee-app`, or move `test:tasks` behind a variable, and the
    // Shopee row silently stops demanding anything while every other assertion
    // here stays green. Mutation-tested: flip either `filter` to a typo and only
    // this assertion fails.
    //
    // It is a per-ROW check, not a count, because two rows now share a command
    // string: a total is satisfied by one of them matching twice.
    const { matched } = scanJobs();
    const unmatched = REGION_COMMANDS.filter((_, i) => !matched[i]).map(
      (c) => `${c.command} → ${c.variable}${c.filter ? ` (filter: ${c.filter})` : ''}`,
    );

    expect(
      unmatched,
      [
        'These REGION_COMMANDS rows matched NO job in any workflow, so they demand',
        'nothing and the per-job assertion above passes over them silently.',
        '',
        'Either the command / filter string drifted from how the workflows actually',
        'invoke it (fix the row), or the lane that ran it is gone (delete the row).',
        'A row that matches nothing is not a guard, it is decoration:',
        ...unmatched.map((c) => `  - ${c}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('no workflow sets a region to an empty value', () => {
    // Blank counts as unset everywhere in this repo (#887) — `requireBuildRegion`
    // trims — so `FUNCTIONS_REGION:` with nothing after it reads as configured
    // and behaves as missing. That is the exact confusion these guards remove.
    const offenders = [];
    for (const file of findWorkflows()) {
      const lines = read(file).split('\n');
      lines.forEach((line, i) => {
        const match = /^\s*((?:NEXT_PUBLIC_)?[A-Z_]*REGION)\s*:\s*(.*)$/.exec(line);
        if (!match) return;
        const value = match[2].trim();
        if (value === '' || value === "''" || value === '""') {
          offenders.push(`${file}:${i + 1} ${match[1]}`);
        }
      });
    }

    expect(
      offenders,
      [
        'A region set to an empty value reads as configured and behaves as unset,',
        'which is the confusion this whole change removes. Give it a real value or',
        'delete the line:',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });
});
