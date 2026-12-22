/**
 * The `plan` job of `deploy-functions-production.yml`: decide whether this run
 * deploys at all, and if so which Cloud Functions codebases, as a job matrix.
 *
 * A module rather than inline shell for the reason `main-red-alert.mjs` gives: the
 * workflow only runs on the `production` branch, so no PR can exercise it, and a
 * unit test (`packages/config-eslint/rules/deploy-functions-production.test.js`)
 * is the only proof available before it merges.
 *
 * The codebase table is NOT duplicated here. `CODEBASES` in
 * `tools/deploy-env/preflight.mjs` already names every codebase and its deploy
 * config, and each config's `prepare-deploy.mjs` predeploy line names its package
 * directory, so a new codebase needs no edit in this file.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODEBASES } from '../../tools/deploy-env/preflight.mjs';

/** The only ref this workflow may deploy from. */
export const PRODUCTION_REF = 'refs/heads/production';

/** The check-run name of one deploy leg. `functions-deploy-alert.mjs` finds legs by it. */
export const jobNameFor = (codebase) => `Deploy functions ${codebase} (production)`;

/**
 * The environment secret holding a codebase's `.env.deploy` content.
 * `mercado-livre` → `FUNCTIONS_ENV_MERCADO_LIVRE`.
 */
export const secretNameFor = (codebase) =>
  `FUNCTIONS_ENV_${codebase.toUpperCase().replace(/-/g, '_')}`;

/** A configuration mistake the operator must fix. Printed as one line, never a stack. */
export class PlanError extends Error {}

/** `"a, b,,a "` → `['a', 'b']`: trimmed, blanks dropped, first occurrence kept. */
export function parseList(csv) {
  const seen = new Set();
  for (const raw of (csv ?? '').split(',')) {
    const name = raw.trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

/**
 * Should this run deploy anything?
 *
 * - A ref other than `production` is an error, not a skip. Only a dispatch can
 *   name another ref, and a deploy of an unreviewed branch is exactly what the
 *   environment's branch policy and the WIF condition also refuse.
 * - A run whose commit is no longer the tip of `production` deploys nothing. It
 *   was superseded (a newer push is queued behind it), or it is a re-run of an
 *   OLD run — which would otherwise roll production back to that older commit.
 * - A push with `DEPLOY_FUNCTIONS_AUTO` not `true` deploys nothing. That variable
 *   is the rollout switch and the emergency off switch. A manual dispatch ignores
 *   it, because a human asked. `deploy-rules-production.yml` reuses this with its
 *   own switch, named by `autoVariable`.
 */
export function decideRun({
  event,
  ref,
  sha,
  tipSha,
  autoDeploy,
  autoVariable = 'DEPLOY_FUNCTIONS_AUTO',
}) {
  if (ref !== PRODUCTION_REF) {
    throw new PlanError(`refusing to deploy from \`${ref}\`: only \`${PRODUCTION_REF}\` deploys`);
  }
  if (!tipSha) {
    throw new PlanError('could not read the tip of `production`, so cannot tell if this run is current');
  }
  if (sha !== tipSha) {
    return {
      deploy: false,
      reason:
        `this run's commit \`${sha.slice(0, 7)}\` is no longer the tip of production ` +
        `(\`${tipSha.slice(0, 7)}\`). A newer run deploys the newer commit; deploying this ` +
        'one would roll production back',
    };
  }
  if (event === 'push' && autoDeploy !== 'true') {
    return {
      deploy: false,
      reason: `automatic deploy is OFF (\`${autoVariable}\` is not \`true\`)`,
    };
  }
  return { deploy: true, reason: `${event} of \`${sha.slice(0, 7)}\`` };
}

/**
 * Which codebases this run deploys: the `only` subset when one is given, else
 * everything in `configured` (the `DEPLOY_CODEBASES` variable).
 *
 * `only` must be a subset of `configured`. A codebase is enabled for CI on
 * purpose, by editing the variable, so a typo or an absent-minded dispatch cannot
 * ship one that is held back (today: `amazon`).
 */
export function selectCodebases({ configured, only }) {
  const enabled = parseList(configured);
  if (enabled.length === 0) {
    throw new PlanError('`DEPLOY_CODEBASES` is empty, so there is nothing to deploy');
  }
  const unknown = enabled.filter((c) => !Object.hasOwn(CODEBASES, c));
  if (unknown.length > 0) {
    throw new PlanError(
      `\`DEPLOY_CODEBASES\` names unknown codebase(s) ${unknown.join(', ')}. ` +
        `Known: ${Object.keys(CODEBASES).join(', ')}`,
    );
  }
  const subset = parseList(only);
  if (subset.length === 0) return enabled;
  const outside = subset.filter((c) => !enabled.includes(c));
  if (outside.length > 0) {
    throw new PlanError(
      `the \`codebases\` input names ${outside.join(', ')}, which \`DEPLOY_CODEBASES\` ` +
        `does not enable (${enabled.join(', ')})`,
    );
  }
  return subset;
}

/**
 * One matrix leg: the codebase, its deploy config, its package directory (where
 * `.env.deploy` goes) and the secret holding that file.
 *
 * The package directory is read off the config's `prepare-deploy.mjs` predeploy
 * line — the same line that copies `<pkgDir>/.env.deploy` into the artifact — so
 * the two cannot disagree.
 */
export function legFor(codebase, readConfig) {
  const config = CODEBASES[codebase]?.deployConfig;
  if (!config) throw new PlanError(`no deploy config for codebase \`${codebase}\``);
  const parsed = JSON.parse(readConfig(config));
  const blocks = Array.isArray(parsed.functions) ? parsed.functions : [parsed.functions];
  const block = blocks.find((b) => b?.codebase === codebase);
  if (!block) {
    throw new PlanError(`${config} declares no functions block for codebase \`${codebase}\``);
  }
  const prepare = (block.predeploy ?? [])
    .map((line) => /^node (\S+)\/scripts\/prepare-deploy\.mjs$/.exec(line.trim()))
    .find(Boolean);
  if (!prepare) {
    throw new PlanError(`${config} has no \`node <pkg>/scripts/prepare-deploy.mjs\` predeploy line`);
  }
  return { codebase, config, pkgDir: prepare[1], secret: secretNameFor(codebase) };
}

/** The whole `plan` job, minus I/O. */
export function plan({ event, ref, sha, tipSha, autoDeploy, configured, only, readConfig }) {
  const run = decideRun({ event, ref, sha, tipSha, autoDeploy });
  if (!run.deploy) return { ...run, codebases: [], legs: [] };
  const codebases = selectCodebases({ configured, only });
  return { ...run, codebases, legs: codebases.map((c) => legFor(c, readConfig)) };
}

/** True when this module was run directly. Same resolved-path check as preflight.mjs. */
function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  /* eslint-disable no-console -- workflow step output; this IS the deliverable */
  const repoRoot = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
  const env = process.env;
  let result;
  try {
    result = plan({
      event: env.GITHUB_EVENT_NAME,
      ref: env.GITHUB_REF,
      sha: env.GITHUB_SHA,
      tipSha: env.PRODUCTION_TIP_SHA,
      autoDeploy: env.DEPLOY_FUNCTIONS_AUTO,
      configured: env.DEPLOY_CODEBASES,
      only: env.INPUT_CODEBASES,
      readConfig: (file) => readFileSync(resolve(repoRoot, file), 'utf8'),
    });
  } catch (err) {
    // Narrow, per CLAUDE.md rule 6: a PlanError is an operator message, anything
    // else is a bug and keeps its stack.
    if (!(err instanceof PlanError)) throw err;
    console.log(`::error title=Functions deploy plan::${err.message}`);
    process.exit(1);
  }

  const outputs = {
    deploy: String(result.deploy),
    codebases: JSON.stringify(result.codebases),
    matrix: JSON.stringify({ include: result.legs }),
  };
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(''),
    );
  }

  const summary = [
    '### Production functions deploy — plan',
    '',
    result.deploy ? `Deploying: ${result.reason}.` : `**Nothing deployed:** ${result.reason}.`,
  ];
  if (result.deploy) {
    summary.push('', '| codebase | config |', '| --- | --- |');
    for (const leg of result.legs) summary.push(`| \`${leg.codebase}\` | \`${leg.config}\` |`);
  }
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  if (!result.deploy) console.log(`::warning title=Functions deploy skipped::${result.reason}`);
  console.log(summary.join('\n'));
  /* eslint-enable no-console */
}
