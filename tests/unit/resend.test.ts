/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  waitForResendSendSlot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send };
  },
}));

vi.mock('@/lib/resend-rate-limit', () => ({
  waitForResendSendSlot: mocks.waitForResendSendSlot,
}));

import { isResendConfigured, sendEmail } from '@/lib/resend';

const originalApiKey = process.env.RESEND_API_KEY;

beforeEach(() => {
  mocks.send.mockReset();
  mocks.waitForResendSendSlot.mockReset();
  mocks.waitForResendSendSlot.mockResolvedValue(undefined);
});

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
});

describe('Resend email adapter', () => {
  it('degrades gracefully and never reports a skipped send as successful', async () => {
    delete process.env.RESEND_API_KEY;
    expect(isResendConfigured()).toBe(false);
    await expect(
      sendEmail({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
      })
    ).resolves.toEqual({
      success: false,
      skipped: true,
      error: 'Email is not configured',
      code: 'ERR_EMAIL_001',
    });
  });

  it('forwards a caller-provided idempotency key to Resend', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null });

    await expect(
      sendEmail({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
        text: 'Update',
        idempotencyKey: 'cfp-confirmation-request-1',
      })
    ).resolves.toEqual({ success: true, data: { id: 'email-1' } });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
        text: 'Update',
      }),
      { idempotencyKey: 'cfp-confirmation-request-1' }
    );
  });

  it('forwards replyTo when provided and omits it when unset', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    mocks.send.mockResolvedValue({ data: { id: 'email-2' }, error: null });

    await sendEmail({
      to: 'vendor@example.com',
      subject: 'Vendor update',
      html: '<p>Hi</p>',
      replyTo: 'vendors@example.com',
    });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'vendor@example.com',
        replyTo: 'vendors@example.com',
      }),
      { idempotencyKey: undefined }
    );

    mocks.send.mockClear();
    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
    });
    const payload = mocks.send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('replyTo');
  });

  it('waits for a shared send slot before calling Resend.emails.send', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    const order: string[] = [];
    mocks.waitForResendSendSlot.mockImplementation(async () => {
      order.push('pacer');
    });
    mocks.send.mockImplementation(async () => {
      order.push('send');
      return { data: { id: 'email-3' }, error: null };
    });

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
    });

    expect(order).toEqual(['pacer', 'send']);
    expect(mocks.waitForResendSendSlot).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a send slot when the API key is missing', async () => {
    delete process.env.RESEND_API_KEY;

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
    });

    expect(mocks.waitForResendSendSlot).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
