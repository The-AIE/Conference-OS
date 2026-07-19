/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';
import { PrismaClient } from '@prisma/client';
import {
  claimGroupSeat,
  createGroupOrder,
} from '@/app/(public)/events/[eventSlug]/register/group/actions';

const prisma = new PrismaClient();

test.afterAll(async () => prisma.$disconnect());

test('group seats reserve inventory and become attendees only when claimed', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : '';
  test.skip(
    !['localhost', '127.0.0.1'].includes(databaseHost),
    'Group registration test mutates only the ephemeral local CI database'
  );

  const unique = nanoid();
  const event = await prisma.event.create({
    data: {
      name: `Group registration ${unique}`,
      slug: `group-registration-${unique}`,
      startDate: new Date('2027-04-01T14:00:00.000Z'),
      endDate: new Date('2027-04-01T22:00:00.000Z'),
      ticketSaleOpen: true,
      totalCapacity: 3,
      ticketTypes: { create: { name: 'Team pass', price: 0, quantity: 3 } },
      registrationQuestions: {
        create: { label: 'Team role', type: 'TEXT', required: true },
      },
    },
    include: { ticketTypes: true, registrationQuestions: true },
  });

  try {
    const created = await createGroupOrder({
      requestKey: `e2e-${unique}`,
      eventId: event.id,
      eventSlug: event.slug,
      ticketTypeId: event.ticketTypes[0].id,
      purchaserFirstName: 'Ada',
      purchaserLastName: 'Lovelace',
      purchaserEmail: `ada-${unique}@example.com`,
      quantity: 3,
      paymentMethod: 'STRIPE',
      claimExpiryDays: 30,
    });
    expect(created.error).toBeUndefined();

    const order = await prisma.groupOrder.findUnique({
      where: { accessToken: created.data!.accessToken },
      include: { seats: true },
    });
    expect(order).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID' });
    expect(order!.seats).toHaveLength(3);
    await expect(
      prisma.registration.count({
        where: { eventId: event.id, status: 'GROUP_RESERVED' },
      })
    ).resolves.toBe(3);

    const claimed = await claimGroupSeat(order!.seats[0].claimToken, {
      firstName: 'Grace',
      lastName: 'Hopper',
      email: `grace-${unique}@example.com`,
      answers: { [event.registrationQuestions[0].id]: 'Engineering leader' },
    });
    expect(claimed.error).toBeUndefined();
    await expect(
      prisma.registration.findUnique({
        where: { id: claimed.data!.registrationId },
        include: { answers: true },
      })
    ).resolves.toMatchObject({
      status: 'CONFIRMED',
      firstName: 'Grace',
      answers: [{ questionId: event.registrationQuestions[0].id }],
    });
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
