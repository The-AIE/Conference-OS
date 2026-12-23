/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_EMAIL_TEXT_LENGTH } from '@/lib/email-content';
import { DEFAULT_CFP_COMMUNICATION_SETTINGS, renderCfpTemplate } from '@/lib/cfp-templates';

const mocks = vi.hoisted(() => ({
  settingsFindUnique: vi.fn(),
  speakerCommCreate: vi.fn(),
  speakerCommFindUnique: vi.fn(),
  speakerCommUpdateMany: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cfpCommunicationSettings: { findUnique: mocks.settingsFindUnique },
    speakerComm: {
      create: mocks.speakerCommCreate,
      findUnique: mocks.speakerCommFindUnique,
      updateMany: mocks.speakerCommUpdateMany,
    },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => `https://app.example${path}`,
}));

import {
  buildCfpAcceptedEmail,
  buildCfpDeclinedEmail,
  buildCfpReceivedEmail,
  formatTalkFormatLabel,
  notifyCfpReceived,
  notifyCfpStatusChange,
} from '@/lib/cfp-comms';

const target = {
  submissionId: 'sub-1',
  eventId: 'event-a',
  eventSlug: 'cosmic-2027',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  talkTitle: 'Computing beyond arithmetic',
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  eventName: 'Cosmic 2027',
};

describe('CFP communication rendering and delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settingsFindUnique.mockResolvedValue(null);
    mocks.speakerCommCreate.mockResolvedValue({ status: 'PENDING' });
    mocks.speakerCommFindUnique.mockResolvedValue(null);
    mocks.speakerCommUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true, data: { id: 'email-1' } });
  });

  it('renders the received review window, decision date, and status URL safely', () => {
    const email = buildCfpReceivedEmail({
      ...target,
      firstName: '<Ada>',
      talkTitle: '<script>alert(1)</script>',
    });

    expect(email.text).toContain(DEFAULT_CFP_COMMUNICATION_SETTINGS.reviewWindowText);
    expect(email.text).toContain(DEFAULT_CFP_COMMUNICATION_SETTINGS.decisionDateText);
    expect(email.text).toContain('https://app.example/speaker');
    expect(email.html).toContain('&lt;Ada&gt;');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).not.toContain('<script>');
  });

  it('removes control characters from the email subject and mirrored log subject', async () => {
    const unsafeTarget = {
      ...target,
      eventName: 'Cosmic\r\nBcc: attacker@example.com\u0000 2027',
    };
    const email = buildCfpReceivedEmail(unsafeTarget);

    expect(email.subject).toBe(
      'We received your proposal for Cosmic Bcc: attacker@example.com 2027'
    );
    expect(email.subject).not.toMatch(/[\r\n\u0000]/);

    await notifyCfpReceived(unsafeTarget);

    expect(mocks.speakerCommCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ subject: email.subject }),
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: email.subject })
    );
  });

  it('renders accepted format and next steps and keeps declined copy money-free', () => {
    const accepted = buildCfpAcceptedEmail(target);
    const declined = buildCfpDeclinedEmail(target);

    expect(accepted.subject).toContain('breakout session');
    expect(accepted.text).toContain(
      DEFAULT_CFP_COMMUNICATION_SETTINGS.acceptedNextStepsText
    );
    expect(accepted.text).toContain('https://app.example/speaker/respond/sub-1');
    expect(accepted.html).toContain('https://app.example/speaker/respond/sub-1');
    expect(declined.text).not.toContain('/speaker/respond/');
    expect(buildCfpReceivedEmail(target).text).not.toContain('/speaker/respond/');
    expect(declined.text.toLowerCase()).not.toMatch(
      /discount|coupon|promo|ticket price|pricing/
    );
  });

  it('matches the response link only as its own path token', () => {
    const link = 'https://app.example/speaker/respond/sub-1';
    const longer = 'https://app.example/speaker/respond/sub-10';
    const prefixed = buildCfpAcceptedEmail(
      { ...target, submissionId: 'sub-1' },
      {
        ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
        acceptedBody: `See ${longer} for a different talk. {{nextSteps}}`,
      },
    );
    expect(prefixed.text).toContain(longer);
    expect(prefixed.text).toContain(`Respond to this invitation: ${link}`);

    const exact = buildCfpAcceptedEmail(
      { ...target, submissionId: 'sub-1' },
      {
        ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
        acceptedBody: `Respond to this invitation: ${link}\n{{nextSteps}}`,
      },
    );
    expect(exact.text.split(link).length - 1).toBe(1);
  });

  it('appends the talk response link when an acceptance template omits it', async () => {
    const link = 'https://app.example/speaker/respond/sub-1';
    const email = buildCfpAcceptedEmail(target, {
      ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
      acceptedBody:
        'Hi {{firstName}}, “{{talkTitle}}” ({{talkFormat}}) is in {{eventName}}. {{nextSteps}}',
    });

    expect(email.text).toContain(link);
    expect(email.text).not.toContain(`${link}\n\nRespond to this invitation: ${link}`);

    await notifyCfpStatusChange(target, 'ACCEPTED');
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        text: expect.stringContaining(link),
        html: expect.stringContaining(link),
        idempotencyKey: 'cfp-accepted-sub-1',
      }),
    );
  });

  it('keeps the response link when the acceptance body already fills the text limit', () => {
    const link = 'https://app.example/speaker/respond/sub-1';
    const prefix = '{{firstName}} {{eventName}} {{talkTitle}} {{talkFormat}} {{nextSteps}}\n';
    const values = {
      firstName: target.firstName,
      eventName: target.eventName,
      talkTitle: target.talkTitle,
      talkFormat: formatTalkFormatLabel(target.talkFormat),
      talkLevel: '',
      reviewWindow: '',
      decisionDate: '',
      statusUrl: '',
      nextSteps: DEFAULT_CFP_COMMUNICATION_SETTINGS.acceptedNextStepsText,
    };
    const renderedPrefix = renderCfpTemplate(prefix, values);
    const filler = 'A'.repeat(MAX_EMAIL_TEXT_LENGTH - renderedPrefix.length - 10);
    const acceptedBody = `${prefix}${filler}`;
    const rendered = renderCfpTemplate(acceptedBody, values);
    const suffix = `\n\nRespond to this invitation: ${link}`;

    expect(rendered.length).toBeLessThanOrEqual(MAX_EMAIL_TEXT_LENGTH);
    expect(rendered.length + suffix.length).toBeGreaterThan(MAX_EMAIL_TEXT_LENGTH);

    const email = buildCfpAcceptedEmail(target, {
      ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
      acceptedBody,
    });

    expect(email.text.length).toBeLessThanOrEqual(MAX_EMAIL_TEXT_LENGTH);
    expect(email.text).toContain(link);
    expect(email.html).toContain(link);
  });

  it('uses only the target event settings and records a deterministic successful send', async () => {
    const deliveryKey = ['cfp', 'received', 'sub', '1'].join('-');
    const settings = {
      ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
      receivedSubject: 'Received for {{eventName}}',
      reviewWindowText: '10 business days',
      decisionDateText: 'June 10',
    };
    mocks.settingsFindUnique.mockResolvedValue(settings);

    await expect(notifyCfpReceived(target)).resolves.toEqual({
      emailed: true,
      commType: 'CFP_RECEIVED',
      skipped: undefined,
      error: undefined,
    });

    expect(mocks.settingsFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'event-a' } })
    );
    expect(mocks.speakerCommCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: deliveryKey,
          eventId: 'event-a',
          commType: 'CFP_RECEIVED',
          status: 'PENDING',
        }),
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Received for Cosmic 2027',
        idempotencyKey: deliveryKey,
      })
    );
    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: { id: deliveryKey, status: { in: ['PENDING'] } },
      data: expect.objectContaining({ status: 'SENT', sentAt: expect.any(Date) }),
    });
  });

  it('records provider failure without throwing or changing the committed decision', async () => {
    mocks.sendEmail.mockResolvedValue({
      success: false,
      error: 'Email delivery failed',
      outcome: 'refused',
      code: 'ERR_EMAIL_002',
    });

    await expect(
      notifyCfpStatusChange(target, 'ACCEPTED', { triggeredBy: 'admin-1' })
    ).resolves.toEqual({
      emailed: false,
      commType: 'CFP_ACCEPTED',
      skipped: undefined,
      error: 'Email delivery failed',
    });
    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: { id: 'cfp-accepted-sub-1', status: { in: ['PENDING'] } },
      data: expect.objectContaining({ status: 'FAILED', sentAt: null }),
    });
  });

  it.each([
    ['ACCEPTED', 'CFP_ACCEPTED', 'cfp-accepted-sub-1'],
    ['DECLINED', 'CFP_DECLINED', 'cfp-declined-sub-1'],
  ] as const)(
    'sends and records the %s event-scoped decision email',
    async (status, commType, deliveryKey) => {
      await expect(notifyCfpStatusChange(target, status)).resolves.toMatchObject({
        emailed: true,
        commType,
      });
      expect(mocks.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'ada@example.com',
          idempotencyKey: deliveryKey,
        })
      );
      expect(mocks.speakerCommCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ id: deliveryKey, commType }),
        })
      );
    }
  );

  it('does not send a decision twice after its delivery claim is sent', async () => {
    mocks.speakerCommCreate.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 'P2002' })
    );
    mocks.speakerCommFindUnique.mockResolvedValue({
      eventId: 'event-a',
      cfpSubmissionId: 'sub-1',
      commType: 'CFP_DECLINED',
      status: 'SENT',
    });

    await expect(notifyCfpStatusChange(target, 'DECLINED')).resolves.toEqual({
      emailed: false,
      commType: 'CFP_DECLINED',
      alreadySent: true,
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.speakerCommUpdateMany).not.toHaveBeenCalled();
  });

  it('contains a duplicate-claim lookup outage inside the notification boundary', async () => {
    mocks.speakerCommCreate.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 'P2002' })
    );
    mocks.speakerCommFindUnique.mockRejectedValue(new Error('pool unavailable'));

    await expect(notifyCfpReceived(target)).resolves.toEqual({
      emailed: false,
      commType: 'CFP_RECEIVED',
      error: 'Delivery log unavailable',
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.speakerCommUpdateMany).not.toHaveBeenCalled();
  });

  it('identifies the applicable decision when email preparation fails', async () => {
    mocks.settingsFindUnique.mockRejectedValue(new Error('pool unavailable'));

    await expect(notifyCfpStatusChange(target, 'DECLINED')).resolves.toEqual({
      emailed: false,
      commType: 'CFP_DECLINED',
      error: 'Email preparation failed',
    });
    expect(mocks.speakerCommCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it.each(['DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED', 'SCHEDULED'])(
    'does not resend or downgrade a %s confirmation',
    async (status) => {
      mocks.speakerCommCreate.mockRejectedValue(
        Object.assign(new Error('duplicate'), { code: 'P2002' })
      );
      mocks.speakerCommFindUnique.mockResolvedValue({
        eventId: 'event-a',
        cfpSubmissionId: 'sub-1',
        commType: 'CFP_RECEIVED',
        status,
      });

      await expect(notifyCfpReceived(target)).resolves.toMatchObject({
        emailed: false,
        commType: 'CFP_RECEIVED',
      });
      expect(mocks.sendEmail).not.toHaveBeenCalled();
      expect(mocks.speakerCommUpdateMany).not.toHaveBeenCalled();
    }
  );

  it('does not downgrade a confirmation that advances during provider delivery', async () => {
    mocks.speakerCommUpdateMany.mockResolvedValue({ count: 0 });

    await expect(notifyCfpReceived(target)).resolves.toMatchObject({
      emailed: true,
      commType: 'CFP_RECEIVED',
    });

    expect(mocks.speakerCommUpdateMany).toHaveBeenCalledWith({
      where: {
        id: ['cfp', 'received', 'sub', '1'].join('-'),
        status: { in: ['PENDING'] },
      },
      data: expect.objectContaining({ status: 'SENT' }),
    });
  });

  it('records the acceptance send time when a bounce wins the in-flight claim', async () => {
    mocks.speakerCommUpdateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await expect(notifyCfpStatusChange(target, 'ACCEPTED')).resolves.toMatchObject({
      emailed: true,
      commType: 'CFP_ACCEPTED',
    });

    expect(mocks.speakerCommUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'cfp-accepted-sub-1', status: { in: ['PENDING'] } },
      data: expect.objectContaining({ status: 'SENT', sentAt: expect.any(Date) }),
    });
    expect(mocks.speakerCommUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'cfp-accepted-sub-1', status: 'BOUNCED', sentAt: null },
      data: { sentAt: expect.any(Date) },
    });
  });
});
