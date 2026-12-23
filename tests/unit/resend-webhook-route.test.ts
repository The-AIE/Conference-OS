/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  applyEmailDeliverabilityEvent: vi.fn(),
  bounceErrorMessage: vi.fn(),
  extractEventRecipients: vi.fn(),
  extractSpeakerCommId: vi.fn(),
  isEmailDeliverabilityEvent: vi.fn(),
  isResendWebhookConfigured: vi.fn(),
  verifyResendWebhookPayload: vi.fn(),
}));

vi.mock('@/lib/resend-webhooks', () => ({
  applyEmailDeliverabilityEvent: mocks.applyEmailDeliverabilityEvent,
  bounceErrorMessage: mocks.bounceErrorMessage,
  extractEventRecipients: mocks.extractEventRecipients,
  extractSpeakerCommId: mocks.extractSpeakerCommId,
  isEmailDeliverabilityEvent: mocks.isEmailDeliverabilityEvent,
  isResendWebhookConfigured: mocks.isResendWebhookConfigured,
  verifyResendWebhookPayload: mocks.verifyResendWebhookPayload,
}));

vi.mock('@/lib/db', () => ({
  prisma: {},
}));

import { GET, POST } from '@/app/api/webhooks/resend/route';

function signedRequest(body: string, headers?: Record<string, string>) {
  return new Request('http://localhost/api/webhooks/resend', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': 'msg_1',
      'svix-timestamp': '1710000000',
      'svix-signature': 'v1,test',
      ...headers,
    },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isResendWebhookConfigured.mockReturnValue(true);
  mocks.bounceErrorMessage.mockReturnValue('bounced');
  mocks.isEmailDeliverabilityEvent.mockImplementation(
    (t: string) =>
      t === 'email.bounced' ||
      t === 'email.complained' ||
      t === 'email.suppressed'
  );
  mocks.extractEventRecipients.mockReturnValue(['ada@example.com']);
  mocks.extractSpeakerCommId.mockReturnValue(null);
  mocks.verifyResendWebhookPayload.mockReturnValue({
    type: 'email.bounced',
    data: { to: ['ada@example.com'] },
  });
  mocks.applyEmailDeliverabilityEvent.mockResolvedValue({
    ok: true,
    email: 'ada@example.com',
    eventType: 'email.bounced',
    suppressedCategories: ['marketing'],
    broadcastRecipientsUpdated: 1,
    speakerCommsUpdated: 0,
  });
});

describe('Resend webhook route', () => {
  it('GET reports configuration', async () => {
    mocks.isResendWebhookConfigured.mockReturnValue(false);
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      service: 'resend-webhooks',
      webhookConfigured: false,
    });
  });

  it('returns 503 when webhook secret is unset', async () => {
    mocks.isResendWebhookConfigured.mockReturnValue(false);
    const res = await POST(
      signedRequest('{}') as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(503);
  });

  it('returns 401 on bad signature', async () => {
    mocks.verifyResendWebhookPayload.mockImplementation(() => {
      throw new Error('bad sig');
    });
    const res = await POST(
      signedRequest('{}') as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({
      error: 'Invalid signature',
      code: 'ERR_EMAIL_004',
    });
  });

  it('returns 401 when svix headers missing', async () => {
    const res = await POST(
      new Request('http://localhost/api/webhooks/resend', {
        method: 'POST',
        body: '{}',
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({
      code: "ERR_EMAIL_003",
    });
  });

  it('applies bounce handling for email.bounced', async () => {
    const res = await POST(
      signedRequest('{"type":"email.bounced"}') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applyEmailDeliverabilityEvent).toHaveBeenCalledWith(
      'email.bounced',
      'ada@example.com',
      expect.anything(),
      { errorDetail: 'bounced' }
    );
    const json = await res.json();
    expect(json).toMatchObject({ received: true, handled: true });
  });

  it('passes a named speaker message id through to the bounce handler', async () => {
    mocks.extractSpeakerCommId.mockReturnValue('cfp-accepted-reminder-3-sub-1');
    const res = await POST(
      signedRequest('{"type":"email.bounced"}') as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applyEmailDeliverabilityEvent).toHaveBeenCalledWith(
      'email.bounced',
      'ada@example.com',
      expect.anything(),
      { errorDetail: 'bounced', speakerCommId: 'cfp-accepted-reminder-3-sub-1' }
    );
  });

  it('acks non-deliverability events without applying suppression', async () => {
    mocks.verifyResendWebhookPayload.mockReturnValue({
      type: 'email.delivered',
      data: { to: ['ada@example.com'] },
    });
    mocks.isEmailDeliverabilityEvent.mockReturnValue(false);
    const res = await POST(
      signedRequest('{}') as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applyEmailDeliverabilityEvent).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toMatchObject({
      received: true,
      handled: false,
    });
  });
});
