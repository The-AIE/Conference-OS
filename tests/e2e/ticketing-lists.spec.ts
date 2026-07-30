/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from '@playwright/test';

import { nanoid } from 'nanoid';
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  getDiscountCodePageWithClient,
  getRegistrationPageWithClient,
} from '@/lib/ticketing-data';

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

test('ticketing lists preserve payment snapshots and separate code holds from completed uses', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : '';
  test.skip(
    !['localhost', '127.0.0.1'].includes(databaseHost),
    'Ticketing list regression test mutates only the ephemeral local CI database'
  );

  const unique = nanoid();
  const now = new Date('2026-07-19T16:00:00.000Z');
  const snapshotCode = `SNAP-${unique}`;
  const freeCode = `FREE-${unique}`;
  const staleCode = `STALE-${unique}`;
  const event = await prisma.event.create({
    data: {
      name: `Ticketing lists ${unique}`,
      slug: `ticketing-lists-${unique}`,
      startDate: new Date('2027-01-01T14:00:00.000Z'),
      endDate: new Date('2027-01-01T22:00:00.000Z'),
      ticketTypes: {
        create: { name: 'Snapshot pass', price: 10_000, quantity: 50 },
      },
      discountCodes: {
        create: [
          { code: snapshotCode, discountPercent: 20, maxUses: 20 },
          { code: freeCode, discountPercent: 100 },
          { code: staleCode, discountPercent: 20 },
        ],
      },
    },
    include: { ticketTypes: true, discountCodes: true },
  });
  const ticketType = event.ticketTypes[0];
  const discount = event.discountCodes.find((code) => code.code === snapshotCode)!;
  const freeDiscount = event.discountCodes.find((code) => code.code === freeCode)!;
  const staleDiscount = event.discountCodes.find((code) => code.code === staleCode)!;

  try {
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: discount.id,
        clerkUserId: `stripe-${unique}`,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: `stripe-${unique}@example.com`,
        status: 'CONFIRMED',
        stripePaymentId: `pi_snapshot_${unique}`,
        paidAmountCents: 8_000,
      },
    });
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: freeDiscount.id,
        clerkUserId: `free-${unique}`,
        firstName: 'Free',
        lastName: 'Registration',
        email: `free-${unique}@example.com`,
        status: 'CONFIRMED',
        stripePaymentId: `pi_free_${unique}`,
        paidAmountCents: 0,
      },
    });
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: discount.id,
        clerkUserId: `legacy-${unique}`,
        firstName: 'Legacy',
        lastName: 'Payment',
        email: `legacy-${unique}@example.com`,
        status: 'CONFIRMED',
        stripePaymentId: `pi_legacy_${unique}`,
        paidAmountCents: null,
      },
    });
    await prisma.registration.createMany({
      data: [
        {
          eventId: event.id,
          ticketTypeId: ticketType.id,
          discountCodeId: staleDiscount.id,
          clerkUserId: `stale-cancelled-${unique}`,
          firstName: 'Stale',
          lastName: 'Cancelled',
          email: `stale-cancelled-${unique}@example.com`,
          status: 'CANCELLED',
        },
        {
          eventId: event.id,
          ticketTypeId: ticketType.id,
          discountCodeId: staleDiscount.id,
          clerkUserId: `stale-expired-${unique}`,
          firstName: 'Stale',
          lastName: 'Expired',
          email: `stale-expired-${unique}@example.com`,
          status: 'PENDING',
          inventoryExpiresAt: new Date(now.getTime() - 1),
        },
      ],
    });

    const invoiceOrder = await prisma.ticketOrder.create({
      data: {
        requestKey: `ticketing-invoice-${unique}`,
        eventId: event.id,
        purchaserFirstName: 'Grace',
        purchaserLastName: 'Hopper',
        purchaserEmail: `invoice-${unique}@example.com`,
        billingCompany: 'Compiler Co',
        billingContactName: 'Grace Hopper',
        billingEmail: `invoice-${unique}@example.com`,
        billingAddress: '1 Snapshot Way',
        amountCents: 7_500,
        paymentStatus: 'PAID',
        paidAt: now,
        dueAt: now,
      },
    });
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        ticketOrderId: invoiceOrder.id,
        discountCodeId: discount.id,
        clerkUserId: `invoice-${unique}`,
        firstName: 'Grace',
        lastName: 'Hopper',
        email: `invoice-${unique}@example.com`,
        status: 'CONFIRMED',
      },
    });

    const groupOrder = await prisma.groupOrder.create({
      data: {
        requestKey: `ticketing-group-${unique}`,
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: discount.id,
        purchaserFirstName: 'Katherine',
        purchaserLastName: 'Johnson',
        purchaserEmail: `group-${unique}@example.com`,
        quantity: 1,
        unitPriceCents: 7_000,
        amountCents: 7_000,
        paymentMethod: 'STRIPE',
        paymentStatus: 'PAID',
        status: 'ACTIVE',
        stripePaymentId: `pi_group_${unique}`,
        paidAt: now,
        claimExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
      },
    });
    const groupRegistration = await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: discount.id,
        clerkUserId: `group-${unique}`,
        firstName: 'Katherine',
        lastName: 'Johnson',
        email: `group-${unique}@example.com`,
        status: 'GROUP_RESERVED',
      },
    });
    await prisma.groupSeat.create({
      data: {
        groupOrderId: groupOrder.id,
        registrationId: groupRegistration.id,
      },
    });

    const pendingRows = [
      {
        key: 'active-explicit',
        inventoryExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        createdAt: new Date(now.getTime() - 10 * 60 * 1000),
      },
      {
        key: 'expired-explicit',
        inventoryExpiresAt: new Date(now.getTime() - 1),
        createdAt: new Date(now.getTime() - 10 * 60 * 1000),
      },
      {
        key: 'active-legacy',
        inventoryExpiresAt: null,
        createdAt: new Date(now.getTime() - 10 * 60 * 1000),
      },
      {
        key: 'expired-legacy',
        inventoryExpiresAt: null,
        createdAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
    ];
    for (const row of pendingRows) {
      await prisma.registration.create({
        data: {
          eventId: event.id,
          ticketTypeId: ticketType.id,
          discountCodeId: discount.id,
          clerkUserId: `${row.key}-${unique}`,
          firstName: 'Pending',
          lastName: row.key,
          email: `${row.key}-${unique}@example.com`,
          status: 'PENDING',
          inventoryExpiresAt: row.inventoryExpiresAt,
          createdAt: row.createdAt,
        },
      });
    }
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticketType.id,
        discountCodeId: discount.id,
        clerkUserId: `cancelled-${unique}`,
        firstName: 'Cancelled',
        lastName: 'Registration',
        email: `cancelled-${unique}@example.com`,
        status: 'CANCELLED',
      },
    });

    // A later organizer price edit must not rewrite history in either list.
    await prisma.ticketType.update({
      where: { id: ticketType.id },
      data: { price: 99_999 },
    });

    const registrations = await getRegistrationPageWithClient(
      prisma,
      event.id,
      {
        page: 1,
        cursor: null,
        sort: 'amount',
        direction: 'asc',
        search: '',
        status: 'all',
        codeId: discount.id,
      }
    );
    const amountByEmail = Object.fromEntries(
      registrations.rows.map((row) => [row.email, row.amountPaidCents])
    );
    expect(amountByEmail[`stripe-${unique}@example.com`]).toBe(8_000);
    expect(amountByEmail[`invoice-${unique}@example.com`]).toBe(7_500);
    expect(amountByEmail[`group-${unique}@example.com`]).toBe(7_000);
    expect(amountByEmail[`legacy-${unique}@example.com`]).toBeNull();

    const codes = await getDiscountCodePageWithClient(
      prisma,
      event.id,
      {
        page: 1,
        sort: 'uses',
        direction: 'desc',
        search: '',
        codeId: discount.id,
      },
      now
    );
    expect(codes.rows).toEqual([
      expect.objectContaining({
        id: discount.id,
        completedUseCount: 4,
        activeHoldCount: 2,
        hasLinkedRecords: true,
        revenueCents: 22_500,
        revenueUnavailableCount: 1,
        discountBasisUnavailableCount: 1,
        revenueForgoneLowerBoundCents: 5_625,
      }),
    ]);

    const freeCodePage = await getDiscountCodePageWithClient(
      prisma,
      event.id,
      {
        page: 1,
        sort: 'uses',
        direction: 'desc',
        search: '',
        codeId: freeDiscount.id,
      },
      now
    );
    expect(freeCodePage.rows[0]).toEqual(
      expect.objectContaining({
        completedUseCount: 1,
        revenueCents: 0,
        revenueUnavailableCount: 0,
        discountBasisUnavailableCount: 1,
        revenueForgoneLowerBoundCents: 0,
      })
    );

    const staleCodePage = await getDiscountCodePageWithClient(
      prisma,
      event.id,
      {
        page: 1,
        sort: 'uses',
        direction: 'desc',
        search: '',
        codeId: staleDiscount.id,
      },
      now
    );
    expect(staleCodePage.rows[0]).toEqual(
      expect.objectContaining({
        completedUseCount: 0,
        activeHoldCount: 0,
        hasLinkedRecords: true,
      })
    );
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
