/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { hashTransferToken } from '@/lib/ticket-transfer';
import { issueConfirmationToken } from '@/lib/confirmation-token';
import { hashVerifySecret, EMAIL_VERIFY_LIFETIME_MS } from '@/lib/registration-verify';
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
      status: 'DRAFT',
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

test('an account holder can verify signed out and resends share durable registration limits (#527)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  test.skip(process.env.RATE_LIMIT_BACKEND !== 'db' || process.env.RATE_LIMIT_DISABLED === 'true',
    'Run the app and this test with RATE_LIMIT_BACKEND=db and rate limiting enabled');
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname),
    'Verification test mutates only the ephemeral local CI database');
  const unique = nanoid();
  const event = await prisma.event.create({ data: {
    name: `Verification ${unique}`, slug: `verify-${unique}`,
    startDate: new Date(Date.now() + 120 * 86400000),
    endDate: new Date(Date.now() + 121 * 86400000),
    ticketTypes: { create: { name: 'Pass', price: 0, quantity: 10 } },
  }, include: { ticketTypes: true } });
  const registration = await prisma.registration.create({ data: {
    eventId: event.id, ticketTypeId: event.ticketTypes[0].id, clerkUserId: `user_${unique}`,
    firstName: 'Account', lastName: 'Holder', email: `holder-${unique}@example.test`,
    phone: '+15555550127', smsConsent: true, status: 'CONFIRMED',
    phoneVerifyCodeHash: hashVerifySecret('123456'), phoneVerifyExpiresAt: new Date(Date.now() + 900000),
  } });
  const proof = issueConfirmationToken(registration.id, event.slug)!;
  const url = `/events/${event.slug}/confirmation?token=${encodeURIComponent(proof)}`;
  const limited = 'Verification resend limit reached. Wait at least one minute between attempts; each channel allows five attempts per 24 hours.';
  try {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Verify your contact details' })).toBeVisible();
    await page.getByLabel('Verification code').fill('123456');
    await page.getByRole('button', { name: 'Verify phone' }).click();
    await expect(page.getByText('Your phone number is verified.', { exact: true })).toBeVisible();
    expect((await prisma.registration.findUniqueOrThrow({ where: { id: registration.id } })).phoneVerifiedAt).not.toBeNull();

    // Providers need not be configured: each issuance still stores a secret and consumes capacity.
    for (let i = 1; i <= 5; i++) {
      await page.setExtraHTTPHeaders({ 'x-forwarded-for': `192.0.2.${100 + i}` });
      if (i > 1) await prisma.rateLimitBucket.updateMany({
        where: { AND: [{ id: { contains: 'public:verify-cooldown:email' } }, { id: { contains: registration.id } }] },
        data: { resetAt: new Date(Date.now() - 1) },
      });
      await page.reload();
      await page.getByRole('button', { name: 'Resend verification email' }).click();
      await expect(page.getByText(/^(We sent a new verification link to your email\.|Email verification is temporarily unavailable\. Contact the event organizer if you need help confirming your address\.)$/)).toBeVisible();
      const stored = await prisma.registration.findUniqueOrThrow({ where: { id: registration.id } });
      expect(stored.emailVerifyExpiresAt!.getTime()).toBeGreaterThan(Date.now() + EMAIL_VERIFY_LIFETIME_MS - 10000);
      if (i === 1) {
        await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.200' });
        await page.getByRole('button', { name: 'Resend verification email' }).click();
        await expect(page.getByRole('alert').filter({ hasText: limited })).toHaveText(limited);
        expect((await prisma.registration.findUniqueOrThrow({ where: { id: registration.id } })).emailVerifyTokenHash).toBe(stored.emailVerifyTokenHash);
      }
    }
    const buckets = await prisma.rateLimitBucket.findMany({ where: { AND: [{ id: { contains: 'public:verify-issuance:email' } }, { id: { contains: registration.id } }] } });
    expect(buckets).toHaveLength(1);
    expect(buckets[0].count).toBe(5);
    await prisma.rateLimitBucket.updateMany({
      where: { AND: [{ id: { contains: 'public:verify-cooldown:email' } }, { id: { contains: registration.id } }] },
      data: { resetAt: new Date(Date.now() - 1) },
    });
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.201' });
    await page.reload();
    await page.getByRole('button', { name: 'Resend verification email' }).click();
    await expect(page.getByRole('alert').filter({ hasText: limited })).toHaveText(limited);
    await page.screenshot({ path: testInfo.outputPath('verification-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('verification-mobile.png'), fullPage: true });
    // A transfer revokes the same capability at the confirmation page as well as in action tests.
    await prisma.registration.update({ where: { id: registration.id }, data: { transferCount: 1 } });
    const revoked = await page.goto(url);
    expect([revoked!.status(), await revoked!.text()]).toEqual([404, '']);
    const currentProof = issueConfirmationToken(registration.id, event.slug, undefined, undefined, undefined, 1)!;
    await page.goto(`/events/${event.slug}/confirmation?token=${encodeURIComponent(currentProof)}`);
    await page.getByRole('button', { name: 'Resend verification email' }).click();
    await expect(page.getByText(/^(We sent a new verification link to your email\.|Email verification is temporarily unavailable\. Contact the event organizer if you need help confirming your address\.)$/)).toBeVisible();
    const emailToken = 'v'.repeat(43);
    await prisma.registration.update({ where: { id: registration.id }, data: { emailVerifyTokenHash: hashVerifySecret(emailToken), emailVerifyExpiresAt: new Date(Date.now() + 60000) } });
    await page.goto(`/events/${event.slug}/verify?token=${emailToken}`);
    await expect.poll(async () => (await prisma.registration.findUniqueOrThrow({ where: { id: registration.id } })).emailVerifiedAt).not.toBeNull();
  } finally {
    await prisma.rateLimitBucket.deleteMany({ where: { id: { contains: registration.id } } });
    await prisma.event.delete({ where: { id: event.id } });
  }
});
