/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { hashTransferToken } from '@/lib/ticket-transfer';
import { createPrismaClient } from "@/lib/prisma-factory";

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

test('a bearer link transfers one confirmed ticket and voids its old QR', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : '';
  test.skip(
    !['localhost', '127.0.0.1'].includes(databaseHost),
    'Ticket transfer test mutates only the ephemeral local CI database',
  );

  const unique = nanoid();
  const token = Buffer.alloc(32, unique.charCodeAt(0)).toString('base64url');
  const oldQrCode = `old-qr-${unique}`;
  const oldEmail = `sarah-${unique}@example.com`;
  const newEmail = `bob-${unique}@example.com`.toLowerCase();
  const event = await prisma.event.create({
    data: {
      name: `Ticket transfer ${unique}`,
      slug: `ticket-transfer-${unique}`,
      startDate: new Date('2027-04-01T14:00:00.000Z'),
      endDate: new Date('2027-04-01T22:00:00.000Z'),
      ticketTransfersEnabled: true,
      ticketTransferCutoffAt: new Date('2027-03-31T22:00:00.000Z'),
      ticketTypes: { create: { name: 'Conference pass', price: 9900, quantity: 10 } },
    },
    include: { ticketTypes: true },
  });
  const registration = await prisma.registration.create({
    data: {
      eventId: event.id,
      ticketTypeId: event.ticketTypes[0].id,
      clerkUserId: `anon_${unique}`,
      firstName: 'Sarah',
      lastName: 'Original',
      email: oldEmail,
      organization: 'Old Company',
      phone: '+17045550100',
      smsConsent: true,
      smsConsentAt: new Date(),
      qrCode: oldQrCode,
      status: 'CONFIRMED',
      transferTokenHash: hashTransferToken(token),
      transferTokenExpiresAt: new Date('2027-03-20T22:00:00.000Z'),
    },
  });

  try {
    await page.goto(`/events/${event.slug}/register/transfer/${token}`);
    await expect(page.getByRole('heading', { name: 'Transfer this ticket' })).toBeVisible();
    await page.getByLabel('New attendee first name').fill('Bob');
    await page.getByLabel('New attendee last name').fill('Replacement');
    await page.getByLabel('New attendee email').fill(`BOB-${unique}@EXAMPLE.COM`);
    await page.getByRole('button', { name: 'Confirm ticket transfer' }).click();
    await expect(page.getByRole('heading', { name: 'Ticket transferred' })).toBeVisible();

    const updated = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(updated).toMatchObject({
      firstName: 'Bob',
      lastName: 'Replacement',
      email: newEmail,
      organization: null,
      phone: null,
      smsConsent: false,
      transferCount: 1,
    });
    expect(updated!.qrCode).not.toBe(oldQrCode);
    expect(updated!.transferTokenHash).not.toBe(hashTransferToken(token));
    await expect(
      prisma.registration.findUnique({ where: { qrCode: oldQrCode } }),
    ).resolves.toBeNull();

    const audit = await prisma.auditLog.findFirst({
      where: {
        entityId: registration.id,
        action: 'REGISTRATION_TRANSFERRED',
      },
    });
    expect(audit).toMatchObject({ actorType: 'HUMAN' });
    expect(JSON.stringify(audit!.diff)).not.toContain(oldEmail.toLowerCase());
    expect(JSON.stringify(audit!.diff)).not.toContain(newEmail);

    await page.goto(`/events/${event.slug}/register/transfer/${token}`);
    await expect(page.getByRole('heading', { name: 'Ticket transferred' })).toBeVisible();
    await expect(
      prisma.auditLog.count({
        where: { entityId: registration.id, action: 'REGISTRATION_TRANSFERRED' },
      }),
    ).resolves.toBe(1);
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
