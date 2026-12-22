/**
 * The `plan` and `deploy` jobs of `deploy-rules-production.yml`: deploy
 * `firestore.rules` (regenerated first), `firestore.indexes.json` and
 * `storage.rules` to production.
 *
 *   node .github/scripts/rules-deploy.mjs plan
 *   node .github/scripts/rules-deploy.mjs check-rerun
 *   node .github/scripts/rules-deploy.mjs drift
 *   node .github/scripts/rules-deploy.mjs preflight
 *   node .github/scripts/rules-deploy.mjs deploy
 *
 * A module rather than inline shell for the reason `main-red-alert.mjs` gives: the
 * workflow runs only on the `production` branch, so a unit test
 * (`packages/config-eslint/rules/deploy-rules-production.test.js`) is the only
 * proof available before it merges. The run/plan mechanics it shares with the
 * functions deploy are imported from `functions-deploy-plan.mjs` and
 * `functions-deploy-run.mjs`, not copied.
 *
 * ## What firebase-tools does here, read in its 15.38.1 source
 *
 * - A ruleset identical to the live one is not uploaded (`already up to date,
 *   skipping upload`), and both rulesets compile in `prepare`, before anything is
 *   uploaded: a compile error releases nothing.
 * - This script never passes `--force`. Without it a non-interactive deploy leaves
 *   live indexes and field overrides (TTL policies included) that the file no
 *   longer lists IN PLACE, and says so. CI can add an index or a TTL policy, never
 *   delete one.
 * - ⚠️ A missing database is CREATED: `deploy/firestore/prepare.js` answers a 404 on
 *   database `default` by creating it, Standard edition, delete protection off.
 *   `preflight` refuses unless `default` exists and is Enterprise.
 * - ⚠️ A NEW text-search index is created without its language: `createIndex`
 *   sends no `searchIndexOptions`, so the index is built on `textLanguage: und`,
 *   silently, and a language cannot be patched afterwards
 *   (`packages/config-eslint/rules/firestore-text-index.test.js`). `preflight`
 *   refuses to deploy indexes while a text index in the file matches no live
 *   index under firebase-tools' own `indexMatchesSpec` (scope, API scope,
 *   density, multikey and every field config). A matched index is safe: that
 *   comparison ignores `searchIndexOptions`, so the deploy skips it.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PlanError, decideRun, parseList } from './functions-deploy-plan.mjs';
import { deployWithRetries, spawnFirebase, staleRerunProblem } from './functions-deploy-run.mjs';

/** The rollout switch and emergency off switch for push runs. */
export const AUTO_VARIABLE = 'DEPLOY_RULES_AUTO';

/** The PRODUCTION config. Never `firebase.staging.json`, whose ruleset opens `e2e_*`. */
export const DEPLOY_CONFIG = 'firebase.json';

/** Enterprise names its database `default`, not `(default)` (root CLAUDE.md rule 1). */
export const DATABASE_ID = 'default';

/** The deploy job's check-run name. `rules-deploy-alert.mjs` finds it by this. */
export const JOB_NAME = 'Deploy rules (production)';

export const MAX_ATTEMPTS = 3;

/** Rules and index calls are quick; their transient errors clear in minutes. */
export const RETRY_DELAYS_MS = [60_000, 3 * 60_000];

/** The dispatch input's names, in deploy order, and the `--only` target each maps to. */
export const TARGETS = {
  rules: 'firestore:rules',
  indexes: 'firestore:indexes',
  storage: 'storage',
};

const ANSI = /\x1b\[[0-9;]*m/g; // eslint-disable-line no-control-regex -- stripping colour codes

// firebase-tools colours its output whenever `CI` is set, so every match runs on
// stripped text.
const plain = (output) => (output ?? '').replace(ANSI, '');

/**
 * The targets a run deploys: all of them for a blank input, else the named
 * subset in deploy order. An unknown name is an error, never ignored.
 */
export function parseTargets(csv) {
  const names = parseList(csv);
  if (names.length === 0) return Object.keys(TARGETS);
  const unknown = names.filter((n) => !Object.hasOwn(TARGETS, n));
  if (unknown.length > 0) {
    throw new PlanError(
      `the \`targets\` input names unknown target(s) ${unknown.join(', ')}. ` +
        `Known: ${Object.keys(TARGETS).join(', ')}`,
    );
  }
  return Object.keys(TARGETS).filter((t) => names.includes(t));
}

/** `['rules', 'storage']` → `'firestore:rules,storage'`. */
export const onlyFor = (targets) => targets.map((t) => TARGETS[t]).join(',');

/** The whole `plan` job, minus I/O. */
export function plan({ event, ref, sha, tipSha, autoDeploy, targets }) {
  // Validated first, so a typo in a dispatch fails even when nothing would deploy.
  const list = parseTargets(targets);
  const run = decideRun({ event, ref, sha, tipSha, autoDeploy, autoVariable: AUTO_VARIABLE });
  if (!run.deploy) return { ...run, targets: [], only: '' };
  return { ...run, targets: list, only: onlyFor(list) };
}

/** The `firebase` argv for one attempt. Never `--force`. */
export function buildDeployArgs({ only, project, dryRun }) {
  return [
    'deploy',
    '--only',
    only,
    '--config',
    DEPLOY_CONFIG,
    '--project',
    project,
    '--non-interactive',
    ...(dryRun ? ['--dry-run'] : []),
  ];
}

/**
 * Failures a retry cannot fix. Everything else is retried.
 *
 * ⚠️ `--force` is deliberately NOT here, unlike the functions classifier: a
 * rules/indexes deploy names it in a purely informational line (live indexes the
 * file no longer lists are left in place) that also appears on a run that fails
 * for a transient reason.
 */
export const NO_RETRY = [
  { re: /Compilation errors? in /, why: 'a rules file does not compile' },
  {
    re: /HTTP Error: 403\b|PERMISSION_DENIED|missing the following required permissions/,
    why: 'the deployer lacks a permission, and a retry cannot grant it',
  },
];

/** What one attempt's result means: `ok`, `retry` or `fatal`. */
export function classifyRulesAttempt({ exitCode, output, dryRun }) {
  if (exitCode === 0) return { verdict: 'ok', reason: 'deployed' };
  if (dryRun) return { verdict: 'fatal', reason: 'a dry run is not retried' };
  const hit = NO_RETRY.find(({ re }) => re.test(plain(output)));
  if (hit) return { verdict: 'fatal', reason: hit.why };
  return { verdict: 'retry', reason: `firebase exited ${exitCode}` };
}

/** What firebase said it did, read off its output, for the job summary. */
export function summarizeRules(output) {
  const text = plain(output);
  const ruleset = (file) => {
    if (text.includes(`latest version of ${file} already up to date`)) return 'unchanged';
    if (text.includes(`released rules ${file}`)) return 'released';
    if (text.includes(`uploading rules ${file}`)) return 'uploaded, not released';
    return 'not deployed';
  };
  const count = (what) =>
    Number(
      new RegExp(`there are (\\d+) ${what} defined in your project that are not present`).exec(
        text,
      )?.[1] ?? 0,
    );
  return {
    firestoreRules: ruleset('firestore.rules'),
    storageRules: ruleset('storage.rules'),
    indexes: /deployed indexes in firestore\.indexes\.json successfully/.test(text),
    orphanIndexes: count('indexes'),
    orphanFieldOverrides: count('field overrides'),
    orphanTtl: text.includes('there are TTL field overrides for collection'),
  };
}

/**
 * The `{status, result}` object `firebase … --json` writes last on stdout, or
 * `null`. Anything firebase logged before it is skipped.
 */
export function parseCliJson(stdout) {
  const text = stdout ?? '';
  const at = text.lastIndexOf('{\n  "status":');
  if (at === -1) return null;
  try {
    return JSON.parse(text.slice(at));
  } catch (err) {
    // Narrow, per CLAUDE.md rule 6: only a malformed body means "no answer".
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/**
 * Problems with the target database, from `firestore:databases:get default --json`.
 * Empty means the deploy may proceed.
 */
export function databaseProblems(response) {
  if (response?.status !== 'success' || !response.result) {
    return [
      `could not read database \`${DATABASE_ID}\`${response?.error ? ` (${response.error})` : ''}. ` +
        'A real deploy CREATES a missing database (Standard edition, no delete protection), ' +
        'so this refuses instead',
    ];
  }
  const edition = response.result.databaseEdition;
  if (edition !== 'ENTERPRISE') {
    return [
      `database \`${DATABASE_ID}\` is \`${edition ?? 'unknown'}\` edition, not ENTERPRISE, so it ` +
        'is not the database these rules and indexes were written for',
    ];
  }
  return [];
}

const searchPaths = (index) =>
  (index.fields ?? [])
    .filter((f) => f.searchConfig)
    .map((f) => f.fieldPath)
    .sort();
const isTextIndex = (index) => searchPaths(index).length > 0;

/** firebase-tools' `deepEqual` (lib/utils.js): any key order, no coercion. */
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => keysB.includes(key) && deepEqual(a[key], b[key]));
}

/**
 * A file index as firebase-tools deploys it (`upgradeOldSpec` in
 * lib/firestore/api.js): `queryScope` defaults to COLLECTION, and each field keeps
 * one of `order`, `arrayConfig`, `vectorConfig`, `searchConfig`.
 */
function asDeployed(index) {
  return {
    ...index,
    queryScope: index.queryScope || 'COLLECTION',
    fields: (index.fields ?? []).map((field) => {
      const f = { fieldPath: field.fieldPath };
      if (field.order) f.order = field.order;
      else if (field.arrayConfig) f.arrayConfig = field.arrayConfig;
      else if (field.vectorConfig) f.vectorConfig = field.vectorConfig;
      else if (field.searchConfig) f.searchConfig = field.searchConfig;
      else if (field.mode === 'ARRAY_CONTAINS') f.arrayConfig = 'CONTAINS';
      else f.order = field.mode;
      return f;
    }),
  };
}

/**
 * What firebase-tools assumes when one side leaves an attribute out, on an
 * ENTERPRISE database (the only edition `databaseProblems` lets through).
 */
const ENTERPRISE_DEFAULTS = { apiScope: 'ANY_API', density: 'DENSE', multikey: false };

const optionalMatches = (lhs, rhs, fallback) =>
  (lhs === undefined ? fallback : lhs) === (rhs === undefined ? fallback : rhs);

/**
 * firebase-tools' `indexMatchesSpec` on an ENTERPRISE database
 * (lib/firestore/api.js, 15.38.1): whether the deploy counts the live index as
 * the file's `spec` and skips it. Anything else makes it call `createIndex`.
 * `searchIndexOptions` is not compared, which is why a live index is safe.
 *
 * @param {object} live  one entry of `firestore:indexes --json`'s `result.indexes`
 * @param {object} spec  one file index, after `asDeployed`
 */
export function indexMatchesSpec(live, spec) {
  if (live.collectionGroup !== spec.collectionGroup) return false;
  if (live.queryScope !== spec.queryScope) return false;
  for (const [key, fallback] of Object.entries(ENTERPRISE_DEFAULTS)) {
    if (!optionalMatches(live[key], spec[key], fallback)) return false;
  }
  const liveFields = live.fields ?? [];
  const specFields = spec.fields ?? [];
  if (liveFields.length !== specFields.length) return false;
  return liveFields.every((l, i) => {
    const s = specFields[i];
    return (
      l.fieldPath === s.fieldPath &&
      l.order === s.order &&
      l.arrayConfig === s.arrayConfig &&
      deepEqual(l.vectorConfig, s.vectorConfig) &&
      deepEqual(l.searchConfig, s.searchConfig)
    );
  });
}

/**
 * Text-search indexes in the file that no live index matches the way firebase-tools
 * matches them (`indexMatchesSpec`). The deploy would create each one with
 * `textLanguage: und`, silently (see the file header).
 *
 * @param {{indexes?: object[]}} o.file  `firestore.indexes.json`
 * @param {{indexes?: object[]}} o.live  the `result` of `firestore:indexes --json`
 */
export function textIndexProblems({ file, live }) {
  const liveIndexes = live?.indexes ?? [];
  return (file?.indexes ?? [])
    .map(asDeployed)
    .filter(isTextIndex)
    .filter((spec) => !liveIndexes.some((index) => indexMatchesSpec(index, spec)))
    .map((spec) => {
      const paths = searchPaths(spec).join(', ');
      const near = liveIndexes.some(
        (index) =>
          isTextIndex(index) &&
          index.collectionGroup === spec.collectionGroup &&
          searchPaths(index).join(', ') === paths,
      );
      return (
        `the text-search index on \`${spec.collectionGroup}\` (${paths}) matches no live index, ` +
        'so firebase deploy would create it with textLanguage `und`, silently, and a language ' +
        'cannot be changed later. ' +
        (near
          ? 'A live text index on the same field exists but differs (scope, API scope, density, ' +
            'multikey or a field config): make the file match it exactly, then run this workflow again'
          : 'Create it out of band first (see ' +
            'packages/config-eslint/rules/firestore-text-index.test.js and ' +
            'apps/functions/scripts/set-text-index-language.mjs), then run this workflow again')
      );
    });
}

/** How many diff lines the job summary shows before cutting. */
export const DRIFT_SUMMARY_LINES = 400;

/**
 * The `git diff` of `firestore.rules` after `gen:rules`, as a verdict and a job
 * summary. Rules are not secret (the repository is public), so the diff is shown.
 */
export function driftReport(diff) {
  const body = (diff ?? '').replace(/\n+$/, '');
  const lines = body === '' ? [] : body.split('\n');
  if (lines.length === 0) {
    return {
      drifted: false,
      summary: ['- **firestore.rules** — the committed file matches the schemas'],
    };
  }
  const shown = lines.slice(0, DRIFT_SUMMARY_LINES);
  return {
    drifted: true,
    summary: [
      '- **firestore.rules** — ⚠️ the committed file did NOT match the schemas. This run ' +
        'deploys the regenerated file; commit it (`pnpm --filter @delfrance/rules-gen gen:rules`).',
      '',
      '```diff',
      ...shown,
      ...(lines.length > shown.length ? [`… ${lines.length - shown.length} more lines`] : []),
      '```',
    ],
  };
}

/** True when this module was run directly. Same resolved-path check as preflight.mjs. */
function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === resolve(fileURLToPath(import.meta.url));
}

const repoRoot = resolve(fileURLToPath(import.meta.url), '..', '..', '..');

/* eslint-disable no-console -- workflow step output; this IS the deliverable */
function fail(title, lines) {
  for (const line of lines) console.log(`::error title=${title}::${line}`);
  process.exit(1);
}

function writeSummary(env, lines) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

function writeOutputs(env, outputs) {
  if (!env.GITHUB_OUTPUT) return;
  appendFileSync(
    env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
  );
}

function runPlan(env) {
  let result;
  try {
    result = plan({
      event: env.GITHUB_EVENT_NAME,
      ref: env.GITHUB_REF,
      sha: env.GITHUB_SHA,
      tipSha: env.PRODUCTION_TIP_SHA,
      autoDeploy: env.DEPLOY_RULES_AUTO,
      targets: env.INPUT_TARGETS,
    });
  } catch (err) {
    // Narrow, per CLAUDE.md rule 6: a PlanError is an operator message, anything
    // else is a bug and keeps its stack.
    if (!(err instanceof PlanError)) throw err;
    fail('Rules deploy plan', [err.message]);
  }
  writeOutputs(env, {
    deploy: String(result.deploy),
    targets: result.targets.join(','),
    only: result.only,
  });
  const summary = [
    '### Production rules deploy — plan',
    '',
    result.deploy
      ? `Deploying ${result.targets.map((t) => `\`${t}\``).join(', ')}: ${result.reason}.`
      : `**Nothing deployed:** ${result.reason}.`,
  ];
  writeSummary(env, summary);
  if (!result.deploy) console.log(`::warning title=Rules deploy skipped::${result.reason}`);
  console.log(summary.join('\n'));
}

function checkRerun(env) {
  const problem = staleRerunProblem({
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    sha: env.GITHUB_SHA,
    tipSha: env.PRODUCTION_TIP_SHA,
  });
  if (problem) fail('Stale re-run', [problem]);
  console.log('this run deploys the tip of production, or is a first attempt');
}

function drift(env) {
  const git = spawnSync('git', ['diff', '--no-color', '--', 'firestore.rules'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (git.status !== 0) fail('Rules drift check', [`git diff exited ${git.status}`]);
  const report = driftReport(git.stdout);
  writeSummary(env, ['### Production rules deploy — regenerated rules', '', ...report.summary]);
  writeOutputs(env, { drift: String(report.drifted) });
  if (report.drifted) {
    console.log(
      '::warning title=firestore.rules drift::The committed firestore.rules did not match the ' +
        'schemas. This run deploys the regenerated file; regenerate and commit it.',
    );
    console.log(git.stdout);
  } else {
    console.log('firestore.rules matches the schemas');
  }
}

/** Run a read-only `firebase … --json` command and return its parsed answer. */
function firebaseJson(args) {
  const res = spawnSync('firebase', [...args, '--json'], { cwd: repoRoot, encoding: 'utf8' });
  return parseCliJson(res.stdout);
}

function preflight(env) {
  const project = env.FIREBASE_PROJECT_ID;
  if (!project) fail('Firebase project', ['the FIREBASE_PROJECT_ID secret is empty']);
  const targets = parseTargets(env.DEPLOY_TARGETS);
  const problems = [];

  if (targets.includes('rules') || targets.includes('indexes')) {
    const db = firebaseJson(['firestore:databases:get', DATABASE_ID, '--project', project]);
    problems.push(...databaseProblems(db));
  }
  if (targets.includes('indexes')) {
    const live = firebaseJson(['firestore:indexes', '--database', DATABASE_ID, '--project', project]);
    if (live?.status !== 'success') {
      problems.push(
        `could not list the live indexes${live?.error ? ` (${live.error})` : ''}, so a new ` +
          'text-search index cannot be ruled out',
      );
    } else {
      const file = JSON.parse(readFileSync(resolve(repoRoot, 'firestore.indexes.json'), 'utf8'));
      problems.push(...textIndexProblems({ file, live: live.result }));
    }
  }

  if (problems.length > 0) fail('Rules deploy preflight', problems);
  console.log(`preflight passed for ${targets.join(', ')}`);
}

async function deploy(env) {
  const dryRun = env.DRY_RUN === 'true';
  const project = env.FIREBASE_PROJECT_ID;
  if (!project) fail('Firebase project', ['the FIREBASE_PROJECT_ID secret is empty']);
  // Re-derived from the plan's target list rather than trusted as a raw string.
  const targets = parseTargets(env.DEPLOY_TARGETS);
  const args = buildDeployArgs({ only: onlyFor(targets), project, dryRun });

  const result = await deployWithRetries({
    dryRun,
    classify: classifyRulesAttempt,
    delays: RETRY_DELAYS_MS,
    maxAttempts: MAX_ATTEMPTS,
    attemptOnce: (attempt) => {
      console.log(`::group::firebase deploy — rules, attempt ${attempt}/${MAX_ATTEMPTS}`);
      return spawnFirebase(args).finally(() => console.log('::endgroup::'));
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onRetry: ({ attempt, reason, wait }) =>
      console.log(
        `::warning title=Rules deploy attempt ${attempt} failed::${reason}. ` +
          `Retrying in ${wait / 60_000} min.`,
      ),
  });

  const said = summarizeRules(result.outputs.at(-1));
  const status = result.ok
    ? result.attempts > 1
      ? `✅ deployed on attempt ${result.attempts}/${MAX_ATTEMPTS}`
      : '✅ deployed'
    : `❌ failed after ${result.attempts} attempt(s): ${result.reason}`;
  const summary = [
    `### Production rules deploy — ${dryRun ? 'dry run' : 'deploy'}`,
    '',
    `- **result** — ${status}`,
    `- **commit** — \`${(env.GITHUB_SHA ?? '').slice(0, 7)}\``,
    `- **targets** — ${targets.map((t) => `\`${t}\``).join(', ')}`,
    `- **regenerated firestore.rules differed from the commit** — ${env.RULES_DRIFT === 'true' ? 'yes ⚠️' : 'no'}`,
  ];
  if (!dryRun) {
    summary.push(
      `- **firestore.rules** — ${said.firestoreRules}`,
      `- **storage.rules** — ${said.storageRules}`,
      `- **indexes** — ${said.indexes ? 'deployed' : 'not deployed'}`,
    );
  }
  const orphans = [];
  if (said.orphanIndexes > 0) orphans.push(`${said.orphanIndexes} live index(es)`);
  if (said.orphanFieldOverrides > 0) {
    orphans.push(`${said.orphanFieldOverrides} live field override(s)`);
  }
  if (said.orphanTtl) orphans.push('live TTL policies');
  if (orphans.length > 0) {
    const line =
      `${orphans.join(', ')} are not in firestore.indexes.json. CI never deletes them (no ` +
      '`--force`). Review them, and delete by hand only what is really unused — a TTL policy ' +
      'goes `"ttl": false` first (root CLAUDE.md)';
    summary.push(`- **left in place** — ${line}`);
    console.log(`::warning title=Live indexes not in the file::${line}`);
  }
  writeSummary(env, summary);

  if (!result.ok) fail('Rules deploy failed', [result.reason]);
  if (result.attempts > 1) {
    console.log(
      `::warning title=Rules deployed on attempt ${result.attempts}::` +
        'An earlier attempt failed and the retry passed. Worth a look if it keeps happening.',
    );
  }
}

if (isMain()) {
  const command = process.argv[2];
  if (command === 'plan') runPlan(process.env);
  else if (command === 'check-rerun') checkRerun(process.env);
  else if (command === 'drift') drift(process.env);
  else if (command === 'preflight') preflight(process.env);
  else if (command === 'deploy') await deploy(process.env);
  else {
    fail('rules-deploy', [
      `unknown command \`${command ?? ''}\` (plan | check-rerun | drift | preflight | deploy)`,
    ]);
  }
}
/* eslint-enable no-console */
