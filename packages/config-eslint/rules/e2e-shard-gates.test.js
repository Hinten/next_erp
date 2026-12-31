import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { findBash, gateEnv, gateScript } from './lib/gate-exec.js';
import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';
import { jobBlocks, stripComments } from './lib/workflow-scan.js';

/**
 * The gate of a SHARDED e2e lane, executed: every shard decides the verdict.
 *
 * ## Why this exists
 *
 * `e2e-cadastros`, `e2e-vendas` and `e2e-emulator` each split one Playwright
 * selection across several jobs (`shard: i/N`). The jobs are a PARTITION, so a
 * gate that goes green without one of them certifies a lane where that part of
 * the suite proved nothing — and the pinned check is the gate, not the shards.
 *
 * `ci-lane-gates.test.js` (5d) READS the wiring: each shard job is in the
 * gate's `needs:`, its result is bound to an env var, and a `required` manifest
 * row carries that var. This file RUNS the `Verdict` script the workflow ships,
 * with synthetic job results and a stubbed `gh`, and asserts what comes out:
 * red when any single shard failed, was cancelled, was skipped while the lane
 * was in scope, has no result, or is not in the run's job list; green when all
 * of them passed, and when the scope job said the lane need not run.
 *
 * ⚠️ The shard jobs are taken from the WORKFLOW (`shard:` keys), not from a
 * list in this file, so a shard added without a manifest row fails here too.
 */

const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

/** The lanes this file expects to find sharded. A lane that stops sharding leaves it. */
const SHARDED_LANES = [
  '.github/workflows/e2e-cadastros.yml',
  '.github/workflows/e2e-emulator.yml',
  '.github/workflows/e2e-vendas.yml',
];

const BASH = findBash();

/** `<caller job id> / <called job id>`: what a call of e2e-reusable.yml publishes. */
const ENGINE_JOB = 'e2e';

/** The ids of the jobs that declare a `shard:` input, comments dropped. */
const shardJobs = (jobs) =>
  Object.keys(jobs).filter((id) => /^\s+shard\s*:/m.test(stripComments(jobs[id])));

/** Everything the harness needs to know about one lane's gate. */
function laneGate(file) {
  const jobs = jobBlocks(read(file));
  const gate = jobs.gate ?? '';
  const { stat, dynamic } = gateEnv(gate);
  const manifest = (stat.JOBS ?? '')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => {
      const [variable, cls, check] = l.split('|');
      return { variable, cls, check };
    });
  return { stat, dynamic, manifest, shards: shardJobs(jobs), script: gateScript(gate) };
}

/**
 * Run the gate's real script. `results` are the `needs.<job>.result` values by
 * manifest variable; `listed` is what the jobs API answers per check-run name
 * (default: the same conclusions), with a name left out meaning "not listed".
 */
function runGate({ stat, dynamic, manifest, script }, overrides = {}, listed = undefined) {
  const base = {
    GH_TOKEN: 'synthetic',
    REPO: 'owner/repo',
    RUN_ID: '1',
    PR: '1',
    CHANGES_RESULT: 'success',
    RUN_LANE: 'true',
    REASON: 'synthetic scope reason.',
    GUARD_FORK: 'false',
    GUARD_DISPATCH: 'false',
    ...Object.fromEntries(manifest.map((row) => [row.variable, 'success'])),
  };
  // A new `${{ … }}` input on a gate must reach this harness, or every case
  // would run with it unset and still report a verdict.
  expect(Object.keys(base).sort(), 'the harness and the gate disagree about its inputs').toEqual(
    [...dynamic].sort(),
  );

  const env = { ...base, ...overrides };
  const api =
    listed ??
    Object.fromEntries(manifest.map((row) => [row.check, env[row.variable] || 'skipped']));
  const dir = mkdtempSync(join(tmpdir(), 'e2e-shard-gate-'));
  const posix = (p) => p.split('\\').join('/');
  try {
    const jobsTsv = join(dir, 'jobs-api.tsv');
    writeFileSync(
      jobsTsv,
      Object.entries(api)
        .map(([check, conclusion]) => `${check}\t${conclusion}\n`)
        .join(''),
    );
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    // `gh` and `sleep` are shadowed by functions: nothing leaves this machine,
    // and the re-read loop of the job-existence check never actually waits.
    const prelude = ['gh() { cat "$GH_STUB_JOBS"; }', 'sleep() { :; }', ''].join('\n');
    const file = join(dir, 'gate.sh');
    writeFileSync(file, prelude + script + '\n');
    const r = spawnSync(BASH, [posix(file)], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...stat,
        ...env,
        GH_STUB_JOBS: posix(jobsTsv),
        GITHUB_STEP_SUMMARY: posix(summary),
        RUNNER_TEMP: posix(dir),
      },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('the three e2e lanes are the sharded ones, and each has shard rows to execute', () => {
  const callers = SHARDED_LANES.filter((file) => laneGate(file).shards.length >= 2);
  expect(callers, 'a lane listed here no longer declares two or more `shard:` jobs').toEqual(
    SHARDED_LANES,
  );

  // The reverse: a workflow that starts sharding must be listed, or its gate
  // is read by ci-lane-gates.test.js and executed by nothing.
  const workflows = gitLsFiles(['.github/workflows/*.yml']);
  expect(workflows.length, 'found no workflow files — the pathspec has rotted').toBeGreaterThan(10);
  expect(
    workflows.filter((file) => shardJobs(jobBlocks(read(file))).length > 0).sort(),
    'a workflow declares `shard:` jobs but is not in SHARDED_LANES, so its gate is never executed here',
  ).toEqual(SHARDED_LANES);
});

describe.skipIf(!BASH).each(SHARDED_LANES)('%s — the gate, executed per shard', (file) => {
  const lane = laneGate(file);
  const rowOf = (id) => lane.manifest.find((row) => row.check === `${id} / ${ENGINE_JOB}`);
  const gateName = lane.stat.LANE;

  it('every job that declares a `shard:` has a `required` manifest row', () => {
    expect(lane.script).toMatch(/^set -uo pipefail/);
    expect(gateName, 'the gate env declares no LANE').toMatch(/^E2E gate \(/);
    expect(
      lane.shards.filter((id) => rowOf(id)?.cls !== 'required'),
      [
        `${file}: these shard jobs have no \`required\` row \`<var>|required|<id> / ${ENGINE_JOB}\` in the gate's JOBS manifest.`,
        '',
        'The shards are a partition of one suite. A shard the gate does not read',
        'can fail, or never run, under a green required check.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('all jobs passed → verified', () => {
    const r = runGate(lane);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`::notice title=${gateName}::Every required job`);
  });

  it('nothing in scope and every job skipped → the one green-without-a-run path', () => {
    const skipped = Object.fromEntries(lane.manifest.map((row) => [row.variable, 'skipped']));
    const r = runGate(lane, { RUN_LANE: 'false', ...skipped });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`::notice title=${gateName}::No run was required`);
  });

  it('the scope job did not conclude → red, whatever the shards say', () => {
    const r = runGate(lane, { CHANGES_RESULT: 'failure' });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('The scope job concluded `failure`');
  });

  // One case per shard and per way of not passing: the point is that EACH
  // shard decides the verdict alone, with every other job green.
  for (const id of lane.shards) {
    const row = rowOf(id);
    if (!row) continue; // reported by the manifest-row test above
    const check = row.check;

    it.each(['failure', 'cancelled'])(`\`${check}\` concluded %s → red`, (conclusion) => {
      const r = runGate(lane, { [row.variable]: conclusion });
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(`\`${check}\` concluded \`${conclusion}\``);
    });

    it(`\`${check}\` skipped while the lane is in scope → red`, () => {
      const r = runGate(lane, { [row.variable]: 'skipped' });
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(`\`${check}\` was skipped and this gate cannot explain why`);
    });

    it(`no result for \`${check}\` (needs: and the manifest disagree) → red`, () => {
      const r = runGate(lane, { [row.variable]: '' });
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(`This gate has no result for \`${check}\``);
    });

    it(`\`${check}\` reported success but is not in the run's job list → red`, () => {
      const listed = Object.fromEntries(
        lane.manifest.filter((other) => other.check !== check).map((o) => [o.check, 'success']),
      );
      const r = runGate(lane, {}, listed);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(
        `\`needs\` reported success for \`${check}\`, but the job of that name in this run concluded \`missing\``,
      );
    });
  }
});

it('a bash for the gate harness exists wherever CI runs this suite', () => {
  // The executed half above skips only on a Windows machine without Git Bash.
  // On CI (Linux) a missing bash would turn it into a silent skip — refuse.
  if (process.env.CI) expect(BASH).toBeTruthy();
});
