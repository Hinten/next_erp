/**
 * One standing GitHub issue per recurring failure: opened on the first one,
 * commented on for each later one, closed on the next good run.
 *
 * Two alerters share this:
 *
 *   - `main-red-alert.mjs` — a trunk-verifying workflow went red on `main`.
 *   - `functions-deploy-alert.mjs` — a production Cloud Functions deploy failed.
 *
 * Only the mechanics live here (find, label, open-or-comment, close). WHEN to
 * alert is each caller's decision, and stays in the caller where its tests are.
 *
 * Every function takes the Octokit handle `actions/github-script` provides, so the
 * tests drive them with a recording stand-in.
 */

/** Escape a literal for use inside a RegExp. */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The run an open issue currently stands for, kept in an HTML comment in its BODY.
 *
 * In the body, not in a comment, so it can be rewritten in place on every new
 * failure and read back from the one field `listForRepo` already returns.
 *
 * `runAttempt` is optional. The trunk alerter compares run numbers only; the deploy
 * alerter also needs the attempt, because "Re-run failed jobs" keeps the run number
 * and a successful re-run of the failed run must be allowed to close its own issue.
 */
export function markerFor(prefix, key, runNumber, runAttempt) {
  const run = runAttempt == null ? `${runNumber}` : `${runNumber}.${runAttempt}`;
  return `<!-- ${prefix}:${key}:run=${run} -->`;
}

/** `{ runNumber, runAttempt }` from a body's marker, or `null` when it has none. */
export function recordedRun(prefix, body) {
  const m = new RegExp(`<!-- ${escapeRe(prefix)}:[^\\n]*?:run=(\\d+)(?:\\.(\\d+))? -->`).exec(
    body ?? '',
  );
  if (!m) return null;
  return { runNumber: Number(m[1]), runAttempt: m[2] == null ? null : Number(m[2]) };
}

/**
 * True when `current` is strictly newer than `recorded`.
 *
 * ⚠️ Only a NEWER run may close a standing issue. Re-running an older green run is
 * a normal thing to do, and without this it would close an issue that is still
 * true. Run numbers are monotonic per workflow; the attempt breaks the tie only
 * when BOTH sides carry one, so the trunk alerter's run-number-only comparison is
 * exactly what it was before this module existed.
 */
export function isNewerRun(current, recorded) {
  if (!recorded) return true;
  if (current.runNumber !== recorded.runNumber) return current.runNumber > recorded.runNumber;
  if (current.runAttempt == null || recorded.runAttempt == null) return false;
  return current.runAttempt > recorded.runAttempt;
}

/**
 * The open issue with exactly this title and label, or `null`.
 *
 * ⚠️ `listForRepo`, NOT `search.issuesAndPullRequests` — two reasons, both real.
 *
 * 1. The search index is eventually consistent. Two failures minutes apart can
 *    each miss the other's freshly-created issue and open a duplicate.
 * 2. Search is fuzzy. `in:title "..."` matches an issue whose title merely
 *    CONTAINS the string, so a human writing about this tracker gets picked up as
 *    the tracker.
 *
 * The exact-title filter is belt and braces on top of the label, and
 * `pull_request` is filtered out because `listForRepo` returns PRs carrying the
 * label too.
 */
export async function findStandingIssue({ github, owner, repo, label, title }) {
  const open = await listStandingIssues({ github, owner, repo, label });
  return open.find((i) => i.title === title) ?? null;
}

/**
 * Every open issue (never a PR) carrying `label`, in one call — for an alerter
 * that owns several standing issues at once and should not list once per issue.
 */
export async function listStandingIssues({ github, owner, repo, label }) {
  const { data } = await github.rest.issues.listForRepo({
    owner,
    repo,
    state: 'open',
    labels: label,
    per_page: 100,
  });
  return data.filter((i) => !i.pull_request);
}

/**
 * Make sure every label exists before an issue is created with it.
 *
 * ⚠️ EVERY label goes through here, not just the new one. Whether `POST /issues`
 * auto-creates an unknown label is exactly the sort of thing that is cheap to make
 * irrelevant and expensive to be wrong about: if it does not, an unguarded label
 * is a 422 on the FIRST alert — the one run that has to work — failing closed
 * into a failure reported to nobody. `getLabel` against a label that exists is one
 * cheap read.
 */
export async function ensureLabels({ github, owner, repo, labels }) {
  for (const label of labels) {
    try {
      await github.rest.issues.getLabel({ owner, repo, name: label.name });
    } catch (err) {
      // Narrow, per CLAUDE.md rule 6: a missing label is ours to fix, nothing else is.
      if (err?.status !== 404) throw err;
      await github.rest.issues.createLabel({ owner, repo, ...label });
    }
  }
}

/**
 * Open the standing issue, or comment on the one already open.
 *
 * On an existing issue the BODY is rewritten too, so its marker moves to this
 * failure — otherwise the next good run would compare against the first failure
 * the issue ever recorded and could close an issue that is still true.
 *
 * @returns {{ issue: number, created: boolean }}
 */
export async function raiseStandingIssue({
  github,
  owner,
  repo,
  existing,
  title,
  body,
  comment,
  labels,
}) {
  if (existing) {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: existing.number,
      body: comment,
    });
    await github.rest.issues.update({ owner, repo, issue_number: existing.number, body });
    return { issue: existing.number, created: false };
  }

  await ensureLabels({ github, owner, repo, labels });
  const { data: created } = await github.rest.issues.create({
    owner,
    repo,
    title,
    body,
    labels: labels.map((l) => l.name),
  });
  return { issue: created.number, created: true };
}

/** Comment on the standing issue and close it as completed. */
export async function closeStandingIssue({ github, owner, repo, existing, comment }) {
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: existing.number,
    body: comment,
  });
  await github.rest.issues.update({
    owner,
    repo,
    issue_number: existing.number,
    state: 'closed',
    state_reason: 'completed',
  });
}
