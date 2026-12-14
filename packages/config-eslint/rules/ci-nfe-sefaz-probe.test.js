import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from './lib/repo-scan.js';
import { jobBlocks, stripComments } from './lib/workflow-scan.js';

/**
 * `ci-nfe.yml` may end GREEN having verified nothing live — on purpose, and only
 * when SEFAZ-SP itself is unavailable. This file pins both halves of that.
 *
 * ## Why this exists
 *
 * On 2026-12-13 SEFAZ-SP went down (homologação and produção). `nfe-live`'s
 * first SEFAZ call timed out, the job failed, and `CI gate (nfe)` — a REQUIRED
 * check — blocked every PR that touched the NF-e paths until a third party came
 * back. The fix lets the job's status probe declare SEFAZ `unavailable`, skip the
 * live suites, and end green; the gate then passes with a loud WARNING.
 *
 * That is a deliberate soft spot in a lane built to have none, so it is fenced:
 *
 *   1. Unavailability is detected in ONE step, before any emission, and only
 *      from the status probe (`test/helpers/sefaz-status-probe.ts` classifies;
 *      its offline unit test pins where the line sits).
 *   2. Every live step after the probe runs only on `available` AND keeps
 *      `success()`, so a failure after a passing probe still fails the job.
 *   3. The gate REQUIRES a verdict from every successful live job, turns
 *      `unavailable` into a warning rather than a plain pass, and never softens a
 *      live job that failed.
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
    expect(code).toMatch(/test operations\.homologacao/);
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

  it('nfe-live publishes the verdict, and the gate reads it', () => {
    expect(stripComments(live)).toMatch(
      /^\s+sefaz: \$\{\{ steps\.sefaz-probe\.outputs\.sefaz \}\}$/m,
    );
    expect(stripComments(jobs.gate ?? '')).toMatch(
      /^\s+LIVE_SEFAZ: \$\{\{ needs\.nfe-live\.outputs\.sefaz \}\}$/m,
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

  /** Run the real gate body; `gh` replays the job conclusions the inputs imply. */
  function runGate(overrides) {
    const env = { ...BASE, ...overrides };
    const dir = mkdtempSync(join(tmpdir(), 'nfe-gate-'));
    const posix = (p) => p.split('\\').join('/');
    try {
      const jobsTsv = join(dir, 'jobs.tsv');
      writeFileSync(
        jobsTsv,
        manifest.map(([v, , check]) => `${check}\t${env[v] || 'skipped'}\n`).join(''),
      );
      const summary = join(dir, 'summary.md');
      writeFileSync(summary, '');
      // `gh` and `sleep` are shadowed by functions: nothing leaves this machine,
      // and the anti-vacuity re-read loop never actually waits.
      const prelude = 'gh() { cat "$GH_STUB_JOBS"; }\nsleep() { :; }\n';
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

  it('unavailable + success → PASS, but as a deliberate warning that nothing live was verified', () => {
    const r = runGate({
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
    expect(r.summary).toMatch(/\*\*ran, but verified NOTHING live\*\*/);
  });

  it.each([
    ['failure after an available probe', 'failure', 'available'],
    ['failure with an unavailable probe', 'failure', 'unavailable'],
    ['a cancelled (timed-out) live job', 'cancelled', ''],
    ['a cancelled live job after an unavailable probe', 'cancelled', 'unavailable'],
  ])('%s → RED, whatever the probe said', (_label, RESULT_LIVE, LIVE_SEFAZ) => {
    const r = runGate({ RESULT_LIVE, LIVE_SEFAZ });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/::error title=CI gate \(nfe\)::/);
    expect(r.out).not.toMatch(/::warning title=CI gate \(nfe\)::SEFAZ-SP unavailable/);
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

  it('unavailable on workflow_dispatch → RED: a human asked for a live answer', () => {
    const r = runGate({ LIVE_SEFAZ: 'unavailable', GUARD_DISPATCH: 'true' });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/was dispatched to verify the live suites/);
  });

  it('an offline failure stays RED even when SEFAZ was merely unavailable', () => {
    const r = runGate({
      RESULT_OFFLINE: 'failure',
      RESULT_LIVE: 'skipped',
      LIVE_SEFAZ: '',
    });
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
