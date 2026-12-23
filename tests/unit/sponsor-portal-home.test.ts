/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getCurrentUser: vi.fn(),
  findManySponsors: vi.fn(),
  findManySponsorships: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAuth: mocks.requireAuth,
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sponsor: { findMany: mocks.findManySponsors },
    eventSponsor: { findMany: mocks.findManySponsorships },
  },
}));

import SponsorPage from '@/app/(public)/sponsor/page';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue(undefined);
  mocks.getCurrentUser.mockResolvedValue({ id: 'user-1', email: 'pat@example.com' });
});

it('lists every sponsorship bound to the signed-in sponsor account', async () => {
  mocks.findManySponsors.mockResolvedValue([
    { id: 'sp-1', companyName: 'River Guild', contactEmail: 'pat@example.com', contacts: [] },
    { id: 'sp-2', companyName: 'River Guild', contactEmail: 'pat@example.com', contacts: [] },
  ]);
  mocks.findManySponsorships.mockResolvedValue([]);

  await SponsorPage();

  expect(mocks.findManySponsors).toHaveBeenCalledWith({
    where: { clerkUserId: 'user-1' },
    include: { contacts: true },
  });
  expect(mocks.findManySponsorships).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        sponsorId: { in: ['sp-1', 'sp-2'] },
        sponsor: { NOT: { contactEmail: { endsWith: '@tombstone.invalid' } } },
      },
    }),
  );
});
