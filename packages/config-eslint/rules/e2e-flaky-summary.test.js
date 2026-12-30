import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  countTests,
  flakyTests,
  renderSummary,
  run,
  summarise,
} from '../../../.github/scripts/e2e-flaky-summary.mjs';
import { REPO_ROOT } from './lib/repo-scan.js';
import { jobBlocks } from './lib/workflow-scan.js';

/**
 * The retry-rescued report behind `e2e-reusable.yml`
 * (`.github/scripts/e2e-flaky-summary.mjs`).
 *
 * Playwright retries twice in CI, so a test that fails and then passes leaves
 * the job green. The script is the only thing that says so, which gives it two
 * ways to be wrong that both look like a quiet run:
 *
 *   - MISSING A FLAKY TEST reads as "nothing was flaky";
 *   - FAILING reddens a job whose suite passed — it is a reporting nicety, and
 *     must cope with a report that is absent, truncated or the wrong shape.
 *
 * The step itself is executed under bash at the bottom, because the YAML comes
 * from the merge ref while the script comes from the PR head: on an older
 * branch the script is not there, and that must be a no-op, not a failure.
 */
const SCRIPT = '.github/scripts/e2e-flaky-summary.mjs';
const WORKFLOW = '.github/workflows/e2e-reusable.yml';
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

const scratch = mkdtempSync(join(tmpdir(), 'e2e-flaky-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const attempt = (status, retry, message) => ({
  status,
  retry,
  ...(message ? { error: { message }, errors: [{ message }] } : {}),
});
const test = (projectName, status, results) => ({ projectName, status, results });

/**
 * The JSON reporter's shape, trimmed to the fields the script reads. Taken from
 * a real @playwright/test 1.65.2 report: the top-level suite is the FILE, a
 * `describe` is a nested suite, and one spec holds one test per project.
 */
const REPORT = {
  config: {},
  suites: [
    {
      title: 'pedidos-estoque.emulator.e2e.spec.ts',
      file: 'pedidos-estoque.emulator.e2e.spec.ts',
      specs: [
        {
          title: 'passes first time',
          file: 'pedidos-estoque.emulator.e2e.spec.ts',
          line: 12,
          tests: [test('emulator', 'expected', [attempt('passed', 0)])],
        },
        {
          title: 'always fails',
          file: 'pedidos-estoque.emulator.e2e.spec.ts',
          line: 40,
          tests: [
            test('emulator', 'unexpected', [
              attempt('failed', 0, 'boom'),
              attempt('failed', 1, 'boom'),
              attempt('failed', 2, 'boom'),
            ]),
          ],
        },
        {
          title: 'skipped',
          file: 'pedidos-estoque.emulator.e2e.spec.ts',
          line: 50,
          tests: [test('emulator', 'skipped', [attempt('skipped', 0)])],
        },
      ],
      suites: [
        {
          title: 'reserva',
          file: 'pedidos-estoque.emulator.e2e.spec.ts',
          specs: [
            {
              title: 'baixa o estoque',
              file: 'pedidos-estoque.emulator.e2e.spec.ts',
              line: 95,
              tests: [
                test('emulator', 'flaky', [
                  attempt(
                    'timedOut',
                    0,
                    '\u001b[31mTest timeout of 60000ms exceeded.\u001b[39m\n  at fill',
                  ),
                  attempt('passed', 1),
                ]),
              ],
            },
          ],
          suites: [
            {
              title: 'devolução',
              file: 'pedidos-estoque.emulator.e2e.spec.ts',
              specs: [
                {
                  title: 'devolve | repõe',
                  file: 'pedidos-estoque.emulator.e2e.spec.ts',
                  line: 130,
                  tests: [
                    test('emulator', 'flaky', [
                      attempt('failed', 0, 'expect(received).toBe(expected)'),
                      attempt('failed', 1, 'expect(received).toBe(expected)'),
                      attempt('passed', 2),
                    ]),
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  errors: [],
  stats: { expected: 1, skipped: 1, unexpected: 1, flaky: 2 },
};

describe('e2e-flaky-summary: reading the report', () => {
  it('lists exactly the tests that passed only on retry, with how many retries each took', () => {
    expect(flakyTests(REPORT)).toEqual([
      {
        file: 'pedidos-estoque.emulator.e2e.spec.ts',
        line: 95,
        title: 'reserva › baixa o estoque',
        project: 'emulator',
        retries: 1,
        firstError: 'Test timeout of 60000ms exceeded.',
      },
      {
        file: 'pedidos-estoque.emulator.e2e.spec.ts',
        line: 130,
        title: 'reserva › devolução › devolve | repõe',
        project: 'emulator',
        retries: 2,
        firstError: 'expect(received).toBe(expected)',
      },
    ]);
    expect(countTests(REPORT)).toBe(5);
  });

  it('a test that failed every attempt, passed first time or was skipped is not flaky', () => {
    const only = (status, results) => ({
      suites: [
        { title: 'a.spec.ts', file: 'a.spec.ts', specs: [{ tests: [test('p', status, results)] }] },
      ],
    });
    // Near-misses: each has a failed attempt or a retry, and none is `flaky`.
    expect(
      flakyTests(only('unexpected', [attempt('failed', 0), attempt('failed', 1)])),
    ).toHaveLength(0);
    expect(flakyTests(only('expected', [attempt('passed', 0)]))).toHaveLength(0);
    expect(flakyTests(only('skipped', [attempt('skipped', 0)]))).toHaveLength(0);
    expect(flakyTests(only('flaky', [attempt('failed', 0), attempt('passed', 1)]))).toHaveLength(1);
  });

  it('renders one row per flaky test and nothing at all for a clean run', () => {
    const flaky = flakyTests(REPORT);
    const md = renderSummary({ flaky, total: 5, reported: 2, label: 'emulator-3' });
    expect(md).toContain('### Retry-rescued e2e tests — emulator-3');
    expect(md).toContain('2 of 5 test(s) failed and then passed on a retry');
    expect(md).toContain(
      '| `pedidos-estoque.emulator.e2e.spec.ts:95` reserva › baixa o estoque | emulator | 1 | ' +
        'Test timeout of 60000ms exceeded. |',
    );
    // A `|` in a title would otherwise end the cell and shift every column.
    expect(md).toContain('reserva › devolução › devolve \\| repõe | emulator | 2 |');
    expect(md.split('\n').filter((l) => l.startsWith('| `'))).toHaveLength(2);

    expect(renderSummary({ flaky: [], total: 5, reported: 0, label: 'emulator-3' })).toBe('');
  });

  it('caps the table and says how many rows it left out', () => {
    const many = Array.from({ length: 53 }, (_unused, i) => ({
      file: 'a.spec.ts',
      line: i + 1,
      title: `t${i}`,
      project: 'emulator',
      retries: 1,
      firstError: '',
    }));
    const md = renderSummary({ flaky: many, total: 60, reported: 53, label: '' });
    expect(md.split('\n').filter((l) => l.startsWith('| `'))).toHaveLength(50);
    expect(md).toContain('…and 3 more.');
  });

  it('says so when Playwright counted flaky tests the walk did not find', () => {
    // A reporter shape change would otherwise read as "nothing was flaky".
    const moved = { suites: [], stats: { flaky: 3 } };
    const { stdout, markdown } = summarise({ raw: JSON.stringify(moved), label: 'vendas-1' });
    expect(stdout.join('\n')).toMatch(
      /::warning title=e2e-flaky-summary \(vendas-1\)::Playwright counted 3 flaky test\(s\), the script located 0\./,
    );
    expect(markdown).toContain('Playwright counted 3 flaky test(s) but 0 were located');

    const agrees = summarise({ raw: JSON.stringify(REPORT), label: 'emulator-3' });
    expect(agrees.stdout.join('\n')).not.toContain('title=e2e-flaky-summary');
    expect(agrees.markdown).not.toContain('Playwright counted');
  });

  it('emits one warning naming every rescued test, and none for a clean run', () => {
    const { stdout } = summarise({ raw: JSON.stringify(REPORT), label: 'emulator-3' });
    expect(stdout).toEqual([
      'e2e-flaky-summary: 2 of 5 test(s) passed only on retry.',
      '::warning title=Retry-rescued e2e tests (emulator-3)::2 test(s) passed only on retry: ' +
        'pedidos-estoque.emulator.e2e.spec.ts:95, pedidos-estoque.emulator.e2e.spec.ts:130',
    ]);

    const clean = { suites: [], stats: { flaky: 0 } };
    expect(summarise({ raw: JSON.stringify(clean), label: 'x' })).toEqual({
      stdout: ['e2e-flaky-summary: 0 of 0 test(s) passed only on retry.'],
      markdown: '',
    });
  });

  it('a truncated or wrongly shaped report is reported and skipped, never thrown', () => {
    const half = JSON.stringify(REPORT).slice(0, 400);
    const truncated = summarise({ raw: half, label: '' });
    expect(truncated.markdown).toBe('');
    expect(truncated.stdout[0]).toMatch(/^e2e-flaky-summary: the report is not valid JSON/);

    expect(summarise({ raw: '[]', label: '' }).stdout[0]).toMatch(/not an object/);
    expect(summarise({ raw: 'null', label: '' }).stdout[0]).toMatch(/not an object/);
    // Fields of the wrong type are walked as empty, not dereferenced.
    for (const odd of [
      '{}',
      '{"suites":"nope"}',
      '{"suites":[null,{"specs":[null,{"tests":[null]}]}]}',
    ]) {
      expect(summarise({ raw: odd, label: '' }).stdout[0]).toMatch(/0 of 0 test\(s\)/);
    }
  });
});

describe('e2e-flaky-summary: the file it reads and the file it writes', () => {
  it('appends to GITHUB_STEP_SUMMARY, and writes nothing there for a clean run', () => {
    const report = join(scratch, 'results.json');
    const summary = join(scratch, 'summary.md');
    writeFileSync(report, JSON.stringify(REPORT));
    writeFileSync(summary, 'earlier step\n');
    const lines = [];
    run({
      argv: [report, 'emulator-3'],
      env: { GITHUB_STEP_SUMMARY: summary },
      log: (l) => lines.push(l),
    });
    const written = readFileSync(summary, 'utf8');
    expect(written.startsWith('earlier step\n### Retry-rescued e2e tests — emulator-3')).toBe(true);
    expect(lines[0]).toBe('e2e-flaky-summary: 2 of 5 test(s) passed only on retry.');

    writeFileSync(report, JSON.stringify({ suites: [], stats: { flaky: 0 } }));
    writeFileSync(summary, '');
    run({ argv: [report, 'emulator-3'], env: { GITHUB_STEP_SUMMARY: summary }, log: () => {} });
    expect(readFileSync(summary, 'utf8')).toBe('');
  });

  it('a missing report, or no path at all, is a line on stdout', () => {
    const lines = [];
    run({ argv: [join(scratch, 'absent.json'), 'x'], env: {}, log: (l) => lines.push(l) });
    run({ argv: [], env: {}, log: (l) => lines.push(l) });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/no report at .*absent\.json/);
    expect(lines[1]).toMatch(/no report at <no path given>/);
  });
});

// ---------------------------------------------------------------------------
// The step in e2e-reusable.yml: wired to the right files, and executed.
// ---------------------------------------------------------------------------

/** The `e2e` job's steps as `{ name, lines }`, split at each `      - ` item. */
function steps() {
  const body = (jobBlocks(read(WORKFLOW)).e2e ?? '').split('\n');
  const at = body.findIndex((l) => /^\s+steps:\s*$/.test(l));
  const out = [];
  for (const line of body.slice(at + 1)) {
    if (/^ {6}- /.test(line)) out.push({ name: '', lines: [] });
    const current = out[out.length - 1];
    if (!current) continue;
    current.lines.push(line);
    const name = line.match(/^ {6}(?:- | {2})name:\s*(.+)$/);
    if (name && !current.name) current.name = name[1];
  }
  return out;
}

/** A step's `run: |` body, dedented. */
function runBody(step) {
  const at = step.lines.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  const block = [];
  for (const line of step.lines.slice(at + 1)) {
    if (line.trim() && !line.startsWith(' '.repeat(10))) break;
    block.push(line.slice(10));
  }
  return block.join('\n');
}

const findBash = () => {
  if (process.platform !== 'win32') return 'bash';
  return (
    [
      process.env.GATE_TEST_BASH,
      'C:/Program Files/Git/bin/bash.exe',
      'C:/Program Files/Git/usr/bin/bash.exe',
    ].find((p) => p && existsSync(p)) ?? null
  );
};
const BASH = findBash();
const posix = (p) => p.split('\\').join('/');

describe('e2e-reusable.yml reports retry-rescued tests', () => {
  const all = steps();
  const index = all.findIndex((s) => s.name.startsWith('Report retry-rescued tests'));
  const step = all[index];

  it('has exactly one such step, after the suite and before the report upload', () => {
    expect(all.length).toBeGreaterThan(5);
    expect(all.filter((s) => s.name.startsWith('Report retry-rescued tests'))).toHaveLength(1);
    const suite = all.findIndex((s) => s.lines.some((l) => /exec playwright test\b/.test(l)));
    const upload = all.findIndex((s) => s.name === 'Upload Playwright report');
    expect(suite).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    expect(index).toBeGreaterThan(suite);
    expect(index).toBeLessThan(upload);
  });

  it('runs whatever the suite did, and cannot change the job result', () => {
    const keys = step.lines.map((l) => l.trim());
    // `always()`: a run rescued by retries is green, and a red one is worth
    // reading too. Step-level, so it replaces nothing a `needs:` carries.
    expect(keys).toContain('if: always()');
    expect(keys).toContain('continue-on-error: true');
    expect(keys.some((k) => /^timeout-minutes:\s*\d+$/.test(k))).toBe(true);
  });

  it('reads the file the JSON reporter writes, which the artifact also carries', () => {
    const config = read('apps/web/playwright.config.ts');
    const output = config.match(/\['json',\s*\{\s*outputFile:\s*'([^']+)'\s*\}\]/)?.[1];
    expect(output, 'playwright.config.ts no longer declares a JSON reporter file').toBeTruthy();
    // CI only: locally the reporter is `list`, and the step never runs there.
    expect(config).toMatch(/reporter:\s*process\.env\.CI\s*\?/);

    const body = runBody(step);
    expect(body).toContain(`report=apps/web/${output}`);
    expect(body).toContain(`script=${SCRIPT}`);
    expect(existsSync(resolve(REPO_ROOT, SCRIPT))).toBe(true);

    const upload = all.find((s) => s.name === 'Upload Playwright report');
    const dir = `apps/web/${output.slice(0, output.lastIndexOf('/') + 1)}`;
    expect(upload.lines.map((l) => l.trim())).toContain(dir);
  });

  /** Runs the step's own shell the way Actions does, in a throwaway checkout. */
  function execute({ withReport, script }) {
    const dir = mkdtempSync(join(scratch, 'step-'));
    if (withReport) {
      mkdirSync(join(dir, 'apps/web/playwright-report'), { recursive: true });
      writeFileSync(join(dir, 'apps/web/playwright-report/results.json'), JSON.stringify(REPORT));
    }
    if (script) {
      mkdirSync(join(dir, '.github/scripts'), { recursive: true });
      if (script === 'real') {
        copyFileSync(resolve(REPO_ROOT, SCRIPT), join(dir, SCRIPT));
      } else {
        writeFileSync(join(dir, SCRIPT), script);
      }
    }
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const file = join(dir, 'step.sh');
    writeFileSync(file, `${runBody(step)}\n`);
    const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', posix(file)], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, E2E_SLUG: 'emulator-3', GITHUB_STEP_SUMMARY: posix(summary) },
    });
    return {
      status: r.status,
      out: `${r.stdout}${r.stderr}`,
      summary: readFileSync(summary, 'utf8'),
    };
  }

  describe.skipIf(!BASH)('executed under bash', () => {
    it('writes the rescued tests to the summary when the report and the script are there', () => {
      const r = execute({ withReport: true, script: 'real' });
      expect(r.status, r.out).toBe(0);
      expect(r.summary).toContain('### Retry-rescued e2e tests — emulator-3');
      expect(r.summary).toContain('pedidos-estoque.emulator.e2e.spec.ts:95');
      expect(r.out).toContain('::warning title=Retry-rescued e2e tests (emulator-3)::');
    });

    it('does nothing on a branch older than the script', () => {
      const r = execute({ withReport: true, script: null });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain('is not on this branch');
      expect(r.summary).toBe('');
    });

    it('does nothing when the suite never wrote a report', () => {
      const r = execute({ withReport: false, script: 'real' });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain('No Playwright JSON report');
      expect(r.summary).toBe('');
    });

    it('a crashing script is a notice, not a failed step', () => {
      const r = execute({ withReport: true, script: 'process.exit(3);\n' });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain('::notice::e2e-flaky-summary exited 3');
    });
  });

  it('a bash for the step harness exists wherever CI runs this suite', () => {
    // The executed half skips only on a Windows machine without Git Bash.
    if (process.env.CI) expect(BASH).toBeTruthy();
  });
});
