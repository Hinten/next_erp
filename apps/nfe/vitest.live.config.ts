import { configDefaults, defineConfig } from 'vitest/config';

import offline from './vitest.config';

// The LIVE suites of this app, run by `test:live` only: `*.homologacao.test.ts`
// emit at SEFAZ homologação through the orchestrator (each emission holds a
// número forever) and seed fixtures on the staging Firestore.
// `vitest.config.ts` excludes the live suffixes, so a plain `pnpm test` or
// `turbo run test` can no longer reach either with credentials in `.env.local`.
//
// Spread from the offline config on purpose: the env hoist, the `@` alias and
// the NFE_AMBIENTE / NFE_ALLOW_PRODUCAO pin are then one object, never a second
// copy that could stop pinning. `test/lib/nfe/test-env-pin.test.ts` proves it.
//
// ⚠️ Never set `passWithNoTests`, and never add `--changed`/`--related` to the
// script: each forces it true, and a filter that matches nothing would exit 0.
export default defineConfig({
  ...offline,
  test: {
    ...offline.test,
    name: '@delfrance/nfe-app:live',
    // Same two roots as the offline include, live suffixes only.
    include: ['{test,functions}/**/*.homologacao.test.ts', '{test,functions}/**/*.staging.test.ts'],
    // Not the offline exclude: that one is what keeps these files out.
    exclude: configDefaults.exclude,
  },
});
