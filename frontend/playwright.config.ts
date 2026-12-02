import { defineConfig } from '@playwright/test'

// Smoke tests of the real console against a real cluster:
//   E2E_URL=http://127.0.0.1:9000 E2E_TOKEN=<token with cluster-admin rights> npx playwright test
// They create the project "e2e-smoke" and delete it at the end. Without the variables they are skipped.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_URL ?? 'http://127.0.0.1:9000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  outputDir: process.env.E2E_OUTPUT ?? 'test-results',
})
