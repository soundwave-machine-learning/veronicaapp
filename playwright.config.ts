import { defineConfig, devices } from '@playwright/test';

/**
 * The browser tests run the real production build (`NODE_ENV=production`,
 * password required), each server on its own brand-new database:
 * - port 3200: the main workflows (signed in once by e2e/auth.setup.ts)
 * - port 3201: sign-in and first-run tests, starting from an empty database
 * - port 3202: Sprint-01 Today screen checks (exact money totals need their own database)
 * - port 3203: v1.1 sprint checks (files 4-*.spec.ts and up), on their own database
 *
 * Spec files are matched by FILE NAME only, so a folder name such as "SPRINT-01-QA" can never make a
 * project pick up the wrong files (found in the Sprint-01 independent QA).
 */
const specFile = (prefix: string) => new RegExp(String.raw`(^|[\\/])${prefix}-[^\\/]*\.spec\.ts$`);
export const E2E_PASSWORD = 'e2e-test-password';
export const STORAGE_STATE = '.e2e-data/signed-in.json';
const run = Date.now();

const server = (port: number, name: string) => ({
  command: 'node dist/server/server/index.js',
  url: `http://localhost:${port}/api/health`,
  reuseExistingServer: false,
  env: {
    PORT: String(port),
    DATABASE_PATH: `.e2e-data/${name}-${run}.db`,
    NODE_ENV: 'production',
    // Test servers stay on this computer only (production would listen on all interfaces).
    LISTEN_HOST: '127.0.0.1',
    APP_PASSWORD: E2E_PASSWORD,
    // The machine's own zone (UTC on CI). Business dates follow the server zone until one is chosen in
    // Settings (SUP-3), so the tests' "today" (helpers.ts, this machine's calendar) is the business today.
    TZ: process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
});

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'first-run',
      testMatch: specFile('0'),
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: 'http://localhost:3201' },
    },
    { name: 'sign-in', testMatch: /(^|[\\/])auth\.setup\.ts$/, use: { baseURL: 'http://localhost:3200' } },
    {
      name: 'desktop',
      testMatch: specFile('[12]'),
      dependencies: ['sign-in'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        baseURL: 'http://localhost:3200',
        storageState: STORAGE_STATE,
      },
    },
    {
      name: 'sprint-01',
      testMatch: specFile('3'),
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: 'http://localhost:3202' },
    },
    {
      name: 'v1-1',
      testMatch: specFile('[4-9]'),
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: 'http://localhost:3203' },
    },
  ],
  webServer: [server(3200, 'workflows'), server(3201, 'first-run'), server(3202, 'sprint-01'), server(3203, 'v1-1')],
});
