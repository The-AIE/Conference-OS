/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { createPrismaClient } from '@/lib/prisma-factory';
import {
  PARTNER_DISCOUNT_CODE_KEY,
  PUBLISHED_PARTNER_DISCOUNT_CODE_KEY,
} from '@/lib/partner-discount-code';
import { slugify } from '@/lib/slug';
import { applyDiscountCents } from '@/lib/ticket-price';

// Created inside the test after the skip checks, so the spec still loads
// (and skips) when DATABASE_URL is unset.
let prisma: ReturnType<typeof createPrismaClient> | undefined;

test.afterAll(async () => prisma?.$disconnect());

// #27: a community partner's page whose organizer opted it in links to
// registration with their code, and the price shown there is the price
// checkout charges for the saved order.
test('partner page Register link applies the partner code at the checkout price', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : '';
  test.skip(
    !['localhost', '127.0.0.1'].includes(databaseHost),
    'Partner discount test mutates only the ephemeral local CI database',
  );
  const db = createPrismaClient();
  prisma = db;

  const unique = nanoid(10).replace(/[^a-zA-Z0-9]/g, 'x');
  const code = `E2EPARTNER${unique.toUpperCase()}25`;
  const event = await db.event.create({
    data: {
      name: `Partner discount ${unique}`,
      slug: `partner-discount-${unique.toLowerCase()}`,
      startDate: new Date('2027-04-18T13:00:00.000Z'),
      endDate: new Date('2027-04-20T21:00:00.000Z'),
      // The event-access middleware (#561) 404s every public page of an unpublished event.
      status: 'PUBLISHED',
      ticketSaleOpen: true,
      totalCapacity: 10,
      ticketTypes: { create: { name: 'Conference pass', price: 10000, quantity: 10 } },
    },
    include: { ticketTypes: true },
  });
  const sponsor = await db.sponsor.create({
    data: {
      companyName: `Partner Org ${unique}`,
      contactName: 'Pat Partner',
      contactEmail: `pat-${unique}@example.com`,
    },
  });

  try {
    const tier = await db.sponsorTier.create({
      data: {
        eventId: event.id,
        name: 'Community Partner',
        kind: 'LEVEL',
        price: 0,
        benefits: {},
        logoSize: 'small',
      },
    });
    const discount = await db.discountCode.create({
      data: { eventId: event.id, code, discountPercent: 25 },
    });
    await db.eventSponsor.create({
      data: {
        eventId: event.id,
        sponsorId: sponsor.id,
        tierId: tier.id,
        paid: true,
        customBenefits: {
          [PARTNER_DISCOUNT_CODE_KEY]: discount.id,
          [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: discount.id,
        },
        publishCodeOnPartnerPage: true,
      },
    });

    await page.goto(`/events/${event.slug}/partners/${slugify(sponsor.companyName)}`);
    await expect(page.getByText('Community Partner', { exact: true }).first()).toBeVisible();
    const registerLink = page.getByRole('link', { name: 'Register with 25% off' });
    await expect(registerLink).toBeVisible();
    await registerLink.click();

    await expect(page).toHaveURL(new RegExp(`/register\\?code=${code}$`));
    await expect(page.locator('#register-discount-code')).toHaveValue(code);
    // Applied automatically: 25% off $100.00.
    await expect(page.getByText('$75.00', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Proceed to Checkout' })).toBeEnabled();

    // The checkout's own quote for the same code and ticket is the same price.
    const quote = await page.request.get(
      `/api/events/${event.slug}/tickets/validate-discount?code=${code}&ticketTypeId=${event.ticketTypes[0].id}`,
    );
    expect(quote.ok()).toBe(true);
    expect(await quote.json()).toMatchObject({ discountedPrice: 7500 });

    // Register and follow the order to checkout. The hand-off to
    // /api/checkout is stubbed (no Stripe here); the saved registration is
    // what that route prices, with the same applyDiscountCents call.
    await page.route(/\/api\/checkout\?/, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<p>checkout stub</p>' }),
    );
    const checkoutRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/checkout',
    );
    await page.getByPlaceholder('John', { exact: true }).fill('Pat');
    await page.getByPlaceholder('Doe', { exact: true }).fill('Partner');
    await page
      .getByPlaceholder('john@example.com', { exact: true })
      .fill(`registrant-${unique.toLowerCase()}@example.com`);
    await page.getByRole('checkbox', { name: /Terms of Service/i }).check();
    await page.getByRole('button', { name: 'Proceed to Checkout' }).click();

    const registrationId = new URL((await checkoutRequest).url()).searchParams.get(
      'registrationId',
    );
    expect(registrationId).toBeTruthy();
    const registration = await db.registration.findUniqueOrThrow({
      where: { id: registrationId! },
      include: { ticketType: true, discountCode: true },
    });
    expect(registration).toMatchObject({ status: 'PENDING', discountCodeId: discount.id });
    // $75.00 shown on the form is $75.00 charged. The checkout route's own
    // unit_amount for this price and code is pinned in stripe-checkout.test.ts.
    expect(applyDiscountCents(registration.ticketType.price, registration.discountCode)).toBe(7500);
  } finally {
    await db.event.delete({ where: { id: event.id } });
    await db.sponsor.delete({ where: { id: sponsor.id } }).catch(() => undefined);
  }
});
