/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { createPrismaClient } from '@/lib/prisma-factory';
import { PARTNER_DISCOUNT_CODE_KEY } from '@/lib/partner-discount-code';
import { slugify } from '@/lib/slug';

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

// #27: a community partner's page links to registration with their code, and
// the price shown there is the price checkout charges.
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

  const unique = nanoid(10).replace(/[^a-zA-Z0-9]/g, 'x');
  const code = `E2EPARTNER${unique.toUpperCase()}25`;
  const event = await prisma.event.create({
    data: {
      name: `Partner discount ${unique}`,
      slug: `partner-discount-${unique.toLowerCase()}`,
      startDate: new Date('2027-04-18T13:00:00.000Z'),
      endDate: new Date('2027-04-20T21:00:00.000Z'),
      ticketSaleOpen: true,
      totalCapacity: 10,
      ticketTypes: { create: { name: 'Conference pass', price: 10000, quantity: 10 } },
    },
    include: { ticketTypes: true },
  });
  const sponsor = await prisma.sponsor.create({
    data: {
      companyName: `Partner Org ${unique}`,
      contactName: 'Pat Partner',
      contactEmail: `pat-${unique}@example.com`,
    },
  });

  try {
    const tier = await prisma.sponsorTier.create({
      data: {
        eventId: event.id,
        name: 'Community Partner',
        kind: 'LEVEL',
        price: 0,
        benefits: {},
        logoSize: 'small',
      },
    });
    const discount = await prisma.discountCode.create({
      data: { eventId: event.id, code, discountPercent: 25 },
    });
    await prisma.eventSponsor.create({
      data: {
        eventId: event.id,
        sponsorId: sponsor.id,
        tierId: tier.id,
        paid: true,
        customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: discount.id },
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
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.sponsor.delete({ where: { id: sponsor.id } }).catch(() => undefined);
  }
});
