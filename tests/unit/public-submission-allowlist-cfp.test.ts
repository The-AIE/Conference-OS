/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * submitCfpProposal success payload is the caller's own proposal id and
 * message (plus an optional prior-count notice). A reviewer or other
 * applicant field on the stored row must not ride along.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cfpSubmissionSchema, createCfpRequestId } from '@/lib/cfp-validation';

const VICTIM = 'victim@example.com';
const CALLER_EMAIL = 'ada@example.com';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  requireAuth: vi.fn(),
  requireRole: vi.fn(),
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  cfpSubmissionCreate: vi.fn(),
  cfpSubmissionFindUnique: vi.fn(),
  cfpSubmissionUpdate: vi.fn(),
  cfpSubmissionUpdateMany: vi.fn(),
  cfpEmailMatchQuery: vi.fn(),
  sendEmail: vi.fn(),
  notifyCfpReceived: vi.fn(),
  notifySlackCfpSubmission: vi.fn(),
  resolveAvatarUrl: vi.fn(),
  subscribeCfpSubmitterToEsp: vi.fn(),
  after: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
  requireAuth: mocks.requireAuth,
  requireRole: mocks.requireRole,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.cfpEmailMatchQuery,
    event: { findUnique: mocks.eventFindUnique },
    cfpSubmission: {
      create: mocks.cfpSubmissionCreate,
      findUnique: mocks.cfpSubmissionFindUnique,
      update: mocks.cfpSubmissionUpdate,
      updateMany: mocks.cfpSubmissionUpdateMany,
    },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/cfp-comms', () => ({
  notifyCfpReceived: mocks.notifyCfpReceived,
  notifyCfpStatusChange: vi.fn(),
}));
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
vi.mock('@/lib/esp/cfp-submission-subscribe', () => ({
  subscribeCfpSubmitterToEsp: mocks.subscribeCfpSubmitterToEsp,
}));
vi.mock('next/server', () => ({ after: mocks.after }));

import { submitCfpProposal } from '../../src/app/(public)/events/[eventSlug]/cfp/actions';

const ACTIONS_PATH = 'src/app/(public)/events/[eventSlug]/cfp/actions.ts';
const MARKER =
  "// server-action-guard: public — public page /events/[eventSlug]/cfp creates the caller's own proposal after assertPublicActionRateLimit('public:cfp') and assertNotBot";

const validProposal = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: CALLER_EMAIL,
  bio: 'B'.repeat(50),
  photoUrl: 'https://example.com/ada.jpg',
  organization: 'Analytical Engines',
  jobTitle: 'Mathematician',
  linkedinUrl: 'https://www.linkedin.com/in/ada',
  talkTitle: 'Computing beyond arithmetic',
  talkAbstract: 'A'.repeat(100),
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  trackPreference: 'track-ai',
  travelNeeds: false,
  recordingRelease: true,
};
const REQUEST_NONCE = '9b3f3d92-e4ca-4f03-8a9a-2f8b7f489f22';

describe('submitCfpProposal public success allowlist', () => {
  let requestId: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    requestId = await createCfpRequestId(
      'event-1',
      cfpSubmissionSchema.parse(validProposal),
      REQUEST_NONCE,
    );
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_1',
      email: CALLER_EMAIL,
      verifiedEmails: [CALLER_EMAIL],
      firstName: 'Ada',
      lastName: 'Lovelace',
      imageUrl: null,
      role: 'USER',
    });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Cosmic 2027',
      slug: 'cosmic-2027',
      cfpOpen: true,
      cfpCloseDate: null,
      tracks: [{ id: 'track-ai', name: 'AI & Society' }],
    });
    mocks.cfpSubmissionFindUnique.mockResolvedValue(null);
    mocks.cfpSubmissionCreate.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        reviewerEmail: VICTIM,
        otherApplicantEmail: VICTIM,
      }),
    );
    mocks.cfpSubmissionUpdate.mockResolvedValue({
      id: 'other-submission',
      reviewerEmail: VICTIM,
    });
    mocks.cfpSubmissionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.cfpEmailMatchQuery.mockResolvedValue([]);
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.notifyCfpReceived.mockResolvedValue({
      emailed: true,
      commType: 'CFP_RECEIVED',
    });
    mocks.notifySlackCfpSubmission.mockResolvedValue(undefined);
    mocks.resolveAvatarUrl.mockReturnValue(null);
    mocks.subscribeCfpSubmitterToEsp.mockResolvedValue({ status: 'skipped' });
  });

  it('returns only the caller proposal fields and writes that proposal', async () => {
    const result = await submitCfpProposal('event-1', requestId, validProposal);

    expect(result.success).toBe(true);
    expect(Object.keys(result).sort()).toEqual(['data', 'success']);
    if (!result.success || result.data == null) {
      throw new Error('expected the caller proposal payload');
    }
    expect(Object.keys(result.data).sort()).toEqual(['message', 'submissionId']);
    expect(result.data).toEqual({
      submissionId: requestId,
      message: 'Your CFP submission has been received successfully',
    });
    expect(JSON.stringify(result)).not.toContain(VICTIM);
    expect(JSON.stringify(result)).not.toContain('reviewerEmail');
    expect(JSON.stringify(result)).not.toContain('otherApplicantEmail');

    expect(mocks.cfpSubmissionCreate).toHaveBeenCalledTimes(1);
    const created = mocks.cfpSubmissionCreate.mock.calls[0][0] as {
      data: { id: string; email: string };
    };
    expect(created.data.id).toBe(requestId);
    expect(created.data.email).toBe(CALLER_EMAIL);
    expect(created.data.email).not.toBe(VICTIM);

    expect(mocks.cfpSubmissionUpdate).not.toHaveBeenCalled();
    expect(mocks.cfpSubmissionUpdateMany).not.toHaveBeenCalled();
    for (const call of mocks.cfpSubmissionFindUnique.mock.calls) {
      const where = (call[0] as { where?: { id?: string } }).where;
      expect(where?.id).toBe(requestId);
    }
  });

  it('is marked public for the CFP page with the rate limit and bot gate', () => {
    const source = readFileSync(join(process.cwd(), ACTIONS_PATH), 'utf8');
    const marker = source
      .slice(0, source.indexOf('export async function submitCfpProposal'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(MARKER);
  });
});
