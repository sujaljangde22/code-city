import { defineConfig } from '@playwright/test';

/** Checks that need a real WebGL context: `npm run test:gpu`. Uses the installed Google Chrome. */
export default defineConfig({
  testDir: '.',
  testMatch: '*.gpu.ts',
  workers: 1,
  timeout: 60_000,
  use: { channel: 'chrome', viewport: { width: 960, height: 600 }, contextOptions: { reducedMotion: 'reduce' } },
  reporter: 'list',
});
