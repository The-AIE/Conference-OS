/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { nanoid } from 'nanoid';
import { expect, test } from '@playwright/test';
import { createPrismaClient } from '@/lib/prisma-factory';
import { isLocalDatabaseUrl } from './helpers/authz-fixtures';

const prisma = createPrismaClient();

const PROFILE_NAME = 'Quorra Directorycanary';
const PROFILE_COMPANY = 'Canary Analytical Engines LLC';
const PROFILE_BIO = 'Canary bio unique to directory leak test';
const PROFILE_INTEREST = 'canary-directory-interest';

test.afterAll(async () => {
  await prisma.$disconnect();
});

function assertNoDirectoryLeak(body: string) {
  expect(body).not.toContain(PROFILE_NAME);
  expect(body).not.toContain(PROFILE_COMPANY);
  expect(body).not.toContain(PROFILE_BIO);
  expect(body).not.toContain(PROFILE_INTEREST);
  expect(body).not.toMatch(/totalVisible/i);
}

test('signed-out directory HTML and RSC contain no profile values', async ({
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  test.skip(
    !isLocalDatabaseUrl(process.env.DATABASE_URL),
    'Directory fixture mutations require DATABASE_URL on localhost/127.0.0.1'
  );

  const unique = nanoid();
  const slug = `dir-signin-${unique}`.slice(0, 80);
  const event = await prisma.event.create({
    data: {
      name: `Directory sign-in ${unique}`,
      slug,
      startDate: new Date('2027-06-01T14:00:00.000Z'),
      endDate: new Date('2027-06-01T22:00:00.000Z'),
      status: 'PUBLISHED',
      features: { attendee_directory: true },
      ticketTypes: {
        create: { name: 'General', price: 0, quantity: 10 },
      },
    },
    include: { ticketTypes: true },
  });
  const ticketTypeId = event.ticketTypes[0]!.id;
  const registration = await prisma.registration.create({
    data: {
      eventId: event.id,
      ticketTypeId,
      firstName: 'Quorra',
      lastName: 'Directorycanary',
      email: `quorra-${unique}@example.com`,
      organization: PROFILE_COMPANY,
      status: 'CONFIRMED',
    },
  });
  await prisma.directoryProfile.create({
    data: {
      registrationId: registration.id,
      eventId: event.id,
      visible: true,
      fieldVisibility: {
        name: true,
        photo: false,
        company: true,
        title: false,
        bio: true,
        interests: true,
        socials: false,
      },
      contactPolicy: 'NOBODY',
      bio: PROFILE_BIO,
      interests: [PROFILE_INTEREST],
    },
  });

  const path = `/events/${slug}/directory?q=canary`;
  try {
    const htmlResponse = await request.get(path, { maxRedirects: 0 });
    expect(htmlResponse.status()).toBe(307);
    const location = htmlResponse.headers().location ?? '';
    const locationUrl = new URL(location, 'http://conference-os.local');
    expect(['/sign-in', '/setup-required', '/auth-retry']).toContain(
      locationUrl.pathname
    );
    if (locationUrl.pathname === '/sign-in') {
      expect(locationUrl.searchParams.get('redirect_url')).toBe(
        `/events/${slug}/directory?q=canary`
      );
    }
    const htmlBody = await htmlResponse.text();
    assertNoDirectoryLeak(htmlBody);

    const rscResponse = await request.get(path, {
      maxRedirects: 0,
      headers: { RSC: '1' },
    });
    expect([200, 307]).toContain(rscResponse.status());
    const rscBody = await rscResponse.text();
    assertNoDirectoryLeak(rscBody);
  } finally {
    await prisma.directoryProfile.deleteMany({ where: { eventId: event.id } });
    await prisma.registration.deleteMany({ where: { eventId: event.id } });
    await prisma.ticketType.deleteMany({ where: { eventId: event.id } });
    await prisma.event.delete({ where: { id: event.id } });
  }
});
