/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encodeCommunityPartnerNotes,
  withRetiredCommunityPartnerMarker,
} from '@/lib/community-partners-core';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  tierFindFirst: vi.fn(),
  affiliateFindFirst: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorUpdate: vi.fn(),
  eventSponsorCreate: vi.fn(),
  eventSponsorDeleteMany: vi.fn(),
  eventSponsorUpdateMany: vi.fn(),
  sponsorFindUnique: vi.fn(),
  sponsorCreate: vi.fn(),
  sponsorUpdate: vi.fn(),
  sponsorUpdateMany: vi.fn(),
  inviteFindMany: vi.fn(),
  inviteUpdateMany: vi.fn(),
  inviteCreate: vi.fn(),
  virtualBoothUpdateMany: vi.fn(),
  boothTokenUpdateMany: vi.fn(),
  eventSponsorCount: vi.fn(),
  addOnDeleteMany: vi.fn(),
  boothSpaceUpdateMany: vi.fn(),
  seatCount: vi.fn(),
  seatDeleteMany: vi.fn(),
  seatFindMany: vi.fn(),
  affiliateUpdate: vi.fn(),
  contactFindFirst: vi.fn(),
  requireAuthOrDemoEventSponsor: vi.fn(),
  getCurrentUserOrTestIdentity: vi.fn(),
  sponsorForUser: vi.fn(),
  allocateCompTickets: vi.fn(),
  affiliateOrgFindFirst: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction,
    sponsorTier: { findFirst: mocks.tierFindFirst },
    affiliateOrganization: { findFirst: mocks.affiliateOrgFindFirst },
    eventSponsor: { findFirst: mocks.eventSponsorFindFirst, findUnique: vi.fn() },
  },
}));

vi.mock('@/lib/auth', () => ({
  requireAuthOrDemoEventSponsor: mocks.requireAuthOrDemoEventSponsor,
}));

vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUserOrTestIdentity,
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: vi.fn(),
}));

vi.mock('@/lib/services/sponsorship', () => ({
  sponsorForUser: mocks.sponsorForUser,
  allocateCompTickets: mocks.allocateCompTickets,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { createCommunityPartner, removeEventSponsorAndRetirePartnerLink } from '@/lib/community-partners';
import { allocateCompTicketsAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';

const partnerNotes = encodeCommunityPartnerNotes({
  affiliateOrgId: 'org-1',
  eventSponsorId: 'es-1',
});

function tx() {
  return {
    affiliateOrganization: {
      findFirst: mocks.affiliateFindFirst,
      update: mocks.affiliateUpdate,
      findMany: vi.fn().mockResolvedValue([]),
    },
    eventSponsor: {
      findMany: mocks.eventSponsorFindMany,
      findFirst: mocks.eventSponsorFindFirst,
      update: mocks.eventSponsorUpdate,
      create: mocks.eventSponsorCreate,
      deleteMany: mocks.eventSponsorDeleteMany,
      updateMany: mocks.eventSponsorUpdateMany,
      count: mocks.eventSponsorCount,
      findUnique: vi.fn(),
    },
    sponsor: {
      findUnique: mocks.sponsorFindUnique,
      create: mocks.sponsorCreate,
      update: mocks.sponsorUpdate,
      updateMany: mocks.sponsorUpdateMany,
    },
    sponsorCompTicket: {
      count: mocks.seatCount,
      deleteMany: mocks.seatDeleteMany,
      findMany: mocks.seatFindMany,
    },
    orgPartnerContact: {
      findFirst: mocks.contactFindFirst,
      count: vi.fn().mockResolvedValue(1),
      update: vi.fn(),
      create: vi.fn(),
    },
    partnerOnboardingInvite: {
      findMany: mocks.inviteFindMany,
      updateMany: mocks.inviteUpdateMany,
      create: mocks.inviteCreate,
    },
    virtualBooth: { updateMany: mocks.virtualBoothUpdateMany },
    boothStaffToken: { updateMany: mocks.boothTokenUpdateMany },
    eventSponsorAddOn: { deleteMany: mocks.addOnDeleteMany },
    boothSpace: { updateMany: mocks.boothSpaceUpdateMany },
  };
}

describe('retired community partner reinstatement and access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tierFindFirst.mockResolvedValue({ id: 'tier-1' });
    mocks.eventSponsorCount.mockResolvedValue(0);
    mocks.addOnDeleteMany.mockResolvedValue({ count: 0 });
    mocks.boothSpaceUpdateMany.mockResolvedValue({ count: 1 });
    mocks.transaction.mockImplementation(async (run: (client: unknown) => unknown) => run(tx()));
    mocks.eventSponsorUpdate.mockResolvedValue({});
    mocks.sponsorUpdate.mockResolvedValue({});
    mocks.affiliateUpdate.mockResolvedValue({});
    mocks.inviteFindMany.mockResolvedValue([]);
    mocks.inviteCreate.mockResolvedValue({ id: 'invite-copied' });
    mocks.virtualBoothUpdateMany.mockResolvedValue({ count: 1 });
    mocks.contactFindFirst.mockResolvedValue({
      id: 'contact-1',
      name: 'Pat',
      email: 'pat@example.com',
    });
  });

  it('reinstates a retired affiliate onto the retained sponsor without creating another', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1'
        ? { id: 'sp-1', contactEmail: 'pat@example.com', clerkUserId: 'user-1' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );

    await expect(
      createCommunityPartner('event-1', {
        name: 'River Guild',
        contactName: 'Pat',
        contactEmail: 'pat@example.com',
        quota: 4,
        notes: null,
        logoUrl: null,
        website: null,
      }),
    ).resolves.toEqual({ id: 'org-1' });

    expect(mocks.sponsorCreate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorCreate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'es-1' },
        data: expect.objectContaining({ sponsorId: 'sp-1' }),
      }),
    );
    expect(mocks.sponsorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'sp-1' } }),
    );
  });

  it('keeps a secondary contact binding when reinstatement changes the primary email', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1'
        ? { id: 'sp-1', contactEmail: 'pat@example.com', clerkUserId: 'user-secondary' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.inviteFindMany.mockResolvedValue([
      { id: 'invite-secondary', email: 'lee@example.com', clerkUserId: 'user-secondary' },
    ]);

    await createCommunityPartner('event-1', {
      name: 'River Guild',
      contactName: 'New Pat',
      contactEmail: 'new@example.com',
      quota: 4,
      notes: null,
      logoUrl: null,
      website: null,
    });

    expect(mocks.inviteUpdateMany).toHaveBeenCalled();
    expect(mocks.sponsorUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sponsorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sp-1' },
        data: expect.objectContaining({ contactEmail: 'new@example.com' }),
      }),
    );
  });

  it('leaves a replacement unbound when a secondary contact holds the account', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1'
        ? { id: 'sp-1', contactEmail: 'pat@example.com', clerkUserId: 'user-secondary' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.eventSponsorCount.mockResolvedValue(1);
    mocks.inviteFindMany.mockResolvedValue([
      { email: 'lee@example.com', clerkUserId: 'user-secondary' },
    ]);
    mocks.sponsorCreate.mockResolvedValue({ id: 'sp-replacement' });

    await createCommunityPartner('event-1', {
      name: 'River Guild',
      contactName: 'Pat',
      contactEmail: 'pat@example.com',
      quota: 4,
      notes: null,
      logoUrl: null,
      website: null,
    });

    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactEmail: 'pat@example.com',
        clerkUserId: null,
      }),
    });
  });

  it('leaves a replacement unbound when the secondary contact invite was revoked', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1'
        ? { id: 'sp-1', contactEmail: 'pat@example.com', clerkUserId: 'user-secondary' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.eventSponsorCount.mockResolvedValue(1);
    mocks.inviteFindMany.mockResolvedValue([
      { email: 'lee@example.com', clerkUserId: 'user-secondary', status: 'REVOKED' },
    ]);
    mocks.sponsorCreate.mockResolvedValue({ id: 'sp-replacement' });

    await createCommunityPartner('event-1', {
      name: 'River Guild',
      contactName: 'Pat',
      contactEmail: 'pat@example.com',
      quota: 4,
      notes: null,
      logoUrl: null,
      website: null,
    });

    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactEmail: 'pat@example.com',
        clerkUserId: null,
      }),
    });
  });

  it('refuses reinstatement when the original sponsor was added back to the event', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1'
        ? { id: 'sp-1', contactEmail: 'pat@example.com', clerkUserId: 'user-1' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es-readded' });

    await expect(
      createCommunityPartner('event-1', {
        name: 'River Guild',
        contactName: 'Pat',
        contactEmail: 'pat@example.com',
        quota: 4,
        notes: null,
        logoUrl: null,
        website: null,
      }),
    ).rejects.toThrow('That sponsor is already on this event.');
    expect(mocks.sponsorUpdate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it('keeps the bound account on a replacement sponsor when the contact is unchanged', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-1' || where.id === 'sp-replacement'
        ? { id: where.id, contactEmail: 'pat@example.com', clerkUserId: 'user-1' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.eventSponsorCount.mockResolvedValue(1);
    mocks.sponsorCreate.mockResolvedValue({ id: 'sp-replacement' });

    await createCommunityPartner('event-1', {
      name: 'River Guild',
      contactName: 'Pat',
      contactEmail: 'pat@example.com',
      quota: 4,
      notes: null,
      logoUrl: null,
      website: null,
    });

    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactEmail: 'pat@example.com',
        clerkUserId: 'user-1',
      }),
    });
    expect(mocks.inviteCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sponsorId: 'sp-replacement',
        email: 'pat@example.com',
        clerkUserId: 'user-1',
        status: 'REDEEMED',
        wizardStep: 'complete',
        eventSponsorId: 'es-1',
        completedAt: expect.any(Date),
      }),
    });
    expect(mocks.sponsorUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'sp-1' } }),
    );
  });

  it('reuses an event sponsorship already added for the retained sponsor', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-1]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([]);
    mocks.sponsorFindUnique.mockResolvedValue({
      id: 'sp-1',
      contactEmail: 'pat@example.com',
    });
    mocks.sponsorUpdate.mockResolvedValue({ id: 'sp-1' });
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es-existing', notes: null });
    mocks.eventSponsorUpdate.mockResolvedValue({});

    await expect(
      createCommunityPartner('event-1', {
        name: 'River Guild',
        contactName: 'Pat',
        contactEmail: 'pat@example.com',
        quota: 4,
        notes: null,
        logoUrl: null,
        website: null,
      }),
    ).rejects.toThrow('That sponsor is already on this event.');

    expect(mocks.eventSponsorCreate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it('keeps the duplicate-name errors for an active partner and an ordinary affiliate', async () => {
    mocks.affiliateFindFirst.mockResolvedValueOnce({ id: 'org-1', notes: partnerNotes });
    await expect(
      createCommunityPartner('event-1', {
        name: 'River Guild',
        contactName: 'Pat',
        contactEmail: 'pat@example.com',
        quota: 4,
        notes: null,
        logoUrl: null,
        website: null,
      }),
    ).rejects.toThrow('A community partner with this name already exists.');

    mocks.affiliateFindFirst.mockResolvedValueOnce({ id: 'org-2', notes: 'Scholarship org' });
    await expect(
      createCommunityPartner('event-1', {
        name: 'Scholarship Org',
        contactName: 'Pat',
        contactEmail: 'pat@example.com',
        quota: 4,
        notes: null,
        logoUrl: null,
        website: null,
      }),
    ).rejects.toThrow('An affiliate organization with this name already exists.');
    expect(mocks.sponsorCreate).not.toHaveBeenCalled();
  });

  it('hides a partner sponsor and keeps a claimed seat when the sponsor is removed', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: 'es-1',
      notes: partnerNotes,
      sponsorId: 'sp-1',
    });
    mocks.seatFindMany.mockResolvedValue([]);
    mocks.seatCount.mockResolvedValue(1);
    mocks.seatDeleteMany.mockResolvedValue({ count: 0 });
    mocks.eventSponsorUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sponsorCreate.mockResolvedValue({ id: 'tombstone-1' });
    mocks.inviteFindMany.mockResolvedValue([]);
    mocks.inviteUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sponsorUpdateMany.mockResolvedValue({ count: 1 });
    mocks.boothTokenUpdateMany.mockResolvedValue({ count: 1 });

    await removeEventSponsorAndRetirePartnerLink('event-1', 'es-1');

    expect(mocks.seatDeleteMany).toHaveBeenCalledWith({
      where: { eventSponsorId: 'es-1', eventId: 'event-1', status: { not: 'CLAIMED' } },
    });
    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: {
        companyName: 'Retired partner',
        contactName: 'Retired partner',
        contactEmail: 'retired-es-1@tombstone.invalid',
        clerkUserId: null,
      },
    });
    expect(mocks.eventSponsorUpdateMany).toHaveBeenCalledWith({
      where: { id: 'es-1', eventId: 'event-1' },
      data: {
        sponsorId: 'tombstone-1',
        paid: false,
        pipelineStage: 'PROSPECT',
        logoUrl: null,
        boothNumber: null,
        boothLocation: null,
      },
    });
    expect(mocks.sponsorUpdate).not.toHaveBeenCalled();
    expect(mocks.inviteUpdateMany).toHaveBeenCalledWith({
      where: { eventSponsorId: 'es-1', status: { in: ['PENDING', 'REDEEMED'] } },
      data: { status: 'REVOKED', revokedAt: expect.any(Date) },
    });
    expect(mocks.boothTokenUpdateMany).toHaveBeenCalledWith({
      where: { eventSponsorId: 'es-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.addOnDeleteMany).toHaveBeenCalledWith({
      where: { eventSponsorId: 'es-1' },
    });
    expect(mocks.eventSponsorDeleteMany).not.toHaveBeenCalled();
    expect(mocks.virtualBoothUpdateMany).toHaveBeenCalledWith({
      where: { eventSponsorId: 'es-1' },
      data: { isPublished: false },
    });
  });

  it('leaves a later replacement unbound after the copied binding owner is no longer primary', async () => {
    mocks.affiliateFindFirst.mockResolvedValue({
      id: 'org-1',
      notes: `${withRetiredCommunityPartnerMarker('River Guild')}\n[cos:retiredPartnerSponsor sponsorId=sp-replacement]`,
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', sponsorId: 'tombstone-1', notes: partnerNotes },
    ]);
    mocks.sponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'sp-replacement'
        ? { id: 'sp-replacement', contactEmail: 'new@example.com', clerkUserId: 'user-1' }
        : { id: where.id, contactEmail: 'retired-es-1@tombstone.invalid', clerkUserId: null },
    );
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.eventSponsorCount.mockResolvedValue(1);
    mocks.inviteFindMany.mockResolvedValue([
      { email: 'pat@example.com', clerkUserId: 'user-1', status: 'REDEEMED' },
    ]);
    mocks.sponsorCreate.mockResolvedValue({ id: 'sp-next' });

    await createCommunityPartner('event-1', {
      name: 'River Guild',
      contactName: 'New Pat',
      contactEmail: 'new@example.com',
      quota: 4,
      notes: null,
      logoUrl: null,
      website: null,
    });

    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactEmail: 'new@example.com',
        clerkUserId: null,
      }),
    });
  });

  it('rejects a retired partner portal write before allocating passes', async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ readOnly: false });
    mocks.getCurrentUserOrTestIdentity.mockResolvedValue({
      id: 'user-1',
      email: 'pat@example.com',
      role: 'sponsor',
    });
    mocks.sponsorForUser.mockResolvedValue({ id: 'sp-1' });
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: 'es-1',
      sponsorId: 'sp-1',
      notes: partnerNotes,
      event: { id: 'event-1', slug: 'summit' },
      sponsor: {
        id: 'sp-1',
        clerkUserId: 'user-1',
        contactEmail: 'pat@example.com',
        contacts: [],
      },
      tier: null,
    });
    mocks.affiliateOrgFindFirst.mockResolvedValue({
      notes: withRetiredCommunityPartnerMarker('River Guild'),
    });

    await expect(
      allocateCompTicketsAction('es-1', { ticketTypeId: 'tt-1', count: 1 }),
    ).resolves.toEqual({
      success: false,
      error: 'You do not have access to this sponsorship.',
    });
    expect(mocks.allocateCompTickets).not.toHaveBeenCalled();
  });
});
