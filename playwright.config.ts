import { defineConfig } from '@playwright/test';

/**
 * E2E config. Locally: `BASE_URL=http://localhost:3000 npx playwright test`.
 * In CI, the workflow boots `next start` after build. Cloud agents: Chromium
 * is preinstalled at /opt/pw-browsers (do not run `playwright install`).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chrome', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
