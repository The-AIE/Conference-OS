/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { defineConfig } from '@playwright/test';

const useHttpsBaseURL = process.env.BASE_URL?.startsWith('https://') ?? false;

/**
 * E2E config. Locally: `BASE_URL=http://localhost:3000 npx playwright test`.
 * In CI, the workflow boots `next start` after build. Cloud agents: Chromium
 * is preinstalled at /opt/pw-browsers (do not run `playwright install`).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  reporter: process.env.CI
    ? [['line'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : 'list',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    ignoreHTTPSErrors: useHttpsBaseURL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /clerk-global-setup\.ts/,
    },
    {
      name: 'desktop-chrome',
      dependencies: ['setup'],
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'tablet',
      dependencies: ['setup'],
      use: { viewport: { width: 820, height: 1180 }, hasTouch: true },
    },
    {
      name: 'mobile',
      dependencies: ['setup'],
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
