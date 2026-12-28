import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';
import { jobBlocks, stripComments, topBlock } from './lib/workflow-scan.js';

/**
 * Backstop for the workflows that a COMMENT can start.
 *
 * `issue_comment`, `pull_request_review_comment`, `pull_request_review` and
 * `issues` fire for anyone who can write a comment or open an issue. The first
 * and the last run the workflow file from the default branch with the
 * repository's own token and secrets; the two review events run the pull
 * request's copy, and get no secrets when it comes from a fork. None of these
 * runs is a check on a pull request, so `ci-lane-gates.test.js` classifies the
 * files as `UNGATED` and looks no further. This file is what looks.
 *
 * Three properties, none of which fails anything else when it is removed:
 *
 *   1. every job is behind an author gate — the author of the triggering text is
 *      the owner, a member or a collaborator;
 *   2. a job never fetches a pull request by a moving ref, and when it checks
 *      one out at all, the commit was resolved by the gate on a branch of this
 *      repository and the job token is not left in `.git/config`;
 *   3. a job restores caches and never saves one. GitHub refuses a save from
 *      these runs into the default branch's cache scope unless `cache-mode:
 *      write` is set, so no workflow may set it.
 *
 * Every workflow is also required to name only events this file knows, so a new
 * anyone-can-fire trigger fails here until it gets a rule.
 *
 * Line scan, not a YAML parser, for the reason `workflow-scan.js` gives: `on:` is
 * a YAML 1.1 boolean, so a parser-based reader sees `undefined` and passes
 * vacuously. What the scan cannot read, it reports — it never skips.
 */

const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

/**
 * Events anyone can fire, mapped to the payload object whose
 * `author_association` belongs to the person who wrote the triggering text.
 */
const AUTHOR_OF = {
  issue_comment: 'comment',
  pull_request_review_comment: 'comment',
  pull_request_review: 'review',
  issues: 'issue',
};

/**
 * Events with no outside author to gate on. `workflow_run` belongs to
 * main-red-alert.yml alone, whose contract is assertion 14 of
 * `ci-lane-gates.test.js`. Anything not listed here or in `AUTHOR_OF` —
 * `pull_request_target`, `discussion_comment`, `commit_comment`, a spelling
 * this scan cannot read — fails until it gets a rule.
 */
const OTHER_EVENTS = [
  'push',
  'pull_request',
  'schedule',
  'workflow_dispatch',
  'workflow_call',
  'workflow_run',
];

/** ⚠️ Order is load-bearing: see `expectedOperand`. */
const AUTHOR_PRIORITY = ['comment', 'review', 'issue'];

const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];

// ---------------------------------------------------------------------------
// Reading a workflow
// ---------------------------------------------------------------------------

const indentOf = (line) => line.match(/^ */)[0].length;
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** Cut a trailing ` # comment` that sits outside single quotes. */
function stripTrailingComment(value) {
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "'") quoted = !quoted;
    else if (!quoted && value[i] === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

/**
 * The event names under `on:` — inline scalar, flow list, block mapping or block
 * sequence. A token it cannot read is returned AS IS, so the caller rejects it
 * as an unknown event instead of treating the workflow as having none.
 */
function eventsOf(source) {
  const { header, body } = topBlock(source, 'on');
  if (header === null) return [];
  const inline = stripTrailingComment(header.replace(/^on\s*:/, ''));
  if (inline) {
    const list = inline.match(/^\[(.*)\]$/);
    return (list ? list[1].split(',') : [inline]).map(unquote).filter(Boolean);
  }
  const real = body.filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (real.length === 0) return [];
  const indent = indentOf(real[0]);
  return real
    .filter((l) => indentOf(l) === indent)
    .map((l) => stripTrailingComment(l.trim()))
    .map((l) => unquote(l.startsWith('- ') ? l.slice(2) : l.replace(/\s*:.*$/, '')));
}

/** Lines of a job body with full-line comments removed. */
const liveLines = (jobBody) => stripComments(jobBody).split('\n');

/** The indent of a job's own keys (`if:`, `needs:`, `steps:`). */
function keyIndent(lines) {
  const first = lines.find((l) => l.trim());
  return first ? indentOf(first) : 0;
}

/**
 * The value of a job-level key on one line, whitespace collapsed. `''` when the
 * key is absent.
 *
 * ⚠️ Continuation lines are folded in for a PLAIN scalar too, not only after a
 * `|` or `>`. YAML joins `if: a` and a deeper-indented `|| b` into `a || b`; a
 * reader that stops at the first line sees a gate where the runner sees none.
 */
function jobScalar(jobBody, key) {
  const lines = liveLines(jobBody);
  const indent = keyIndent(lines);
  const at = lines.findIndex(
    (l) => indentOf(l) === indent && new RegExp(`^${key}\\s*:`).test(l.trim()),
  );
  if (at === -1) return '';
  const first = lines[at]
    .trim()
    .replace(new RegExp(`^${key}\\s*:`), '')
    .trim();
  const rest = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && indentOf(line) <= indent) break;
    if (line.trim()) rest.push(line.trim());
  }
  const parts = /^[|>][+-]?\d*$/.test(first) ? rest : [stripTrailingComment(first), ...rest];
  const value = parts.join(' ').replace(/\s+/g, ' ').trim();
  const wrapped = value.match(/^\$\{\{(.*)\}\}$/);
  return (wrapped ? wrapped[1] : value).trim();
}

/** The job ids a job `needs:`, in the scalar, flow or block spelling. */
function needsOf(jobBody) {
  return jobScalar(jobBody, 'needs')
    .replace(/[[\]]/g, ' ')
    .split(/[\s,]+/)
    .map((s) => unquote(s.replace(/^-/, '')))
    .filter(Boolean);
}

/** A job's steps, each as its own block of live lines joined by `\n`. */
function stepsOf(jobBody) {
  const lines = liveLines(jobBody);
  const indent = keyIndent(lines);
  const at = lines.findIndex((l) => indentOf(l) === indent && /^steps\s*:/.test(l.trim()));
  if (at === -1) return [];
  const steps = [];
  let itemIndent = null;
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && indentOf(line) <= indent) break;
    if (!line.trim()) continue;
    if (itemIndent === null && line.trim().startsWith('- ')) itemIndent = indentOf(line);
    if (indentOf(line) === itemIndent && line.trim().startsWith('- ')) steps.push([]);
    if (steps.length) steps[steps.length - 1].push(line);
  }
  return steps.map((s) => s.join('\n'));
}

// ---------------------------------------------------------------------------
// Reading an `if:` expression
// ---------------------------------------------------------------------------

/** Split at parenthesis depth 0, outside quoted strings. */
function splitTop(expr, op) {
  const out = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && expr.startsWith(op, i)) {
      out.push(expr.slice(from, i).trim());
      from = i + op.length;
      i += op.length - 1;
    }
  }
  out.push(expr.slice(from).trim());
  return out;
}

/** Drop parentheses that wrap the WHOLE expression, however many layers. */
function stripOuterParens(expr) {
  let e = expr.trim();
  for (;;) {
    if (!e.startsWith('(')) return e;
    let depth = 0;
    let quoted = false;
    let close = -1;
    for (let i = 0; i < e.length; i += 1) {
      const ch = e[i];
      if (ch === "'") quoted = !quoted;
      else if (quoted) continue;
      else if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close !== e.length - 1) return e;
    e = e.slice(1, -1).trim();
  }
}

/**
 * The association a workflow must test, derived from its events.
 *
 * ⚠️ The order is the property. An `issue_comment` payload carries
 * `comment.author_association` AND `issue.author_association` — the second is
 * whoever opened the issue or pull request the comment sits on. Reading that one
 * first would let anyone through on a thread a maintainer opened.
 */
function expectedOperand(events) {
  const kinds = new Set(events.map((e) => AUTHOR_OF[e]).filter(Boolean));
  return AUTHOR_PRIORITY.filter((k) => kinds.has(k))
    .map((k) => `github.event.${k}.author_association`)
    .join(' || ');
}

/**
 * Why `expr` is NOT an author gate for `events`, or `null` when it is one.
 *
 * It is one when the gate is a top-level conjunct: no `||` at depth 0, and one
 * `&&` operand that is exactly `contains(fromJSON('[…trusted…]'), <operand>)`.
 * Anything looser can be true without the gate being true.
 */
function authorGateProblem(expr, events) {
  const e = stripOuterParens(expr);
  if (!e) return 'the job has no `if:`';
  if (splitTop(e, '||').length > 1) {
    return 'a top-level `||` lets the job start without the author test';
  }
  const want = expectedOperand(events);
  const found = splitTop(e, '&&')
    .map((c) => c.match(/^contains\(fromJSON\('(\[[^']*\])'\), (.+)\)$/))
    .filter(Boolean);
  if (found.length === 0) {
    return "no top-level `contains(fromJSON('[…]'), …author_association)` conjunct";
  }
  for (const [, list, operand] of found) {
    let values;
    try {
      values = JSON.parse(list);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      continue;
    }
    if (!Array.isArray(values) || values.length === 0) continue;
    if (!values.every((v) => TRUSTED.includes(v))) {
      return `the association list ${list} admits more than ${TRUSTED.join('/')}`;
    }
    if (operand.trim() !== want) {
      return `the association tested must be \`${want}\`, found \`${operand.trim()}\``;
    }
    return null;
  }
  return 'the association list is not a non-empty JSON array';
}

const STATUS_FN = /\b(success|failure|always|cancelled)\(\)/;

/**
 * How a job with this `if:` inherits a gate through `needs:`.
 *
 *   'some'  — no status function, or a bare `success()` conjunct: the job runs
 *             only when every upstream succeeded, so ONE gated upstream is enough.
 *   'every' — a bare `failure()` conjunct: it fires on ANY failed ancestor, so
 *             all of them must be gated.
 *   null    — anything else. `always()`, `!cancelled()`, `!failure()` and a
 *             status function beside a `||` all start a job whose upstream was
 *             SKIPPED, which is exactly what a refused author looks like.
 */
function inheritance(cond) {
  const e = stripOuterParens(cond);
  if (!STATUS_FN.test(e)) return 'some';
  if (splitTop(e, '||').length > 1) return null;
  const withStatus = splitTop(e, '&&').filter((c) => STATUS_FN.test(c));
  if (withStatus.length !== 1) return null;
  if (withStatus[0] === 'success()') return 'some';
  if (withStatus[0] === 'failure()') return 'every';
  return null;
}

// ---------------------------------------------------------------------------
// The scans
// ---------------------------------------------------------------------------

/** Every workflow: the events are readable and each one has a rule. */
function scanEvents(file, source) {
  const events = eventsOf(source);
  if (events.length === 0) return [`${file} → could not read any event under \`on:\``];
  return events
    .filter((e) => !AUTHOR_OF[e] && !OTHER_EVENTS.includes(e))
    .map((e) => `${file} → \`${e}\` is an event this file has no rule for`);
}

/** Every workflow: nothing lifts GitHub's read-only cache default. */
function scanCacheMode(file, source) {
  const live = source.split('\n').filter((l) => !l.trim().startsWith('#'));
  return live
    .filter((l) => /^\s*cache-mode\s*:\s*['"]?write/.test(l))
    .map((l) => `${file} → \`${l.trim()}\` lets a low-trust run write the shared caches`);
}

/** A pull request reached by anything other than the gate's resolved commit. */
const MOVING_PR_REF =
  /refs\/pull\/|\bpull\/[^\s'"]*\/head\b|gh pr checkout|github\.head_ref|github\.event\.pull_request\.head\./;

/** Properties 1–3 for one workflow. Empty for a workflow no comment can start. */
function scanCommentTriggered(file, source) {
  const outsider = eventsOf(source).filter((e) => AUTHOR_OF[e]);
  if (outsider.length === 0) return [];
  const offenders = [];

  // The job reader ends `jobs:` at the first column-0 line, comments included.
  const lines = source.split('\n');
  const jobsAt = lines.findIndex((l) => /^jobs\s*:/.test(l));
  if (lines.slice(jobsAt + 1).some((l) => l.startsWith('#'))) {
    offenders.push(
      `${file} → a column-0 comment inside \`jobs:\` hides every job after it from this scan`,
    );
  }

  const jobs = jobBlocks(source);
  const condition = (id) => jobScalar(jobs[id] ?? '', 'if');
  const ownProblem = (id) => authorGateProblem(condition(id), outsider);

  // 1. Every job is behind the gate, directly or through `needs:`.
  const gated = (id, seen = new Set()) => {
    if (!jobs[id] || seen.has(id)) return false;
    seen.add(id);
    if (ownProblem(id) === null) return true;
    const needs = needsOf(jobs[id]);
    const how = inheritance(condition(id));
    if (needs.length === 0 || how === null) return false;
    return how === 'every'
      ? needs.every((n) => gated(n, new Set(seen)))
      : needs.some((n) => gated(n, new Set(seen)));
  };
  for (const id of Object.keys(jobs)) {
    if (!gated(id)) {
      offenders.push(
        `${file} → job \`${id}\` can start for any author: ${ownProblem(id)}, and no ` +
          '`needs:` chain puts it behind a job that has one',
      );
    }
  }

  for (const [id, body] of Object.entries(jobs)) {
    const live = liveLines(body);
    const keys = keyIndent(live);

    // This scan does not follow a call into another file.
    if (live.some((l) => indentOf(l) === keys && /^uses\s*:/.test(l.trim()))) {
      offenders.push(
        `${file} → job \`${id}\` calls a reusable workflow, which this scan does not follow`,
      );
    }

    // 2. Pull-request checkouts. `echo` lines are text the job prints.
    const commands = live.filter((l) => !l.trim().startsWith('echo ')).join('\n');
    if (MOVING_PR_REF.test(commands)) {
      offenders.push(
        `${file} → job \`${id}\` fetches a pull request by a moving ref ` +
          `(\`${commands.match(MOVING_PR_REF)[0]}\`): it is resolved again at checkout ` +
          'time and may belong to another repository',
      );
    }
    for (const step of stepsOf(body)) {
      if (!/uses:\s*actions\/checkout@/i.test(step)) continue;
      if (/(^|[\s{,])repository\s*:/m.test(step)) {
        offenders.push(`${file} → job \`${id}\` checks out with a \`repository:\` input`);
      }
      // Block style first (`ref: …` on its own line), then `with: { ref: … }`.
      const raw =
        step.match(/^\s*ref\s*:\s*(.+)$/m)?.[1] ??
        step.match(/[{,]\s*ref\s*:\s*("[^"]*"|'[^']*'|\$\{\{[^}]*\}\}|[^,}\s]+)/)?.[1];
      const ref = raw ? unquote(raw) : '';
      // No `ref:`, or a fixed one, is the event's own ref or a named branch.
      if (!ref.includes('${{')) continue;
      const fromGate = ref.match(/^\$\{\{\s*needs\.([A-Za-z0-9_-]+)\.outputs\.head_sha\s*\}\}$/);
      if (!fromGate) {
        offenders.push(
          `${file} → job \`${id}\` checks out \`${ref}\`; a pull request is checked out ` +
            'only at `${{ needs.<gate>.outputs.head_sha }}`',
        );
        continue;
      }
      const gate = fromGate[1];
      if (!/^\s*persist-credentials\s*:\s*false\s*$/m.test(step)) {
        offenders.push(
          `${file} → job \`${id}\` checks out a pull request without ` +
            '`persist-credentials: false`, so its install scripts can read the job ' +
            'token from `.git/config`',
        );
      }
      const cond = stripOuterParens(condition(id));
      const sameRepo = `needs.${gate}.outputs.same_repo == 'true'`;
      if (splitTop(cond, '||').length > 1) {
        offenders.push(`${file} → job \`${id}\` has a top-level \`||\` around \`${sameRepo}\``);
      } else if (!splitTop(cond, '&&').includes(sameRepo)) {
        offenders.push(
          `${file} → job \`${id}\` checks out a pull request but its \`if:\` has no ` +
            `top-level \`${sameRepo}\``,
        );
      }
      const gateLive = stripComments(jobs[gate] ?? '');
      for (const needle of ['.head.repo.full_name', '"$head_repo" == "$REPO"', '^[0-9a-f]{40}$']) {
        if (!gateLive.includes(needle)) {
          offenders.push(
            `${file} → job \`${gate}\` no longer contains \`${needle}\`, part of how ` +
              '`same_repo` and `head_sha` are established',
          );
        }
      }
    }

    // 3. Restore only.
    for (const step of stepsOf(body)) {
      const uses = step.match(/uses:\s*(actions\/cache(?:\/[a-z]+)?)@/i)?.[1].toLowerCase();
      if (uses && uses !== 'actions/cache/restore') {
        offenders.push(
          `${file} → job \`${id}\` uses \`${uses}\`; a comment-triggered job may only ` +
            'restore a cache (`actions/cache/restore`)',
        );
      }
    }
  }
  return offenders;
}

// ---------------------------------------------------------------------------

const WORKFLOWS = gitLsFiles(':(glob).github/workflows/*.y*ml').sort();
const SOURCES = Object.fromEntries(WORKFLOWS.map((f) => [f, read(f)]));

const REVIEW = '.github/workflows/claude-code-review.yml';
const CLAUDE = '.github/workflows/claude.yml';

const GATE = `contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association)`;
const CHAIN =
  'github.event.comment.author_association || github.event.review.author_association || github.event.issue.author_association';

/** A minimal comment-triggered workflow around the given jobs. */
const synthetic = (jobsYaml) => `on:\n  issue_comment:\n    types: [created]\njobs:\n${jobsYaml}`;

describe('comment-triggered workflows', () => {
  it('reads the events, conditions, needs and steps it thinks it reads', () => {
    // Anti-vacuity: every scan below is only as good as these readers, and a
    // reader that returns nothing makes every scan pass.
    expect(WORKFLOWS.length).toBeGreaterThan(10);
    expect(eventsOf(SOURCES[REVIEW])).toEqual(['issue_comment']);
    expect(eventsOf(SOURCES[CLAUDE])).toEqual([
      'issue_comment',
      'pull_request_review_comment',
      'issues',
      'pull_request_review',
    ]);
    // Every spelling of `on:` yields the event, or a token that is rejected.
    const spellings = {
      'on: issue_comment # anyone\n': ['issue_comment'],
      "on: ['push', issue_comment]\n": ['push', 'issue_comment'],
      'on:\n  - issue_comment\n  - push\n': ['issue_comment', 'push'],
      "on:\n  'issue_comment':\n    types: [created]\n": ['issue_comment'],
      'on:\n  issue_comment: # anyone\n': ['issue_comment'],
    };
    for (const [yaml, events] of Object.entries(spellings)) {
      expect(eventsOf(`${yaml}jobs:\n  a:\n    steps: []\n`), yaml).toEqual(events);
    }
    const flow = 'on: { issue_comment: { types: [created] } }\njobs:\n  a:\n    steps: []\n';
    expect(scanEvents('x.yml', flow)).toHaveLength(1);
    expect(scanEvents('x.yml', 'jobs:\n  a:\n    steps: []\n')).toEqual([
      'x.yml → could not read any event under `on:`',
    ]);

    const review = jobBlocks(SOURCES[REVIEW]);
    expect(Object.keys(review)).toEqual(['gate', 'review', 'report-token-expired']);
    expect(jobScalar(review.gate, 'if')).toContain(GATE);
    expect(jobScalar(review.gate, 'if')).not.toContain('\n');
    expect(jobScalar(review['report-token-expired'], 'if')).toBe('failure()');
    expect(needsOf(review.review)).toEqual(['gate']);
    expect(needsOf(review['report-token-expired'])).toEqual(['gate', 'review']);
    expect(needsOf('    needs:\n      - a\n      - b\n    steps: []\n')).toEqual(['a', 'b']);
    expect(stepsOf(review.review).length).toBeGreaterThan(5);

    // A plain scalar continued on the next line is ONE expression.
    const wrapped = "    if: a == 'x' # why\n      || b\n    steps: []\n";
    expect(jobScalar(wrapped, 'if')).toBe("a == 'x' || b");
    expect(jobScalar("    if: ${{ a == '#' }}\n    steps: []\n", 'if')).toBe("a == '#'");
  });

  it('tells a top-level author gate from one that only looks like it', () => {
    const ev = ['issue_comment'];
    // Gated.
    expect(authorGateProblem(`a == 'x' && ${GATE}`, ev)).toBeNull();
    expect(authorGateProblem(`(a || b) && ${GATE}`, ev)).toBeNull();
    expect(authorGateProblem(`((a && ${GATE}))`, ev)).toBeNull();
    expect(authorGateProblem(`contains(x, 'a || b') && ${GATE}`, ev)).toBeNull();
    // Near-misses: each one is true for an author the gate would refuse.
    expect(authorGateProblem(`a || ${GATE}`, ev)).toMatch(/top-level `\|\|`/);
    expect(authorGateProblem(`(a && ${GATE}) || b`, ev)).toMatch(/top-level `\|\|`/);
    expect(authorGateProblem(`(a && ${GATE} || b) && c`, ev)).toMatch(/no top-level/);
    expect(authorGateProblem(`a && !${GATE}`, ev)).toMatch(/no top-level/);
    expect(authorGateProblem(`a && ${GATE.replace('contains(', 'startsWith(')}`, ev)).toMatch(
      /no top-level/,
    );
    expect(authorGateProblem(`a == 'x'`, ev)).toMatch(/no top-level/);
    expect(authorGateProblem('', ev)).toMatch(/no `if:`/);
    expect(authorGateProblem(GATE.replace('"COLLABORATOR"', '"CONTRIBUTOR"'), ev)).toMatch(
      /admits more/,
    );
    expect(authorGateProblem(GATE.replace('["OWNER","MEMBER","COLLABORATOR"]', '[]'), ev)).toMatch(
      /non-empty/,
    );
    // The author of the THREAD is not the author of the comment.
    expect(authorGateProblem(GATE.replace('event.comment.', 'event.issue.'), ev)).toMatch(
      /must be `github\.event\.comment\.author_association`/,
    );

    // Several events: the chain is derived, and its order is checked.
    const many = ['issue_comment', 'issues', 'pull_request_review'];
    expect(expectedOperand(many)).toBe(CHAIN);
    const full = `a && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), ${CHAIN})`;
    expect(authorGateProblem(full, many)).toBeNull();
    const reordered = full.replace(
      CHAIN,
      'github.event.issue.author_association || github.event.comment.author_association || github.event.review.author_association',
    );
    expect(authorGateProblem(reordered, many)).toMatch(/must be/);
    expect(authorGateProblem(`a && ${GATE}`, many)).toMatch(/must be/);
  });

  it('inherits a gate through `needs:` only when a skipped upstream skips the job', () => {
    expect(inheritance('')).toBe('some');
    expect(inheritance("needs.gate.outputs.match == 'true'")).toBe('some');
    expect(inheritance("success() && needs.gate.outputs.match == 'true'")).toBe('some');
    expect(inheritance('failure()')).toBe('every');
    // Each of these starts a job whose upstream was skipped.
    for (const cond of [
      'always()',
      '!cancelled()',
      '!failure()',
      '!success()',
      '!(failure())',
      "success() || needs.gate.result == 'skipped'",
      "failure() || needs.review.result == 'skipped'",
      'failure() && !cancelled()',
    ]) {
      expect(inheritance(cond), cond).toBeNull();
    }

    // `failure()` fires on ANY failed ancestor: one ungated upstream is enough.
    const jobs = (reporterNeeds) =>
      synthetic(
        `  gate:\n    if: ${GATE}\n    steps: []\n` +
          '  loose:\n    needs: gate\n    if: always()\n    steps: []\n' +
          `  reporter:\n    needs: ${reporterNeeds}\n    if: failure()\n    steps: []\n`,
      );
    const reporter = (found) => found.filter((o) => o.includes('job `reporter`'));
    expect(reporter(scanCommentTriggered('x.yml', jobs('[gate, loose]')))).toHaveLength(1);
    expect(reporter(scanCommentTriggered('x.yml', jobs('[gate]')))).toEqual([]);
  });

  it('every workflow names known events and leaves the cache default alone', () => {
    const offenders = WORKFLOWS.flatMap((f) => [
      ...scanEvents(f, SOURCES[f]),
      ...scanCacheMode(f, SOURCES[f]),
    ]);
    expect(
      offenders,
      [
        ...offenders,
        '',
        'An event this file has no rule for may be one anyone can fire, with the',
        "repository's secrets: give it a rule in comment-triggered-lanes.test.js.",
        '`cache-mode: write` lets a run GitHub treats as low-trust write caches',
        'every lane restores.',
      ].join('\n'),
    ).toEqual([]);

    const withMode = SOURCES[REVIEW].replace('\njobs:\n', '\ncache-mode: write\n\njobs:\n');
    expect(withMode).not.toBe(SOURCES[REVIEW]);
    expect(scanCacheMode(REVIEW, withMode)).toHaveLength(1);
    expect(
      scanCacheMode(REVIEW, withMode.replace('cache-mode: write', 'cache-mode: read')),
    ).toEqual([]);
    const newEvent = SOURCES[CLAUDE].replace(
      '  issue_comment:\n',
      '  pull_request_target:\n  issue_comment:\n',
    );
    expect(scanEvents(CLAUDE, newEvent)).toEqual([
      `${CLAUDE} → \`pull_request_target\` is an event this file has no rule for`,
    ]);
  });

  it('every workflow a comment can start is gated, pinned and restore-only', () => {
    const triggered = WORKFLOWS.filter((f) => eventsOf(SOURCES[f]).some((e) => AUTHOR_OF[e]));
    expect(triggered).toEqual(expect.arrayContaining([REVIEW, CLAUDE]));

    const offenders = WORKFLOWS.flatMap((f) => scanCommentTriggered(f, SOURCES[f]));
    expect(
      offenders,
      [
        ...offenders,
        '',
        'A workflow on `issue_comment`, `pull_request_review_comment`,',
        '`pull_request_review` or `issues` starts for text written by anyone, and',
        "the first and last run from the default branch with the repository's",
        'token and secrets. Each job must sit behind',
        '`contains(fromJSON(\'["OWNER","MEMBER","COLLABORATOR"]\'), …)` as a top-level',
        '`&&` operand of its `if:` (or `needs:` a job that does), may check out a',
        'pull request only at the commit its gate resolved on a branch of this',
        'repository, and may restore a cache but never save one.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('each property fails when it is removed from the real files', () => {
    const review = SOURCES[REVIEW];
    const claude = SOURCES[CLAUDE];
    const reviewIf =
      "    if: needs.gate.outputs.match == 'true' && needs.gate.outputs.same_repo == 'true'\n";
    const install = '        run: pnpm install --frozen-lockfile\n';
    const cases = {
      'review: no author test': [
        REVIEW,
        review.replace(` &&\n      ${GATE}`, ''),
        /job `gate` can start for any author/,
      ],
      'review: a wider list': [
        REVIEW,
        review.replace('"COLLABORATOR"]', '"COLLABORATOR","CONTRIBUTOR"]'),
        /admits more/,
      ],
      "review: the thread author's association": [
        REVIEW,
        review.replace(
          'github.event.comment.author_association)',
          'github.event.issue.author_association)',
        ),
        /must be/,
      ],
      'review: an alternative beside the gate': [
        REVIEW,
        review.replace(`      ${GATE}\n`, `      ${GATE} ||\n      github.actor == 'x'\n`),
        /job `gate` can start for any author: a top-level `\|\|`/,
      ],
      'review: the review job running regardless': [
        REVIEW,
        review.replace(reviewIf, "    if: always() && needs.gate.outputs.same_repo == 'true'\n"),
        /job `review` can start for any author/,
      ],
      'review: the reporter running when nothing failed': [
        REVIEW,
        review.replace('    if: failure()\n', '    if: ${{ !failure() }}\n'),
        /job `report-token-expired` can start for any author/,
      ],
      'review: the reporter with an alternative': [
        REVIEW,
        review.replace(
          '    if: failure()\n',
          "    if: failure() || needs.review.result == 'skipped'\n",
        ),
        /job `report-token-expired` can start for any author/,
      ],
      'review: no same-repository condition': [
        REVIEW,
        review.replace(" && needs.gate.outputs.same_repo == 'true'", ''),
        /no top-level `needs\.gate\.outputs\.same_repo == 'true'`/,
      ],
      'review: an alternative on a continuation line': [
        REVIEW,
        review.replace(reviewIf, `${reviewIf}      || github.event.issue.pull_request\n`),
        /top-level `\|\|` around `needs\.gate\.outputs\.same_repo/,
      ],
      'review: the moving pull-request ref in the checkout': [
        REVIEW,
        review.replace(
          'ref: ${{ needs.gate.outputs.head_sha }}',
          'ref: refs/pull/${{ github.event.issue.number }}/head',
        ),
        /checks out `refs\/pull\//,
      ],
      'review: the moving pull-request ref in a command': [
        REVIEW,
        review.replace(install, '        run: git fetch origin refs/pull/1/head\n'),
        /fetches a pull request by a moving ref \(`refs\/pull\/`\)/,
      ],
      'review: a pull request fetched without `refs/`': [
        REVIEW,
        review.replace(
          install,
          '        run: git fetch origin pull/$PR/head && git checkout FETCH_HEAD\n',
        ),
        /fetches a pull request by a moving ref \(`pull\/\$PR\/head`\)/,
      ],
      'review: `gh pr checkout` in a command': [
        REVIEW,
        review.replace(install, '        run: gh pr checkout "$PR"\n'),
        /fetches a pull request by a moving ref \(`gh pr checkout`\)/,
      ],
      'review: the head ref from the event': [
        REVIEW,
        review.replace(
          'ref: ${{ needs.gate.outputs.head_sha }}',
          'ref: ${{ github.event.pull_request.head.sha }}',
        ),
        /is checked out only at/,
      ],
      'review: the head ref in a flow-style checkout': [
        REVIEW,
        review.replace(
          '        with:\n          ref: ${{ needs.gate.outputs.head_sha }}\n',
          '        with: { ref: "${{ github.event.issue.number }}" }\n',
        ),
        /is checked out only at/,
      ],
      'review: another repository in the checkout': [
        REVIEW,
        review.replace(
          '          persist-credentials: false\n',
          '          persist-credentials: false\n          repository: someone/else\n',
        ),
        /`repository:` input/,
      ],
      'review: the job token left in the checkout': [
        REVIEW,
        review.replace('          persist-credentials: false\n', ''),
        /persist-credentials/,
      ],
      'review: the gate no longer comparing repositories': [
        REVIEW,
        review.replace('"$head_repo" == "$REPO" && ', ''),
        /no longer contains/,
      ],
      'review: a cache step that saves': [
        REVIEW,
        review.replace('uses: actions/cache/restore@v5', 'uses: actions/cache@v5'),
        /uses `actions\/cache`; a comment-triggered job may only restore/,
      ],
      'review: a job after a column-0 comment': [
        REVIEW,
        `${review}\n# more jobs\n  extra:\n    runs-on: ubuntu-latest\n    steps: []\n`,
        /column-0 comment inside `jobs:`/,
      ],
      'review: a call into another workflow file': [
        REVIEW,
        `${review}\n  extra:\n    needs: gate\n    uses: ./.github/workflows/ci.yml\n`,
        /job `extra` calls a reusable workflow/,
      ],
      'claude: no author test': [
        CLAUDE,
        claude.replace(/ &&\n {6}contains\(fromJSON\([^\n]+\n/, '\n'),
        /job `claude` can start for any author/,
      ],
      'claude: the association chain reordered': [
        CLAUDE,
        claude.replace(
          CHAIN,
          'github.event.issue.author_association || github.event.comment.author_association || github.event.review.author_association',
        ),
        /must be/,
      ],
      'claude: one more ungated branch': [
        CLAUDE,
        claude.replace(
          'github.event.issue.author_association)\n',
          "github.event.issue.author_association) ||\n      github.event_name == 'issues'\n",
        ),
        /top-level `\|\|`/,
      ],
      'claude: a second job that runs after a skip': [
        CLAUDE,
        `${claude}\n  after:\n    needs: claude\n    if: \${{ !failure() }}\n    runs-on: ubuntu-latest\n    steps: []\n`,
        /job `after` can start for any author/,
      ],
      'claude: a pull request fetched in a command': [
        CLAUDE,
        claude.replace(install, '        run: gh pr checkout 1 && pnpm install\n'),
        /fetches a pull request by a moving ref/,
      ],
      'claude: a cache step that saves': [
        CLAUDE,
        claude.replace('uses: actions/cache/restore@v5', 'uses: Actions/Cache@v5'),
        /may only restore/,
      ],
    };
    for (const [label, [file, broken, expected]] of Object.entries(cases)) {
      expect(broken, `case "${label}" did not change the file`).not.toBe(SOURCES[file]);
      const found = scanCommentTriggered(file, broken);
      expect(
        found.some((o) => expected.test(o)),
        `case "${label}" → ${JSON.stringify(found)}`,
      ).toBe(true);
    }
    expect(scanCommentTriggered(REVIEW, review)).toEqual([]);
    expect(scanCommentTriggered(CLAUDE, claude)).toEqual([]);

    // Reasonable shapes that must stay allowed: a fixed ref, a trailing comment.
    const fixedRef = claude.replace(
      '          fetch-depth: 0\n',
      '          fetch-depth: 0\n          ref: main\n',
    );
    expect(fixedRef).not.toBe(claude);
    expect(scanCommentTriggered(CLAUDE, fixedRef)).toEqual([]);
    const commented = review.replace(reviewIf, `${reviewIf.trimEnd()} # both\n`);
    expect(commented).not.toBe(review);
    expect(scanCommentTriggered(REVIEW, commented)).toEqual([]);
  });
});
