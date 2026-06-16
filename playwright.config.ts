import { defineConfig, devices } from '@playwright/test';

const PORT = 43173;
const SECRET_KEY = 'a'.repeat(64);
const DB_PATH = './data/e2e.db';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  // Run tests in sequence — we share a single db + server instance.
  workers: 1,
  // Retry once on CI to avoid flaky infra failures.
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Don't follow redirects automatically so we can assert on them.
    // (Individual tests set followRedirects as needed.)
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] }
    }
  ],
  webServer: {
    // Build is done by `npm run test:e2e` (npm run build && playwright test).
    // Here we just start the already-built server.
    command: `DATABASE_PATH=${DB_PATH} SECRET_KEY=${SECRET_KEY} ORIGIN=http://localhost:${PORT} PORT=${PORT} MUSIC_ROOT=./data/e2e-music node build`,
    port: PORT,
    reuseExistingServer: false,
    timeout: 30_000
  }
});
