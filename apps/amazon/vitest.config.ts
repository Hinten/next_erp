import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    name: '@delfrance/amazon-app',
    environment: 'node',
    // ⚠️ A date test must never be evaluated in the zone it asserts. A civil-day
    // derivation that goes through an EXPLICIT `timeZone` is indistinguishable,
    // on a machine (or an `apps/nfe` runtime) already set to
    // `America/Sao_Paulo`, from one that reads the process zone by accident.
    // Pinning the runner to UTC makes the ambient-zone binding disagree by three
    // hours instead of agreeing by luck.
    // The read switch, the listing editor switch, the four write valves, their
    // canary lists and the price preview flag are pinned to '' (which every
    // reader takes as UNSET), so a developer's shell never reaches a root that
    // hands `process.env` whole to a reader. A test's own `vi.stubEnv` still
    // wins, and `vi.unstubAllEnvs` restores ''. Literals on purpose: a config
    // imports no app module.
    // ⚠️ NEVER in `vitest.tasks.config.ts`: there the setup's read-switch refusal
    // and the functions emulator must see the REAL shell.
    // `lib/amazon/core/valvulas.test.ts` derives this roster from the constants.
    env: {
      TZ: 'UTC',
      AMAZON_CHAMADAS: '',
      AMAZON_MODO_ESTOQUE: '',
      AMAZON_MODO_PRECO: '',
      AMAZON_MODO_NFE: '',
      AMAZON_MODO_AGENDAMENTO: '',
      AMAZON_CANARIO_ESTOQUE: '',
      AMAZON_CANARIO_PRECO: '',
      AMAZON_CANARIO_NFE: '',
      AMAZON_CANARIO_AGENDAMENTO: '',
      AMAZON_PRECO_SO_VALIDACAO: '',
      AMAZON_EDITOR_ANUNCIOS: '',
    },
    // `functions/` is the deploy-artifact-only Cloud Functions codebase `amazon`
    // (not a pnpm workspace package). The parent app's tasks (tsconfig
    // `**/*.ts`, `eslint .`, this vitest config) cover it, so its tests are
    // included here.
    // `proxy.ts` (the CORS middleware) sits at the app root, outside every
    // directory glob above — its test is named explicitly or it never runs.
    include: ['{app,lib,functions}/**/*.test.ts', 'proxy.test.ts'],
    // `foo.tasks.test.ts` DOES match the include above (`*` is greedy over
    // non-slash chars), so without this an emulator suite would be collected
    // here, skip for lack of its emulator host, and report green having run
    // nothing. It belongs to its own config and script.
    // ⚠️ Deliberately UNANCHORED, unlike the include: `proxy.test.ts` shows the
    // app root is a real home for tests, and a root-level `*.tasks.test.ts`
    // would otherwise be collected by NEITHER config and so silently never run.
    // ⚠️ `exclude` REPLACES vitest's defaults rather than merging, so the
    // standard entries have to be re-listed.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      // Same trap for the Firestore-only emulator suites: a
      // `*.firestore.test.ts` would otherwise be collected here and skip green.
      // Both suffixes run in `vitest.tasks.config.ts` (ci-amazon.yml) instead.
      '**/*.firestore.test.ts',
      '**/*.tasks.test.ts',
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
