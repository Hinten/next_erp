import { configDefaults, defineConfig } from 'vitest/config';
import path from 'node:path';

import { loadRepoRootEnv } from '@delfrance/config-vitest/env';

// Hoist `.env` + `.env.local` from the repo root so the orchestrator
// homologação test (vitest.live.config.ts, which spreads this config) picks up
// NFE_CERT_* / NFE_TEST_IE / FIREBASE_* without callers having to wrap vitest
// in `dotenv -e ../../.env.local`. Shell env wins over file values.
const envFromFiles = loadRepoRootEnv({
  configFileUrl: import.meta.url,
  resolveRelativePaths: ['NFE_CERT_PATH', 'FIREBASE_SERVICE_ACCOUNT_PATH'],
});

export default defineConfig({
  test: {
    name: '@delfrance/nfe-app',
    environment: 'node',
    // `functions/` holds the deploy-artifact-only `nfe` Cloud Functions codebase
    // (a sub-build of this app, not a workspace package) — its tests live next to
    // the code, so include them here too.
    // `proxy.ts` (the CORS middleware) sits at the app root, outside both globs
    // above — name its test explicitly or it never runs.
    include: ['test/**/*.test.ts', 'functions/**/*.test.ts', 'proxy.test.ts'],
    // The LIVE suites match the include above, and with credentials in
    // `.env.local` a plain `vitest run` would transmit at SEFAZ homologação and
    // write to the staging Firestore. They belong to vitest.live.config.ts /
    // `test:live`. Unanchored, so no directory can hold a live file this misses.
    // ⚠️ `exclude` REPLACES vitest's defaults, hence the spread.
    exclude: [...configDefaults.exclude, '**/*.homologacao.test.ts', '**/*.staging.test.ts'],
    // ⚠️ The two NF-e keys are pinned AFTER both spreads, on purpose: neither a
    // repo-root `.env.local` nor the shell can point a Vitest run of this app at
    // SEFAZ produção — `getNFeRuntime()` resolves tpAmb from `NFE_AMBIENTE`, and the
    // transport guards honour only `NFE_ALLOW_PRODUCAO === 'true'`. A test that needs
    // produção semantics stubs them inside the test (`vi.stubEnv`).
    // `test/lib/nfe/test-env-pin.test.ts` proves the pin holds.
    env: { ...envFromFiles, ...process.env, NFE_AMBIENTE: 'homologacao', NFE_ALLOW_PRODUCAO: '' },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
