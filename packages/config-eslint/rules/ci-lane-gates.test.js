import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DERIVED_JOB, THIRD_PARTY_JOBS } from '../../../.github/scripts/main-red-alert.mjs';
import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';
import { checkName, jobBlocks, stripComments, topBlock } from './lib/workflow-scan.js';

/**
 * Every PR-triggered lane must ALWAYS publish a check, and that check must tell
 * the truth. (Was `e2e-lane-gates.test.js`; renamed when the four domain
 * pipelines joined the three e2e lanes.)
 *
 * WHAT WENT WRONG, TWICE. Seven workflows carried a top-level `paths:` filter. A
 * `paths:` that does not match means GitHub never instantiates the workflow, so it
 * publishes NO check run at all — not a failure, not a skip, nothing.
 *
 *   - On the e2e lanes (#1019) that meant six of twenty-five consecutive merged
 *     PRs had zero staging e2e with nothing on the PR page saying so.
 *   - On the domain lanes it was worse, because it was actively firing: `ci.yml`
 *     excludes six workspaces from `turbo run test` and each is owned by exactly
 *     one domain lane, so when the lane skipped those tests ran NOWHERE. Their
 *     `paths:` lists never contained `packages/data`, which all six depend on. On
 *     PR #977 a `packages/data` change ran no domain lane at all.
 *
 * THE INVARIANT DEFENDED HERE. Each lane triggers unconditionally on
 * `pull_request`, decides scope in a `changes` job (see
 * `.github/scripts/e2e-affected.mjs`), and reports through an unskippable `gate`
 * job whose name is pinned as a required status check on `protect-main`.
 *
 * ⚠️ ASSERTION 1 CAN GO RED ON `main` HAVING PASSED ON EVERY PR — and that is the
 * guard working, not a bug in it. Every lane checks out
 * `github.event.pull_request.head.sha`, i.e. the PR HEAD, not GitHub's merge ref,
 * so a repo-state assertion only ever sees its own branch. It happened the day
 * this file was written: #999 added `ci-mercado-livre.yml` to `main` at 15:11,
 * #1031 added the total-partition assertion at 16:34 from a branch that never
 * contained it, both PRs were honestly green, and the merge result had 15
 * workflows against 14 classified. If you are reading this because `main` is red
 * on this assertion, the fix is almost certainly to classify a lane someone added
 * concurrently — not to weaken the partition. Closing the skew itself would mean
 * requiring branches to be up to date before merging, which is a `protect-main`
 * setting and a deliberate cost, not a code change here — and one that cannot be
 * turned on until #1052 gives that ruleset a `required_status_checks` rule to hang
 * it off. Deferred until after the migration (#1167); until then a red `main` is
 * at least REPORTED, by `main-red-alert.yml` — see assertion 14.
 *
 * ⚠️ WHY THE GATE MUST BE UNSKIPPABLE. A job skipped by `if:` still publishes a
 * check run, with conclusion `skipped`, and GitHub's required-status-check
 * evaluation treats `skipped` as SATISFYING the requirement. A gate carrying any
 * condition beyond `always()` would go green in precisely the cases it exists to
 * report on. And `always()` WITHOUT a result check is a job that is green
 * unconditionally — worse than no gate, because the ruleset now trusts it.
 *
 * ⚠️ WHY A LINE SCAN AND NOT A YAML PARSE. `on:` is a YAML 1.1 boolean. Under
 * js-yaml@3 — or any 1.1-mode parser — a workflow's `on:` block comes back keyed
 * as `true`, not `"on"`, so a test reading `doc.on` sees `undefined` for every file
 * and passes vacuously. That is the exact failure class this guard prevents. It
 * also matches the precedent stated outright in `runtime-deps-pinned.test.js`:
 * "A line-anchored regex, not a YAML parse."
 *
 * ⚠️ `.prettierignore` contains `.github/`, so this YAML is NOT Prettier-formatted
 * and its indentation is not machine-guaranteed. Hence `jobBlocks` derives the
 * indent width, and assertion 0 is a synthetic positive control.
 */

/**
 * The pinned contract, one entry per gated lane.
 *
 * `check` strings are what a human types into the `protect-main` ruleset (id
 * 16348427). ⚠️ A check-run name carries NO workflow-name prefix — a job with
 * no `name:` publishes as its bare job id — so every name here must be unique
 * across the WHOLE repo, which assertion 5 enforces. They are pure ASCII on
 * purpose: they get pasted into a JSON payload from PowerShell on Windows, and a
 * mangled em dash produces a required check that never matches and an unmergeable
 * `main`.
 *
 * `jobs[].class` is `required` (must succeed) or `optional:<guard>[+<guard>]`,
 * where each guard names a recorded input the gate is allowed to accept as an
 * explanation for a skip. Keep in sync with each gate's `JOBS:` manifest —
 * assertion 9 checks that.
 */
const LANES = {
  '.github/workflows/e2e-cadastros.yml': {
    gate: 'E2E gate (cadastros)',
    scope: 'E2E scope (cadastros)',
    roots: ['@delfrance/web', '@delfrance/functions'],
    jobs: [{ id: 'cadastros', check: 'cadastros / e2e', class: 'required' }],
  },
  '.github/workflows/e2e-vendas.yml': {
    gate: 'E2E gate (vendas)',
    scope: 'E2E scope (vendas)',
    // The emulators serve the `storage` functions codebase from source.
    roots: ['@delfrance/web', '@delfrance/functions'],
    // ⚠️ The two jobs are a PARTITION of one suite (`--shard=i/2`), not two
    // independent suites — same relationship as ci.yml's `CI test web 1of2|2of2`.
    // Certifying either alone would report a lane where half the specs ran
    // NOWHERE while both jobs went green. Assertion 16 pins the numerators.
    jobs: [
      { id: 'vendas-1', check: 'vendas-1 / e2e', class: 'required' },
      { id: 'vendas-2', check: 'vendas-2 / e2e', class: 'required' },
      // The only e2e job on the real project, so the only one that needs secrets.
      {
        id: 'vendas-staging',
        check: 'vendas-staging / e2e',
        class: 'required',
        readsFork: true,
      },
    ],
  },
  '.github/workflows/e2e-emulator.yml': {
    gate: 'E2E gate (emulator)',
    scope: 'E2E scope (emulator)',
    // firebase.e2e.json serves the `storage` functions codebase FROM SOURCE, so a
    // functions-only PR must run this lane — nothing else exercises those
    // callables and triggers.
    roots: [
      '@delfrance/web',
      '@delfrance/functions',
      '@delfrance/whatsapp-app',
      '@delfrance/migrations',
    ],
    // ⚠️ The four `emulator-N` jobs are a PARTITION of the `emulator` project
    // (`--shard=i/4`), the same relationship as e2e-vendas' two. As ONE job the
    // suite was 13-22 min, the slowest check on every PR (measured 2026-12-29):
    // 264 tests already saturated the runner's 4 vCPUs, so only more runners
    // could shorten it. Certifying fewer than all four would report a lane where
    // a quarter of the specs ran NOWHERE. Assertion 5d pins the numerators.
    jobs: [
      { id: 'emulator-1', check: 'emulator-1 / e2e', class: 'required' },
      { id: 'emulator-2', check: 'emulator-2 / e2e', class: 'required' },
      { id: 'emulator-3', check: 'emulator-3 / e2e', class: 'required' },
      { id: 'emulator-4', check: 'emulator-4 / e2e', class: 'required' },
      // The fifth part of the same partition: theme-readability.emulator, carved
      // out with `grep` (the shards carry the same value as `grep_invert`). It is
      // 4 tests and a fifth of the lane's test time, so in a count-balanced shard
      // it made that job 9.9 min against 4.2 for the others. Assertion 5e.
      { id: 'emulator-theme', check: 'emulator-theme / e2e', class: 'required' },
      // apps/whatsapp's `*.firestore.test.ts` (vitest.firestore.config.ts), on a
      // Firestore emulator of its own. This lane is their only runner.
      {
        id: 'whatsapp-firestore',
        check: 'WhatsApp Firestore suite (emulator)',
        class: 'required',
      },
    ],
  },
  '.github/workflows/ci-nfe.yml': {
    gate: 'CI gate (nfe)',
    scope: 'CI scope (nfe)',
    roots: ['@delfrance/nfe-app', '@delfrance/integrations-nfe'],
    jobs: [
      {
        id: 'nfe-build-test',
        check: 'NFe offline (lint + typecheck + unit + build)',
        class: 'required',
      },
      {
        id: 'nfe-live',
        check: 'NFe live (SEFAZ homologacao + staging Firestore)',
        class: 'optional:live_scope+live_enabled+not_fork',
      },
    ],
  },
  '.github/workflows/ci-freight.yml': {
    gate: 'CI gate (freight)',
    scope: 'CI scope (freight)',
    roots: ['@delfrance/melhor-envio-app', '@delfrance/integrations-freight-br'],
    jobs: [
      {
        id: 'freight-build-test',
        check: 'Freight offline (lint + typecheck + unit + build)',
        class: 'required',
      },
      {
        id: 'freight-live',
        check: 'Freight live (Melhor Envio sandbox)',
        class: 'optional:live_enabled+not_fork',
      },
    ],
  },
  '.github/workflows/ci-mercado-livre.yml': {
    gate: 'CI gate (mercado-livre)',
    scope: 'CI scope (mercado-livre)',
    // One root, not two: `@delfrance/integrations-mercado-livre` is already in the
    // app's closure. That is #823's acceptance criterion ("a PR touching ONLY the
    // library must run this lane") satisfied by the graph rather than by a second
    // entry someone has to remember to keep.
    roots: ['@delfrance/mercado-livre-app'],
    // No ML credentials, ever (ML has no sandbox). The three emulator/offline
    // jobs are fully offline, so they are required and run on forks too. The
    // fourth reads the STAGING Firebase secrets (#1200 — the Enterprise
    // database's real plans), which a fork PR cannot see: `optional:not_fork`,
    // the same class as ci-rules' server-side compile — the offline and
    // emulator jobs still certify the logic on a fork, and the gate names the
    // staging skip instead of passing it silently.
    //
    // The four jobs partition every ML test BY GLOB: `vitest.config.ts`
    // excludes `**/*.firestore.test.ts`, `**/*.tasks.test.ts` and
    // `**/*.staging.test.ts`, and each dedicated config includes only its own
    // suffix. `ci.yml` excludes both ML workspaces from its `turbo run test`, so
    // when this lane skips, NO ML test runs anywhere — which is what the gate
    // exists to say out loud.
    jobs: [
      { id: 'ml-offline', check: 'ML offline (unit)', class: 'required' },
      {
        id: 'ml-firestore-emulator',
        check: 'ML backend on the Firestore emulator',
        class: 'required',
      },
      {
        // #823's last uncovered hop: receiver → real enqueue → tasks emulator →
        // the real `onTaskDispatched` → a real Firestore doc. Split from the
        // job above because it additionally boots the functions + tasks
        // emulators and builds the ML functions artifact, so it starts slower.
        id: 'ml-tasks-roundtrip',
        check: 'ML Cloud Tasks round trip',
        class: 'required',
      },
      {
        // #1200: the `*.staging.test.ts` files against the REAL staging
        // Firestore — Enterprise edition, the one place an unindexed query
        // full-scans instead of failing, and refuses classic explain.
        id: 'ml-staging-enterprise',
        check: 'ML staging Enterprise queries',
        class: 'optional:not_fork',
      },
    ],
  },
  '.github/workflows/ci-shopee.yml': {
    gate: 'CI gate (shopee)',
    scope: 'CI scope (shopee)',
    // One root. `@delfrance/integrations-shopee`, `@delfrance/data` (the
    // notification pipeline AND the avisos seam the sweep writes through) and
    // `@delfrance/schemas` are all in the app's closure, so the graph runs this
    // lane on a change to any of them without a list to maintain.
    roots: ['@delfrance/shopee-app'],
    // ⚠️ ONE certified job, and deliberately so (#1511, decision D7). Unlike
    // ci-mercado-livre, this lane owns NO exclusion: `ci.yml` still runs every
    // `@delfrance/shopee-app` unit test in `CI test`, unfiltered and with no
    // `if:`. So a skip here loses only the emulator round trip, never the unit
    // suite. Since step 22 (#1530) the `*.firestore.test.ts` suites share the job's
    // config (the Loja Integrada fold), so a Firestore-only proof adds no check name.
    jobs: [
      {
        id: 'shopee-tasks-roundtrip',
        check: 'Shopee Cloud Tasks round trip',
        class: 'required',
      },
    ],
  },
  '.github/workflows/ci-loja-integrada.yml': {
    gate: 'CI gate (loja-integrada)',
    scope: 'CI scope (loja-integrada)',
    // One root. The nested `functions/` codebase belongs to the app by path
    // prefix, and `@delfrance/integrations-loja-integrada`, `@delfrance/data`,
    // `@delfrance/schemas`, `@delfrance/core` and `@delfrance/deploy-env` (a
    // `workspace:*` devDependency of the app) are all in its closure, so the
    // graph runs this lane on a change to any of them without a list to maintain.
    roots: ['@delfrance/loja-integrada-app'],
    // ⚠️ ONE certified job, and deliberately so — the Shopee shape. This lane
    // owns NO exclusion: `ci.yml` still runs every `@delfrance/loja-integrada-app`
    // unit test in `CI test`, unfiltered and with no `if:`. So a skip here loses
    // only the emulator round trip, never the unit suites. The job's two suffixes
    // (`*.tasks.test.ts` and `*.firestore.test.ts`) share one config, so a
    // Firestore-only proof joins the same job rather than adding a check name.
    jobs: [
      {
        id: 'loja-integrada-tasks-roundtrip',
        check: 'Loja Integrada Cloud Tasks round trip',
        class: 'required',
      },
    ],
  },
  '.github/workflows/ci-amazon.yml': {
    gate: 'CI gate (amazon)',
    scope: 'CI scope (amazon)',
    // One root. The nested `functions/` codebase belongs to the app by path
    // prefix, and `@delfrance/integrations-amazon-sp-api`, `@delfrance/data`,
    // `@delfrance/schemas`, `@delfrance/core`, `@delfrance/auth` and
    // `@delfrance/deploy-env` are all in its closure.
    roots: ['@delfrance/amazon-app'],
    // ⚠️ ONE certified job — the Loja Integrada and Shopee shape. This lane owns
    // NO exclusion: `ci.yml` still runs every `@delfrance/amazon-app` unit test in
    // `CI test`, so a skip here loses only the emulator suites. Its emulator
    // command, read switch and regions are pinned by assertion 18.
    jobs: [
      {
        id: 'amazon-tasks-roundtrip',
        check: 'Amazon Cloud Tasks round trip',
        class: 'required',
      },
    ],
  },
  '.github/workflows/ci-storage.yml': {
    gate: 'CI gate (storage)',
    scope: 'CI scope (storage)',
    roots: ['@delfrance/storage', '@delfrance/functions'],
    // Fully offline (demo project, no secrets), so both jobs are required and it
    // runs on forks too.
    jobs: [
      {
        id: 'storage-build-test',
        check: 'Storage offline (lint + typecheck + unit + build)',
        class: 'required',
      },
      {
        id: 'storage-emulator',
        check: 'Storage emulator (firestore + storage + functions)',
        class: 'required',
      },
    ],
  },
  '.github/workflows/ci-rules.yml': {
    gate: 'CI gate (rules)',
    scope: 'CI scope (rules)',
    roots: ['@delfrance/rules-gen'],
    jobs: [
      {
        id: 'rules-offline',
        check: 'Rules offline (lint + typecheck + unit + drift)',
        class: 'required',
      },
      { id: 'rules-emulator', check: 'Rules emulator (firestore)', class: 'required' },
      {
        id: 'rules-api-validate',
        check: 'Rules API compile (projects.test)',
        class: 'optional:not_fork',
      },
    ],
  },
};

/**
 * Every workflow that is deliberately NOT a gated lane, each with the reason.
 *
 * This partition is what makes assertion 1 unfakeable: every file under
 * `.github/workflows/` must appear either here or in LANES, so a NEW lane added
 * without a gate lands in neither and fails loudly. That is strictly stronger than
 * the old `e2e-*.yml` glob, which simply would not have seen it.
 */
const UNGATED = {
  '.github/workflows/ci.yml':
    'Full-graph lane, split into five sibling jobs (typecheck / lint / ' +
    'format-check / test / build) so they run concurrently instead of ' +
    'sequentially. No `paths:` at all and NONE of the five carries an `if:`, so ' +
    'every one of them is unskippable and directly pinnable — `CI typecheck`, ' +
    '`CI lint`, `CI format check`, `CI test`, `CI build` — and the lane needs no ' +
    'gate of its own. ⚠️ Adding an `if:` to any of them would make it skippable, ' +
    'and GitHub counts a `skipped` job as SATISFYING a required check.',
  '.github/workflows/e2e-reusable.yml':
    'The shared engine. `workflow_call`-only — asserted separately below.',
  '.github/workflows/nfe-epec-scheduled.yml':
    'schedule + workflow_dispatch only. Never runs on a PR, so it can gate nothing.',
  '.github/workflows/main-red-alert.yml':
    'workflow_run + workflow_dispatch only. It reports on the TRUNK after a merge, ' +
    'not on a PR — it cannot gate anything, and by construction it cannot even run ' +
    'on one. Its own contract is assertion 14 below.',
  '.github/workflows/claude.yml':
    'On-demand @claude bot. Triggers on issue/PR comments and reviews, never on ' +
    '`pull_request`, so it can gate nothing.',
  '.github/workflows/claude-code-review.yml':
    'On-demand @claude review, `issue_comment` only. Never runs on `pull_request`.',
  '.github/workflows/copilot-code-review.yml':
    'Copilot review runner config. Its `pull_request:` trigger is self-referential ' +
    '(`paths:` = this file), so it reports on nothing but its own edits. It is not ' +
    'a test lane and gates nothing.',
  '.github/workflows/deploy-functions-production.yml':
    'The production Cloud Functions DEPLOY, not a test lane: `push` to `production` ' +
    'and `workflow_dispatch` only. Never runs on a PR, so it can gate nothing. Its ' +
    'own contract is deploy-functions-production.test.js.',
  '.github/workflows/deploy-rules-production.yml':
    'The production Firestore/Storage rules and indexes DEPLOY, not a test lane: ' +
    '`push` to `production` and `workflow_dispatch` only. Never runs on a PR, so it ' +
    'can gate nothing. Its own contract is deploy-rules-production.test.js.',
};

/**
 * `ci.yml`'s five suite jobs: job id → the check-run name it publishes.
 *
 * ⚠️ This exists because `ci.yml` lives in UNGATED, which carries no
 * `jobs[].check` structure — so assertion 9's `published !== job.check`
 * comparison, which protects every GATED lane's names, never runs for it.
 * Without this table the five names that a human types into `protect-main`
 * (#1052) are asserted NOWHERE: they appear only in prose — CLAUDE.md rule 2,
 * SKILL.md's table, the UNGATED string above. Renaming `name: CI test` to
 * anything else would keep this whole suite green, silently rot both documents,
 * and once the name is pinned leave branch protection waiting forever on a check
 * that never reports — the unmergeable-`main` failure mode this file's header
 * warns about.
 *
 * Pure ASCII, no `:` and no `/`, for the reasons in the LANES docstring.
 */
const CI_YML_JOBS = {
  typecheck: 'CI typecheck',
  lint: 'CI lint',
  'format-check': 'CI format check',
  test: 'CI test',
  'test-web-1': 'CI test web 1of2',
  'test-web-2': 'CI test web 2of2',
  build: 'CI build',
};

/** Same discovery shape as `env-example-location.test.js` — see its long note. */
function findByPathspec(pathspec) {
  return gitLsFiles(pathspec);
}

/**
 * ⚠️ Normalise to LF. `core.autocrlf=true` checks these files out as CRLF on
 * Windows while CI (and the index) sees LF, and every scanner below is
 * line-anchored. Without this the `if:`-block regex silently matched NOTHING
 * locally — so the guard-drift assertion passed by examining zero operands, and
 * only the Linux run was honest. A vacuous local green is exactly the failure
 * mode this whole file exists to prevent, so the normalisation belongs at the
 * single point every assertion reads through.
 */
const read = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8').split('\r\n').join('\n');

/** Lines of a sub-block of `on:` (`pull_request:`, `push:`), or null if absent. */
function onSubBlock(source, key) {
  const { body } = topBlock(source, 'on');
  const start = body.findIndex((l) => new RegExp(`^\\s+${key}\\s*:`).test(l));
  if (start === -1) return null;
  const indent = body[start].match(/^\s*/)[0].length;
  const out = [];
  for (const line of body.slice(start + 1)) {
    if (line.trim() && line.match(/^\s*/)[0].length <= indent) break;
    out.push(line);
  }
  return out;
}

/**
 * The values of the YAML list under `key:` within `lines`, in EITHER spelling.
 *
 * ⚠️ FLOW STYLE IS NOT THE ONLY SPELLING, and a scan that only knows
 * `branches: [main]` carries exactly the silent hole it was written to close. A
 * lane spelled
 *
 *     push:
 *       branches:
 *         - master
 *         - main
 *
 * is invisible to the flow-only regex, so assertion 14 would pass while a
 * trunk-verifying workflow sat missing from `main-red-alert.yml`. Both spellings
 * are legal YAML and GitHub accepts both; every one of this repo's lanes happens
 * to use flow style today, which is precisely what makes the hole quiet. Caught in
 * review on #1181, reproduced with a scratch block-style workflow that assertion
 * 14 then failed to notice.
 *
 * Returns `null` when the key is absent, so "no list" and "empty list" stay
 * distinguishable.
 */
export function yamlListUnder(lines, key) {
  const at = lines.findIndex((l) => new RegExp(`^\\s+${key}\\s*:`).test(l));
  if (at === -1) return null;
  const header = lines[at];

  const flow = header.match(/:\s*\[(.*)\]\s*$/);
  if (flow) {
    return flow[1]
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }

  const indent = header.match(/^\s*/)[0].length;
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^(\s+)-\s*(.+?)\s*$/);
    if (!m || m[1].length <= indent) break;
    out.push(m[2].replace(/^['"]|['"]$/g, ''));
  }
  return out;
}

/**
 * Every `e2e-affected.mjs` invocation in a workflow, with the shell around it.
 *
 * `command` is the invocation plus its backslash continuations; `fallback` is what
 * sits between the command and the closing `fi`. Both are needed by assertion 13,
 * which checks that a scope step degrades instead of dying.
 */
export function scopeInvocations(source) {
  const lines = source.split('\n');
  const found = [];

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('node .github/scripts/e2e-affected.mjs')) continue;
    // Skip prose: these files carry comments that quote the invocation.
    if (lines[i].trim().startsWith('#')) continue;

    const command = [];
    let end = i;
    while (end < lines.length) {
      command.push(lines[end]);
      if (!lines[end].trimEnd().endsWith('\\')) break;
      end++;
    }

    // The fallback runs from just after the command to the closing `fi`. Stop at
    // the next step header so an unguarded invocation cannot borrow a later `fi`.
    let close = -1;
    for (let k = end + 1; k < lines.length; k++) {
      if (lines[k].trim() === 'fi') {
        close = k;
        break;
      }
      if (/^\s+-\s+(name|uses)\s*:/.test(lines[k])) break;
    }

    found.push({
      line: i + 1,
      guarded: /^\s*if ! node \.github\/scripts\/e2e-affected\.mjs/.test(lines[i]),
      command: command.join('\n'),
      fallback: close === -1 ? '' : lines.slice(end + 1, close).join('\n'),
    });
  }
  return found;
}

/**
 * Every `pnpm … --filter …` command of a workflow that RUNS TESTS, as
 * `{ line, command, flagged }` — whatever shell surrounds it (a quoted
 * `emulators:exec` script, a `printf -v`, a backslash continuation).
 *
 * A test command is a `test` / `test:*` script (with or without `run`), or
 * `vitest` / `playwright test` with or without `exec` (pnpm falls back to exec
 * for a word that is no script). `pnpm turbo` and `pnpm ls` are not commands
 * pnpm filters itself, and builds or generators are not suites.
 *
 * ⚠️ `flagged` means the flag sits BEFORE the verb. After it, pnpm hands every
 * option to the script: `pnpm --filter <no match> test --fail-if-no-match`
 * exits 0 (measured on pnpm 11.29.0).
 */
export function filteredTestCommands(source) {
  const lines = source.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('#')) continue;
    // `physical[k]` = [offset into `logical`, 1-based line] of each joined line.
    const physical = [[0, i + 1]];
    let logical = lines[i].trimEnd();
    while (logical.endsWith('\\') && i + 1 < lines.length) {
      logical = `${logical.slice(0, -1).trimEnd()} `;
      physical.push([logical.length, ++i + 1]);
      logical += lines[i].trim();
    }
    // One segment per `pnpm` word, so `pnpm a && pnpm b` is judged twice.
    const starts = [...logical.matchAll(/(?<![\w./-])pnpm(?![\w-])/g)].map((m) => m.index);
    starts.forEach((start, n) => {
      const command = logical
        .slice(start, starts[n + 1] ?? logical.length)
        .trim()
        .replace(/["']$/, '');
      const words = command
        .split(/\s+/)
        .map((w) => w.replace(/["'`;|&)]+$/, ''))
        .filter(Boolean);
      const flags = [];
      const positional = [];
      let flagged = false;
      for (let k = 1; k < words.length; k++) {
        // A trailing shell comment may quote the flag; it does not pass it.
        if (words[k].startsWith('#')) break;
        if (!words[k].startsWith('-')) positional.push(words[k]);
        else if (words[k] === '--filter' || words[k] === '-F') {
          flags.push(`--filter ${words[++k] ?? ''}`);
        } else {
          if (words[k] === '--fail-if-no-match' && positional.length === 0) flagged = true;
          flags.push(words[k]);
        }
      }
      if (!flags.some((flag) => /^--filter[ =]/.test(flag))) return;
      const [verb, ...rest] = positional;
      const [tool, arg] = verb === 'exec' ? rest : positional;
      const script = verb === 'run' ? rest[0] : verb;
      const runsTests =
        /^test(:|$)/.test(script ?? '') ||
        tool === 'vitest' ||
        (tool === 'playwright' && arg === 'test');
      if (!runsTests) return;
      const line = physical.findLast(([offset]) => offset <= start)[1];
      found.push({ line, command, flagged });
    });
  }
  return found;
}

/**
 * Filtered test commands that predate assertion 19 and still lack the flag, as
 * `file → exact count`. A ratchet, not an excuse: the count may only reach
 * zero, and the row is deleted in the change that gets it there.
 *
 * Empty since the live SEFAZ homologação suites (`ci-nfe.yml`,
 * `nfe-epec-scheduled.yml`) gained the flag. A new row is a regression.
 * @type {Record<string, number>}
 */
const UNFLAGGED_TEST_COMMANDS = {};

/**
 * The emulator round-trip lanes whose run step, read switch and regions
 * assertion 18 pins, one row each. Amazon's lane (step-3 plan PR 3-e) is the
 * first; another emulator lane joins by adding its row, once it already holds
 * the contract. The flag alone is pinned for EVERY workflow by assertion 19.
 *
 *  - `job`: the suite job id; `config`: its `--config`; `filter`: the ONE
 *    package its `pnpm --fail-if-no-match --filter` runs `test:tasks` in;
 *  - `switchVar`: the read switch its dispatched function reads — the job env
 *    must set it to a QUOTED `'off'`. Omitted for a lane whose functions have
 *    no such switch (Shopee);
 *  - `regionVar`: the variable its producers read — the job env must set it to
 *    the SAME value as `FUNCTIONS_REGION`, which is inlined into the bundle.
 */
const EMULATOR_LANES = {
  '.github/workflows/ci-amazon.yml': {
    job: 'amazon-tasks-roundtrip',
    config: 'firebase.amazon.tasks.json',
    filter: '@delfrance/amazon-app',
    switchVar: 'AMAZON_CHAMADAS',
    regionVar: 'AMAZON_TASKS_REGION',
  },
  '.github/workflows/ci-loja-integrada.yml': {
    job: 'loja-integrada-tasks-roundtrip',
    config: 'firebase.loja-integrada.tasks.json',
    filter: '@delfrance/loja-integrada-app',
    switchVar: 'LOJA_INTEGRADA_CHAMADAS',
    regionVar: 'LOJA_INTEGRADA_TASKS_REGION',
  },
  '.github/workflows/ci-shopee.yml': {
    job: 'shopee-tasks-roundtrip',
    config: 'firebase.shopee.tasks.json',
    filter: '@delfrance/shopee-app',
    regionVar: 'SHOPEE_TASKS_REGION',
  },
};

/** The gate whose `run:` body every EMULATOR_LANES gate copies byte for byte. */
const GATE_BODY_REFERENCE = '.github/workflows/ci-shopee.yml';

/** The gate job's `run: |` block, from that line to the end of the job, or null. */
function gateRunBody(source) {
  const lines = (jobBlocks(source).gate ?? '').split('\n');
  const at = lines.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  return at === -1 ? null : lines.slice(at).join('\n').trimEnd();
}

/**
 * A job's OWN `env:` block (at the job's indent, never a step's), as raw
 * `KEY → value text` with the YAML quoting kept — so an unquoted `off` and a
 * quoted `'off'` stay distinguishable. `null` when the job has none.
 */
function jobEnv(jobBody) {
  const lines = jobBody.split('\n');
  const first = lines.find((l) => l.trim() && !l.trim().startsWith('#'));
  if (!first) return null;
  const indent = first.match(/^\s*/)[0];
  const at = lines.findIndex((l) => l === `${indent}env:` || l.startsWith(`${indent}env: `));
  if (at === -1) return null;
  const env = {};
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (line.match(/^\s*/)[0].length <= indent.length) break;
    const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

/** A YAML scalar's text without one pair of matching outer quotes. */
const unquote = (value) => value.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');

/**
 * Every `run:` step of a job that invokes `emulators:exec`, each as its LOGICAL
 * shell lines: comments and blanks dropped, backslash continuations joined.
 */
function emulatorRuns(jobBody) {
  const lines = jobBody.split('\n');
  const runs = [];
  for (let i = 0; i < lines.length; i++) {
    const single = lines[i].match(/^\s+run:\s*(?!\|)(\S.*)$/);
    let block;
    if (single) {
      block = [single[1]];
    } else if (/^\s+run:\s*\|\s*$/.test(lines[i])) {
      const indent = lines[i].match(/^\s*/)[0].length;
      block = [];
      for (const line of lines.slice(i + 1)) {
        if (line.trim() && line.match(/^\s*/)[0].length <= indent) break;
        block.push(line);
      }
    } else {
      continue;
    }
    const code = block.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const logical = [];
    for (const line of code) {
      const prev = logical.length - 1;
      if (prev >= 0 && logical[prev].endsWith('\\')) {
        logical[prev] = `${logical[prev].slice(0, -1).trimEnd()} ${line}`;
      } else {
        logical.push(line);
      }
    }
    if (logical.some((l) => /\bemulators:exec\b/.test(l))) runs.push(logical);
  }
  return runs;
}

/**
 * Assertion 18's offenders for ONE emulator lane — a function, so the synthetic
 * cases below drive the very same code over a deliberately broken copy.
 */
function scanEmulatorLane(file, source, spec, referenceGateBody) {
  const bad = [];
  const body = jobBlocks(source)[spec.job];
  if (!body) return [`${file} → no \`${spec.job}\` job`];

  // (a) ONE emulator run, and it is ONE unpiped command.
  const runs = emulatorRuns(body);
  if (runs.length !== 1) {
    bad.push(`${file} → expected exactly one \`emulators:exec\` step, found ${runs.length}`);
  } else {
    const logical = runs[0];
    if (logical.length !== 1) {
      bad.push(
        `${file} → the emulator step runs ${logical.length} commands; it must be the single ` +
          '`firebase emulators:exec …` (anything after it can swallow its exit code)',
      );
    }
    const command = logical.find((l) => /\bemulators:exec\b/.test(l)) ?? '';
    const scripts = [...command.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const outside = command.replace(/"[^"]*"/g, '""');
    if (!/^firebase emulators:exec\s/.test(command)) {
      bad.push(`${file} → the emulator command does not start with \`firebase emulators:exec\``);
    }
    if (/[|;&>]/.test(outside)) {
      bad.push(
        `${file} → the emulator command is piped, chained or redirected (\`|\`, \`||\`, \`;\`, ` +
          '`&&`, `>`): the step would report the pipeline, not the suite',
      );
    }
    if (!command.includes(`--config ${spec.config} `)) {
      bad.push(`${file} → the emulator command does not use \`--config ${spec.config}\``);
    }
    if (!/\s--only firestore,functions,tasks\s/.test(command)) {
      bad.push(`${file} → the emulator command does not boot exactly firestore,functions,tasks`);
    }
    const expected = `pnpm --fail-if-no-match --filter ${spec.filter} run test:tasks`;
    if (scripts.length !== 1 || scripts[0] !== expected) {
      bad.push(
        `${file} → the emulator script is ${JSON.stringify(scripts)}; it must be exactly ` +
          `"${expected}" — a filter matching nothing exits 0 without \`--fail-if-no-match\``,
      );
    }
  }

  // (b) The job's OWN env: the switch is a QUOTED 'off', the regions agree.
  const env = jobEnv(body);
  if (!env) {
    bad.push(`${file} → \`${spec.job}\` has no job-level \`env:\``);
  } else {
    const sw = env[spec.switchVar];
    if (spec.switchVar && sw !== "'off'" && sw !== '"off"') {
      bad.push(
        `${file} → ${spec.switchVar} is ${sw === undefined ? 'unset' : `\`${sw}\``}; it must be ` +
          "the QUOTED string 'off' (unquoted, `off` is a boolean to several YAML parsers)",
      );
    }
    // The setup's two fail-loud gates throw under `CI` OR `REQUIRE_EMULATOR`;
    // the job sets the second itself so they never rest on the runner's `CI`
    // alone. Without them, an absent emulator skips every suite and exits 0.
    if (env.REQUIRE_EMULATOR === undefined || unquote(env.REQUIRE_EMULATOR) !== '1') {
      bad.push(
        `${file} → REQUIRE_EMULATOR is ${env.REQUIRE_EMULATOR === undefined ? 'unset' : `\`${env.REQUIRE_EMULATOR}\``}; ` +
          "it must be '1' in the job's own env (it arms the setup's fail-loud emulator gates)",
      );
    }
    const fr = env.FUNCTIONS_REGION === undefined ? '' : unquote(env.FUNCTIONS_REGION);
    const tr = env[spec.regionVar] === undefined ? '' : unquote(env[spec.regionVar]);
    if (!fr || fr !== tr) {
      bad.push(
        `${file} → FUNCTIONS_REGION (${JSON.stringify(fr)}) and ${spec.regionVar} ` +
          `(${JSON.stringify(tr)}) must be set in the job's own env to the SAME value: a ` +
          'mismatch is the silent region drop of #1108',
      );
    }
  }

  // (c) The gate's `run:` body is the reference's, byte for byte.
  const gate = gateRunBody(source);
  if (gate === null || gate !== referenceGateBody) {
    bad.push(
      `${file} → its gate's \`run:\` body is not byte-identical to ${GATE_BODY_REFERENCE}'s ` +
        '(copy it; only `env:` and the `JOBS:` manifest may differ)',
    );
  }
  return bad;
}

describe('CI lanes always report', () => {
  // ------------------------------------------------------------------
  // 0. Positive control, on a SYNTHETIC fixture.
  //    The previous version used ci-freight.yml as "the stable fixture with 2
  //    `paths:` keys and 3 job ids" — this very PR changed it to 1 and 5, which is
  //    exactly how such an anchor rots. A synthetic fixture cannot be invalidated
  //    by an unrelated edit; the real-file smoke below keeps it honest about
  //    actually reading this repo's YAML.
  // ------------------------------------------------------------------
  it('the scanner still parses the shapes it claims to', () => {
    const fixture = [
      'name: Fixture',
      'on:',
      '  push:',
      '    branches: [main]',
      '    paths:',
      "      - 'a/**'",
      '  pull_request:',
      '    branches: [main]',
      'jobs:',
      '  # a comment line before the first job',
      '  first-job:',
      '    name: First (with punctuation)',
      '    steps:',
      '      - name: not a job id',
      '        run: echo hi',
      '  second_job:',
      '    if: always()',
      '',
    ].join('\n');

    expect(Object.keys(jobBlocks(fixture))).toEqual(['first-job', 'second_job']);
    expect(checkName('first-job', jobBlocks(fixture)['first-job'])).toBe(
      'First (with punctuation)',
    );
    expect(checkName('second_job', jobBlocks(fixture)['second_job'])).toBe('second_job');
    // `push:` has paths, `pull_request:` does not — the exact discrimination
    // assertion 2 depends on.
    expect(onSubBlock(fixture, 'push').some((l) => /^\s+paths\s*:/.test(l))).toBe(true);
    expect(onSubBlock(fixture, 'pull_request').some((l) => /^\s+paths\s*:/.test(l))).toBe(false);
    expect(onSubBlock(fixture, 'schedule')).toBeNull();

    // ⚠️ BOTH list spellings, because assertion 14 decides which workflows verify
    // the trunk by reading `push: branches:` — and a flow-only parser silently
    // misses a block-style lane, which is a guard that passes while the thing it
    // guards is missing. This control is the regression test for that.
    expect(yamlListUnder(onSubBlock(fixture, 'push'), 'branches')).toEqual(['main']);
    const blockStyle = [
      'on:',
      '  push:',
      '    branches:',
      '      # a comment inside the list',
      '      - master',
      "      - 'main'",
      '    paths:',
      "      - 'a/**'",
      'jobs:',
      '  j:',
      '    if: always()',
      '',
    ].join('\n');
    expect(yamlListUnder(onSubBlock(blockStyle, 'push'), 'branches')).toEqual(['master', 'main']);
    expect(yamlListUnder(onSubBlock(blockStyle, 'push'), 'nope')).toBeNull();

    // ...and it still reads real files in this repo.
    expect(Object.keys(jobBlocks(read('.github/workflows/ci.yml')))).toEqual([
      'typecheck',
      'lint',
      'format-check',
      'test',
      'test-web-1',
      'test-web-2',
      'build',
      'report-failure',
    ]);

    // ⚠️ Line-ending independence, checked explicitly. `core.autocrlf=true` hands
    // Windows a CRLF working tree while CI and the index see LF, and every scanner
    // here is line-anchored. That difference once made the guard-drift assertion
    // pass locally by extracting an EMPTY `if:` block and examining zero operands —
    // a vacuous green that only the Linux run exposed. `read()` normalises, and
    // this proves it: the same fixture with CRLF must parse identically.
    const crlf = fixture.split('\n').join('\r\n');
    const normalise = (s) => s.split('\r\n').join('\n');
    expect(Object.keys(jobBlocks(normalise(crlf)))).toEqual(['first-job', 'second_job']);
    const ifBlock = (body) => body.match(/^\s{4}if\s*:\s*(.+)$/m)?.[1] ?? '';
    expect(ifBlock(jobBlocks(normalise(crlf))['second_job'])).toBe('always()');
  });

  // ------------------------------------------------------------------
  // 1. Anti-vacuity: the partition must be total.
  // ------------------------------------------------------------------
  it('every workflow is either a gated lane or an explicitly excused one', () => {
    // `*.y*ml`, not `*.yml`: GitHub accepts `.yaml` for workflows too, and a lane
    // added as `new-lane.yaml` would otherwise land in neither table and escape
    // the very partition this assertion exists to make unfakeable.
    const found = findByPathspec(':(glob).github/workflows/*.y*ml').sort();
    const classified = [...Object.keys(LANES), ...Object.keys(UNGATED)].sort();

    expect(
      found,
      [
        'The set of workflow files no longer matches what this guard knows about.',
        '',
        'EXTRA (in the repo, unclassified) is the important direction: a new lane',
        'added without a gate lands here, and a lane that publishes no check is the',
        'defect this whole design removed. Add it to LANES with a gate, or to',
        'UNGATED with a written reason for why it can gate nothing.',
        '',
        'MISSING means a workflow was deleted or the pathspec stopped matching —',
        'in which case every other assertion below is checking a smaller set than',
        'it appears to.',
      ].join('\n'),
    ).toEqual(classified);
  });

  // ------------------------------------------------------------------
  // 2. The defect itself.
  // ------------------------------------------------------------------
  it('no gated lane filters its pull_request trigger on paths', () => {
    const offenders = Object.keys(LANES).flatMap((file) => {
      const source = read(file);
      const pr = onSubBlock(source, 'pull_request');
      const bad = [];
      if (pr === null) bad.push('has no `pull_request:` trigger at all');
      else {
        bad.push(...pr.filter((l) => /^\s+paths(-ignore)?\s*:/.test(l)).map((l) => l.trim()));
      }
      // A flow-style `on: {pull_request: {paths: [...]}}` would hide from a line
      // scan entirely, so require the header to be bare.
      const { header } = topBlock(source, 'on');
      if (header && !/^(?:on|'on'|"on")\s*:\s*(?:#.*)?$/.test(header)) {
        bad.push(`inline mapping on the \`on:\` header — ${header.trim()}`);
      }
      return bad.map((b) => `${file} → ${b}`);
    });

    expect(
      offenders,
      [
        'A gated lane must not carry a `paths:` / `paths-ignore:` filter on its',
        '`pull_request:` trigger.',
        '',
        'When it does not match, GitHub never instantiates the workflow, so it',
        'publishes NO check run at all — not a failure, not a skip, nothing. A',
        'required status check that is never reported cannot gate anything.',
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        "Put the skip decision in the lane's `changes` job instead, where the lane",
        'still reports. See .github/scripts/e2e-affected.mjs.',
        '',
        'NOTE: the `push:` trigger deliberately KEEPS its `paths:` — nothing on the',
        'push path is a required check, and the `changes` job short-circuits to',
        'run=true on non-PR events. Assertion 11 pins that.',
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 3 + 4. The gate exists, always runs, and reads every job it certifies.
  // ------------------------------------------------------------------
  it('every lane has an unskippable gate wired to all of its suite jobs', () => {
    const offenders = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const jobs = jobBlocks(read(file));
      const gate = jobs.gate;
      if (!gate) {
        offenders.push(`${file} → no \`gate\` job`);
        continue;
      }
      if (!/^\s{4}if\s*:\s*always\(\)\s*$/m.test(gate)) {
        offenders.push(`${file} → gate is not exactly \`if: always()\``);
      }
      if (!jobs.changes) offenders.push(`${file} → no \`changes\` job`);
      if (!gate.includes('needs.changes.outputs.run_e2e')) {
        offenders.push(`${file} → gate never reads the scope verdict`);
      }
      for (const job of lane.jobs) {
        if (!new RegExp(`needs\\s*:\\s*\\[[^\\]]*\\b${job.id}\\b`).test(gate)) {
          offenders.push(`${file} → gate does not \`needs:\` \`${job.id}\``);
        }
        if (!gate.includes(`needs.${job.id}.result`)) {
          offenders.push(`${file} → gate never reads \`needs.${job.id}.result\``);
        }
      }
    }

    expect(
      offenders,
      [
        'Each lane needs a gate that is structurally incapable of being skipped and',
        'that actually inspects what it certifies.',
        '',
        '⚠️ A job skipped by `if:` still publishes a check run with conclusion',
        '`skipped`, and GitHub treats `skipped` as SATISFYING a required check. So a',
        'gate carrying any condition beyond `always()` goes green in exactly the',
        'cases it exists to report on. And `always()` WITHOUT a result check is a job',
        'that is green unconditionally — worse than no gate, because the ruleset now',
        'trusts it.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 4b. Each lane asks the scope question about the right roots.
  // ------------------------------------------------------------------
  it('every lane passes its own dependency roots to the scope script', () => {
    const offenders = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const hits = [...read(file).matchAll(/--roots\s+([^\n\\]+)/g)];
      if (hits.length !== 1) {
        offenders.push(`${file} → expected exactly one \`--roots\`, found ${hits.length}`);
        continue;
      }
      const actual = hits[0][1].trim().split(/\s+/).sort();
      const expected = [...lane.roots].sort();
      if (actual.join(' ') !== expected.join(' ')) {
        offenders.push(`${file} → --roots ${actual.join(' ')} (expected ${expected.join(' ')})`);
      }
    }

    expect(
      offenders,
      [
        "A lane's dependency roots changed.",
        '',
        'The roots decide which changes the lane considers relevant, so losing one',
        'makes the lane silently stop running on changes it should catch — a skip the',
        'gate then reports as green, because from its point of view the scope job',
        'answered honestly.',
        '',
        'Two roots are non-obvious and must not be dropped:',
        '  - e2e-emulator needs @delfrance/functions (firebase.e2e.json serves that',
        '    codebase from source; no other lane exercises those triggers, nor the',
        '    access callables the configuracoes suite drives)',
        '  - ci-storage needs both @delfrance/storage and @delfrance/functions',
        '',
        'Exactly one occurrence is required: a second, silently-ignored `--roots`',
        'would otherwise be invisible. (ci-nfe.yml additionally uses `--only-paths`',
        'for its live job — a different flag, deliberately not counted here.)',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 4c. ...and names ITSELF as `--self`.
  // ------------------------------------------------------------------
  it('every lane names its own workflow file in the --self of its --roots invocation', () => {
    const offenders = [];
    for (const file of Object.keys(LANES)) {
      // The `--roots` invocation only: ci-nfe.yml's `--only-paths` one (nfe-live)
      // takes no `--self`, deliberately, and assertion 4b counts `--roots`.
      const invocations = scopeInvocations(read(file)).filter((inv) =>
        /\s--roots\s/.test(inv.command),
      );
      if (invocations.length !== 1) {
        offenders.push(
          `${file} → expected one \`--roots\` invocation, found ${invocations.length}`,
        );
        continue;
      }
      const flat = invocations[0].command.replace(/\\\n/g, ' ');
      const m = flat.match(/\s--self((?:\s+(?!--)[^\s\\]+)+)/);
      const selves = m ? m[1].trim().split(/\s+/) : [];
      if (!selves.includes(file)) {
        offenders.push(`${file} → --self ${selves.join(' ') || '<absent>'} (must name ${file})`);
      }
    }

    expect(
      offenders,
      [
        "A lane's `--self` does not name the lane's own workflow file.",
        '',
        '`--self` tells e2e-affected.mjs which workflow files are THIS lane. Every other',
        'workflow path is "another lane" and inert, so a `--self` naming the wrong file',
        'makes the PR that edits only this lane resolve to `run_e2e=false` — the lane',
        'skips on exactly the PR that changed it, and its gate reports "No run was',
        'required" in green. (An ABSENT `--self` would fail safe — the script then',
        'treats every workflow edit as relevant — but a lane must still name itself.)',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 5. The pinned names, and their uniqueness across the whole repo.
  // ------------------------------------------------------------------
  it('the pinned gate and scope names are unchanged, and every check name is unique', () => {
    const actual = {};
    for (const file of Object.keys(LANES)) {
      const jobs = jobBlocks(read(file));
      actual[file] = {
        gate: checkName('gate', jobs.gate ?? ''),
        scope: checkName('changes', jobs.changes ?? ''),
      };
    }
    const expected = Object.fromEntries(
      Object.entries(LANES).map(([f, l]) => [f, { gate: l.gate, scope: l.scope }]),
    );

    expect(
      actual,
      [
        'A gate or scope check-run name changed.',
        '',
        'The gate names are pinned on the `protect-main` ruleset (id 16348427). Since',
        '2026-10-19, 16 of the 17 pinnable checks are REQUIRED (all but',
        '`CI gate (loja-integrada)`), with no bypass actor. GitHub matches a required',
        'check by NAME, so a renamed required gate never reports the name the ruleset',
        'waits for: the renaming PR itself can NEVER merge. (An unpinned gate fails the',
        'other way: the old name is simply never reported, and nothing notices.)',
        '',
        'If the rename is intentional, change the RULESET first — swap (or drop) the',
        'context just BEFORE the renaming PR merges, never after — then give every',
        'open PR a NEW event (a push, or "Update branch"). A re-run is not enough: it',
        "replays the original run's commit and workflow, so it keeps the OLD name.",
        '  gh api repos/Hinten/next_erp/rulesets/16348427',
        '',
        'Keep them pure ASCII — no em dash. They get pasted into a JSON payload from',
        'PowerShell on Windows, and a mangled character produces a required check',
        'that never matches and an unmergeable `main`.',
      ].join('\n'),
    ).toEqual(expected);

    // Uniqueness across EVERY published check name in the repo, not just gates:
    // a check-run name carries no workflow prefix, so `Post failure note on PR` in
    // three files was three indistinguishable checks.
    const all = [];
    for (const file of [...Object.keys(LANES), ...Object.keys(UNGATED)]) {
      for (const [id, body] of Object.entries(jobBlocks(read(file)))) {
        all.push({ name: checkName(id, body), file });
      }
    }
    const dupes = all
      .filter((a, i) => all.findIndex((b) => b.name === a.name) !== i)
      .map((d) => `${JSON.stringify(d.name)} (${d.file})`);

    expect(
      dupes,
      [
        'Two jobs publish the same check-run name.',
        '',
        'A check-run name carries no workflow-name prefix, so duplicates are',
        'indistinguishable in the PR checks list AND to branch protection: pinning',
        'one would be satisfied by whichever workflow happened to report. It also',
        'breaks the gates, which locate their jobs by name through the jobs API.',
        '',
        ...dupes.map((d) => `  - ${d}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 5b. ci.yml is gateless BECAUSE it is unskippable. Enforce both halves.
  // ------------------------------------------------------------------
  it('ci.yml publishes the five pinnable names and none of the five can skip', () => {
    const CI = '.github/workflows/ci.yml';
    const jobs = jobBlocks(read(CI));
    const suite = Object.keys(jobs).filter((id) => !/^report-/.test(id));

    // (a) The suite jobs are exactly the five declared. A sixth added without a
    //     table entry would be unasserted; a removed one silently drops a check.
    expect(
      suite.sort(),
      [
        `${CI}'s suite jobs drifted from CI_YML_JOBS.`,
        '',
        'Add the new job to that table (and to CLAUDE.md rule 2 + the SKILL.md',
        'table), or this lane gains a check that nothing pins and nothing describes.',
      ].join('\n'),
    ).toEqual(Object.keys(CI_YML_JOBS).sort());

    // (b) Each publishes the exact name a human pins on the ruleset.
    const names = Object.fromEntries(suite.map((id) => [id, checkName(id, jobs[id])]));
    expect(
      names,
      [
        `A ${CI} check-run name changed.`,
        '',
        'These are the names #1052 pins on `protect-main` (id 16348427). GitHub',
        'matches a required check BY NAME: a renamed check is never reported and the',
        'branch waits on it forever. If the rename is intentional, update CI_YML_JOBS,',
        'CLAUDE.md rule 2, the SKILL.md table and the ruleset in the same change.',
      ].join('\n'),
    ).toEqual(CI_YML_JOBS);

    // (c) None of them carries an `if:`. This is the WHOLE reason ci.yml needs no
    //     gate, and until now it was asserted only in prose. A job skipped by `if:`
    //     publishes `skipped`, which GitHub counts as SATISFYING a required check —
    //     so an `if:` here turns a pinned check into a permanent free pass.
    const skippable = suite.filter((id) => /^\s{4}if\s*:/m.test(jobs[id]));
    expect(
      skippable,
      [
        `These ${CI} jobs gained an \`if:\`, which makes them SKIPPABLE.`,
        '',
        'A skipped job publishes `skipped`, and GitHub counts that as satisfying a',
        'required status check — so each of these becomes a permanent free pass once',
        'pinned. Unskippability is the entire reason this lane is allowed to sit in',
        'UNGATED with no gate job of its own.',
        '',
        'If the condition is genuinely needed, this lane must grow a `gate` job and',
        'move into LANES — do not just delete this assertion.',
        '',
        ...skippable.map((id) => `  - ${id}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 5c. The web test shards are a PARTITION, and web runs in them alone.
  // ------------------------------------------------------------------
  it('ci.yml shards @delfrance/web completely and exactly once', () => {
    const CI = '.github/workflows/ci.yml';
    // Comments in this file legitimately write `--shard=i/N` while explaining the
    // rule, so match only a real numeric argument. Stripping comments first would
    // also work, but this cannot be fooled by a commented-out command either.
    const source = read(CI);
    const shards = [...source.matchAll(/--shard=(\d+)\/(\d+)/g)].map((m) => ({
      i: Number(m[1]),
      n: Number(m[2]),
    }));

    // (a0) Anti-vacuity FIRST. With the shard jobs gone, `shards` is empty and the
    //      checks below pass over nothing — (a) would even report "mixes shard
    //      denominators: " with an empty list, which reads like a parser bug rather
    //      than the real defect. Fail here, with the real reason.
    expect(
      shards.length,
      `${CI} declares no numeric \`--shard=\` command at all. Either the shard jobs were removed (in which case delete this assertion and CI_YML_JOBS' entries deliberately), or the argument shape changed and this scanner silently stopped seeing it.`,
    ).toBeGreaterThanOrEqual(2);

    // (a) There is exactly one denominator. Bumping one job to `--shard=1/3` and
    //     forgetting the third job leaves a third of the suite running NOWHERE.
    const denominators = [...new Set(shards.map((s) => s.n))];
    expect(
      denominators,
      [
        `${CI} mixes shard denominators: ${denominators.join(', ')}.`,
        '',
        'Every `--shard=i/N` for one suite must share the same N. A mismatched pair',
        'silently drops or double-runs files, and every job still reports green.',
      ].join('\n'),
    ).toHaveLength(1);

    // (b) The numerators are exactly 1..N, each once. This is the completeness
    //     proof: union of the shards is the whole suite, intersection is empty.
    const n = denominators[0];
    expect(
      shards.map((s) => s.i).sort((a, b) => a - b),
      [
        `${CI}'s shard set is not a partition of 1..${n}.`,
        '',
        'Found: ' + shards.map((s) => `${s.i}/${s.n}`).join(', '),
        '',
        '`vitest --shard=i/N` splits by FILE. A missing numerator means those files',
        'run in NO job — the suite reports green having never executed them, which',
        'no other check in this repo can see. A repeated one runs them twice.',
      ].join('\n'),
    ).toEqual(Array.from({ length: n }, (_, k) => k + 1));

    // (c) The unsharded `test` job must EXCLUDE web, or it runs three times over
    //     (once whole, once per shard) and the sharding saves nothing. The inverse
    //     mistake — dropping the shard jobs but keeping the exclusion — is caught
    //     by assertion 5b, which pins the job set.
    const jobs = jobBlocks(source);
    expect(
      /--filter '!@delfrance\/web'/.test(jobs.test ?? ''),
      [
        `${CI}'s \`test\` job does not exclude @delfrance/web.`,
        '',
        'Web has its own shard jobs, so leaving it in the unfiltered `turbo run test`',
        'runs the whole 222-file suite a third time and puts this job straight back',
        'on the critical path — the exact cost the shards exist to remove.',
      ].join('\n'),
    ).toBe(true);

    // (c2) Every shard command must name the package AND carry `--fail-if-no-match`.
    //      Measured on pnpm 11.2.2 (the version `packageManager` pins): a `--filter`
    //      matching nothing prints "No projects matched the filters" and exits **0**
    //      — for a bad NAME and for a missing SCRIPT alike. So pnpm carries the same
    //      silent-exit-0 hazard as `turbo run`, and this file previously claimed the
    //      opposite. Without the flag, renaming the workspace leaves both shard jobs
    //      GREEN having run ZERO of the 222 files.
    //
    //      ⚠️ (a)-(c) above cannot see this: a `--shard=i/N` substring says nothing
    //      about WHAT is being sharded, or whether the filter matched anything.
    //
    //      ⚠️ The package match is a REGEX with a trailing boundary, not
    //      `.includes('@delfrance/web')`. A substring test passes for
    //      `@delfrance/webb` — the exact typo this is meant to catch — and mutation
    //      testing caught that here before it shipped. Same lesson as the gate rule
    //      "never locate a job by substring".
    const shardCommands = source.split('\n').filter((l) => /^\s*run:.*--shard=\d+\/\d+/.test(l));
    const unguarded = shardCommands.filter(
      (l) => !(l.includes('--fail-if-no-match') && /--filter @delfrance\/web(?![\w-])/.test(l)),
    );
    expect(
      unguarded,
      [
        `${CI} has a shard command that is not pinned to a matching package.`,
        '',
        'Each must contain BOTH `--fail-if-no-match` and `@delfrance/web`:',
        '',
        '  pnpm --fail-if-no-match --filter @delfrance/web exec vitest run --shard=i/N',
        '',
        'Without the flag `pnpm --filter <unknown>` exits 0 having run nothing —',
        'verified on pnpm 11.2.2 for a bad package name AND a missing script. A rename',
        'would leave these jobs green over an empty file set, which is the exact silent',
        'pass this file exists to eliminate.',
        '',
        ...unguarded.map((l) => `  - ${l.trim()}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 5d. A sharded e2e lane is a PARTITION, and each shard is ISOLATED.
  // ------------------------------------------------------------------
  it('every sharded e2e lane partitions its suite and scopes each shard', () => {
    const shardedLanes = [];
    const declaresShard = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const source = read(file);
      const jobs = jobBlocks(source);
      // `shard:`/`run_slot:` are inputs to the reusable engine, so they appear
      // only in a caller that actually shards. A lane with none is unsharded and
      // has nothing to check here.
      //
      // ⚠️ Detection is deliberately LOOSER than parsing: any `shard:` key at
      // all marks the lane sharded, and an unparseable VALUE then fails below
      // rather than silently taking the `continue`. Matching on the numeric
      // value alone made this whole block vacuous — quoting the value
      // (`shard: '1/2'`, the ordinary reflex for a YAML scalar containing `/`)
      // is semantically identical to Actions but invisible to that regex, so
      // every lane fell through and (a)–(e) evaporated with the test still
      // green. Same anti-vacuity lesson as 5c's `(a0)`.
      const sharded = Object.keys(jobs).filter((id) => /^\s+shard\s*:/m.test(jobs[id]));
      if (sharded.length > 0) declaresShard.push(file);
      if (sharded.length === 0) continue;
      shardedLanes.push(file);

      // (a) Anti-vacuity: one shard job is not a partition, it is a typo that
      //     silently drops the rest of the suite.
      expect(
        sharded.length,
        `${file} declares a single \`shard:\` job. One shard of N runs 1/N of the suite and reports green.`,
      ).toBeGreaterThanOrEqual(2);

      const specs = sharded.map((id) => {
        const block = jobs[id];
        // Quotes optional: `shard: 1/2` and `shard: '1/2'` are the same value.
        const shard = /^\s+shard\s*:\s*['"]?(\d+)\/(\d+)['"]?\s*$/m.exec(block);
        expect(
          shard,
          `${file} → \`${id}\` declares a \`shard:\` this scanner cannot parse. Fix the ` +
            'value or widen the pattern — do NOT let it fall through, or every check below ' +
            'passes over nothing.',
        ).not.toBeNull();
        return {
          id,
          i: Number(shard[1]),
          n: Number(shard[2]),
          slot: (/^\s+run_slot\s*:\s*'?(\w*)'?/m.exec(block) ?? [])[1],
          slug: (/^\s+slug\s*:\s*(\S+)/m.exec(block) ?? [])[1],
          projects: (/^\s+projects\s*:\s*(.+)$/m.exec(block) ?? [])[1]?.trim(),
        };
      });

      // (b) One denominator, and numerators exactly 1..N each once. Playwright
      //     shards whole test GROUPS, so a missing numerator means those specs
      //     run in NO job while every job still reports green — the same silent
      //     hole as ci.yml's vitest shards (5c).
      const ns = [...new Set(specs.map((x) => x.n))];
      expect(ns, `${file} mixes shard denominators: ${ns.join(', ')}.`).toHaveLength(1);
      expect(
        specs.map((x) => x.i).sort((a, b) => a - b),
        [
          `${file}'s shard set is not a partition of 1..${ns[0]}.`,
          '',
          'Found: ' + specs.map((x) => `${x.id} -> ${x.i}/${x.n}`).join(', '),
          '',
          'A missing numerator means those specs run in NO job. Both jobs still go',
          'green, and the gate certifies a lane that never executed half its suite.',
        ].join('\n'),
      ).toEqual(Array.from({ length: ns[0] }, (_, k) => k + 1));

      // (c) ⭐ THE isolation invariant. Two shard jobs of ONE workflow run share
      //     GITHUB_RUN_ID, GITHUB_WORKFLOW and GITHUB_REF, which is every input
      //     the fixture-isolation keys are built from. `run_slot` (E2E_RUN_SLOT)
      //     is the only thing separating them. Omit it on one job, or repeat a
      //     value, and the two jobs sweep each other's LIVE fixtures and delete
      //     the shared ephemeral auth user MID-SUITE. Nothing at runtime reports
      //     that: both jobs simply start failing on missing fixtures, which reads
      //     as flake. See `e2eRunSlot` in tools/test-fixtures/src/admin.ts.
      const slots = specs.map((x) => x.slot);
      expect(
        slots.filter((v) => !/^\d+$/.test(v ?? '')),
        [
          `${file} has a sharded job with a missing or non-numeric \`run_slot:\`.`,
          '',
          'Every sharded job MUST declare distinct digits. Without it the shards',
          "share every fixture key and delete each other's live staging fixtures.",
        ].join('\n'),
      ).toEqual([]);
      expect(
        new Set(slots).size,
        `${file} reuses a \`run_slot:\` across shards (${slots.join(', ')}) — that is the same as having none.`,
      ).toBe(specs.length);

      // (c2) Every shard must be handed the IDENTICAL test selection. Playwright
      //      computes `--shard=i/N` over whatever the projects resolve to, so two
      //      shards given different `projects:` partition different corpora —
      //      specs fall out of both halves, or run in both. Tempting to get wrong:
      //      trimming a project from one shard to skip a build only it needs
      //      silently reshapes the partition.
      const selections = [...new Set(specs.map((x) => x.projects))];
      expect(
        selections,
        [
          `${file}'s shard jobs disagree about \`projects:\`: ${selections.join(' | ')}.`,
          '',
          '`--shard=i/N` partitions the selection it is given. Two different',
          'selections are two different partitions, so specs run twice or never.',
        ].join('\n'),
      ).toHaveLength(1);

      // (d) Distinct `slug`, or the shards' upload-artifact steps collide and one
      //     report silently overwrites the other.
      const slugs = specs.map((x) => x.slug);
      expect(
        new Set(slugs).size,
        `${file} reuses a \`slug:\` across shards (${slugs.join(', ')}); the report artifacts would collide.`,
      ).toBe(specs.length);

      // (e) Every shard is certified. Covered generally by assertion 8, pinned
      //     here too because a partition certified only in part is the whole
      //     hazard this block exists for.
      expect(
        sharded.filter((id) => !lane.jobs.some((j) => j.id === id)),
        `${file} has shard jobs its gate does not certify.`,
      ).toEqual([]);
    }

    // (f) ⭐ Anti-vacuity for the LOOP itself, mirroring 5c's `(a0)`. Everything
    //     above lives under a `continue`, so if detection ever stops matching,
    //     every lane skips and this test passes having asserted NOTHING — while
    //     the isolation invariant it exists to pin goes unguarded. Nothing at
    //     runtime can see that, which is the same property the block is about.
    expect(
      declaresShard,
      [
        'No lane was detected as sharded, so 5d asserted nothing.',
        '',
        'Either sharding was removed from every lane — in which case delete this',
        "assertion deliberately, along with the lane's shard jobs — or the `shard:`",
        'detection stopped matching and this whole block is now vacuous.',
      ].join('\n'),
    ).not.toEqual([]);
    expect(
      shardedLanes,
      'a lane declares `shard:` but produced no shard jobs — detection and parsing disagree.',
    ).toEqual(declaresShard);
  });

  // ------------------------------------------------------------------
  // 5e. A `grep` carve-out and the jobs it is cut from are a PARTITION.
  // ------------------------------------------------------------------
  it('a grep carve-out is excluded from every sibling job by the identical pattern', () => {
    // WHY THIS EXISTS. `--shard` balances by test COUNT, so one spec that is a
    // fifth of a lane's test time makes its shard the lane's wall clock
    // (e2e-emulator: 9.9 min against 4.2, run 52583602002). The fix is a job that
    // runs ONLY that spec (`grep: R`) while every other job of the same selection
    // excludes it (`grep_invert: R`). With the SAME R the two halves are a
    // partition whatever R matches. With two different values, or a sibling that
    // forgot `grep_invert`, a spec runs twice — or, the silent one, in NO job
    // while every job reports green.
    const value = (block, key) => {
      const hit = new RegExp(`^\\s+${key}\\s*:\\s*(.+?)\\s*$`, 'm').exec(stripComments(block));
      return hit ? hit[1].replace(/^['"]|['"]$/g, '') : undefined;
    };
    const specFiles = findByPathspec(':(glob)apps/web/e2e/**/*.spec.ts').map((p) =>
      p.split('/').pop(),
    );
    expect(
      specFiles.length,
      'Found no e2e spec files — the pathspec has rotted and (d) below would compare against nothing.',
    ).toBeGreaterThan(10);

    const carvedLanes = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const jobs = jobBlocks(read(file));
      const ids = Object.keys(jobs);
      const carved = ids.filter((id) => value(jobs[id], 'grep') !== undefined);
      const inverted = ids.filter((id) => value(jobs[id], 'grep_invert') !== undefined);
      if (carved.length === 0 && inverted.length === 0) continue;
      carvedLanes.push(file);

      // (a) ONE pattern, on both sides. Two patterns are two partitions.
      const patterns = [
        ...new Set([
          ...carved.map((id) => value(jobs[id], 'grep')),
          ...inverted.map((id) => value(jobs[id], 'grep_invert')),
        ]),
      ];
      expect(
        patterns,
        [
          `${file} uses more than one \`grep\`/\`grep_invert\` pattern: ${patterns.join(' | ')}.`,
          '',
          'The carve-out job and the jobs it is cut from must name the IDENTICAL',
          'pattern. Anything else and a spec runs twice, or in no job at all.',
        ].join('\n'),
      ).toHaveLength(1);

      // (b) Exactly one job runs the carved part, and it is nothing but that:
      //     no `shard:` (a shard of 4 tests drops three of them) and no
      //     `grep_invert` (which would cancel its own selection).
      expect(carved, `${file} must have exactly one \`grep:\` job, found: ${carved}`).toHaveLength(
        1,
      );
      const [only] = carved;
      expect(
        ['shard', 'grep_invert'].filter((key) => value(jobs[only], key) !== undefined),
        `${file} → \`${only}\` carries \`grep:\` together with a key that reshapes its selection.`,
      ).toEqual([]);

      // (c) ⭐ EVERY other job handed the same `projects:` excludes the pattern.
      //     This is the half that fails silently: a sibling without
      //     `grep_invert` is harmless (the spec runs twice), but a carve-out
      //     whose siblings exclude a DIFFERENT set is how a spec runs nowhere —
      //     and (a) only sees that if every sibling declares one at all.
      const selection = value(jobs[only], 'projects');
      expect(selection, `${file} → \`${only}\` declares no \`projects:\``).toBeDefined();
      const siblings = ids.filter((id) => id !== only && value(jobs[id], 'projects') === selection);
      expect(
        siblings.length,
        `${file} → \`${only}\` carves a pattern out of \`${selection}\`, but no other job runs that selection: the rest of it runs NOWHERE.`,
      ).toBeGreaterThan(0);
      expect(
        siblings.filter((id) => value(jobs[id], 'grep_invert') !== patterns[0]),
        `${file}: these jobs run \`${selection}\` without \`grep_invert: ${patterns[0]}\`, so they do not complement \`${only}\`.`,
      ).toEqual([]);
      expect(
        inverted.filter((id) => !siblings.includes(id)),
        `${file}: these jobs carry \`grep_invert\` but run a different \`projects:\` than \`${only}\`, so nothing runs what they exclude.`,
      ).toEqual([]);

      // (d) Anti-vacuity for the pattern: it must name a spec that exists.
      //     Playwright matches it against "<project> <file> <describe…> <title>";
      //     a run that matches nothing fails ("No tests found"), but only once
      //     it runs — this says so at review time, and catches a renamed spec.
      const pattern = new RegExp(patterns[0]);
      expect(
        specFiles.filter((name) => pattern.test(name)),
        `${file}: \`grep: ${patterns[0]}\` matches no spec file under apps/web/e2e — was the spec renamed?`,
      ).not.toEqual([]);

      // (e) The carve-out job is isolated and certified like any shard: its own
      //     numeric `run_slot` and `slug`, and a row in the gate.
      const slots = [only, ...siblings].map((id) => value(jobs[id], 'run_slot'));
      const slugs = [only, ...siblings].map((id) => value(jobs[id], 'slug'));
      expect(
        slots.filter((v) => !/^\d+$/.test(v ?? '')),
        `${file}: a job of the carved partition has a missing or non-numeric \`run_slot:\`.`,
      ).toEqual([]);
      expect(new Set(slots).size, `${file} reuses a \`run_slot:\`: ${slots.join(', ')}`).toBe(
        slots.length,
      );
      expect(new Set(slugs).size, `${file} reuses a \`slug:\`: ${slugs.join(', ')}`).toBe(
        slugs.length,
      );
      expect(
        lane.jobs.some((j) => j.id === only),
        `${file} → \`${only}\` is not certified by the gate (missing from LANES).`,
      ).toBe(true);
    }

    // (f) The engine must hand each input to the flag of the SAME name. Swap
    //     them and the carve-out job runs everything BUT its spec while the
    //     siblings still exclude it: the spec runs nowhere, all jobs green.
    const engine = stripComments(read('.github/workflows/e2e-reusable.yml'));
    for (const line of [
      'E2E_GREP: ${{ inputs.grep }}',
      'E2E_GREP_INVERT: ${{ inputs.grep_invert }}',
      'if [ -n "$E2E_GREP" ]; then args+=("--grep=$E2E_GREP"); fi',
      'if [ -n "$E2E_GREP_INVERT" ]; then args+=("--grep-invert=$E2E_GREP_INVERT"); fi',
    ]) {
      expect(
        engine.includes(line),
        `e2e-reusable.yml no longer contains \`${line}\` — a \`grep\`/\`grep_invert\` input is dropped or crossed.`,
      ).toBe(true);
    }

    // (g) Anti-vacuity for the loop, as in 5d (f).
    expect(
      carvedLanes,
      [
        'No lane declares a `grep:` carve-out, so 5e asserted nothing.',
        '',
        'Either the carve-out was removed on purpose — then delete this assertion —',
        'or the `grep:` detection stopped matching and this block is vacuous.',
      ].join('\n'),
    ).not.toEqual([]);
  });

  // ------------------------------------------------------------------
  // 6. The engine stays an engine.
  // ------------------------------------------------------------------
  it('the reusable engine declares no gate and stays workflow_call-only', () => {
    const REUSABLE = '.github/workflows/e2e-reusable.yml';
    const source = read(REUSABLE);

    expect(
      Object.keys(jobBlocks(source)),
      [
        `${REUSABLE} must not declare a \`gate\` job.`,
        '',
        'A job inside a reusable workflow publishes as "<caller job id> / <job id>",',
        'so both staging callers would emit an identically-named check. Worse, the',
        "fork guard and the scope guard both sit on the CALLER's job — when that is",
        'skipped the reusable contributes no jobs at all, so a gate in here would',
        'vanish in exactly the cases it exists to report on.',
      ].join('\n'),
    ).not.toContain('gate');

    const { body } = topBlock(source, 'on');
    expect(body.some((l) => /^\s+workflow_call\s*:/.test(l))).toBe(true);
    expect(
      body.filter((l) => /^\s+(pull_request|push)\s*:/.test(l)),
      `${REUSABLE} gained a \`pull_request\`/\`push\` trigger — that would make it a ` +
        'gateless entry lane, which assertions 2-5 do not cover.',
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 7. Every Playwright project is claimed by exactly one lane.
  // ------------------------------------------------------------------
  it('every Playwright project is run by exactly one lane', () => {
    const config = read('apps/web/playwright.config.ts');
    const declared = [...config.matchAll(/^\s+name:\s*'([^']+)',\s*$/gm)].map((m) => m[1]);

    expect(
      declared.length,
      'Parsed no Playwright projects out of apps/web/playwright.config.ts — the ' +
        'regex here has rotted and this assertion now checks nothing.',
    ).toBeGreaterThan(3);

    /**
     * `local-perf` is the opt-in 1000-item checkout perf harness, added to the
     * project list only under `CHECKOUT_PERF=1`. CI gates the scan ALGORITHM
     * instead, via `checkoutEngine.perf.test.ts` in `@delfrance/schemas`.
     */
    const NOT_IN_CI = new Set(['local-perf']);

    const wired = new Set();
    for (const file of [...Object.keys(LANES), '.github/workflows/e2e-reusable.yml']) {
      const source = read(file);
      for (const m of source.matchAll(/^\s+projects:\s*(.+?)\s*$/gm)) {
        m[1]
          .split(/\s+/)
          .filter(Boolean)
          .forEach((p) => wired.add(p));
      }
      for (const m of source.matchAll(/--project=([A-Za-z0-9_-]+)/g)) wired.add(m[1]);
    }

    const orphans = declared.filter((p) => !NOT_IN_CI.has(p) && !wired.has(p));

    expect(
      orphans,
      [
        'A Playwright project exists that no CI lane runs.',
        '',
        'Every lane would look green while these specs were never executed. The',
        'project name is the only thing wiring a spec file to a lane, so an unwired',
        'project is silently dead coverage.',
        '',
        ...orphans.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 8. Every suite job is covered by the gate.
  // ------------------------------------------------------------------
  it('no lane has a suite job the gate does not certify', () => {
    const offenders = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const known = new Set(lane.jobs.map((j) => j.id));
      for (const id of Object.keys(jobBlocks(read(file)))) {
        if (id === 'changes' || id === 'gate' || id.startsWith('report-')) continue;
        if (!known.has(id)) offenders.push(`${file} → \`${id}\` is in no gate manifest`);
      }
    }

    expect(
      offenders,
      [
        'A lane gained a job that its gate does not certify.',
        '',
        'This is the multi-job trap: the gate keeps reporting green off the jobs it',
        'does know about, while the new one could be failing. The pinned check would',
        'then certify a lane it no longer covers.',
        '',
        "Add it to that lane's `jobs:` list here AND to the gate's `JOBS:` manifest,",
        'or name it `report-*` if it is a reporter (reporters are skipped on every',
        'green run and must never be certified — see assertion 12).',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 9. Manifest ↔ published names ↔ declared classes all agree.
  // ------------------------------------------------------------------
  it('each gate manifest matches the jobs it certifies, by name and class', () => {
    const offenders = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const jobs = jobBlocks(read(file));
      const gate = jobs.gate ?? '';
      for (const job of lane.jobs) {
        // The published name must match what the manifest quotes: the gate finds
        // jobs through the jobs API BY NAME, so a rename here is a runtime red.
        if (jobs[job.id] !== undefined) {
          const published = checkName(job.id, jobs[job.id]);
          // Reusable-call jobs publish as `<caller id> / <called id>`; the manifest
          // carries that composed string, which cannot be derived from this file.
          const composed = job.check.includes(' / ');
          if (!composed && published !== job.check) {
            offenders.push(
              `${file} → \`${job.id}\` publishes ${JSON.stringify(published)}, manifest says ${JSON.stringify(job.check)}`,
            );
          }
        }
        // Two gate shapes exist on purpose, and the split is by JOB COUNT, not by
        // lane family: a multi-job gate carries a `JOBS:` manifest, a single-job
        // gate names its one job in `E2E_JOB_NAME`. The four domain lanes,
        // e2e-vendas (sharded in two) and e2e-emulator (sharded in four) are
        // manifest-shaped; e2e-cadastros is single-job. Unifying the two shapes is a deliberate
        // follow-up. Either way the invariant is the same: the gate must look the
        // job up by the name that job actually publishes.
        if (gate.includes('JOBS: |')) {
          if (!gate.includes(`|${job.class}|${job.check}`)) {
            offenders.push(
              `${file} → manifest row missing or changed for \`${job.check}\` (${job.class})`,
            );
          }
        } else if (!gate.includes(`E2E_JOB_NAME: ${job.check}`)) {
          offenders.push(
            `${file} → single-job gate does not declare \`E2E_JOB_NAME: ${job.check}\``,
          );
        }
      }
    }

    // ci-nfe's Consumo Indevido shield locates nfe-live by EXACT name through the
    // jobs API. It used to use a substring regex, which would have failed silently
    // on rename — the 🛡️ comment would simply never appear again.
    const nfe = read('.github/workflows/ci-nfe.yml');
    const liveName = LANES['.github/workflows/ci-nfe.yml'].jobs[1].check;
    const shieldRefs = (nfe.match(/LIVE_JOB_NAME:\s*(.+)/g) ?? []).map((l) =>
      l.replace(/^LIVE_JOB_NAME:\s*/, '').trim(),
    );
    if (shieldRefs.length !== 2 || shieldRefs.some((r) => r !== liveName)) {
      offenders.push(
        `ci-nfe.yml → LIVE_JOB_NAME must appear twice and equal ${JSON.stringify(liveName)}; found ${JSON.stringify(shieldRefs)}`,
      );
    }
    // Comment lines are excluded: the file deliberately quotes the old broken form
    // in a ⚠️ note explaining why it was replaced.
    const liveCode = nfe
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    if (/select\(\.name \| test\(/.test(liveCode)) {
      offenders.push(
        'ci-nfe.yml → a substring `test()` job lookup is back; it fails SILENTLY on rename',
      );
    }

    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 9b. claude-code-review.yml's report-token-expired locates `review` by
  //     EXACT name too — same silent-rename hazard as ci-nfe's shield above.
  //     That file is UNGATED (no `pull_request` trigger to gate), so
  //     assertion 9's LANES loop never looks at it — this pins it separately.
  // ------------------------------------------------------------------
  it('claude-code-review.yml pins REVIEW_JOB_NAME to the published name of the review job', () => {
    const offenders = [];
    const file = '.github/workflows/claude-code-review.yml';
    const body = read(file);
    const jobs = jobBlocks(body);
    const reviewName = checkName('review', jobs.review ?? '');
    const refs = (body.match(/REVIEW_JOB_NAME:\s*(.+)/g) ?? []).map((l) =>
      l.replace(/^REVIEW_JOB_NAME:\s*/, '').trim(),
    );
    if (refs.length !== 1 || refs.some((r) => r !== reviewName)) {
      offenders.push(
        `${file} → REVIEW_JOB_NAME must appear once and equal ${JSON.stringify(reviewName)}; found ${JSON.stringify(refs)}`,
      );
    }
    expect(
      offenders,
      [
        ...offenders,
        '',
        'report-token-expired locates the review job by EXACT name through the jobs',
        'API. Giving `review` a `name:` override, or renaming the job id, makes that',
        'lookup match nothing — job_id comes back empty, the step exits 0, and the',
        'expired-token diagnostic silently stops firing. Same failure class as',
        "ci-nfe.yml's LIVE_JOB_NAME pin above; update REVIEW_JOB_NAME in the same change.",
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 10. Guard wiring does not drift.
  // ------------------------------------------------------------------
  it('every optional job references the output backing each guard it claims', () => {
    const BACKING = {
      live_enabled: 'needs.changes.outputs.live_enabled',
      live_scope: 'needs.changes.outputs.run_live',
      not_fork: 'head.repo.fork',
    };
    const offenders = [];
    for (const [file, lane] of Object.entries(LANES)) {
      const jobs = jobBlocks(read(file));
      const laneJobIds = new Set(lane.jobs.map((j) => j.id));
      for (const job of lane.jobs) {
        const body = jobs[job.id];
        if (body === undefined) continue;

        // A job must be scope-gated, but there are two legitimate ways.
        //
        // ⚠️ Downstream jobs inherit it TRANSITIVELY and must NOT be given an
        // explicit `if:`. A job-level `if:` REPLACES the implicit `success()`, so
        // adding `if: needs.changes.outputs.run_e2e == 'true'` to `rules-emulator`
        // would make it run even when `rules-offline` FAILED. GitHub already skips
        // a job whose `needs` were skipped, so depending on a scope-gated job in the
        // same lane is both sufficient and strictly safer.
        const needs = body.match(/needs\s*:\s*\[([^\]]*)\]|needs\s*:\s*(\S+)/)?.[0] ?? '';
        const dependsOnGatedSibling = [...laneJobIds].some(
          (id) => id !== job.id && new RegExp(`\\b${id}\\b`).test(needs),
        );
        if (!body.includes('needs.changes.outputs.run_e2e') && !dependsOnGatedSibling) {
          offenders.push(`${file} → \`${job.id}\` does not gate on the scope verdict`);
        }
        const claimed = job.class.startsWith('optional:')
          ? job.class.slice('optional:'.length).split('+')
          : [];

        // Direction 1 — every guard the job CLAIMS must actually be read.
        for (const g of claimed) {
          const backing = BACKING[g];
          if (!backing) {
            offenders.push(`${file} → \`${job.id}\` claims unknown guard \`${g}\``);
          } else if (!body.includes(backing)) {
            offenders.push(
              `${file} → \`${job.id}\` claims guard \`${g}\` but never reads \`${backing}\``,
            );
          }
        }

        // Direction 2 — and nothing the `if:` READS may be un-declared.
        //
        // Without this the check is one-way: appending
        // `&& github.actor != 'dependabot[bot]'` to a suite job would pass here and
        // only surface at runtime, as an "unexplained skip" red. That failure is
        // safe but late, and the message below promises commit-time detection.
        //
        // Extract the job's own `if:` (block or inline) and require every
        // `needs.changes.outputs.*` / `github.*` operand in it to be either the
        // scope verdict, the dispatch escape, or the backing of a DECLARED guard.
        const ifBlock =
          body.match(/^\s{4}if\s*:\s*>-?\s*\n((?:\s{6}.*\n)+)/m)?.[1] ??
          body.match(/^\s{4}if\s*:\s*(.+)$/m)?.[1] ??
          '';
        const ALWAYS_ALLOWED = [
          'needs.changes.outputs.run_e2e', // the scope verdict
          'github.event_name', // the workflow_dispatch escape hatch
        ];
        const allowed = [...ALWAYS_ALLOWED, ...claimed.map((g) => BACKING[g]).filter(Boolean)];
        // `readsFork` without `optional:not_fork` is the e2e lanes' deliberate
        // asymmetry: the job DOES skip on a fork, but the gate treats that skip as
        // RED rather than excusing it, because the staging suite is the only
        // verification of that code. The operand is legitimate; the guard is not.
        if (job.readsFork) allowed.push(BACKING.not_fork);
        const operands = [
          ...ifBlock.matchAll(/needs\.changes\.outputs\.[A-Za-z0-9_]+|github\.[A-Za-z0-9_.]+/g),
        ].map((m) => m[0]);
        for (const op of new Set(operands)) {
          if (!allowed.some((a) => op === a || op.endsWith(a) || a.endsWith(op))) {
            offenders.push(
              `${file} → \`${job.id}\` reads \`${op}\` in its \`if:\`, which no declared guard covers`,
            );
          }
        }
      }
    }

    expect(
      offenders,
      [
        "A job's `if:` and the gate's guard vocabulary have drifted apart.",
        '',
        'The gate re-derives the predicate that should have caused a skip. If a job',
        'can skip for a reason no guard covers, the gate reds an "unexplained skip" —',
        'correct, but only discovered at runtime. This catches it at commit time.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 11. Triggers.
  // ------------------------------------------------------------------
  it('every lane implements the complete codex push and PR trigger contract', () => {
    const CI = '.github/workflows/ci.yml';
    const workflows = [CI, ...Object.keys(LANES)];
    const e2e = new Set([
      '.github/workflows/e2e-cadastros.yml',
      '.github/workflows/e2e-vendas.yml',
      '.github/workflows/e2e-emulator.yml',
    ]);
    const expectedPrBranches = [
      'master',
      'main',
      'production',
      'claude/**',
      'codex/**',
      'feat/**',
      'fix/**',
    ];
    const expectedPushBranches = ['master', 'main', 'codex/**'];
    const expectedConcurrency =
      'group: ${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.head.repo.full_name || github.repository }}-${{ github.head_ref || github.ref_name }}';
    const offenders = [];
    for (const file of workflows) {
      const source = read(file);
      const pr = onSubBlock(source, 'pull_request');
      const prBranches = yamlListUnder(pr ?? [], 'branches');
      if (JSON.stringify(prBranches) !== JSON.stringify(expectedPrBranches)) {
        offenders.push(
          `${file} → pull_request branches are ${JSON.stringify(prBranches)}, expected ${JSON.stringify(expectedPrBranches)}`,
        );
      }

      const push = onSubBlock(source, 'push');
      const pushBranches = yamlListUnder(push ?? [], 'branches');
      if (e2e.has(file)) {
        if (JSON.stringify(pushBranches) !== JSON.stringify(['codex/**'])) {
          offenders.push(
            `${file} → E2E push branches are ${JSON.stringify(pushBranches)}, expected ["codex/**"]`,
          );
        }
        if ((push ?? []).some((l) => /^\s+paths(-ignore)?\s*:/.test(l))) {
          offenders.push(`${file} → Codex E2E push must stay unfiltered`);
        }
      } else if (JSON.stringify(pushBranches) !== JSON.stringify(expectedPushBranches)) {
        offenders.push(
          `${file} → push branches are ${JSON.stringify(pushBranches)}, expected ${JSON.stringify(expectedPushBranches)}`,
        );
      }

      const isDomain = file !== CI && file.includes('/ci-');
      if (isDomain && !(push ?? []).some((l) => /^\s+paths\s*:/.test(l))) {
        offenders.push(`${file} → domain lane's \`push:\` lost its \`paths:\``);
      }
      if (file === CI && (push ?? []).some((l) => /^\s+paths(-ignore)?\s*:/.test(l))) {
        offenders.push(`${file} → full-graph CI push gained a path filter`);
      }

      const concurrency = topBlock(source, 'concurrency').body.map((line) => line.trim());
      if (!concurrency.includes(expectedConcurrency)) {
        offenders.push(
          `${file} → concurrency does not isolate event while grouping by source repo + branch`,
        );
      }
      if (!concurrency.includes('cancel-in-progress: true')) {
        offenders.push(`${file} → concurrency no longer makes the newest event win`);
      }

      if (e2e.has(file)) {
        const jobs = jobBlocks(source);
        for (const job of LANES[file].jobs) {
          const body = jobs[job.id] ?? '';
          if (!job.readsFork) {
            if (body.includes('github.event.pull_request.head.repo.fork')) {
              offenders.push(
                `${file} → \`${job.id}\` restricts the credential-free suite on forks`,
              );
            }
            continue;
          }
          if (!body.includes("github.event_name != 'pull_request'")) {
            offenders.push(`${file} → \`${job.id}\` does not explicitly allow push/dispatch`);
          }
          if (!body.includes('github.event.pull_request.head.repo.fork == false')) {
            offenders.push(`${file} → \`${job.id}\` lost its fork-PR guard`);
          }
        }
      }
    }

    expect(
      offenders,
      [
        'A lane trigger or concurrency key changed in a way the design depends on.',
        '',
        'Every lane accepts the complete PR-base list, including codex/** for stacked',
        'PRs. CI and domain lanes run on main/master/codex pushes; domain paths remain',
        'the pre-run cost boundary. E2E runs unfiltered on codex pushes only.',
        '',
        'Concurrency keeps push and PR separate because cancelled checks on their',
        'shared SHA block the PR even when the other event passes. Newer runs still',
        'cancel older runs of the same event and branch, while forks remain distinct.',
        'The staging E2E jobs explicitly allow non-PR events but must continue',
        'rejecting fork PRs that cannot read secrets.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('a codex push cannot force the live NFe suite', () => {
    const NFE = '.github/workflows/ci-nfe.yml';
    const changes = jobBlocks(read(NFE)).changes ?? '';

    expect(changes, `${NFE} no longer has an explicit non-PR decision for the live suite.`).toMatch(
      /if \[ "\$GITHUB_EVENT_NAME" != "pull_request" \]; then/,
    );
    expect(
      changes,
      `${NFE} must force live only for workflow_dispatch and main/master pushes.`,
    ).toMatch(/workflow_dispatch:\*\|push:main\|push:master\)[\s\S]*?FORCE_LIVE=true[\s\S]*?;;/);
    expect(
      changes,
      [
        `${NFE} must keep codex pushes on the offline lane.`,
        '',
        'A codex push has no PR file list for `--only-paths`. Forcing live here',
        'emits at rate-limited SEFAZ homologação for workflow and lockfile changes',
        'that the PR path deliberately excludes.',
      ].join('\n'),
    ).toMatch(/push:codex\/\*\)[\s\S]*?FORCE_LIVE=false[\s\S]*?LIVE_WHY=[\s\S]*?;;/);
    expect(
      changes.match(/push:codex\/\*\)[\s\S]*?;;/)?.[0] ?? '',
      `${NFE}'s codex-push branch must never set FORCE_LIVE=true.`,
    ).not.toContain('FORCE_LIVE=true');
  });

  // ------------------------------------------------------------------
  // 12. The gate never certifies a reporter.
  // ------------------------------------------------------------------
  it('no gate needs a report-* job', () => {
    const offenders = [];
    for (const file of Object.keys(LANES)) {
      const gate = jobBlocks(read(file)).gate ?? '';
      const needs = gate.match(/needs\s*:\s*\[([^\]]*)\]/)?.[1] ?? '';
      for (const id of needs.split(',').map((s) => s.trim())) {
        if (id.startsWith('report-')) offenders.push(`${file} → gate needs \`${id}\``);
      }
    }

    expect(
      offenders,
      [
        'A gate depends on a reporter job.',
        '',
        'A `report-*` job is `skipped` on every green run. Needing it makes the gate',
        'either certify a skipped job or go permanently red — both useless.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 13. A scope step can never kill its own lane.
  // ------------------------------------------------------------------
  it('every scope invocation degrades to a verdict instead of failing the job', () => {
    const all = [];
    for (const file of findByPathspec(':(glob).github/workflows/*.y*ml').sort()) {
      for (const inv of scopeInvocations(read(file))) all.push({ file, ...inv });
    }

    // Anti-vacuity. Eight lanes, nine invocations (ci-nfe.yml runs the decider
    // twice: once for the lane, once for the live suite). A scanner that silently
    // matched nothing would make every check below pass over an empty list.
    expect(
      all.length,
      'Parsed no `e2e-affected.mjs` invocations out of .github/workflows — the ' +
        'scanner has rotted and this assertion now checks nothing.',
    ).toBeGreaterThanOrEqual(9);
    for (const file of Object.keys(LANES)) {
      expect(
        all.filter((a) => a.file === file).length,
        `${file} has no scope invocation — it cannot be deciding its own scope.`,
      ).toBeGreaterThan(0);
    }

    const offenders = [];
    for (const inv of all) {
      const where = `${inv.file}:${inv.line}`;

      if (!inv.guarded) {
        offenders.push(`${where} → bare invocation, not wrapped in \`if ! node …\``);
        continue;
      }
      if (!inv.fallback.includes('>> "$GITHUB_OUTPUT"')) {
        offenders.push(`${where} → the fallback writes no verdict to \`$GITHUB_OUTPUT\``);
        continue;
      }

      // The direction is derived from the MODE, never from the lane's name — the
      // same rule the script's own catch applies.
      const live = inv.command.includes('--only-paths');
      const wanted = live ? 'run_e2e=false' : 'run_e2e=true';
      const forbidden = live ? 'run_e2e=true' : 'run_e2e=false';

      if (!inv.fallback.includes(wanted)) {
        offenders.push(
          `${where} → ${live ? '`--only-paths`' : '`--roots`'} fallback must emit \`${wanted}\``,
        );
      }
      if (inv.fallback.includes(forbidden)) {
        offenders.push(`${where} → fallback also emits \`${forbidden}\`; the verdict is ambiguous`);
      }
    }

    expect(
      offenders,
      [
        'A scope step can fail its job instead of answering.',
        '',
        "⚠️ GitHub runs a pull_request's workflow YAML from the MERGE REF while every",
        'lane checks out `github.event.pull_request.head.sha`. The caller is therefore',
        'always at least as new as `.github/scripts/e2e-affected.mjs` and never older,',
        'so on any branch that predates the script `node` exits 1 with `Cannot find',
        'module` BEFORE the fail-safe inside the script can emit anything. The `changes`',
        'job dies, and the gate turns that into a red REQUIRED check that nothing but a',
        'rebase clears. Seen on runs 31719660542 and 31704153529.',
        '',
        'So wrap the invocation and emit the verdict yourself when it cannot run:',
        '',
        '  if ! node .github/scripts/e2e-affected.mjs \\',
        '         --roots … --files "…"',
        '  then',
        '    {',
        '      echo "run_e2e=true"',
        '      echo "reason=…(fail safe)…"',
        '    } >> "$GITHUB_OUTPUT"',
        '  fi',
        '',
        '⚠️ THE DIRECTION DEPENDS ON THE MODE, and only two exist. `--roots` degrades',
        'to `run_e2e=true`: a wrong skip ships unverified code. `--only-paths` degrades',
        'to `run_e2e=false`: it serves `nfe-live` alone, which emits test documents at',
        'SEFAZ homologacao against a rate-limited endpoint (cStat=656), and',
        'NFE_CI_LIVE_ENABLED is `true` on this repo. Copying the wrong fallback into',
        'the live step spends quota on a bug. See `decided()` in ci-nfe.yml, which',
        'takes the two verdicts as separate arguments for exactly this reason.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 14. Every workflow that verifies the TRUNK is wired to the red-main alert.
  // ------------------------------------------------------------------
  it('the main-red alert lists exactly the workflows that verify the trunk on push', () => {
    const ALERT = '.github/workflows/main-red-alert.yml';

    /**
     * Push-triggered workflows that verify NOTHING about this repo, with the
     * reason. Each is a self-referentially `paths:`-filtered bootstrap (its
     * `paths:` is its own file), so a failure there says something about the
     * agent harness, never that `main` is broken.
     */
    const NOT_TRUNK_VERIFIERS = {
      '.github/workflows/copilot-code-review.yml': 'Copilot review runner config',
    };

    /** The `name:` a workflow publishes — which is what `workflow_run` matches on. */
    const workflowName = (source) =>
      (source.match(/^name\s*:\s*(.+?)\s*$/m)?.[1] ?? '').replace(/^['"]|['"]$/g, '');

    const verifiers = [];
    for (const file of findByPathspec(':(glob).github/workflows/*.y*ml').sort()) {
      if (file === ALERT || NOT_TRUNK_VERIFIERS[file]) continue;
      const push = onSubBlock(read(file), 'push');
      if (push === null) continue;
      if (!(yamlListUnder(push, 'branches') ?? []).includes('main')) continue;
      verifiers.push(workflowName(read(file)));
    }

    // Anti-vacuity, both directions. Six workflows re-verify `main` after a merge
    // (ci.yml plus the five domain lanes); a scanner that matched none would make
    // the equality below pass over two empty lists.
    expect(
      verifiers.length,
      'Parsed no trunk-verifying workflows out of .github/workflows — the scanner ' +
        'here has rotted and this assertion now checks nothing.',
    ).toBeGreaterThanOrEqual(6);

    const listed = yamlListUnder(onSubBlock(read(ALERT), 'workflow_run') ?? [], 'workflows') ?? [];

    expect(
      listed.length,
      `Parsed no \`workflows:\` entries out of ${ALERT} — either the block moved or ` +
        'the parser here rotted, and this assertion now checks nothing.',
    ).toBeGreaterThan(0);

    expect(
      listed.sort(),
      [
        'The red-main alert no longer covers exactly the workflows that verify the trunk.',
        '',
        '⚠️ `workflow_run` matches by workflow NAME, with no fuzziness and no error when',
        "a name matches nothing. So renaming a lane's `name:`, or adding a lane with a",
        "`push:` trigger on `main`, silently leaves that lane's red trunk unreported —",
        'the exact "detected but never reported" defect this alert was built to remove',
        '(#1167: `ci.yml` caught the 2026-08-20 break in four minutes and told nobody,',
        'because its report job was `pull_request`-only).',
        '',
        `Fix the \`workflows:\` list in ${ALERT}, copying the \`name:\` verbatim —`,
        'em dash included.',
      ].join('\n'),
    ).toEqual([...verifiers].sort());

    // It must stay off the PR path: a `pull_request:` trigger here would make it a
    // gateless entry lane, which assertions 2-5 do not cover (they only walk LANES).
    expect(
      onSubBlock(read(ALERT), 'pull_request'),
      `${ALERT} gained a \`pull_request:\` trigger.`,
    ).toBeNull();
  });

  // ------------------------------------------------------------------
  // 15. The alerter's third-party carve-out tracks the lane manifests.
  // ------------------------------------------------------------------
  it('the alerter excuses exactly the live jobs, and recognises every gate and scope', () => {
    // A job classed `live_scope` / `live_enabled` is a suite that calls a THIRD
    // PARTY — SEFAZ homologação, the Melhor Envio sandbox. Both lanes run theirs on
    // every path-matching merge to `main`, because the `changes` job short-circuits
    // to run=true on non-PR events and ci-nfe.yml passes `true` for the live
    // verdict as well. So an outage there reds a `main` run without the trunk being
    // broken, and `main-red-alert.mjs` has to know which jobs those are.
    const live = [
      ...new Set(
        Object.values(LANES)
          .flatMap((lane) => lane.jobs)
          .filter((job) => /(?:^|:|\+)live_/.test(job.class))
          .map((job) => job.check),
      ),
    ];

    expect(
      live.length,
      'Parsed no live-classed jobs out of LANES — the class filter here has rotted ' +
        'and this assertion now checks nothing.',
    ).toBeGreaterThanOrEqual(2);

    expect(
      [...THIRD_PARTY_JOBS].sort(),
      [
        "`THIRD_PARTY_JOBS` in .github/scripts/main-red-alert.mjs and this file's lane",
        'manifests disagree about which suites call a third party.',
        '',
        'Too FEW entries and a SEFAZ or Melhor Envio outage opens a `🚨 main is red`',
        'issue about a trunk that is fine — the noise class that gets a label ignored.',
        'Too MANY and a genuinely broken suite is written off as someone else being',
        'down, which is the "reported to nobody" failure this alert exists to remove.',
      ].join('\n'),
    ).toEqual(live.sort());

    // The gate reds whenever a job it certifies fails, so a live failure always
    // arrives as `[<live job>, <gate>]`. The alerter drops derived jobs before
    // asking whether anything of ours failed — which only works if it recognises
    // every gate and scope this repo publishes...
    const derived = Object.values(LANES).flatMap((lane) => [lane.gate, lane.scope]);
    expect(derived.length).toBeGreaterThanOrEqual(14);
    expect(
      derived.filter((name) => !DERIVED_JOB.test(name)),
      '`DERIVED_JOB` in main-red-alert.mjs no longer matches every gate/scope name. ' +
        'An unrecognised gate counts as "something of ours failed", so a third-party ' +
        'outage would alert anyway.',
    ).toEqual([]);

    // ...and only those. A suite job swallowed by this regex would be dropped from
    // the decision, and a real failure could then read as an outage.
    const suites = Object.values(LANES).flatMap((lane) => lane.jobs.map((job) => job.check));
    expect(
      suites.filter((name) => DERIVED_JOB.test(name)),
      '`DERIVED_JOB` matches a SUITE job. It must only match reporters.',
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 16. No job runs an apt-backed browser install — the e2e jobs run in the
  //     Playwright image, where the system libraries are already there.
  // ------------------------------------------------------------------
  //
  // ⚠️ PROSE IS NOT AN INVOCATION, AND IT HIDES HERE IN TWO PLACES. `jobBlocks`
  // cannot know that a trailing comment block documents the NEXT job, so prose
  // lands in the previous job's body — and e2e-reusable.yml's container note and
  // its "do NOT add" warning both name `install-deps` in a
  // comment. Hence `stripComments` below. But a comment is not
  // the only prose: the retry loop used to `echo` a warning naming the very command
  // it wraps, and matching that line made this assertion pass while nothing real
  // was detected — the exact vacuous green the rot check underneath is meant to
  // catch, caught by it. So annotation and echo lines are excluded too.
  const APT_INSTALL = /playwright\s+install-deps\b|playwright\s+install\b[^\n]*--with-deps/;
  const PROSE = /(?:^|\s)echo\s|::(?:warning|error|notice)::/;
  /** Index of the first line of a job body that really runs an apt-backed install. */
  const aptInstallAt = (body) =>
    stripComments(body)
      .split('\n')
      .findIndex((line) => APT_INSTALL.test(line) && !PROSE.test(line));

  it('no job runs an apt-backed Playwright install', () => {
    // WHAT WENT WRONG, TWICE. `playwright install --with-deps`, and the
    // `install-deps` half it decomposes into, runs `sudo apt-get update && apt-get
    // install` on the host, so the job depends on every apt source on the runner.
    //
    //   - 2026-08-27: `apt-get update` exits 100 when ANY configured source
    //     fails, including one holding nothing it will install. Both
    //     packages.microsoft.com repos on the image answered 403 and reddened
    //     `E2E gate (emulator)` on PR #1306, while the 9 font packages Playwright
    //     installs sat on azure.archive.ubuntu.com and fetched fine. The fix
    //     then was a step that trimmed the apt sources to the Ubuntu archive.
    //   - 2026-11-11: every *.ubuntu.com name stopped resolving on the runners.
    //     apt paid a 20 s resolver timeout per file and per mirror, one attempt
    //     took 628 s instead of 12 s, and the retried attempts outlasted the job
    //     timeout. `E2E gate (emulator)` was CANCELLED twice, and the trim could
    //     not help, because the archive itself was the unreachable host.
    //
    // So the e2e lanes run inside `mcr.microsoft.com/playwright`, where the
    // libraries are pre-baked and no apt runs at all (the next assertion pins the
    // image). The last host install was copilot-setup-steps.yml. It could not
    // move, because Copilot ignores `container:`, so it was deleted on 2026-11-11
    // together with this repo's use of the Copilot cloud agent.
    //
    // ⚠️ WHY A TEST AND NOT JUST THE COMMENT IN A WORKFLOW. A new host install
    // fails nothing until the next 403 or DNS outage, which may be months out and
    // will read as an unrelated flake when it lands. Same class as
    // `apphosting-next-pinned`: a hazard whose return is otherwise silent. And an
    // empty result is exactly what a detector that stopped detecting would give,
    // so the positive control below drives `aptInstallAt` over both spellings.
    for (const run of [
      'pnpm --filter @delfrance/web exec playwright install-deps chromium',
      'npx playwright install --with-deps chromium',
    ]) {
      expect(aptInstallAt(`    steps:\n      - run: ${run}`), run).not.toBe(-1);
    }

    const exposed = [];
    for (const file of findByPathspec(':(glob).github/workflows/*.y*ml').sort()) {
      for (const [jobId, body] of Object.entries(jobBlocks(read(file)))) {
        if (aptInstallAt(body) !== -1) exposed.push(`${file}:${jobId}`);
      }
    }

    expect(
      exposed,
      [
        'A job runs an apt-backed Playwright install on the host.',
        '',
        'It now depends on every apt source on the runner image being reachable, and',
        'that has already cost a red required check (a 403 from an unrelated repo) and',
        'two CANCELLED ones (an Ubuntu archive DNS outage), none caused by the PR.',
        'Run the job in the Playwright image instead (see e2e-reusable.yml), where the',
        'system libraries are already there, and keep only `playwright install',
        'chromium`. If it truly cannot move, it needs the apt-source trim (in the git',
        'history of copilot-setup-steps.yml) and a `timeout` on every attempt.',
        '',
        ...exposed.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('the e2e jobs run in the Playwright image pinned to the lockfile, with no apt', () => {
    // The container is what replaced the trim + retried apt in the emulator lane,
    // so it is the thing to guard now. Two ways to lose it silently:
    //
    //   - Drop `container:` (or re-add `install-deps`) and the job is back on the
    //     Ubuntu archive. Nothing fails until the archive is next unreachable, and
    //     then the required gate is CANCELLED rather than red, which reads as
    //     infra noise. Inside the image apt adds nothing, trimmed or not: the
    //     libraries are already there. So a job in the image may not run apt AT ALL.
    //   - Bump @playwright/test without the tags. `Ensure Chromium` then downloads
    //     the new browser on every run, onto an image whose system libraries were
    //     built for the old one.
    //
    // ONE copy of the tag since e2e-emulator.yml became a caller of the engine
    // (it carried a second `container:` of its own while it was a single job).
    // A lane that grows its own browser job again adds its row here.
    const CONTAINER_JOBS = {
      '.github/workflows/e2e-reusable.yml': 'e2e',
    };

    /** The job-level `container` image, in either the string or the mapping form. */
    const containerImage = (source, jobId) => {
      const body = jobBlocks(source)[jobId];
      if (body === undefined) return null;
      const lines = stripComments(body)
        .split('\n')
        .filter((line) => line.trim());
      if (lines.length === 0) return null;
      const depth = (line) => line.match(/^ */)[0].length;
      const indent = Math.min(...lines.map(depth));
      const unquote = (value) =>
        value
          .replace(/\s+#.*$/, '')
          .trim()
          .replace(/^['"]|['"]$/g, '');
      const at = lines.findIndex((line) => new RegExp(`^ {${indent}}container\\s*:`).test(line));
      if (at === -1) return null;
      const inline = unquote(lines[at].replace(/^\s*container\s*:/, ''));
      if (inline) return inline;
      const block = [];
      for (const line of lines.slice(at + 1)) {
        if (depth(line) <= indent) break;
        block.push(line);
      }
      if (block.length === 0) return null;
      const child = depth(block[0]);
      const image = block.find((line) => new RegExp(`^ {${child}}image\\s*:`).test(line));
      return image ? unquote(image.replace(/^\s*image\s*:/, '')) : null;
    };

    /** The version an importer resolved for one dependency in pnpm-lock.yaml. */
    const lockedVersion = (lock, importer, dep) => {
      const lines = lock.split('\n');
      const start = lines.indexOf(`  ${importer}:`);
      if (start === -1) return null;
      for (let i = start + 1; i < lines.length && !/^ {0,2}\S/.test(lines[i]); i++) {
        if (lines[i].trim() !== `'${dep}':`) continue;
        for (let j = i + 1; j < lines.length && /^ {8}\S/.test(lines[j]); j++) {
          const m = lines[j].match(/^ {8}version:\s*([^\s(]+)/);
          if (m) return m[1];
        }
        return null;
      }
      return null;
    };

    const version = lockedVersion(read('pnpm-lock.yaml'), 'apps/web', '@playwright/test');
    expect(
      version,
      "Could not read apps/web's @playwright/test version out of pnpm-lock.yaml — " +
        'the parser has rotted, and the tag comparison below would compare nothing.',
    ).toMatch(/^\d+\.\d+\.\d+$/);
    const IMAGE = new RegExp(
      `^mcr\\.microsoft\\.com/playwright:v${version.replace(/\./g, '\\.')}-[a-z]+$`,
    );

    for (const [file, jobId] of Object.entries(CONTAINER_JOBS)) {
      const source = read(file);
      expect(jobBlocks(source)[jobId], `${file} no longer has a job \`${jobId}\``).toBeDefined();
      expect(
        containerImage(source, jobId),
        `${file}:${jobId} must run in mcr.microsoft.com/playwright:v${version}-<release>, ` +
          'the @playwright/test version pnpm-lock.yaml resolves for apps/web.',
      ).toMatch(IMAGE);
      expect(
        aptInstallAt(jobBlocks(source)[jobId]),
        `${file}:${jobId} runs inside the Playwright image, whose system libraries are ` +
          'pre-baked, and still runs an apt-backed Playwright install. Remove it: apt ' +
          'adds nothing there except a dependency on the Ubuntu archive being reachable.',
      ).toBe(-1);
    }

    // The scanners above, over decoys. The image must come from THIS job's
    // `container:`, not a comment, another job, a service or a step's env, and a
    // real install must still be seen through the prose around it.
    const fixture = (container) =>
      [
        'jobs:',
        '  another-job:',
        '    container: mcr.microsoft.com/playwright:v9.9.9-noble',
        '  e2e:',
        '    # container: mcr.microsoft.com/playwright:v9.9.9-noble',
        ...container,
        '    services:',
        '      db:',
        '        image: mcr.microsoft.com/playwright:v9.9.9-noble',
        '    steps:',
        '      - run: echo "never run playwright install-deps here"',
        '        env:',
        '          image: mcr.microsoft.com/playwright:v9.9.9-noble',
      ].join('\n');
    const mapping = [
      '    container:',
      '      image: "mcr.microsoft.com/playwright:v9.9.9-noble" # pinned',
      '      options: --ipc=host',
    ];
    expect(containerImage(fixture(mapping), 'e2e')).toBe(
      'mcr.microsoft.com/playwright:v9.9.9-noble',
    );
    expect(containerImage(fixture(['    container: node:22']), 'e2e')).toBe('node:22');
    expect(containerImage(fixture([]), 'e2e'), 'no container on the job').toBeNull();
    expect(
      containerImage(fixture(['    container:', '      options: --ipc=host']), 'e2e'),
      'a container with no image',
    ).toBeNull();
    expect(containerImage(fixture(mapping), 'missing-job')).toBeNull();
    expect(aptInstallAt(fixture(mapping)), 'echoed prose is not an install').toBe(-1);
    expect(
      aptInstallAt(`${fixture(mapping)}\n      - run: pnpm exec playwright install --with-deps`),
      'a real install after the prose',
    ).toBeGreaterThan(-1);

    // The lockfile reader, on the shape pnpm writes — including a peer suffix,
    // and a same-named dependency under ANOTHER importer that must not leak in.
    const lock = [
      'importers:',
      '  apps/other:',
      '    devDependencies:',
      "      '@playwright/test':",
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      '  apps/web:',
      '    devDependencies:',
      "      '@axe-core/playwright':",
      '        specifier: ^4.13.0',
      '        version: 4.13.0(playwright-core@1.60.0)',
      "      '@playwright/test':",
      '        specifier: ^1.60.0',
      '        version: 1.60.0(some-peer@2.0.0)',
      '  apps/zzz:',
      '    dependencies: {}',
    ].join('\n');
    expect(lockedVersion(lock, 'apps/web', '@playwright/test')).toBe('1.60.0');
    expect(lockedVersion(lock, 'apps/zzz', '@playwright/test')).toBeNull();
    expect(lockedVersion(lock, 'apps/none', '@playwright/test')).toBeNull();
  });

  // ------------------------------------------------------------------
  // 17. The job-existence cross-check absorbs API lag without forgiving
  //     anything.
  // ------------------------------------------------------------------
  it('every gate re-reads the jobs endpoint before refusing to certify', () => {
    // WHAT WENT WRONG. Every gate ends by asking
    // `repos/{repo}/actions/runs/{run_id}/jobs` whether each job it is about to
    // certify actually exists and concluded `success`. That is the anti-vacuity
    // lock: `needs.<job>.result` reports what the runner thinks, not that a job
    // of that name was ever real. But the endpoint is only EVENTUALLY consistent
    // with the run's own dependency graph — Actions releases the gate the moment
    // every `needs:` job has concluded, and for a few seconds after that the jobs
    // list can still serve the pre-conclusion snapshot.
    //
    // On run 34232714671 the scope job said run, both required shards concluded
    // `success`, and `E2E gate (vendas)` went RED in 4 seconds anyway because
    // `vendas-1 / e2e` read back `pending`. `gh run rerun --failed` turned it
    // green with no code change: a required check reddened by nothing in the PR,
    // the same class of unattributable red as assertion 16's apt 403.
    //
    // ⚠️ WHY A TEST AND NOT JUST THE COMMENT IN THE WORKFLOW. BOTH ways of
    // breaking this are silent, and they fail in opposite directions:
    //
    //   - Delete the loop and the gate goes back to flaking on propagation lag,
    //     rarely enough to read as an unrelated hiccup and be re-run away.
    //   - Widen the retry set to a REAL conclusion — `failure`, `cancelled`,
    //     `skipped` — and the gate polls a genuine failure until it gives up.
    //     It still ends RED, so no test notices, and the only trace is 50 wasted
    //     seconds. But the same edit applied to `success` (or a bound raised
    //     until the job times out) turns the lock into a wait-for-green loop,
    //     which is precisely the vacuous certification it exists to prevent.
    //
    // So this pins both halves: the re-read is bounded and the fetch happens
    // INSIDE it, and only the two unsettled reads may be retried.
    const RETRYABLE = new Set(['pending', 'missing', 'unreachable', "''"]);
    const MAX_TOTAL_WAIT_S = 120;

    /**
     * Offenders for one gate body, or `null` when the body carries no cross-check
     * at all. Kept as a function so the positive control below can drive the very
     * same code over a deliberately broken fixture.
     */
    const scan = (file, gate) => {
      const bad = [];
      const lines = gate.split('\n');

      const start = lines.findIndex((l) => /^\s*POLL_ATTEMPTS=/.test(l));
      const opens = lines.findIndex((l, i) => i > start && /^\s*while\s*:\s*;\s*do\s*$/.test(l));
      if (start === -1 || opens === -1) {
        return {
          loop: null,
          bad: [`${file} → the jobs cross-check is not wrapped in a bounded re-read loop`],
        };
      }
      // The loop's OWN `done`, matched at the `while`'s indent. The inner
      // per-check walk in the manifest gates also ends in `done`, four columns
      // deeper and with a `< "$CERTIFY"` redirect after it.
      const indent = lines[opens].match(/^\s*/)[0];
      const closes = lines.findIndex((l, i) => i > opens && l === `${indent}done`);
      if (closes === -1) {
        return { loop: null, bad: [`${file} → the re-read loop never closes`] };
      }

      const loop = lines.slice(start, closes + 1).join('\n');

      // (a) The fetch is INSIDE the loop. A loop that re-reads a snapshot taken
      //     once outside it replays the same stale answer on every pass — a retry
      //     that cannot change its own verdict, which is worse than none.
      if (!/gh api "repos\/\$REPO\/actions\/runs\/\$RUN_ID\/jobs/.test(loop)) {
        bad.push(
          `${file} → the loop never re-fetches the jobs endpoint; it can only replay a stale read`,
        );
      }
      // (b) It is bounded, and it actually waits between passes.
      if (!loop.includes('sleep "$POLL_SLEEP"')) {
        bad.push(
          `${file} → the loop never sleeps, so its attempts all land inside the same lag window`,
        );
      }
      if (!loop.includes('[ "$attempt" -lt "$POLL_ATTEMPTS" ] || break')) {
        bad.push(
          `${file} → the loop has no attempt cap; a gate must give a verdict, not wait for green`,
        );
      }

      const attempts = Number((gate.match(/^\s*POLL_ATTEMPTS=(\d+)\s*$/m) || [])[1]);
      const secs = Number((gate.match(/^\s*POLL_SLEEP=(\d+)\s*$/m) || [])[1]);
      if (!(attempts >= 2 && secs >= 1)) {
        bad.push(`${file} → POLL_ATTEMPTS/POLL_SLEEP are not a usable bound (${attempts}/${secs})`);
      } else if ((attempts - 1) * secs > MAX_TOTAL_WAIT_S) {
        bad.push(
          `${file} → worst-case wait is ${(attempts - 1) * secs}s, over the ${MAX_TOTAL_WAIT_S}s ceiling; ` +
            'a gate that waits long enough stops being a guard',
        );
      }

      // (c) ONLY the unsettled reads are retried. This is the half that keeps the
      //     lock strong: a real conclusion is terminal in this API and must go RED
      //     on the first pass.
      const pattern = stripComments(loop)
        .split('\n')
        .find((l) => /^\s*[a-z'|]+\)/.test(l) && l.includes('pending'));
      if (!pattern) {
        bad.push(
          `${file} → no retry-set \`case\` pattern found; this scanner cannot see what is retried`,
        );
      } else {
        for (const alt of pattern.trim().split(')')[0].split('|')) {
          if (!RETRYABLE.has(alt.trim())) {
            bad.push(
              `${file} → retries on \`${alt.trim()}\`, which is a REAL conclusion, not a lagging read. ` +
                `Only ${[...RETRYABLE].join(', ')} may be re-read.`,
            );
          }
        }
      }

      // (d) The verdict still lives on the far side of the loop, pinned
      //     STRUCTURALLY rather than by its wording: what must survive is that a
      //     read which is not `success` still produces a refusal. Matching the
      //     sentence instead both fails on a harmless reword and — worse — passes
      //     on a real deletion, because the "could not list the jobs" bail-out
      //     above carries the very same words. Not hypothetical: this check was
      //     written against the text first, and deleting the per-job RED verdict
      //     out of ci-freight.yml left it green.
      const after = lines.slice(closes + 1).join('\n');
      const refuses = gate.includes('$CERTIFY')
        ? /\[\s*"\$actual"\s*!=\s*"success"\s*\]/.test(after) && /RED="\$\{RED\}/.test(after)
        : /\[\s*"\$conclusion"\s*=\s*"success"\s*\]\s*\|\|/.test(after) && /\bfail\s+"/.test(after);
      if (!refuses) {
        bad.push(
          `${file} → after the loop, a read that is not \`success\` no longer produces a refusal; ` +
            'the retry swallowed the verdict',
        );
      }

      return { loop, bad };
    };

    const offenders = [];
    const variants = { manifest: [], single: [] };

    for (const file of Object.keys(LANES)) {
      const gate = jobBlocks(read(file)).gate;
      if (!gate) {
        offenders.push(`${file} → no \`gate\` job`);
        continue;
      }
      const { loop, bad } = scan(file, gate);
      offenders.push(...bad);
      // The manifest gates certify N jobs through a `$CERTIFY` file; the two
      // single-suite e2e gates resolve one job name. Two shapes, one contract.
      if (loop) variants[gate.includes('$CERTIFY') ? 'manifest' : 'single'].push({ file, loop });
    }

    // Anti-vacuity. Every lane must have been examined, or the checks above
    // passed over an empty list.
    const examined = variants.manifest.length + variants.single.length;
    expect(
      examined,
      `Found a re-read loop in ${examined} of ${Object.keys(LANES).length} lanes — the scanner has ` +
        'rotted, or a gate lost its cross-check entirely.',
    ).toBe(Object.keys(LANES).length);

    // Within a variant the loop is COPIED, so it must stay byte-identical. That
    // is what makes a one-file drift loud instead of a divergence nobody diffs —
    // the same reason SKILL.md tells you to copy a gate from a real file rather
    // than retype it.
    for (const [name, members] of Object.entries(variants)) {
      for (const m of members.slice(1)) {
        if (m.loop !== members[0].loop) {
          offenders.push(
            `${m.file} → its re-read loop has drifted from ${members[0].file}'s. All ${name} gates ` +
              'share one body; patch them together or the lanes stop agreeing about what green means.',
          );
        }
      }
    }

    // Positive control: the same scanner over a loop with no sleep, no cap and a
    // real conclusion in the retry set must object to all three. Without this,
    // a regex that quietly matched nothing would report a clean sweep.
    const control = scan(
      '<fixture>',
      [
        '          POLL_ATTEMPTS=6',
        '          POLL_SLEEP=10',
        '          while : ; do',
        '            gh api "repos/$REPO/actions/runs/$RUN_ID/jobs?per_page=100"',
        '            case "$actual" in',
        '              pending|missing|failure) : ;;',
        '            esac',
        '          done',
        '          echo done',
      ].join('\n'),
    );
    expect(
      control.bad.length,
      'The scanner accepted a loop that never sleeps, never caps its attempts, retries `failure` ' +
        'and drops the verdict. It is no longer checking anything.',
    ).toBeGreaterThanOrEqual(4);

    expect(
      offenders,
      [
        "A gate's job-existence cross-check does not survive GitHub API propagation lag,",
        'or survives it by forgiving something it must not.',
        '',
        'Every gate finishes by re-reading `repos/{repo}/actions/runs/{run_id}/jobs` and',
        'refusing to certify a job it cannot find there with conclusion `success`. That',
        'endpoint is EVENTUALLY consistent with the run: Actions releases the gate as',
        'soon as every `needs:` job has concluded, and for a few seconds afterwards the',
        'jobs list can still serve the pre-conclusion snapshot. Run 34232714671 reddened',
        '`E2E gate (vendas)` in 4s over two shards that had both concluded `success`;',
        '`gh run rerun --failed` cleared it with no code change.',
        '',
        'So the read is retried — bounded, and re-fetched on every pass:',
        '',
        '  POLL_ATTEMPTS=6',
        '  POLL_SLEEP=10',
        '  while : ; do',
        '    if gh api "…/jobs?per_page=100" … > "$RUNNER_TEMP/jobs.attempt.tsv"',
        '    then',
        '      mv "$RUNNER_TEMP/jobs.attempt.tsv" "$RUNNER_TEMP/jobs.tsv"',
        '      …recount the unsettled jobs from THIS response…',
        '      [ "$UNSETTLED" -gt 0 ] || break',
        '    fi',
        '    [ "$attempt" -lt "$POLL_ATTEMPTS" ] || break',
        '    attempt=$((attempt + 1))',
        '    sleep "$POLL_SLEEP"',
        '  done',
        '',
        '⚠️ ONLY AN UNSETTLED READ MAY BE RETRIED — `pending` (listed, not concluded),',
        '`missing` (not listed yet) or `unreachable` (the endpoint did not answer). A',
        'real conclusion is terminal in this API: `failure`, `cancelled`, `skipped` and',
        '`timed_out` go RED on the first pass, and a job still unsettled after the last',
        'attempt goes RED with the verdict it always had. Retrying a real conclusion',
        'costs 50 silent seconds; retrying `success`, or raising the bound until the job',
        'times out, converts the anti-vacuity lock into a wait-for-green loop.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 18. An emulator round-trip lane runs its suite honestly, offline.
  // ------------------------------------------------------------------
  it('every EMULATOR_LANES lane runs one unpiped, fail-if-no-match emulator command with the switch off', () => {
    // WHAT THIS PINS, and why each half is silent when it breaks. The emulator
    // job is a `required` row, so its `success` is what the gate certifies:
    //   - a pipe or `|| true` after `emulators:exec` reports the pipeline's exit
    //     code, not the suite's — green over a red suite;
    //   - `pnpm --filter` without `--fail-if-no-match` exits 0 on a filter that
    //     matches nothing (measured, see assertion 19) — green over a suite that
    //     never ran;
    //   - FUNCTIONS_REGION (inlined into the bundle) and the producers' region
    //     disagreeing is #1108's silent drop: production enqueues "succeed" and
    //     never deliver;
    //   - the read switch unquoted is a YAML boolean to several parsers, and the
    //     dispatched function reads it from the env this job hands the emulator
    //     (D11's second layer for the Amazon lane, step-3 plan §3 decision 37);
    //   - without `REQUIRE_EMULATOR: '1'` the setup's fail-loud emulator gates
    //     rest on the runner's `CI` alone, and a suite that skips for want of
    //     its emulator host exits 0;
    //   - the gate body copied and then edited drifts from the one every other
    //     manifest gate agrees on, outside assertion 17's re-read loop.
    // None of these fails a run that is otherwise green, so only a static pin
    // sees them before a human does.
    const reference = gateRunBody(read(GATE_BODY_REFERENCE));
    expect(reference, `${GATE_BODY_REFERENCE} lost its gate \`run:\` body`).not.toBeNull();

    const offenders = [];
    for (const [file, spec] of Object.entries(EMULATOR_LANES)) {
      // Every row is a gated lane too, certifying exactly this job.
      expect(
        LANES[file]?.jobs.map((j) => j.id),
        file,
      ).toContain(spec.job);
      offenders.push(...scanEmulatorLane(file, read(file), spec, reference));
    }
    expect(Object.keys(EMULATOR_LANES).length).toBeGreaterThanOrEqual(1);

    // The real lanes FIRST: a mutated workflow must fail on its own offender,
    // never on a synthetic case that no longer finds the text it breaks.
    expect(
      offenders,
      [
        'An emulator round-trip lane no longer runs its suite honestly.',
        '',
        'Its job is a `required` row of the gate manifest: whatever its run step',
        'reports is what the gate certifies. Keep the step ONE command,',
        '',
        '  firebase emulators:exec --config <config> --project demo-erp \\',
        '    --only firestore,functions,tasks \\',
        '    "pnpm --fail-if-no-match --filter <package> run test:tasks"',
        '',
        "set the read switch to a QUOTED 'off', REQUIRE_EMULATOR to '1' and",
        "FUNCTIONS_REGION equal to the producers' region in the job's own env, and",
        'copy the gate body verbatim.',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);

    // Synthetic cases: the same scanner over broken copies of the first row's
    // real file must object to each break, and pass the file itself. Without
    // them, a regex that quietly matched nothing would report a clean sweep.
    const [file, spec] = Object.entries(EMULATOR_LANES)[0];
    const real = read(file);
    const breaks = {
      'a pipe after the command': (s) =>
        s.replace('run test:tasks"\n', 'run test:tasks" | tee emu.log\n'),
      '`|| true` after the command': (s) =>
        s.replace('run test:tasks"\n', 'run test:tasks" || true\n'),
      'a second command in the step': (s) =>
        s.replace('run test:tasks"\n', 'run test:tasks"\n          echo done\n'),
      'no --fail-if-no-match': (s) =>
        s.replace('"pnpm --fail-if-no-match --filter', '"pnpm --filter'),
      'another package': (s) =>
        s.replace(`--filter ${spec.filter} run`, `--filter ${spec.filter}x run`),
      // Line-anchored, these two: the header comment quotes the same text.
      'an unquoted off': (s) =>
        s.replace(new RegExp(`^(\\s+${spec.switchVar}): 'off'$`, 'm'), '$1: off'),
      'the switch on': (s) =>
        s.replace(new RegExp(`^(\\s+${spec.switchVar}): 'off'$`, 'm'), "$1: 'on'"),
      'two regions': (s) => s.replace(/(\n\s+FUNCTIONS_REGION:\s*)'([^']+)'/, "$1'xx-other1'"),
      'no REQUIRE_EMULATOR': (s) => s.replace(/^\s+REQUIRE_EMULATOR: '1'\n/m, ''),
      'an edited gate body': (s) => s.replace('POLL_SLEEP=10', 'POLL_SLEEP=11'),
    };
    for (const [label, breakIt] of Object.entries(breaks)) {
      const broken = breakIt(real);
      expect(broken, `synthetic case "${label}" did not change the file`).not.toBe(real);
      expect(scanEmulatorLane(file, broken, spec, reference).length, label).toBeGreaterThan(0);
    }
    expect(scanEmulatorLane(file, real, spec, reference)).toEqual([]);
  });

  // ------------------------------------------------------------------
  // 19. No filtered test command can exit 0 over a filter matching nothing.
  // ------------------------------------------------------------------
  it('every filtered pnpm test command carries --fail-if-no-match', () => {
    // `pnpm --filter <name> <script>` prints "No projects matched the filters"
    // and exits 0 when the name matches no workspace — measured on pnpm
    // 11.29.0; with the flag it exits 1. A renamed package therefore turns the
    // step, its `required` job and the gate green over a suite that never ran.

    // Positive control on synthetic shapes: a scanner that matched nothing
    // would report a clean sweep over every real file below.
    const synthetic = [
      '      # pnpm --filter @delfrance/a test',
      '        run: pnpm --filter @delfrance/a test',
      '        run: pnpm --fail-if-no-match --filter @delfrance/a run test:tasks',
      '        run: pnpm --filter @delfrance/a --fail-if-no-match exec vitest run',
      '          firebase emulators:exec --config x.json \\',
      '            "pnpm --filter @delfrance/a test:rules"',
      "            printf -v command '%q ' pnpm --filter @delfrance/a exec playwright test",
      '          pnpm --filter @delfrance/a test \\',
      '            one.homologacao \\',
      '            two.homologacao',
      '          pnpm --fail-if-no-match --filter @delfrance/a test && pnpm --filter @delfrance/b test',
      '        run: pnpm --filter=@delfrance/a exec vitest run --shard=1/2',
      '          pnpm --filter @delfrance/a test # --fail-if-no-match',
      // After the verb the flag goes to the script, not to pnpm:
      '        run: pnpm --filter @delfrance/a test --fail-if-no-match',
      '        run: pnpm --filter @delfrance/a exec vitest run --fail-if-no-match',
      // Other spellings of the same command:
      '        run: pnpm -F @delfrance/a test',
      '        run: pnpm --filter @delfrance/a vitest run',
      '        run: pnpm --fail-if-no-match -F @delfrance/a playwright test',
      // Not test commands, or not filtered by pnpm:
      '        run: pnpm --filter @delfrance/a build',
      '        run: pnpm --filter @delfrance/a exec playwright install chromium',
      '        run: pnpm --filter @delfrance/a gen:rules:check',
      '          pnpm turbo run test --filter @delfrance/a',
      '          matched=$(pnpm ls --filter @delfrance/a --depth -1 --parseable | grep -c . || true)',
      '        run: pnpm test',
    ].join('\n');
    expect(
      filteredTestCommands(synthetic).map(({ line, flagged }) => `${line}:${flagged}`),
    ).toEqual([
      '2:false',
      '3:true',
      '4:true',
      '6:false',
      '7:false',
      '8:false',
      '11:true',
      '11:false',
      '12:false',
      '13:false',
      '14:false',
      '15:false',
      '16:false',
      '17:false',
      '18:true',
    ]);
    expect(filteredTestCommands(synthetic)[3].command).toBe(
      'pnpm --filter @delfrance/a test:rules',
    );
    expect(filteredTestCommands(synthetic)[5].command).toBe(
      'pnpm --filter @delfrance/a test one.homologacao two.homologacao',
    );

    const files = findByPathspec(':(glob).github/workflows/*.y*ml').sort();
    const offenders = [];
    const perFile = {};
    for (const file of files) {
      const source = read(file);
      const commands = filteredTestCommands(source);
      perFile[file] = commands.length;
      const unflagged = commands.filter((c) => !c.flagged);
      const allowed = UNFLAGGED_TEST_COMMANDS[file];
      if (allowed === undefined) {
        offenders.push(...unflagged.map((c) => `${file}:${c.line} → ${c.command}`));
      } else if (unflagged.length !== allowed) {
        offenders.push(
          `${file} → ${unflagged.length} unflagged test commands, UNFLAGGED_TEST_COMMANDS says ` +
            `${allowed}: flag the new one, or lower the count (delete the row at zero)`,
        );
      }

      // Each real command is seen on its own: with the flag stripped from the
      // whole file, every one of them must come back unflagged.
      const stripped = filteredTestCommands(source.replaceAll('--fail-if-no-match', ''));
      expect(stripped.filter((c) => !c.flagged).length, file).toBe(commands.length);
    }

    // The real lanes FIRST, as in assertion 18.
    expect(
      offenders,
      [
        'A workflow runs tests through `pnpm --filter` without `--fail-if-no-match`.',
        '',
        'If the filter ever matches no package (a rename, a typo), pnpm prints',
        '"No projects matched the filters" and exits 0: a green step that ran',
        'nothing. Spell it as `ci.yml` does:',
        '',
        '  pnpm --fail-if-no-match --filter <package> <test script>',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);

    // Anti-vacuity on the real files: the emulator suites and the Playwright
    // engine are found at all, and no ratchet row names a file that is gone.
    for (const file of [
      '.github/workflows/ci-storage.yml',
      '.github/workflows/ci-rules.yml',
      '.github/workflows/ci-mercado-livre.yml',
      '.github/workflows/ci-amazon.yml',
      '.github/workflows/ci-shopee.yml',
      '.github/workflows/ci-loja-integrada.yml',
      '.github/workflows/ci-freight.yml',
      '.github/workflows/e2e-emulator.yml',
      '.github/workflows/e2e-reusable.yml',
      '.github/workflows/ci.yml',
    ]) {
      expect(perFile[file], `no filtered test command found in ${file}`).toBeGreaterThanOrEqual(1);
    }
    for (const file of Object.keys(UNFLAGGED_TEST_COMMANDS)) {
      expect(files, `UNFLAGGED_TEST_COMMANDS names a missing workflow`).toContain(file);
    }
  });
});
