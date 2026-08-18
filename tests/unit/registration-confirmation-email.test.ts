/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildRegistrationConfirmationEmailContent,
  sendRegistrationConfirmationEmail,
} from '@/lib/registration-confirmation-email';

describe('registration confirmation email (#20)', () => {
  it('includes event name, date, and refund policy link in subject and body', () => {
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Ada',
      lastName: 'Lovelace',
      eventName: 'All Things AI',
      eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
      ticketName: 'General Admission',
      registrationId: 'reg_123',
      refundsUrl: 'https://example.com/refunds',
      confirmationUrl:
        'https://example.com/events/all-things-ai/confirmation?token=abc.sig',
    });

    expect(content.subject).toContain('All Things AI');
    expect(content.html).toContain('All Things AI');
    expect(content.html).toMatch(/September 15, 2026|September 15/);
    expect(content.html).toContain('https://example.com/refunds');
    expect(content.html).toMatch(/refund policy/i);
    expect(content.text).toContain('Refund policy: https://example.com/refunds');
    expect(content.text).toContain('All Things AI');
  });

  it('includes the computed refund/transfer deadline when the event timezone is provided', () => {
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Ada',
      lastName: 'Lovelace',
      eventName: 'All Things AI',
      eventStartDate: new Date('2026-03-27T13:00:00.000Z'),
      eventTimezone: 'America/New_York',
      ticketName: 'General Admission',
      registrationId: 'reg_123',
      refundsUrl: 'https://example.com/refunds',
      confirmationUrl:
        'https://example.com/events/all-things-ai/confirmation?token=abc.sig',
    });

    expect(content.html).toContain('through March 20, 2026');
    expect(content.text).toContain('through March 20, 2026');
  });

  it('sends via the injected transport with an idempotency key', async () => {
    const send = vi.fn().mockResolvedValue({ success: true as const, data: { id: 'email_1' } });

    const result = await sendRegistrationConfirmationEmail({
      to: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      eventName: 'All Things AI',
      eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
      eventSlug: 'all-things-ai',
      registrationId: 'reg_123',
      ticketName: 'General Admission',
      appOrigin: 'https://example.com',
      send,
    });

    expect(result).toEqual({ sent: true });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: expect.stringContaining('All Things AI'),
        html: expect.stringContaining('/refunds'),
        text: expect.stringContaining('Refund policy:'),
        idempotencyKey: 'registration-confirmation:reg_123',
      })
    );
  });

  it('guest confirmation link uses a signed capability token (not bare registrationId)', async () => {
    const prev = {
      CONFIRMATION_TOKEN_SECRET: process.env.CONFIRMATION_TOKEN_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
      CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
    };
    process.env.CONFIRMATION_TOKEN_SECRET = 'test-confirmation-secret-for-email';
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.CLERK_SECRET_KEY;

    try {
      const send = vi
        .fn()
        .mockResolvedValue({ success: true as const, data: { id: 'email_2' } });

      await sendRegistrationConfirmationEmail({
        to: 'guest@example.com',
        firstName: 'Guest',
        lastName: 'Buyer',
        eventName: 'All Things AI',
        eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
        eventSlug: 'all-things-ai',
        registrationId: 'reg_guest_99',
        ticketName: 'GA',
        appOrigin: 'https://example.com',
        send,
      });

      expect(send).toHaveBeenCalledTimes(1);
      const payload = send.mock.calls[0][0] as {
        html: string;
        text: string;
      };
      // Must carry signed token query param for guest capability
      expect(payload.html).toMatch(
        /\/events\/all-things-ai\/confirmation\?token=/
      );
      expect(payload.text).toMatch(
        /\/events\/all-things-ai\/confirmation\?token=/
      );
      // Must NOT fall back to bare registrationId capability (guests break)
      expect(payload.html).not.toMatch(/registrationId=reg_guest_99/);
      expect(payload.text).not.toMatch(/registrationId=reg_guest_99/);
    } finally {
      if (prev.CONFIRMATION_TOKEN_SECRET === undefined) {
        delete process.env.CONFIRMATION_TOKEN_SECRET;
      } else {
        process.env.CONFIRMATION_TOKEN_SECRET = prev.CONFIRMATION_TOKEN_SECRET;
      }
      if (prev.NEXTAUTH_SECRET !== undefined) {
        process.env.NEXTAUTH_SECRET = prev.NEXTAUTH_SECRET;
      }
      if (prev.CLERK_SECRET_KEY !== undefined) {
        process.env.CLERK_SECRET_KEY = prev.CLERK_SECRET_KEY;
      }
    }
  });

  it('renders event date and deadline in the EVENT timezone, on any host (#1129)', () => {
    // 2026-03-15T22:00Z is 15 March in UTC, 15 March in America/New_York, and
    // 16 March in Pacific/Auckland. Asserting 16 March therefore passes ONLY
    // if the event timezone is used — the previous version of this test used
    // New York and silently passed on a New-York host even with the bug back,
    // because vitest.config.ts does not pin TZ.
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Ada',
      lastName: 'Lovelace',
      eventName: 'Antipodean Summit',
      eventStartDate: new Date('2026-03-15T22:00:00.000Z'),
      eventTimezone: 'Pacific/Auckland',
      ticketName: 'General Admission',
      registrationId: 'reg-tz-1',
      refundsUrl: 'https://example.test/refunds',
      confirmationUrl: 'https://example.test/confirm',
    });

    expect(content.html).toContain('March 16, 2026');
    expect(content.text).toContain('March 16, 2026');
    // The naive server-local rendering would say 15 March on both UTC and
    // America/New_York hosts; it must appear nowhere.
    expect(content.html).not.toContain('March 15, 2026');
    // Deadline is one week before the event-local date: 9 March.
    expect(content.html).toContain('through March 9, 2026');
  });
});
