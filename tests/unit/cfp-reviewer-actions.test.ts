/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  getCurrentUser: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  revalidatePath: vi.fn(),
  isResendConfigured: vi.fn(),
  sendEmail: vi.fn(),
  upsertEventMemberReviewer: vi.fn(),
  softRemoveEventMemberReviewer: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  DemoModeMutationError: class DemoModeMutationError extends Error {
    constructor() {
      super('Demo mode');
      this.name = 'DemoModeMutationError';
    }
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    cfpReviewer: {
      upsert: mocks.upsert,
      update: mocks.update,
      findFirst: mocks.findFirst,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('@/lib/event-member', () => ({
  upsertEventMemberReviewer: mocks.upsertEventMemberReviewer,
  softRemoveEventMemberReviewer: mocks.softRemoveEventMemberReviewer,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => mocks.isResendConfigured(),
  sendEmail: (...args: unknown[]) => mocks.sendEmail(...args),
}));

process.env.CFP_REVIEWER_INVITE_SECRET = 'unit-test-secret-for-hmac';

import {
  addCfpReviewer,
  removeCfpReviewer,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/reviewer-actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.getCurrentUser.mockResolvedValue({
    id: 'admin_1',
    firstName: 'Mark',
    lastName: 'Hinkle',
  });
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'cosmic-2027',
    name: 'Cosmic 2027',
  });
  mocks.upsert.mockResolvedValue({ id: 'cr_1', name: null });
  mocks.update.mockResolvedValue({ id: 'cr_1' });
  mocks.findFirst.mockResolvedValue({
    id: 'cr_1',
    email: 'rev@example.com',
  });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.isResendConfigured.mockReturnValue(true);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.upsertEventMemberReviewer.mockResolvedValue({ id: 'em_1' });
  mocks.softRemoveEventMemberReviewer.mockResolvedValue(undefined);
});

describe('addCfpReviewer', () => {
  it('requires admin, upserts, mints token fields, and sends email', async () => {
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_1',
      '  Rev@Example.com ',
      'Ada Reviewer'
    );

    expect(result.success).toBe(true);
    expect(result.id).toBe('cr_1');
    expect(result.emailSent).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId_email: {
            eventId: 'event_1',
            email: 'rev@example.com',
          },
        },
        create: expect.objectContaining({
          eventId: 'event_1',
          email: 'rev@example.com',
          name: 'Ada Reviewer',
          status: 'INVITED',
          invitedByClerkId: 'admin_1',
        }),
        update: expect.objectContaining({
          status: 'INVITED',
          inviteTokenUsedAt: null,
        }),
      })
    );
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'cr_1' },
      data: expect.objectContaining({
        inviteTokenJti: expect.any(String),
        inviteTokenExpiresAt: expect.any(Date),
        inviteTokenUsedAt: null,
        inviteSentAt: expect.any(Date),
      }),
    });
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'rev@example.com',
        subject: expect.stringContaining('Cosmic 2027'),
        html: expect.stringContaining('/reviewer-invite/'),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/cosmic-2027/cfp'
    );
  });

  it('still succeeds when Resend is not configured (emailSkipped)', async () => {
    mocks.isResendConfigured.mockReturnValue(false);
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_1',
      'rev@example.com'
    );
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        emailSkipped: true,
        emailSent: false,
      })
    );
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_1',
      'rev@example.com'
    );
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects eventId that does not match slug', async () => {
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_other',
      'rev@example.com'
    );
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_other',
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const result = await addCfpReviewer('cosmic-2027', 'event_1', 'not-an-email');
    expect(result.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe('removeCfpReviewer', () => {
  it('soft-removes and invalidates invite token', async () => {
    const result = await removeCfpReviewer(
      'cosmic-2027',
      'event_1',
      'cr_1'
    );
    expect(result).toEqual({ success: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { id: 'cr_1', eventId: 'event_1' },
      select: { id: true, email: true },
    });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'cr_1', eventId: 'event_1' },
      data: {
        status: 'REMOVED',
        inviteTokenJti: null,
        inviteTokenExpiresAt: null,
        inviteTokenUsedAt: expect.any(Date),
      },
    });
    expect(mocks.softRemoveEventMemberReviewer).toHaveBeenCalledWith({
      eventId: 'event_1',
      email: 'rev@example.com',
    });
  });

  it('rejects non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await removeCfpReviewer(
      'cosmic-2027',
      'event_1',
      'cr_1'
    );
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
