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

  it('allows an admin to approve a SUBMITTED application', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(submittedApp());

    const result = await updateMediaRegistrationStatus(
      'media_1',
      'APPROVED',
      'Looks solid'
    );

    expect(result).toEqual({ success: true, emailSent: true });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    // Atomic compare-and-set: `where` re-asserts SUBMITTED at write time
    // instead of trusting the earlier `findUnique` read (#791 round 2
    // BLOCKER finding).
    expect(mocks.mediaUpdateMany).toHaveBeenCalledWith({
      where: { id: 'media_1', status: 'SUBMITTED' },
      data: {
        status: 'APPROVED',
        reviewedBy: 'admin_clerk_1',
        reviewNotes: 'Looks solid',
      },
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media.application.approved',
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        fields: expect.not.objectContaining({ email: expect.anything() }),
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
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

    const result = await updateMediaRegistrationStatus('media_1', 'APPROVED');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already approved/i);
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('logs (but does not fail) a decision whose notification email fails to send', async () => {
    // #791 round 2 HIGH finding: sendEmail() returns {success:false} rather
    // than throwing on delivery failure, and the caller must not silently
    // ignore it — the DB transition stays terminal, but the caller learns
    // the applicant was never notified.
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(submittedApp());
    mocks.sendEmail.mockResolvedValue({
      success: false,
      error: 'Email delivery failed',
      code: 'ERR_EMAIL_002',
    });

    const result = await updateMediaRegistrationStatus('media_1', 'APPROVED');

    expect(result).toEqual({ success: true, emailSent: false });
    expect(mocks.mediaUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('two near-simultaneous decisions on the same SUBMITTED application: only one wins, only one email/activity fires (#791 round 2 BLOCKER)', async () => {
    // Both callers' optimistic read sees SUBMITTED — this is exactly the
    // race window the old read-then-write code was vulnerable in. The real
    // gate is the atomic `updateMany`: mock it so only the FIRST call's
    // where-guard actually matches a row (count: 1), simulating the
    // database serializing two concurrent UPDATEs and only one of them
    // finding the row still SUBMITTED.
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique.mockResolvedValue(submittedApp());
    mocks.mediaUpdateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const [approve, deny] = await Promise.all([
      updateMediaRegistrationStatus('media_1', 'APPROVED'),
      updateMediaRegistrationStatus('media_1', 'DENIED'),
    ]);

    const results = [approve, deny];
    const winners = results.filter((r) => r.success);
    const losers = results.filter((r) => !r.success);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.error).toMatch(/already been decided/i);

    // Only the winning transition's side effects fired — a losing call must
    // never send a contradictory email or record a phantom activity entry.
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
  });

  it('bulk decision reports how many notification emails failed, not just an unqualified success (round-3 review finding)', async () => {
    // The single-row path already reports `emailSent` honestly; the bulk
    // path discarded that per-item signal and reported success/updatedCount
    // only, so an organizer approving 2 applications where both DB writes
    // succeeded but both emails failed still saw a plain "2 applications
    // approved" banner with no hint anyone was left unnotified.
    mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
    mocks.mediaFindUnique
      .mockResolvedValueOnce(submittedApp({ id: 'media_1' }))
      .mockResolvedValueOnce(submittedApp({ id: 'media_2' }));
    mocks.sendEmail
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: 'Email delivery failed' });

    const result = await bulkUpdateMediaRegistrationStatus(
      ['media_1', 'media_2'],
      'APPROVED'
    );

    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(2);
    expect(result.emailFailedCount).toBe(1);
  });
});
