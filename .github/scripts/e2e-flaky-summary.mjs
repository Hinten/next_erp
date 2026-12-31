/**
 * Lists the e2e tests a Playwright run passed ONLY ON RETRY.
 *
 * WHY THIS EXISTS. `apps/web/playwright.config.ts` retries twice in CI, so a
 * test that fails and then passes leaves the job, and the `E2E gate` above it,
 * green. Playwright calls that outcome `flaky` and prints one "N flaky" line
 * deep in the job log, which nobody opens on a green run. This puts the list on
 * the run's summary page instead, with how many retries each test needed.
 *
 * REPORTING ONLY. It reads the JSON reporter's file and never decides anything:
 * a missing or truncated report (a cancelled job, a run that died before the
 * suite) is said out loud on stdout and exits 0. `e2e-reusable.yml` is the one
 * caller.
 *
 * Usage: node .github/scripts/e2e-flaky-summary.mjs <results.json> [label]
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Rows past this are counted, not listed: the step summary is capped at 1 MiB. */
const MAX_ROWS = 50;

/** A first-failure excerpt is one line of at most this many characters. */
const MAX_ERROR_CHARS = 160;

// Playwright colours its error messages for the terminal.
const ANSI = /\u001b\[[0-9;]*m/g;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value : []);

/** Every `{ spec, test, path }` of a report, `path` being the enclosing describe titles. */
function* walk(suites, path = [], depth = 0) {
  for (const suite of asArray(suites)) {
    if (!isRecord(suite)) continue;
    // Depth 0 is the FILE suite, whose title only repeats `spec.file`.
    const here = depth === 0 ? path : [...path, String(suite.title ?? '')];
    for (const spec of asArray(suite.specs)) {
      if (!isRecord(spec)) continue;
      for (const test of asArray(spec.tests)) {
        if (isRecord(test)) yield { spec, test, path: here };
      }
    }
    yield* walk(suite.suites, here, depth + 1);
  }
}

/** The first line of the first failed attempt's error, without colour codes. */
function firstError(results) {
  const failed = asArray(results).find((r) => isRecord(r) && r.status !== 'passed');
  const message = failed?.error?.message ?? failed?.errors?.[0]?.message ?? '';
  const line =
    String(message)
      .replace(ANSI, '')
      .split('\n')
      .find((l) => l.trim()) ?? '';
  const text = line.trim();
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS - 1)}…` : text;
}

/** How many tests the report holds, one per (spec, project). */
export function countTests(report) {
  let total = 0;
  for (const _entry of walk(report?.suites)) total++;
  return total;
}

/**
 * The tests whose FINAL status is `flaky`: failed at least once, then passed.
 *
 * `retries` is how many re-runs it took, i.e. the attempt that passed minus the
 * first. A test that failed every attempt is `unexpected`, not flaky, and the
 * job is already red for it.
 */
export function flakyTests(report) {
  const found = [];
  for (const { spec, test, path } of walk(report?.suites)) {
    if (test.status !== 'flaky') continue;
    const attempts = asArray(test.results).length;
    found.push({
      file: String(spec.file ?? ''),
      line: Number.isInteger(spec.line) ? spec.line : 0,
      title: [...path.filter(Boolean), String(spec.title ?? '')].join(' › '),
      project: String(test.projectName ?? ''),
      retries: Math.max(attempts - 1, 0),
      firstError: firstError(test.results),
    });
  }
  return found;
}

/** One table cell: no pipe may end the cell, no newline may end the row. */
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** The markdown block for the job summary, or `''` when there is nothing to say. */
export function renderSummary({ flaky, total, reported, label }) {
  const mismatch = Number.isInteger(reported) && reported !== flaky.length;
  if (flaky.length === 0 && !mismatch) return '';

  const out = [`### Retry-rescued e2e tests${label ? ` — ${label}` : ''}`, ''];
  if (flaky.length > 0) {
    out.push(
      // No "the job is green": the step runs on a red job too.
      `${flaky.length} of ${total} test(s) failed and then passed on a retry. Each of these ` +
        'would have failed the job without retries.',
      '',
      '| Test | Project | Retries needed | First failure |',
      '| --- | --- | --- | --- |',
      ...flaky
        .slice(0, MAX_ROWS)
        .map(
          (t) =>
            `| \`${cell(t.file)}:${t.line}\` ${cell(t.title)} | ${cell(t.project)} | ` +
            `${t.retries} | ${cell(t.firstError)} |`,
        ),
    );
    if (flaky.length > MAX_ROWS) out.push('', `…and ${flaky.length - MAX_ROWS} more.`);
  }
  if (mismatch) {
    out.push(
      '',
      `⚠️ Playwright counted ${reported} flaky test(s) but ${flaky.length} were located in the ` +
        'report: its shape is not the one this script reads, so the list above is incomplete.',
    );
  }
  return `${out.join('\n')}\n`;
}

/** `%`, CR and LF end or corrupt a workflow command; GitHub's own escaping. */
const escapeCommand = (text) =>
  String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/**
 * Entry point. Returns the lines for stdout and the markdown for the summary;
 * `run()` below does the I/O, so the tests drive this with plain values.
 */
export function summarise({ raw, label }) {
  let report;
  try {
    report = JSON.parse(raw);
  } catch (err) {
    // A job cancelled while the reporter was writing leaves half a file.
    if (!(err instanceof SyntaxError)) throw err;
    return {
      stdout: [`e2e-flaky-summary: the report is not valid JSON (${err.message}) — skipped.`],
      markdown: '',
    };
  }
  if (!isRecord(report)) {
    return { stdout: ['e2e-flaky-summary: the report is not an object — skipped.'], markdown: '' };
  }

  const flaky = flakyTests(report);
  const total = countTests(report);
  const reported = report.stats?.flaky;
  const stdout = [`e2e-flaky-summary: ${flaky.length} of ${total} test(s) passed only on retry.`];
  const where = label ? ` (${label})` : '';
  if (flaky.length > 0) {
    const names = flaky.map((t) => `${t.file}:${t.line}`).join(', ');
    stdout.push(
      `::warning title=Retry-rescued e2e tests${escapeCommand(where)}::` +
        escapeCommand(`${flaky.length} test(s) passed only on retry: ${names}`),
    );
  }
  if (Number.isInteger(reported) && reported !== flaky.length) {
    stdout.push(
      `::warning title=e2e-flaky-summary${escapeCommand(where)}::` +
        escapeCommand(
          `Playwright counted ${reported} flaky test(s), the script located ${flaky.length}.`,
        ),
    );
  }
  return { stdout, markdown: renderSummary({ flaky, total, reported, label }) };
}

/** Reads the report, prints, appends to `$GITHUB_STEP_SUMMARY` when there is one. */
export function run({ argv, env, log = (line) => process.stdout.write(`${line}\n`) }) {
  const [file, label = ''] = argv;
  if (!file || !existsSync(file)) {
    log(`e2e-flaky-summary: no report at ${file ?? '<no path given>'} — nothing to read.`);
    return;
  }
  const { stdout, markdown } = summarise({ raw: readFileSync(file, 'utf8'), label });
  for (const line of stdout) log(line);
  if (!markdown) return;
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
  else log(markdown);
}

// `process.argv[1]` is undefined under some loaders; importing must never run this.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run({ argv: process.argv.slice(2), env: process.env });
}
