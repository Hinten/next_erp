import { configDefaults, defineConfig } from 'vitest/config';

// The only `.test.ts` suites that need a DOM (`sessionStorage`, `renderHook`).
// Every other `.test.ts` is pure logic and skips jsdom and the Mantine/RTL setup,
// so a DOM test that lands there fails loud (`document is not defined`).
const DOM_TS_TESTS = [
  'src/table/listViewMemory.test.ts',
  'src/table/useCollectionMonitor.test.ts',
  'src/table/useTableUrlState.test.ts',
];

export default defineConfig({
  test: {
    // Complementary by construction: `.tsx` + the list above, vs `.ts` minus it.
    projects: [
      {
        test: {
          name: '@delfrance/ui',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx', ...DOM_TS_TESTS],
          setupFiles: ['./vitest.setup.ts'],
        },
      },
      {
        test: {
          name: '@delfrance/ui:node',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          // `exclude` replaces vitest's defaults instead of extending them.
          exclude: [...configDefaults.exclude, ...DOM_TS_TESTS],
        },
      },
    ],
  },
});
