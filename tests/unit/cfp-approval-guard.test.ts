/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  requireAuth: vi.fn(),
  getEventCfpReviewerAccess: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  cfpSubmissionUpdate: vi.fn(),
  cfpScoreUpsert: vi.fn(),
  cfpScoreDeleteMany: vi.fn(),
  cfpReviewRecusalFindUnique: vi.fn(),
  cfpReviewRecusalUpsert: vi.fn(),
  cfpReviewRecusalUpdate: vi.fn(),
  cfpSubmissionNoteCreate: vi.fn(),
  cfpCommunicationSettingsUpsert: vi.fn(),
  eventFindUnique: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
  sendEmail: vi.fn(),
  speakerCommCreate: vi.fn(),
  notifyCfpStatusChange: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
  requireAuth: mocks.requireAuth,
}));

vi.mock('@/lib/cfp-reviewer-access', () => ({
  getEventCfpReviewerAccess: mocks.getEventCfpReviewerAccess,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    async $transaction(fn: (tx: unknown) => Promise<unknown>) { return fn(this); },
    $queryRaw: async () => [],
    domainEvent: { createMany: async () => ({ count: 1 }) },
    cfpSubmission: {
      findUnique: mocks.cfpSubmissionFindUnique,
      findFirst: mocks.cfpSubmissionFindUnique,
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
    cfpSubmissionNote: { create: mocks.cfpSubmissionNoteCreate },
    cfpCommunicationSettings: {
      upsert: mocks.cfpCommunicationSettingsUpsert,
    },
    event: { findUnique: mocks.eventFindUnique },
    speakerComm: {
      create: mocks.speakerCommCreate,
    },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/cfp-comms', async original => ({
  ...await original<typeof import('@/lib/cfp-comms')>(),
  notifyCfpReceived: vi.fn(),
  notifyCfpStatusChange: mocks.notifyCfpStatusChange,
}));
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
  addCfpSubmissionNote,
  clearCfpRecusal,
  recuseCfpSubmission,
  scoreCfpSubmission,
  updateCfpSubmissionStatus,
  bulkUpdateCfpSubmissionStatus,
  saveCfpCommunicationSettings,
} from '../../src/app/(public)/events/[eventSlug]/cfp/actions';
import { DEFAULT_CFP_COMMUNICATION_SETTINGS } from '@/lib/cfp-templates';

describe('CFP approval guard — only organizers change status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.speakerCommCreate.mockResolvedValue({ id: 'comm_1' });
    mocks.notifyCfpStatusChange.mockResolvedValue({
      emailed: true,
      commType: 'CFP_ACCEPTED',
    });
    mocks.cfpSubmissionFindUnique.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'SUBMITTED',
      event: { name: 'Cosmic 2027', slug: 'cosmic-2027' },
    });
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
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'ACCEPTED',
      updatedAt: new Date(),
    });

    const result = await updateCfpSubmissionStatus('sub_1', 'ACCEPTED');
    expect(result.success).toBe(true);
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sub_1', eventId: 'event_1' },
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
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'DECLINED',
      updatedAt: new Date(),
    });

    const result = await updateCfpSubmissionStatus('sub_1', 'DECLINED');
    expect(result.success).toBe(true);
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'DECLINED' }),
      })
    );
  });

  it('keeps the committed status successful when email delivery fails', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'ACCEPTED',
      updatedAt: new Date(),
    });
    mocks.notifyCfpStatusChange.mockResolvedValue({
      emailed: false,
      commType: 'CFP_ACCEPTED',
      error: 'Email provider unavailable',
    });

    const result = await updateCfpSubmissionStatus('sub_1', 'ACCEPTED');

    expect(result).toMatchObject({
      success: true,
      emailSent: false,
      emailApplicable: true,
      emailError: 'Email provider unavailable',
    });
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledOnce();
  });

  it('reports bulk email failures separately from successful status commits', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'DECLINED',
      updatedAt: new Date(),
    });
    mocks.notifyCfpStatusChange.mockResolvedValue({
      emailed: false,
      commType: 'CFP_DECLINED',
      error: 'Email provider unavailable',
    });

    await expect(
      bulkUpdateCfpSubmissionStatus(['sub_1', 'sub_2'], 'DECLINED')
    ).resolves.toMatchObject({
      success: true,
      updatedCount: 2,
      emailFailedCount: 2,
    });
    expect(mocks.cfpSubmissionUpdate).toHaveBeenCalledTimes(2);
  });

  it('counts bulk preparation failures even before a communication type is returned', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_1',
      email: 'speaker@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      talkTitle: 'Analytical Engine',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'DECLINED',
      updatedAt: new Date(),
    });
    mocks.notifyCfpStatusChange.mockResolvedValue({
      emailed: false,
      error: 'Email preparation failed',
    });

    await expect(
      bulkUpdateCfpSubmissionStatus(['sub_1', 'sub_2'], 'DECLINED')
    ).resolves.toMatchObject({
      success: true,
      updatedCount: 2,
      emailFailedCount: 2,
    });
  });
});

describe('CFP organizer notes and event-scoped communication settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.getCurrentUser.mockResolvedValue({
      id: 'admin_1',
      email: 'admin@example.com',
      firstName: 'Grace',
      lastName: 'Hopper',
    });
  });

  it('appends an author-attributed note at the current stage', async () => {
    mocks.cfpSubmissionFindUnique.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_a',
      status: 'UNDER_REVIEW',
      event: { slug: 'cosmic-2027' },
    });
    mocks.cfpSubmissionNoteCreate.mockResolvedValue({
      id: 'note_1',
      authorClerkId: 'admin_1',
      authorName: 'Grace Hopper',
      stage: 'UNDER_REVIEW',
      body: 'Strong fit for the applied AI track.',
      createdAt: new Date('2026-08-30T12:00:00.000Z'),
    });

    const result = await addCfpSubmissionNote(
      'sub_1',
      '  Strong fit for the applied AI track.  '
    );

    expect(result).toEqual({
      success: true,
      data: {
        id: 'note_1',
        authorClerkId: 'admin_1',
        authorName: 'Grace Hopper',
        stage: 'UNDER_REVIEW',
        body: 'Strong fit for the applied AI track.',
        createdAt: '2026-08-30T12:00:00.000Z',
      },
    });
    expect(mocks.cfpSubmissionNoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          submissionId: 'sub_1',
          authorClerkId: 'admin_1',
          authorName: 'Grace Hopper',
          stage: 'UNDER_REVIEW',
          body: 'Strong fit for the applied AI track.',
        },
      })
    );
  });

  it('rejects organizer note writes for a non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));

    await expect(addCfpSubmissionNote('sub_1', 'A note')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(mocks.cfpSubmissionNoteCreate).not.toHaveBeenCalled();
  });

  it('upserts validated communication settings only under the target event id', async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: 'event_a', slug: 'cosmic-2027' });
    mocks.cfpCommunicationSettingsUpsert.mockResolvedValue(
      DEFAULT_CFP_COMMUNICATION_SETTINGS
    );

    const result = await saveCfpCommunicationSettings(
      'event_a',
      DEFAULT_CFP_COMMUNICATION_SETTINGS
    );

    expect(result.success).toBe(true);
    expect(mocks.cfpCommunicationSettingsUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'event_a' },
        create: expect.objectContaining({
          eventId: 'event_a',
          updatedByClerkId: 'admin_1',
        }),
        update: expect.objectContaining({ updatedByClerkId: 'admin_1' }),
      })
    );
  });

  it('rejects templates missing required received status details before writing', async () => {
    const result = await saveCfpCommunicationSettings('event_a', {
      ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
      receivedBody: DEFAULT_CFP_COMMUNICATION_SETTINGS.receivedBody.replace(
        '{{decisionDate}}',
        'later'
      ),
    });

    expect(result).toEqual({
      success: false,
      error: 'received body must include {{decisionDate}}',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpCommunicationSettingsUpsert).not.toHaveBeenCalled();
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
    mocks.requireAuth.mockResolvedValue('user_rev');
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
    }, 'event_1');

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
      }, 'event_1')
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });

    expect(mocks.cfpScoreUpsert).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionFindUnique).not.toHaveBeenCalled();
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
    }, 'event_1');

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
      }, 'event_1')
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
    }, 'event_1');

    expect(result.success).toBe(true);
    expect(mocks.cfpScoreUpsert).toHaveBeenCalled();
  });

  it('does not read the submission when the reviewer gate denies, including a magic-link miss', async () => {
    mocks.requireAuth.mockRejectedValue(new Error('NEXT_REDIRECT'));
    mocks.getEventCfpReviewerAccess.mockResolvedValue(null);

    await expect(
      scoreCfpSubmission('sub_1', {
        relevance: 3,
        clarity: 3,
        speakerCred: 3,
        overall: 3,
      }, 'event_1')
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });

    expect(mocks.cfpSubmissionFindUnique).not.toHaveBeenCalled();
    expect(mocks.getEventCfpReviewerAccess).toHaveBeenCalledWith('event_1');
  });

  it('reads the submission only after reviewer access, and only for that event', async () => {
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
    });
    mocks.cfpSubmissionFindUnique.mockResolvedValue({
      id: 'sub_1',
      eventId: 'event_other',
    });

    await expect(
      scoreCfpSubmission('sub_1', {
        relevance: 4,
        clarity: 4,
        speakerCred: 4,
        overall: 4,
      }, 'event_1')
    ).resolves.toEqual({ success: false, error: 'Submission not found' });

    expect(mocks.cfpScoreUpsert).not.toHaveBeenCalled();
    expect(mocks.getEventCfpReviewerAccess.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.cfpSubmissionFindUnique.mock.invocationCallOrder[0]
    );
  });

  it('lets a magic-link reviewer score after requireAuth redirects', async () => {
    mocks.requireAuth.mockRejectedValue(new Error('NEXT_REDIRECT'));
    mocks.getEventCfpReviewerAccess.mockResolvedValue({
      role: 'reviewer',
      clerkUserId: 'ext_rev',
      reviewerId: 'cr_magic',
      via: 'magic',
    });

    const result = await scoreCfpSubmission('sub_1', {
      relevance: 4,
      clarity: 4,
      speakerCred: 4,
      overall: 4,
    }, 'event_1');

    expect(result.success).toBe(true);
    expect(mocks.cfpSubmissionFindUnique.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.getEventCfpReviewerAccess.mock.invocationCallOrder[0]
    );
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

    const result = await recuseCfpSubmission('sub_1', 'Co-author', 'event_1');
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
    await expect(recuseCfpSubmission('sub_1', undefined, 'event_1')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(mocks.cfpReviewRecusalUpsert).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionFindUnique).not.toHaveBeenCalled();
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
