import path from 'node:path';
import { defineConfig } from 'vitest/config';

import { loadRepoRootEnv } from '@delfrance/config-vitest/env';

// Mercado Livre STAGING suite — the `*.staging.test.ts` files, run against the
// REAL staging Firestore (Enterprise edition) by `ML staging Enterprise queries`
// in .github/workflows/ci-mercado-livre.yml, or locally by `test:staging`.
//
// The Enterprise emulator covers query behavior and cursors. Staging
// covers planner decisions and read counters for the #1200 audit queries.
//
// Disjoint from the other three BY SUFFIX: `vitest.config.ts` excludes
// `**/*.staging.test.ts` (it matches that config's `*.test.ts` include), and the
// two emulator configs only include their own suffix. A name ending in
// `.staging.test.ts` can match neither of theirs.
//
// Credentials come from the repo-root `.env` + `.env.local` (the
// `@delfrance/config-vitest` loader the NF-e suites use), shell env winning:
// `FIREBASE_PROJECT_ID` plus `FIREBASE_SERVICE_ACCOUNT` (inline JSON) or
// `FIREBASE_SERVICE_ACCOUNT_PATH` (resolved against the repo root here, so the
// conventional `.ignore/service_account.json` works from this app's cwd).
// Without them every suite SKIPS locally — and FAILS in CI, see
// vitest.staging.setup.ts.
//
// ⚠️ Never set `passWithNoTests`, and never add `--changed`/`--related` to the
// script — each forces it true, and a mis-globbed `include` would exit 0.
const envFromFiles = loadRepoRootEnv({
  configFileUrl: import.meta.url,
  resolveRelativePaths: ['FIREBASE_SERVICE_ACCOUNT_PATH'],
});

export default defineConfig({
  test: {
    name: '@delfrance/mercado-livre-app:staging',
    environment: 'node',
    // Same anchored shape as the emulator configs (an unanchored `**/` walks
    // node_modules), with the mirror-image root-level entry: a root-level
    // `*.staging.test.ts` must not match NO config.
    include: ['{app,lib,functions}/**/*.staging.test.ts', '*.staging.test.ts'],
    setupFiles: ['./vitest.staging.setup.ts'],
    env: { ...envFromFiles, ...process.env },
    // Real network, real project: a cold gRPC channel + token mint, then a few
    // dozen round trips per suite. Generous so "slow" never reads as "broken" —
    // and ⚠️ BOUNDED BY THE CI JOB: `ML staging Enterprise queries`
    // (ci-mercado-livre.yml) sets `timeout-minutes` to cover the SUM of these
    // plus install, so a hung staging call times out HERE and `afterAll`'s
    // cleanup still runs. Two files today: the link audit (2 cases × 60s +
    // beforeAll 120s + afterAll 120s = 6 min) and the price plan (3 cases × 60s
    // + beforeAll 120s + its own afterAll limit of 240s = 9 min), 15 min in all.
    // A runner kill skips the cleanup, leaving rows on staging and a
    // `cancelled` gate. Raise one of these, add a case or a file, or give a
    // hook its own limit, and re-check that job's budget.
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Suites share one staging project; serialise FILES so two of them never
    // contend for the same quota window. Isolation between RUNS (CI push + PR,
    // two developers) is each suite's own per-run id prefix.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
