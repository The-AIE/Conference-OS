/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — sponsor data-sharing grant and withdraw await
 * requirePageActor before any event or registration read, and before the
 * consent write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  recordSponsorDataSharingConsent: vi.fn(),
  withdrawSponsorDataSharingConsent: vi.fn(),
  getSponsorConsentStatus: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findFirst: mocks.registrationFindFirst },
  },
}));

vi.mock('@/lib/sponsor-consent', () => ({
  buildDefaultSponsorConsentScope: vi.fn(),
  buildSponsorConsentText: vi.fn(),
  getSponsorConsentStatus: mocks.getSponsorConsentStatus,
  recordSponsorDataSharingConsent: mocks.recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_VERSION: 'v1',
  withdrawSponsorDataSharingConsent: mocks.withdrawSponsorDataSharingConsent,
}));

vi.mock('@/lib/sponsor-consent-server', () => ({
  loadEventSponsorTierScope: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import {
  grantSponsorDataSharingAction,
  withdrawSponsorDataSharingAction,
} from '../../src/app/(public)/events/[eventSlug]/privacy/actions';

const ACTOR = {
  id: 'user_1',
  email: 'ada@example.com',
  verifiedEmails: ['ada@example.com'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'attendee',
};

describe('sponsor privacy actions session gate (#387)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePageActor.mockResolvedValue(ACTOR);
    mocks.eventFindUnique.mockResolvedValue(null);
  });

  it.each([
    ['grant', grantSponsorDataSharingAction],
    ['withdraw', withdrawSponsorDataSharingAction],
  ] as const)(
    '%s refuses a missing actor before any database call',
    async (_label, action) => {
      mocks.requirePageActor.mockResolvedValue(null);

      const result = await action('acme-2027');

      expect(result).toEqual({
        success: false,
        error: 'Sign in to manage your privacy choices.',
      });
      expect(mocks.requirePageActor).toHaveBeenCalledWith(
        '/events/acme-2027/privacy'
      );
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
      expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
      expect(mocks.recordSponsorDataSharingConsent).not.toHaveBeenCalled();
      expect(mocks.withdrawSponsorDataSharingConsent).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['grant', grantSponsorDataSharingAction],
    ['withdraw', withdrawSponsorDataSharingAction],
  ] as const)(
    '%s refuses a thrown session gate before any database call',
    async (_label, action) => {
      mocks.requirePageActor.mockRejectedValue(new Error('NEXT_REDIRECT'));

      const result = await action('acme-2027');

      expect(result).toEqual({
        success: false,
        error: 'Sign in to manage your privacy choices.',
      });
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
      expect(mocks.recordSponsorDataSharingConsent).not.toHaveBeenCalled();
      expect(mocks.withdrawSponsorDataSharingConsent).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['grant', grantSponsorDataSharingAction],
    ['withdraw', withdrawSponsorDataSharingAction],
  ] as const)(
    '%s reads the event only after the session gate',
    async (_label, action) => {
      const result = await action('acme-2027');

      expect(result).toEqual({ success: false, error: 'Event not found.' });
      expect(mocks.requirePageActor.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.eventFindUnique.mock.invocationCallOrder[0]
      );
      expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
      expect(mocks.recordSponsorDataSharingConsent).not.toHaveBeenCalled();
      expect(mocks.withdrawSponsorDataSharingConsent).not.toHaveBeenCalled();
    }
  );
});
