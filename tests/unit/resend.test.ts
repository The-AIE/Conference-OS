/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type * as LoggerModule from "@/lib/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  error: vi.fn(),
  send: vi.fn(),
  findUnique: vi.fn().mockResolvedValue(null),
  findCase: vi.fn(), transaction: vi.fn(),
  create: vi.fn().mockResolvedValue({ id: "message-1" }),
  waitForResendSendSlot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/logger", async (original) => ({ ...await original<typeof LoggerModule>(), createLogger: () => ({ error: mocks.error }) }));

vi.mock('@/lib/db', () => ({ prisma: {
  supportCaseMessage: { findUnique: mocks.findUnique, create: mocks.create },
  supportCase: { findFirst: mocks.findCase }, supportCaseParticipant: { findMany: vi.fn().mockResolvedValue([]) },
  supportQueue: { findMany: vi.fn().mockResolvedValue([]) }, event: { findUnique: vi.fn().mockResolvedValue(null) },
  $transaction: mocks.transaction,
} })); vi.mock('node:crypto', async (original) => ({ ...await original<typeof import('node:crypto')>(), randomBytes: () => Buffer.alloc(8, 1) }));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send };
  },
}));

vi.mock('@/lib/resend-rate-limit', () => ({
  waitForResendSendSlot: mocks.waitForResendSendSlot,
}));

import { isResendConfigured, resolveBroadcastFrom, sendEmail } from '@/lib/resend'; const ackInput = {
  caseId: 'case-1', caseNumber: 1, eventId: 'event-1', eventName: 'Example', queueName: 'Help',
  eventSupportEmail: null, toEmail: 'attendee@example.com', subject: 'Help', inReplyToMessageId: 'inbound-1',
  autoAckEnabled: true, autoAckTemplate: 'Thank you.', isNewCase: true,
};

const originalApiKey = process.env.RESEND_API_KEY;
const originalFromEmail = process.env.RESEND_FROM_EMAIL;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalCaptureMode = process.env.MAIL_CAPTURE_MODE;
const originalCaptureTo = process.env.MAIL_CAPTURE_TO;

beforeEach(() => {
  process.env.VERCEL_ENV = 'production';
  process.env.MAIL_CAPTURE_MODE = '';
  process.env.MAIL_CAPTURE_TO = '';
  process.env.RESEND_FROM_EMAIL = "Conference OS <support@example-mail.org>"; mocks.create.mockClear();
  mocks.send.mockReset();
  mocks.waitForResendSendSlot.mockReset();
  mocks.waitForResendSendSlot.mockResolvedValue(undefined);
});

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
  else process.env.RESEND_FROM_EMAIL = originalFromEmail;
  if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnv;
  if (originalCaptureMode === undefined) delete process.env.MAIL_CAPTURE_MODE;
  else process.env.MAIL_CAPTURE_MODE = originalCaptureMode;
  if (originalCaptureTo === undefined) delete process.env.MAIL_CAPTURE_TO;
  else process.env.MAIL_CAPTURE_TO = originalCaptureTo;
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

  it('rechecks the caller after the send-slot wait and skips a closed send', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    const order: string[] = [];
    mocks.waitForResendSendSlot.mockImplementation(async () => {
      order.push('slot');
    });

    await expect(
      sendEmail({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
        beforeProviderSend: async () => {
          order.push('check');
          return false;
        },
      }),
    ).resolves.toMatchObject({ success: false, skipped: true, closed: true });
    expect(order).toEqual(['slot', 'check']);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps a failed pre-send recheck retryable and does not call the provider', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null });

    await expect(
      sendEmail({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
        beforeProviderSend: async () => {
          throw new Error('recheck unavailable');
        },
      }),
    ).resolves.toMatchObject({ success: false, skipped: true });
    const result = await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
      beforeProviderSend: async () => {
        throw new Error('recheck unavailable');
      },
    });
    expect(result).toMatchObject({ success: false, skipped: true });
    expect(result).not.toMatchObject({ closed: true });
    expect(mocks.send).not.toHaveBeenCalled();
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
      else process.env.RESEND_FROM_EMAIL = sender; expect(isResendConfigured()).toBe(false); await expect(sendEmail({ to: 'attendee@example.com', subject: 'Update', html: '<p>Update</p>' }))
        .resolves.toEqual({ success: false, skipped: true, error: 'Email is not configured', code: 'ERR_EMAIL_001' });
    } expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.waitForResendSendSlot).not.toHaveBeenCalled();
  });

  it('records the exact auto-ack sender for empty queue and event addresses', async () => {
    process.env.RESEND_API_KEY = 'test-key'; mocks.send.mockResolvedValue({ data: { id: 'email-ack' }, error: null }); const { sendSupportAutoAck } = await import('@/lib/support/auto-ack'); for (const address of [null, '', '  ']) {
      const result = await sendSupportAutoAck({
        ...ackInput,
        queueInboundAddress: address, eventSupportEmail: address, toEmail: 'attendee@example.com',
      }); expect(result.sent).toBe(true); expect(mocks.send.mock.lastCall?.[0].from).toBe('Conference OS <support@example-mail.org>'); expect(mocks.create.mock.lastCall?.[0].data.fromEmail).toBe("support@example-mail.org");
    }
  });


  it.each(["queue", "event", "default"] as const)("stores only the normalized mailbox for %s senders", async (source) => {
    process.env.RESEND_API_KEY = "test-key"; mocks.send.mockResolvedValue({ data: { id: "email-ack" }, error: null }); const { sendSupportAutoAck } = await import("@/lib/support/auto-ack"); for (const address of ["support@example-mail.org", "  SuPPort@EXAMPLE-MAIL.ORG  ", "  Example Support < SuPPort@EXAMPLE-MAIL.ORG >  "]) {
      mocks.send.mockClear(); mocks.create.mockClear(); process.env.RESEND_FROM_EMAIL = source === "default" ? address : "fallback@example-mail.org"; const result = await sendSupportAutoAck({
        ...ackInput,
        queueInboundAddress: source === "queue" ? address : null,
        eventSupportEmail: source === "event" ? address : source === "queue" ? "other@example-mail.org" : null,
      }); expect(result).toEqual({ sent: true, messageId: "support-auto-ack/case-1" }); expect(mocks.send).toHaveBeenCalledTimes(1); expect(mocks.send.mock.lastCall?.[0].from).toBe(source === "default" || address.includes("<") ? address.trim() : `Example Support <${address.trim()}>`); expect(mocks.create).toHaveBeenCalledTimes(1); expect(mocks.create.mock.lastCall?.[0].data.fromEmail).toBe("support@example-mail.org");
    }
  }); it.each(["queue", "event", "default"] as const)("refuses invalid %s auto-ack senders without sending or storing", async (source) => {
    process.env.RESEND_API_KEY = "test-key"; mocks.send.mockResolvedValue({ data: { id: "email-ack" }, error: null }); const { sendSupportAutoAck } = await import("@/lib/support/auto-ack"); for (const address of ["bad-address", "a..b@example-mail.org", "Support <a@example.invalid>"]) {
      process.env.RESEND_FROM_EMAIL = source === "default" ? address : "fallback@example-mail.org"; const result = await sendSupportAutoAck({
        ...ackInput,
        queueInboundAddress: source === "queue" ? address : null,
        eventSupportEmail: source === "event" ? address : null,
      }); expect(result).toEqual({ sent: false, reason: "resend_unconfigured" }); expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled();
    }
  });

  it('uses RESEND_FROM_EMAIL when set', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    process.env.RESEND_FROM_EMAIL = '  Conference OS <support@example-mail.org>  ';
    mocks.send.mockResolvedValue({ data: { id: 'email-5' }, error: null });

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
    });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Conference OS <support@example-mail.org>',
      }),
      { idempotencyKey: undefined }
    );
  });

  it('lets an explicit from argument override RESEND_FROM_EMAIL', async () => {
    process.env.RESEND_API_KEY = 'test-key';
    process.env.RESEND_FROM_EMAIL = 'Conference OS <support@example-mail.org>';
    mocks.send.mockResolvedValue({ data: { id: 'email-6' }, error: null });

    await sendEmail({
      to: 'attendee@example.com',
      subject: 'Event update',
      html: '<p>Update</p>',
      from: 'Events <events@example-mail.org>',
    });

    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Events <events@example-mail.org>',
      }),
      { idempotencyKey: undefined }
    );
  });
});

it('sends event integration and inbound auto-ack senders without a default', async () => {
  process.env.RESEND_API_KEY = 'test-key'; delete process.env.RESEND_FROM_EMAIL; mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null }); const from = resolveBroadcastFrom('Example', { fromEmail: 'events@example-mail.org' }); expect((await sendEmail({ to: 'a@example.com', subject: 'Update', html: 'Update', from })).success).toBe(true); expect(mocks.send.mock.lastCall?.[0].from).toBe('"Example" <events@example-mail.org>'); const { sendSupportAutoAck } = await import('@/lib/support/auto-ack'); expect(await sendSupportAutoAck({ ...ackInput, queueInboundAddress: 'help@example-mail.org' })).toEqual({ sent: true, messageId: 'support-auto-ack/case-1' }); expect(mocks.send.mock.lastCall?.[0].from).toBe('Example Support <help@example-mail.org>');
}); it.each(['help@EXAMPLE-MAIL.ORG', 'Support <help@EXAMPLE-MAIL.ORG>', '', 'bad-address', 'help@example.org'])('support reply validates sender and derives Message-ID (%s)', async (sender) => {
  process.env.RESEND_API_KEY = 'test-key'; delete process.env.RESEND_FROM_EMAIL; vi.stubEnv('SUPPORT_FROM_EMAIL', ''); mocks.findCase.mockResolvedValue({ id: 'case-1', number: 1, subject: 'Help', fromEmail: 'a@example.com', messages: [],
    queue: { name: 'Support', inboundAddress: sender }, event: { name: 'Example' } }); mocks.transaction.mockClear(); mocks.transaction.mockResolvedValue({ id: 'msg-1', messageId: 'outbound-1' }); mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null }); const { sendSupportCaseReply } = await import('@/lib/support/outbound'); const result = await sendSupportCaseReply({ caseId: 'case-1', eventId: 'event-1', body: 'Reply', actorClerkId: 'actor-1' }); expect(result.ok).toBe(sender.includes('EXAMPLE-MAIL')); if (result.ok) expect(mocks.send.mock.lastCall?.[0].headers['Message-ID']).toBe(sender.includes('<')
    ? '<support-case-1-092b5832497c8e50598ddb8c8ace35325a17a437eb6b1f3013c551384f59d875@example-mail.org>'
    : '<support-case-1-a0b26916d2a0e4390caa52399704b2836f8067ce2764b06a3749144c55099dbc@example-mail.org>');
  else { expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.transaction).not.toHaveBeenCalled(); } vi.unstubAllEnvs();
});

it("delivery failures never log provider payloads or recipient identifiers", async () => {
  process.env.RESEND_API_KEY = "local-test-only";
  mocks.error.mockClear();
  mocks.send.mockRejectedValue(new Error("ada@example.com private sign-in URL"));
  expect(await sendEmail({ to: "ada@example.com", subject: "Onboarding", html: "private" })).toMatchObject({ success: false });
  expect(mocks.error.mock.calls).toEqual([["Failed to send email", undefined, { code: "ERR_EMAIL_002" }]]);
});
