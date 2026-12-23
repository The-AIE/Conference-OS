/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  orgFindFirst: vi.fn(),
  esFindFirst: vi.fn(),
  transaction: vi.fn(),
  sponsorUpdate: vi.fn(),
  contactCount: vi.fn(),
  contactFindFirst: vi.fn(),
  contactUpdate: vi.fn(),
  contactCreate: vi.fn(),
  inviteFindMany: vi.fn(),
  inviteUpdateMany: vi.fn(),
  sponsorFindUnique: vi.fn(),
  sponsorUpdateMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    affiliateOrganization: { findFirst: mocks.orgFindFirst },
    eventSponsor: { findFirst: mocks.esFindFirst },
    $transaction: mocks.transaction,
  },
}));

import { mirrorCommunityPartnerPrimaryToSponsor } from '@/lib/community-partner-contact-mirror';

const NOTES = '[cos:communityPartner affiliateOrgId=aff_1 eventSponsorId=es_1]';

const tx = {
  sponsor: {
    update: mocks.sponsorUpdate,
    findUnique: mocks.sponsorFindUnique,
    updateMany: mocks.sponsorUpdateMany,
  },
  orgPartnerContact: {
    count: mocks.contactCount,
    findFirst: mocks.contactFindFirst,
    update: mocks.contactUpdate,
    create: mocks.contactCreate,
  },
  partnerOnboardingInvite: {
    findMany: mocks.inviteFindMany,
    updateMany: mocks.inviteUpdateMany,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
  mocks.inviteFindMany.mockResolvedValue([]);
  mocks.inviteUpdateMany.mockResolvedValue({ count: 0 });
  mocks.sponsorFindUnique.mockResolvedValue({ clerkUserId: null, contactEmail: 'old@example.com' });
  mocks.sponsorUpdate.mockResolvedValue({});
  mocks.contactUpdate.mockResolvedValue({});
});

function seed(partnerEmail: string, sponsorEmail: string, sponsorPrimary: { id: string; name: string; email: string } | null) {
  mocks.orgFindFirst.mockResolvedValue({
    id: 'aff_1',
    name: 'Partner Org',
    notes: NOTES,
    contactName: 'Old Partner',
    contactEmail: partnerEmail,
    contacts: [{ name: 'New Primary', email: partnerEmail, isPrimary: true }],
  });
  mocks.esFindFirst.mockResolvedValue({
    id: 'es_1',
    sponsorId: 'sp_1',
    sponsor: {
      id: 'sp_1',
      contactName: 'Old Sponsor',
      contactEmail: sponsorEmail,
      contacts: sponsorPrimary ? [{ ...sponsorPrimary, isPrimary: true }] : [],
    },
  });
  mocks.contactCount.mockResolvedValue(sponsorPrimary ? 1 : 0);
  mocks.contactFindFirst.mockResolvedValue(sponsorPrimary ? { ...sponsorPrimary, isPrimary: true } : null);
}

describe('mirrorCommunityPartnerPrimaryToSponsor', () => {
  it('copies a changed partner-side primary onto the sponsor record and its primary contact', async () => {
    seed('new@example.com', 'old@example.com', { id: 'c_1', name: 'Old Sponsor', email: 'old@example.com' });
    await mirrorCommunityPartnerPrimaryToSponsor('event_1', 'aff_1');
    expect(mocks.sponsorUpdate).toHaveBeenCalledWith({
      where: { id: 'sp_1' },
      data: { contactName: 'New Primary', contactEmail: 'new@example.com' },
    });
    expect(mocks.contactUpdate).toHaveBeenCalledWith({
      where: { id: 'c_1' },
      data: { name: 'New Primary', email: 'new@example.com' },
    });
    // Pending or redeemed invites to the replaced sponsor address are revoked.
    expect(mocks.inviteFindMany).toHaveBeenCalled();
  });

  it('creates the sponsor primary contact from the partner primary when the sponsor has none', async () => {
    seed('new@example.com', 'old@example.com', null);
    mocks.contactCreate.mockResolvedValue({ id: 'c_new' });
    await mirrorCommunityPartnerPrimaryToSponsor('event_1', 'aff_1');
    expect(mocks.contactCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ sponsorId: 'sp_1', email: 'new@example.com', isPrimary: true }),
    });
  });

  it('does nothing when the partner has no listing record', async () => {
    mocks.orgFindFirst.mockResolvedValue({ id: 'aff_1', name: 'x', notes: null, contacts: [] });
    await mirrorCommunityPartnerPrimaryToSponsor('event_1', 'aff_1');
    expect(mocks.esFindFirst).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
