/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  getEventCfpReviewerAccess: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  cfpSubmissionUpdate: vi.fn(),
  cfpScoreUpsert: vi.fn(),
  cfpScoreDeleteMany: vi.fn(),
  cfpReviewRecusalFindUnique: vi.fn(),
  cfpReviewRecusalUpsert: vi.fn(),
  cfpReviewRecusalUpdate: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
  sendEmail: vi.fn(),
  speakerCommCreate: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/cfp-reviewer-access', () => ({
  getEventCfpReviewerAccess: mocks.getEventCfpReviewerAccess,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cfpSubmission: {
      findUnique: mocks.cfpSubmissionFindUnique,
      update: mocks.cfpSubmissionUpdate,
    },
    cfpScore: {
      upsert: mocks.cfpScoreUpsert,
      deleteMany: mocks.cfpScoreDeleteMany,
    },
    cfpReviewRecusal: {
      findUnique: mocks.cfpReviewRecusalFindUnique,
      upsert: mocks.cfpReviewRecusalUpsert,
      update: mocks.cfpReviewRecusalUpdate,
    },
    speakerComm: {
      create: mocks.speakerCommCreate,
    },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  DemoModeMutationError: class DemoModeMutationError extends Error {
    constructor(message = 'Demo mode') {
      super(message);
      this.name = 'DemoModeMutationError';
    }
  },
}));
vi.mock('@/lib/person-avatar', () => ({ resolveAvatarUrl: vi.fn() }));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackCfpSubmission: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn().mockResolvedValue({ ok: true, id: 'act_test', created: true }),
}));

import {
  clearCfpRecusal,
  recuseCfpSubmission,
  scoreCfpSubmission,
  updateCfpSubmissionStatus,
  bulkUpdateCfpSubmissionStatus,
} from '../../src/app/(public)/events/[eventSlug]/cfp/actions';

describe('CFP approval guard — only organizers change status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.speakerCommCreate.mockResolvedValue({ id: 'comm_1' });
  });

  it('rejects a non-admin (reviewer) calling updateCfpSubmissionStatus', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));

    await expect(
      updateCfpSubmissionStatus('sub_1', 'ACCEPTED')
    ).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });

    expect(mocks.cfpSubmissionUpdate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a non-admin calling bulkUpdateCfpSubmissionStatus for DECLINED', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));

    await expect(
      bulkUpdateCfpSubmissionStatus(['sub_1', 'sub_2'], 'DECLINED')
    ).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });

    expect(mocks.cfpSubmissionUpdate).not.toHaveBeenCalled();
  });

  it('allows admin to set ACCEPTED', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      event: { name: 'Cosmic 2027' },
    });

    const result = await updateCfpSubmissionStatus('sub_1', 'ACCEPTED');
    expect(result.success).toBe(true);
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sub_1' },
        data: expect.objectContaining({ status: 'ACCEPTED' }),
      })
    );
  });

  it('allows admin to set DECLINED', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      event: { name: 'Cosmic 2027' },
    });

    const result = await updateCfpSubmissionStatus('sub_1', 'DECLINED');
    expect(result.success).toBe(true);
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'DECLINED' }),
      })
    );
  });
});

describe('scoreCfpSubmission — assigned reviewer can score, not approve', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cfpSubmissionFindUnique.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
    });
    mocks.cfpReviewRecusalFindUnique.mockResolvedValue(null);
    mocks.cfpScoreUpsert.mockResolvedValue({
      id: 'score_1',
      submissionId: 'sub_1',
      reviewerClerkId: 'user_rev',
      relevance: 4,
      clarity: 5,
      speakerCred: 4,
      overall: 5,
      notes: null,
    });
  });

  it('lets an assigned reviewer upsert their own score', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
    });

    const result = await scoreCfpSubmission('sub_1', {
      relevance: 4,
      clarity: 5,
      speakerCred: 4,
      overall: 5,
      notes: 'Strong proposal',
    });

    expect(result.success).toBe(true);
    expect(mocks.cfpScoreUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          submissionId_reviewerClerkId: {
            submissionId: 'sub_1',
            reviewerClerkId: 'user_rev',
          },
        },
      })
    );
    // Scoring must never touch status.
    expect(mocks.cfpSubmissionUpdate).not.toHaveBeenCalled();
  });

  it('rejects scoring when access is null', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue(null);

    await expect(
      scoreCfpSubmission('sub_1', {
        relevance: 3,
        clarity: 3,
        speakerCred: 3,
        overall: 3,
      })
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });

    expect(mocks.cfpScoreUpsert).not.toHaveBeenCalled();
  });

  it('lets an admin score without a CfpReviewer row', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'admin',
      clerkUserId: 'user_admin',
    });

    const result = await scoreCfpSubmission('sub_1', {
      relevance: 5,
      clarity: 5,
      speakerCred: 5,
      overall: 5,
    });

    expect(result.success).toBe(true);
    expect(mocks.cfpScoreUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          submissionId_reviewerClerkId: {
            submissionId: 'sub_1',
            reviewerClerkId: 'user_admin',
          },
        },
      })
    );
  });

  it('rejects score write when reviewer has an active COI recusal', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
    });
    mocks.cfpReviewRecusalFindUnique.mockResolvedValue({
      clearedAt: null,
    });

    await expect(
      scoreCfpSubmission('sub_1', {
        relevance: 4,
        clarity: 4,
        speakerCred: 4,
        overall: 4,
      })
    ).resolves.toEqual({
      success: false,
      error:
        'You have recused yourself from this submission due to a conflict of interest',
    });

    expect(mocks.cfpScoreUpsert).not.toHaveBeenCalled();
  });

  it('allows score write after recusal was cleared', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
    });
    mocks.cfpReviewRecusalFindUnique.mockResolvedValue({
      clearedAt: new Date('2026-07-01T00:00:00.000Z'),
    });

    const result = await scoreCfpSubmission('sub_1', {
      relevance: 3,
      clarity: 3,
      speakerCred: 3,
      overall: 3,
    });

    expect(result.success).toBe(true);
    expect(mocks.cfpScoreUpsert).toHaveBeenCalled();
  });
});

describe('COI recusal actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.cfpSubmissionFindUnique.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      event: { slug: 'cosmic-2027' },
    });
    mocks.cfpReviewRecusalUpsert.mockResolvedValue({
      id: 'rec_1',
      submissionId: 'sub_1',
      reviewerClerkId: 'user_rev',
      reason: 'Co-author',
      clearedAt: null,
    });
    mocks.cfpScoreDeleteMany.mockResolvedValue({ count: 1 });
  });

  it('lets an assigned reviewer self-recuse and deletes their score', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
    });

    const result = await recuseCfpSubmission('sub_1', 'Co-author');
    expect(result.success).toBe(true);
    expect(mocks.cfpReviewRecusalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          submissionId_reviewerClerkId: {
            submissionId: 'sub_1',
            reviewerClerkId: 'user_rev',
          },
        },
        create: expect.objectContaining({
          submissionId: 'sub_1',
          reviewerClerkId: 'user_rev',
          reason: 'Co-author',
        }),
      })
    );
    expect(mocks.cfpScoreDeleteMany).toHaveBeenCalledWith({
      where: { submissionId: 'sub_1', reviewerClerkId: 'user_rev' },
    });
  });

  it('rejects recusal when not assigned', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue(null);
    await expect(recuseCfpSubmission('sub_1')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(mocks.cfpReviewRecusalUpsert).not.toHaveBeenCalled();
  });

  it('lets organizer clear an active recusal', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpReviewRecusalFindUnique.mockResolvedValue({
      id: 'rec_1',
      clearedAt: null,
    });
    mocks.cfpReviewRecusalUpdate.mockResolvedValue({
      id: 'rec_1',
      clearedAt: new Date(),
      clearedByClerkId: 'admin_1',
    });

    const result = await clearCfpRecusal('sub_1', 'user_rev', 'Mistake');
    expect(result.success).toBe(true);
    expect(mocks.cfpReviewRecusalUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rec_1' },
        data: expect.objectContaining({
          clearedByClerkId: 'admin_1',
          clearNote: 'Mistake',
        }),
      })
    );
  });

  it('rejects clearCfpRecusal for non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(clearCfpRecusal('sub_1', 'user_rev')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });
});
