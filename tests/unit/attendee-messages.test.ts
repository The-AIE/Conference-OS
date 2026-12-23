/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { attendeeStatusCases } from '../fixtures/active-attendee';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertNoContactLeak,
  buildPeerNotificationContent,
  deliverPeerNotification,
  evaluateContactPolicy,
  messagePreview,
  normalizeMessageBody,
  PeerMessageError,
  sendPeerMessage,
  type AttendeeMessageDb,
} from '@/lib/attendee-messages';
import type { CommPreferenceDb } from '@/lib/comm-preferences';
import { sendPushToEmail } from '@/lib/push-subscriptions';
import type { PushSubscriptionDb } from '@/lib/push-subscriptions';

vi.mock('@/lib/resend', () => ({
  isResendConfigured: vi.fn(() => false),
  sendEmail: vi.fn(async () => ({
    success: false,
    skipped: true,
    error: 'Resend not configured',
  })),
}));

vi.mock('@/lib/twilio', () => ({
  isTwilioConfigured: vi.fn(() => false),
  sendSms: vi.fn(async () => ({
    success: false,
    skipped: true,
    error: 'Twilio not configured',
  })),
}));

vi.mock('@/lib/push-subscriptions', () => ({
  sendPushToEmail: vi.fn(async () => ({
    attempted: 0,
    sent: 0,
    results: [],
    skippedPreference: false,
  })),
}));

/** Never dereferenced — `sendPushToEmail` is mocked above. */
const pushDb = {} as unknown as PushSubscriptionDb;

function makePrefDb(optedOut: Array<{ channel: string; category: string }> = []): CommPreferenceDb {
  return {
    commPreference: {
      findUnique: vi.fn(async ({ where }) => {
        const key = where.email_channel_category;
        const hit = optedOut.find(
          (r) => r.channel === key.channel && r.category === key.category
        );
        return hit ? { optedIn: false } : null;
      }),
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  } as unknown as CommPreferenceDb;
}

type SeedMsg = {
  id: string;
  eventId: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  body: string;
  status: 'PENDING' | 'DELIVERED' | 'FAILED' | 'BLOCKED';
  inReplyToId?: string | null;
  createdAt: Date;
};

function makeDb(opts: {
  profiles?: Record<string, 'EVERYONE' | 'MUTUAL_ONLY' | 'NOBODY'>;
  messages?: SeedMsg[];
  visible?: boolean;
  regs?: Record<
    string,
    {
      id: string;
      eventId: string;
      clerkUserId: string;
      firstName: string;
      lastName: string;
      email: string;
      phone?: string | null;
      status: string;
      smsConsent?: boolean | null;
      organization?: string | null;
      jobTitle?: string | null;
      avatarUrl?: string | null;
    }
  >;
}) {
  const messages: SeedMsg[] = [...(opts.messages ?? [])];
  let seq = 1;

  const regs = opts.regs ?? {
    from: {
      id: 'reg-from',
      eventId: 'evt-1',
      clerkUserId: 'user-from',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      phone: '+15551212',
      status: 'CONFIRMED',
      smsConsent: true,
    },
    to: {
      id: 'reg-to',
      eventId: 'evt-1',
      clerkUserId: 'user-to',
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@example.com',
      phone: '+15559876',
      status: 'CONFIRMED',
      smsConsent: true,
    },
  };

  const byId = new Map(Object.values(regs).map((r) => [r.id, r]));

  const db: AttendeeMessageDb = {
    registration: {
      findUnique: vi.fn(async ({ where }) => byId.get(where.id) ?? null),
    },
    directoryProfile: {
      findUnique: vi.fn(async ({ where }) => {
        const policy = opts.profiles?.[where.registrationId];
        return policy ? { contactPolicy: policy, visible: opts.visible ?? true } : null;
      }),
    },
    attendeeMessage: {
      create: vi.fn(async ({ data }) => {
        const row: SeedMsg = {
          id: `msg-${seq++}`,
          eventId: data.eventId,
          fromRegistrationId: data.fromRegistrationId,
          toRegistrationId: data.toRegistrationId,
          body: data.body,
          status: data.status,
          inReplyToId: data.inReplyToId ?? null,
          createdAt: new Date('2026-07-01T12:00:00Z'),
        };
        messages.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }) => {
        const row = messages.find((m) => m.id === where.id);
        if (row) {
          if (data.status) row.status = data.status;
        }
        return row;
      }),
      findFirst: vi.fn(async ({ where }) => {
        const eventId = where.eventId as string | undefined;
        const or = where.OR as
          | Array<{
              fromRegistrationId?: string;
              toRegistrationId?: string;
            }>
          | undefined;
        const id = where.id as string | undefined;
        const found = messages.find((m) => {
          if (id && m.id !== id) return false;
          if (eventId && m.eventId !== eventId) return false;
          if (where.fromRegistrationId && m.fromRegistrationId !== where.fromRegistrationId) return false;
          if (where.toRegistrationId && m.toRegistrationId !== where.toRegistrationId) return false;
          const statuses = where.status as { in?: string[] } | undefined;
          if (statuses?.in && !statuses.in.includes(m.status)) return false;
          if (or) {
            return or.some(
              (clause) =>
                (!clause.fromRegistrationId ||
                  m.fromRegistrationId === clause.fromRegistrationId) &&
                (!clause.toRegistrationId ||
                  m.toRegistrationId === clause.toRegistrationId)
            );
          }
          return true;
        });
        return found ? { id: found.id } : null;
      }),
      findMany: vi.fn(async () => []),
    },
  };

  return { db, messages, byId };
}

describe('evaluateContactPolicy', () => {
  it('defaults missing profile to NOBODY', () => {
    expect(
      evaluateContactPolicy({ policy: null, hasPriorExchange: false }).allowed
    ).toBe(false);
    expect(
      evaluateContactPolicy({ policy: undefined, hasPriorExchange: true })
        .allowed
    ).toBe(false);
  });

  it('allows EVERYONE', () => {
    expect(
      evaluateContactPolicy({
        policy: 'EVERYONE',
        hasPriorExchange: false,
      }).allowed
    ).toBe(true);
  });

  it('requires prior exchange for MUTUAL_ONLY', () => {
    expect(
      evaluateContactPolicy({
        policy: 'MUTUAL_ONLY',
        hasPriorExchange: false,
      }).allowed
    ).toBe(false);
    expect(
      evaluateContactPolicy({
        policy: 'MUTUAL_ONLY',
        hasPriorExchange: true,
      }).allowed
    ).toBe(true);
  });
});

describe('normalizeMessageBody', () => {
  it('trims and accepts clean text', () => {
    expect(normalizeMessageBody('  Hello there  ')).toBe('Hello there');
  });

  it('rejects empty body', () => {
    expect(() => normalizeMessageBody('   ')).toThrow(/required/i);
  });
});

describe('messagePreview', () => {
  it('truncates long bodies with ellipsis', () => {
    const long = 'a'.repeat(200);
    const preview = messagePreview(long, 20);
    expect(preview.length).toBeLessThanOrEqual(20);
    expect(preview.endsWith('…')).toBe(true);
  });
});

describe('buildPeerNotificationContent', () => {
  it('includes preview and reply link, not raw emails', () => {
    const content = buildPeerNotificationContent({
      eventName: 'Example Conf',
      senderFirstName: 'Ada',
      senderLastName: 'Lovelace',
      body: 'Looking forward to meeting at the workshop.',
      replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
    });
    expect(content.subject).toContain('Ada Lovelace');
    expect(content.text).toContain('Reply in the app');
    expect(content.text).toContain(
      'https://example.com/events/example-conf/me/messages/reg-from'
    );
    expect(content.html).toContain('Reply in ConferenceOS');
    expect(content.text).not.toMatch(/@example\.com/);
    expect(content.sms).toContain('Reply:');
  });
});

describe('assertNoContactLeak', () => {
  it('throws when email/phone keys appear in public DTOs', () => {
    expect(() =>
      assertNoContactLeak({ peer: { firstName: 'A', email: 'x@y.com' } })
    ).toThrow(PeerMessageError);
    expect(() =>
      assertNoContactLeak({
        peer: { firstName: 'A', registrationId: 'r1' },
      })
    ).not.toThrow();
  });
});

describe('sendPeerMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects when recipient has no DirectoryProfile (NOBODY default)', async () => {
    const { db } = makeDb({ profiles: {} });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Hi Grace!',
    }, pushDb);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('contact_policy');
    }
    expect(db.attendeeMessage.create).not.toHaveBeenCalled();
  });

  it('rejects when contactPolicy is NOBODY', async () => {
    const { db } = makeDb({ profiles: { 'reg-to': 'NOBODY' } });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Hi Grace!',
    }, pushDb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('contact_policy');
  });

  it('rejects MUTUAL_ONLY without prior exchange', async () => {
    const { db } = makeDb({ profiles: { 'reg-to': 'MUTUAL_ONLY' } });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Hi Grace!',
    }, pushDb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('contact_policy');
  });

  it('allows EVERYONE and stores message when delivery channels unconfigured', async () => {
    const { db, messages } = makeDb({
      profiles: { 'reg-to': 'EVERYONE' },
    });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Looking forward to the keynote.',
    }, pushDb);
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Unconfigured Resend/Twilio → FAILED status, not crash
      expect(result.message.status).toBe('FAILED');
      expect(result.message.id).toBeTruthy();
    }
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toBe('Looking forward to the keynote.');
    // Result DTO must not leak peer email/phone
    assertNoContactLeak(result);
  });

  it('records the failed email/SMS reasons on a message delivered by push alone', async () => {
    vi.mocked(sendPushToEmail).mockResolvedValue({
      attempted: 1,
      sent: 1,
      results: [{ success: true }],
      skippedPreference: false,
    });
    const { db } = makeDb({ profiles: { 'reg-to': 'EVERYONE' } });

    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'See you at the workshop.',
    }, pushDb);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message.status).toBe('DELIVERED');
    expect(db.attendeeMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'DELIVERED',
          failureReason: 'Resend not configured',
        }),
      })
    );
  });

  it('allows MUTUAL_ONLY after prior exchange', async () => {
    const { db } = makeDb({
      profiles: { 'reg-to': 'MUTUAL_ONLY' },
      messages: [
        {
          id: 'prior-2',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-from',
          toRegistrationId: 'reg-to',
          body: 'Original hello',
          status: 'DELIVERED',
          createdAt: new Date('2026-05-31T00:00:00Z'),
        },
        {
          id: 'prior-1',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-to',
          toRegistrationId: 'reg-from',
          body: 'Earlier hello',
          status: 'DELIVERED',
          createdAt: new Date('2026-06-01T00:00:00Z'),
        },
      ],
    });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Thanks for reaching out!',
    }, pushDb);
    expect(result.ok).toBe(true);
  });

  it('rejects self-messages', async () => {
    const { db } = makeDb({ profiles: { 'reg-from': 'EVERYONE' } });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-from',
      body: 'Hi me',
    }, pushDb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('self_message');
  });

  it('rejects cross-event recipients', async () => {
    const { db } = makeDb({
      profiles: { 'reg-to': 'EVERYONE' },
      regs: {
        from: {
          id: 'reg-from',
          eventId: 'evt-1',
          clerkUserId: 'user-from',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          status: 'CONFIRMED',
        },
        to: {
          id: 'reg-to',
          eventId: 'evt-OTHER',
          clerkUserId: 'user-to',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
          status: 'CONFIRMED',
        },
      },
    });
    const result = await sendPeerMessage(db, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'example-conf',
      eventName: 'Example Conf',
      fromRegistrationId: 'reg-from',
      toRegistrationId: 'reg-to',
      body: 'Wrong event',
    }, pushDb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('recipient_not_found');
  });
});

describe('deliverPeerNotification push leg', () => {
  const content = buildPeerNotificationContent({
    eventName: 'Example Conf',
    senderFirstName: 'Ada',
    senderLastName: 'Lovelace',
    body: 'Looking forward to meeting at the workshop.',
    replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
  });

  beforeEach(() => {
    vi.mocked(sendPushToEmail).mockReset();
  });

  it('reports push success and flips anySuccess even with email/SMS unconfigured', async () => {
    vi.mocked(sendPushToEmail).mockResolvedValue({
      attempted: 1,
      sent: 1,
      results: [{ success: true }],
      skippedPreference: false,
    });

    const result = await deliverPeerNotification({
      prefDb: makePrefDb(),
      pushDb,
      toEmail: 'grace@example.com',
      toPhone: null,
      smsConsent: null,
      replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
      threadKey: 'reg-from-reg-to',
      content,
    });

    expect(result.anySuccess).toBe(true);
    expect(result.push).toEqual({
      attempted: true,
      success: true,
      skipped: false,
      error: undefined,
    });
    // Lock-screen-safe: never the sender's name or message content, and a
    // stable per-thread tag so consecutive messages collapse to one.
    expect(vi.mocked(sendPushToEmail)).toHaveBeenCalledWith(
      'grace@example.com',
      {
        title: 'New message on ConferenceOS',
        body: 'Open the app to read and reply.',
        url: 'https://example.com/events/example-conf/me/messages/reg-from',
        tag: 'peer-message-reg-from-reg-to',
      },
      expect.objectContaining({ category: 'community' })
    );
    const [, pushPayload] = vi.mocked(sendPushToEmail).mock.calls[0]!;
    expect(pushPayload.title).not.toContain('Ada');
    expect(pushPayload.body).not.toContain('workshop');
  });

  it('reports skipped when the recipient opted out of community push', async () => {
    vi.mocked(sendPushToEmail).mockResolvedValue({
      attempted: 0,
      sent: 0,
      results: [],
      skippedPreference: true,
    });

    const result = await deliverPeerNotification({
      prefDb: makePrefDb(),
      pushDb,
      toEmail: 'grace@example.com',
      toPhone: null,
      smsConsent: null,
      replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
      threadKey: 'reg-from-reg-to',
      content,
    });

    expect(result.anySuccess).toBe(false);
    expect(result.push).toEqual({
      attempted: false,
      success: false,
      skipped: true,
      error: 'Recipient opted out of community push',
    });
  });

  it('reports a failed-but-attempted push without throwing', async () => {
    vi.mocked(sendPushToEmail).mockResolvedValue({
      attempted: 1,
      sent: 0,
      results: [{ success: false, error: 'Push provider error' }],
      skippedPreference: false,
    });

    const result = await deliverPeerNotification({
      prefDb: makePrefDb(),
      pushDb,
      toEmail: 'grace@example.com',
      toPhone: null,
      smsConsent: null,
      replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
      threadKey: 'reg-from-reg-to',
      content,
    });

    expect(result.anySuccess).toBe(false);
    expect(result.push).toEqual({
      attempted: true,
      success: false,
      skipped: false,
      error: 'No push subscription accepted the notification',
    });
  });

  it('reports a skipped, non-throwing push when sendPushToEmail rejects (e.g. a DB error)', async () => {
    vi.mocked(sendPushToEmail).mockRejectedValue(new Error('connection reset'));

    const result = await deliverPeerNotification({
      prefDb: makePrefDb(),
      pushDb,
      toEmail: 'grace@example.com',
      toPhone: null,
      smsConsent: null,
      replyUrl: 'https://example.com/events/example-conf/me/messages/reg-from',
      threadKey: 'reg-from-reg-to',
      content,
    });

    expect(result.anySuccess).toBe(false);
    expect(result.push).toEqual({
      attempted: false,
      success: false,
      skipped: true,
      error: 'connection reset',
    });
  });
});


describe('recipient privacy rules (#530)', () => {
  const input = { eventId: 'evt-1', eventSlug: 'example-conf', eventName: 'Example Conf',
    fromRegistrationId: 'reg-from', toRegistrationId: 'reg-to', body: 'Hello there' };

  it('does not store or relay a message to a hidden profile', async () => {
    const { db, messages } = makeDb({ profiles: { 'reg-to': 'EVERYONE' }, visible: false });
    vi.mocked(sendPushToEmail).mockClear();
    expect(await sendPeerMessage(db, makePrefDb(), input, pushDb)).toEqual({
      ok: false, code: 'contact_policy', error: 'Recipient is not listed in the directory',
    });
    expect(messages).toHaveLength(0);
    expect(sendPushToEmail).not.toHaveBeenCalled();
  });

  it.each(['outbound-only', 'inbound-only', 'failed-reply', 'blocked-reply', 'other-event-reply', 'connections-only'])(
    'denies MUTUAL_ONLY with %s', async (state) => {
      const prior: SeedMsg = { id: 'old', eventId: 'evt-1', fromRegistrationId: 'reg-from',
        toRegistrationId: 'reg-to', body: 'Earlier', status: 'DELIVERED', createdAt: new Date() };
      const reply: SeedMsg = { ...prior, id: 'reply', fromRegistrationId: 'reg-to', toRegistrationId: 'reg-from',
        status: state === 'failed-reply' ? 'FAILED' : state === 'blocked-reply' ? 'BLOCKED' : 'DELIVERED',
        eventId: state === 'other-event-reply' ? 'elsewhere' : 'evt-1' };
      const seeded = state === 'connections-only' ? [] : state === 'outbound-only' ? [prior] : state === 'inbound-only' ? [reply] : [prior, reply];
      const { db, messages } = makeDb({ profiles: { 'reg-to': 'MUTUAL_ONLY' }, messages: seeded });
      Object.assign(db, { directoryConnection: { findUnique: vi.fn(async () => ({ id: 'connection' })) } });
      vi.mocked(sendPushToEmail).mockClear();
      expect(await sendPeerMessage(db, makePrefDb(), input, pushDb)).toEqual({
        ok: false, code: 'contact_policy',
        error: 'This attendee only accepts messages after both of you have sent a message to each other.',
      });
      expect(messages).toHaveLength(seeded.length);
      expect(sendPushToEmail).not.toHaveBeenCalled();
    }
  );

  it.each(Object.entries(attendeeStatusCases))('%s sender and recipient eligibility is %s', async (status, allowed) => {
    for (const id of ['reg-from', 'reg-to']) {
      const { db, messages, byId } = makeDb({ profiles: { 'reg-to': 'EVERYONE' } });
      byId.get(id)!.status = status;
      const result = await sendPeerMessage(db, makePrefDb(), input, pushDb);
      if (allowed) {
        expect(result.ok).toBe(true);
        expect(messages.map(({ body }) => body)).toEqual(['Hello there']);
      } else {
        expect(result).toEqual({
          ok: false,
          code: id === 'reg-from' ? 'sender_not_confirmed' : 'recipient_not_confirmed',
          error: id === 'reg-from'
            ? 'Only attendees with a confirmed or checked-in registration can send messages.'
            : 'You can only message attendees with a confirmed or checked-in registration.',
        });
        expect(messages).toHaveLength(0);
      }
    }
  });

  it.each(['PENDING', 'CANCELLED', 'REFUNDED'])('already rejects a %s sender or recipient', async (status) => {
    for (const id of ['reg-from', 'reg-to']) {
      const { db, messages, byId } = makeDb({ profiles: { 'reg-to': 'EVERYONE' } });
      byId.get(id)!.status = status;
      expect(await sendPeerMessage(db, makePrefDb(), input, pushDb)).toMatchObject({
        ok: false, code: id === 'reg-from' ? 'sender_not_confirmed' : 'recipient_not_confirmed',
      });
      expect(messages).toHaveLength(0);
    }
  });
});
