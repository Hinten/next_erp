import { defineConfig } from 'vitest/config';
import path from 'node:path';

// The `.test.ts` suites under lib/ and e2e/ that need a browser. The rest run in
// the `node` project, where a DOM test fails loud (`document is not defined`).
const DOM_TS_TESTS = [
  // React hooks through `renderHook`.
  'lib/amazon/client.test.ts',
  'lib/loja-integrada/catalogo.test.ts',
  'lib/loja-integrada/client.test.ts',
  'lib/loja-integrada/importacao.test.ts',
  'lib/marketplace/contaJobs/useContaJobFan.test.ts',
  'lib/nfe/bulkEmit.test.ts',
  'lib/produtos/assistente/rascunho.test.ts',
  'lib/shopee/kitNativo.test.ts',
  'lib/shopee/marcas.test.ts',
  'lib/shopee/variacoes.test.ts',
  // `window` or web storage, mostly behind a `typeof window` guard.
  'lib/amazon/reenvioNfe.test.ts',
  'lib/chat/draft.test.ts',
  'lib/chat/sendKey.test.ts',
  'lib/clientes/pendingEndereco.test.ts',
  'lib/firebase/client.test.ts',
  'lib/inicio/despachoPreset.test.ts',
  'lib/shopee/anuncioProduto.test.ts',
  // DOM APIs: `DOMParser`, `FileReader`, `document`, an `<a>` element.
  'lib/download/saveBlob.test.ts',
  'lib/erp-mcp/console.test.ts',
  'lib/nfe/contextoRejeicao.test.ts',
  'lib/nfe/destinatarioNFe.test.ts',
  'lib/nfe/errors.test.ts',
  'lib/nfe/export/buildCsvReport.test.ts',
  'lib/nfe/export/csv.test.ts',
  'lib/nfe/export/parseNfeReportRow.test.ts',
  'lib/produtos/assistente/sugestoesGoogle.test.ts',
  'lib/tiktok-stock/workbook.test.ts',
  // Runs a real `QueryClient`, which switches to its server defaults without `window`.
  'lib/produtos/medidas.test.ts',
];

// The Playwright specs under e2e/ are always `*.spec.ts` and run through
// `pnpm test:e2e`, not Vitest.
const EXCLUDE = ['node_modules', 'e2e/**/*.spec.ts', '.next/**'];

export default defineConfig({
  // The Next.js tsconfig sets `jsx: preserve` so SWC handles the transform in
  // production. Vitest runs source through esbuild instead — tell esbuild to
  // use the automatic JSX runtime so `.tsx` test files don't need a top-level
  // `import React` (matches the new-style React 17+ transform).
  esbuild: { jsx: 'automatic' },
  test: {
    // ⚠️ The two projects PARTITION the suite: `node` takes the lib/ and e2e/
    // `.test.ts` files minus DOM_TS_TESTS, jsdom takes everything else. Change one
    // glob and you must change the other, or a file runs twice or nowhere
    // (`vitest-config-partition.test.js` in config-eslint reds on both).
    projects: [
      {
        // Carries the `@` alias and the esbuild JSX setting into the project.
        extends: true,
        test: {
          name: '@delfrance/web',
          environment: 'jsdom',
          setupFiles: ['./vitest.setup.ts'],
          include: [
            '{app,components}/**/*.test.{ts,tsx}',
            '{lib,e2e}/**/*.test.tsx',
            ...DOM_TS_TESTS,
          ],
          exclude: EXCLUDE,
        },
      },
      {
        extends: true,
        test: {
          name: '@delfrance/web:node',
          environment: 'node',
          // e2e/**/*.test.ts are unit tests of the e2e infra itself (e.g.
          // globalSetup's mandatory-auth-env guard), and plain node like lib/.
          include: ['{lib,e2e}/**/*.test.ts'],
          exclude: [...EXCLUDE, ...DOM_TS_TESTS],
        },
      },
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
