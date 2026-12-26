import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests other packages from their source, so they don't have to be built first.
  ssr: { resolve: { conditions: ['@herald/source', 'module', 'node', 'development|production'] } },
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: './test/global-setup.ts',
    fileParallelism: false, // the test files share one database
    env: {
      DATABASE_URL: 'postgres://herald:herald@localhost:5433/herald_test_hermes',
      ADMIN_KEY: 'test-admin-key',
      RETRY_DELAYS_MS: '20,20,20,20',
      SEND_TIMEOUT_MS: '200',
      STUCK_TIMEOUT_MS: '1000',
      POLL_INTERVAL_MS: '10',
    },
  },
});
