import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import {
  E2E_DIRECTORY_PORT, E2E_DISCORD_PORT, E2E_EMBED_HOST_ORIGIN, E2E_DISCORD_STAFF_WEBHOOK_URL, E2E_IAM_API_KEY, E2E_IAM_PORT, E2E_PORT, E2E_SETUP_PASSWORD,
} from './tests/e2e/fixtures';

/**
 * Browser tests (AGT web app spec TEST-6). Playwright starts the built server with a fresh data directory, a test
 * config.yaml and a setup password, so every run starts from first run. Run with `npm run test:e2e`.
 */

// This file is also loaded by the worker processes; they inherit the directory made by the main process.
process.env.DISPATCH_E2E_DIR ??= mkdtempSync(path.join(tmpdir(), 'dispatch-e2e-'));
const dir = process.env.DISPATCH_E2E_DIR;
writeFileSync(path.join(dir, 'config.yaml'), [
  'server:',
  `  port: ${E2E_PORT}`,
  // The app's own address: Discord messages (discord.spec.ts) need it, and the Atom feed exists with it.
  'site:',
  `  publicUrl: http://127.0.0.1:${E2E_PORT}`,
  'storage:',
  `  dataDir: ${path.join(dir, 'data')}`,
  // Generous limits: the suite signs in more often than a person would.
  'rateLimits:',
  '  login: { max: 1000 }',
  '  setup: { max: 1000 }',
  // AGT sign-in against the fake AGT IAM (IAM-11); iam.enabled stays a dashboard setting so the tests can switch it.
  'iam:',
  `  baseUrl: http://127.0.0.1:${E2E_IAM_PORT}`,
  '  appId: app-e2e',
  '  roleMap:',
  '    SUBADMIN1: Editor',
  // The civilization list syncs from the fake directory (civilizations.spec.ts, FET-7), never the real one.
  // The embed may be framed by the page embed.spec.ts serves on this loopback origin (EMB-3).
  'embed:',
  `  allowedOrigins: ['${E2E_EMBED_HOST_ORIGIN}']`,
  'civilizations:',
  `  sourceUrl: http://127.0.0.1:${E2E_DIRECTORY_PORT}/civilizations.csv`,
  '',
].join('\n'));

export default defineConfig({
  testDir: 'tests/e2e',
  // One server and one data directory, changed by the tests (first-run setup, created content).
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    trace: 'retain-on-failure',
    // Only for a machine whose Chromium does not match this Playwright version (not needed in CI).
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: 'setup', testMatch: /setup\.e2e\.ts$/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'chromium',
      testMatch: /\.spec\.ts$/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    // The fake AGT IAM the app's AGT sign-in calls (iam.spec.ts, IAM-11).
    {
      command: 'node tests/e2e/fake-iam.ts',
      url: `http://127.0.0.1:${E2E_IAM_PORT}/health`,
      reuseExistingServer: false,
      env: { FAKE_IAM_PORT: String(E2E_IAM_PORT), FAKE_IAM_API_KEY: E2E_IAM_API_KEY, PATH: process.env.PATH ?? '' },
      stdout: 'ignore',
      stderr: 'pipe',
    },
    // The fake Discord webhook the staff messages and test messages go to (discord.spec.ts, DSC-7).
    {
      command: 'node tests/e2e/fake-discord.ts',
      url: `http://127.0.0.1:${E2E_DISCORD_PORT}/health`,
      reuseExistingServer: false,
      env: { FAKE_DISCORD_PORT: String(E2E_DISCORD_PORT), PATH: process.env.PATH ?? '' },
      stdout: 'ignore',
      stderr: 'pipe',
    },
    // The fake civilization directory the Civilizations tab syncs from (civilizations.spec.ts, FET-7).
    {
      command: 'node tests/e2e/fake-directory.ts',
      url: `http://127.0.0.1:${E2E_DIRECTORY_PORT}/health`,
      reuseExistingServer: false,
      env: { FAKE_DIRECTORY_PORT: String(E2E_DIRECTORY_PORT), PATH: process.env.PATH ?? '' },
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'node dist-server/index.mjs',
      url: `http://127.0.0.1:${E2E_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        AGT_DISPATCH_CONFIG_FILE: path.join(dir, 'config.yaml'),
        AGT_DISPATCH_SETUP_PASSWORD: E2E_SETUP_PASSWORD,
        AGT_DISPATCH_IAM_API_KEY: E2E_IAM_API_KEY,
        AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL: E2E_DISCORD_STAFF_WEBHOOK_URL,
        NODE_ENV: 'production',
      },
    },
  ],
});
