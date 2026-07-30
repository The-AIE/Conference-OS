/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  createRegistrationWithInventoryClient,
  TicketInventoryError,
} from '@/app/(public)/events/[eventSlug]/register/inventory-core';

const prisma = createPrismaClient();

test.afterAll(async () => {
  await prisma.$disconnect();
});

test('API registration inventory allows only one concurrent writer to take the last seat', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');

  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : '';
  test.skip(
    !['localhost', '127.0.0.1'].includes(databaseHost),
    'Inventory concurrency test mutates only the ephemeral local CI database'
  );

  const unique = nanoid();
  const event = await prisma.event.create({
    data: {
      name: `Inventory concurrency ${unique}`,
      slug: `inventory-concurrency-${unique}`,
      startDate: new Date('2027-01-01T14:00:00.000Z'),
      endDate: new Date('2027-01-01T22:00:00.000Z'),
      ticketSaleOpen: true,
      totalCapacity: 1,
      ticketTypes: {
        create: {
          name: 'Last seat',
          price: 0,
          quantity: 1,
        },
      },
    },
    include: { ticketTypes: true },
  });
  const ticketTypeId = event.ticketTypes[0].id;

  try {
    const attempts = await Promise.allSettled(
      ['ada', 'grace'].map((buyer) =>
        createRegistrationWithInventoryClient(prisma, {
          // Match the administrative API contract: sales may be closed, but
          // capacity is still enforced by the shared serializable service.
          requireTicketSalesOpen: false,
          data: {
            eventId: event.id,
            ticketTypeId,
            clerkUserId: `${buyer}-${unique}`,
            firstName: buyer === 'ada' ? 'Ada' : 'Grace',
            lastName: buyer === 'ada' ? 'Lovelace' : 'Hopper',
            email: `${buyer}-${unique}@example.com`,
            status: 'CONFIRMED',
          },
        })
      )
    );

    expect(
      attempts.filter((attempt) => attempt.status === 'fulfilled')
    ).toHaveLength(1);
    const rejected = attempts.find((attempt) => attempt.status === 'rejected');
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status === 'rejected') {
      expect(rejected.reason).toBeInstanceOf(TicketInventoryError);
      expect(rejected.reason.code).toMatch(/SOLD_OUT/);
    }
    await expect(
      prisma.registration.count({ where: { eventId: event.id } })
    ).resolves.toBe(1);
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
