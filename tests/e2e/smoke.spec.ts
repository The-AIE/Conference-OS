/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Page } from '@playwright/test';
import { test, expect } from '@playwright/test';

/**
 * Smoke + accessibility baseline. Runs against a built app (CI boots next start).
 * A11y: axe-core via CDN injection to avoid adding a dependency before the
 * stabilize pass; swap to @axe-core/playwright when deps are unfrozen.
 */
const AXE_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';
const FAIL_CLOSED_PATHS = ['/sign-in', '/setup-required'];

function expectFailClosedDestination(url: string) {
  expect(FAIL_CLOSED_PATHS).toContain(new URL(url, 'http://conference-os.local').pathname);
}

async function expectNoCriticalA11yViolations(page: Page) {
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

test('org home renders Demo Mode discovery when ?demo is present', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.getByRole('heading', { name: 'Demo Mode' })).toBeVisible();
  await expect(page.getByText(/read-only persona simulation/i)).toBeVisible();
});

test('organizer console fails closed for anonymous visitors', async ({ page, request }) => {
  const firstHop = await request.get('/organizer', { maxRedirects: 0 });
  expect(firstHop.status()).toBe(307);
  expectFailClosedDestination(firstHop.headers().location);

  await page.goto('/organizer');
  expectFailClosedDestination(page.url());
  await expect(
    page.getByRole('heading', { name: /sign in|setup required/i })
  ).toBeVisible();
});

test('old /admin links redirect through /organizer and still fail closed', async ({
  page,
  request,
}) => {
  // Renamed 2026-07-17 (BACKLOG F-2) — old bookmarked/indexed /admin URLs
  // must keep working. Next config redirects execute before Proxy, so the
  // first hop is the permanent rename and the organizer auth gate handles
  // the second hop.
  const firstHop = await request.get('/admin', { maxRedirects: 0 });
  expect(firstHop.status()).toBe(308);
  expect(new URL(firstHop.headers().location, 'http://conference-os.local').pathname).toBe(
    '/organizer'
  );

  await page.goto('/admin');
  expectFailClosedDestination(page.url());
  await expect(
    page.getByRole('heading', { name: /sign in|setup required/i })
  ).toBeVisible();
});

test('legacy event ticket links redirect permanently to registration', async ({
  request,
}) => {
  const response = await request.get('/events/example-conf-2027/tickets', {
    maxRedirects: 0,
  });
  expect(response.status()).toBe(308);
  expect(
    new URL(response.headers().location, 'http://conference-os.local').pathname
  ).toBe('/events/example-conf-2027/register');
});

test('public branding is cleared when client navigation leaves an event', async ({ page }) => {
  // The directory lives at `/` now and `/events` 308s there (#657), so the
  // journey starts — and goBack() lands — on the root.
  await page.goto('/');

  // #414 / #834: default (non-event) brand is the generic home label; the
  // ConferenceOS product mark never renders on public pages (#2078).
  const headerBrand = page.locator('header').getByRole('link').first();
  await expect(headerBrand).toHaveAttribute('aria-label', 'Home');
  await expect(page.locator('header img[src*="conferenceos-mark"]')).toHaveCount(0);

  // The links are present in the server-rendered HTML before Next's client
  // router is ready. Wait for its live-region element so the pointer click
  // exercises a hydrated client navigation instead of racing hydration.
  await expect(page.locator('next-route-announcer')).toBeAttached();
  const eventLink = page
    .locator('a[href="/events/example-conf-2027"]')
    .first();
  await Promise.all([
    page.waitForURL(/\/events\/example-conf-2027$/),
    eventLink.click(),
  ]);
  await expect(headerBrand).not.toHaveAttribute('aria-label', 'Home');

  await Promise.all([page.waitForURL(/\/$/), page.goBack()]);
  await expect(headerBrand).toHaveAttribute('aria-label', 'Home');
});

test('2026 archive renders sessions', async ({ page }) => {
  await page.goto('/events/example-conf-2026');
  await expect(
    page.getByRole('heading', { level: 1, name: /Example Conf 2026/i })
  ).toBeVisible();
});

test('public contextual help opens the matching guide section accessibly', async ({ page }) => {
  await page.goto('/events/example-conf-2027/schedule');

  const trigger = page.getByRole('button', { name: 'Open schedule and session help' });
  await expect(trigger).toBeVisible();
  await trigger.click();

  const dialog = page.getByRole('dialog', { name: 'Schedule and session help' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Use the schedule' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Open the complete guide' })).toHaveAttribute(
    'href',
    '/help/attendee#use-the-schedule'
  );
  await expectNoCriticalA11yViolations(page);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('schedule table links each session to its detail page with breadcrumbs', async ({
  page,
}) => {
  await page.goto('/events/example-conf-2027/schedule');

  // Default view is Grid (#345); scannable sortable table is the Table view (#721).
  // Table is the default view (#721); still assert the control state.
  await expect(page.getByRole('button', { name: 'Table' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Prefer the visible surface (desktop table vs mobile stacked list).
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const surface =
    viewportWidth >= 768
      ? page.getByTestId('schedule-table')
      : page.getByTestId('schedule-table-mobile');

  const row = surface.locator('[data-session-id]').first();
  await expect(row).toBeVisible();
  const sessionId = await row.getAttribute('data-session-id');
  expect(sessionId).toBeTruthy();
  const title = (await row.getByTestId('session-summary-title').first().textContent())?.trim();
  expect(title).toBeTruthy();

  // No flip-card interaction remains.
  await expect(
    page.getByRole('button', { name: /View session details for|Back to summary for/i })
  ).toHaveCount(0);

  const crossEventResponse = await page.request.get(
    `/events/not-this-event/schedule/${sessionId}`
  );
  expect(crossEventResponse.status()).toBe(404);

  await row.getByRole('link', { name: `View session details for ${title}` }).click();
  await expect(page).toHaveURL(
    new RegExp(`/events/example-conf-2027/schedule/${sessionId}$`)
  );
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();

  const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(breadcrumb.getByRole('link', { name: 'Schedule', exact: true })).toHaveAttribute(
    'href',
    '/events/example-conf-2027/schedule'
  );
  await expect(breadcrumb.locator('a[href*="#day-"]')).toBeVisible();
  await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText(title!);
});

// Title kept for test-integrity continuity: since #2230 a signed-out cold load
// shows the sign-up gate (the form needs an account); the form itself is
// covered by unit tests.
test('CFP supports a cold direct load and hydrates the proposal form', async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (error) => pageErrors.push(error));

  const response = await page.goto('/events/example-conf-2027/cfp');
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Create your speaker account to submit' })
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign up to submit' })).toHaveAttribute(
    'href',
    /\/sign-up\?redirect_url=/
  );
  await expect(page.locator('input[name="firstName"]')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('site-wide speaker directory is public; event directory redirects', async ({
  page,
}) => {
  const directoryPath = '/speakers';

  const directResponse = await page.goto(directoryPath);
  expect(directResponse?.status()).toBe(200);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Speaker Directory' })
  ).toBeVisible();

  // Retired event-scoped path redirects to the site-wide directory.
  const legacyResponse = await page.goto(
    '/events/example-conf-2027/speakers/directory'
  );
  expect(legacyResponse?.status()).toBe(200);
  await expect(page).toHaveURL(/\/speakers$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Speaker Directory' })
  ).toBeVisible();

  // Per-event speakers page is current-event only (no directory CTA).
  await page.goto('/events/example-conf-2027/speakers');
  await expect(
    page.getByRole('link', { name: 'View Speaker Directory' })
  ).toHaveCount(0);
});
