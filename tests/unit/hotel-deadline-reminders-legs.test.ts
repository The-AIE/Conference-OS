/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9 — the opted-in gate for hotel booking-deadline reminders. Mirrors
 * session-reminders-legs.test.ts: `canSend` runs for real against a mocked
 * `prisma.commPreference`, so this proves the actual CommPreference
 * email × event_updates opt-out is enforced, not just that some mock was
 * called.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import {
  sendHotelDeadlineReminderEmail,
  type HotelReminderNotifyInput,
} from '@/inngest/hotel-deadline-reminders';

vi.mock('@/lib/db', () => ({
  prisma: {
    commPreference: {
      findUnique: vi.fn(async () => null),
    },
  },
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: vi.fn(() => true),
  sendEmail: vi.fn(async () => ({ success: true })),
}));

type MockedPrisma = {
  commPreference: {
    findUnique: (args: unknown) => Promise<{ optedIn: boolean } | null>;
  };
};

const mockedPrisma = prisma as unknown as MockedPrisma;
const commPrefFindUniqueMock = vi.mocked(mockedPrisma.commPreference.findUnique);
const sendEmailMock = vi.mocked(sendEmail);

const INPUT: HotelReminderNotifyInput = {
  eventId: 'event-1',
  eventSlug: 'devconf',
  eventName: 'DevConf',
  hotelId: 'hotel-1',
  hotelName: 'Marriott Marquis',
  rate: '$189/night',
  bookingDeadline: '2026-09-30',
  bookingUrl: 'https://example.com/book',
  daysBefore: 7,
  registrationId: 'reg-1',
  email: 'Ada@Example.com',
  attendeeName: 'Ada Lovelace',
};

describe('sendHotelDeadlineReminderEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commPrefFindUniqueMock.mockResolvedValue(null); // default: no row = opted in
    sendEmailMock.mockResolvedValue({ success: true } as never);
  });

  it('sends when the recipient has no CommPreference row (default opted-in)', async () => {
    const result = await sendHotelDeadlineReminderEmail(INPUT);
    expect(result).toEqual({ sent: true, reason: 'ok' });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const call = sendEmailMock.mock.calls[0][0];
    expect(call.to).toBe('ada@example.com'); // normalized
    expect(call.idempotencyKey).toContain('hotel-1');
    expect(call.idempotencyKey).toContain('reg-1');
  });

  it('sends when the recipient explicitly opted in', async () => {
    commPrefFindUniqueMock.mockResolvedValue({ optedIn: true });
    const result = await sendHotelDeadlineReminderEmail(INPUT);
    expect(result).toEqual({ sent: true, reason: 'ok' });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT send when the recipient opted out of event_updates email', async () => {
    commPrefFindUniqueMock.mockResolvedValue({ optedIn: false });
    const result = await sendHotelDeadlineReminderEmail(INPUT);
    expect(result).toEqual({ sent: false, reason: 'opted_out' });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('does not send when there is no email on the registration', async () => {
    const result = await sendHotelDeadlineReminderEmail({ ...INPUT, email: '  ' });
    expect(result).toEqual({ sent: false, reason: 'no_email' });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('reports resend_unconfigured and does not send when Resend has no key', async () => {
    const { isResendConfigured } = await import('@/lib/resend');
    vi.mocked(isResendConfigured).mockReturnValueOnce(false);
    const result = await sendHotelDeadlineReminderEmail(INPUT);
    expect(result).toEqual({ sent: false, reason: 'resend_unconfigured' });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('reports send_failed (does not throw) when the provider call fails', async () => {
    sendEmailMock.mockResolvedValueOnce({ success: false, error: 'boom' } as never);
    const result = await sendHotelDeadlineReminderEmail(INPUT);
    expect(result).toEqual({ sent: false, reason: 'send_failed' });
  });
});
