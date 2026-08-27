/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { sendPushToEmail } from '@/lib/push-subscriptions';
import { sendSms } from '@/lib/twilio';
import {
  runReminderLegs,
  sendReminderEmailLeg,
  sendReminderPushLeg,
  sendReminderSmsLeg,
  type StepRunner,
} from '@/inngest/session-reminders';
import type { SessionReminderRequestData } from '@/lib/session-reminders';

type SignupRow = {
  id: string;
  status: string;
  email: string;
  name: string;
  registrationId: string | null;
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

type RegistrationRow = {
  phone: string | null;
  smsConsent: boolean | null;
};

vi.mock('@/lib/db', () => ({
  prisma: {
    sessionSignup: {
      findUnique: vi.fn(async (): Promise<SignupRow | null> => null),
    },
    registration: {
      findUnique: vi.fn(async (): Promise<RegistrationRow | null> => null),
      findFirst: vi.fn(async (): Promise<RegistrationRow | null> => null),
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

vi.mock('@/lib/twilio', () => ({
  isTwilioConfigured: vi.fn(() => true),
  normalizePhone: vi.fn((raw: string | null | undefined) => {
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 10) return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
    if (raw.startsWith('+') && digits.length >= 8) return `+${digits}`;
    return null;
  }),
  sendSms: vi.fn(async () => ({ success: true, sid: 'SM-test' })),
}));

type MockedPrisma = {
  sessionSignup: {
    findUnique: (args: unknown) => Promise<SignupRow | null>;
  };
  registration: {
    findUnique: (args: unknown) => Promise<RegistrationRow | null>;
    findFirst: (args: unknown) => Promise<RegistrationRow | null>;
  };
  commPreference: {
    findUnique: (args: unknown) => Promise<{ optedIn: boolean } | null>;
  };
};

const mockedPrisma = prisma as unknown as MockedPrisma;
const findUniqueMock = vi.mocked(mockedPrisma.sessionSignup.findUnique);
const registrationFindUniqueMock = vi.mocked(
  mockedPrisma.registration.findUnique
);
const registrationFindFirstMock = vi.mocked(
  mockedPrisma.registration.findFirst
);
const commPrefFindUniqueMock = vi.mocked(mockedPrisma.commPreference.findUnique);
const sendEmailMock = vi.mocked(sendEmail);
const isResendConfiguredMock = vi.mocked(isResendConfigured);
const sendPushToEmailMock = vi.mocked(sendPushToEmail);
const sendSmsMock = vi.mocked(sendSms);

function loggedText(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls
    .map((args) => args.map((value) => String(value)).join(' '))
    .join('\n');
}

const SIGNUP: SignupRow = {
  id: 'signup-1',
  status: 'SIGNED_UP',
  email: 'ada@example.com',
  name: 'Ada',
  registrationId: 'reg-1',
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

const REGISTRATION_CONSENTED: RegistrationRow = {
  phone: '+15551234567',
  smsConsent: true,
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

describe('sendReminderEmailLeg / sendReminderSmsLeg / sendReminderPushLeg', () => {
  beforeEach(() => {
    findUniqueMock.mockReset().mockResolvedValue(SIGNUP);
    registrationFindUniqueMock
      .mockReset()
      .mockResolvedValue(REGISTRATION_CONSENTED);
    registrationFindFirstMock.mockReset().mockResolvedValue(null);
    commPrefFindUniqueMock.mockReset().mockResolvedValue(null);
    sendEmailMock.mockReset().mockResolvedValue({ success: true } as never);
    isResendConfiguredMock.mockReset().mockReturnValue(true);
    sendPushToEmailMock.mockReset().mockResolvedValue({
      attempted: 1,
      sent: 1,
      results: [{ success: true }],
      skippedPreference: false,
    });
    sendSmsMock.mockReset().mockResolvedValue({
      success: true,
      sid: 'SM-test',
    } as never);
  });

  it('sends the email leg and returns sent: true', async () => {
    const result = await sendReminderEmailLeg(DATA, 15);
    expect(result).toEqual({ sent: true, reason: 'ok' });
  });

  it('sends the SMS leg when Registration has phone + smsConsent', async () => {
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: true, reason: 'ok' });
    expect(sendSmsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '+15551234567',
        body: expect.stringContaining('Starting in 15 min: Intro to Agents'),
      })
    );
    expect(registrationFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'reg-1' },
        select: { phone: true, smsConsent: true },
      })
    );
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

  it('SMS leg does not send when Registration.smsConsent is not true', async () => {
    registrationFindUniqueMock.mockResolvedValue({
      phone: '+15551234567',
      smsConsent: false,
    });
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'no_sms_consent' });
    expect(sendSmsMock).not.toHaveBeenCalled();
  });

  it('SMS leg does not send when smsConsent is null (no implied consent)', async () => {
    registrationFindUniqueMock.mockResolvedValue({
      phone: '+15551234567',
      smsConsent: null,
    });
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'no_sms_consent' });
    expect(sendSmsMock).not.toHaveBeenCalled();
  });

  it('SMS leg does not send when no Registration is found', async () => {
    registrationFindUniqueMock.mockResolvedValue(null);
    registrationFindFirstMock.mockResolvedValue(null);
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'no_sms_consent' });
    expect(sendSmsMock).not.toHaveBeenCalled();
  });

  it('SMS leg does not send when Registration has no usable phone', async () => {
    registrationFindUniqueMock.mockResolvedValue({
      phone: null,
      smsConsent: true,
    });
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'no_phone' });
    expect(sendSmsMock).not.toHaveBeenCalled();
  });

  it('SMS leg skips when CommPreference sms × event_updates is opted out', async () => {
    commPrefFindUniqueMock.mockImplementation(async (args: unknown) => {
      const a = args as {
        where: {
          email_channel_category: {
            email: string;
            channel: string;
            category: string;
          };
        };
      };
      const key = a.where.email_channel_category;
      if (key.channel === 'sms' && key.category === 'event_updates') {
        return { optedIn: false };
      }
      return null;
    });
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'opted_out' });
    expect(sendSmsMock).not.toHaveBeenCalled();
  });

  it('SMS leg falls back to email+eventId registration lookup', async () => {
    findUniqueMock.mockResolvedValue({ ...SIGNUP, registrationId: null });
    registrationFindFirstMock.mockResolvedValue(REGISTRATION_CONSENTED);
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: true, reason: 'ok' });
    expect(registrationFindUniqueMock).not.toHaveBeenCalled();
    expect(registrationFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: 'evt-1',
          email: { equals: 'ada@example.com', mode: 'insensitive' },
        },
      })
    );
  });

  it('SMS leg never throws when sendSms rejects', async () => {
    sendSmsMock.mockRejectedValue(new Error('connection reset'));
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'sms_failed' });
  });

  it('SMS leg never throws when its own signup lookup rejects', async () => {
    findUniqueMock.mockRejectedValue(new Error('db unreachable'));
    const result = await sendReminderSmsLeg(DATA, 15);
    expect(result).toEqual({ sent: false, reason: 'sms_failed' });
    expect(sendSmsMock).not.toHaveBeenCalled();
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
    'the SMS and push legs still complete when run via Promise.all alongside a throwing email leg',
    async () => {
      sendEmailMock.mockResolvedValue({
        success: false,
        error: 'Resend 500',
      } as never);

      const [emailSettled, smsSettled, pushSettled] = await Promise.allSettled([
        sendReminderEmailLeg(DATA, 15),
        sendReminderSmsLeg(DATA, 15),
        sendReminderPushLeg(DATA, 15),
      ]);

      expect(emailSettled.status).toBe('rejected');
      if (emailSettled.status === 'rejected') {
        expect(String(emailSettled.reason)).toContain('Resend 500');
      }
      // Critical: email rejecting does NOT prevent SMS or push — concurrent
      // via Promise.all — from completing with their own outcomes.
      expect(smsSettled.status).toBe('fulfilled');
      if (smsSettled.status === 'fulfilled') {
        expect(smsSettled.value).toEqual({ sent: true, reason: 'ok' });
      }
      expect(pushSettled.status).toBe('fulfilled');
      if (pushSettled.status === 'fulfilled') {
        expect(pushSettled.value).toEqual({ attempted: 1, sent: 1, reason: 'ok' });
      }
      expect(sendSmsMock).toHaveBeenCalledTimes(1);
      expect(sendPushToEmailMock).toHaveBeenCalledTimes(1);
    }
  );

  it(
    'runReminderLegs dispatches all three step.run calls before either settles',
    async () => {
      sendEmailMock.mockResolvedValue({
        success: false,
        error: 'Resend 500',
      } as never);

      const calledIds: string[] = [];
      // Mimics Inngest's real step.run closely enough for this contract:
      // all array elements of `Promise.all([step.run(a), ...])` are invoked
      // synchronously (up to their first await) before either promise
      // settles, per Inngest's own step-parallelism docs.
      const fakeStep: StepRunner = {
        run: async (id, fn) => {
          calledIds.push(id);
          return fn();
        },
      };

      await expect(runReminderLegs(fakeStep, DATA, 15)).rejects.toThrow(
        'Resend 500'
      );

      // All three steps were scheduled, not just the one that failed.
      expect(calledIds).toEqual([
        'send-reminder-email',
        'send-reminder-sms',
        'send-reminder-push',
      ]);
      expect(sendSmsMock).toHaveBeenCalledTimes(1);
      expect(sendPushToEmailMock).toHaveBeenCalledTimes(1);
    }
  );

  it(
    'runReminderLegs still runs email+push when the SMS leg returns a soft failure',
    async () => {
      registrationFindUniqueMock.mockResolvedValue({
        phone: '+15551234567',
        smsConsent: false,
      });

      const calledIds: string[] = [];
      const fakeStep: StepRunner = {
        run: async (id, fn) => {
          calledIds.push(id);
          return fn();
        },
      };

      const result = await runReminderLegs(fakeStep, DATA, 15);

      expect(calledIds).toEqual([
        'send-reminder-email',
        'send-reminder-sms',
        'send-reminder-push',
      ]);
      expect(result.email).toEqual({ sent: true, reason: 'ok' });
      expect(result.sms).toEqual({ sent: false, reason: 'no_sms_consent' });
      expect(result.push).toEqual({ attempted: 1, sent: 1, reason: 'ok' });
      expect(sendSmsMock).not.toHaveBeenCalled();
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendPushToEmailMock).toHaveBeenCalledTimes(1);
    }
  );

  it('redacts attendee email when logging an email CommPreference opt-out', async () => {
    const rawEmail = 'ada@example.com';
    commPrefFindUniqueMock.mockImplementation(async (args: unknown) => {
      const a = args as {
        where: {
          email_channel_category: {
            email: string;
            channel: string;
            category: string;
          };
        };
      };
      const key = a.where.email_channel_category;
      if (key.channel === 'email' && key.category === 'event_updates') {
        return { optedIn: false };
      }
      return null;
    });
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const result = await sendReminderEmailLeg(DATA, 15);
      expect(result).toEqual({ sent: false, reason: 'opted_out' });
      const payloads = spy.mock.calls.map((args) =>
        args.map((value) => String(value)).join(' ')
      );
      const line = payloads.find((entry) =>
        entry.includes('skipped — CommPreference opt-out')
      );
      expect(line).toBeDefined();
      const parsed = JSON.parse(line as string) as {
        context?: { email?: string; signupId?: string };
      };
      expect(parsed.context?.email).toBe('a***@example.com');
      expect(parsed.context?.signupId).toBe('signup-1');
      expect(loggedText(spy)).not.toContain(rawEmail);
    } finally {
      spy.mockRestore();
    }
  });

  it('redacts attendee email when logging Resend-unconfigured', async () => {
    const rawEmail = 'ada@example.com';
    isResendConfiguredMock.mockReturnValue(false);
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const result = await sendReminderEmailLeg(DATA, 15);
      expect(result).toEqual({ sent: false, reason: 'resend_unconfigured' });
      const payloads = spy.mock.calls.map((args) =>
        args.map((value) => String(value)).join(' ')
      );
      const line = payloads.find((entry) =>
        entry.includes('Resend not configured')
      );
      expect(line).toBeDefined();
      const parsed = JSON.parse(line as string) as {
        context?: { email?: string };
      };
      expect(parsed.context?.email).toBe('a***@example.com');
      expect(loggedText(spy)).not.toContain(rawEmail);
    } finally {
      spy.mockRestore();
    }
  });

  it('redacts attendee email when logging a push CommPreference opt-out', async () => {
    const rawEmail = 'ada@example.com';
    sendPushToEmailMock.mockResolvedValue({
      attempted: 0,
      sent: 0,
      results: [],
      skippedPreference: true,
    });
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const result = await sendReminderPushLeg(DATA, 15);
      expect(result).toEqual({ attempted: 0, sent: 0, reason: 'opted_out' });
      const payloads = spy.mock.calls.map((args) =>
        args.map((value) => String(value)).join(' ')
      );
      const line = payloads.find((entry) =>
        entry.includes('push skipped — CommPreference opt-out')
      );
      expect(line).toBeDefined();
      const parsed = JSON.parse(line as string) as {
        context?: { email?: string };
      };
      expect(parsed.context?.email).toBe('a***@example.com');
      expect(loggedText(spy)).not.toContain(rawEmail);
    } finally {
      spy.mockRestore();
    }
  });
});
