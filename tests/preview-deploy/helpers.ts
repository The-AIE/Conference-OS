/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Known public event slugs that commonly exist on the canonical nonprod /
 * Integration Preview database. Tried in order before homepage discovery.
 * Prefer live-registration events over archives.
 */
export const CANDIDATE_EVENT_SLUGS = [
  'all-things-ai-2027',
  'ai-space-jam',
  'all-things-ai-2026',
] as const;

/**
 * Assert a page responded 200 and rendered non-trivial content.
 * Blank-page crashes (missing import at render) fail this check even when
 * the HTTP status was 200 from a shell/error boundary.
 */
export async function expectRenderedPage(
  page: Page,
  path: string,
  assertContent: () => Promise<void>,
): Promise<void> {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
  expect(response, `no response for ${path}`).not.toBeNull();
  // Followed redirects (e.g. /events → /) should still land on a healthy page.
  expect(
    response!.status(),
    `${path} returned ${response!.status()}`,
  ).toBeLessThan(400);
  // Protection wall / SSO interstitial is not "the app".
  await expect(
    page.getByText(/vercel authentication|login to vercel|deployment protection/i),
  ).toHaveCount(0);
  await assertContent();
}

/**
 * Resolve a public event slug that exists on this preview deployment.
 * Prefer known candidates; fall back to the first /events/<slug> link on `/`.
 */
export async function resolveEventSlug(
  page: Page,
  request: APIRequestContext,
): Promise<string> {
  for (const slug of CANDIDATE_EVENT_SLUGS) {
    const res = await request.get(`/events/${slug}`);
    if (res.status() === 200) {
      return slug;
    }
  }

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const href = await page
    .locator('a[href^="/events/"]')
    .evaluateAll((anchors) => {
      for (const a of anchors) {
        const href = a.getAttribute('href') ?? '';
        // Match /events/<slug> only (one path segment after /events/).
        const match = href.match(/^\/events\/([a-z0-9][a-z0-9-]*)\/?$/i);
        if (match) return match[1];
      }
      return null;
    });

  if (!href) {
    throw new Error(
      'No public event found on this preview (candidates + homepage links empty). Seed data may be missing.',
    );
  }
  return href;
}

/**
 * True when the register page is advertising Stripe test mode.
 * Used to decide whether the checkout happy path can run.
 */
export async function isStripeTestModeVisible(page: Page): Promise<boolean> {
  const banner = page.locator('[data-stripe-test-mode-banner="true"]');
  return banner.isVisible().catch(() => false);
}

/**
 * Complete Stripe Hosted Checkout with the published success test card.
 * UI selectors are intentionally broad — Stripe tweaks Checkout markup.
 */
export async function completeStripeTestCheckout(page: Page): Promise<void> {
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });

  // Prefer the card payment method if Link / wallets are promoted first.
  const cardTab = page.getByRole('button', { name: /^card$/i });
  if (await cardTab.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await cardTab.click();
  }

  // Card number — hosted Checkout uses a top-level input (not Elements iframe).
  const number = page
    .locator(
      'input[name="cardNumber"], input[name="number"], input[autocomplete="cc-number"], input[placeholder*="1234"]',
    )
    .first();
  await expect(number).toBeVisible({ timeout: 20_000 });
  await number.fill('4242424242424242');

  const expiry = page
    .locator(
      'input[name="cardExpiry"], input[name="expiry"], input[autocomplete="cc-exp"], input[placeholder*="MM"]',
    )
    .first();
  await expiry.fill('1234');

  const cvc = page
    .locator(
      'input[name="cardCvc"], input[name="cvc"], input[autocomplete="cc-csc"], input[placeholder*="CVC"]',
    )
    .first();
  await cvc.fill('123');

  // Billing name is often required.
  const billingName = page
    .locator(
      'input[name="billingName"], input[name="name"], input[autocomplete="cc-name"], input[autocomplete="name"]',
    )
    .first();
  if (await billingName.isVisible().catch(() => false)) {
    await billingName.fill('Preview Smoke');
  }

  // automatic_tax: true collects address; US + ZIP is enough for test mode.
  const country = page.locator('select[name="billingCountry"], select[name="country"]').first();
  if (await country.isVisible().catch(() => false)) {
    await country.selectOption({ value: 'US' }).catch(async () => {
      await country.selectOption({ label: 'United States' });
    });
  }

  const postal = page
    .locator(
      'input[name="billingPostalCode"], input[name="postalCode"], input[autocomplete="postal-code"]',
    )
    .first();
  if (await postal.isVisible().catch(() => false)) {
    await postal.fill('10001');
  }

  const pay = page
    .getByRole('button', {
      name: /^(pay|pay now|complete order|complete purchase|subscribe|start trial|submit)\b/i,
    })
    .first();
  await expect(pay).toBeEnabled({ timeout: 20_000 });
  await pay.click();
}

/**
 * Unique email for a smoke registration so re-runs do not collide.
 */
export function smokeEmail(prefix = 'preview-smoke'): string {
  const stamp = Date.now().toString(36);
  return `${prefix}+${stamp}@example.com`;
}
