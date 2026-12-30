import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@delfrance/schemas',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Files share one module graph per worker, since re-importing the barrel cost more
    // than the tests. A file that changes process state (TZ, a spy) must restore it.
    // ⚠️ Keep the default `forks` pool: a worker thread ignores `process.env.TZ`.
    isolate: false,
  },
});
