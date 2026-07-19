/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { test, expect } from '@playwright/test';

/**
 * Smoke + accessibility baseline. Runs against a built app (CI boots next start).
 * A11y: axe-core via CDN injection to avoid adding a dependency before the
 * stabilize pass; swap to @axe-core/playwright when deps are unfrozen.
 */
const AXE_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';

async function expectNoCriticalA11yViolations(page: import('@playwright/test').Page) {
  await page.addScriptTag({ url: AXE_CDN });
  const results = await page.evaluate(async () => {
    // @ts-expect-error axe injected at runtime
    return await axe.run(document, { resultTypes: ['violations'] });
  });
  const critical = results.violations.filter((v: { impact: string }) =>
    v.impact === 'critical' || v.impact === 'serious');
  expect(critical, JSON.stringify(critical, null, 2)).toEqual([]);
}

test('org home renders with hero and no severe a11y violations', async ({ page }) => {
  page.on('pageerror', (err) => console.log('[pageerror]', err.stack || err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[console.error]', msg.text());
  });
  await page.goto('/');
  await expect(page.locator('h1').first()).toBeVisible();
  await expectNoCriticalA11yViolations(page);
});

test('organizer console requires authentication', async ({ page }) => {
  const resp = await page.goto('/organizer');
  expect([200, 307, 308, 401, 404]).toContain(resp?.status() ?? 0);
  await expect(page).not.toHaveURL(/\/organizer$/); // must have redirected to sign-in (fail-closed)
});

test('old /admin links redirect to /organizer', async ({ page }) => {
  // Renamed 2026-07-17 (BACKLOG F-2) — old bookmarked/indexed /admin URLs
  // must keep working, not 404. Unauthenticated in this CI run, so
  // middleware's fail-closed gate intercepts before next.config's
  // redirect ever runs (middleware is outermost in the pipeline) and
  // sends this to /setup-required or sign-in -- either way it must NOT
  // 404 and must NOT land on the old /admin path.
  const resp = await page.goto('/admin');
  expect([200, 307, 308, 401]).toContain(resp?.status() ?? 0);
  await expect(page).not.toHaveURL(/\/admin$/);
});

test('2026 archive renders sessions', async ({ page }) => {
  await page.goto('/events/all-things-ai-2026');
  await expect(
    page.getByRole('heading', { level: 1, name: /All Things AI 2026/i })
  ).toBeVisible();
});

test('CFP supports a cold direct load and hydrates the proposal form', async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (error) => pageErrors.push(error));

  const response = await page.goto('/events/all-things-ai-2027/cfp');
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Submit a Talk Proposal' })
  ).toBeVisible();

  const firstName = page.locator('input[name="firstName"]');
  await firstName.fill('Cold Start');
  await expect(firstName).toHaveValue('Cold Start');
  expect(pageErrors).toEqual([]);
});

test('speaker directory supports direct navigation, source link, and missing events', async ({
  page,
}) => {
  const directoryPath = '/events/all-things-ai-2027/speakers/directory';

  const directResponse = await page.goto(directoryPath);
  expect(directResponse?.status()).toBe(200);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Speaker Directory' })
  ).toBeVisible();

  await page.goto('/events/all-things-ai-2027/speakers');
  const directoryLink = page.getByRole('link', { name: 'View Speaker Directory' });
  await expect(directoryLink).toHaveAttribute('href', directoryPath);
  await directoryLink.click();
  await expect(page).toHaveURL(new RegExp(`${directoryPath}$`));
  await expect(
    page.getByRole('heading', { level: 1, name: 'Speaker Directory' })
  ).toBeVisible();

  const missingResponse = await page.goto('/events/not-a-real-event/speakers/directory');
  expect(missingResponse?.status()).toBe(404);
});
