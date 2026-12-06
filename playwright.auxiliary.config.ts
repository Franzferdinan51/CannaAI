import { defineConfig, devices } from '@playwright/test';

/** Configuration for Playwright suites that live outside tests/e2e. */
export default defineConfig({
  testDir: './tests',
  timeout: 60 * 1000,
  fullyParallel: true,
  reporter: 'line',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5174',
    // The NewUI service worker would bypass page.route mocks; block it.
    serviceWorkers: 'block',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  },
  // The suites drive the Vite NewUI on :5174, which proxies /api calls to
  // the backend (`next start`) on :3000; both servers run during the suites.
  webServer: [
    {
      command: 'npm run test:server',
      url: 'http://localhost:3000/api/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000
    },
    {
      command: 'npm run test:ui-server',
      url: 'http://localhost:5174',
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000
    }
  ]
});
