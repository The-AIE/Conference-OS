/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertMessagingAllowed,
  assertUnderDailyRateLimit,
  blockPeer,
  DEFAULT_PEER_MESSAGE_DAILY_LIMIT,
  MessageSafetyError,
  reportMessage,
  resolveDailyLimit,
  resolveMessageReport,
  utcDayWindow,
  type MessageSafetyDb,
} from '@/lib/message-safety';
import {
  sendPeerMessage,
  type AttendeeMessageDb,
} from '@/lib/attendee-messages';
import type { CommPreferenceDb } from '@/lib/comm-preferences';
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

type BlockRow = {
  id: string;
  eventId: string;
  blockerRegistrationId: string;
  blockedRegistrationId: string;
  createdAt: Date;
};

type MsgRow = {
  id: string;
  eventId: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  body: string;
  status: string;
  createdAt: Date;
};

type ReportRow = {
  id: string;
  eventId: string;
  messageId: string;
  reporterRegistrationId: string;
  reportedRegistrationId: string;
  reason: string | null;
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED';
  actionTaken?: string | null;
  createdAt: Date;
};

function makePrefDb(): CommPreferenceDb {
  return {
    commPreference: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  } as unknown as CommPreferenceDb;
}

function makeSafetyDb(opts: {
  dailyLimit?: number | null;
  disabled?: string[];
  blocks?: BlockRow[];
  messages?: MsgRow[];
  reports?: ReportRow[];
}) {
  const blocks = [...(opts.blocks ?? [])];
  const messages = [...(opts.messages ?? [])];
  const reports = [...(opts.reports ?? [])];
  const disabled = new Set(opts.disabled ?? []);
  let blockSeq = 1;
  let reportSeq = 1;
  const audits: unknown[] = [];

  const regs: Record<
    string,
    {
      id: string;
      eventId: string;
      status: string;
      peerMessagingDisabled: boolean;
      firstName: string;
      lastName: string;
      clerkUserId: string;
      email: string;
      phone?: string | null;
      smsConsent?: boolean | null;
    }
  > = {
    'reg-a': {
      id: 'reg-a',
      eventId: 'evt-1',
      status: 'CONFIRMED',
      peerMessagingDisabled: disabled.has('reg-a'),
      firstName: 'Ada',
      lastName: 'Lovelace',
      clerkUserId: 'user-a',
      email: 'ada@example.com',
      phone: null,
      smsConsent: false,
    },
    'reg-b': {
      id: 'reg-b',
      eventId: 'evt-1',
      status: 'CONFIRMED',
      peerMessagingDisabled: disabled.has('reg-b'),
      firstName: 'Grace',
      lastName: 'Hopper',
      clerkUserId: 'user-b',
      email: 'grace@example.com',
      phone: null,
      smsConsent: false,
    },
  };

  const db: MessageSafetyDb = {
    event: {
      findUnique: vi.fn(async () => ({
        peerMessageDailyLimit: opts.dailyLimit === undefined ? null : opts.dailyLimit,
      })),
    },
    registration: {
      findUnique: vi.fn(async ({ where }) => {
        const r = regs[where.id];
        if (!r) return null;
        return {
          ...r,
          peerMessagingDisabled: disabled.has(r.id),
        };
      }),
      update: vi.fn(async ({ where, data }) => {
        if (data.peerMessagingDisabled === true) disabled.add(where.id);
        if (data.peerMessagingDisabled === false) disabled.delete(where.id);
        return {};
      }),
    },
    messageBlock: {
      findUnique: vi.fn(async ({ where }) => {
        const k = where.eventId_blockerRegistrationId_blockedRegistrationId;
        const hit = blocks.find(
          (b) =>
            b.eventId === k.eventId &&
            b.blockerRegistrationId === k.blockerRegistrationId &&
            b.blockedRegistrationId === k.blockedRegistrationId
        );
        return hit ? { id: hit.id } : null;
      }),
      findMany: vi.fn(async () => blocks),
      create: vi.fn(async ({ data }) => {
        const row: BlockRow = {
          id: `block-${blockSeq++}`,
          eventId: data.eventId,
          blockerRegistrationId: data.blockerRegistrationId,
          blockedRegistrationId: data.blockedRegistrationId,
          createdAt: new Date(),
        };
        blocks.push(row);
        return row;
      }),
      delete: vi.fn(async ({ where }) => {
        const idx = blocks.findIndex((b) => b.id === where.id);
        if (idx >= 0) blocks.splice(idx, 1);
        return {};
      }),
    },
    attendeeMessage: {
      count: vi.fn(async ({ where }) => {
        const eventId = where.eventId as string;
        const from = where.fromRegistrationId as string;
        const createdAt = where.createdAt as { gte?: Date; lt?: Date } | undefined;
        const statusIn = (where.status as { in?: string[] } | undefined)?.in;
        return messages.filter((m) => {
          if (m.eventId !== eventId) return false;
          if (m.fromRegistrationId !== from) return false;
          if (statusIn && !statusIn.includes(m.status)) return false;
          if (createdAt?.gte && m.createdAt < createdAt.gte) return false;
          if (createdAt?.lt && m.createdAt >= createdAt.lt) return false;
          return true;
        }).length;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const m of messages) {
          if (where.eventId && m.eventId !== where.eventId) continue;
          if (
            where.fromRegistrationId &&
            m.fromRegistrationId !== where.fromRegistrationId
          )
            continue;
          if (
            where.toRegistrationId &&
            m.toRegistrationId !== where.toRegistrationId
          )
            continue;
          if (where.status && m.status !== where.status) continue;
          if (data.status) {
            m.status = data.status as string;
            count += 1;
          }
        }
        return { count };
      }),
      update: vi.fn(async ({ where, data }) => {
        const m = messages.find((row) => row.id === where.id);
        if (m && data.status) m.status = data.status as string;
        return m;
      }),
      findFirst: vi.fn(async ({ where }) => {
        const hit = messages.find((m) => {
          if (where.id && m.id !== where.id) return false;
          if (where.eventId && m.eventId !== where.eventId) return false;
          return true;
        });
        return hit
          ? {
              id: hit.id,
              eventId: hit.eventId,
              fromRegistrationId: hit.fromRegistrationId,
              toRegistrationId: hit.toRegistrationId,
              body: hit.body,
              status: hit.status,
            }
          : null;
      }),
    },
    messageReport: {
      create: vi.fn(async ({ data }) => {
        const row: ReportRow = {
          id: `rep-${reportSeq++}`,
          eventId: data.eventId,
          messageId: data.messageId,
          reporterRegistrationId: data.reporterRegistrationId,
          reportedRegistrationId: data.reportedRegistrationId,
          reason: data.reason ?? null,
          status: (data.status as ReportRow['status']) ?? 'OPEN',
          createdAt: new Date(),
        };
        reports.push(row);
        return { ...row, createdAt: row.createdAt };
      }),
      findFirst: vi.fn(async ({ where }) => {
        const hit = reports.find((r) => {
          if (where.id && r.id !== where.id) return false;
          if (where.eventId && r.eventId !== where.eventId) return false;
          return true;
        });
        return hit
          ? {
              id: hit.id,
              eventId: hit.eventId,
              messageId: hit.messageId,
              status: hit.status,
              reporterRegistrationId: hit.reporterRegistrationId,
              reportedRegistrationId: hit.reportedRegistrationId,
              reason: hit.reason,
            }
          : null;
      }),
      findMany: vi.fn(async () => reports),
      update: vi.fn(async ({ where, data }) => {
        const r = reports.find((row) => row.id === where.id);
        if (r) {
          if (data.status) r.status = data.status as ReportRow['status'];
          if (data.actionTaken !== undefined)
            r.actionTaken = data.actionTaken as string | null;
        }
        return r;
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }) => {
        audits.push(data);
        return { id: `audit-${audits.length}` };
      }),
    },
  };

  return { db, blocks, messages, reports, disabled, audits, regs };
}

describe('resolveDailyLimit / utcDayWindow', () => {
  it('defaults to 20 when null/invalid', () => {
    expect(resolveDailyLimit(null)).toBe(DEFAULT_PEER_MESSAGE_DAILY_LIMIT);
    expect(resolveDailyLimit(undefined)).toBe(DEFAULT_PEER_MESSAGE_DAILY_LIMIT);
    expect(resolveDailyLimit(0)).toBe(DEFAULT_PEER_MESSAGE_DAILY_LIMIT);
    expect(resolveDailyLimit(-3)).toBe(DEFAULT_PEER_MESSAGE_DAILY_LIMIT);
  });

  it('caps at 500 and floors', () => {
    expect(resolveDailyLimit(3.9)).toBe(3);
    expect(resolveDailyLimit(9999)).toBe(500);
  });

  it('builds UTC day bounds', () => {
    const now = new Date('2026-07-23T15:30:00.000Z');
    const { start, end } = utcDayWindow(now);
    expect(start.toISOString()).toBe('2026-07-23T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-07-24T00:00:00.000Z');
  });
});

describe('block enforcement', () => {
  it('blocks sender when recipient has blocked them', async () => {
    const { db } = makeSafetyDb({
      blocks: [
        {
          id: 'b1',
          eventId: 'evt-1',
          blockerRegistrationId: 'reg-b',
          blockedRegistrationId: 'reg-a',
          createdAt: new Date(),
        },
      ],
    });

    await expect(
      assertMessagingAllowed(db, {
        eventId: 'evt-1',
        fromRegistrationId: 'reg-a',
        toRegistrationId: 'reg-b',
      })
    ).rejects.toMatchObject({ code: 'blocked' });
  });

  it('allows messaging when no block exists', async () => {
    const { db } = makeSafetyDb({});
    await expect(
      assertMessagingAllowed(db, {
        eventId: 'evt-1',
        fromRegistrationId: 'reg-a',
        toRegistrationId: 'reg-b',
      })
    ).resolves.toBeUndefined();
  });

  it('rejects when organizer disabled sender messaging', async () => {
    const { db } = makeSafetyDb({ disabled: ['reg-a'] });
    await expect(
      assertMessagingAllowed(db, {
        eventId: 'evt-1',
        fromRegistrationId: 'reg-a',
        toRegistrationId: 'reg-b',
      })
    ).rejects.toMatchObject({ code: 'sender_disabled' });
  });

  it('blockPeer suppresses PENDING inbound messages', async () => {
    const { db, messages, blocks } = makeSafetyDb({
      messages: [
        {
          id: 'm1',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-a',
          toRegistrationId: 'reg-b',
          body: 'hello',
          status: 'PENDING',
          createdAt: new Date(),
        },
        {
          id: 'm2',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-a',
          toRegistrationId: 'reg-b',
          body: 'delivered already',
          status: 'DELIVERED',
          createdAt: new Date(),
        },
      ],
    });

    const result = await blockPeer(db, {
      eventId: 'evt-1',
      blockerRegistrationId: 'reg-b',
      blockedRegistrationId: 'reg-a',
      actorClerkId: 'user-b',
    });

    expect(result.created).toBe(true);
    expect(result.suppressedCount).toBe(1);
    expect(blocks).toHaveLength(1);
    expect(messages.find((m) => m.id === 'm1')?.status).toBe('BLOCKED');
    expect(messages.find((m) => m.id === 'm2')?.status).toBe('DELIVERED');
  });
});

describe('rate-limit boundary', () => {
  it('allows under the daily cap and rejects at boundary', async () => {
    const now = new Date('2026-07-23T12:00:00.000Z');
    const todayMsgs: MsgRow[] = Array.from({ length: 3 }, (_, i) => ({
      id: `m-${i}`,
      eventId: 'evt-1',
      fromRegistrationId: 'reg-a',
      toRegistrationId: 'reg-b',
      body: `msg ${i}`,
      status: 'DELIVERED',
      createdAt: new Date('2026-07-23T10:00:00.000Z'),
    }));

    const { db } = makeSafetyDb({ dailyLimit: 3, messages: todayMsgs });

    await expect(
      assertUnderDailyRateLimit(db, {
        eventId: 'evt-1',
        fromRegistrationId: 'reg-a',
        now,
      })
    ).rejects.toMatchObject({ code: 'rate_limited' });

    const under = makeSafetyDb({
      dailyLimit: 3,
      messages: todayMsgs.slice(0, 2),
    });
    await expect(
      assertUnderDailyRateLimit(under.db, {
        eventId: 'evt-1',
        fromRegistrationId: 'reg-a',
        now,
      })
    ).resolves.toEqual({ used: 2, limit: 3 });
  });

  it('uses default limit of 20 when event limit is null', async () => {
    const msgs: MsgRow[] = Array.from({ length: 19 }, (_, i) => ({
      id: `m-${i}`,
      eventId: 'evt-1',
      fromRegistrationId: 'reg-a',
      toRegistrationId: 'reg-b',
      body: 'x',
      status: 'PENDING',
      createdAt: new Date(),
    }));
    const { db } = makeSafetyDb({ dailyLimit: null, messages: msgs });
    const result = await assertUnderDailyRateLimit(db, {
      eventId: 'evt-1',
      fromRegistrationId: 'reg-a',
    });
    expect(result.limit).toBe(20);
    expect(result.used).toBe(19);
  });
});

describe('report to queue path', () => {
  it('creates OPEN report linked to message and both parties', async () => {
    const { db, reports, audits } = makeSafetyDb({
      messages: [
        {
          id: 'msg-1',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-a',
          toRegistrationId: 'reg-b',
          body: 'unwanted pitch',
          status: 'DELIVERED',
          createdAt: new Date(),
        },
      ],
    });

    const result = await reportMessage(db, {
      eventId: 'evt-1',
      messageId: 'msg-1',
      reporterRegistrationId: 'reg-b',
      reason: 'Spam',
      actorClerkId: 'user-b',
    });

    expect(result.reportId).toMatch(/^rep-/);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      messageId: 'msg-1',
      reporterRegistrationId: 'reg-b',
      reportedRegistrationId: 'reg-a',
      reason: 'Spam',
      status: 'OPEN',
    });
    expect(audits).toHaveLength(1);
  });

  it('rejects self-report of own message', async () => {
    const { db } = makeSafetyDb({
      messages: [
        {
          id: 'msg-1',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-a',
          toRegistrationId: 'reg-b',
          body: 'hi',
          status: 'DELIVERED',
          createdAt: new Date(),
        },
      ],
    });

    await expect(
      reportMessage(db, {
        eventId: 'evt-1',
        messageId: 'msg-1',
        reporterRegistrationId: 'reg-a',
      })
    ).rejects.toBeInstanceOf(MessageSafetyError);
  });

  it('organizer can disable sender from open report', async () => {
    const { db, reports, disabled } = makeSafetyDb({
      messages: [
        {
          id: 'msg-1',
          eventId: 'evt-1',
          fromRegistrationId: 'reg-a',
          toRegistrationId: 'reg-b',
          body: 'abuse',
          status: 'DELIVERED',
          createdAt: new Date(),
        },
      ],
      reports: [
        {
          id: 'rep-1',
          eventId: 'evt-1',
          messageId: 'msg-1',
          reporterRegistrationId: 'reg-b',
          reportedRegistrationId: 'reg-a',
          reason: 'harassment',
          status: 'OPEN',
          createdAt: new Date(),
        },
      ],
    });

    const result = await resolveMessageReport(db, {
      eventId: 'evt-1',
      reportId: 'rep-1',
      action: 'DISABLE_SENDER',
      actorClerkId: 'admin-1',
    });

    expect(result.status).toBe('ACTIONED');
    expect(disabled.has('reg-a')).toBe(true);
    expect(reports[0].status).toBe('ACTIONED');
  });
});

describe('sendPeerMessage integrates safety when db has safety surface', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects send when blocked at the send path', async () => {
    const safety = makeSafetyDb({
      blocks: [
        {
          id: 'b1',
          eventId: 'evt-1',
          blockerRegistrationId: 'reg-b',
          blockedRegistrationId: 'reg-a',
          createdAt: new Date(),
        },
      ],
    });

    const attendeeDb = {
      registration: {
        findUnique: vi.fn(async ({ where }) => {
          const r = safety.regs[where.id];
          return r
            ? {
                ...r,
                organization: null,
                jobTitle: null,
                avatarUrl: null,
              }
            : null;
        }),
      },
      directoryProfile: {
        findUnique: vi.fn(async () => ({ contactPolicy: 'EVERYONE' as const })),
      },
      attendeeMessage: {
        create: vi.fn(),
        update: vi.fn(),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        count: safety.db.attendeeMessage.count,
      },
      event: safety.db.event,
      messageBlock: safety.db.messageBlock,
    } as unknown as AttendeeMessageDb;

    const result = await sendPeerMessage(attendeeDb, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'ata',
      eventName: 'All Things AI',
      fromRegistrationId: 'reg-a',
      toRegistrationId: 'reg-b',
      body: 'Still trying to reach you',
    }, pushDb);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('blocked');
    }
    expect(attendeeDb.attendeeMessage.create).not.toHaveBeenCalled();
  });

  it('rejects send at rate-limit boundary on send path', async () => {
    const nowMsgs: MsgRow[] = Array.from({ length: 2 }, (_, i) => ({
      id: `m-${i}`,
      eventId: 'evt-1',
      fromRegistrationId: 'reg-a',
      toRegistrationId: 'reg-b',
      body: 'x',
      status: 'DELIVERED',
      createdAt: new Date(),
    }));
    const safety = makeSafetyDb({ dailyLimit: 2, messages: nowMsgs });

    const attendeeDb = {
      registration: {
        findUnique: vi.fn(async ({ where }) => {
          const r = safety.regs[where.id];
          return r
            ? {
                ...r,
                organization: null,
                jobTitle: null,
                avatarUrl: null,
              }
            : null;
        }),
      },
      directoryProfile: {
        findUnique: vi.fn(async () => ({ contactPolicy: 'EVERYONE' as const })),
      },
      attendeeMessage: {
        create: vi.fn(),
        update: vi.fn(),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        count: safety.db.attendeeMessage.count,
      },
      event: safety.db.event,
      messageBlock: safety.db.messageBlock,
    } as unknown as AttendeeMessageDb;

    const result = await sendPeerMessage(attendeeDb, makePrefDb(), {
      eventId: 'evt-1',
      eventSlug: 'ata',
      eventName: 'All Things AI',
      fromRegistrationId: 'reg-a',
      toRegistrationId: 'reg-b',
      body: 'One more message',
    }, pushDb);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('rate_limited');
      expect(result.error).toMatch(/limit/i);
    }
  });
});
