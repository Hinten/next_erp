/**
 * The `report` job of `deploy-rules-production.yml`: turn a failed production
 * rules/indexes/storage deploy into a GitHub issue somebody sees, and close it on
 * the next successful deploy.
 *
 * Two standing issues at most, `plan` and `deploy`, labelled `rules-deploy-red`.
 * The verdict and the jobs-API re-read are the functions deploy's own
 * (`decide`, `readLegs`, `applyVerdicts` in `functions-deploy-alert.mjs`), with
 * the single leg keyed `deploy`. That one issue covers every target, so only a
 * run that deployed all of them closes it (`decideRules`).
 *
 * ⚠️ The issue holds the commit, the run link and the failing step names, never
 * firebase's output. The repo is public: Actions logs mask registered secrets,
 * but an issue body masks nothing.
 *
 * Tested in `packages/config-eslint/rules/deploy-rules-production.test.js`.
 */

import {
  PLAN_KEY,
  applyVerdicts,
  decide,
  readLegs,
  runInfoFrom,
} from './functions-deploy-alert.mjs';
import { JOB_NAME, TARGETS } from './rules-deploy.mjs';
import { markerFor } from './standing-issue.mjs';

export const RULES_ALERT_LABEL = 'rules-deploy-red';

/** The key of the deploy job's standing issue. The plan's is `PLAN_KEY`. */
export const DEPLOY_KEY = 'deploy';

const ISSUE_LABELS = [
  { name: 'ci', color: '1d76db', description: 'Continuous integration' },
  {
    name: RULES_ALERT_LABEL,
    color: 'b60205',
    description:
      'A production rules/indexes/storage deploy failed — opened and closed by deploy-rules-production.yml',
  },
];

export const titleFor = (key) => `🚨 Production rules deploy failed — ${key}`;

/** Why the deploy job, not concluding `success`, is an alert. */
const DEPLOY_REASONS = {
  failure: 'the deploy failed',
  cancelled: 'the job was cancelled or timed out, so rules and indexes may be half-deployed',
  timed_out: 'the job timed out, so rules and indexes may be half-deployed',
  skipped: 'the job was skipped although the plan said to deploy',
  pending: 'the job had not finished when the report read it',
  missing: 'no deploy job exists in this run',
};

const listOf = (csv) =>
  String(csv ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Whether a run deployed every target. Its success then speaks for all of them;
 * a subset's says nothing about the targets it left out. Unknown or empty counts
 * as a subset, so a doubt keeps the issue open.
 */
export const coversAllTargets = (csv) => {
  const names = new Set(listOf(csv));
  return Object.keys(TARGETS).every((t) => names.has(t));
};

/**
 * The functions verdict, with the reasons worded for this workflow. Pure.
 *
 * ⚠️ The `deploy` issue covers every target, and a manual run can deploy a subset
 * (`targets=storage`). Its success must not close an issue a failed `indexes`
 * deploy opened, so a subset's success turns into `keep`, which leaves the issue
 * open and says why. A subset's failure still alerts, naming what it deployed.
 *
 * @param {string} o.targets  the plan's `targets` output, e.g. `rules,indexes,storage`
 */
export function decideRules({ planResult, deploy, dryRun, legs, targets }) {
  const full = coversAllTargets(targets);
  const named = listOf(targets).map((t) => `\`${t}\``).join(', ') || 'an unknown subset';
  const only = full ? '' : ` (this run deployed only ${named})`;
  return decide({ planResult, deploy, dryRun, codebases: [DEPLOY_KEY], legs }).map((v) => {
    if (v.key !== DEPLOY_KEY) return v;
    if (v.action === 'alert') {
      return { ...v, reason: (DEPLOY_REASONS[legs[DEPLOY_KEY] ?? 'missing'] ?? v.reason) + only };
    }
    return full
      ? v
      : {
          key: DEPLOY_KEY,
          action: 'keep',
          reason: `deployed${only}, so an open issue stays open until a run deploys every target`,
        };
  });
}

/** One failure, as the issue's first paragraph and as each follow-up comment. */
export function detailBody({ key, reason, run, steps = [] }) {
  const lines = [
    key === PLAN_KEY
      ? '❌ The production rules deploy **plan** did not complete, so nothing was deployed.'
      : '❌ The production deploy of the Firestore rules, indexes and Storage rules did not complete.',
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
    '- `Preflight` failed: its message says which database or text-search index blocked the ' +
      'deploy, and how to clear it.',
    '- `Regenerate firestore.rules` or a compile error: fix the schemas or `storage.rules`, then push.',
    '- A transient error that survived 3 attempts: **Re-run failed jobs** on that run, or run ' +
      '“Deploy rules (production)” by hand.',
    '',
    '---',
    '',
    `This is the standing tracker for \`${key}\`. Later failures comment here instead of ` +
      'opening a new issue, and it closes itself on the next successful production rules deploy ' +
      'of every target (a manual run of a subset leaves it open).',
    '',
    markerFor(RULES_ALERT_LABEL, key, run.runNumber, run.runAttempt),
  ].join('\n');
}

/**
 * Entry point, called from the workflow's `report` job through `actions/github-script`.
 *
 * @param {object} o
 * @param {object} o.inputs   `{ planResult, deploy, dryRun, targets }` from `needs.plan`
 * @param {{ runAttempt: number, actor: string }} o.runInfo  values `context` does not carry
 */
export async function run({ github, context, core, inputs, runInfo, sleep }) {
  const info = runInfoFrom(context, runInfo.runAttempt);

  let legs = {};
  let steps = {};
  if (inputs.planResult === 'success' && inputs.deploy === 'true' && inputs.dryRun !== 'true') {
    ({ legs, steps } = await readLegs({
      github,
      owner: info.owner,
      repo: info.repo,
      runId: context.runId,
      codebases: [DEPLOY_KEY],
      nameFor: () => JOB_NAME,
      sleep: sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    }));
  }

  return applyVerdicts({
    github,
    core,
    info,
    verdicts: decideRules({ ...inputs, legs }),
    steps,
    actor: runInfo.actor,
    label: RULES_ALERT_LABEL,
    labels: ISSUE_LABELS,
    titleFor,
    trackerBody,
    detailBody,
    resolvedComment: () =>
      `✅ Rules, indexes and Storage rules deployed to production at ` +
      `\`${info.sha.slice(0, 7)}\` — ${info.url}`,
  });
}
