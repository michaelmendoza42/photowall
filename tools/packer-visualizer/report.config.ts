import { defineConfig } from 'vitest/config';

// Runs only the packer report (npm run report:packer), never with the tests.
export default defineConfig({
  test: {
    include: ['tools/packer-visualizer/report.test.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 600_000,
  },
});
