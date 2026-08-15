/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import {
  completeStripeTestCheckout,
  isStripeTestModeVisible,
  resolveEventSlug,
  smokeEmail,
} from './helpers';

/**
 * Stripe TEST-mode checkout happy path against the live Vercel preview.
 *
 * Flow: open register → fill attendee form → accept Terms → Proceed to
 * Checkout → land on Stripe Hosted Checkout → pay with 4242… → return to
 * confirmation.
 *
 * Skip policy (SPEC / #1289): when the preview does not have Stripe test
 * keys configured, skip with a LOUD annotation — never a silent pass.
 * Detection: absence of the test-mode banner on the register page, or a
 * checkout error that indicates payments are not configured.
 */

async function skipLoud(testInfo: TestInfo, reason: string): Promise<never> {
  testInfo.annotations.push({ type: 'preview-smoke-skip', description: reason });
  // Visible in the GitHub Actions log and Playwright HTML report.
  console.warn(`[preview-smoke] SKIP checkout happy path: ${reason}`);
  test.skip(true, reason);
  // test.skip throws; this is for TypeScript exhaustiveness.
  throw new Error(reason);
}

async function fillRequiredRegistrationFields(page: Page, email: string) {
  await page.getByPlaceholder('John', { exact: true }).fill('Preview');
  await page.getByPlaceholder('Doe', { exact: true }).fill('Smoke');
  await page.getByPlaceholder('john@example.com', { exact: true }).fill(email);

  // Optional required custom questions: fill any visible required text inputs
  // still empty so seed/production question sets do not block checkout.
  const requiredInputs = page.locator(
    'input[required]:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea[required]',
  );
  const count = await requiredInputs.count();
  for (let i = 0; i < count; i++) {
    const input = requiredInputs.nth(i);
    if (!(await input.isVisible().catch(() => false))) continue;
    const value = await input.inputValue().catch(() => '');
    if (value) continue;
    const type = (await input.getAttribute('type')) ?? 'text';
    if (type === 'email') {
      await input.fill(email);
    } else if (type === 'number') {
      await input.fill('1');
    } else {
      await input.fill('preview-smoke');
    }
  }

  // Required selects: pick the first non-empty option when still unset.
  const requiredSelects = page.locator('select[required]');
  const selectCount = await requiredSelects.count();
  for (let i = 0; i < selectCount; i++) {
    const select = requiredSelects.nth(i);
    if (!(await select.isVisible().catch(() => false))) continue;
    const value = await select.inputValue().catch(() => '');
    if (value) continue;
    const options = select.locator('option:not([value=""])');
    if ((await options.count()) > 0) {
      const optValue = await options.first().getAttribute('value');
      if (optValue) await select.selectOption(optValue);
    }
  }

  await page.getByRole('checkbox', { name: /Terms of Service/i }).check();
}

test.describe('preview-deploy Stripe test-mode checkout', () => {
  // Serial: one real Checkout Session against the shared nonprod DB.
  test.describe.configure({ mode: 'serial' });

  test('register → Stripe Checkout (test card) → confirmation', async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(180_000);

    const slug = await resolveEventSlug(page, request);
    const registerPath = `/events/${slug}/register`;

    const response = await page.goto(registerPath, {
      waitUntil: 'domcontentloaded',
    });
    expect(response?.status()).toBeLessThan(400);

    // Closed / external sales: nothing to checkout.
    // .first() avoids a Playwright strict-mode violation if this copy is
    // ever duplicated in the DOM (e.g. responsive mobile/desktop variants) —
    // isVisible() throws on 2+ matches, and .catch(() => false) below would
    // silently turn that ambiguity into a false "not open" skip instead of
    // surfacing the real problem.
    const openCopy = page.getByText(/Register for this event/i).first();
    if (!(await openCopy.isVisible().catch(() => false))) {
      await skipLoud(
        testInfo,
        `Register page for /events/${slug} is not open for native sales on this preview.`,
      );
    }

    // Loud skip when Stripe test keys are not wired on this deployment.
    if (!(await isStripeTestModeVisible(page))) {
      await skipLoud(
        testInfo,
        'Preview is not in Stripe TEST mode (data-stripe-test-mode-banner missing). ' +
          'Configure NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_… and STRIPE_SECRET_KEY=sk_test_… ' +
          'on the conference-os-vercel Preview environment, then re-run.',
      );
    }

    // Prefer a paid purchasable ticket so we hit Hosted Checkout (not free $0.00).
    // Price is rendered as "$299.00" on the label (see register-client.tsx).
    const paidTicket = page
      .locator('label')
      .filter({
        has: page.locator('input[type="radio"][name="ticket"]:not([disabled])'),
      })
      .filter({ hasText: /\$[1-9]\d*\.\d{2}/ })
      .first();
    if (await paidTicket.isVisible().catch(() => false)) {
      await paidTicket.click();
    } else {
      // Fallback: any enabled ticket radio (may be free → confirmation without Stripe).
      const anyTicket = page
        .locator('input[type="radio"][name="ticket"]:not([disabled])')
        .first();
      if (await anyTicket.isVisible().catch(() => false)) {
        await anyTicket.check();
      }
    }

    // Card, not invoice. .first() for the same strict-mode reason as openCopy above.
    const cardRadio = page.getByRole('radio', { name: /Pay by card/i }).first();
    if (await cardRadio.isVisible().catch(() => false)) {
      await cardRadio.check();
    }

    const email = smokeEmail();
    await fillRequiredRegistrationFields(page, email);

    await page.getByRole('button', { name: 'Proceed to Checkout' }).click();

    // Free tickets redirect to confirmation; paid go to /api/checkout → Stripe.
    // Wait for either outcome, then branch.
    await Promise.race([
      page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 }),
      page.waitForURL(/\/confirmation/, { timeout: 60_000 }),
      page
        .locator('.text-red-700, [role="alert"]')
        .filter({ hasText: /./ })
        .first()
        .waitFor({ state: 'visible', timeout: 60_000 }),
    ]).catch(() => undefined);

    const url = page.url();

    // Error surface after submit (missing Stripe secret, inventory, bot, etc.).
    if (!/checkout\.stripe\.com|\/confirmation/.test(url)) {
      const errorText = (
        await page
          .locator('.text-red-700, [role="alert"]')
          .first()
          .textContent()
          .catch(() => null)
      )?.trim();
      if (
        errorText &&
        /stripe|payment|not configured|ERR_PAY|checkout/i.test(errorText)
      ) {
        await skipLoud(
          testInfo,
          `Checkout unavailable on this preview: ${errorText}`,
        );
      }
      throw new Error(
        `Expected Stripe Checkout or confirmation after register; landed on ${url}` +
          (errorText ? ` (error: ${errorText})` : ''),
      );
    }

    if (/\/confirmation/.test(url)) {
      // Free ticket path — registration still exercised end-to-end.
      testInfo.annotations.push({
        type: 'note',
        description:
          'Selected ticket was free; confirmation reached without Stripe Hosted Checkout.',
      });
      await expect(
        page.getByRole('heading', {
          name: /confirmed|thank you|payment processing/i,
        }),
      ).toBeVisible({ timeout: 30_000 });
      return;
    }

    // Paid path: complete Hosted Checkout with the published success card.
    await completeStripeTestCheckout(page);

    // success_url returns to confirmation with a signed token.
    await page.waitForURL(/\/events\/[^/]+\/confirmation/, {
      timeout: 90_000,
    });

    // Webhook may lag: accept "Payment processing…" then refresh into confirmed.
    const confirmed = page.getByRole('heading', {
      name: /thank you|registration confirmed|you.?re registered|confirmed/i,
    });
    const processing = page.getByRole('heading', {
      name: /Payment processing/i,
    });

    await expect(confirmed.or(processing)).toBeVisible({ timeout: 30_000 });

    if (await processing.isVisible().catch(() => false)) {
      // Poll a few times for the webhook to flip PENDING → CONFIRMED.
      for (let attempt = 0; attempt < 8; attempt++) {
        await page.waitForTimeout(2_500);
        await page.reload({ waitUntil: 'domcontentloaded' });
        if (await confirmed.isVisible().catch(() => false)) break;
      }
    }

    // Landing on the confirmation route after a successful test charge is the
    // acceptance bar. Full CONFIRMED is preferred but webhook lag must not
    // flake the soft-launch week.
    await expect(confirmed.or(processing)).toBeVisible();
    expect(page.url()).toMatch(/\/confirmation/);
  });
});
