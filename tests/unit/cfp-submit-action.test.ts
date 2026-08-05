/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cfpSubmissionSchema, createCfpRequestId } from '@/lib/cfp-validation';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  requireRole: vi.fn(),
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  cfpSubmissionCreate: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  speakerCommCreate: vi.fn(),
  speakerCommFindUnique: vi.fn(),
  speakerCommUpdateMany: vi.fn(),
  sendEmail: vi.fn(),
  notifySlackCfpSubmission: vi.fn(),
  resolveAvatarUrl: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
  requireRole: mocks.requireRole,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    cfpSubmission: {
      create: mocks.cfpSubmissionCreate,
      findUnique: mocks.cfpSubmissionFindUnique,
    },
    speakerComm: {
      create: mocks.speakerCommCreate,
      findUnique: mocks.speakerCommFindUnique,
      updateMany: mocks.speakerCommUpdateMany,
    },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/person-avatar', () => ({ resolveAvatarUrl: mocks.resolveAvatarUrl }));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackCfpSubmission: mocks.notifySlackCfpSubmission,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

import { submitCfpProposal } from '../../src/app/(public)/events/[eventSlug]/cfp/actions';

const validProposal = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  bio: 'B'.repeat(50),
  talkTitle: 'Computing beyond arithmetic',
  talkAbstract: 'A'.repeat(100),
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  trackPreference: 'track-ai',
  travelNeeds: false,
  recordingRelease: true,
};
const REQUEST_NONCE = '9b3f3d92-e4ca-4f03-8a9a-2f8b7f489f22';
let requestId: string;

function storedSubmission(overrides: Record<string, unknown> = {}) {
  return {
    id: requestId,
    eventId: 'event-1',
    firstName: validProposal.firstName,
    lastName: validProposal.lastName,
    email: validProposal.email,
    talkTitle: validProposal.talkTitle,
    talkFormat: validProposal.talkFormat,
    talkLevel: validProposal.talkLevel,
    ...overrides,
  };
}

describe('submitCfpProposal input boundary', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(validProposal),
      REQUEST_NONCE
    );
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });
    mocks.cfpSubmissionCreate.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'submission-1', ...data })
    );
    mocks.cfpSubmissionFindUnique.mockResolvedValue(null);
    mocks.speakerCommCreate.mockResolvedValue({ id: 'comm-1', status: 'PENDING' });
    mocks.speakerCommFindUnique.mockResolvedValue(null);
    mocks.speakerCommUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.notifySlackCfpSubmission.mockResolvedValue(undefined);
    mocks.resolveAvatarUrl.mockReturnValue(null);
  });

  it('rejects a bot-classified request before any database or provider call (#960)', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({ success: false, error: 'blocked' });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown key', { ...validProposal, eventId: 'event-other' }],
    ['unsafe URL', { ...validProposal, websiteUrl: 'javascript:alert(1)' }],
    ['invalid enum', { ...validProposal, talkFormat: 'WEBINAR' }],
  ])('rejects %s before any database or provider call', async (_name, proposal) => {
    await expect(submitCfpProposal('event-1', requestId, proposal)).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('rejects an unsafe identity-provider avatar before persisting it', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user-1',
      imageUrl: 'javascript:alert(1)',
    });
    mocks.resolveAvatarUrl.mockReturnValue('javascript:alert(1)');

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: false,
      error: 'An error occurred while submitting your proposal. Please try again.',
    });

    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects an invalid event identifier before any database or provider call', async () => {
    await expect(submitCfpProposal('', requestId, validProposal)).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('rejects an invalid request identifier before any database or provider call', async () => {
    await expect(
      submitCfpProposal('event-1', 'predictable-id', validProposal)
    ).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a track from another event before writes or provider calls', async () => {
    const proposal = { ...validProposal, trackPreference: 'track-foreign' };
    const foreignRequestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );
    await expect(
      submitCfpProposal('event-1', foreignRequestId, proposal)
    ).resolves.toEqual({ success: false, error: 'Choose a track from this event' });

    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'event-1' } })
    );
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it.each([
    ['missing event', null, 'Event not found'],
    [
      'closed CFP',
      {
        id: 'event-1',
        name: 'Cosmic 2027',
        cfpOpen: false,
        cfpCloseDate: null,
        tracks: [],
      },
      'CFP is not currently open for this event',
    ],
    [
      'past deadline',
      {
        id: 'event-1',
        name: 'Cosmic 2027',
        cfpOpen: true,
        cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'),
        tracks: [],
      },
      'CFP submission deadline has passed',
    ],
  ])('rejects a %s before identity, writes, or notifications', async (_name, event, error) => {
    mocks.eventFindUnique.mockResolvedValue(event);

    await expect(submitCfpProposal('event-1', requestId, validProposal)).resolves.toEqual({
      success: false,
      error,
    });

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('stores canonical values and escapes hostile confirmation HTML', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: '<Cosmic & Co>',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });
    const proposal = {
      ...validProposal,
      firstName: ' <Ada & "Grace"> ',
      talkTitle: 'A <script>alert("x")</script> talk',
      websiteUrl: ' https://example.com ',
    };
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(proposal),
      REQUEST_NONCE
    );

    const result = await submitCfpProposal(' event-1 ', requestId, proposal);

    expect(result).toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.cfpSubmissionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-1',
        id: requestId,
        firstName: '<Ada & "Grace">',
        websiteUrl: 'https://example.com/',
        trackPreference: 'AI & Society',
      }),
    });

    const email = mocks.sendEmail.mock.calls[0][0];
    expect(email.to).toBe('ada@example.com');
    expect(email.idempotencyKey).toBe(`cfp-confirmation-${requestId}`);
    expect(email.html).toContain('&lt;Ada &amp; &quot;Grace&quot;&gt;');
    expect(email.html).toContain('A &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; talk');
    expect(email.html).toContain('&lt;Cosmic &amp; Co&gt;');
    expect(email.html).not.toContain('<script>');
    expect(mocks.speakerCommCreate).toHaveBeenCalledOnce();
    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: {
        id: `cfp-received-${requestId}`,
        status: { in: ['PENDING', 'FAILED'] },
      },
      data: expect.objectContaining({ status: 'SENT', sentAt: expect.any(Date) }),
    });
    expect(mocks.notifySlackCfpSubmission).toHaveBeenCalledWith({
      eventId: 'event-1',
      eventName: '<Cosmic & Co>',
      submissionId: requestId,
      talkTitle: 'A <script>alert("x")</script> talk',
      talkFormat: 'SESSION',
    });
  });

  it('replays a committed submission after the CFP closes and its track is removed', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: 'P2002' });
    mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      cfpOpen: false,
      cfpCloseDate: new Date('2020-01-01T00:00:00.000Z'),
      tracks: [],
    });
    mocks.speakerCommCreate.mockRejectedValue(duplicate);
    mocks.speakerCommFindUnique.mockResolvedValue({
      eventId: 'event-1',
      cfpSubmissionId: requestId,
      status: 'SENT',
    });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });

    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.speakerCommUpdateMany).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: requestId })
    );
  });

  it('resolves a concurrent create race to the same payload-bound submission', async () => {
    mocks.cfpSubmissionFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedSubmission());
    mocks.cfpSubmissionCreate.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 'P2002' })
    );
    mocks.speakerCommCreate.mockResolvedValue({ status: 'PENDING' });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: `cfp-confirmation-${requestId}` })
    );
  });

  it('rejects a changed payload that reuses a prior request ID', async () => {
    const changedProposal = { ...validProposal, firstName: 'Grace' };

    await expect(
      submitCfpProposal('event-1', requestId, changedProposal)
    ).resolves.toEqual({
      success: false,
      error: 'Check the highlighted proposal fields and try again',
    });
    expect(mocks.cfpSubmissionFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionCreate).not.toHaveBeenCalled();
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackCfpSubmission).not.toHaveBeenCalled();
  });

  it('records a failed email delivery without failing the committed submission', async () => {
    mocks.sendEmail.mockResolvedValue({ success: false, error: 'provider failed' });

    await expect(
      submitCfpProposal('event-1', requestId, validProposal)
    ).resolves.toEqual({
      success: true,
      data: {
        submissionId: requestId,
        message: 'Your CFP submission has been received successfully',
      },
    });
    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: { id: `cfp-received-${requestId}`, status: 'PENDING' },
      data: {
        status: 'FAILED',
        sentAt: null,
        body: 'Confirmation email delivery failed for ada@example.com',
      },
    });
  });

  it.each(['DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED', 'SCHEDULED'])(
    'does not resend or downgrade a %s confirmation',
    async (status) => {
      const duplicate = Object.assign(new Error('duplicate'), { code: 'P2002' });
      mocks.cfpSubmissionFindUnique.mockResolvedValue(storedSubmission());
      mocks.speakerCommCreate.mockRejectedValue(duplicate);
      mocks.speakerCommFindUnique.mockResolvedValue({
        eventId: 'event-1',
        cfpSubmissionId: requestId,
        status,
      });

      await expect(
        submitCfpProposal('event-1', requestId, validProposal)
      ).resolves.toEqual({
        success: true,
        data: {
          submissionId: requestId,
          message: 'Your CFP submission has been received successfully',
        },
      });
      expect(mocks.sendEmail).not.toHaveBeenCalled();
      expect(mocks.speakerCommUpdateMany).not.toHaveBeenCalled();
    }
  );

  it('does not downgrade a confirmation that advances during provider delivery', async () => {
    mocks.speakerCommUpdateMany.mockResolvedValue({ count: 0 });

    await submitCfpProposal('event-1', requestId, validProposal);

    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: {
        id: `cfp-received-${requestId}`,
        status: { in: ['PENDING', 'FAILED'] },
      },
      data: expect.objectContaining({ status: 'SENT' }),
    });
  });

  it('removes control characters from the email subject and mirrored log subject', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic\r\nBcc: attacker@example.com\u0000 2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });

    await submitCfpProposal('event-1', requestId, validProposal);

    const subject = mocks.sendEmail.mock.calls[0][0].subject;
    const loggedSubject = mocks.speakerCommCreate.mock.calls[0][0].data.subject;
    expect(subject).toBe('CFP Submission Received - Cosmic Bcc: attacker@example.com 2027');
    expect(loggedSubject).toBe(subject);
    expect(subject).not.toMatch(/[\r\n\u0000]/);
  });
});
