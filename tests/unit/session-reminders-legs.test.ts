/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import { sendPushToEmail } from '@/lib/push-subscriptions';
import {
  runReminderLegs,
  sendReminderEmailLeg,
  sendReminderPushLeg,
  type StepRunner,
} from '@/inngest/session-reminders';
import type { SessionReminderRequestData } from '@/lib/session-reminders';

type SignupRow = {
  id: string;
  status: string;
  email: string;
  name: string;
  session: {
    id: string;
    title: string;
    startTime: Date;
    endTime: Date;
    speakerName: string | null;
    room: { name: string } | null;
    speakers: Array<{ name: string; displayOrder: number }>;
    event: { id: string; name: string; slug: string; timezone: string | null };
  };
};

vi.mock('@/lib/db', () => ({
  prisma: {
    sessionSignup: {
      findUnique: vi.fn(async (): Promise<SignupRow | null> => null),
    },
    commPreference: {
      findUnique: vi.fn(async () => null),
    },
  },
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: vi.fn(() => true),
  sendEmail: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/lib/push-subscriptions', () => ({
  sendPushToEmail: vi.fn(async () => ({
    attempted: 1,
    sent: 1,
    results: [{ success: true }],
    skippedPreference: false,
  })),
}));

type MockedPrisma = {
  sessionSignup: {
    findUnique: (args: unknown) => Promise<SignupRow | null>;
  };
  commPreference: {
    findUnique: (args: unknown) => Promise<{ optedIn: boolean } | null>;
  };
};

const mockedPrisma = prisma as unknown as MockedPrisma;
const findUniqueMock = vi.mocked(mockedPrisma.sessionSignup.findUnique);
const commPrefFindUniqueMock = vi.mocked(mockedPrisma.commPreference.findUnique);
const sendEmailMock = vi.mocked(sendEmail);
const sendPushToEmailMock = vi.mocked(sendPushToEmail);

const SIGNUP: SignupRow = {
  id: 'signup-1',
  status: 'SIGNED_UP',
  email: 'ada@example.com',
  name: 'Ada',
  session: {
    id: 'session-1',
    title: 'Intro to Agents',
    startTime: new Date('2026-09-12T16:00:00.000Z'),
    endTime: new Date('2026-09-12T17:00:00.000Z'),
    speakerName: null,
    room: { name: 'Ballroom A' },
    speakers: [],
    event: { id: 'evt-1', name: 'All Things AI', slug: 'atai', timezone: 'UTC' },
  },
};

const DATA: SessionReminderRequestData = {
  signupId: 'signup-1',
  sessionId: 'session-1',
  eventId: 'evt-1',
  eventSlug: 'atai',
  eventName: 'All Things AI',
  sessionStartTime: '2026-09-12T16:00:00.000Z',
  sessionTitle: 'Intro to Agents',
  attendeeEmail: 'ada@example.com',
  attendeeName: 'Ada',
};

describe('sendReminderEmailLeg / sendReminderPushLeg', () => {
  beforeEach(() => {
    findUniqueMock.mockReset().mockResolvedValue(SIGNUP);
    commPrefFindUniqueMock.mockReset().mockResolvedValue(null);
    sendEmailMock.mockReset().mockResolvedValue({ success: true } as never);
    sendPushToEmailMock.mockReset().mockResolvedValue({
      attempted: 1,
      sent: 1,
      results: [{ success: true }],
      skippedPreference: false,
    });
  });

  it('sends the email leg and returns sent: true', async () => {
    const result = await sendReminderEmailLeg(DATA, 15);
    expect(result).toEqual({ sent: true, reason: 'ok' });
  });

  it('sends the push leg and returns sent > 0', async () => {
    const result = await sendReminderPushLeg(DATA, 15);
    expect(result).toEqual({ attempted: 1, sent: 1, reason: 'ok' });
    expect(sendPushToEmailMock).toHaveBeenCalledWith(
      'ada@example.com',
      expect.objectContaining({ tag: 'session-reminder-signup-1' }),
      expect.objectContaining({ category: 'event_updates' })
    );
  });

  it('push leg never throws when sendPushToEmail rejects', async () => {
    sendPushToEmailMock.mockRejectedValue(new Error('connection reset'));
    const result = await sendReminderPushLeg(DATA, 15);
    expect(result).toEqual({ attempted: 0, sent: 0, reason: 'push_failed' });
  });

  it('push leg never throws when its own signup lookup rejects', async () => {
    findUniqueMock.mockRejectedValue(new Error('db unreachable'));
    const result = await sendReminderPushLeg(DATA, 15);
    expect(result).toEqual({ attempted: 0, sent: 0, reason: 'push_failed' });
    expect(sendPushToEmailMock).not.toHaveBeenCalled();
  });

  it(
    'the push leg still completes when run via Promise.all alongside a throwing email leg',
    async () => {
      sendEmailMock.mockResolvedValue({
        success: false,
        error: 'Resend 500',
      } as never);

      const [emailSettled, pushSettled] = await Promise.allSettled([
        sendReminderEmailLeg(DATA, 15),
        sendReminderPushLeg(DATA, 15),
      ]);

      expect(emailSettled.status).toBe('rejected');
      if (emailSettled.status === 'rejected') {
        expect(String(emailSettled.reason)).toContain('Resend 500');
      }
      // The critical assertion: the email leg rejecting does NOT prevent
      // the push leg — run concurrently via Promise.all — from completing
      // and reporting its own real outcome.
      expect(pushSettled.status).toBe('fulfilled');
      if (pushSettled.status === 'fulfilled') {
        expect(pushSettled.value).toEqual({ attempted: 1, sent: 1, reason: 'ok' });
      }
      expect(sendPushToEmailMock).toHaveBeenCalledTimes(1);
    }
  );

  it(
    'runReminderLegs dispatches both step.run calls before either settles',
    async () => {
      sendEmailMock.mockResolvedValue({
        success: false,
        error: 'Resend 500',
      } as never);

      const calledIds: string[] = [];
      // Mimics Inngest's real step.run closely enough for this contract:
      // both array elements of `Promise.all([step.run(a), step.run(b)])`
      // are invoked synchronously (up to their first await) before either
      // promise settles, per Inngest's own step-parallelism docs.
      const fakeStep: StepRunner = {
        run: async (id, fn) => {
          calledIds.push(id);
          return fn();
        },
      };

      await expect(runReminderLegs(fakeStep, DATA, 15)).rejects.toThrow(
        'Resend 500'
      );

      // Both steps were scheduled, not just the one that happened to fail.
      expect(calledIds).toEqual(['send-reminder-email', 'send-reminder-push']);
      expect(sendPushToEmailMock).toHaveBeenCalledTimes(1);
    }
  );
});
