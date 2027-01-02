import { defineConfig, devices } from '@playwright/test';

/** Every test starts its own Crewline from the built package, so run `npm run build` first. E2E_CHANNEL=msedge or chrome uses a browser that is installed already. */
const channel = process.env.E2E_CHANNEL ?? (process.platform === 'win32' && !process.env.CI ? 'msedge' : undefined);

export default defineConfig({
  testDir: '.', testMatch: '*.e2e.ts', outputDir: '../test-results',
  fullyParallel: true, workers: process.env.CI ? 2 : 3, forbidOnly: !!process.env.CI, retries: process.env.CI ? 1 : 0,
  timeout: 600_000, expect: { timeout: 30_000 },
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]] : 'list',
  use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 860 }, channel, trace: 'retain-on-failure', screenshot: 'only-on-failure', actionTimeout: 30_000 },
});
