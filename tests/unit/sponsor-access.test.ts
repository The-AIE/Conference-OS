/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sponsors: vi.fn(),
  registrations: vi.fn(),
  verified: vi.fn(),
}));
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: mocks.verified }));
vi.mock('@/lib/db', () => ({
  prisma: {
    eventSponsor: { findMany: mocks.sponsors },
    registration: { findMany: mocks.registrations },
    cfpSubmission: { findMany: async () => [] },
    volunteerSignup: { findMany: async () => [] },
    vendor: { findMany: async () => [] },
    cfpReviewer: { findMany: async () => [] },
  },
}));

import { sponsorAccessForUser } from '@/lib/sponsor-access';
import { sponsorBriefAccess } from '@/lib/sponsor-brief-access';
import { listMorningBriefRecipients } from '@/lib/morning-brief-data';

const email = 'admin@example.org';
const event = {
  id: 'event', name: 'Forum', slug: 'forum', timezone: 'UTC',
  startDate: new Date(), endDate: new Date(), status: 'PUBLISHED', cfpCloseDate: null,
};
const grant = { id: 'grant', sponsorId: 'company', eventId: event.id };
const row = {
  ...grant, reps: [{ id: 'rep', clerkUserId: 'admin' }],
  sponsor: { contacts: [], contactEmail: email, contactName: 'Alex', clerkUserId: null },
};

describe('sponsorship authorization (#866)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sponsors.mockResolvedValue([row]);
    mocks.registrations.mockResolvedValue([]);
    mocks.verified.mockResolvedValue(['admin']);
  });

  it('requires an account and never looks up a company from an email alone', async () => {
    expect(await sponsorAccessForUser('', email)).toEqual([]);
    expect(mocks.sponsors).not.toHaveBeenCalled();
  });

  it('allows active admins without an email, with no legacy fallback or contact fields returned', async () => {
    expect(await sponsorAccessForUser('admin', null, { id: grant.id })).toEqual([grant]);
    const membership = { clerkUserId: 'admin', isSponsorAdmin: true, removedAt: null };
    expect(mocks.sponsors.mock.calls[0][0].where).toEqual({
      id: grant.id, OR: [{ reps: { some: membership } }],
    });
    expect(mocks.sponsors.mock.calls[0][0].select.reps.where).toEqual(membership);
  });

  it('skips external identity lookup without an event grant', async () => {
    mocks.sponsors.mockResolvedValueOnce([]);
    expect(await sponsorBriefAccess(event.id, { clerkUserId: 'admin', email }, true)).toEqual([]);
    expect(mocks.verified).not.toHaveBeenCalled();
  });

  it('returns every eligible sponsorship after one verification and queues the address once', async () => {
    const second = { ...grant, id: 'second', sponsorId: 'another' };
    mocks.sponsors.mockResolvedValue([row, { ...row, ...second }]);
    const actor = { clerkUserId: 'admin', email };
    expect(await sponsorBriefAccess(event.id, actor, true)).toEqual([grant, second]);
    expect(mocks.verified).toHaveBeenCalledTimes(1);
    expect(await listMorningBriefRecipients(event)).toMatchObject([{ ...actor, role: 'sponsor' }]);
    expect(mocks.verified).toHaveBeenCalledTimes(2);
  });

  it('only uses a contact name from a company eligible for the verified account', async () => {
    mocks.sponsors.mockResolvedValue([
      { ...row, reps: [{ clerkUserId: 'other' }], sponsor: { ...row.sponsor, contactName: 'Hidden' } },
      row,
    ]);
    expect(await listMorningBriefRecipients(event)).toMatchObject([{ email, name: 'Alex', clerkUserId: 'admin' }]);
  });

  it('withholds the scheduled role when the same address has a conflicting account ID', async () => {
    mocks.registrations.mockResolvedValue([{ email, clerkUserId: 'other' }]);
    expect(await listMorningBriefRecipients(event)).toMatchObject([{ role: 'attendee', clerkUserId: 'other' }]);
  });

  it.each([
    [null, true, null],
    ['admin', false, null],
    ['admin', true, '+12025550111'],
  ] as const)('only uses a consenting registration phone for the verified user (%s, %s)', async (clerkUserId, smsConsent, phone) => {
    mocks.registrations.mockResolvedValue([{ email, clerkUserId, smsConsent, phone: '+12025550111' }]);
    expect(await listMorningBriefRecipients(event)).toMatchObject([{ role: 'sponsor', clerkUserId: 'admin', phone }]);
  });
});
