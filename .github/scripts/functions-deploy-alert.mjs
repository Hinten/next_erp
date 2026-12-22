/**
 * The `report` job of `deploy-functions-production.yml`: turn a failed
 * production Cloud Functions deploy into a GitHub issue somebody sees, and close
 * it again on the next successful deploy.
 *
 * One standing issue per codebase (plus one for the `plan` job), labelled
 * `functions-deploy-red`. A later failure of the same codebase comments on the
 * open issue instead of opening another; the next successful deploy of that
 * codebase closes it. The mechanics are shared with `main-red-alert.mjs` through
 * `standing-issue.mjs`.
 *
 * ⚠️ The issue holds the commit, the run link and the failing step names, never
 * firebase's output. The repo is public: Actions logs mask registered secrets,
 * but an issue body masks nothing.
 *
 * Tested in `packages/config-eslint/rules/deploy-functions-production.test.js`,
 * which is the only proof available before merge: the workflow runs only on the
 * `production` branch.
 */

import { jobNameFor } from './functions-deploy-plan.mjs';
import {
  closeStandingIssue,
  isNewerRun,
  listStandingIssues,
  markerFor,
  raiseStandingIssue,
  recordedRun,
} from './standing-issue.mjs';

export const DEPLOY_ALERT_LABEL = 'functions-deploy-red';

const ISSUE_LABELS = [
  { name: 'ci', color: '1d76db', description: 'Continuous integration' },
  {
    name: DEPLOY_ALERT_LABEL,
    color: 'b60205',
    description:
      'A production Cloud Functions deploy failed — opened and closed by deploy-functions-production.yml',
  },
];

/** The key of the standing issue for the `plan` job itself. */
export const PLAN_KEY = 'plan';

export const titleFor = (key) => `🚨 Production functions deploy failed — ${key}`;

/** Re-read the jobs list while a leg is still unsettled: 6 reads, 10 s apart. */
export const POLL_ATTEMPTS = 6;
export const POLL_SLEEP_MS = 10_000;

/** Why a leg that did not conclude `success` is an alert. */
const LEG_REASONS = {
  failure: 'the deploy failed',
  cancelled: 'the job was cancelled or timed out, so this codebase may be half-deployed',
  timed_out: 'the job timed out, so this codebase may be half-deployed',
  skipped: 'the job was skipped although the plan said to deploy',
  pending: 'the job had not finished when the report read it',
  missing: 'no job of that name exists in this run',
};

/**
 * What to do about each standing issue, from the run's results. Pure.
 *
 * @param {object} o
 * @param {string} o.planResult   `needs.plan.result`
 * @param {string} o.deploy       the plan's `deploy` output (`'true'` / `'false'` / `''`)
 * @param {string} o.dryRun       `'true'` for a dry run
 * @param {string[]} o.codebases  the plan's `codebases` output
 * @param {Record<string, string>} o.legs  codebase → `success` / `failure` / `cancelled` /
 *                                `timed_out` / `skipped` / `pending` / `missing`
 * @returns {Array<{key: string, action: 'alert'|'resolve', reason: string}>}
 */
export function decide({ planResult, deploy, dryRun, codebases, legs }) {
  if (planResult !== 'success') {
    // Includes `cancelled`: a plan that did not finish deployed nothing, and
    // production is now behind this commit.
    return [{ key: PLAN_KEY, action: 'alert', reason: `the plan job concluded \`${planResult}\`` }];
  }
  // Nothing was deployed on purpose (automatic deploy OFF, or a superseded run),
  // and a dry run is watched by the person who started it. Neither proves or
  // disproves anything about production, so neither opens or closes an issue.
  if (deploy !== 'true' || dryRun === 'true') return [];

  const out = [{ key: PLAN_KEY, action: 'resolve', reason: 'the plan job succeeded' }];
  for (const codebase of codebases) {
    const state = legs[codebase] ?? 'missing';
    out.push(
      state === 'success'
        ? { key: codebase, action: 'resolve', reason: 'deployed' }
        : { key: codebase, action: 'alert', reason: LEG_REASONS[state] ?? `the job concluded \`${state}\`` },
    );
  }
  return out;
}

/** A job's state for `decide`: its conclusion, or `pending` while it has none. */
const stateOf = (job) => (job ? (job.conclusion ?? 'pending') : 'missing');

/**
 * Each expected leg's state, re-reading the jobs list while any is unsettled.
 *
 * The report starts the moment the last leg concludes, and for a few seconds the
 * jobs API can still serve the earlier snapshot (the gates in this repo hit the
 * same thing: `ci-lanes` SKILL, "the lock RE-READS it"). Only `pending` and
 * `missing` are re-read; a real conclusion is final on the first read.
 *
 * `nameFor` maps a leg key to its job name; `rules-deploy-alert.mjs` passes its own.
 */
export async function readLegs({ github, owner, repo, runId, codebases, sleep, nameFor = jobNameFor }) {
  let jobs = [];
  for (let attempt = 1; attempt <= POLL_ATTEMPTS; attempt += 1) {
    const { data } = await github.rest.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: runId,
      filter: 'latest',
      per_page: 100,
    });
    jobs = data.jobs ?? [];
    const unsettled = codebases.some((c) => {
      const s = stateOf(jobs.find((j) => j.name === nameFor(c)));
      return s === 'pending' || s === 'missing';
    });
    if (!unsettled || attempt === POLL_ATTEMPTS) break;
    await sleep(POLL_SLEEP_MS);
  }
  const legs = {};
  const steps = {};
  for (const c of codebases) {
    const job = jobs.find((j) => j.name === nameFor(c));
    legs[c] = stateOf(job);
    steps[c] = (job?.steps ?? [])
      .filter((s) => s.conclusion === 'failure' || s.conclusion === 'cancelled')
      .map((s) => s.name);
  }
  return { legs, steps };
}

/** One failure, as the issue's first paragraph and as each follow-up comment. */
export function detailBody({ key, reason, run, steps = [] }) {
  const lines = [
    key === PLAN_KEY
      ? '❌ The production functions deploy **plan** did not complete, so nothing was deployed.'
      : `❌ The production deploy of the \`${key}\` functions did not complete.`,
    '',
    `- **why** — ${reason}`,
    `- **commit** — [\`${run.sha.slice(0, 7)}\`](${run.serverUrl}/${run.owner}/${run.repo}/commit/${run.sha})`,
    `- **run** — ${run.url} (run #${run.runNumber}, attempt ${run.runAttempt}, ${run.event})`,
  ];
  if (steps.length > 0) lines.push(`- **failing step** — ${steps.map((s) => `\`${s}\``).join(', ')}`);
  return lines.join('\n');
}

export function trackerBody({ key, reason, run, steps }) {
  return [
    detailBody({ key, reason, run, steps }),
    '',
    '**Next:**',
    '',
    '- Read the failing job’s log in the run above (firebase’s own error is there, not here: ' +
      'this repo is public).',
    '- A transient error that survived 3 attempts: **Re-run failed jobs** on that run, or run ' +
      '“Deploy functions (production)” by hand' +
      (key === PLAN_KEY ? '.' : ` with \`codebases=${key}\`.`),
    '- The log mentions `--force`: CI never passes it. Deploy that codebase by hand as its ' +
      '`DEPLOY.md` describes.',
    '',
    '---',
    '',
    `This is the standing tracker for \`${key}\`. Later failures comment here instead of ` +
      `opening a new issue, and it closes itself on the next successful production deploy of \`${key}\`.`,
    '',
    markerFor(DEPLOY_ALERT_LABEL, key, run.runNumber, run.runAttempt),
  ].join('\n');
}

/**
 * Entry point, called from the workflow's `report` job through `actions/github-script`.
 *
 * @param {object} o
 * @param {object} o.inputs  `{ planResult, deploy, dryRun, codebases }` from `needs.plan`,
 *                           `codebases` as the plan's JSON string.
 * @param {{ runAttempt: number, actor: string }} o.runInfo  values `context` does not carry
 */
export async function run({ github, context, core, inputs, runInfo, sleep }) {
  const codebases = inputs.codebases ? JSON.parse(inputs.codebases) : [];
  const info = runInfoFrom(context, runInfo.runAttempt);

  let legs = {};
  let steps = {};
  if (inputs.planResult === 'success' && inputs.deploy === 'true' && inputs.dryRun !== 'true') {
    ({ legs, steps } = await readLegs({
      github,
      owner: info.owner,
      repo: info.repo,
      runId: context.runId,
      codebases,
      sleep: sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    }));
  }

  return applyVerdicts({
    github,
    core,
    info,
    verdicts: decide({ ...inputs, codebases, legs }),
    steps,
    actor: runInfo.actor,
    label: DEPLOY_ALERT_LABEL,
    labels: ISSUE_LABELS,
    titleFor,
    trackerBody,
    detailBody,
    resolvedComment: (key) =>
      `✅ \`${key}\` deployed to production at \`${info.sha.slice(0, 7)}\` — ${info.url}`,
  });
}

/** The run facts every issue body and closing comment cite. */
export function runInfoFrom(context, runAttempt) {
  const { owner, repo } = context.repo;
  return {
    owner,
    repo,
    sha: context.sha,
    event: context.eventName,
    serverUrl: context.serverUrl,
    runNumber: context.runNumber,
    runAttempt: Number(runAttempt),
    url: `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`,
  };
}

/**
 * Open, comment on or close one standing issue per verdict, and assign a new one
 * to the actor. Shared with `rules-deploy-alert.mjs`, which passes its own label,
 * titles and bodies.
 *
 * A verdict's `action` is `alert`, `resolve`, or `keep` (succeeded, but must not
 * close the issue: only the rules deploy emits it).
 */
export async function applyVerdicts({
  github,
  core,
  info,
  verdicts,
  steps,
  actor,
  label,
  labels,
  titleFor: title,
  trackerBody: tracker,
  detailBody: detail,
  resolvedComment,
}) {
  if (verdicts.length === 0) {
    core.info('No issue to open or close: nothing was deployed, or this was a dry run.');
    return [];
  }
  const { owner, repo } = info;
  const open = await listStandingIssues({ github, owner, repo, label });
  const outcomes = [];
  for (const v of verdicts) {
    const name = title(v.key);
    const existing = open.find((i) => i.title === name) ?? null;

    if (v.action === 'alert') {
      const { issue, created } = await raiseStandingIssue({
        github,
        owner,
        repo,
        existing,
        title: name,
        body: tracker({ key: v.key, reason: v.reason, run: info, steps: steps[v.key] }),
        comment: detail({ key: v.key, reason: v.reason, run: info, steps: steps[v.key] }),
        labels,
      });
      if (created && actor) {
        try {
          await github.rest.issues.addAssignees({
            owner,
            repo,
            issue_number: issue,
            assignees: [actor],
          });
        } catch (err) {
          // Narrow, per CLAUDE.md rule 6: an actor GitHub will not assign (a bot)
          // must not lose the alert itself; anything else is a real failure.
          if (err?.status !== 422 && err?.status !== 404) throw err;
          core.notice(`#${issue}: could not assign ${actor}`);
        }
      }
      core.warning(`${name}: ${created ? 'opened' : 'commented on'} #${issue} — ${v.reason}`);
      outcomes.push({ key: v.key, action: 'alert', issue, created });
      continue;
    }

    // `keep`: the run succeeded but cannot speak for the open issue (the rules
    // deploy's subset run). Nothing is written.
    if (v.action === 'keep') {
      core.info(`${name}: left as it is — ${v.reason}`);
      outcomes.push({ key: v.key, action: 'skip', reason: v.reason });
      continue;
    }

    if (!existing) {
      outcomes.push({ key: v.key, action: 'skip', reason: 'deployed, and no issue is open' });
      continue;
    }
    const recorded = recordedRun(label, existing.body);
    if (!isNewerRun({ runNumber: info.runNumber, runAttempt: info.runAttempt }, recorded)) {
      const reason = `run #${info.runNumber}.${info.runAttempt} is not newer than the recorded failure`;
      core.info(`${name}: ${reason}`);
      outcomes.push({ key: v.key, action: 'skip', reason });
      continue;
    }
    await closeStandingIssue({ github, owner, repo, existing, comment: resolvedComment(v.key) });
    core.info(`${name}: closed #${existing.number}`);
    outcomes.push({ key: v.key, action: 'resolve', issue: existing.number });
  }
  return outcomes;
}
