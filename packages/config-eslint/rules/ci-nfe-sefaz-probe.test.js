import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from './lib/repo-scan.js';
import { jobBlocks, stripComments } from './lib/workflow-scan.js';

/**
 * `CI gate (nfe)` may end GREEN having verified nothing live — on purpose, and
 * only when SEFAZ-SP itself is unavailable. This file pins both halves of that.
 *
 * ## Why this exists
 *
 * On 2026-12-13 SEFAZ-SP went down (homologação and produção). `nfe-live`'s
 * first SEFAZ call timed out, the job failed, and `CI gate (nfe)` — a REQUIRED
 * check — blocked every PR that touched the NF-e paths until a third party came
 * back. #2413 let the job's status probe declare SEFAZ `unavailable`, skip the
 * live suites, and end green; the gate then passed with a loud WARNING.
 *
 * #2415 moved the red back where it is honest. A green `NFe live` that verified
 * nothing read as a false positive in the PR's check list, so the job's LAST
 * step now fails it on purpose when the probe said `unavailable`, a sticky PR
 * comment (`report-sefaz-status`) says SEFAZ is down, and the pinned gate
 * excuses that ONE failure so the PR still merges.
 *
 * That is a deliberate soft spot in a lane built to have none, so it is fenced:
 *
 *   1. Unavailability is detected in ONE step, before any emission, and only
 *      from the status probe (`test/helpers/sefaz-status-probe.ts` classifies;
 *      its offline unit test pins where the line sits).
 *   2. Every live step after the probe runs only on `available` AND keeps
 *      `success()`, so a failure after a passing probe still fails the job.
 *   3. The gate REQUIRES a verdict from every live job it certifies, excuses a
 *      live FAILURE only when the verdict is `unavailable` AND the jobs API shows
 *      the marker step as the sole failed step, and never on workflow_dispatch.
 *
 * Each of those can be broken by a one-line YAML edit that fails nothing else —
 * which is the class of silent-green this directory exists for.
 *
 * ⚠️ WHY THE GATE IS EXECUTED, NOT JUST SCANNED. Half of the contract is
 * behaviour: "unavailable passes WITH a warning" and "a failure after available
 * stays red" are outcomes of ~150 lines of shell interacting, not substrings.
 * So the second describe block extracts the gate's real `run:` body from the
 * workflow and runs it under bash with synthetic job results and a stubbed `gh`.
 * Nothing here touches the network.
 */

const FILE = '.github/workflows/ci-nfe.yml';
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

const PROBE_ID = 'sefaz-probe';
const PROBE_CONDITION = "${{ success() && steps.sefaz-probe.outputs.sefaz == 'available' }}";
const MARKER_CONDITION = "${{ success() && steps.sefaz-probe.outputs.sefaz == 'unavailable' }}";

/** A step's `name:`, or undefined. */
const stepName = (step) => step.match(/^\s*- name:\s*(.+?)\s*$/m)?.[1];

/** The `- …` items of a job's `steps:` list, raw. */
function stepsOf(jobBody) {
  const lines = jobBody.split('\n');
  const at = lines.findIndex((l) => /^\s+steps:\s*$/.test(l));
  if (at === -1) return [];
  const first = lines.slice(at + 1).find((l) => /^\s*- /.test(l));
  if (!first) return [];
  const itemIndent = first.match(/^\s*/)[0];
  const steps = [];
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith(`${itemIndent}- `)) steps.push([line]);
    else if (steps.length > 0) steps[steps.length - 1].push(line);
  }
  return steps.map((s) => s.join('\n'));
}

/** A step's own scalar key (`if`, `id`, `continue-on-error`), or undefined. */
function stepKey(step, key) {
  const m = stripComments(step).match(new RegExp(`^\\s*(?:- )?${key}\\s*:\\s*(.+?)\\s*$`, 'm'));
  return m?.[1];
}

/** True when a step's `run:` invokes a vitest suite through pnpm. */
const runsATestSuite = (step) => /\bpnpm\b[^\n]*\btest\b/.test(stripComments(step));

/** The workspace each live filter names, and so the directory its live config sits in. */
const LIVE_WORKSPACES = {
  '@delfrance/integrations-nfe': 'packages/integrations/nfe',
  '@delfrance/nfe-app': 'apps/nfe',
};
const LIVE_SCRIPT = 'vitest run --config vitest.live.config.ts';

/**
 * The version-skew pairs of a job body: `if [ -f <dir>/vitest.live.config.ts ]`
 * with ONE command per arm, as `{ dir, live, legacy }` (the two command lines).
 */
function liveCommandPairs(jobBody) {
  const pair =
    /^[ \t]*if \[ -f (\S+)\/vitest\.live\.config\.ts \]; then\n[ \t]*(pnpm [^\n]+)\n[ \t]*else\n[ \t]*(pnpm [^\n]+)\n[ \t]*fi$/gm;
  return [...stripComments(jobBody).matchAll(pair)].map(([, dir, live, legacy]) => ({
    dir,
    live,
    legacy,
  }));
}

/** Why a pair is not `test:live X` / `test X` on one workspace, or `null`. */
function pairProblem({ dir, live, legacy }) {
  const shape = /^pnpm --fail-if-no-match --filter (\S+) (test(?::live)?) (\S.*)$/;
  const a = live.match(shape);
  const b = legacy.match(shape);
  if (!a || !b) return 'an arm is not `pnpm --fail-if-no-match --filter <pkg> <script> <suites>`';
  if (a[2] !== 'test:live') return 'the `then` arm must run `test:live`';
  if (b[2] !== 'test') return 'the `else` arm must run the older head’s `test`';
  if (a[1] !== b[1]) return `the arms filter different packages (${a[1]} / ${b[1]})`;
  if (a[3] !== b[3]) return `the arms run different suites (${a[3]} / ${b[3]})`;
  if (LIVE_WORKSPACES[a[1]] !== dir) {
    return `${a[1]} lives in ${LIVE_WORKSPACES[a[1]] ?? '<unknown>'}, but the arm is chosen by ${dir}/vitest.live.config.ts`;
  }
  return null;
}

describe('ci-nfe.yml — the SEFAZ probe decides, alone and first', () => {
  const nfe = read(FILE);
  const jobs = jobBlocks(nfe);
  const live = jobs['nfe-live'] ?? '';
  const steps = stepsOf(live);
  const probeAt = steps.findIndex((s) => stepKey(s, 'id') === PROBE_ID);
  const probe = steps[probeAt] ?? '';

  it('the scanner found the live job and its probe step', () => {
    expect(
      steps.length,
      'parsed no steps out of nfe-live — the scanner has rotted',
    ).toBeGreaterThan(5);
    expect(probeAt, `nfe-live has no step with \`id: ${PROBE_ID}\``).toBeGreaterThan(-1);
  });

  it('the probe step runs the status suite in probe mode and can itself never be skipped or softened', () => {
    const code = stripComments(probe);
    // Both arms of the version-skew pair (see `liveCommandPairs`): the live
    // entry, and the older head's own command.
    expect(code).toMatch(/ test:live operations\.homologacao$/m);
    expect(code).toMatch(/ test operations\.homologacao$/m);
    expect(code).toMatch(/NFE_SEFAZ_PROBE_FILE:\s*\$\{\{ runner\.temp \}\}\//);
    expect(code).toMatch(/set -euo pipefail/);
    // An `if:` would let the probe skip (and every step after it with it); a
    // `continue-on-error` would turn a FAILED probe into an `available`-less pass.
    expect(stepKey(probe, 'if'), 'the probe step must carry no `if:`').toBeUndefined();
    expect(
      stepKey(probe, 'continue-on-error'),
      'the probe step must carry no `continue-on-error`',
    ).toBeUndefined();
  });

  it('the probe step maps each verdict the way the contract says', () => {
    const code = stripComments(probe);
    const branch = (label) => code.match(new RegExp(`\\n\\s*${label}\\)\\n([\\s\\S]*?);;`))?.[1];

    // available -> nothing to do but record it.
    expect(branch('available'), 'no `available)` branch').toBeDefined();
    expect(branch('available')).not.toMatch(/exit 1/);

    // unavailable -> FAIL on dispatch, otherwise warn + summary, never exit 1.
    const unavailable = branch('unavailable') ?? '';
    expect(unavailable).toMatch(/"\$EVENT_NAME" = "workflow_dispatch"[\s\S]*?exit 1[\s\S]*?fi/);
    expect(unavailable).toMatch(/::warning title=SEFAZ-SP unavailable::/);
    expect(unavailable).toMatch(/GITHUB_STEP_SUMMARY/);
    expect(unavailable).toMatch(/NOTHING live was verified/);

    // '' (a head older than the probe) degrades toward RUNNING, never skipping.
    const legacy = branch("''") ?? '';
    expect(legacy).toMatch(/verdict=available/);
    expect(legacy).not.toMatch(/verdict=unavailable/);

    // Anything else is refused.
    expect(branch('\\*') ?? '').toMatch(/exit 1/);

    expect(code).toMatch(/echo "sefaz=\$verdict"/);
    expect(code).toMatch(/EVENT_NAME:\s*\$\{\{ github\.event_name \}\}/);
  });

  it('no step before the probe runs a live suite', () => {
    const early = steps.slice(0, probeAt).filter(runsATestSuite);
    expect(
      early.map((s) => s.split('\n')[0].trim()),
      'unavailability must be detected before ANY live suite runs — move this after the probe',
    ).toEqual([]);
  });

  it('every live suite after the probe runs only on `available`, and keeps `success()`', () => {
    const after = steps.slice(probeAt + 1).filter(runsATestSuite);
    // Anti-vacuity: emission+orchestrator, RTC, SVC.
    expect(
      after.length,
      'found fewer live suites after the probe than exist',
    ).toBeGreaterThanOrEqual(3);
    const offenders = after
      .filter((s) => stepKey(s, 'if') !== PROBE_CONDITION)
      .map((s) => `${s.split('\n')[0].trim()} → if: ${stepKey(s, 'if') ?? '<none>'}`);
    expect(
      offenders,
      [
        `Each live suite after the probe must carry exactly \`if: ${PROBE_CONDITION}\`.`,
        '',
        'Without the probe condition it runs against an unavailable SEFAZ and reds',
        'the lane on an outage. Without `success()` — a step-level `if:` that names no',
        'status function gets it implicitly, but spelling it out is what keeps a later',
        'edit from swapping it for `always()` — it would run after a FAILED step.',
        '',
        ...offenders,
      ].join('\n'),
    ).toEqual([]);
  });

  // The YAML comes from the merge ref and the suites from the PR head (root
  // CLAUDE.md CI rule 5). `test:live` exists only on a head that has
  // vitest.live.config.ts; on an older one it is a missing script (pnpm exits
  // 1), which reds a required check until the branch is rebased. And a current
  // head whose live command was left as `test` finds no file at all.
  it('every live command is a `test:live` / `test` pair chosen by the head’s own live config', () => {
    const pairs = liveCommandPairs(live);
    // Anti-vacuity: probe, emission, orchestrator, RTC, SVC.
    expect(pairs.length, 'found fewer live command pairs than exist').toBeGreaterThanOrEqual(5);
    expect(
      pairs.map((p) => ({ live: p.live, problem: pairProblem(p) })).filter((p) => p.problem),
    ).toEqual([]);

    // No live command outside a pair: each pair accounts for exactly two.
    const commands = stripComments(live)
      .split('\n')
      .filter((l) => /^\s*pnpm\b.*\s--filter\s.*\stest(:\S+)?(\s|$)/.test(l));
    expect(
      commands.map((l) => l.trim()),
      'a `pnpm --filter … test` command in nfe-live sits outside an `if [ -f …/vitest.live.config.ts ]` pair',
    ).toHaveLength(pairs.length * 2);

    // The mirror of the pair: a near miss on each field is refused.
    const ok = {
      dir: 'apps/nfe',
      live: 'pnpm --fail-if-no-match --filter @delfrance/nfe-app test:live a.homologacao',
      legacy: 'pnpm --fail-if-no-match --filter @delfrance/nfe-app test a.homologacao',
    };
    expect(pairProblem(ok)).toBeNull();
    expect(pairProblem({ ...ok, legacy: ok.live })).toMatch(/older head/);
    expect(pairProblem({ ...ok, live: ok.legacy })).toMatch(/must run `test:live`/);
    expect(pairProblem({ ...ok, legacy: `${ok.legacy} b.homologacao` })).toMatch(
      /different suites/,
    );
    expect(pairProblem({ ...ok, dir: 'packages/integrations/nfe' })).toMatch(/chosen by/);
    expect(pairProblem({ ...ok, live: ok.live.replace('--fail-if-no-match ', '') })).toMatch(
      /an arm is not/,
    );
  });

  it('each live workspace really has the `test:live` entry the pair switches on', () => {
    for (const [pkg, dir] of Object.entries(LIVE_WORKSPACES)) {
      const manifest = JSON.parse(read(`${dir}/package.json`));
      expect(manifest.name, `${dir}/package.json is not ${pkg}`).toBe(pkg);
      expect(manifest.scripts?.['test:live'], `${pkg} lost its test:live script`).toBe(LIVE_SCRIPT);
      expect(
        existsSync(resolve(REPO_ROOT, dir, 'vitest.live.config.ts')),
        `${dir}/vitest.live.config.ts is gone — every pair would fall back to \`test\`, which collects no live suite`,
      ).toBe(true);
    }
  });

  // nfe-epec-scheduled.yml runs YAML and checkout from ONE ref, so it has no
  // older head and no pair. A bare `test` there finds no file: loud, but only
  // on the next weekly or monthly run rather than on the PR that wrote it.
  it('the scheduled workflow runs every live suite through `test:live`, unpaired', () => {
    const scheduled = stripComments(read('.github/workflows/nfe-epec-scheduled.yml'));
    const commands = scheduled
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^pnpm\b.*\s--filter\s.*\stest(:\S+)?(\s|$)/.test(l));
    // Anti-vacuity: the status probe, the EPEC round-trip, the SVC suite.
    expect(commands.length, 'found fewer live commands than exist').toBeGreaterThanOrEqual(3);
    expect(
      commands.filter(
        (l) =>
          !/^pnpm --fail-if-no-match --filter \S+ test:live \S+\.(homologacao|staging)$/.test(l),
      ),
    ).toEqual([]);
    expect(liveCommandPairs(scheduled)).toEqual([]);
  });

  it('nfe-live publishes the verdict, and the gate reads it', () => {
    expect(stripComments(live)).toMatch(
      /^\s+sefaz: \$\{\{ steps\.sefaz-probe\.outputs\.sefaz \}\}$/m,
    );
    expect(stripComments(jobs.gate ?? '')).toMatch(
      /^\s+LIVE_SEFAZ: \$\{\{ needs\.nfe-live\.outputs\.sefaz \}\}$/m,
    );
  });

  // #2415. The marker step is what turns an outage into an HONEST red, and the
  // gate finds it by its exact name — a rename on one side silently reds every
  // outage run (or, worse, a looser match would excuse a real failure).
  it('the LAST step fails the job on `unavailable` only, and the gate names it byte for byte', () => {
    const last = steps[steps.length - 1] ?? '';
    expect(stepKey(last, 'if'), 'nfe-live must END with the SEFAZ-unavailable marker step').toBe(
      MARKER_CONDITION,
    );
    expect(stripComments(last)).toMatch(/^\s+exit 1$/m);
    expect(stripComments(last)).toMatch(/::error title=SEFAZ-SP unavailable::/);
    expect(
      stepKey(last, 'continue-on-error'),
      'the marker step must carry no `continue-on-error` — it exists to fail the job',
    ).toBeUndefined();

    const gateStep = stripComments(jobs.gate ?? '').match(/^\s+LIVE_SEFAZ_STEP:\s*(.+?)\s*$/m)?.[1];
    expect(gateStep, 'the gate has no LIVE_SEFAZ_STEP').toBeDefined();
    expect(stepName(last)).toBe(gateStep);
    // Exactly one step carries that condition: a second one would fail the job
    // twice and the gate's "sole failed step" proof could never hold.
    expect(steps.filter((s) => stepKey(s, 'if') === MARKER_CONDITION)).toHaveLength(1);
  });

  it('report-sefaz-status keeps one sticky comment and never gates anything', () => {
    const reporter = stripComments(jobs['report-sefaz-status'] ?? '');
    expect(reporter, 'ci-nfe.yml has no report-sefaz-status job').not.toBe('');
    expect(reporter).toMatch(/needs: \[nfe-live\]/);
    expect(reporter).toMatch(/github\.event\.pull_request\.head\.repo\.fork == false/);
    expect(reporter).toMatch(/needs\.nfe-live\.outputs\.sefaz != ''/);
    expect(reporter).toMatch(/pull-requests: write/);
    // Sticky: it looks for its own marker and edits before it ever creates.
    expect(reporter).toMatch(/<!-- ci-nfe:sefaz-status -->/);
    expect(reporter).toMatch(/updateComment/);
    expect(stripComments(jobs.gate ?? '')).not.toMatch(/report-sefaz-status/);
  });

  it('the generic reporters hand the outage failure to report-sefaz-status', () => {
    expect(stripComments(jobs['report-consumo-indevido'] ?? '')).toMatch(
      /needs\.nfe-live\.outputs\.sefaz != 'unavailable'/,
    );
    // Narrow on purpose: an OFFLINE failure in the same run must still be reported.
    expect(stripComments(jobs['report-failure'] ?? '')).toMatch(
      /!\(needs\.nfe-live\.outputs\.sefaz == 'unavailable' &&\s+needs\.nfe-build-test\.result == 'success' &&\s+needs\.changes\.result == 'success'\)/,
    );
  });
});

// ---------------------------------------------------------------------------
// The gate, executed.
// ---------------------------------------------------------------------------

/**
 * A bash that can run the gate. On Linux (CI) that is plain `bash`; on Windows
 * it must be Git Bash — `bash` on a Windows PATH can be the WSL launcher, which
 * cannot see these temp paths.
 */
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  return (
    [
      process.env.GATE_TEST_BASH,
      'C:/Program Files/Git/bin/bash.exe',
      'C:/Program Files/Git/usr/bin/bash.exe',
    ].find((p) => p && existsSync(p)) ?? null
  );
}
const BASH = findBash();

/** The Verdict step's `env:` block: static values, plus the set of dynamic keys. */
function gateEnv(gateBody) {
  const lines = gateBody.split('\n');
  const at = lines.findIndex((l) => /^\s+env:\s*$/.test(l));
  const indent = lines
    .slice(at + 1)
    .find((l) => /^\s+[A-Z_]+:/.test(l))
    ?.match(/^\s*/)[0];
  const stat = {};
  const dynamic = new Set();
  let heredocKey = null;
  let heredoc = [];
  for (const line of lines.slice(at + 1)) {
    if (heredocKey) {
      if (line.trim() === '' || line.match(/^\s*/)[0].length > indent.length) {
        heredoc.push(line);
        continue;
      }
      const deeper = Math.min(
        ...heredoc.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length),
      );
      stat[heredocKey] =
        heredoc
          .map((l) => l.slice(deeper))
          .join('\n')
          .trim() + '\n';
      heredocKey = null;
    }
    if (/^\s+run:/.test(line)) break;
    if (!line.startsWith(indent) || /^\s*#/.test(line) || !line.trim()) continue;
    const m = line.match(/^\s+([A-Z_]+):\s*(.*)$/);
    if (!m) continue;
    if (m[2] === '|') {
      heredocKey = m[1];
      heredoc = [];
    } else if (m[2].includes('${{')) dynamic.add(m[1]);
    else stat[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return { stat, dynamic };
}

/** The Verdict step's `run: |` script, dedented. */
function gateScript(gateBody) {
  const lines = gateBody.split('\n');
  const at = lines.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  const body = lines.slice(at + 1);
  const indent = body.find((l) => l.trim()).match(/^\s*/)[0].length;
  const out = [];
  for (const line of body) {
    if (line.trim() && line.match(/^\s*/)[0].length < indent) break;
    out.push(line.slice(indent));
  }
  return out.join('\n');
}

describe.skipIf(!BASH)('CI gate (nfe) — the SEFAZ verdict, executed with synthetic inputs', () => {
  const gate = jobBlocks(read(FILE)).gate ?? '';
  const { stat, dynamic } = gateEnv(gate);
  const script = gateScript(gate);
  const manifest = (stat.JOBS ?? '')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split('|'));

  /** Every `${{ … }}` input the gate reads, at its pull_request happy-path value. */
  const BASE = {
    GH_TOKEN: 'synthetic',
    REPO: 'owner/repo',
    RUN_ID: '1',
    PR: '1',
    CHANGES_RESULT: 'success',
    RUN_LANE: 'true',
    REASON: 'synthetic scope reason.',
    GUARD_LIVE_SCOPE: 'true',
    GUARD_LIVE_SCOPE_REASON: '',
    GUARD_LIVE_ENABLED: 'true',
    GUARD_FORK: 'false',
    GUARD_DISPATCH: 'false',
    RESULT_OFFLINE: 'success',
    RESULT_LIVE: 'success',
    ADVISORY_LIVE: '',
    LIVE_SEFAZ: 'available',
    LIVE_SEFAZ_REASON: '[SEFAZ-SP status] cStat=107 xMotivo="Servico em Operacao"',
  };

  /** The step the gate excuses, exactly as the workflow names it. */
  const MARKER = stat.LIVE_SEFAZ_STEP;

  /**
   * Run the real gate body; `gh` replays the job conclusions the inputs imply.
   * `failedSteps` is what the jobs API reports as nfe-live's failed steps (one
   * name per entry), or `null` for an API call that fails.
   */
  function runGate(overrides, { failedSteps = [MARKER] } = {}) {
    const env = { ...BASE, ...overrides };
    const dir = mkdtempSync(join(tmpdir(), 'nfe-gate-'));
    const posix = (p) => p.split('\\').join('/');
    try {
      const jobsTsv = join(dir, 'jobs.tsv');
      writeFileSync(
        jobsTsv,
        manifest.map(([v, , check]) => `${check}\t${env[v] || 'skipped'}\n`).join(''),
      );
      const stepsTxt = join(dir, 'steps.txt');
      writeFileSync(
        stepsTxt,
        failedSteps === null ? '' : failedSteps.map((s) => `${s}\n`).join(''),
      );
      const summary = join(dir, 'summary.md');
      writeFileSync(summary, '');
      // `gh` and `sleep` are shadowed by functions: nothing leaves this machine,
      // and the anti-vacuity re-read loop never actually waits. A query that
      // asks for `.steps` gets the failed-step list; anything else the job list.
      const prelude = [
        'gh() {',
        '  case "$*" in',
        `    *.steps*) ${failedSteps === null ? 'return 1' : 'cat "$GH_STUB_STEPS"'} ;;`,
        '    *) cat "$GH_STUB_JOBS" ;;',
        '  esac',
        '}',
        'sleep() { :; }',
        '',
      ].join('\n');
      const file = join(dir, 'gate.sh');
      writeFileSync(file, prelude + script + '\n');
      const r = spawnSync(BASH, [posix(file)], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...stat,
          ...env,
          GH_STUB_JOBS: posix(jobsTsv),
          GH_STUB_STEPS: posix(stepsTxt),
          GITHUB_STEP_SUMMARY: posix(summary),
          RUNNER_TEMP: posix(dir),
        },
      });
      return {
        status: r.status,
        out: `${r.stdout}${r.stderr}`,
        summary: readFileSync(summary, 'utf8'),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('the harness supplies exactly the inputs the gate reads', () => {
    // A new `${{ … }}` input on the gate must reach this harness, or every case
    // below silently runs with it unset.
    expect([...dynamic].sort()).toEqual(Object.keys(BASE).sort());
    expect(manifest.length, 'parsed no JOBS manifest rows').toBe(2);
    expect(script).toMatch(/^set -uo pipefail/);
  });

  it('available + success → the plain verified pass, no SEFAZ warning', () => {
    const r = runGate({});
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/::notice title=CI gate \(nfe\)::Every required job/);
    expect(r.out).not.toMatch(/SEFAZ-SP unavailable/);
    expect(r.summary).toMatch(/^### CI gate \(nfe\) — verified$/m);
  });

  it('unavailable + failed ONLY by the marker step → PASS, as a deliberate warning that nothing live was verified', () => {
    expect(MARKER, 'the gate env has no LIVE_SEFAZ_STEP').toBeTruthy();
    const r = runGate({
      RESULT_LIVE: 'failure',
      LIVE_SEFAZ: 'unavailable',
      LIVE_SEFAZ_REASON: 'NFeTransportError: ECONNABORTED — timeout of 30000ms exceeded',
    });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(
      /::warning title=CI gate \(nfe\)::SEFAZ-SP unavailable — nothing live was verified/,
    );
    expect(r.out).toContain('ECONNABORTED');
    // Never the plain "verified" pass.
    expect(r.out).not.toMatch(/::notice title=CI gate \(nfe\)::Every required job/);
    expect(r.summary).not.toMatch(/^### CI gate \(nfe\) — verified$/m);
    expect(r.summary).toMatch(/passed with a WARNING — SEFAZ-SP unavailable, live NOT verified/);
    expect(r.summary).toMatch(/Nothing was sent to SEFAZ and nothing live was verified/);
    expect(r.summary).toMatch(/\*\*failed by design\*\*/);
  });

  it.each([
    [
      'another step failed instead of the marker',
      ['Live homologação emission + orchestrator round-trips'],
    ],
    ['another step failed alongside the marker', ['Verify live-test secrets', 'MARKER']],
    ['the API lists no failed step at all', []],
    ['the steps API call fails', null],
  ])('unavailable + failure, but %s → RED: only the marker is excused', (_label, failedSteps) => {
    const r = runGate(
      { RESULT_LIVE: 'failure', LIVE_SEFAZ: 'unavailable' },
      { failedSteps: failedSteps?.map((s) => (s === 'MARKER' ? MARKER : s)) ?? null },
    );
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/::error title=CI gate \(nfe\)::/);
    expect(r.out).not.toMatch(/::warning title=CI gate \(nfe\)::SEFAZ-SP unavailable/);
  });

  it.each([
    ['failure after an available probe', 'failure', 'available'],
    ['failure with no verdict', 'failure', ''],
    ['a cancelled (timed-out) live job', 'cancelled', ''],
    ['a cancelled live job after an unavailable probe', 'cancelled', 'unavailable'],
  ])('%s → RED, whatever the probe said', (_label, RESULT_LIVE, LIVE_SEFAZ) => {
    const r = runGate({ RESULT_LIVE, LIVE_SEFAZ });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/::error title=CI gate \(nfe\)::/);
    expect(r.out).not.toMatch(/::warning title=CI gate \(nfe\)::SEFAZ-SP unavailable/);
  });

  it('unavailable + success → RED: the marker step should have failed the job and did not', () => {
    const r = runGate({ LIVE_SEFAZ: 'unavailable' }, { failedSteps: [] });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/should have failed it and did not/);
  });

  it.each([
    ['no verdict at all', ''],
    ['an unknown verdict', 'maybe'],
    ['a `failed` verdict', 'failed'],
  ])('success with %s → RED: cannot tell verified from skipped', (_label, LIVE_SEFAZ) => {
    const r = runGate({ LIVE_SEFAZ });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/recorded no SEFAZ availability verdict/);
  });

  it('unavailable on workflow_dispatch → RED even with the marker proven: a human asked for a live answer', () => {
    const r = runGate({
      RESULT_LIVE: 'failure',
      LIVE_SEFAZ: 'unavailable',
      GUARD_DISPATCH: 'true',
    });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/was dispatched to verify the live suites/);
    expect(r.out).not.toMatch(/::warning title=CI gate \(nfe\)::SEFAZ-SP unavailable/);
  });

  it.each([
    ['the live job never ran', 'skipped', ''],
    ['the live job failed by design on an outage', 'failure', 'unavailable'],
  ])('an offline failure stays RED when %s', (_label, RESULT_LIVE, LIVE_SEFAZ) => {
    const r = runGate({ RESULT_OFFLINE: 'failure', RESULT_LIVE, LIVE_SEFAZ });
    expect(r.status, r.out).toBe(1);
  });

  it('a live job skipped by its scope guard keeps its old verdict (green + did-not-run warning)', () => {
    const r = runGate({
      RESULT_LIVE: 'skipped',
      LIVE_SEFAZ: '',
      GUARD_LIVE_SCOPE: 'false',
      GUARD_LIVE_SCOPE_REASON: 'nothing under the NF-e XML/SOAP paths changed',
    });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/did not run/);
    expect(r.out).not.toMatch(/SEFAZ-SP unavailable/);
  });

  // The documented one-line stopgap for an outage on a branch that predates the
  // probe: switch the repo variable off. Pinned here so the claim stays true.
  it('NFE_CI_LIVE_ENABLED switched off → green + a warning naming the variable', () => {
    const r = runGate({ RESULT_LIVE: 'skipped', LIVE_SEFAZ: '', GUARD_LIVE_ENABLED: 'false' });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/::warning title=CI gate \(nfe\)::.*NFE_CI_LIVE_ENABLED.*is not `true`/);
  });
});

it('a bash for the gate harness exists wherever CI runs this suite', () => {
  // The executed half above skips only on a Windows machine without Git Bash.
  // On CI (Linux) a missing bash would turn it into a silent skip — refuse.
  if (process.env.CI) expect(BASH).toBeTruthy();
});
