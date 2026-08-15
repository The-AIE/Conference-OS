/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { test, expect } from '@playwright/test';
import { expectRenderedPage, resolveEventSlug } from './helpers';

/**
 * Top public routes — each must return a healthy status AND render
 * page-specific content. Status-only checks miss the blank-page crash class
 * that motivated issue #1289.
 *
 * Coverage list (SPEC / #1289):
 *   /, /events, event page, /speakers, event schedule, /terms, /privacy,
 *   register, org home (same as /), /status
 */
test.describe('preview-deploy public route smoke', () => {
  test.describe.configure({ mode: 'parallel' });

  test('org home (/) renders a hero heading', async ({ page }) => {
    await expectRenderedPage(page, '/', async () => {
      await expect(page.locator('h1').first()).toBeVisible();
      // Non-trivial: hero / brand copy is more than an empty shell.
      const text = (await page.locator('h1').first().innerText()).trim();
      expect(text.length).toBeGreaterThan(2);
    });
  });

  test('/events redirects to the directory home and still renders', async ({
    page,
  }) => {
    // Permanent redirect to `/` (#657). Follow it and assert real content.
    await expectRenderedPage(page, '/events', async () => {
      await expect(page).toHaveURL(/^https?:\/\/[^/]+\/(\?.*)?$/);
      await expect(page.locator('h1').first()).toBeVisible();
    });
  });

  test('event page renders a hero / event name', async ({ page, request }) => {
    const slug = await resolveEventSlug(page, request);
    await expectRenderedPage(page, `/events/${slug}`, async () => {
      // Prefer the data-testid used by the modern landing hero; fall back to h1.
      const hero = page.getByTestId('event-hero-headline');
      if (await hero.count()) {
        await expect(hero.first()).toBeVisible();
        const text = (await hero.first().innerText()).trim();
        expect(text.length).toBeGreaterThan(2);
      } else {
        await expect(page.locator('h1').first()).toBeVisible();
        const text = (await page.locator('h1').first().innerText()).trim();
        expect(text.length).toBeGreaterThan(2);
      }
    });
  });

  test('/speakers renders the speaker directory', async ({ page }) => {
    await expectRenderedPage(page, '/speakers', async () => {
      await expect(
        page.getByRole('heading', { level: 1, name: /Speaker Directory/i }),
      ).toBeVisible();
    });
  });

  test('event schedule page renders schedule content or coming-soon', async ({
    page,
    request,
  }) => {
    const slug = await resolveEventSlug(page, request);
    await expectRenderedPage(page, `/events/${slug}/schedule`, async () => {
      // Published schedule has a Schedule heading / table; unpublished shows
      // the coming-soon shell. Either is non-trivial content (not blank).
      const published = page.getByRole('heading', {
        level: 1,
        name: /schedule/i,
      });
      const comingSoon = page.getByRole('heading', {
        name: /Schedule coming soon/i,
      });
      const table = page.getByTestId('schedule-table');
      await expect(published.or(comingSoon).or(table).first()).toBeVisible();
    });
  });

  test('/terms renders a legal document title', async ({ page }) => {
    await expectRenderedPage(page, '/terms', async () => {
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: /Terms of Service|Terms/i,
        }),
      ).toBeVisible();
    });
  });

  test('/privacy renders a privacy policy title', async ({ page }) => {
    await expectRenderedPage(page, '/privacy', async () => {
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: /Privacy Policy|Privacy/i,
        }),
      ).toBeVisible();
    });
  });

  test('register page renders the registration form or closed state', async ({
    page,
    request,
  }) => {
    const slug = await resolveEventSlug(page, request);
    await expectRenderedPage(page, `/events/${slug}/register`, async () => {
      // Open sales: "Register for this event" + form.
      // Closed / external: RegistrationUnavailable messaging.
      const openCopy = page.getByText(/Register for this event/i);
      const closedCopy = page.getByText(
        /registration (is )?(closed|unavailable)|ticket sales|external/i,
      );
      const heading = page.locator('h1').first();
      await expect(openCopy.or(closedCopy).or(heading).first()).toBeVisible();
      // Non-trivial: page body is not empty.
      const bodyText = (await page.locator('body').innerText()).trim();
      expect(bodyText.length).toBeGreaterThan(40);
    });
  });

  test('/status renders system status', async ({ page }) => {
    await expectRenderedPage(page, '/status', async () => {
      await expect(
        page.getByRole('heading', { level: 1, name: /System status/i }),
      ).toBeVisible();
      // At least one component row or overall status label.
      await expect(
        page.getByRole('heading', { level: 2 }).first(),
      ).toBeVisible();
    });
  });
});
