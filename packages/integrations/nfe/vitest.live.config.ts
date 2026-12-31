import { configDefaults, defineConfig } from 'vitest/config';

import offline from './vitest.config';

// The LIVE suites of this package, run by `test:live` only:
// `*.homologacao.test.ts` transmit at SEFAZ homologação (each emission holds a
// número forever) and `*.staging.test.ts` write to the staging Firestore.
// `vitest.config.ts` excludes both suffixes, so a plain `pnpm test` or
// `turbo run test` can no longer reach either with credentials in `.env.local`.
//
// Spread from the offline config on purpose: the env hoist and the
// NFE_AMBIENTE / NFE_ALLOW_PRODUCAO pin are then one object, never a second
// copy that could stop pinning. `test/safety/test-env-pin.test.ts` proves it.
//
// ⚠️ Never set `passWithNoTests`, and never add `--changed`/`--related` to the
// script: each forces it true, and a filter that matches nothing would exit 0.
export default defineConfig({
  ...offline,
  test: {
    ...offline.test,
    include: ['test/**/*.homologacao.test.ts', 'test/**/*.staging.test.ts'],
    // Not the offline exclude: that one is what keeps these files out.
    exclude: configDefaults.exclude,
  },
});
