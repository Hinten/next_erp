import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PLAN_KEY, POLL_ATTEMPTS } from '../../../.github/scripts/functions-deploy-alert.mjs';
import { PlanError } from '../../../.github/scripts/functions-deploy-plan.mjs';
import { deployWithRetries } from '../../../.github/scripts/functions-deploy-run.mjs';
import {
  DEPLOY_KEY,
  RULES_ALERT_LABEL,
  coversAllTargets,
  decideRules,
  run as runAlert,
  titleFor,
} from '../../../.github/scripts/rules-deploy-alert.mjs';
import {
  AUTO_VARIABLE,
  DATABASE_ID,
  DEPLOY_CONFIG,
  DRIFT_SUMMARY_LINES,
  JOB_NAME,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  TARGETS,
  buildDeployArgs,
  classifyRulesAttempt,
  databaseProblems,
  driftReport,
  indexMatchesSpec,
  onlyFor,
  parseCliJson,
  parseTargets,
  plan,
  summarizeRules,
  textIndexProblems,
} from '../../../.github/scripts/rules-deploy.mjs';
import { markerFor } from '../../../.github/scripts/standing-issue.mjs';
import { REPO_ROOT } from './lib/repo-scan.js';
import { checkName, jobBlocks, stripComments, topBlock } from './lib/workflow-scan.js';

/**
 * The production rules deploy: `deploy-rules-production.yml` and the two scripts
 * it runs (it shares its plan, retry and alert mechanics with the functions
 * deploy, tested in `deploy-functions-production.test.js`).
 *
 * ⚠️ WHY THIS IS THE ONLY PROOF. The workflow runs on `push` to `production` and
 * on `workflow_dispatch` there — never on a PR. So the first real run is a
 * production deploy. Every decision it makes lives in an importable module,
 * tested here, and the workflow itself is line-scanned for the properties whose
 * loss would fail SILENTLY:
 *
 *   - the staging ruleset (which opens every `e2e_` collection) reaching production;
 *   - stale rules deployed because the regeneration step went missing or moved;
 *   - a deploy that creates a database, or a text index without its language,
 *     because the preflight went missing;
 *   - a deploy that deletes live indexes or TTL policies (`--force`);
 *   - two deploys at once, or a failure nobody hears about.
 */

const WORKFLOW = '.github/workflows/deploy-rules-production.yml';
const DOC = 'tools/deploy-env/CI-DEPLOY.md';

/** LF-normalised, for the same reason as every other workflow guard here. */
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

const workflow = read(WORKFLOW);
const jobs = jobBlocks(workflow);
const uncommented = stripComments(workflow);

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const prod = { ref: 'refs/heads/production', sha: TIP, tipSha: TIP };
const bold = (s) => `\x1b[1m${s}\x1b[22m`;

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

describe('rules deploy plan', () => {
  it('deploys a push only when its own switch is on, and names that switch', () => {
    expect(AUTO_VARIABLE).toBe('DEPLOY_RULES_AUTO');
    expect(plan({ ...prod, event: 'push', autoDeploy: 'true' }).deploy).toBe(true);
    const off = plan({ ...prod, event: 'push', autoDeploy: 'false' });
    expect(off).toMatchObject({ deploy: false, targets: [], only: '' });
    expect(off.reason).toContain('`DEPLOY_RULES_AUTO`');
    expect(off.reason).not.toContain('DEPLOY_FUNCTIONS_AUTO');
  });

  it('lets a manual dispatch through, and never deploys a superseded run', () => {
    expect(plan({ ...prod, event: 'workflow_dispatch' }).deploy).toBe(true);
    expect(plan({ ...prod, tipSha: OLD, event: 'workflow_dispatch' }).deploy).toBe(false);
  });

  it('refuses any ref but production', () => {
    expect(() => plan({ ...prod, ref: 'refs/heads/main', event: 'workflow_dispatch' })).toThrow(
      PlanError,
    );
  });

  it('deploys all three targets by default, or a subset, always in deploy order', () => {
    expect(parseTargets('')).toEqual(['rules', 'indexes', 'storage']);
    expect(parseTargets(' storage, rules ,storage')).toEqual(['rules', 'storage']);
    expect(onlyFor(parseTargets(''))).toBe('firestore:rules,firestore:indexes,storage');
    expect(plan({ ...prod, event: 'workflow_dispatch', targets: 'indexes' })).toMatchObject({
      targets: ['indexes'],
      only: 'firestore:indexes',
    });
  });

  it('refuses an unknown target, even when the run would deploy nothing', () => {
    expect(() => parseTargets('rules,functions')).toThrow(/unknown target\(s\) functions/);
    expect(() =>
      plan({ ...prod, tipSha: OLD, event: 'workflow_dispatch', targets: 'rule' }),
    ).toThrow(PlanError);
  });

  it('maps every target onto a key the production firebase.json declares', () => {
    const config = JSON.parse(read(DEPLOY_CONFIG));
    expect(Object.keys(TARGETS)).toEqual(['rules', 'indexes', 'storage']);
    for (const only of Object.values(TARGETS)) {
      expect(config, `${DEPLOY_CONFIG} has no \`${only}\` block`).toHaveProperty(
        only.split(':')[0],
      );
    }
    // The production config, the production ruleset and the Enterprise database.
    expect(config.firestore.rules).toBe('firestore.rules');
    expect(config.firestore.database).toBe(DATABASE_ID);
    expect(config.storage.rules).toBe('storage.rules');
  });
});

// ---------------------------------------------------------------------------
// The deploy command and its retries
// ---------------------------------------------------------------------------

describe('rules deploy run: the firebase command', () => {
  const base = { only: 'firestore:rules,firestore:indexes,storage', project: 'p' };

  it('deploys the production config, non-interactively, and never with --force', () => {
    const args = buildDeployArgs({ ...base, dryRun: false });
    expect(args).toEqual([
      'deploy',
      '--only',
      base.only,
      '--config',
      'firebase.json',
      '--project',
      'p',
      '--non-interactive',
    ]);
    expect(buildDeployArgs({ ...base, dryRun: true })).toContain('--dry-run');
    expect(buildDeployArgs({ ...base, dryRun: true }).join(' ')).not.toMatch(/--force/);
  });
});

describe('rules deploy run: which failures are retried', () => {
  it('treats exit 0 as deployed, even though the log names --force', () => {
    // The orphan-index notice names --force on every run that leaves a live index
    // in place. It is information, not a refusal.
    const output =
      'firestore: there are 2 indexes defined in your project that are not present in your ' +
      'firestore indexes file. To delete them, run this command with the --force flag.';
    expect(classifyRulesAttempt({ exitCode: 0, output, dryRun: false }).verdict).toBe('ok');
    expect(classifyRulesAttempt({ exitCode: 1, output, dryRun: false }).verdict).toBe('retry');
  });

  it('does not retry a rules file that does not compile', () => {
    const output = `Error: Compilation errors in ${bold('firestore.rules')}:\n[E] 3:5 - Unexpected 'x'.`;
    expect(classifyRulesAttempt({ exitCode: 1, output, dryRun: false })).toMatchObject({
      verdict: 'fatal',
      reason: expect.stringContaining('does not compile'),
    });
    const single = `Error: Compilation error in ${bold('storage.rules')}:\n[E] 1:1 - x`;
    expect(classifyRulesAttempt({ exitCode: 1, output: single, dryRun: false }).verdict).toBe(
      'fatal',
    );
  });

  it('does not retry a missing permission', () => {
    for (const output of [
      'Error: HTTP Error: 403, The caller does not have permission',
      'Error: Request had insufficient authentication scopes. PERMISSION_DENIED',
      'Error: Authorization failed. This account is missing the following required permissions on project p:\n\n  datastore.indexes.create',
    ]) {
      expect(classifyRulesAttempt({ exitCode: 1, output, dryRun: false }).verdict, output).toBe(
        'fatal',
      );
    }
  });

  it('retries anything else, and never a dry run', () => {
    for (const output of [
      'HTTP Error: 503, unavailable',
      'HTTP Error: 409, conflict',
      'ETIMEDOUT',
    ]) {
      expect(classifyRulesAttempt({ exitCode: 1, output, dryRun: false }).verdict, output).toBe(
        'retry',
      );
    }
    expect(
      classifyRulesAttempt({ exitCode: 1, output: 'HTTP Error: 503', dryRun: true }).verdict,
    ).toBe('fatal');
  });

  it('is bounded at three attempts, waiting 1 then 3 minutes', () => {
    expect(MAX_ATTEMPTS).toBeLessThanOrEqual(3);
    expect(RETRY_DELAYS_MS).toEqual([60_000, 3 * 60_000]);
  });

  it('retries through the shared loop with its own classifier', async () => {
    const run = async (results) => {
      const slept = [];
      const out = await deployWithRetries({
        classify: classifyRulesAttempt,
        delays: RETRY_DELAYS_MS,
        maxAttempts: MAX_ATTEMPTS,
        attemptOnce: async (attempt) => results[attempt - 1],
        sleep: async (ms) => {
          slept.push(ms);
        },
      });
      return { ...out, slept };
    };
    const flaky = { exitCode: 1, output: 'HTTP Error: 503' };
    const passed = { exitCode: 0, output: 'Deploy complete!' };
    expect(await run([flaky, flaky, passed])).toMatchObject({
      ok: true,
      attempts: 3,
      slept: [60_000, 180_000],
    });
    expect(
      await run([{ exitCode: 1, output: 'Compilation error in firestore.rules:' }, passed]),
    ).toMatchObject({ ok: false, attempts: 1, slept: [] });
  });
});

describe('rules deploy run: the job summary', () => {
  const log = [
    `i  firestore: latest version of ${bold('firestore.rules')} already up to date, skipping upload...`,
    `✔  firestore: released rules ${bold('firestore.rules')} to ${bold('cloud.firestore')}`,
    `i  storage: uploading rules ${bold('storage.rules')}...`,
    `✔  storage: released rules ${bold('storage.rules')} to ${bold('firebase.storage')}`,
    'i  firestore: there are 2 indexes defined in your project that are not present in your firestore indexes file. To delete them, run this command with the --force flag.',
    'i  firestore: there are 1 field overrides defined in your project that are not present in your firestore indexes file. To delete them, run this command with the --force flag.',
    `✔  firestore: deployed indexes in ${bold('firestore.indexes.json')} successfully for default database`,
  ].join('\n');

  it('reads what firebase did, through its colour codes', () => {
    expect(summarizeRules(log)).toEqual({
      firestoreRules: 'unchanged',
      storageRules: 'released',
      indexes: true,
      orphanIndexes: 2,
      orphanFieldOverrides: 1,
      orphanTtl: false,
    });
  });

  it('says so when nothing reached a target, and notices live TTL policies left in place', () => {
    const ttl =
      'i  firestore: there are TTL field overrides for collection chat defined in your project ' +
      "that are not present in your firestore indexes file. The TTL policy won't be deleted";
    expect(summarizeRules(ttl)).toMatchObject({
      firestoreRules: 'not deployed',
      storageRules: 'not deployed',
      indexes: false,
      orphanIndexes: 0,
      orphanTtl: true,
    });
    expect(summarizeRules(`uploading rules ${bold('firestore.rules')}...`).firestoreRules).toBe(
      'uploaded, not released',
    );
  });
});

// ---------------------------------------------------------------------------
// The preflight and the drift report
// ---------------------------------------------------------------------------

describe('rules deploy preflight: the database', () => {
  it('reads the JSON answer firebase writes last, past anything it logged first', () => {
    const answer = { status: 'success', result: { databaseEdition: 'ENTERPRISE' } };
    const stdout = `i  some log line\n${JSON.stringify(answer, null, 2)}`;
    expect(parseCliJson(stdout)).toEqual(answer);
    expect(parseCliJson('no json here')).toBeNull();
    expect(parseCliJson('{\n  "status": "success", broken')).toBeNull();
    expect(parseCliJson(undefined)).toBeNull();
  });

  it('accepts only an existing Enterprise database', () => {
    const db = (databaseEdition) => ({ status: 'success', result: { databaseEdition } });
    expect(databaseProblems(db('ENTERPRISE'))).toEqual([]);
    for (const edition of ['STANDARD', undefined]) {
      expect(databaseProblems(db(edition)), String(edition)).toHaveLength(1);
    }
  });

  it('refuses when the database cannot be read, because a deploy would create it', () => {
    for (const answer of [null, { status: 'error', error: 'HTTP Error: 404, not found' }]) {
      const [problem] = databaseProblems(answer);
      expect(problem).toMatch(/CREATES a missing database/);
    }
    expect(databaseProblems({ status: 'error', error: 'HTTP Error: 404' })[0]).toContain('404');
  });
});

describe('rules deploy preflight: text-search indexes', () => {
  const text = (collectionGroup, fieldPath, queryScope = 'COLLECTION') => ({
    collectionGroup,
    queryScope,
    fields: [
      { fieldPath, searchConfig: { textSpec: { indexSpecs: [{ indexType: 'TOKENIZED' }] } } },
    ],
  });
  const ordered = {
    collectionGroup: 'pedidos',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'estado', order: 'ASCENDING' },
      { fieldPath: 'data', order: 'DESCENDING' },
    ],
  };

  it('refuses a text index that is not live yet', () => {
    const problems = textIndexProblems({
      file: { indexes: [text('produtos', 'nome'), ordered] },
      live: { indexes: [ordered] },
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/`produtos` \(nome\).*textLanguage `und`/);
  });

  it('passes a text index that is live, and never blocks an ordinary new index', () => {
    expect(
      textIndexProblems({
        file: { indexes: [text('produtos', 'nome'), ordered] },
        live: { indexes: [text('produtos', 'nome')] },
      }),
    ).toEqual([]);
  });

  it('does not count a live text index on another field or scope as the same one', () => {
    for (const live of [text('produtos', 'sku'), text('produtos', 'nome', 'COLLECTION_GROUP')]) {
      expect(
        textIndexProblems({
          file: { indexes: [text('produtos', 'nome')] },
          live: { indexes: [live] },
        }),
      ).toHaveLength(1);
    }
  });

  it('compares the whole identity, as firebase-tools does before it creates an index', () => {
    // Codex on #2522: matching on collection, scope and field paths alone let a
    // live index that differs elsewhere stand in for the file's, while the
    // deploy, seeing no match, would create the file's with language `und`.
    const file = { indexes: [{ ...text('produtos', 'nome'), density: 'SPARSE_ANY' }] };
    const differs = [
      { density: 'DENSE' },
      { density: undefined }, // Enterprise's default is DENSE, not the file's SPARSE_ANY
      { apiScope: 'DATASTORE_MODE_API' },
      { multikey: true },
      {
        fields: [
          {
            fieldPath: 'nome',
            searchConfig: { textSpec: { indexSpecs: [{ indexType: 'TOKENIZED', x: 1 }] } },
          },
        ],
      },
      {
        fields: [...text('produtos', 'nome').fields, { fieldPath: 'ativo', order: 'ASCENDING' }],
      },
    ];
    for (const change of differs) {
      const live = { ...file.indexes[0], ...change };
      const problems = textIndexProblems({ file, live: { indexes: [live] } });
      expect(problems, JSON.stringify(change)).toHaveLength(1);
      expect(problems[0]).toMatch(/exists but differs/);
    }
  });

  it('applies firebase-tools defaults to what either side leaves out', () => {
    // The file omits queryScope, apiScope, density and multikey; the live spec
    // spells out their Enterprise defaults and orders searchConfig keys differently.
    const file = {
      indexes: [
        {
          collectionGroup: 'produtos',
          fields: [
            {
              fieldPath: 'nome',
              searchConfig: {
                textSpec: { indexSpecs: [{ indexType: 'TOKENIZED', matchType: 'MATCH_GLOBALLY' }] },
              },
            },
          ],
        },
      ],
    };
    const live = {
      collectionGroup: 'produtos',
      queryScope: 'COLLECTION',
      apiScope: 'ANY_API',
      density: 'DENSE',
      multikey: false,
      fields: [
        {
          fieldPath: 'nome',
          searchConfig: {
            textSpec: { indexSpecs: [{ matchType: 'MATCH_GLOBALLY', indexType: 'TOKENIZED' }] },
          },
        },
      ],
    };
    expect(textIndexProblems({ file, live: { indexes: [live] } })).toEqual([]);
    expect(indexMatchesSpec(live, { ...live, queryScope: 'COLLECTION_GROUP' })).toBe(false);
  });

  it('finds the real text index in firestore.indexes.json', () => {
    // Anti-vacuity: the repo's own file has a text index for the check to see,
    // and treating the file as live clears it.
    const file = JSON.parse(read('firestore.indexes.json'));
    expect(textIndexProblems({ file, live: { indexes: [] } }).length).toBeGreaterThanOrEqual(1);
    expect(textIndexProblems({ file, live: file })).toEqual([]);
  });
});

describe('rules deploy: the drift report', () => {
  it('reports no drift for an empty diff', () => {
    for (const diff of ['', '\n', undefined]) expect(driftReport(diff).drifted).toBe(false);
  });

  it('shows the diff when the regenerated file differs, and cuts a long one', () => {
    const diff = '--- a/firestore.rules\n+++ b/firestore.rules\n-old\n+new\n';
    const report = driftReport(diff);
    expect(report.drifted).toBe(true);
    expect(report.summary.join('\n')).toContain('```diff\n--- a/firestore.rules');
    const long = driftReport(
      Array.from({ length: DRIFT_SUMMARY_LINES + 5 }, (_, i) => `+${i}`).join('\n'),
    );
    expect(long.summary.join('\n')).toContain('… 5 more lines');
  });
});

// ---------------------------------------------------------------------------
// The alert
// ---------------------------------------------------------------------------

describe('rules deploy alert: the verdict', () => {
  const real = {
    planResult: 'success',
    deploy: 'true',
    dryRun: 'false',
    targets: 'rules,indexes,storage',
  };

  it('alerts on a deploy that did not succeed, worded for rules, and resolves on success', () => {
    const failed = decideRules({ ...real, legs: { [DEPLOY_KEY]: 'cancelled' } });
    expect(failed).toEqual([
      { key: PLAN_KEY, action: 'resolve', reason: expect.any(String) },
      { key: DEPLOY_KEY, action: 'alert', reason: expect.stringContaining('rules and indexes') },
    ]);
    expect(
      decideRules({ ...real, legs: { [DEPLOY_KEY]: 'success' } }).map((v) => v.action),
    ).toEqual(['resolve', 'resolve']);
  });

  it('alerts only about the plan when the plan did not finish', () => {
    expect(decideRules({ ...real, planResult: 'failure', legs: {} })).toEqual([
      expect.objectContaining({ key: PLAN_KEY, action: 'alert' }),
    ]);
  });

  it('says nothing about a dry run or a run that deployed nothing', () => {
    expect(decideRules({ ...real, dryRun: 'true', legs: {} })).toEqual([]);
    expect(decideRules({ ...real, deploy: 'false', legs: {} })).toEqual([]);
  });

  it('never lets a subset run close the deploy issue, and names the subset when it fails', () => {
    // Codex on #2522: a failed full deploy, then `targets=storage` succeeding,
    // closed the one issue although rules and indexes never deployed.
    const ok = { [DEPLOY_KEY]: 'success' };
    for (const targets of ['storage', 'rules,storage', '', undefined]) {
      expect(decideRules({ ...real, targets, legs: ok })).toEqual([
        { key: PLAN_KEY, action: 'resolve', reason: expect.any(String) },
        { key: DEPLOY_KEY, action: 'keep', reason: expect.stringContaining('every target') },
      ]);
    }
    const [, failed] = decideRules({
      ...real,
      targets: 'storage',
      legs: { [DEPLOY_KEY]: 'failure' },
    });
    expect(failed).toMatchObject({
      action: 'alert',
      reason: expect.stringContaining('only `storage`'),
    });
    // Any order of the full set is a full run.
    expect(coversAllTargets('storage, indexes ,rules')).toBe(true);
    expect(coversAllTargets('rules,indexes')).toBe(false);
  });
});

const CONTEXT = {
  repo: { owner: 'Hinten', repo: 'next_erp' },
  sha: 'c0ffee0000000000000000000000000000000000',
  eventName: 'push',
  serverUrl: 'https://github.com',
  runId: 777,
  runNumber: 12,
};

const silentCore = () => ({ info: () => {}, notice: () => {}, warning: () => {} });

function fakeGithub({ jobReads = [[]], issues = [] }) {
  const calls = [];
  let reads = 0;
  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    return result;
  };
  return {
    names: () => calls.map((c) => c.name),
    argsOf: (name) => calls.filter((c) => c.name === name).map((c) => c.args),
    rest: {
      actions: {
        listJobsForWorkflowRun: async (args) => {
          calls.push({ name: 'listJobsForWorkflowRun', args });
          const jobsNow = jobReads[Math.min(reads, jobReads.length - 1)];
          reads += 1;
          return { data: { jobs: jobsNow } };
        },
      },
      issues: {
        listForRepo: record('listForRepo', { data: issues }),
        getLabel: record('getLabel', { data: {} }),
        createLabel: record('createLabel', { data: {} }),
        create: record('create', { data: { number: 31 } }),
        createComment: record('createComment', { data: { id: 1 } }),
        update: record('update', { data: {} }),
        addAssignees: record('addAssignees', { data: {} }),
      },
    },
  };
}

async function report(github, { inputs = {}, runAttempt = 1 } = {}) {
  const slept = [];
  const outcomes = await runAlert({
    github,
    context: CONTEXT,
    core: silentCore(),
    inputs: {
      planResult: 'success',
      deploy: 'true',
      dryRun: 'false',
      targets: 'rules,indexes,storage',
      ...inputs,
    },
    runInfo: { runAttempt, actor: 'Hinten' },
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { outcomes, slept };
}

describe('rules deploy alert: what it does about it', () => {
  it('opens one labelled, assigned issue for a failed deploy, naming the step and the run', async () => {
    const github = fakeGithub({
      jobReads: [
        [
          {
            name: JOB_NAME,
            conclusion: 'failure',
            steps: [{ name: 'Preflight', conclusion: 'failure' }],
          },
        ],
      ],
    });
    await report(github);
    const [created] = github.argsOf('create');
    expect(created.title).toBe(titleFor(DEPLOY_KEY));
    expect(created.labels).toEqual(['ci', RULES_ALERT_LABEL]);
    expect(created.body).toContain('`Preflight`');
    expect(created.body).toContain('https://github.com/Hinten/next_erp/actions/runs/777');
    expect(created.body).toContain(markerFor(RULES_ALERT_LABEL, DEPLOY_KEY, 12, 1));
    expect(github.argsOf('addAssignees')[0]).toMatchObject({
      issue_number: 31,
      assignees: ['Hinten'],
    });
  });

  it('closes the open issue on a newer successful deploy, never on an older one', async () => {
    const open = (runNumber) => ({
      number: 8,
      title: titleFor(DEPLOY_KEY),
      body: markerFor(RULES_ALERT_LABEL, DEPLOY_KEY, runNumber, 1),
    });
    const done = [[{ name: JOB_NAME, conclusion: 'success', steps: [] }]];

    const newer = fakeGithub({ jobReads: done, issues: [open(11)] });
    const { slept } = await report(newer);
    // A settled job is read once: the re-read loop looks it up by the rules job name.
    expect(slept).toEqual([]);
    expect(newer.argsOf('update')).toEqual([
      expect.objectContaining({ issue_number: 8, state: 'closed' }),
    ]);

    const older = fakeGithub({ jobReads: done, issues: [open(13)] });
    await report(older);
    expect(older.names()).not.toContain('update');
  });

  it('leaves the open issue alone after a successful subset run', async () => {
    const github = fakeGithub({
      jobReads: [[{ name: JOB_NAME, conclusion: 'success', steps: [] }]],
      issues: [
        {
          number: 8,
          title: titleFor(DEPLOY_KEY),
          body: markerFor(RULES_ALERT_LABEL, DEPLOY_KEY, 11, 1),
        },
      ],
    });
    const { outcomes } = await report(github, { inputs: { targets: 'storage' } });
    expect(github.names()).not.toContain('update');
    expect(github.names()).not.toContain('createComment');
    expect(outcomes).toContainEqual(expect.objectContaining({ key: DEPLOY_KEY, action: 'skip' }));
  });

  it('re-reads a deploy job the jobs API still shows unfinished, a bounded number of times', async () => {
    const github = fakeGithub({ jobReads: [[{ name: JOB_NAME, conclusion: null, steps: [] }]] });
    const { slept } = await report(github);
    expect(slept).toHaveLength(POLL_ATTEMPTS - 1);
    expect(github.argsOf('create')[0].title).toBe(titleFor(DEPLOY_KEY));
  });

  it('reads no jobs and writes nothing for a dry run or a run that deployed nothing', async () => {
    for (const inputs of [{ dryRun: 'true' }, { deploy: 'false' }]) {
      const github = fakeGithub({ jobReads: [[{ name: JOB_NAME, conclusion: 'failure' }]] });
      expect((await report(github, { inputs })).outcomes).toEqual([]);
      expect(github.names()).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// The workflow file itself
// ---------------------------------------------------------------------------

describe('deploy-rules-production.yml', () => {
  it('parses into exactly the plan, deploy and report jobs', () => {
    // Anti-vacuity: every assertion below reads these bodies.
    expect(Object.keys(jobs)).toEqual(['plan', 'deploy', 'report']);
  });

  it('runs on a push to production and a manual dispatch, never on a PR', () => {
    const on = topBlock(workflow, 'on').body.join('\n');
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[production\]$/m);
    const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
    expect(triggers).toEqual(['push', 'workflow_dispatch']);
  });

  it('runs one deploy at a time and collapses the queue, apart from the functions deploy', () => {
    const block = topBlock(workflow, 'concurrency').body.join('\n');
    expect(block).toMatch(/^ {2}group: deploy-rules-production$/m);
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
    // The report must know what ran, or a subset's success closes the issue.
    expect(jobs.report).toMatch(/PLAN_TARGETS: \$\{\{ needs\.plan\.outputs\.targets \}\}/);
    expect(jobs.report).toMatch(/targets: process\.env\.PLAN_TARGETS,/);
  });

  it('never deploys after a failed plan', () => {
    expect(jobs.deploy).toMatch(
      /^ {4}if: \$\{\{ success\(\) && needs\.plan\.outputs\.deploy == 'true' \}\}$/m,
    );
  });

  it('never passes --force, and never touches the staging ruleset', () => {
    expect(uncommented).not.toMatch(/--force/);
    for (const banned of [
      'firebase.staging.json',
      'firestore.e2e.rules',
      'gen:rules:e2e',
      '--config',
    ]) {
      expect(uncommented, `the workflow must not name ${banned}`).not.toContain(banned);
    }
  });

  it('regenerates, then authenticates, then runs the preflight, then deploys', () => {
    const body = stripComments(jobs.deploy);
    const at = (s) => {
      const i = body.indexOf(s);
      expect(i, `${s} is missing from the deploy job`).toBeGreaterThan(-1);
      return i;
    };
    expect(at('pnpm install')).toBeGreaterThan(at('rules-deploy.mjs check-rerun'));
    expect(at('npm ci --ignore-scripts')).toBeGreaterThan(at('pnpm install'));
    expect(at('rules-gen gen:rules\n')).toBeGreaterThan(at('npm ci --ignore-scripts'));
    expect(at('rules-deploy.mjs drift')).toBeGreaterThan(at('rules-gen gen:rules\n'));
    expect(at('google-github-actions/auth@')).toBeGreaterThan(at('rules-deploy.mjs drift'));
    expect(at('rules-deploy.mjs preflight')).toBeGreaterThan(at('google-github-actions/auth@'));
    expect(at('rules-deploy.mjs deploy')).toBeGreaterThan(at('rules-deploy.mjs preflight'));
  });

  it('feeds the drift verdict and the plan targets into the deploy', () => {
    expect(jobs.deploy).toMatch(/RULES_DRIFT: \$\{\{ steps\.drift\.outputs\.drift \}\}/);
    expect(jobs.deploy).toMatch(/DEPLOY_TARGETS: \$\{\{ needs\.plan\.outputs\.targets \}\}/);
    expect(jobs.plan).toMatch(/DEPLOY_RULES_AUTO: \$\{\{ vars\.DEPLOY_RULES_AUTO \}\}/);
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
    expect(checkouts).toBe(3);
    expect((uncommented.match(/persist-credentials: false/g) ?? []).length).toBe(checkouts);
  });

  it('installs firebase-tools only from the committed lockfile, with install scripts off', () => {
    // Same reason as the functions deploy: `id-token: write` puts the OIDC
    // request token in every step's environment. The lockfile itself is checked
    // in deploy-functions-production.test.js.
    expect(uncommented).not.toMatch(/\bnpm (?:install|i|add)\b/);
    expect(uncommented).not.toMatch(/\bnpx\b|\bpnpm dlx\b/);
    expect(jobs.deploy).toMatch(
      /^ {10}npm ci --ignore-scripts --no-audit --no-fund --prefix \.github\/firebase-cli$/m,
    );
    expect(jobs.deploy).toMatch(
      /^ {10}echo "\$\{GITHUB_WORKSPACE\}\/\.github\/firebase-cli\/node_modules\/\.bin" >> "\$GITHUB_PATH"$/m,
    );
  });

  it('reads no secret by a computed index', () => {
    expect(uncommented).not.toMatch(/\bsecrets\s*\[|toJSON\(\s*secrets\b/);
  });

  it('bounds every job, and gives the deploy room for every attempt', () => {
    for (const [id, body] of Object.entries(jobs)) {
      expect(body, `${id} has no timeout-minutes`).toMatch(/^ {4}timeout-minutes: \d+$/m);
    }
    const minutes = Number(/timeout-minutes: (\d+)/.exec(jobs.deploy)[1]);
    const waits = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) / 60_000;
    expect(minutes).toBeGreaterThanOrEqual(waits + MAX_ATTEMPTS * 5);
  });

  it('names the deploy job the way the report looks it up', () => {
    expect(checkName('deploy', jobs.deploy)).toBe(JOB_NAME);
  });

  it('documents every secret and variable it reads', () => {
    const doc = read(DOC);
    const named = new Set(
      [...uncommented.matchAll(/\b(?:secrets|vars)\.([A-Z0-9_]+)/g)].map((m) => m[1]),
    );
    expect(named.size).toBeGreaterThanOrEqual(4);
    const missing = [...named].filter((n) => !doc.includes(`\`${n}\``));
    expect(missing, `${DOC} must name each of these`).toEqual([]);
  });
});
