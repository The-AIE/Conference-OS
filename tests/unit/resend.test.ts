/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  findUnique: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({ id: "message-1" }),
  waitForResendSendSlot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/db', () => ({ prisma: { supportCaseMessage: { findUnique: mocks.findUnique, create: mocks.create } } }));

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
const originalFromEmail = process.env.RESEND_FROM_EMAIL;

beforeEach(() => {
  process.env.RESEND_FROM_EMAIL = "Conference OS <support@example.org>";
  mocks.create.mockClear();
  mocks.send.mockReset();
  mocks.waitForResendSendSlot.mockReset();
  mocks.waitForResendSendSlot.mockResolvedValue(undefined);
});

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
  else process.env.RESEND_FROM_EMAIL = originalFromEmail;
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

  it('refuses keyed delivery without a usable configured sender', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    for (const sender of [undefined, '', '  ', 'Conference OS <noreply@example.invalid>', 'bad-address']) {
      if (sender === undefined) delete process.env.RESEND_FROM_EMAIL;
      else process.env.RESEND_FROM_EMAIL = sender;
      expect(isResendConfigured()).toBe(false);
      await expect(sendEmail({ to: 'attendee@example.com', subject: 'Update', html: '<p>Update</p>' }))
        .resolves.toEqual({ success: false, skipped: true, error: 'Email is not configured', code: 'ERR_EMAIL_001' });
    }
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.waitForResendSendSlot).not.toHaveBeenCalled();
  });

  it('records the exact auto-ack sender for empty queue and event addresses', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    mocks.send.mockResolvedValue({ data: { id: 'email-ack' }, error: null });
    const { sendSupportAutoAck } = await import('@/lib/support/auto-ack');
    for (const address of [null, '', '  ']) {
      const result = await sendSupportAutoAck({
        caseId: 'case-1', caseNumber: 1, eventId: 'event-1', eventName: 'Example', queueName: 'Help',
        queueInboundAddress: address, eventSupportEmail: address, toEmail: 'attendee@example.com',
        subject: 'Help', inReplyToMessageId: 'inbound-1', autoAckEnabled: true,
        autoAckTemplate: 'Thank you.', isNewCase: true,
      });
      expect(result.sent).toBe(true);
      expect(mocks.send.mock.lastCall?.[0].from).toBe('Conference OS <support@example.org>');
      expect(mocks.create.mock.lastCall?.[0].data.fromEmail).toBe("support@example.org");
    }
  });


  it.each(["queue", "event", "default"] as const)("stores only the normalized mailbox for %s senders", async (source) => {
    process.env.RESEND_API_KEY = "test-key";
    mocks.send.mockResolvedValue({ data: { id: "email-ack" }, error: null });
    const { sendSupportAutoAck } = await import("@/lib/support/auto-ack");
    for (const address of ["support@example.org", "  SuPPort@EXAMPLE.ORG  ", "  Example Support < SuPPort@EXAMPLE.ORG >  "]) {
      mocks.send.mockClear();
      mocks.create.mockClear();
      process.env.RESEND_FROM_EMAIL = source === "default" ? address : "fallback@example.org";
      const result = await sendSupportAutoAck({
        caseId: "case-1", caseNumber: 1, eventId: "event-1", eventName: "Example", queueName: "Help",
        queueInboundAddress: source === "queue" ? address : null,
        eventSupportEmail: source === "event" ? address : source === "queue" ? "other@example.org" : null,
        toEmail: "attendee@example.com", subject: "Help", inReplyToMessageId: "inbound-1",
        autoAckEnabled: true, autoAckTemplate: "Thank you.", isNewCase: true,
      });
      expect(result).toEqual({ sent: true, messageId: "support-auto-ack/case-1" });
      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(mocks.send.mock.lastCall?.[0].from).toBe(source === "default" || address.includes("<") ? address.trim() : `Example Support <${address.trim()}>`);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.create.mock.lastCall?.[0].data.fromEmail).toBe("support@example.org");
    }
  });

  it.each(["queue", "event", "default"] as const)("refuses invalid %s auto-ack senders without sending or storing", async (source) => {
    process.env.RESEND_API_KEY = "test-key";
    mocks.send.mockResolvedValue({ data: { id: "email-ack" }, error: null });
    const { sendSupportAutoAck } = await import("@/lib/support/auto-ack");
    for (const address of ["bad-address", "a..b@example.org", "Support <a@example.invalid>"]) {
      process.env.RESEND_FROM_EMAIL = source === "default" ? address : "fallback@example.org";
      const result = await sendSupportAutoAck({
        caseId: "case-1", caseNumber: 1, eventId: "event-1", eventName: "Example", queueName: "Help",
        queueInboundAddress: source === "queue" ? address : null,
        eventSupportEmail: source === "event" ? address : null,
        toEmail: "attendee@example.com", subject: "Help", inReplyToMessageId: "inbound-1",
        autoAckEnabled: true, autoAckTemplate: "Thank you.", isNewCase: true,
      });
      expect(result).toEqual({ sent: false, reason: "resend_unconfigured" });
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    }
  });

  it('uses RESEND_FROM_EMAIL when set', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    process.env.RESEND_FROM_EMAIL = '  Conference OS <support@example.org>  ';
    mocks.send.mockResolvedValue({ data: { id: 'email-5' }, error: null });

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
    });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Conference OS <support@example.org>',
      }),
      { idempotencyKey: undefined }
    );
  });

  it('lets an explicit from argument override RESEND_FROM_EMAIL', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    process.env.RESEND_FROM_EMAIL = 'Conference OS <support@example.org>';
    mocks.send.mockResolvedValue({ data: { id: 'email-6' }, error: null });

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
      from: 'Events <events@example.com>',
    });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Events <events@example.com>',
      }),
      { idempotencyKey: undefined }
    );
  });
});
