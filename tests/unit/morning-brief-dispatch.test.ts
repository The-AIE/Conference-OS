/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { buildAttendeeBrief } from '@/lib/morning-brief';
import { sendMorningBriefPush } from '@/lib/morning-brief-dispatch';

type CommPreferenceRow = { optedIn: boolean };
type PushSubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  email: string;
};

vi.mock('@/lib/db', () => ({
  prisma: {
    commPreference: {
      findUnique: vi.fn(async (): Promise<CommPreferenceRow | null> => null),
    },
    pushSubscription: {
      findMany: vi.fn(async (): Promise<PushSubscriptionRow[]> => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

vi.mock('@/lib/web-push', () => ({
  sendWebPush: vi.fn(async (sub: { endpoint: string }) => {
    if (sub.endpoint.includes('gone')) {
      return { success: false, gone: true, error: 'Gone' };
    }
    if (sub.endpoint.includes('fail')) {
      return { success: false, error: 'Push provider error' };
    }
    return { success: true, statusCode: 201 };
  }),
}));

type MockedPrisma = {
  commPreference: {
    findUnique: (args: unknown) => Promise<CommPreferenceRow | null>;
  };
  pushSubscription: {
    findMany: (args: unknown) => Promise<PushSubscriptionRow[]>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
};

const mockedPrisma = prisma as unknown as MockedPrisma;
const findUniqueMock = vi.mocked(mockedPrisma.commPreference.findUnique);
const findManyMock = vi.mocked(mockedPrisma.pushSubscription.findMany);
const deleteManyMock = vi.mocked(mockedPrisma.pushSubscription.deleteMany);

describe('sendMorningBriefPush', () => {
  beforeEach(() => {
    findUniqueMock.mockReset().mockResolvedValue(null);
    findManyMock.mockReset().mockResolvedValue([]);
    deleteManyMock.mockReset().mockResolvedValue({ count: 0 });
  });

  const brief = buildAttendeeBrief({
    recipientName: 'Ada',
    eventName: 'All Things AI',
    eventSlug: 'atai',
    eventId: 'evt1',
    timezone: 'UTC',
    dayKey: '2026-09-12',
    dayLabel: 'Saturday, September 12',
    sessions: [],
  });

  it('skips with no_email for a blank recipient email', async () => {
    const result = await sendMorningBriefPush(brief, '  ');
    expect(result).toEqual({ sent: false, reason: 'no_email' });
  });

  it('reports opted_out when CommPreference push/event_updates is off', async () => {
    findUniqueMock.mockResolvedValue({ optedIn: false });
    const result = await sendMorningBriefPush(brief, 'ada@example.com');
    expect(result).toEqual({ sent: false, reason: 'opted_out' });
  });

  it('reports no_subscription when opted in but no device is registered', async () => {
    findUniqueMock.mockResolvedValue(null); // default opted-in
    findManyMock.mockResolvedValue([]);
    const result = await sendMorningBriefPush(brief, 'ada@example.com');
    expect(result).toEqual({ sent: false, reason: 'no_subscription' });
  });

  it('sends and reports ok when at least one subscription accepts it', async () => {
    findManyMock.mockResolvedValue([
      {
        id: 'sub-1',
        endpoint: 'https://push.example/ok',
        p256dh: 'p256dh',
        auth: 'auth',
        email: 'ada@example.com',
      },
    ]);
    const result = await sendMorningBriefPush(brief, 'ada@example.com');
    expect(result).toEqual({ sent: true, reason: 'ok' });
  });

  it('reports push_failed and prunes gone endpoints when every send fails', async () => {
    findManyMock.mockResolvedValue([
      {
        id: 'sub-1',
        endpoint: 'https://push.example/fail',
        p256dh: 'p256dh',
        auth: 'auth',
        email: 'ada@example.com',
      },
      {
        id: 'sub-2',
        endpoint: 'https://push.example/gone',
        p256dh: 'p256dh',
        auth: 'auth',
        email: 'ada@example.com',
      },
    ]);
    const result = await sendMorningBriefPush(brief, 'ada@example.com');
    expect(result).toEqual({ sent: false, reason: 'push_failed' });
    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { endpoint: 'https://push.example/gone' },
    });
  });

  it('reports push_failed without throwing when the CommPreference lookup rejects', async () => {
    findUniqueMock.mockRejectedValue(new Error('connection reset'));
    const result = await sendMorningBriefPush(brief, 'ada@example.com');
    expect(result).toEqual({ sent: false, reason: 'push_failed' });
  });
});
