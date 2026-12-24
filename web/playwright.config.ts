import { defineConfig } from '@playwright/test';

/**
 * `npm run e2e`: the site and its server together, against a running `docker compose up`. Uses the installed Google
 * Chrome; CI has no graphics card, so it draws on the processor with the Chromium that Playwright downloads.
 * E2E_SOFTWARE_GL=1 does the same drawing locally.
 */
const ci = Boolean(process.env.CI);
const software = ci || Boolean(process.env.E2E_SOFTWARE_GL);

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'test-results/e2e',
  fullyParallel: true,
  workers: 2,
  forbidOnly: ci,
  // The analysis tests clone from github.com. A test that needs its second try is reported as flaky.
  retries: ci ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    ...(ci ? {} : { channel: 'chrome' }),
    launchOptions: { args: software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] },
    viewport: { width: 1280, height: 800 },
    contextOptions: { reducedMotion: 'reduce' },
    trace: ci ? 'on-first-retry' : 'off',
    screenshot: 'only-on-failure',
  },
});
