/**
 * Deploy preflight: what must be true about the ENVIRONMENT before a Cloud
 * Functions codebase is bundled and shipped.
 *
 * Sibling of `env-files.mjs`, which owns the same question for FILES. Both are
 * shared by all nine `prepare-deploy.mjs`, and both fail the predeploy hook
 * outright rather than degrading — for the same reason: a deploy artifact is
 * uploaded and run, and a wrong one is discovered in production or not at all.
 *
 * ## WHY THIS EXISTS
 *
 * Every build-time value in this repo is a silent `||` default. `build.mjs` reads
 * `process.env.X || '<default>'` and esbuild `define`s the result, because
 * Firebase evaluates function options during codebase analysis, before any env
 * exists. That design is right, but it means **forgetting an export is
 * indistinguishable from choosing the default** — and for some of these values,
 * the difference only shows up as silence in production:
 *
 *   - `TASKS_INVOKER_SA` unset  -> `invoker` omitted -> `roles/run.invoker` never
 *     granted -> Cloud Tasks dispatches, the service answers 403, the enqueue had
 *     already returned success so NOTHING writes a failure document, and the only
 *     evidence is a warning in the function's own log (#1131, #1133).
 *   - a task/schedule region where Cloud Tasks does not exist -> every
 *     `onTaskDispatched`/`onSchedule` in the codebase fails to deploy while the
 *     Firestore triggers succeed (#1108: 11 of 15 functions, at once).
 *   - `FIREBASE_DATABASE_ID` wrong -> the trigger binds `(default)`, a database
 *     that does not exist here, and simply never fires.
 *
 * A `console.warn` is not a signal for any of these: it scrolls past in deploy
 * output and the deploy still succeeds.
 *
 * ## WHERE IT RUNS, AND WHY THAT PLACEMENT
 *
 * From the `predeploy` ARRAY of the nine `firebase.*.deploy.json`, ahead of
 * `prepare-deploy.mjs`. The deploy config is what defines a deploy, so the guard
 * fires exactly when deploying and needs no opt-out flag:
 *
 *   - `ci-mercado-livre.yml` builds the emulator artifact by calling
 *     `prepare-deploy.mjs` DIRECTLY, and predeploy hooks do not run under
 *     `emulators:exec` (that workflow says so itself).
 *   - `turbo run build` reaches `build.mjs`, never a deploy config.
 *
 * So no CI lane sees this, and `build.mjs` keeps its warn-only behaviour for
 * local `node build.mjs` inspection. An env escape hatch was considered and
 * REJECTED: #1059 is the worked example of an env escape disabling a guard in the
 * one job that needed it.
 *
 * ⚠️ The defaults below are DUPLICATED from each `build.mjs` so the printed table
 * can show what will actually be baked in. `preflight.test.js` reads both and
 * fails if they disagree — never edit one alone.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUILD_ENV_FILE, BuildEnvError, loadBuildEnv } from './build-env.mjs';

/**
 * Regions that do NOT offer Cloud Tasks and Cloud Scheduler, so no
 * `onTaskDispatched` or `onSchedule` can live there.
 *
 * ⚠️ Deliberately MINIMAL — one measured entry, not a transcription of a docs
 * page. A false positive here blocks a legitimate deploy, which is worse than the
 * silence this guard exists to break. `us-east5` is here because it was measured:
 * the first ML production deploy failed 5 `onTaskDispatched` + 6 `onSchedule`
 * functions at once and left the 4 Firestore triggers untouched, and that
 * asymmetric failure list WAS the diagnosis. Add a region only with the same
 * quality of evidence.
 */
const REGIONS_WITHOUT_TASKS = new Set(['us-east5']);

/**
 * Per codebase: the build-time values, their `build.mjs` defaults, and which one
 * governs the TASK/SCHEDULE functions (the only one the region check applies to).
 *
 * ⚠️ `inlined` maps a key to its `build.mjs` default, or to **`null` when there
 * is none**. Every region is now `null`: the defaults were deleted because a
 * literal there is what let this project deploy into three regions without
 * anything failing. A `null` key that is unset is an ERROR here rather than a
 * printed fallback — the build would refuse anyway, and refusing in the preflight
 * says which variable and where to set it.
 *
 * `tasksRegionVar` is not always `*_TASKS_REGION`: only `mercado-livre` inlines a
 * separate one. In `mercado-pago` and `whatsapp` the task functions inherit
 * `setGlobalOptions({ region: FUNCTIONS_REGION })`, so FUNCTIONS_REGION is the
 * region their queues would be created in — which is why an unset value there is
 * a latent broken deploy (#1121) that this preflight refuses up front, instead of
 * 5 confusing per-function errors partway through.
 */
const CODEBASES = {
  'mercado-livre': {
    deployConfig: 'firebase.mercado-livre.deploy.json',
    buildScript: 'apps/mercado-livre/functions/build.mjs',
    deployDoc: 'apps/mercado-livre/functions/DEPLOY.md',
    inlined: {
      FUNCTIONS_REGION: null,
      MERCADO_LIVRE_TASKS_REGION: null,
      FIREBASE_DATABASE_ID: 'default',
    },
    tasksRegionVar: 'MERCADO_LIVRE_TASKS_REGION',
    // The variable the ENQUEUER reads, on the App Hosting backend. Set in
    // apphosting.yaml / the console, NOT in the deploy shell — so this script
    // cannot read it and can only print what it must equal.
    backendVar: 'MERCADO_LIVRE_TASKS_REGION',
    backendManifest: 'apps/mercado-livre/apphosting.yaml',
    // Read from the DEPLOYING shell and baked into onTaskDispatched.rateLimits
    // by firebase-tools' local trigger analysis — not an esbuild define, but the
    // same "silent default" shape, and equally invisible after the fact.
    // ⚠️ Source of truth: `envInt(...)` in bulkEstoquePlan.ts, drift-checked.
    deployShell: {
      MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES: '1',
      MERCADO_LIVRE_STOCK_DISPATCHES_PER_SECOND: '2',
    },
    deployShellSource: 'apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.ts',
    // Read at RUNTIME by the enqueuer inside the deployed function, so a value in
    // `.env.deploy` (copied into the artifact by prepare-deploy.mjs) overrides
    // the inlined one. Printed, not validated — this script cannot see that file.
    runtimeOverrides: [],
  },
  'mercado-pago': {
    deployConfig: 'firebase.mercado-pago.deploy.json',
    buildScript: 'apps/mercado-pago/functions/build.mjs',
    deployDoc: 'apps/mercado-pago/functions/DEPLOY.md',
    inlined: { FUNCTIONS_REGION: null },
    tasksRegionVar: 'FUNCTIONS_REGION',
    // No App Hosting backend enqueues this one any more: the only enqueuer is the
    // receiver (`receiveMercadoPagoWebhook`), INSIDE the codebase, and `options.ts`
    // derives its MERCADO_PAGO_TASKS_REGION from FUNCTIONS_REGION — one env,
    // nothing to agree with.
    backendVar: null,
    backendManifest: null,
    deployShell: {},
    runtimeOverrides: ['MERCADO_PAGO_TASKS_REGION'],
  },
  'melhor-envio': {
    deployConfig: 'firebase.melhor-envio.deploy.json',
    buildScript: 'apps/melhor-envio/functions/build.mjs',
    deployDoc: 'apps/melhor-envio/functions/DEPLOY.md',
    inlined: { FUNCTIONS_REGION: null },
    tasksRegionVar: 'FUNCTIONS_REGION',
    backendVar: 'MELHOR_ENVIO_TASKS_REGION',
    backendManifest: 'apps/melhor-envio/apphosting.yaml',
    deployShell: {},
    runtimeOverrides: ['MELHOR_ENVIO_TASKS_REGION'],
  },
  whatsapp: {
    deployConfig: 'firebase.whatsapp.deploy.json',
    buildScript: 'apps/whatsapp/functions/build.mjs',
    deployDoc: 'apps/whatsapp/functions/DEPLOY.md',
    inlined: { FUNCTIONS_REGION: null, FIREBASE_DATABASE_ID: 'default' },
    tasksRegionVar: 'FUNCTIONS_REGION',
    backendVar: 'WHATSAPP_TASKS_REGION',
    backendManifest: 'apps/whatsapp/apphosting.yaml',
    deployShell: {},
    runtimeOverrides: ['WHATSAPP_TASKS_REGION'],
  },
  shopee: {
    // ⚠️ Step 3 (#1511) ships the codebase AND `firebase.shopee.deploy.json`, but
    // shipping the config is not shipping the deploy: a human ran it on staging
    // (2026-09-24, 2026-10-15), production's first deploy is a migration-window
    // step (#1998), and the deploy itself is a manual coordinated
    // human step (root `CLAUDE.md` rule 8). So this row is wired as a real
    // predeploy hook while still earning its keep offline through
    // `bundle-inlining.test.js`, which builds every CODEBASES `build.mjs` and
    // proves the region actually reaches the bundle. Same MP shape: one region,
    // inherited by the task/schedule functions through `setGlobalOptions`.
    deployConfig: 'firebase.shopee.deploy.json',
    buildScript: 'apps/shopee/functions/build.mjs',
    deployDoc: 'apps/shopee/functions/DEPLOY.md',
    // FIREBASE_DATABASE_ID arrived with step 11 (#1519), which gave this
    // codebase its FIRST Firestore trigger (`onProdutoShopeeLinkChanged`): an
    // `onDocument*` whose `database:` resolves to `undefined` binds to the
    // non-existent `(default)` and never fires. It is listed here because the
    // `lists EVERY build.mjs default` test makes a new `define` that this table
    // omits an error — the table would otherwise print the old two rows on
    // every deploy, green.
    // The three SHOPEE_* keys are the static egress (#1531, apps/shopee/EGRESS.md):
    // blank = OFF (every Shopee call leaves from Cloud Run's rotating pool, which
    // is right for staging's sandbox app), and `build.mjs` refuses one or two
    // set without the third. Listed so the table shows which way this deploy
    // goes — a production bundle built without them is refused by Shopee once
    // the PII Necessity Declaration is ON.
    inlined: {
      FUNCTIONS_REGION: null,
      FIREBASE_DATABASE_ID: 'default',
      SHOPEE_EGRESS_PROXY_URL: '',
      SHOPEE_VPC_NETWORK: '',
      SHOPEE_VPC_SUBNET: '',
    },
    tasksRegionVar: 'FUNCTIONS_REGION',
    backendVar: 'SHOPEE_TASKS_REGION',
    backendManifest: 'apps/shopee/apphosting.yaml',
    // ⚠️ Console-ONLY: that manifest deliberately has NO SHOPEE_TASKS_REGION row
    // (a value there reaches EVERY project's backend; unset is the safe state),
    // so `crossCheckNote` must not tell the operator to add one.
    backendConsoleOnly: true,
    // Step 12 (#1520) gave this codebase its first `onTaskDispatched.rateLimits`,
    // so it joins `mercado-livre` above in the deploy-shell family: these two are
    // read from the DEPLOYING shell and baked into the queue by firebase-tools'
    // local trigger analysis — NOT an esbuild define, so `inlined` does not move.
    // ⚠️ `SHOPEE_STOCK_CONCURRENT_DISPATCHES` is read on TWO surfaces: here (the
    // queue) and on App Hosting, where it is the ceiling the manual push clamps
    // its own concurrency to. Setting it in only one of the two leaves the
    // surfaces disagreeing about the same account.
    // ⚠️ Source of truth: `envInt(...)` in constantesEstoque.ts, drift-checked.
    deployShell: {
      SHOPEE_STOCK_CONCURRENT_DISPATCHES: '2',
      SHOPEE_STOCK_DISPATCHES_PER_SECOND: '2',
    },
    deployShellSource: 'apps/shopee/lib/shopee/estoque/constantesEstoque.ts',
    runtimeOverrides: ['SHOPEE_TASKS_REGION'],
  },
  'loja-integrada': {
    // ⚠️ Master-plan step 3 ships the codebase AND `firebase.loja-integrada.deploy.json`
    // INERT: nobody has run it, and the deploy itself is a manual coordinated
    // human step in the migration window (root `CLAUDE.md` rule 8). The row is
    // wired as a real predeploy hook while still earning its keep offline
    // through `bundle-inlining.test.js`, which builds every CODEBASES
    // `build.mjs` and proves the region actually reaches the bundle. Same MP
    // shape: one region, inherited by every function of the codebase — the
    // task, schedule and Firestore triggers alike — through `setGlobalOptions`.
    deployConfig: 'firebase.loja-integrada.deploy.json',
    buildScript: 'apps/loja-integrada/functions/build.mjs',
    deployDoc: 'apps/loja-integrada/functions/DEPLOY.md',
    // FIREBASE_DATABASE_ID arrived with master-plan step 20, which gave this
    // codebase its FIRST Firestore trigger (`onIntegracaoLojaIntegradaChanged`,
    // bound to the named `default` database). The trigger's own `?? 'default'`
    // already resolves an UNSET variable correctly, so the define changes no
    // value there; `build.mjs` builds it with `||`, which also turns a BLANK
    // export into `default` (under `??` a blank would bind the `(default)`
    // sentinel), and listing it here is what makes this table print the value
    // the build bakes — for the trigger AND for `getDb()`, whose read the define
    // replaces too. The `lists EVERY build.mjs default` test fails a define this
    // list omits, and the drift test a listed key the build does not define.
    inlined: { FUNCTIONS_REGION: null, FIREBASE_DATABASE_ID: 'default' },
    tasksRegionVar: 'FUNCTIONS_REGION',
    // The App Hosting backend enqueues since master-plan step 12 (PR 12-h): the
    // manual stock push onto the stock queue, the operator's reconcile onto the
    // reads queue and, since step 13 (PR 13-g), the manual price push onto the
    // price queue and "Atualizar preços" onto the reads queue
    // (`apps/loja-integrada/lib/firebase/filasLi.ts`), so its region variable
    // must resolve to the SAME region these queues are created in, or every such
    // task is silently dropped (#1108).
    backendVar: 'LOJA_INTEGRADA_TASKS_REGION',
    backendManifest: 'apps/loja-integrada/apphosting.yaml',
    // ⚠️ Console-ONLY, the Shopee shape: that manifest deliberately has NO
    // LOJA_INTEGRADA_TASKS_REGION row (a value there reaches EVERY project's
    // backend; unset is the safe state), so `crossCheckNote` must not tell the
    // operator to add one.
    backendConsoleOnly: true,
    // All four queues' `rateLimits` are LITERALS — the reads queue, and the
    // writes, stock and price queues (master-plan steps 7, 12 and 13) with
    // their instance limits (concurrency 1 is a correctness property, not a
    // tunable) — so there is no deploy-shell knob.
    deployShell: {},
    runtimeOverrides: ['LOJA_INTEGRADA_TASKS_REGION'],
  },
  amazon: {
    // ⚠️ Master-plan step 3 (PR 3-d) ships the codebase AND
    // `firebase.amazon.deploy.json` INERT: nobody has run it, and the deploy
    // itself is a manual coordinated human step in the migration window (window
    // item W9, root `CLAUDE.md` rule 8). The row is wired as a real predeploy hook
    // while still earning its keep offline through `bundle-inlining.test.js` and
    // `bundle-loads.test.js`, which build every CODEBASES `build.mjs`. Same MP
    // shape: one region, inherited by every function of the codebase through
    // `setGlobalOptions`.
    deployConfig: 'firebase.amazon.deploy.json',
    buildScript: 'apps/amazon/functions/build.mjs',
    deployDoc: 'apps/amazon/functions/DEPLOY.md',
    // FIREBASE_DATABASE_ID: master-plan step 20 gave the codebase its first
    // Firestore trigger (`onIntegracaoAmazonChanged`, bound to the named
    // `default` database). The trigger's own `?? 'default'` already resolves an
    // UNSET variable correctly, so the define changes no value there;
    // `build.mjs` builds it with `||`, which also turns a BLANK export into
    // `default` (under `??` a blank would bind the `(default)` sentinel, which
    // deploys and never fires), and listing it here is what makes this table
    // print the value the build bakes — for the trigger AND for `getDb()`, whose
    // read the define replaces too. The `lists EVERY build.mjs default` test
    // fails a define this list omits.
    inlined: { FUNCTIONS_REGION: null, FIREBASE_DATABASE_ID: 'default' },
    tasksRegionVar: 'FUNCTIONS_REGION',
    // The Shopee shape: the push RECEIVER enqueues from the App Hosting backend
    // (`apps/amazon/lib/firebase/filaLeitura.ts`), so its region variable must
    // equal the queue's, and `crossCheckNote` says so on every deploy. The
    // functions themselves enqueue too from step 4 (the backstop poll), through
    // the runtime override below.
    backendVar: 'AMAZON_TASKS_REGION',
    backendManifest: 'apps/amazon/apphosting.yaml',
    // The reads queue's `rateLimits` are LITERALS (getOrder's rate), so there is
    // no deploy-shell knob.
    deployShell: {},
    runtimeOverrides: ['AMAZON_TASKS_REGION'],
  },
  nfe: {
    deployConfig: 'firebase.nfe.deploy.json',
    buildScript: 'apps/nfe/functions/build.mjs',
    deployDoc: 'apps/nfe/functions/DEPLOY.md',
    inlined: { FUNCTIONS_REGION: null },
    tasksRegionVar: 'FUNCTIONS_REGION',
    backendVar: 'NFE_TASKS_REGION',
    backendManifest: 'apps/nfe/apphosting.yaml',
    deployShell: {},
    runtimeOverrides: ['NFE_TASKS_REGION'],
  },
  storage: {
    deployConfig: 'firebase.functions.deploy.json',
    buildScript: 'apps/functions/build.mjs',
    deployDoc: 'apps/functions/DEPLOY.md',
    // A blank service account leaves the MCP endpoints disabled.
    inlined: { FUNCTIONS_REGION: null, ERP_MCP_ML_SERVICE_ACCOUNT: '' },
    tasksRegionVar: 'FUNCTIONS_REGION',
    // No App Hosting backend enqueues this one — `processarBalanco` is enqueued
    // by the `finalizarBalanco` callable and by itself, both inside the codebase.
    backendVar: null,
    backendManifest: null,
    deployShell: {},
    // ⚠️ Neither queue has a sweep behind it, and both regions have a runtime
    // override the inlined value does not cover.
    runtimeOverrides: ['BALANCO_TASKS_REGION', 'KIT_ROLLUP_TASKS_REGION'],
  },
};

/**
 * Blank and whitespace-only count as unset.
 *
 * ⚠️ This is NOT the same rule as `build.mjs`, and the difference matters. There
 * the expression is a bare `process.env.X || '<default>'` with no `trim()`, so
 * `''` falls through but `'   '` does NOT — a whitespace-only export is inlined
 * verbatim. `checkWhitespace` below turns that divergence into an error rather
 * than letting this table print a default the build will not use.
 */
function valueOf(env, name) {
  const raw = env[name];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
}

/**
 * A value that is non-empty but not equal to its trimmed form is inlined WITH the
 * whitespace by `build.mjs`, while this script would report the trimmed value —
 * so the table would be lying about what the bundle gets. That is a genuine
 * "your export is not what will be baked in" condition, not a style nit.
 */
/** The region the queue/schedule functions will be created in. */
function tasksRegionOf(spec, env) {
  return valueOf(env, spec.tasksRegionVar) ?? spec.inlined[spec.tasksRegionVar] ?? '(unset)';
}

function checkWhitespace(env, names) {
  const errors = [];
  for (const name of names) {
    const raw = env[name];
    if (typeof raw !== 'string' || raw === '' || raw === raw.trim()) continue;
    errors.push(
      [
        `${name} is ${JSON.stringify(raw)} — it has surrounding whitespace.`,
        '',
        'A region goes through `requireBuildRegion`, which trims, so that one would',
        'survive. The other inlined values are taken VERBATIM (their expression is a',
        "bare `process.env.X || '<default>'`, with no trim), so the bundle would get",
        'the padded string while this table reported the trimmed one.',
        '',
        'Refused either way: padding here is a typo, and which keys happen to',
        'tolerate it is not something a deploy should depend on.',
      ].join('\n'),
    );
  }
  return errors;
}

/**
 * The project id in a user-managed service account
 * (`<name>@<project-id>.iam.gserviceaccount.com`), or `null` for any other shape.
 * `<project-number>-compute@developer.gserviceaccount.com` names its project by
 * NUMBER, which cannot be matched to a project id offline, so it is not checked.
 */
function projectOfServiceAccount(sa) {
  const match = /^[^@\s]+@([a-z][a-z0-9-]*)\.iam\.gserviceaccount\.com$/.exec(sa);
  return match ? match[1] : null;
}

/**
 * `TASKS_INVOKER_SA` must name THIS project's accounts. firebase-tools gives a
 * predeploy hook the target as `GCLOUD_PROJECT` (`getChildEnvironment` in its
 * `deploy/lifecycleHooks`). A manual run has no target, so nothing is checked.
 *
 * The list is authoritative: the deploy REPLACES the members of
 * `roles/cloudtasks.enqueuer` on every queue of the codebase and of
 * `roles/run.invoker` on every task function. A list copied from another project
 * deploys cleanly and takes both roles away from this project's own runtime
 * accounts. On 2026-12-15 that is how the production `reconciliarNfe` queue ended
 * up trusting only the staging accounts: the value came from a stale
 * `.env.functions`, the backend's enqueue was denied, and async NF-e lotes stayed
 * at cStat 103 with no reconcile task.
 */
function checkInvokerProject(invoker, env, source, spec) {
  const target = valueOf(env, 'GCLOUD_PROJECT');
  if (!invoker || !target) return [];
  const foreign = invoker
    .split(',')
    .map((sa) => sa.trim())
    .filter((sa) => {
      const project = projectOfServiceAccount(sa);
      return project !== null && project !== target;
    });
  if (foreign.length === 0) return [];
  return [
    [
      `TASKS_INVOKER_SA names a service account from ANOTHER project than this`,
      `deploy's target (GCLOUD_PROJECT=${target}):`,
      '',
      ...foreign.map((sa) => `  ${sa}`),
      '',
      'The list is AUTHORITATIVE: the deploy REPLACES the members of',
      'roles/cloudtasks.enqueuer on every queue and roles/run.invoker on every task',
      "function of this codebase, so this project's own runtime accounts would LOSE",
      'both roles. Every enqueue from the backend then fails PERMISSION_DENIED and',
      'every dispatch answers 403.',
      '',
      source === BUILD_ENV_FILE
        ? `The value came from ${BUILD_ENV_FILE} at the repo root: fix or remove that line,`
        : 'The value came from the shell environment.',
      "Export this project's accounts instead:",
      '',
      '  export TASKS_INVOKER_SA="<apphosting-runtime-sa>,<functions-runtime-sa>"',
      '',
      `Both emails and the rest: ${spec.deployDoc}.`,
    ].join('\n'),
  ];
}

/**
 * Resolve every build-time value for `codebase` and decide whether the deploy may
 * proceed. Pure: takes the env, returns rows + errors, prints nothing.
 *
 * @returns {{rows: Array<{name: string, value: string, source: string}>, errors: string[], tasksRegion: string}}
 */
export function preflight(codebase, env = process.env, fromFile = new Set()) {
  const spec = CODEBASES[codebase];
  if (!spec) {
    throw new Error(
      `Unknown functions codebase '${codebase}'. Known: ${Object.keys(CODEBASES).join(', ')}.`,
    );
  }

  // Where a value came from is part of the answer, not decoration: `[env]` and
  // `[.env.functions]` behave identically for THIS deploy but differ for the next
  // operator, who may not have the file.
  const sourceOf = (name) => (fromFile.has(name) ? BUILD_ENV_FILE : 'env');
  const rows = [];
  const errors = [];

  const invoker = valueOf(env, 'TASKS_INVOKER_SA');
  rows.push({
    name: 'TASKS_INVOKER_SA',
    value: invoker ?? '(unset)',
    source: invoker ? sourceOf('TASKS_INVOKER_SA') : 'MISSING',
  });
  if (!invoker) {
    errors.push(
      [
        'TASKS_INVOKER_SA is not set, so `invoker` would be OMITTED from every',
        'onTaskDispatched in this codebase and the deploy would grant NO',
        'roles/run.invoker. That failure is SILENT: Cloud Tasks dispatches, the',
        'Cloud Run service answers 403, the enqueue already returned success, and',
        'nothing anywhere writes a failure document.',
        '',
        'Export it, comma-separated, naming EVERY enqueuer — the App Hosting',
        'runtime SA (the receiver routes) AND the functions runtime SA (the sweeps,',
        'the Firestore triggers and every self-continuation):',
        '',
        '  export TASKS_INVOKER_SA="<apphosting-runtime-sa>,<functions-runtime-sa>"',
        '',
        `Both emails and the rest: ${spec.deployDoc}.`,
      ].join('\n'),
    );
  }
  errors.push(...checkInvokerProject(invoker, env, sourceOf('TASKS_INVOKER_SA'), spec));

  for (const [name, fallback] of Object.entries(spec.inlined)) {
    const set = valueOf(env, name);
    if (!set && fallback === null) {
      // No default to print, so there is nothing to warn about — the build will
      // refuse. Say so here, where the operator can still fix it in one export.
      rows.push({ name, value: '(unset)', source: 'MISSING — build refuses' });
      errors.push(
        [
          `${name} is not set, and it has NO default.`,
          '',
          'The region is inlined into the bundle at build time and a wrong one',
          'fails silently at runtime — a task enqueued against a queue that does',
          'not exist is dropped while the route still returns 200 (#1108). So the',
          'build refuses rather than guessing, and this check refuses first.',
          '',
          `  export ${name}=<region>          # this shell`,
          `  ${name}=<region>                 # ${BUILD_ENV_FILE}, at the repo root`,
        ].join('\n'),
      );
      continue;
    }
    rows.push({
      name,
      value: set ?? fallback,
      source: set ? sourceOf(name) : 'build.mjs default',
    });
  }
  for (const [name, fallback] of Object.entries(spec.deployShell)) {
    const set = valueOf(env, name);
    rows.push({
      name,
      value: set ?? fallback,
      source: set ? sourceOf(name) : 'code default',
    });
  }

  // Runtime overrides are listed so the table is not read as complete. This
  // script cannot resolve them: they are read INSIDE the deployed function, and
  // `.env.deploy` (copied into the artifact by prepare-deploy.mjs) can set them
  // to something the inlined region disagrees with — the same silent drop, one
  // layer down. Validating that file is `env-files.mjs`' territory.
  for (const name of spec.runtimeOverrides) {
    rows.push({ name, value: `(falls back to ${tasksRegionOf(spec, env)})`, source: 'runtime' });
  }

  errors.push(...checkWhitespace(env, Object.keys(spec.inlined)));

  const tasksRegion =
    valueOf(env, spec.tasksRegionVar) ?? spec.inlined[spec.tasksRegionVar] ?? '(unset)';
  if (REGIONS_WITHOUT_TASKS.has(tasksRegion)) {
    errors.push(
      [
        `${spec.tasksRegionVar} resolves to '${tasksRegion}', which has NO Cloud Tasks`,
        'and no Cloud Scheduler. Every onTaskDispatched and onSchedule in this',
        'codebase would fail to deploy, while the Firestore triggers succeeded — the',
        'asymmetric failure list from #1108.',
        '',
        `  export ${spec.tasksRegionVar}=<region>   # one offering Cloud Tasks AND Scheduler`,
      ].join('\n'),
    );
  }

  return { rows, errors, tasksRegion };
}

/** Fixed-width table so the values are readable, not buried in deploy output. */
export function formatRows(rows) {
  const width = Math.max(...rows.map((r) => r.name.length));
  // A blank default (the Shopee egress keys) would otherwise print as nothing.
  return rows
    .map((r) => `  ${r.name.padEnd(width)}  ${r.value === '' ? "''" : r.value}  [${r.source}]`)
    .join('\n');
}

/**
 * The cross-check this script CANNOT perform: the enqueuer lives in the App
 * Hosting backend, whose env is set in `apphosting.yaml` / the console, not in
 * the deploy shell. A mismatch makes the Admin SDK resolve `us-central1` and the
 * task is SILENTLY DROPPED.
 *
 * ⚠️ This must fire for EVERY codebase with a backend enqueuer, not just
 * mercado-livre. The region abort above tells a whatsapp operator to
 * `export FUNCTIONS_REGION=us-east1`, which moves the queue — while its backend
 * sets no region variable at all, so the enqueuer keeps resolving the `us-east5`
 * code default. Obeying the remedy would CREATE the very mismatch this PR fixed
 * for mercado-livre, and a note that returned null there would have said nothing
 * about it. `mercado-pago` is the deliberate null: its only enqueuer is its own
 * receiver function, whose build derives the queue region from the same inlined
 * FUNCTIONS_REGION, so there is no outside env to cross-check.
 */
export function crossCheckNote(codebase, tasksRegion) {
  const spec = CODEBASES[codebase];
  if (!spec?.backendVar) return null;
  const whereToSet = spec.backendConsoleOnly
    ? [
        "    Set it in THIS project's App Hosting console (backend → Environment),",
        `    never in ${spec.backendManifest} — a value there reaches EVERY`,
        "    project's backend. Then redeploy the",
      ]
    : [`    Set it in ${spec.backendManifest} (or the console), then redeploy the`];
  return [
    `⚠️  The queue/schedule functions are being created in ${tasksRegion}.`,
    `    The App Hosting BACKEND enqueues against ${spec.backendVar}, and it must`,
    `    resolve to the SAME region — otherwise the Admin SDK falls back to`,
    '    us-central1 and the task is silently dropped, with the route reporting',
    '    success (#1108).',
    '',
    ...whereToSet,
    `    backend:  ${spec.backendVar}=${tasksRegion}`,
  ].join('\n');
}

/** True when this module was run directly (`node tools/deploy-env/preflight.mjs x`). */
function isMain() {
  // ⚠️ Compare RESOLVED paths, never `file://${process.argv[1]}` — that string is
  // a no-op on Windows (drive letters + backslashes never match), which makes the
  // whole guard silently skip while exiting 0.
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  const codebase = process.argv[2];
  /* eslint-disable no-console -- deploy hook output; this IS the deliverable */

  // Validated here rather than caught below: a bad argument is a typo in a
  // `firebase.*.deploy.json` predeploy line, and it must not reach `preflight()`
  // and surface as a stack trace an operator has to decode. Everything else that
  // could throw is a genuine bug and is deliberately left to propagate — a
  // catch-all here would swallow it and let the deploy proceed unchecked.
  if (!Object.prototype.hasOwnProperty.call(CODEBASES, codebase ?? '')) {
    console.error(
      `\n✖ deploy preflight: unknown codebase '${codebase ?? '(none)'}'.\n` +
        `  Usage: node tools/deploy-env/preflight.mjs <${Object.keys(CODEBASES).join('|')}>\n`,
    );
    process.exit(1);
  }

  // Load BEFORE resolving: the preflight and prepare-deploy.mjs are SEPARATE node
  // processes, so each must read the file or they would disagree about what the
  // build is going to inline.
  let loaded;
  try {
    loaded = loadBuildEnv();
  } catch (err) {
    // Narrowed on purpose — a refusal to load is an operator message, anything
    // else is a bug and must keep its stack (rule 6).
    if (!(err instanceof BuildEnvError)) throw err;
    console.error(`
✖ deploy preflight FAILED for '${codebase}':

${err.message}
`);
    process.exit(1);
  }
  const { rows, errors, tasksRegion } = preflight(codebase, process.env, new Set(loaded.applied));
  console.log(`\ndeploy preflight — codebase '${codebase}'\n`);
  console.log(formatRows(rows));
  const note = crossCheckNote(codebase, tasksRegion);
  if (note) console.log(`\n${note}`);
  if (!process.env.GCLOUD_PROJECT?.trim()) {
    console.log(
      '\nℹ️  GCLOUD_PROJECT is unset (not run by `firebase deploy`), so TASKS_INVOKER_SA\n' +
        '    was NOT checked against the target project.',
    );
  }
  if (errors.length > 0) {
    console.error(`\n✖ deploy preflight FAILED for '${codebase}':\n`);
    for (const e of errors) console.error(`${e}\n`);
    process.exit(1);
  }
  console.log('\n✓ deploy preflight passed\n');
  /* eslint-enable no-console */
}

export { CODEBASES, REGIONS_WITHOUT_TASKS };
