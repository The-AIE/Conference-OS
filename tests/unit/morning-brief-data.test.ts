/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * SEAM-ONLY — src/lib/morning-brief-data.ts
 * This file tests loadMorningBriefForUser and listMorningBriefRecipients only.
 * It does not directly exercise listEventsForMorningBrief (assembleMorningBrief
 * is reached only through loadMorningBriefForUser).
 * No auth gate. No Prisma writes. No $transaction.
 * listMorningBriefRecipients: registrations+speakers+volunteers+vendors+sponsors+reviewers; dedupe email; upsert rejects blank or missing-@
 * loadMorningBriefForUser: missing event→null; not event day→null; no email→null; assembleMorningBrief
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const emptyMany = vi.fn();
  return {
    emptyMany,
    eventFindUnique: vi.fn(),
    registrationFindFirst: vi.fn(),
    registrationFindMany: vi.fn(),
    registrationCount: vi.fn(),
    sessionCount: vi.fn(),
    cfpReviewerFindFirst: vi.fn(),
    cfpSubmissionFindFirst: vi.fn(),
    volunteerSignupFindFirst: vi.fn(),
    vendorFindFirst: vi.fn(),
    bugReportCount: vi.fn(),
    broadcastCount: vi.fn(),
    sponsorForUser: vi.fn(),
    sponsorForEventUser: vi.fn(),
  };
});

vi.mock('@/lib/services/sponsorship', () => ({
  sponsorForUser: mocks.sponsorForUser,
}));
vi.mock('@/lib/sponsor-portal-actor', () => ({
  sponsorForEventUser: mocks.sponsorForEventUser,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: {
      findFirst: mocks.registrationFindFirst,
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
    },
    session: { count: mocks.sessionCount },
    cfpReviewer: { findFirst: mocks.cfpReviewerFindFirst, findMany: mocks.emptyMany },
    cfpSubmission: { findFirst: mocks.cfpSubmissionFindFirst, findMany: mocks.emptyMany },
    volunteerSignup: { findFirst: mocks.volunteerSignupFindFirst, findMany: mocks.emptyMany },
    vendor: { findFirst: mocks.vendorFindFirst, findMany: mocks.emptyMany },
    eventSponsor: { findMany: mocks.emptyMany },
    bugReport: { count: mocks.bugReportCount },
    broadcast: { count: mocks.broadcastCount },
  },
}));

import {
  listMorningBriefRecipients,
  loadMorningBriefForUser,
} from '@/lib/morning-brief-data';

const NOW = new Date('2026-09-16T12:00:00.000Z');
const EVENT = {
  id: 'event-1',
  name: 'AI Space Jam',
  slug: 'jam',
  timezone: 'UTC',
  startDate: new Date('2026-09-16T00:00:00.000Z'),
  endDate: new Date('2026-09-16T23:59:59.000Z'),
  status: 'PUBLISHED',
  cfpCloseDate: null,
};

describe('morning-brief-data', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.emptyMany.mockResolvedValue([]);
    mocks.registrationFindMany.mockResolvedValue([]);
    mocks.eventFindUnique.mockResolvedValue(EVENT);
    mocks.registrationFindFirst.mockResolvedValue(null);
    mocks.cfpReviewerFindFirst.mockResolvedValue(null);
    mocks.cfpSubmissionFindFirst.mockResolvedValue(null);
    mocks.sponsorForUser.mockResolvedValue(null);
    mocks.sponsorForEventUser.mockResolvedValue(null);
    mocks.volunteerSignupFindFirst.mockResolvedValue(null);
    mocks.vendorFindFirst.mockResolvedValue(null);
    mocks.registrationCount.mockResolvedValue(10);
    mocks.sessionCount.mockResolvedValue(4);
    mocks.bugReportCount.mockResolvedValue(1);
    mocks.broadcastCount.mockResolvedValue(2);
  });

  it('loadMorningBriefForUser returns null when the event slug is missing', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const brief = await loadMorningBriefForUser({
      eventSlug: 'nope', clerkUserId: 'user-1', email: 'ada@example.com', name: 'Ada', now: NOW,
    });
    expect(brief).toBeNull();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('loadMorningBriefForUser returns null when now is outside the event dates', async () => {
    const brief = await loadMorningBriefForUser({
      eventSlug: 'jam', clerkUserId: 'user-1', email: 'ada@example.com', name: 'Ada',
      now: new Date('2026-01-01T12:00:00.000Z'),
    });
    expect(brief).toBeNull();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('loadMorningBriefForUser returns null when email cannot be resolved', async () => {
    const brief = await loadMorningBriefForUser({ eventSlug: 'jam', clerkUserId: 'user-1', now: NOW });
    expect(brief).toBeNull();
    expect(mocks.registrationFindFirst).toHaveBeenCalled();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('loadMorningBriefForUser returns an organizer brief assembled from live counts', async () => {
    mocks.registrationCount.mockResolvedValueOnce(10).mockResolvedValueOnce(3);
    const brief = await loadMorningBriefForUser({
      eventSlug: 'jam', clerkUserId: 'user-1', email: 'ada@example.com',
      name: 'Ada Lovelace', siteRole: 'admin', now: NOW,
    });
    expect(brief?.role).toBe('organizer');
    expect(brief?.eventSlug).toBe('jam');
    expect(brief?.recipientName).toBe('Ada Lovelace');
    expect(brief?.sections.find((s) => s.id === 'headcount')?.lines[0]).toMatch(
      /Checked in: 3 of 10 registered/
    );
  });

  it('listMorningBriefRecipients rejects recipients whose email lacks @', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      { email: 'not-an-email', firstName: 'Bad', lastName: 'Addr', phone: null, smsConsent: false, clerkUserId: null },
      { email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace', phone: null, smsConsent: false, clerkUserId: null },
    ]);
    const recipients = await listMorningBriefRecipients(EVENT, NOW);
    expect(recipients.map((r) => r.email)).toEqual(['ada@example.com']);
  });
});
