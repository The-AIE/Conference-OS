/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  createCommunityPartner: vi.fn(),
  updateCommunityPartner: vi.fn(),
  deleteCommunityPartner: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

vi.mock('@/lib/community-partners', () => ({
  createCommunityPartner: mocks.createCommunityPartner,
  updateCommunityPartner: mocks.updateCommunityPartner,
  deleteCommunityPartner: mocks.deleteCommunityPartner,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  createCommunityPartnerAction,
  updateCommunityPartnerAction,
  deleteCommunityPartnerAction,
} from '../../src/app/(admin)/organizer/events/[slug]/community-partners/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'acme-2027',
  });
  mocks.createCommunityPartner.mockResolvedValue({ id: 'aff_1' });
  mocks.updateCommunityPartner.mockResolvedValue(undefined);
  mocks.deleteCommunityPartner.mockResolvedValue(undefined);
});

describe('community partner actions (event-scoped + requireAdmin)', () => {
  it('creates a partner scoped to the slug event id and requires admin', async () => {
    const result = await createCommunityPartnerAction('acme-2027', 'event_1', {
      name: 'Durham AI Meetup',
      logoUrl: 'https://cdn.example.com/logo.png',
      quota: 5,
    });

    expect(result).toEqual({ success: true, id: 'aff_1' });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.createCommunityPartner).toHaveBeenCalledWith(
      'event_1',
      expect.objectContaining({
        name: 'Durham AI Meetup',
        logoUrl: 'https://cdn.example.com/logo.png',
        quota: 5,
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/acme-2027/community-partners'
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/acme-2027/sponsors');
  });

  it('rejects create when eventId does not match slug', async () => {
    const result = await createCommunityPartnerAction('acme-2027', 'event_other', {
      name: 'Durham AI Meetup',
      quota: 5,
    });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.createCommunityPartner).not.toHaveBeenCalled();
  });

  it('rejects create when requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await createCommunityPartnerAction('acme-2027', 'event_1', {
      name: 'Durham AI Meetup',
      quota: 5,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/);
    expect(mocks.createCommunityPartner).not.toHaveBeenCalled();
  });

  it('updates a partner after requireAdmin for the slug event', async () => {
    const result = await updateCommunityPartnerAction('acme-2027', 'aff_1', {
      name: 'Durham AI Meetup',
      quota: 8,
      logoUrl: null,
    });
    expect(result).toEqual({ success: true, id: 'aff_1' });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.updateCommunityPartner).toHaveBeenCalledWith(
      'event_1',
      'aff_1',
      expect.objectContaining({ name: 'Durham AI Meetup', quota: 8 })
    );
  });

  it('surfaces update errors from the service (cross-event / missing)', async () => {
    mocks.updateCommunityPartner.mockRejectedValueOnce(
      new Error('Community partner not found for this event')
    );
    const result = await updateCommunityPartnerAction('acme-2027', 'aff_x', {
      name: 'Nope',
      quota: 1,
    });
    expect(result).toEqual({
      success: false,
      error: 'Community partner not found for this event',
    });
  });

  it('deletes a partner after requireAdmin', async () => {
    const result = await deleteCommunityPartnerAction('acme-2027', 'aff_1');
    expect(result).toEqual({ success: true });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.deleteCommunityPartner).toHaveBeenCalledWith('event_1', 'aff_1');
  });

  it('rejects empty name before write', async () => {
    const result = await createCommunityPartnerAction('acme-2027', 'event_1', {
      name: '   ',
      quota: 5,
    });
    expect(result.success).toBe(false);
    expect(mocks.createCommunityPartner).not.toHaveBeenCalled();
  });
});

describe('quota used/remaining from scholarship approvals', () => {
  it('documents that used is APPROVED scholarship count on the affiliate org', async () => {
    // Integration of count is in listCommunityPartners; pure math covered in
    // community-partners-core.test.ts. This action surface must not invent a
    // cached remaining field — remaining is derived at list time.
    const { computePartnerQuotaUsage } = await import(
      '../../src/lib/community-partners-core'
    );
    const fromApps = computePartnerQuotaUsage(10, 4);
    expect(fromApps).toEqual({ quota: 10, used: 4, remaining: 6 });
  });
});
