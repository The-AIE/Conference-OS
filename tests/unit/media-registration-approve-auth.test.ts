/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #791 — approve/deny actions are organizer/admin only (requireAdmin).
 * Pattern from cfp-approval-guard.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  mediaFindUnique: vi.fn(),
  mediaUpdateMany: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  sendEmail: vi.fn(),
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

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({ get: () => '127.0.0.1' }),
}));

import {
  bulkUpdateMediaRegistrationStatus,
  updateMediaRegistrationStatus,
} from '@/app/(public)/events/[eventSlug]/media/actions';

function submittedApp(overrides: Record<string, unknown> = {}) {
  return {
    id: 'media_1',
    eventId: 'event_1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@outlet.example',
    outlet: 'Analytical Engine Weekly',
    roleTitle: 'Editor',
    portfolioUrl: null,
    coverageIntent: 'Covering the history of computing track.',
    datesAttending: 'All days',
    status: 'SUBMITTED',
    reviewedBy: null,
    reviewNotes: null,
    event: { id: 'event_1', name: 'Test Conf', slug: 'test-conf' },
    ...overrides,
  };
}

describe('Media registration approve/deny authorization (#791)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.recordActivity.mockResolvedValue({
      ok: true,
      id: 'act_1',
      created: true,
    });
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    // Default: this request is the sole/winning writer (#791 round 2
    // BLOCKER fix — the atomic `updateMany` claim below is what makes the
    // transition safe under concurrency; see the dedicated race test).
    mocks.mediaUpdateMany.mockResolvedValue({ count: 1 });
  });

  it('rejects a non-admin calling updateMediaRegistrationStatus', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));

    await expect(
      updateMediaRegistrationStatus('media_1', 'APPROVED')
    ).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });

    expect(mocks.mediaFindUnique).not.toHaveBeenCalled();
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a non-admin calling bulkUpdateMediaRegistrationStatus', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));

    await expect(
      bulkUpdateMediaRegistrationStatus(['media_1', 'media_2'], 'DENIED')
    ).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });

    expect(mocks.mediaFindUnique).not.toHaveBeenCalled();
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses to approve without a ticket type (#792)', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      'Looks solid'
    );

    expect(result).toEqual({
      success: false,
      error: 'Pick a ticket type to approve this media application against',
    });
    expect(mocks.mediaFindUnique).not.toHaveBeenCalled();
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('allows an admin to deny a SUBMITTED application', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_2');
    mocks.mediaFindUnique.mockResolvedValue(submittedApp());

    const result = await updateMediaRegistrationStatus('media_1', 'DENIED');

    expect(result).toEqual({ success: true, emailSent: true });
    expect(mocks.mediaUpdateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'SUBMITTED' },
      data: {
        status: 'DENIED',
        reviewedBy: 'admin_clerk_2',
        reviewNotes: null,
      },
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media.application.denied',
      })
    );
  });

  it('refuses to re-approve an already APPROVED application', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(
      submittedApp({ status: 'APPROVED' })
    );

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      null,
      'ticket_media'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already approved/i);
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('two near-simultaneous denies on the same SUBMITTED application: only one wins (#791 round 2 BLOCKER)', async () => {
    // Deny still uses atomic updateMany on SUBMITTED. Mock it so only the
    // first call's where-guard matches a row.
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(submittedApp());
    mocks.mediaUpdateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const [first, second] = await Promise.all([
      updateMediaRegistrationStatus('media_1', 'DENIED'),
      updateMediaRegistrationStatus('media_1', 'DENIED'),
    ]);

    const results = [first, second];
    const winners = results.filter((r) => r.success);
    const losers = results.filter((r) => !r.success);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.error).toMatch(/already been decided/i);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
  });

  it('bulk deny reports how many notification emails failed, not just an unqualified success (round-3 review finding)', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique
      .mockResolvedValueOnce(submittedApp({ id: 'media_1' }))
      .mockResolvedValueOnce(submittedApp({ id: 'media_2' }));
    mocks.sendEmail
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: 'Email delivery failed' });

    const result = await bulkUpdateMediaRegistrationStatus(
      ['media_1', 'media_2'],
      'DENIED'
    );

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(2);
    expect(result.emailFailedCount).toBe(1);
  });

  it('bulk approve without a ticket type fails closed (#792)', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    const result = await bulkUpdateMediaRegistrationStatus(
      ['media_1', 'media_2'],
      'APPROVED'
    );
    expect(result).toEqual({
      success: false,
      error: 'Pick a ticket type to approve these media applications against',
    });
    expect(mocks.mediaFindUnique).not.toHaveBeenCalled();
  });
});
