import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CODEBASES } from './preflight.mjs';

/**
 * Two repo invariants about every BUILT Cloud Functions bundle, proved on ONE
 * build per codebase (`builtBundle` below): firebase-tools' trigger analysis can
 * load it, and the region reaches it as a literal.
 *
 * ⚠️ They share a file because they share the build. Vitest isolates test files
 * in separate workers, so two files cannot share an in-memory build — as two
 * files these suites esbuilt every codebase twice per run.
 *
 * ── 1. Every bundle can be LOADED the way firebase-tools' trigger analysis loads
 * it, and declares at least one endpoint.
 *
 * WHY THIS EXISTS. A `firebase deploy --only functions:<codebase>` starts by
 * spawning the SDK's own `firebase-functions` bin inside the artifact, which
 * imports `index.js` and serialises every exported trigger. If that import throws,
 * nothing deploys — and nothing BEFORE the deploy ever imports the bundle:
 * typecheck and lint read the sources, vitest runs them unbundled, and the
 * inlining suite builds every bundle but only reads it as text.
 *
 * It was broken exactly that way, for five weeks, in `nfe`. Its `build.mjs` did not
 * list `@google-cloud/firestore` as external, so the day the Simples apuração
 * runner started importing `@google-cloud/firestore/pipelines` (9b6785de3) the
 * bundle inlined the SDK — and with it google-gax, which reads `__dirname` at
 * module load. The output is ESM, where `__dirname` does not exist, so the artifact
 * threw `ReferenceError: __dirname is not defined in ES module scope` on import.
 * Every gate stayed green; the first signal would have been the next human deploy
 * failing at trigger analysis.
 *
 * So the loading suite runs that same bin over each built bundle, with the same
 * `FUNCTIONS_MANIFEST_OUTPUT_PATH` contract firebase-tools uses. It is offline:
 * loading a bundle defines triggers, it does not reach any Google API.
 *
 * ⚠️ The bundle is written INSIDE the owning app's `node_modules/.cache/`, not in
 * the OS tmpdir. Its externals (`firebase-admin`, `firebase-functions`,
 * `@google-cloud/firestore`, …) are plain imports resolved by walking up from the
 * bundle's own directory, so a tmpdir bundle would fail to load for a reason the
 * deploy never has — and `prepare-deploy.mjs` solves the same problem with a
 * `node_modules` junction. `.cache` rather than `dist/` because builds wipe
 * `dist/`, and turbo may run one concurrently with this test.
 *
 * ── 2. A region that `build.mjs` `define`s must actually reach the BUNDLE as a
 * literal — including inside the enqueuers, not just `options.ts`.
 *
 * WHY THIS EXISTS. esbuild's `define` substitutes a **static member expression**
 * (`process.env.FUNCTIONS_REGION`) and nothing else. That makes the invariant
 * depend on the SHAPE of the read, which is invisible at every call site and
 * survives typecheck, lint and the whole test suite.
 *
 * It was broken exactly once, by the change that introduced `requireRegion`: the
 * first version took `(names, process.env)` and indexed the env dynamically. Every
 * enqueuer compiled to a live `process.env` read, the deploy artifact ships no
 * `.env`, and gen2/Cloud Run exposes no region variable — so post-deploy every
 * enqueue would have thrown `MissingRegionError`: `finalizarBalanco` →
 * `processarBalanco`, and the whole Mercado Livre fan-out.
 *
 * ⚠️ **No other check could have caught it.** The emulator lanes set the region in
 * the job `env:` and `emulators:exec` inherits the shell, so the dynamic read
 * resolved there and would have failed only in the cloud — the same "green in CI,
 * broken in production" shape the region work exists to remove. Reading the built
 * artifact is the only evidence that the substitution happened.
 *
 * ⚠️ The assertion has to target the CALL SITES, not the bundle as a whole. The
 * first version of this guard asserted "the value appears somewhere and
 * `process.env.X` appears nowhere" — and a mutation test proved it useless:
 * `options.ts` reads the variable statically and always gets the literal, so the
 * value is present even when every enqueuer reads dynamically. It reproduced the
 * original bug's own blind spot. So instead: every `requireRegion(` in the built
 * bundle must be an object literal, and every defined region key inside one must
 * carry a quoted literal rather than a live read.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

/**
 * Unlikely to collide with anything esbuild emits, and obvious in a failure.
 *
 * ⚠️ The loading suite runs on the same sentinel-region bundles: the SDK's manifest
 * loader records an endpoint's region without validating it. A real region id
 * could not serve both suites — bundled code can contain one by coincidence, and
 * "the value reaches the bundle" would then pass on a build that inlined nothing.
 */
const SENTINEL = 'sentinel-region-42';

/**
 * The region variables each codebase inlines, taken from the preflight's own
 * table: a `null` default there means "region, no default" (see its ⚠️). Deriving
 * them keeps this guard from drifting away from what the builds actually define.
 */
function regionVarsOf(spec) {
  return Object.entries(spec.inlined)
    .filter(([, fallback]) => fallback === null)
    .map(([name]) => name);
}

const codebases = Object.entries(CODEBASES);

/**
 * Every region variable any codebase inlines, each with a DISTINCT sentinel — so
 * a bundle carrying one variable's value proves nothing about another's. One
 * environment for every build, because the builds overlap.
 */
const regionEnv = Object.fromEntries(
  [...new Set(codebases.flatMap(([, spec]) => regionVarsOf(spec)))].map((name, i) => [
    name,
    `${SENTINEL}-${i}`,
  ]),
);

/**
 * CALLS to `requireRegion`, never its declaration — the bundled `@delfrance/core`
 * module contributes `function requireRegion(candidates) {`, which would otherwise
 * be counted and reported as a non-literal call.
 */
const CALL = /(?<!function )requireRegion\(\s*/g;

/**
 * The nearest ancestor of `dir` whose `node_modules` holds the Functions SDK — the
 * directory the deploy junction points at. For a nested codebase
 * (`apps/nfe/functions`) that is the parent app, which owns the install.
 */
function installRootOf(dir) {
  for (let d = dir; d !== dirname(d); d = dirname(d)) {
    if (existsSync(join(d, 'node_modules', 'firebase-functions', 'package.json'))) return d;
  }
  throw new Error(`no node_modules/firebase-functions above ${dir} — run \`pnpm install\``);
}

/** The SDK's own manifest bin, from its package.json — the one firebase-tools spawns. */
function functionsBin(installRoot) {
  const sdkDir = join(installRoot, 'node_modules', 'firebase-functions');
  const { bin } = JSON.parse(readFileSync(join(sdkDir, 'package.json'), 'utf8'));
  const rel = typeof bin === 'string' ? bin : bin['firebase-functions'];
  return join(sdkDir, rel);
}

/**
 * Run `script` under this Node and resolve with its exit status and stderr. Never
 * rejects on a non-zero exit — the status IS the assertion.
 */
function run(script, options) {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [script],
      { ...options, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        done({ status: error ? (error.code ?? 1) : 0, stderr: stderr || String(error ?? '') });
      },
    );
  });
}

/** The last lines of a child's stderr — the throw site, without 300 frames of bundle. */
function tail(text, lines = 12) {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

const builds = new Map();
const outDirs = [];

/**
 * Build `codebase` once per run and hand every caller the same result. The
 * PROMISE is memoised, not the value: the loading cases run concurrently, and a
 * failed build must fail every test that needed it rather than be retried.
 */
function builtBundle(codebase, spec) {
  let pending = builds.get(codebase);
  if (!pending) {
    pending = (async () => {
      const buildScript = resolve(REPO_ROOT, spec.buildScript);
      const installRoot = installRootOf(dirname(buildScript));
      const cacheDir = join(installRoot, 'node_modules', '.cache');
      mkdirSync(cacheDir, { recursive: true });
      const outDir = mkdtempSync(join(cacheDir, `bundle-test-${codebase}-`));
      outDirs.push(outDir);
      const outfile = join(outDir, 'index.js');

      // `pathToFileURL`, not a hand-built `file://` string: correct on Windows,
      // and it stops vite's dynamic-import-vars plugin warning "Invalid URL"
      // on every run.
      const { bundle } = await import(pathToFileURL(buildScript).href);
      await bundle(outfile);
      return { installRoot, outDir, built: readFileSync(outfile, 'utf8') };
    })();
    builds.set(codebase, pending);
  }
  return pending;
}

const previous = {};

beforeAll(() => {
  for (const [name, value] of Object.entries(regionEnv)) {
    previous[name] = process.env[name];
    process.env[name] = value;
  }
});

afterAll(() => {
  for (const outDir of outDirs) rmSync(outDir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('every Cloud Functions bundle loads under firebase-tools trigger analysis', () => {
  it('covers every codebase in the preflight table', () => {
    // Anti-vacuous: `CODEBASES` is the source of the loop below. Nine today — if
    // it ever came back empty, every per-codebase case would vanish with it.
    expect(codebases.length).toBeGreaterThanOrEqual(9);
  });

  // ⚠️ Each case bundles up to ~6 MB with esbuild and then imports it in a child
  // Node process — ~10s apiece, 85s for the eight run one after another, hence
  // `concurrent`. The timeout is generous on purpose, like the inlining suite's:
  // it is here to catch a hang, not to police build speed.
  it.concurrent.each(codebases)(
    '%s',
    async (codebase, spec) => {
      const { installRoot, outDir, built } = await builtBundle(codebase, spec);

      // No Functions bundle may inline Next.js. The nested codebases import their
      // parent app's `lib/` — and `apps/mercado-pago/functions` serves the very
      // handlers its retired App Hosting routes did — so one stray `next/server`
      // import in a shared file would drag the framework into the artifact, where
      // nothing provides what it expects. esbuild's per-module path comments are
      // what this reads; a deliberate `next/server` leak was shown to match.
      expect(
        built,
        `${spec.buildScript}: the bundle inlines Next.js — some file it reaches imports \`next/*\``,
      ).not.toMatch(/[\\/]node_modules[\\/]next[\\/]/);
      // The fields of the artifact manifest the loader reads: ESM, entry point.
      writeFileSync(
        join(outDir, 'package.json'),
        JSON.stringify({ type: 'module', main: 'index.js' }) + '\n',
      );

      const manifestPath = join(outDir, 'functions.json');
      const child = await run(functionsBin(installRoot), {
        // ⚠️ cwd, not an argument: the bin ignores a lone directory argument
        // and loads `.`.
        cwd: outDir,
        env: {
          ...process.env,
          GCLOUD_PROJECT: 'demo-erp',
          FUNCTIONS_MANIFEST_OUTPUT_PATH: manifestPath,
        },
      });

      expect(
        child.status,
        [
          `${spec.buildScript}: the bundle does not load — \`firebase deploy\` would`,
          'fail at trigger analysis before deploying anything. A common cause is a',
          'dependency that should be EXTERNAL being inlined into the ESM bundle',
          '(`__dirname` / `require` at module scope); compare its `external` list',
          'with apps/shopee/functions/build.mjs.',
          '',
          tail(child.stderr),
        ].join('\n'),
      ).toBe(0);

      const { endpoints } = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(
        Object.keys(endpoints ?? {}),
        `${spec.buildScript}: the bundle loads but declares no function`,
      ).not.toEqual([]);
    },
    120_000,
  );
});

describe('build.mjs inlines the region into the bundle, not just options.ts', () => {
  it('every codebase inlines its region at every requireRegion call site', async () => {
    // ⚠️ Only the codebases that BUNDLE an enqueuer can be checked. mercado-pago
    // and whatsapp keep theirs in the Next app (`lib/…`), whose region comes from
    // apphosting.yaml at runtime rather than from a `define` — their functions
    // bundle legitimately contains no call. So the anti-vacuous assertion is on
    // the TOTAL below, not per codebase.
    let callsChecked = 0;
    const offenders = [];

    for (const [codebase, spec] of codebases) {
      // Already built by the loading suite above, unless this test runs alone.
      const { built } = await builtBundle(codebase, spec);

      // 1. Every call must be an object literal. The dynamic-env shape that
      //    broke this — `requireRegion(names, process.env)`, or anything
      //    computing the object — is not one, and `define` cannot see inside it.
      for (const m of built.matchAll(CALL)) {
        callsChecked += 1;
        if (built[m.index + m[0].length] !== '{') {
          offenders.push(
            `${codebase}: a requireRegion call is not an object literal — ` +
              '`define` cannot substitute inside a computed argument',
          );
        }
      }

      // 2. Inside those literals, a DEFINED region must be a quoted literal. A
      //    surviving read resolves to undefined in the cloud, where the artifact
      //    ships no `.env` and Cloud Run exposes no region variable.
      for (const name of regionVarsOf(spec)) {
        for (const _ of built.matchAll(new RegExp(`${name}:\\s*process\\.env`, 'g'))) {
          offenders.push(
            `${codebase}: \`${name}\` is still read at runtime inside a ` +
              'requireRegion call — the build did not inline it there',
          );
        }
        if (!built.includes(regionEnv[name])) {
          offenders.push(
            `${codebase}: ${spec.buildScript} defines ${name}, but its value ` +
              'never reaches the bundle at all — check the `define` map',
          );
        }
      }
    }

    expect(
      offenders,
      [
        'esbuild `define` only substitutes a STATIC member expression, so the',
        'region reaches the bundle only when each call site is written',
        '`requireRegion({ VAR: process.env.VAR })`. Where it does not, the read',
        'stays live — and resolves to undefined after a deploy, so every enqueue',
        'throws while CI stays green (the emulator lanes have the variable in the',
        'shell).',
        '',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);

    // Anti-vacuous: if the enqueuers stop being bundled, or the call is renamed,
    // every loop above iterates nothing and this suite passes having built five
    // bundles and checked none of them.
    expect(
      callsChecked,
      'No requireRegion call was found in ANY functions bundle. Either the ' +
        'enqueuers left those codebases or the call was renamed — either way this ' +
        'guard is no longer checking anything.',
    ).toBeGreaterThan(0);

    // ⚠️ Five esbuild bundles do not fit vitest's 5s default. This timed out at
    // 5105ms on a CI runner while taking ~1s locally — exactly the margin that
    // reads as a flake and is not one. Generous on purpose: the number is here to
    // catch a hang, not to police build speed.
  }, 120_000);
});
