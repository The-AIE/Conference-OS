/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  applyEmailDeliverabilityEvent: vi.fn(),
  extractEventRecipients: vi.fn(),
  isEmailDeliverabilityEvent: vi.fn(),
  isResendWebhookConfigured: vi.fn(),
  bounceErrorMessage: vi.fn(),
  verifyResendWebhookPayload: vi.fn(),
  upsert: vi.fn(),
  updateManyBroadcast: vi.fn(),
  updateManySpeaker: vi.fn(),
}));

vi.mock('resend', () => ({
  Resend: class {
    webhooks = { verify: mocks.verify };
  },
}));

import { selectSpeakerInvitationReminder } from '@/lib/speaker-invitation-reminders';
import {
  applyEmailDeliverabilityEvent,
  bounceErrorMessage,
  extractEventRecipients,
  extractSpeakerCommId,
  isEmailDeliverabilityEvent,
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
  type DeliverabilityDb,
} from '@/lib/resend-webhooks';

function makeDb(): DeliverabilityDb {
  return {
    commPreference: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: mocks.upsert,
    },
    broadcastRecipient: {
      updateMany: mocks.updateManyBroadcast,
    },
    speakerComm: {
      updateMany: mocks.updateManySpeaker,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({});
  mocks.updateManyBroadcast.mockResolvedValue({ count: 1 });
  mocks.updateManySpeaker.mockResolvedValue({ count: 2 });
  delete process.env.RESEND_WEBHOOK_SECRET;
  delete process.env.RESEND_API_KEY;
});

describe('extractEventRecipients', () => {
  it('normalizes and dedupes to[]', () => {
    expect(
      extractEventRecipients({
        type: 'email.bounced',
        data: { to: ['Ada@Example.COM', 'ada@example.com', 'bad'] },
      })
    ).toEqual(['ada@example.com']);
  });

  it('accepts a single string to', () => {
    expect(
      extractEventRecipients({ data: { to: 'person@example.org' } })
    ).toEqual(['person@example.org']);
  });
});

describe('extractSpeakerCommId', () => {
  it('reads a speaker comm id from webhook tags and ignores an unnamed event', () => {
    expect(extractSpeakerCommId({
      data: { tags: { speaker_comm_id: 'cfp-accepted-sub-1' } },
    })).toBe('cfp-accepted-sub-1');
    expect(extractSpeakerCommId({
      data: { tags: [{ name: 'speaker_comm_id', value: 'cfp-accepted-reminder-3-sub-1' }] },
    })).toBe('cfp-accepted-reminder-3-sub-1');
    expect(extractSpeakerCommId({ data: { to: ['ada@example.com'] } })).toBeNull();
  });
});

describe('isEmailDeliverabilityEvent', () => {
  it('flags bounce, complaint, suppressed only', () => {
    expect(isEmailDeliverabilityEvent('email.bounced')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.complained')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.suppressed')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.delivered')).toBe(false);
    expect(isEmailDeliverabilityEvent('email.opened')).toBe(false);
  });
});

describe('bounceErrorMessage', () => {
  it('joins bounce type and message', () => {
    expect(
      bounceErrorMessage({
        data: { bounce: { type: 'Permanent', message: 'No such user' } },
      })
    ).toBe('Permanent: No such user');
  });
});

describe('applyEmailDeliverabilityEvent', () => {
  it('opts out non-transactional email categories and marks comm rows', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.bounced',
      'Ada@Example.com',
      db,
      { errorDetail: 'Permanent: mailbox gone' }
    );

    expect(result.ok).toBe(true);
    expect(result.email).toBe('ada@example.com');
    expect(result.suppressedCategories).toEqual([
      'marketing',
      'event_updates',
      'community',
    ]);
    expect(mocks.upsert).toHaveBeenCalledTimes(3);
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          email: 'ada@example.com',
          channel: 'email',
          category: 'marketing',
          optedIn: false,
        }),
      })
    );
    expect(mocks.updateManyBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: 'BOUNCED',
          error: 'Permanent: mailbox gone',
        },
      })
    );
    expect(mocks.updateManySpeaker).toHaveBeenCalled();
    expect(result.broadcastRecipientsUpdated).toBe(1);
    expect(result.speakerCommsUpdated).toBe(2);
  });

  it('ignores non-suppress event types', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.delivered',
      'ada@example.com',
      db
    );
    expect(result.ok).toBe(true);
    expect(result.email).toBeNull();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.complained',
      'not-an-email',
      db
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Invalid/i);
  });
});

describe('speaker message bounce identity', () => {
  type Stored = {
    id: string;
    eventId: string;
    cfpSubmissionId: string | null;
    recipientEmail: string;
    commType: string;
    channel: string;
    status: string;
    sentAt: Date | null;
  };

  function row(patch: Partial<Stored> & Pick<Stored, 'id' | 'commType' | 'status'>): Stored {
    return {
      eventId: 'event-a',
      cfpSubmissionId: null,
      recipientEmail: 'ada@example.com',
      channel: 'EMAIL',
      sentAt: new Date('2027-03-12T14:00:00.000Z'),
      ...patch,
    };
  }

  function matches(stored: Stored, where: Record<string, unknown>): boolean {
    if (typeof where.id === 'string' && stored.id !== where.id) return false;
    const email = where.recipientEmail as { equals?: string } | undefined;
    if (email?.equals && stored.recipientEmail.toLowerCase() !== email.equals.toLowerCase()) return false;
    const channel = where.channel as { in?: string[] } | undefined;
    if (channel?.in && !channel.in.includes(stored.channel)) return false;
    const status = where.status as { in?: string[] } | undefined;
    if (status?.in && !status.in.includes(stored.status)) return false;
    const commType = where.commType as { not?: string } | undefined;
    if (commType?.not && stored.commType === commType.not) return false;
    const excluded = where.NOT as
      | { status?: string; sentAt?: null; cfpSubmissionId?: { not: null }; commType?: string }
      | Array<{ status?: string; sentAt?: null; cfpSubmissionId?: { not: null }; commType?: string }>
      | undefined;
    const clauses = Array.isArray(excluded) ? excluded : excluded ? [excluded] : [];
    if (clauses.some((clause) => {
      if (clause.cfpSubmissionId && stored.cfpSubmissionId == null) return false;
      if (clause.commType && stored.commType !== clause.commType) return false;
      if (clause.status && stored.status !== clause.status) return false;
      if ('sentAt' in clause && stored.sentAt !== clause.sentAt) return false;
      return Boolean(clause.status || clause.commType || clause.cfpSubmissionId);
    })) return false;
    return true;
  }

  function dbFor(rows: Stored[]): DeliverabilityDb {
    return {
      commPreference: { findUnique: vi.fn(), findMany: vi.fn(), upsert: mocks.upsert },
      broadcastRecipient: { updateMany: mocks.updateManyBroadcast },
      speakerComm: {
        updateMany: async ({ where, data }) => {
          let count = 0;
          for (const stored of rows) {
            if (!matches(stored, where)) continue;
            stored.status = data.status;
            count += 1;
          }
          return { count };
        },
      },
    };
  }

  it('does not mark another invitation bounced when one message to the same mailbox bounces', async () => {
    const sentAt = new Date('2027-03-12T14:00:00.000Z');
    const rows = [
      row({
        id: 'cfp-accepted-sub-a',
        eventId: 'event-a',
        cfpSubmissionId: 'sub-a',
        commType: 'CFP_ACCEPTED',
        status: 'SENT',
        sentAt,
      }),
      row({
        id: 'cfp-accepted-sub-b',
        eventId: 'event-b',
        cfpSubmissionId: 'sub-b',
        commType: 'CFP_ACCEPTED',
        status: 'DELIVERED',
        sentAt,
      }),
      row({
        id: 'cfp-accepted-reminder-3-sub-a',
        eventId: 'event-a',
        cfpSubmissionId: 'sub-a',
        commType: 'CONFIRM_ATTENDANCE',
        status: 'SENT',
        sentAt,
      }),
    ];
    const applied = await applyEmailDeliverabilityEvent(
      'email.bounced',
      'Ada@Example.com',
      dbFor(rows),
      { speakerCommId: 'cfp-accepted-reminder-3-sub-a' },
    );
    expect(applied.ok).toBe(true);
    expect(applied.suppressedCategories).toEqual(['marketing', 'event_updates', 'community']);
    expect(rows.find((item) => item.id === 'cfp-accepted-reminder-3-sub-a')?.status).toBe('BOUNCED');
    expect(rows.find((item) => item.id === 'cfp-accepted-sub-a')?.status).toBe('SENT');
    expect(rows.find((item) => item.id === 'cfp-accepted-sub-b')?.status).toBe('DELIVERED');
    expect(selectSpeakerInvitationReminder({
      id: 'cfp-accepted-sub-b',
      eventId: 'event-b',
      recipientEmail: 'ada@example.com',
      status: 'DELIVERED',
      sentAt,
      commType: 'CFP_ACCEPTED',
      cfpSubmission: {
        id: 'sub-b',
        eventId: 'event-b',
        email: 'ada@example.com',
        status: 'ACCEPTED',
        firstName: 'Ada',
        lastName: 'Lovelace',
        talkTitle: 'Other talk',
        coPresentersJson: null,
        clerkUserId: null,
        event: {
          name: 'Other Forum',
          slug: 'other-forum',
          demoMode: false,
          startDate: new Date('2027-09-01T15:00:00.000Z'),
        },
        session: null,
      },
    }, new Date(sentAt.getTime() + 3 * 24 * 60 * 60 * 1000))).toEqual({
      day: 3,
      deadline: new Date(sentAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
  });

  it('does not rewrite acceptance rows when the bounce event has no message identity', async () => {
    const rows = [
      row({
        id: 'cfp-accepted-sub-a',
        cfpSubmissionId: 'sub-a',
        commType: 'CFP_ACCEPTED',
        status: 'DELIVERED',
      }),
      row({
        id: 'cfp-accepted-sub-b',
        eventId: 'event-b',
        cfpSubmissionId: 'sub-b',
        commType: 'CFP_ACCEPTED',
        status: 'SENT',
      }),
      row({ id: 'custom-1', commType: 'CUSTOM', status: 'SENT', cfpSubmissionId: null }),
    ];
    const applied = await applyEmailDeliverabilityEvent('email.complained', 'ada@example.com', dbFor(rows));
    expect(applied.ok).toBe(true);
    expect(applied.suppressedCategories).toEqual(['marketing', 'event_updates', 'community']);
    expect(rows.find((item) => item.id === 'cfp-accepted-sub-a')?.status).toBe('DELIVERED');
    expect(rows.find((item) => item.id === 'cfp-accepted-sub-b')?.status).toBe('SENT');
    expect(rows.find((item) => item.id === 'custom-1')?.status).toBe('BOUNCED');
  });

  it('does not bounce an unsent reminder claim when the event has no message identity', async () => {
    const rows = [
      row({
        id: 'cfp-accepted-reminder-3-sub-a',
        cfpSubmissionId: 'sub-a',
        commType: 'CONFIRM_ATTENDANCE',
        status: 'SCHEDULED',
        sentAt: null,
      }),
      row({
        id: 'cfp-accepted-reminder-6-sub-a',
        cfpSubmissionId: 'sub-a',
        commType: 'CONFIRM_ATTENDANCE',
        status: 'SENT',
      }),
    ];
    const applied = await applyEmailDeliverabilityEvent('email.bounced', 'ada@example.com', dbFor(rows));
    expect(applied.ok).toBe(true);
    expect(rows.find((item) => item.id === 'cfp-accepted-reminder-3-sub-a')?.status).toBe('SCHEDULED');
    expect(rows.find((item) => item.id === 'cfp-accepted-reminder-6-sub-a')?.status).toBe('BOUNCED');
  });
});

describe('verifyResendWebhookPayload', () => {
  it('delegates to Resend webhooks.verify', () => {
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_test';
    mocks.verify.mockReturnValue({ type: 'email.bounced', data: { to: [] } });
    const out = verifyResendWebhookPayload({
      payload: '{}',
      id: 'msg_1',
      timestamp: '123',
      signature: 'v1,sig',
    });
    expect(out).toEqual({ type: 'email.bounced', data: { to: [] } });
    expect(mocks.verify).toHaveBeenCalledWith({
      payload: '{}',
      headers: {
        id: 'msg_1',
        timestamp: '123',
        signature: 'v1,sig',
      },
      webhookSecret: 'whsec_test',
    });
  });

  it('throws when secret missing', () => {
    expect(() =>
      verifyResendWebhookPayload({
        payload: '{}',
        id: 'a',
        timestamp: 'b',
        signature: 'c',
      })
    ).toThrow(/RESEND_WEBHOOK_SECRET/);
  });
});

describe('isResendWebhookConfigured', () => {
  it('reflects env', () => {
    expect(isResendWebhookConfigured()).toBe(false);
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_x';
    expect(isResendWebhookConfigured()).toBe(true);
  });
});
