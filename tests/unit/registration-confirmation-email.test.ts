/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildRegistrationConfirmationEmailContent,
  sendRegistrationConfirmationEmail,
  sendRegistrationRecoveryEmail,
} from '@/lib/registration-confirmation-email';
import { verifyConfirmationToken } from '@/lib/confirmation-token';

describe('registration confirmation email (#20)', () => {
  it.each(['confirmation', 'recovery'])('issues a %s email link for the current holder generation', async (kind) => {
    const send = vi.fn().mockResolvedValue({ success: true });
    const input = {
      to: 'holder@example.com', firstName: 'Current', lastName: 'Holder',
      eventName: 'Event', eventSlug: 'event', registrationId: 'reg',
      transferCount: 2, appOrigin: 'https://example.com', send,
    };
    if (kind === 'confirmation') {
      await sendRegistrationConfirmationEmail({ ...input, eventStartDate: new Date('2027-03-01'), ticketName: 'Pass' });
    } else {
      await sendRegistrationRecoveryEmail({ ...input, windowStart: 1 });
    }
    const text = send.mock.calls[0][0].text as string;
    const token = text.match(/confirmation\?token=([^\s]+)/)![1];
    expect(verifyConfirmationToken(token, 'event')).toMatchObject({ rid: 'reg', tc: 2 });
  });

  it('includes event name, date, and refund policy link in subject and body', () => {
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Alex',
      lastName: 'Rivera',
      eventName: 'Example Conf',
      eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
      ticketName: 'General Admission',
      registrationId: 'reg_123',
      refundsUrl: 'https://example.com/refunds',
      confirmationUrl:
        'https://example.com/events/example-conf/confirmation?token=abc.sig',
    });

    expect(content.subject).toContain('Example Conf');
    expect(content.html).toContain('Example Conf');
    expect(content.html).toMatch(/September 15, 2026|September 15/);
    expect(content.html).toContain('https://example.com/refunds');
    expect(content.html).toMatch(/refund policy/i);
    expect(content.text).toContain('Refund policy: https://example.com/refunds');
    expect(content.text).toContain('Example Conf');
  });

  it('includes the computed refund/transfer deadline when the event timezone is provided', () => {
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Alex',
      lastName: 'Rivera',
      eventName: 'Example Conf',
      eventStartDate: new Date('2026-03-27T13:00:00.000Z'),
      eventTimezone: 'America/New_York',
      ticketName: 'General Admission',
      registrationId: 'reg_123',
      refundsUrl: 'https://example.com/refunds',
      confirmationUrl:
        'https://example.com/events/example-conf/confirmation?token=abc.sig',
    });

    expect(content.html).toContain('through March 20, 2026');
    expect(content.text).toContain('through March 20, 2026');
  });

  it('sends via the injected transport with an idempotency key', async () => {
    const send = vi.fn().mockResolvedValue({ success: true as const, data: { id: 'email_1' } });

    const result = await sendRegistrationConfirmationEmail({
      to: 'ada@example.com',
      firstName: 'Alex',
      lastName: 'Rivera',
      eventName: 'Example Conf',
      eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
      eventSlug: 'example-conf',
      registrationId: 'reg_123',
      ticketName: 'General Admission',
      appOrigin: 'https://example.com',
      send,
    });

    expect(result).toEqual({ sent: true });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: expect.stringContaining('Example Conf'),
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
        eventName: 'Example Conf',
        eventStartDate: new Date('2026-09-15T14:00:00.000Z'),
        eventSlug: 'example-conf',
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
        /\/events\/example-conf\/confirmation\?token=/
      );
      expect(payload.text).toMatch(
        /\/events\/example-conf\/confirmation\?token=/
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

  it('states the event date and the deadline in the same timezone across a UTC midnight (#1129)', () => {
    // 2026-03-16T03:00Z is 15 March in New York and 16 March in UTC. With the
    // event date rendered server-local and the deadline event-local, the pair
    // read as an eight-day window; both must be event-local.
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Alex',
      lastName: 'Rivera',
      eventName: 'Cross Midnight Summit',
      eventStartDate: new Date('2026-03-16T03:00:00.000Z'),
      eventTimezone: 'America/New_York',
      ticketName: 'General Admission',
      registrationId: 'reg-tz-1',
      refundsUrl: 'https://example.test/refunds',
      confirmationUrl: 'https://example.test/confirm',
    });

    expect(content.html).toContain('March 15, 2026');
    expect(content.text).toContain('March 15, 2026');
    expect(content.html).toContain('through March 8, 2026');
    expect(content.html).not.toContain('March 16, 2026');
  });

  it('renders event date and deadline in the EVENT timezone under the pinned UTC suite TZ (#1129)', () => {
    // Suite TZ is pinned to UTC in vitest.config.ts (#1406). Under that pin,
    // 2026-03-15T22:00Z is 15 March server-local, so asserting 16 March for
    // Pacific/Auckland only passes if the event timezone is used. This does
    // not claim host-independence on its own — the pin does that for the
    // whole suite.
    const content = buildRegistrationConfirmationEmailContent({
      firstName: 'Alex',
      lastName: 'Rivera',
      eventName: 'Antipodean Summit',
      eventStartDate: new Date('2026-03-15T22:00:00.000Z'),
      eventTimezone: 'Pacific/Auckland',
      ticketName: 'General Admission',
      registrationId: 'reg-tz-auckland',
      refundsUrl: 'https://example.test/refunds',
      confirmationUrl: 'https://example.test/confirm',
    });

    expect(content.html).toContain('March 16, 2026');
    expect(content.text).toContain('March 16, 2026');
    // Naive server-local format() under the UTC pin would say 15 March.
    expect(content.html).not.toContain('March 15, 2026');
    // Deadline is one week before the event-local date: 9 March.
    expect(content.html).toContain('through March 9, 2026');
  });
});

describe('suite timezone pin (#1406)', () => {
  it('pins TZ to UTC in vitest.config.ts so host zone cannot make date tests vacuous', () => {
    const config = readFileSync(resolve('vitest.config.ts'), 'utf8');
    // A UTC host would still have offset 0 if the pin were removed, so the
    // config itself must name the pin. Runtime asserts catch a pin that is
    // written but not applied to the worker.
    expect(config).toMatch(/TZ:\s*['"]UTC['"]/);
    expect(process.env.TZ).toBe('UTC');
    expect(new Date('2026-03-15T22:00:00.000Z').getTimezoneOffset()).toBe(0);
  });
});
