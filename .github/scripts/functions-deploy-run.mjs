/**
 * One leg of `deploy-functions-production.yml`: refuse a stale re-run, write the
 * codebase's `.env.deploy`, then run `firebase deploy` with up to three attempts.
 *
 *   node .github/scripts/functions-deploy-run.mjs check-rerun
 *   node .github/scripts/functions-deploy-run.mjs write-env
 *   node .github/scripts/functions-deploy-run.mjs deploy
 *
 * A module rather than inline shell for the reason `main-red-alert.mjs` gives:
 * this only runs on the `production` branch, so a unit test
 * (`packages/config-eslint/rules/deploy-functions-production.test.js`) is the only
 * proof available before it merges.
 *
 * ## Why retry, and why it is cheap
 *
 * A Functions deploy fails for reasons that are gone a few minutes later: an
 * Eventarc service agent still propagating (~5 min on 2026-12-13), a Cloud Run
 * 409 on a revision still rolling out, a quota blip. Re-running by hand fixed
 * those every time. And a retry redeploys only what failed: firebase-tools skips a
 * function whose `firebase-functions-hash` label already matches and which is
 * `ACTIVE`, so attempt 2 touches only the functions attempt 1 did not finish
 * (`--only functions:<codebase>` disables that skip, which is why it is used only
 * for the explicit `redeploy_unchanged` dispatch).
 *
 * ## Why some failures are NOT retried
 *
 * Retrying cannot fix a predeploy refusal (preflight or build), and it must not
 * paper over firebase-tools refusing something it will only do with `--force`
 * (deleting a function, a newly-retried trigger, raising min instances, the
 * artifact cleanup policy). Those fail on the first attempt, loudly. This script
 * never passes `--force`.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_ATTEMPTS = 3;

/** Wait before attempt 2, then before attempt 3. Eventarc's propagation took ~5 min. */
export const RETRY_DELAYS_MS = [2 * 60_000, 5 * 60_000];

/**
 * firebase-tools' non-interactive answer to an update it considers unsafe (an
 * event-type change). It DROPS those updates with this warning and exits 0, so
 * without this check a deploy can report success while leaving the old code live.
 */
export const UNSAFE_SKIP = 'Skipping updates for functions that may be unsafe to update';

/**
 * Failures that a retry cannot fix. Checked against the attempt's whole output.
 *
 * - `predeploy error:` — firebase-tools' wording for a failed predeploy hook
 *   (`lifecycleHooks.js`): the preflight refused, or the bundle did not build.
 * - `--force` — every non-interactive refusal in firebase-tools names the flag
 *   that would override it. The unsafe-skip warning names it too.
 * - `Missing required permission on project` / `Missing permissions required for
 *   functions deploy` — firebase-tools' IAM pre-checks (`deploy/functions/checkIam.js`:
 *   setIamPolicy for a new HTTPS function, actAs on the App Engine account). They
 *   test the deployer's permissions before anything changes, so every attempt
 *   gets the same answer. Deliberately NOT a broad 403 / "permission denied"
 *   match: a freshly created service agent (Eventarc, Pub/Sub) answers those for
 *   a few minutes while its grants propagate, and a retry does fix that.
 */
export const NO_RETRY = [
  { re: /predeploy error:/, why: 'a predeploy hook failed (preflight refusal or build error)' },
  { re: /--force\b/, why: 'firebase-tools refused something it only does with --force' },
  {
    re: /Missing (?:required permission on project|permissions required for functions deploy)\b/,
    why: 'the deployer lacks a permission firebase-tools checks before deploying (tools/deploy-env/CI-DEPLOY.md, step 2)',
  },
];

const ANSI = /\x1b\[[0-9;]*m/g; // eslint-disable-line no-control-regex -- stripping colour codes

/** The `firebase` argv for one attempt. Never `--force`. */
export function buildDeployArgs({ config, project, codebase, redeployUnchanged, dryRun }) {
  return [
    'deploy',
    '--only',
    redeployUnchanged ? `functions:${codebase}` : 'functions',
    '--config',
    config,
    '--project',
    project,
    '--non-interactive',
    ...(dryRun ? ['--dry-run'] : []),
  ];
}

/**
 * What one attempt's result means: `ok`, `retry` or `fatal`.
 *
 * Unknown failures are retried. Only a recognised, deterministic failure skips
 * the retry, so a new transient error is handled the way the operator would
 * handle it by hand.
 */
export function classifyAttempt({ exitCode, output, dryRun }) {
  const text = (output ?? '').replace(ANSI, '');
  if (text.includes(UNSAFE_SKIP)) {
    return {
      verdict: 'fatal',
      reason:
        'firebase-tools skipped updates it considers unsafe and exited 0, so the old code ' +
        'is still live for those functions. Deploy them by hand with --force',
    };
  }
  if (exitCode === 0) return { verdict: 'ok', reason: 'deployed' };
  if (dryRun) return { verdict: 'fatal', reason: 'a dry run is not retried' };
  const hit = NO_RETRY.find(({ re }) => re.test(text));
  if (hit) return { verdict: 'fatal', reason: hit.why };
  return { verdict: 'retry', reason: `firebase exited ${exitCode}` };
}

/** Counts read off firebase's output, for the job summary. */
export function summarize(output) {
  const text = (output ?? '').replace(ANSI, '');
  const count = (op) => (text.match(new RegExp(`Successful ${op} operation\\.`, 'g')) ?? []).length;
  return {
    created: count('create'),
    updated: count('update'),
    deleted: count('delete'),
    skippedUnchanged: text.includes('Skipping the deploy of unchanged functions.'),
  };
}

/**
 * Run up to `maxAttempts` attempts, waiting between them.
 *
 * Never interrupts an attempt: killing firebase mid-deploy leaves Functions
 * operations running server-side, for the next attempt to collide with.
 *
 * @param {object} o
 * @param {(attempt: number) => Promise<{exitCode: number, output: string}>} o.attemptOnce
 * @param {(ms: number) => Promise<void>} o.sleep
 * @param {typeof classifyAttempt} [o.classify]  `deploy-rules-production.yml` passes its own
 */
export async function deployWithRetries({
  attemptOnce,
  sleep,
  dryRun = false,
  maxAttempts = MAX_ATTEMPTS,
  delays = RETRY_DELAYS_MS,
  onRetry = () => {},
  classify = classifyAttempt,
}) {
  const outputs = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { exitCode, output } = await attemptOnce(attempt);
    outputs.push(output);
    const { verdict, reason } = classify({ exitCode, output, dryRun });
    if (verdict === 'ok') return { ok: true, attempts: attempt, reason, outputs };
    if (verdict === 'fatal' || attempt === maxAttempts) {
      return { ok: false, attempts: attempt, reason, outputs };
    }
    const wait = delays[Math.min(attempt - 1, delays.length - 1)];
    onRetry({ attempt, reason, wait });
    await sleep(wait);
  }
  // Unreachable while maxAttempts >= 1; the loop always returns.
  return { ok: false, attempts: 0, reason: 'no attempt ran', outputs };
}

/**
 * Problems with a `.env.deploy` secret's content. Empty means it may be written.
 *
 * ⚠️ An EMPTY secret must not deploy. firebase-tools sets a function's env vars
 * from the artifact's `.env` files, so a deploy without one REMOVES every env var
 * the live functions have — for nfe that is `NFE_AMBIENTE` and
 * `NFE_ALLOW_PRODUCAO`. Values are never echoed: the repo is public, so are its
 * Actions logs, and only registered secrets are masked.
 */
export function envFileProblems(content) {
  if (!content || !content.trim()) {
    return ['the secret is empty or missing. Paste the codebase\'s .env.deploy content into it'];
  }
  const problems = [];
  content.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) problems.push(`line ${i + 1} is not KEY=value`);
  });
  return problems;
}

/**
 * Shopee's static egress, made an explicit choice.
 *
 * The build silently turns egress OFF when the three values are blank, and Shopee
 * then masks buyer data. So `SHOPEE_EGRESS` must say which one is meant: `on`
 * requires all three values, `off` requires none (a partial set is never valid).
 */
export function shopeeEgressProblems({ mode, url, network, subnet }) {
  const set = [url, network, subnet].filter((v) => (v ?? '').trim() !== '').length;
  if (mode === 'on') {
    return set === 3
      ? []
      : ['SHOPEE_EGRESS is `on` but SHOPEE_EGRESS_PROXY_URL, SHOPEE_VPC_NETWORK and SHOPEE_VPC_SUBNET are not all set'];
  }
  if (mode === 'off') {
    return set === 0 ? [] : ['SHOPEE_EGRESS is `off` but some SHOPEE_* egress secrets are set'];
  }
  return ['the SHOPEE_EGRESS variable must be `on` or `off`, so the egress choice is explicit'];
}

/**
 * A re-run that would roll production back, or `null`.
 *
 * The plan refuses a commit that is no longer the tip, but "Re-run failed jobs"
 * does not re-run the plan, so a re-run of an OLD run's failed legs would deploy
 * that old commit over a newer one. A FIRST attempt is not checked: a newer push
 * landing while this run deploys is normal, and its own run deploys right after.
 */
export function staleRerunProblem({ runAttempt, sha, tipSha }) {
  if (Number(runAttempt) <= 1) return null;
  if (!tipSha) return 'could not read the tip of production';
  if (sha === tipSha) return null;
  return (
    `this is attempt ${runAttempt} of a run for \`${sha.slice(0, 7)}\`, but production is now at ` +
    `\`${tipSha.slice(0, 7)}\`. Deploying it would roll production back: run the workflow again instead`
  );
}

/** Spawn `firebase` once, streaming its output live and keeping a copy. */
export function spawnFirebase(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('firebase', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => {
      output += d;
      process.stdout.write(d);
    });
    child.stderr.on('data', (d) => {
      output += d;
      process.stderr.write(d);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolvePromise({ exitCode: code ?? (signal ? 1 : 0), output }));
  });
}

function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === resolve(fileURLToPath(import.meta.url));
}

/* eslint-disable no-console -- workflow step output; this IS the deliverable */
function fail(title, lines) {
  for (const line of lines) console.log(`::error title=${title}::${line}`);
  process.exit(1);
}

function writeEnv(env) {
  const problems = envFileProblems(env.FUNCTIONS_ENV);
  if (problems.length > 0) fail(`${env.DEPLOY_SECRET} (${env.DEPLOY_CODEBASE})`, problems);
  const target = resolve(env.DEPLOY_PKG_DIR, '.env.deploy');
  const body = env.FUNCTIONS_ENV.endsWith('\n') ? env.FUNCTIONS_ENV : `${env.FUNCTIONS_ENV}\n`;
  writeFileSync(target, body, { mode: 0o600 });
  console.log(`wrote ${env.DEPLOY_PKG_DIR}/.env.deploy (${body.split('\n').length - 1} lines)`);
}

async function deploy(env) {
  const codebase = env.DEPLOY_CODEBASE;
  const dryRun = env.DRY_RUN === 'true';
  if (codebase === 'shopee') {
    const problems = shopeeEgressProblems({
      mode: env.SHOPEE_EGRESS,
      url: env.SHOPEE_EGRESS_PROXY_URL,
      network: env.SHOPEE_VPC_NETWORK,
      subnet: env.SHOPEE_VPC_SUBNET,
    });
    if (problems.length > 0) fail('Shopee egress', problems);
  }
  if (!env.FIREBASE_PROJECT_ID) fail('Firebase project', ['the FIREBASE_PROJECT_ID secret is empty']);

  const args = buildDeployArgs({
    config: env.DEPLOY_CONFIG,
    project: env.FIREBASE_PROJECT_ID,
    codebase,
    redeployUnchanged: env.REDEPLOY_UNCHANGED === 'true',
    dryRun,
  });
  const result = await deployWithRetries({
    dryRun,
    attemptOnce: (attempt) => {
      console.log(`::group::firebase deploy — ${codebase}, attempt ${attempt}/${MAX_ATTEMPTS}`);
      return spawnFirebase(args).finally(() => console.log('::endgroup::'));
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onRetry: ({ attempt, reason, wait }) =>
      console.log(
        `::warning title=${codebase} deploy attempt ${attempt} failed::${reason}. ` +
          `Retrying in ${wait / 60_000} min.`,
      ),
  });

  const counts = summarize(result.outputs.at(-1));
  const status = result.ok
    ? result.attempts > 1
      ? `✅ deployed on attempt ${result.attempts}/${MAX_ATTEMPTS}`
      : '✅ deployed'
    : `❌ failed after ${result.attempts} attempt(s): ${result.reason}`;
  const summary = [
    `### \`${codebase}\` — ${dryRun ? 'dry run' : 'deploy'}`,
    '',
    `- **result** — ${status}`,
    `- **commit** — \`${(env.GITHUB_SHA ?? '').slice(0, 7)}\``,
    `- **last attempt** — ${counts.created} created, ${counts.updated} updated, ` +
      `${counts.deleted} deleted${counts.skippedUnchanged ? ', unchanged functions skipped' : ''}`,
  ];
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `attempts=${result.attempts}\n`);

  if (!result.ok) fail(`${codebase} deploy failed`, [result.reason]);
  if (result.attempts > 1) {
    console.log(
      `::warning title=${codebase} deployed on attempt ${result.attempts}::` +
        'An earlier attempt failed and the retry passed. Worth a look if it keeps happening.',
    );
  }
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

if (isMain()) {
  const command = process.argv[2];
  if (command === 'check-rerun') checkRerun(process.env);
  else if (command === 'write-env') writeEnv(process.env);
  else if (command === 'deploy') await deploy(process.env);
  else {
    fail('functions-deploy-run', [
      `unknown command \`${command ?? ''}\` (check-rerun | write-env | deploy)`,
    ]);
  }
}
/* eslint-enable no-console */
