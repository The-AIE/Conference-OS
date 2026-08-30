/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  mediaFindUnique: vi.fn(),
  mediaUpdateMany: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    mediaRegistration: {
      findUnique: mocks.mediaFindUnique,
      updateMany: mocks.mediaUpdateMany,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  assertNotDemoEventBySlug: vi.fn(),
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));

import { revokeMediaRegistrationAccess } from '@/app/(public)/events/[eventSlug]/media/actions';
import { evaluateMediaResourcesAccess } from '@/lib/media-resources';

const TOKEN = 'clxxxxxxxxxxxxxxxxxxxxxx';

function approvedApp() {
  return {
    id: 'media_1',
    eventId: 'event_1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@outlet.example',
    outlet: 'Analytical Engine Weekly',
    status: 'APPROVED',
    accessToken: TOKEN,
    revokedAt: null,
    event: { id: 'event_1', name: 'Test Conf', slug: 'test-conf' },
  };
}

describe('revokeMediaRegistrationAccess (#793)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordActivity.mockResolvedValue({
      ok: true,
      id: 'act_1',
      created: true,
    });
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.mediaUpdateMany.mockResolvedValue({ count: 1 });
  });

  it('rejects a non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));
    await expect(revokeMediaRegistrationAccess('media_1')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('flips revokedAt on an approved token', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(approvedApp());

    const result = await revokeMediaRegistrationAccess('media_1');
    expect(result).toEqual({ success: true });
    expect(mocks.mediaUpdateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'APPROVED', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ACTIVITY_EVENT_NAMES.mediaAccessRevoked,
        fields: expect.objectContaining({
          outlet: 'Analytical Engine Weekly',
          revoked: true,
        }),
      })
    );
  });

  it('refuses a SUBMITTED application', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue({
      ...approvedApp(),
      status: 'SUBMITTED',
    });
    const result = await revokeMediaRegistrationAccess('media_1');
    expect(result.success).toBe(false);
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('makes the public page evaluate as revoked after the flip', () => {
    const after = evaluateMediaResourcesAccess({
      accessToken: TOKEN,
      eventSlug: 'test-conf',
      registration: {
        id: 'media_1',
        status: 'APPROVED',
        accessToken: TOKEN,
        revokedAt: new Date('2026-08-30T12:00:00Z'),
        outlet: 'Analytical Engine Weekly',
        firstName: 'Ada',
        lastName: 'Lovelace',
        eventId: 'event_1',
        event: { id: 'event_1', slug: 'test-conf', name: 'Test Conf' },
      },
    });
    expect(after).toEqual({ ok: false, reason: 'revoked' });
  });
});
