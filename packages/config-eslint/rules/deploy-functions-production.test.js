import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DEPLOY_ALERT_LABEL,
  PLAN_KEY,
  POLL_ATTEMPTS,
  decide,
  run as runAlert,
  titleFor,
} from '../../../.github/scripts/functions-deploy-alert.mjs';
import {
  PlanError,
  decideRun,
  jobNameFor,
  legFor,
  parseList,
  plan,
  secretNameFor,
  selectCodebases,
} from '../../../.github/scripts/functions-deploy-plan.mjs';
import {
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  UNSAFE_SKIP,
  buildDeployArgs,
  classifyAttempt,
  deployWithRetries,
  envFileProblems,
  shopeeEgressProblems,
  staleRerunProblem,
  summarize,
} from '../../../.github/scripts/functions-deploy-run.mjs';
import { markerFor } from '../../../.github/scripts/standing-issue.mjs';
import { CODEBASES } from '../../../tools/deploy-env/preflight.mjs';
import { REPO_ROOT } from './lib/repo-scan.js';
import { checkName, jobBlocks, stripComments, topBlock } from './lib/workflow-scan.js';

/**
 * The production Cloud Functions deploy: `deploy-functions-production.yml` and
 * the three scripts it runs.
 *
 * ⚠️ WHY THIS IS THE ONLY PROOF. The workflow runs on `push` to `production` and
 * on `workflow_dispatch` there — never on a PR. So nothing a PR's CI does
 * exercises it, and the first real run is a production deploy. Every decision it
 * makes therefore lives in an importable module, tested here, and the workflow
 * itself is line-scanned for the properties whose loss would fail SILENTLY:
 *
 *   - two deploys at once, or a backlog that deploys every queued commit in turn
 *     (the concurrency block);
 *   - a deploy that deletes production functions (`--force`);
 *   - a deploy that reports success while leaving the old code live (the
 *     unsafe-update skip, an empty `.env.deploy`);
 *   - a failure nobody hears about (the report job);
 *   - credentials reachable from somewhere they should not be.
 */

const WORKFLOW = '.github/workflows/deploy-functions-production.yml';
const DOC = 'tools/deploy-env/CI-DEPLOY.md';

/** LF-normalised, for the same reason as every other workflow guard here. */
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

const workflow = read(WORKFLOW);
const jobs = jobBlocks(workflow);
const uncommented = stripComments(workflow);

// ---------------------------------------------------------------------------
// The plan: whether to deploy, and what
// ---------------------------------------------------------------------------

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const prod = { ref: 'refs/heads/production', sha: TIP, tipSha: TIP };

describe('functions deploy plan: whether this run deploys', () => {
  it('deploys a push only when the automatic switch is on', () => {
    expect(decideRun({ ...prod, event: 'push', autoDeploy: 'true' }).deploy).toBe(true);
    for (const autoDeploy of [undefined, '', 'false', 'TRUE', 'yes']) {
      expect(decideRun({ ...prod, event: 'push', autoDeploy }).deploy).toBe(false);
    }
  });

  it('lets a manual dispatch through with the switch off', () => {
    expect(decideRun({ ...prod, event: 'workflow_dispatch', autoDeploy: '' }).deploy).toBe(true);
  });

  it('deploys nothing from a run whose commit is no longer the tip', () => {
    // A re-run of an OLD run would otherwise roll production back.
    const verdict = decideRun({
      ...prod,
      sha: OLD,
      event: 'workflow_dispatch',
      autoDeploy: 'true',
    });
    expect(verdict.deploy).toBe(false);
    expect(verdict.reason).toContain('roll production back');
  });

  it('refuses any ref but production, and a run that cannot read the tip', () => {
    expect(() =>
      decideRun({
        ...prod,
        ref: 'refs/heads/main',
        event: 'workflow_dispatch',
        autoDeploy: 'true',
      }),
    ).toThrow(PlanError);
    expect(() => decideRun({ ...prod, tipSha: '', event: 'push', autoDeploy: 'true' })).toThrow(
      PlanError,
    );
  });

  it('does not validate the codebase list when it deploys nothing', () => {
    // Rollout step 1: the workflow reaches production before any variable is set,
    // and that push must say "OFF", not fail and open an issue.
    const result = plan({ ...prod, event: 'push', autoDeploy: undefined, configured: undefined });
    expect(result).toMatchObject({ deploy: false, codebases: [], legs: [] });
  });
});

describe('functions deploy plan: which codebases', () => {
  it('parses a comma list: trimmed, blanks dropped, first occurrence kept', () => {
    expect(parseList(' nfe, storage,,nfe ,')).toEqual(['nfe', 'storage']);
    expect(parseList(undefined)).toEqual([]);
  });

  it('deploys every enabled codebase, or a subset of them', () => {
    expect(selectCodebases({ configured: 'storage,nfe', only: '' })).toEqual(['storage', 'nfe']);
    expect(selectCodebases({ configured: 'storage,nfe', only: 'nfe' })).toEqual(['nfe']);
  });

  it('refuses an empty list, an unknown name, and a codebase the variable does not enable', () => {
    expect(() => selectCodebases({ configured: ' , ', only: '' })).toThrow(PlanError);
    expect(() => selectCodebases({ configured: 'storage,nfee', only: '' })).toThrow(/nfee/);
    // Amazon is held back today; a dispatch must not ship it by accident.
    expect(() => selectCodebases({ configured: 'storage', only: 'amazon' })).toThrow(/amazon/);
  });

  it.each(Object.keys(CODEBASES))('resolves a real leg for codebase %s', (codebase) => {
    const leg = legFor(codebase, (file) => read(file));
    expect(existsSync(resolve(REPO_ROOT, leg.config))).toBe(true);
    // The directory `.env.deploy` is written to is the one prepare-deploy copies from.
    expect(existsSync(resolve(REPO_ROOT, leg.pkgDir, 'scripts', 'prepare-deploy.mjs'))).toBe(true);
    expect(leg.secret).toMatch(/^FUNCTIONS_ENV_[A-Z_]+$/);
  });

  it('names secrets after the codebase', () => {
    expect(secretNameFor('mercado-livre')).toBe('FUNCTIONS_ENV_MERCADO_LIVRE');
    expect(secretNameFor('storage')).toBe('FUNCTIONS_ENV_STORAGE');
  });

  it('refuses a config whose prepare-deploy line it cannot read', () => {
    const broken = JSON.stringify({ functions: [{ codebase: 'nfe', predeploy: ['node x.mjs'] }] });
    expect(() => legFor('nfe', () => broken)).toThrow(PlanError);
  });
});

// ---------------------------------------------------------------------------
// One leg: the env file, the deploy, and the retries
// ---------------------------------------------------------------------------

describe('functions deploy run: the firebase command', () => {
  const base = { config: 'firebase.nfe.deploy.json', project: 'p', codebase: 'nfe' };

  it('never passes --force', () => {
    for (const redeployUnchanged of [false, true]) {
      for (const dryRun of [false, true]) {
        expect(buildDeployArgs({ ...base, redeployUnchanged, dryRun })).not.toContain('--force');
      }
    }
  });

  it('targets the whole config so unchanged functions are skipped, unless asked not to', () => {
    // `--only functions:<codebase>` marks every function targeted, which turns
    // firebase-tools' unchanged-function skip OFF.
    const args = buildDeployArgs({ ...base, redeployUnchanged: false, dryRun: false });
    expect(args.slice(0, 3)).toEqual(['deploy', '--only', 'functions']);
    expect(args).toContain('--non-interactive');
    expect(buildDeployArgs({ ...base, redeployUnchanged: true, dryRun: false })[2]).toBe(
      'functions:nfe',
    );
    expect(buildDeployArgs({ ...base, redeployUnchanged: false, dryRun: true })).toContain(
      '--dry-run',
    );
  });
});

describe('functions deploy run: which failures are retried', () => {
  it('treats exit 0 as deployed — unless firebase skipped an unsafe update', () => {
    expect(classifyAttempt({ exitCode: 0, output: 'Deploy complete!' }).verdict).toBe('ok');
    // firebase-tools drops these updates in non-interactive mode and STILL exits 0.
    const output = `⚠ functions: ${UNSAFE_SKIP}. To update these functions anyway, ... --force option.`;
    expect(classifyAttempt({ exitCode: 0, output }).verdict).toBe('fatal');
  });

  it.each([
    [
      'a predeploy refusal',
      'Error: functions predeploy error: Command terminated with non-zero exit code 1',
    ],
    [
      'a deletion firebase will only do with --force',
      'Error: Aborting because deletion cannot proceed in non-interactive mode. Pass the --force option',
    ],
    [
      'the cleanup policy',
      'Functions successfully deployed but could not set up cleanup policy. Pass the --force option to automatically set up a cleanup policy.',
    ],
    [
      'colour codes around the text',
      '\x1b[1m\x1b[31mError:\x1b[39m\x1b[22m functions predeploy error: Command terminated',
    ],
    [
      // The first automatic production deploy spent ~8 minutes retrying this.
      'the IAM pre-check for a new HTTPS function',
      'Error: Missing required permission on project \x1b[1mp\x1b[22m to deploy new HTTPS functions. The permission \x1b[1mcloudfunctions.functions.setIamPolicy\x1b[22m is required to deploy the following functions:\n- erpMcp',
    ],
    [
      'the act-as pre-check on the App Engine account',
      'Error: Missing permissions required for functions deploy. You must have permission iam.serviceAccounts.ActAs on service account p@appspot.gserviceaccount.com.',
    ],
  ])('does not retry %s', (_, output) => {
    expect(classifyAttempt({ exitCode: 1, output }).verdict).toBe('fatal');
  });

  it.each([
    [
      'an Eventarc service agent still propagating',
      'Permission denied while using the Eventarc Service Agent.',
    ],
    ['a Cloud Run conflict', 'HTTP Error: 409, unable to queue the operation'],
    ['an unknown error', 'Error: something new'],
  ])('retries %s', (_, output) => {
    expect(classifyAttempt({ exitCode: 2, output }).verdict).toBe('retry');
  });

  it('does not retry a dry run', () => {
    expect(classifyAttempt({ exitCode: 1, output: 'HTTP Error: 503', dryRun: true }).verdict).toBe(
      'fatal',
    );
  });
});

describe('functions deploy run: the retry loop', () => {
  const scripted = (results) => {
    const calls = [];
    const slept = [];
    return {
      calls,
      slept,
      attemptOnce: async (attempt) => {
        calls.push(attempt);
        return results[attempt - 1];
      },
      sleep: async (ms) => {
        slept.push(ms);
      },
    };
  };
  const flaky = { exitCode: 2, output: 'HTTP Error: 409' };
  const passed = { exitCode: 0, output: 'Deploy complete!' };

  it('is bounded at three attempts, waiting 2 then 5 minutes', () => {
    // Bounded, so a broken deploy cannot hold the queue (and every push behind it)
    // for hours; the job's 120-minute timeout is sized for exactly this.
    expect(MAX_ATTEMPTS).toBeLessThanOrEqual(3);
    expect(RETRY_DELAYS_MS).toEqual([2 * 60_000, 5 * 60_000]);
  });

  it('passes on the third attempt after two transient failures', async () => {
    const s = scripted([flaky, flaky, passed]);
    const result = await deployWithRetries(s);
    expect(result).toMatchObject({ ok: true, attempts: 3 });
    expect(s.slept).toEqual(RETRY_DELAYS_MS);
  });

  it('stops after three transient failures', async () => {
    const s = scripted([flaky, flaky, flaky, passed]);
    const result = await deployWithRetries(s);
    expect(result).toMatchObject({ ok: false, attempts: 3 });
    expect(s.calls).toEqual([1, 2, 3]);
  });

  it('stops at once on a failure a retry cannot fix', async () => {
    const s = scripted([{ exitCode: 1, output: 'functions predeploy error: Command terminated' }]);
    const result = await deployWithRetries(s);
    expect(result).toMatchObject({ ok: false, attempts: 1 });
    expect(s.slept).toEqual([]);
  });

  it('runs a dry run once', async () => {
    const s = scripted([flaky, passed]);
    expect(await deployWithRetries({ ...s, dryRun: true })).toMatchObject({
      ok: false,
      attempts: 1,
    });
  });

  it('reads the counts off firebase output', () => {
    const output = [
      'i  functions: Skipping the deploy of unchanged functions.',
      '\x1b[1m\x1b[32mfunctions[a(us-central1)]\x1b[39m\x1b[22m Successful update operation.',
      'functions[b(us-central1)] Successful update operation.',
      'functions[c(us-central1)] Successful create operation.',
    ].join('\n');
    expect(summarize(output)).toEqual({
      created: 1,
      updated: 2,
      deleted: 0,
      skippedUnchanged: true,
    });
  });
});

describe('functions deploy run: the inputs it refuses', () => {
  it('refuses a re-run that would roll production back, and nothing else', () => {
    // "Re-run failed jobs" does not re-run the plan, so the plan's tip check does
    // not cover it.
    expect(staleRerunProblem({ runAttempt: '2', sha: OLD, tipSha: TIP })).toContain(
      'roll production back',
    );
    expect(staleRerunProblem({ runAttempt: '2', sha: TIP, tipSha: TIP })).toBeNull();
    expect(staleRerunProblem({ runAttempt: '2', sha: TIP, tipSha: '' })).not.toBeNull();
    // A newer push landing during a FIRST attempt is normal: its own run follows.
    expect(staleRerunProblem({ runAttempt: '1', sha: OLD, tipSha: TIP })).toBeNull();
  });

  it('refuses an empty .env.deploy secret', () => {
    // A deploy without the file REMOVES every env var the live functions have.
    expect(envFileProblems('')).not.toEqual([]);
    expect(envFileProblems('  \n ')).not.toEqual([]);
    expect(envFileProblems(undefined)).not.toEqual([]);
  });

  it('accepts KEY=value lines and comments, and never echoes a value', () => {
    expect(envFileProblems('# nfe\nNFE_AMBIENTE=producao\r\n\nNFE_UF=SP\n')).toEqual([]);
    const problems = envFileProblems('NFE_AMBIENTE=producao\nsuper-secret-value\n');
    expect(problems).toEqual(['line 2 is not KEY=value']);
    expect(problems.join(' ')).not.toContain('super-secret-value');
  });

  it('makes Shopee egress an explicit on or off', () => {
    const all = { url: 'http://10.0.0.2:3128', network: 'n', subnet: 's' };
    expect(shopeeEgressProblems({ mode: 'on', ...all })).toEqual([]);
    expect(shopeeEgressProblems({ mode: 'on', ...all, subnet: '' })).not.toEqual([]);
    expect(shopeeEgressProblems({ mode: 'off' })).toEqual([]);
    expect(shopeeEgressProblems({ mode: 'off', ...all })).not.toEqual([]);
    expect(shopeeEgressProblems({ mode: '', ...all })).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The report: who hears about a failure
// ---------------------------------------------------------------------------

describe('functions deploy alert: the verdict', () => {
  const real = { planResult: 'success', deploy: 'true', dryRun: 'false' };

  it('alerts on every leg that did not conclude success, and resolves the rest', () => {
    const verdicts = decide({
      ...real,
      codebases: ['storage', 'nfe', 'shopee', 'whatsapp', 'mercado-pago'],
      legs: {
        storage: 'success',
        nfe: 'failure',
        // A timeout or a manual cancel mid-deploy can leave a codebase half-deployed.
        shopee: 'cancelled',
        whatsapp: 'pending',
      },
    });
    expect(verdicts.map((v) => `${v.key}:${v.action}`)).toEqual([
      `${PLAN_KEY}:resolve`,
      'storage:resolve',
      'nfe:alert',
      'shopee:alert',
      'whatsapp:alert',
      'mercado-pago:alert',
    ]);
  });

  it('alerts only about the plan when the plan did not finish', () => {
    for (const planResult of ['failure', 'cancelled']) {
      expect(decide({ ...real, planResult, codebases: [], legs: {} })).toEqual([
        expect.objectContaining({ key: PLAN_KEY, action: 'alert' }),
      ]);
    }
  });

  it('says nothing about a run that deployed nothing, or a dry run', () => {
    expect(decide({ ...real, deploy: 'false', codebases: [], legs: {} })).toEqual([]);
    expect(
      decide({ ...real, dryRun: 'true', codebases: ['nfe'], legs: { nfe: 'failure' } }),
    ).toEqual([]);
  });

  it('touches only the codebases this run deployed', () => {
    // A `codebases=storage` dispatch must never close nfe's issue.
    const keys = decide({ ...real, codebases: ['storage'], legs: { storage: 'success' } }).map(
      (v) => v.key,
    );
    expect(keys).toEqual([PLAN_KEY, 'storage']);
  });
});

const CONTEXT = {
  repo: { owner: 'Hinten', repo: 'next_erp' },
  sha: 'c0ffee0000000000000000000000000000000000',
  eventName: 'push',
  serverUrl: 'https://github.com',
  runId: 555,
  runNumber: 40,
};

const silentCore = () => {
  const said = [];
  const log = (level) => (msg) => said.push(`${level}: ${msg}`);
  return { said, info: log('info'), notice: log('notice'), warning: log('warning') };
};

const leg = (codebase, conclusion, steps = []) => ({
  name: jobNameFor(codebase),
  conclusion,
  steps,
});

/** A recording Octokit stand-in: every call is captured, so a test can assert what was NOT called. */
function fakeGithub({ jobReads = [[]], issues = [], assignStatus = 200 }) {
  const calls = [];
  let read = 0;
  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    return result;
  };
  return {
    calls,
    names: () => calls.map((c) => c.name),
    argsOf: (name) => calls.filter((c) => c.name === name).map((c) => c.args),
    rest: {
      actions: {
        listJobsForWorkflowRun: async (args) => {
          calls.push({ name: 'listJobsForWorkflowRun', args });
          const jobsNow = jobReads[Math.min(read, jobReads.length - 1)];
          read += 1;
          return { data: { jobs: jobsNow } };
        },
      },
      issues: {
        listForRepo: record('listForRepo', { data: issues }),
        getLabel: record('getLabel', { data: {} }),
        createLabel: record('createLabel', { data: {} }),
        create: record('create', { data: { number: 901 } }),
        createComment: record('createComment', { data: { id: 1 } }),
        update: record('update', { data: {} }),
        addAssignees: async (args) => {
          calls.push({ name: 'addAssignees', args });
          if (assignStatus !== 200) {
            const err = new Error('cannot assign');
            err.status = assignStatus;
            throw err;
          }
          return { data: {} };
        },
      },
    },
  };
}

const REAL_RUN = { planResult: 'success', deploy: 'true', dryRun: 'false' };

async function report(github, { inputs = {}, runAttempt = 1, core = silentCore() } = {}) {
  const slept = [];
  const outcomes = await runAlert({
    github,
    context: CONTEXT,
    core,
    inputs: { ...REAL_RUN, codebases: JSON.stringify(['storage', 'nfe']), ...inputs },
    runInfo: { runAttempt, actor: 'Hinten' },
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { outcomes, slept, core };
}

describe('functions deploy alert: what it does about it', () => {
  it('opens one labelled, assigned issue per failed codebase, naming the step and the run', async () => {
    const github = fakeGithub({
      jobReads: [
        [
          leg('storage', 'success'),
          leg('nfe', 'failure', [
            { name: 'Install', conclusion: 'success' },
            { name: 'Deploy', conclusion: 'failure' },
          ]),
        ],
      ],
    });
    const { outcomes } = await report(github);

    expect(outcomes).toEqual(
      expect.arrayContaining([{ key: 'nfe', action: 'alert', issue: 901, created: true }]),
    );
    const [created] = github.argsOf('create');
    expect(created.title).toBe(titleFor('nfe'));
    expect(created.labels).toEqual(['ci', DEPLOY_ALERT_LABEL]);
    expect(created.body).toContain('`Deploy`');
    expect(created.body).toContain('c0ffee0');
    expect(created.body).toContain('https://github.com/Hinten/next_erp/actions/runs/555');
    expect(created.body).toContain(markerFor(DEPLOY_ALERT_LABEL, 'nfe', 40, 1));
    expect(github.argsOf('addAssignees')).toEqual([
      expect.objectContaining({ issue_number: 901, assignees: ['Hinten'] }),
    ]);
    // One list for every standing issue, not one per codebase.
    expect(github.names().filter((n) => n === 'listForRepo')).toHaveLength(1);
  });

  it('comments on the open issue instead of opening a second one', async () => {
    const open = {
      number: 12,
      title: titleFor('nfe'),
      body: markerFor(DEPLOY_ALERT_LABEL, 'nfe', 39, 1),
    };
    const github = fakeGithub({
      jobReads: [[leg('storage', 'success'), leg('nfe', 'failure')]],
      issues: [open],
    });
    await report(github);
    expect(github.names()).not.toContain('create');
    expect(github.argsOf('createComment')[0]).toMatchObject({ issue_number: 12 });
    expect(github.argsOf('update')[0].body).toContain(markerFor(DEPLOY_ALERT_LABEL, 'nfe', 40, 1));
  });

  it('closes the issue on a newer successful deploy, including a re-run of the failed run', async () => {
    const open = {
      number: 12,
      title: titleFor('nfe'),
      body: markerFor(DEPLOY_ALERT_LABEL, 'nfe', 40, 1),
    };
    const github = fakeGithub({
      jobReads: [[leg('storage', 'success'), leg('nfe', 'success')]],
      issues: [open],
    });
    // "Re-run failed jobs" keeps run #40 and bumps the attempt.
    await report(github, { runAttempt: 2 });
    expect(github.argsOf('update')).toEqual([
      expect.objectContaining({ issue_number: 12, state: 'closed' }),
    ]);
  });

  it('never closes on a run older than the recorded failure', async () => {
    const open = {
      number: 12,
      title: titleFor('nfe'),
      body: markerFor(DEPLOY_ALERT_LABEL, 'nfe', 41, 1),
    };
    const github = fakeGithub({
      jobReads: [[leg('storage', 'success'), leg('nfe', 'success')]],
      issues: [open],
    });
    await report(github);
    expect(github.names()).not.toContain('update');
    expect(github.names()).not.toContain('createComment');
  });

  it('alerts on a leg cancelled or timed out mid-deploy, read straight off the jobs API', async () => {
    // A timeout or a manual cancel concludes `cancelled`, and may leave the
    // codebase half-deployed. Unlike a superseded QUEUED run (which never starts a
    // job, so this report never runs), this is not noise.
    for (const conclusion of ['cancelled', 'timed_out', 'skipped']) {
      const github = fakeGithub({
        jobReads: [[leg('storage', 'success'), leg('nfe', conclusion)]],
      });
      const { slept } = await report(github);
      expect(slept, `${conclusion} is final, not re-read`).toEqual([]);
      expect(github.argsOf('create').map((c) => c.title)).toEqual([titleFor('nfe')]);
    }
  });

  it('re-reads a leg the jobs API still shows unfinished, then trusts the settled answer', async () => {
    const github = fakeGithub({
      jobReads: [
        [leg('storage', 'success'), leg('nfe', null)],
        [leg('storage', 'success'), leg('nfe', 'success')],
      ],
    });
    const { outcomes, slept } = await report(github);
    expect(slept).toHaveLength(1);
    expect(github.names()).not.toContain('create');
    expect(outcomes.find((o) => o.key === 'nfe')).toMatchObject({ action: 'skip' });
  });

  it('alerts on a leg that never settles, after a bounded number of reads', async () => {
    const github = fakeGithub({ jobReads: [[leg('storage', 'success'), leg('nfe', null)]] });
    const { slept } = await report(github);
    expect(slept).toHaveLength(POLL_ATTEMPTS - 1);
    expect(github.argsOf('create')[0].title).toBe(titleFor('nfe'));
  });

  it('reads no jobs and writes nothing for a dry run or a run that deployed nothing', async () => {
    for (const inputs of [{ dryRun: 'true' }, { deploy: 'false', codebases: '[]' }]) {
      const github = fakeGithub({ jobReads: [[leg('nfe', 'failure')]] });
      expect((await report(github, { inputs })).outcomes).toEqual([]);
      expect(github.names()).toEqual([]);
    }
  });

  it('opens the plan issue when the plan failed, without reading any leg', async () => {
    const github = fakeGithub({});
    await report(github, { inputs: { planResult: 'failure', deploy: '', codebases: '' } });
    expect(github.names()).not.toContain('listJobsForWorkflowRun');
    expect(github.argsOf('create')[0].title).toBe(titleFor(PLAN_KEY));
  });

  it('keeps the alert when GitHub will not assign the actor, and rethrows anything else', async () => {
    const failing = () => [[leg('storage', 'success'), leg('nfe', 'failure')]];
    const core = silentCore();
    await report(fakeGithub({ jobReads: failing(), assignStatus: 422 }), { core });
    expect(core.said.some((s) => s.startsWith('notice:'))).toBe(true);
    await expect(report(fakeGithub({ jobReads: failing(), assignStatus: 500 }))).rejects.toThrow(
      'cannot assign',
    );
  });
});

// ---------------------------------------------------------------------------
// The workflow file itself
// ---------------------------------------------------------------------------

describe('deploy-functions-production.yml', () => {
  it('parses into exactly the plan, deploy and report jobs', () => {
    // Anti-vacuity: every assertion below reads these bodies.
    expect(Object.keys(jobs)).toEqual(['plan', 'deploy', 'report']);
  });

  it('runs on a push to production and a manual dispatch, never on a PR', () => {
    const on = topBlock(workflow, 'on').body.join('\n');
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[production\]$/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:$/m);
    const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
    expect(triggers).toEqual(['push', 'workflow_dispatch']);
  });

  it('runs one deploy at a time and collapses the queue', () => {
    // `cancel-in-progress: true` would kill a deploy midway; a per-ref or per-run
    // group would let two deploys run at once.
    const block = topBlock(workflow, 'concurrency').body.join('\n');
    expect(block).toMatch(/^ {2}group: deploy-functions-production$/m);
    expect(block).toMatch(/^ {2}cancel-in-progress: false$/m);
  });

  it('grants nothing by default, the OIDC token to deploy only, and issues to report only', () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    expect(jobs.deploy).toMatch(/^ {6}id-token: write$/m);
    expect(jobs.report).toMatch(/^ {6}issues: write$/m);
    for (const id of ['plan', 'report']) expect(jobs[id]).not.toMatch(/id-token/);
    for (const id of ['plan', 'deploy']) expect(jobs[id]).not.toMatch(/issues: write/);
  });

  it('keeps the deploy secrets in the environment, and the report out of it', () => {
    for (const id of ['plan', 'deploy']) {
      expect(jobs[id]).toMatch(/^ {4}environment: functions-production$/m);
    }
    expect(jobs.report).not.toMatch(/environment:/);
    expect(jobs.report).toMatch(/^ {4}if: \$\{\{ always\(\) \}\}$/m);
    expect(jobs.report).toMatch(/^ {4}needs: \[plan, deploy\]$/m);
  });

  it('never deploys after a failed plan', () => {
    // A job-level `if:` replaces the implicit success() (root CLAUDE.md rule 3).
    expect(jobs.deploy).toMatch(
      /^ {4}if: \$\{\{ success\(\) && needs\.plan\.outputs\.deploy == 'true' \}\}$/m,
    );
  });

  it('never passes --force', () => {
    expect(uncommented).not.toMatch(/--force/);
  });

  it('checks for a stale re-run, writes the env file, then authenticates, then deploys', () => {
    const body = stripComments(jobs.deploy);
    const at = (s) => body.indexOf(s);
    expect(at('functions-deploy-run.mjs check-rerun')).toBeGreaterThan(-1);
    expect(at('pnpm install')).toBeGreaterThan(at('functions-deploy-run.mjs check-rerun'));
    expect(at('npm ci --ignore-scripts')).toBeGreaterThan(at('pnpm install'));
    expect(at('functions-deploy-run.mjs write-env')).toBeGreaterThan(at('npm ci --ignore-scripts'));
    expect(at('google-github-actions/auth@')).toBeGreaterThan(
      at('functions-deploy-run.mjs write-env'),
    );
    expect(at('functions-deploy-run.mjs deploy')).toBeGreaterThan(
      at('google-github-actions/auth@'),
    );
    expect(at('pnpm install')).toBeGreaterThan(-1);
  });

  it('pins every action to a full commit SHA', () => {
    const uses = [...uncommented.matchAll(/^\s*(?:- )?uses:\s*(\S+)(.*)$/gm)];
    expect(uses.length).toBeGreaterThanOrEqual(6);
    const unpinned = uses
      .filter(([, ref, rest]) => !/@[0-9a-f]{40}$/.test(ref) || !/#\s*v\d/.test(rest))
      .map(([line]) => line.trim());
    expect(unpinned, 'pin by SHA with the tag in a trailing comment').toEqual([]);
  });

  it('restores no cache and keeps no git credentials', () => {
    expect(uncommented).not.toMatch(/actions\/cache|^\s*cache:/m);
    const checkouts = (uncommented.match(/uses: actions\/checkout@/g) ?? []).length;
    const noCreds = (uncommented.match(/persist-credentials: false/g) ?? []).length;
    expect(checkouts).toBe(3);
    expect(noCreds).toBe(checkouts);
  });

  it('installs firebase-tools only from the committed lockfile, with install scripts off', () => {
    // `id-token: write` puts the OIDC request token in every step's environment,
    // so an install script resolved fresh at deploy time could mint the deploy
    // identity. Install order alone does not protect it.
    expect(uncommented).not.toMatch(/\bnpm (?:install|i|add)\b/);
    expect(uncommented).not.toMatch(/\bnpx\b|\bpnpm dlx\b/);
    expect(jobs.deploy).toMatch(
      /^ {10}npm ci --ignore-scripts --no-audit --no-fund --prefix \.github\/firebase-cli$/m,
    );
    expect(jobs.deploy).toMatch(
      /^ {10}echo "\$\{GITHUB_WORKSPACE\}\/\.github\/firebase-cli\/node_modules\/\.bin" >> "\$GITHUB_PATH"$/m,
    );
  });

  it('reads each codebase env secret by a static name, never by a computed index', () => {
    // A computed index (`secrets[...]`, `toJSON(secrets)`) makes GitHub send the
    // runner EVERY secret it holds, the repo-level NF-e certificate included.
    expect(uncommented).not.toMatch(/\bsecrets\s*\[|toJSON\(\s*secrets\b/);
    const pairs = [
      ...uncommented.matchAll(/matrix\.secret == '([A-Z0-9_]+)' && secrets\.([A-Z0-9_]+)/g),
    ];
    const crossed = pairs.filter(([, asked, read]) => asked !== read).map(([m]) => m);
    expect(crossed, 'each pair must name the same secret on both sides').toEqual([]);
    expect(pairs.map(([, name]) => name).sort()).toEqual(
      Object.keys(CODEBASES).map(secretNameFor).sort(),
    );
    // A codebase with no pair gets '' — refused by write-env — never `false`.
    expect(jobs.deploy).toMatch(/^ {12}\|\| '' \}\}$/m);
  });

  it('hands the catalog MCP its runtime identity, on the storage leg only', () => {
    // `apps/functions/build.mjs` inlines it and an empty value builds the MCP
    // closed, with a green deploy: this line is the only thing that says so.
    expect(read('apps/functions/build.mjs')).toMatch(
      /'process\.env\.ERP_MCP_ML_SERVICE_ACCOUNT': JSON\.stringify\(/,
    );
    expect(stripComments(jobs.deploy)).toMatch(
      /^ {10}ERP_MCP_ML_SERVICE_ACCOUNT: \$\{\{ matrix\.codebase == 'storage' && secrets\.ERP_MCP_ML_SERVICE_ACCOUNT \|\| '' \}\}$/m,
    );
  });

  it('bounds every job, and gives the deploy room for every attempt', () => {
    for (const [id, body] of Object.entries(jobs)) {
      expect(body, `${id} has no timeout-minutes`).toMatch(/^ {4}timeout-minutes: \d+$/m);
    }
    const minutes = Number(/timeout-minutes: (\d+)/.exec(jobs.deploy)[1]);
    const waits = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) / 60_000;
    // Each attempt has had up to ~30 min in the 2026-12 hand deploys.
    expect(minutes).toBeGreaterThanOrEqual(waits + MAX_ATTEMPTS * 30);
  });

  it('names each deploy leg the way the report looks it up', () => {
    const template = checkName('deploy', jobs.deploy);
    expect(template.replace('${{ matrix.codebase }}', 'nfe')).toBe(jobNameFor('nfe'));
  });

  it('documents the locked firebase-tools and how to bump it', () => {
    expect(read(DOC)).toMatch(/`\.github\/firebase-cli`/);
    expect(read(DOC)).toMatch(/npm install --package-lock-only --ignore-scripts/);
  });

  it('documents every secret and variable it reads', () => {
    const doc = read(DOC);
    const named = new Set([
      ...[...uncommented.matchAll(/\b(?:secrets|vars)\.([A-Z0-9_]+)/g)].map((m) => m[1]),
      ...Object.keys(CODEBASES).map(secretNameFor),
    ]);
    expect(named.size).toBeGreaterThan(10);
    const missing = [...named].filter((n) => !doc.includes(`\`${n}\``));
    expect(missing, `${DOC} must name each of these`).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The firebase-tools both production deploys run (.github/firebase-cli)
// ---------------------------------------------------------------------------

describe('.github/firebase-cli: the locked firebase-tools', () => {
  const CLI_DIR = '.github/firebase-cli';
  const manifest = JSON.parse(read(`${CLI_DIR}/package.json`));
  const lock = JSON.parse(read(`${CLI_DIR}/package-lock.json`));

  it('pins one exact firebase-tools, and the lockfile resolves that same version', () => {
    expect(Object.keys(manifest.dependencies)).toEqual(['firebase-tools']);
    expect(manifest.devDependencies).toBeUndefined();
    expect(manifest.optionalDependencies).toBeUndefined();
    const pin = manifest.dependencies['firebase-tools'];
    expect(pin, 'an exact version: a range would resolve at deploy time').toMatch(
      /^\d+\.\d+\.\d+$/,
    );
    expect(lock.lockfileVersion).toBe(3);
    expect(lock.packages[''].dependencies).toEqual(manifest.dependencies);
    expect(lock.packages['node_modules/firebase-tools'].version).toBe(pin);
  });

  it('locks every package to the public registry with an integrity hash', () => {
    const entries = Object.entries(lock.packages).filter(([path]) => path !== '');
    expect(entries.length).toBeGreaterThan(100);
    const unlocked = entries
      .filter(
        ([, pkg]) =>
          !/^https:\/\/registry\.npmjs\.org\//.test(pkg.resolved ?? '') ||
          !/^sha512-/.test(pkg.integrity ?? ''),
      )
      .map(([path]) => path);
    expect(unlocked).toEqual([]);
  });

  it('stays outside the pnpm workspace, so no dev install pulls it in', () => {
    const globs = [
      ...read('pnpm-workspace.yaml')
        .split(/^catalog:/m)[0]
        .matchAll(/^\s+- '([^']+)'$/gm),
    ].map((m) => m[1]);
    expect(globs.length).toBeGreaterThan(3);
    expect(globs.filter((g) => g.startsWith('.github'))).toEqual([]);
    expect(existsSync(resolve(REPO_ROOT, CLI_DIR, 'pnpm-lock.yaml'))).toBe(false);
  });
});
