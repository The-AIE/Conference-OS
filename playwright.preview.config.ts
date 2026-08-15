/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { defineConfig, devices } from '@playwright/test';
import { previewStorageStatePath } from './tests/preview-deploy/storage-state';

/**
 * Preview-deploy smoke suite (#1289).
 *
 * Runs against a live Vercel PREVIEW URL (not localhost). Invoked only by
 * `.github/workflows/preview-deploy-smoke.yml` after the canonical
 * `conference-os-vercel` deployment reports READY.
 *
 * testDir is `tests/preview-deploy` (not `tests/e2e`) so the default
 * `playwright.config.ts` build-e2e job never picks these up. Do not add a
 * testIgnore there — that file is claimed by other lanes.
 *
 * Required env:
 *   BASE_URL                              — Vercel preview deployment URL
 *   VERCEL_AUTOMATION_BYPASS_SECRET       — protection-bypass token
 *                                           (GitHub Actions secret; never commit)
 *
 * Flake policy: one auto-retry max. A route assert that fails twice is real.
 */
export default defineConfig({
  testDir: 'tests/preview-deploy',
  globalSetup: './tests/preview-deploy/global-setup.ts',
  fullyParallel: true,
  // Soft-launch budget: routes + checkout must finish well under 5 minutes.
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // Spec: one auto-retry max. No unconditional retries-until-green.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 1,
  reporter: process.env.CI
    ? [
        ['line'],
        ['html', { open: 'never', outputFolder: 'playwright-report-preview' }],
      ]
    : 'list',
  use: {
    baseURL: process.env.BASE_URL,
    ...devices['Desktop Chrome'],
    storageState: previewStorageStatePath(),
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    // globalSetup exchanges the secret header once for a domain-scoped
    // Vercel cookie. Do not use context-wide extraHTTPHeaders: the checkout
    // test navigates to Stripe, and those headers would follow it off-origin.
  },
  // Single viewport: this suite is a deploy smoke, not responsive matrix.
  projects: [{ name: 'preview-chrome' }],
});
