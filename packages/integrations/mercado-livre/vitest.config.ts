import { defineConfig } from 'vitest/config';

// Offline unit suite — node environment, no Firebase/cert/env needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
