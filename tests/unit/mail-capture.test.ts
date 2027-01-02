/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const delivery = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: delivery.send };
  },
}));

vi.mock('@/lib/resend-rate-limit', () => ({
  waitForResendSendSlot: vi.fn().mockResolvedValue(undefined),
}));

import { sendRegistrationConfirmationEmail } from '@/lib/registration-confirmation-email';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { deliverSponsorPass } from '@/lib/services/sponsor-pass-delivery';
import {
  listCapturedMail,
  resetCapturedMailForTests,
  resolveMailDeliveryPolicy,
} from '@/lib/mail-capture';

const FROM = 'Conference OS <support@example-mail.org>';
const REAL_RECIPIENT = 'attendee@example.com';

function stubNonProduction(overrides: Record<string, string | undefined> = {}) {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('RESEND_API_KEY', 'test-key');
  vi.stubEnv('RESEND_FROM_EMAIL', FROM);
  vi.stubEnv('MAIL_CAPTURE_MODE', '');
  vi.stubEnv('MAIL_CAPTURE_TO', '');
  for (const [key, value] of Object.entries(overrides)) {
    vi.stubEnv(key, value);
  }
}

beforeEach(() => {
  resetCapturedMailForTests();
  delivery.send.mockReset();
  delivery.send.mockResolvedValue({ data: { id: 'provider-1' }, error: null });
});

afterEach(() => {
  resetCapturedMailForTests();
  vi.unstubAllEnvs();
});

describe('non-production mail capture policy', () => {
  it('requires capture whenever the runtime is not production', () => {
    expect(resolveMailDeliveryPolicy({ VERCEL_ENV: 'preview' })).toEqual({ action: 'fail_closed' });
    expect(resolveMailDeliveryPolicy({ VERCEL_ENV: 'development' })).toEqual({ action: 'fail_closed' });
    expect(resolveMailDeliveryPolicy({})).toEqual({ action: 'fail_closed' });
    expect(resolveMailDeliveryPolicy({ VERCEL_ENV: 'production' })).toEqual({ action: 'send' });
  });

  it('delivers on self-hosted production markers that never set VERCEL_ENV', () => {
    expect(resolveMailDeliveryPolicy({ NEXT_PUBLIC_APP_ENV: 'production' })).toEqual({ action: 'send' });
    expect(resolveMailDeliveryPolicy({ NODE_ENV: 'production' })).toEqual({ action: 'send' });
  });

  it('still requires capture on Vercel preview even when NODE_ENV is production', () => {
    expect(
      resolveMailDeliveryPolicy({ NODE_ENV: 'production', VERCEL_ENV: 'preview' })
    ).toEqual({ action: 'fail_closed' });
    expect(
      resolveMailDeliveryPolicy({ NODE_ENV: 'production', VERCEL_ENV: 'development' })
    ).toEqual({ action: 'fail_closed' });
  });

  it('honors explicit MAIL_CAPTURE_MODE=capture even in production', () => {
    expect(
      resolveMailDeliveryPolicy({ VERCEL_ENV: 'production', MAIL_CAPTURE_MODE: 'capture' })
    ).toEqual({ action: 'capture' });
  });

  it('fails closed when MAIL_CAPTURE_MODE is set to an unknown value', () => {
    expect(
      resolveMailDeliveryPolicy({ VERCEL_ENV: 'production', MAIL_CAPTURE_MODE: 'caputre' })
    ).toEqual({ action: 'fail_closed' });
    expect(
      resolveMailDeliveryPolicy({ VERCEL_ENV: 'preview', MAIL_CAPTURE_MODE: 'redirect' })
    ).toEqual({ action: 'fail_closed' });
  });

  it('redirects only to a single allowlisted MAIL_CAPTURE_TO mailbox', () => {
    expect(
      resolveMailDeliveryPolicy({
        VERCEL_ENV: 'preview',
        MAIL_CAPTURE_TO: 'sink@example-mail.org',
      })
    ).toEqual({ action: 'redirect', redirectTo: 'sink@example-mail.org' });
    expect(
      resolveMailDeliveryPolicy({
        VERCEL_ENV: 'preview',
        MAIL_CAPTURE_TO: 'not-an-email',
      })
    ).toEqual({ action: 'fail_closed' });
    expect(
      resolveMailDeliveryPolicy({
        VERCEL_ENV: 'preview',
        MAIL_CAPTURE_TO: 'sink@-example.com',
      })
    ).toEqual({ action: 'fail_closed' });
  });
});

describe('readiness follows the same policy as default-sender delivery', () => {
  it.each([
    ['preview without sink', { VERCEL_ENV: 'preview' }, false],
    ['preview invalid redirect', { VERCEL_ENV: 'preview', MAIL_CAPTURE_TO: 'bad-address' }, false],
    ['local without sink', { VERCEL_ENV: undefined }, false],
    ['production typo', { VERCEL_ENV: 'production', MAIL_CAPTURE_MODE: 'caputre' }, false],
    ['preview typo', { MAIL_CAPTURE_MODE: 'redirect', MAIL_CAPTURE_TO: 'sink@example-mail.org' }, false],
    ['capture without key or sender', { MAIL_CAPTURE_MODE: 'capture', RESEND_API_KEY: '', RESEND_FROM_EMAIL: '' }, true],
    ['production capture', { VERCEL_ENV: 'production', MAIL_CAPTURE_MODE: 'capture' }, true],
    ['valid redirect', { MAIL_CAPTURE_TO: 'sink@example-mail.org' }, true],
    ['redirect without key', { MAIL_CAPTURE_TO: 'sink@example-mail.org', RESEND_API_KEY: '' }, false],
    ['production delivery', { VERCEL_ENV: 'production' }, true],
    ['self-hosted app env production', { VERCEL_ENV: undefined, NEXT_PUBLIC_APP_ENV: 'production' }, true],
    ['self-hosted node production', { VERCEL_ENV: undefined, NODE_ENV: 'production' }, true],
    ['production no sender', { VERCEL_ENV: 'production', RESEND_FROM_EMAIL: '' }, false],
  ] as const)('%s', async (_label, overrides, expected) => {
    stubNonProduction(overrides);
    expect(isResendConfigured()).toBe(expected);
    const result = await sendEmail({ to: REAL_RECIPIENT, subject: 'Synthetic', html: '<p>Hi</p>' });
    expect(result.success).toBe(expected);
    const policy = resolveMailDeliveryPolicy();
    expect(delivery.send).toHaveBeenCalledTimes(
      expected && (policy.action === 'send' || policy.action === 'redirect') ? 1 : 0
    );
    expect(listCapturedMail()).toHaveLength(
      expected && (policy.action === 'capture' || policy.action === 'redirect') ? 1 : 0
    );
  });
});

describe('non-production sendEmail sink', () => {
  it('fails closed outside production when neither capture nor redirect is configured', async () => {
    stubNonProduction();
    await expect(
      sendEmail({ to: REAL_RECIPIENT, subject: 'Registration confirmed', html: '<p>Hi</p>' })
    ).resolves.toMatchObject({ success: false, skipped: true, captured: false });
    expect(delivery.send).not.toHaveBeenCalled();
    expect(listCapturedMail()).toEqual([]);
  });

  it('does not treat a missing-key skip as a capture', async () => {
    stubNonProduction({ RESEND_API_KEY: '', MAIL_CAPTURE_TO: 'sink@example-mail.org' });
    const result = await sendEmail({
      to: REAL_RECIPIENT,
      subject: 'Registration confirmed',
      html: '<p>Hi</p>',
    });
    expect(result).toMatchObject({ success: false, skipped: true });
    expect(result).not.toMatchObject({ captured: true });
    expect(listCapturedMail()).toEqual([]);
    expect(delivery.send).not.toHaveBeenCalled();
  });

  it.each([
    ['registration confirmation', 'Registration confirmed — Example Conf', REAL_RECIPIENT],
    ['ticket and QR confirmation', 'Your Example Conf ticket is confirmed', 'holder@example.com'],
    ['refund notice', 'Your Example Conf refund is complete', 'buyer@example.com'],
    ['cancellation notice', 'Your Example Conf registration was cancelled', 'buyer@example.com'],
    ['speaker mail', 'Your Example Conf proposal was accepted', 'speaker@example.com'],
    ['sponsor mail', 'Your complimentary event pass', 'sponsor@example.com'],
  ] as const)('captures %s without a provider send', async (_label, subject, to) => {
    stubNonProduction({ MAIL_CAPTURE_MODE: 'capture' });
    const result = await sendEmail({
      to,
      cc: 'cc-real@example.com',
      subject,
      html: `<p>${subject}</p>`,
      text: subject,
    });
    expect(result).toMatchObject({ success: true, captured: true });
    expect(delivery.send).not.toHaveBeenCalled();
    expect(listCapturedMail()).toEqual([
      expect.objectContaining({
        mode: 'capture',
        to: [to],
        cc: ['cc-real@example.com'],
        deliveredTo: [],
        subject,
      }),
    ]);
  });

  it('captures registration confirmation through the real confirmation sender', async () => {
    stubNonProduction({
      MAIL_CAPTURE_MODE: 'capture',
      RESEND_API_KEY: '',
      NEXTAUTH_SECRET: 'test-only-mail-capture-signing-secret',
    });
    await expect(
      sendRegistrationConfirmationEmail({
        to: REAL_RECIPIENT,
        firstName: 'Alex',
        lastName: 'Rivera',
        eventName: 'Example Conf',
        eventStartDate: new Date('2027-03-01T00:00:00.000Z'),
        eventSlug: 'example-conf',
        registrationId: 'reg-1',
        ticketName: 'General Admission',
        appOrigin: 'https://example.test',
      })
    ).resolves.toEqual({ sent: true });
    expect(delivery.send).not.toHaveBeenCalled();
    expect(listCapturedMail()[0]).toMatchObject({
      to: [REAL_RECIPIENT],
      subject: 'Registration confirmed — Example Conf',
    });
  });

  it('captures sponsor pass mail without delivering to the sponsor', async () => {
    stubNonProduction({
      MAIL_CAPTURE_MODE: 'capture',
      NEXT_PUBLIC_APP_URL: 'https://preview.example.test',
      VERCEL_URL: 'preview.example.test',
    });
    const path = '/events/example/sponsor-claim/' + 'x'.repeat(43);
    await expect(
      deliverSponsorPass({
        email: 'sponsor@example.com',
        path,
        beforeProviderSend: async () => true,
      })
    ).resolves.toBe(true);
    expect(delivery.send).not.toHaveBeenCalled();
    expect(listCapturedMail()[0]).toMatchObject({
      to: ['sponsor@example.com'],
      subject: 'Your complimentary event pass',
    });
  });

  it('redirects every recipient to MAIL_CAPTURE_TO and never the original mailbox', async () => {
    stubNonProduction({ MAIL_CAPTURE_TO: 'sink@example-mail.org' });
    await expect(
      sendEmail({
        to: [REAL_RECIPIENT, 'other@example.com'],
        cc: 'cc-real@example.com',
        subject: 'Your Example Conf ticket is confirmed',
        html: '<p>QR credential</p>',
      })
    ).resolves.toMatchObject({ success: true, data: { id: 'provider-1' } });
    expect(delivery.send).toHaveBeenCalledTimes(1);
    expect(delivery.send.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        to: 'sink@example-mail.org',
        subject: 'Your Example Conf ticket is confirmed',
      })
    );
    expect(delivery.send.mock.calls[0]?.[0]).not.toHaveProperty('cc');
    expect(JSON.stringify(delivery.send.mock.calls[0]?.[0])).not.toContain(REAL_RECIPIENT);
    expect(JSON.stringify(delivery.send.mock.calls[0]?.[0])).not.toContain('cc-real@example.com');
    expect(listCapturedMail()[0]).toMatchObject({
      mode: 'redirect',
      to: [REAL_RECIPIENT, 'other@example.com'],
      cc: ['cc-real@example.com'],
      deliveredTo: ['sink@example-mail.org'],
    });
  });

  it('still delivers to the original recipient in production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('MAIL_CAPTURE_MODE', '');
    vi.stubEnv('MAIL_CAPTURE_TO', '');
    vi.stubEnv('RESEND_API_KEY', 'test-key');
    vi.stubEnv('RESEND_FROM_EMAIL', FROM);
    await expect(
      sendEmail({ to: REAL_RECIPIENT, subject: 'Registration confirmed', html: '<p>Hi</p>' })
    ).resolves.toEqual({ success: true, data: { id: 'provider-1' } });
    expect(delivery.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: REAL_RECIPIENT }),
      { idempotencyKey: undefined }
    );
    expect(listCapturedMail()).toEqual([]);
  });

  it('delivers to the original recipient on self-hosted production', async () => {
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('NEXT_PUBLIC_APP_ENV', 'production');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MAIL_CAPTURE_MODE', '');
    vi.stubEnv('MAIL_CAPTURE_TO', '');
    vi.stubEnv('RESEND_API_KEY', 'test-key');
    vi.stubEnv('RESEND_FROM_EMAIL', FROM);
    await expect(
      sendEmail({ to: REAL_RECIPIENT, subject: 'Registration confirmed', html: '<p>Hi</p>' })
    ).resolves.toEqual({ success: true, data: { id: 'provider-1' } });
    expect(delivery.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: REAL_RECIPIENT }),
      { idempotencyKey: undefined }
    );
    expect(listCapturedMail()).toEqual([]);
  });
});
