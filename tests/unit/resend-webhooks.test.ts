/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  applyEmailDeliverabilityEvent: vi.fn(),
  extractEventRecipients: vi.fn(),
  isEmailDeliverabilityEvent: vi.fn(),
  isResendWebhookConfigured: vi.fn(),
  bounceErrorMessage: vi.fn(),
  verifyResendWebhookPayload: vi.fn(),
  upsert: vi.fn(),
  updateManyBroadcast: vi.fn(),
  updateManySpeaker: vi.fn(),
}));

vi.mock('resend', () => ({
  Resend: class {
    webhooks = { verify: mocks.verify };
  },
}));

import {
  applyEmailDeliverabilityEvent,
  bounceErrorMessage,
  extractEventRecipients,
  isEmailDeliverabilityEvent,
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
  type DeliverabilityDb,
} from '@/lib/resend-webhooks';

function makeDb(): DeliverabilityDb {
  return {
    commPreference: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: mocks.upsert,
    },
    broadcastRecipient: {
      updateMany: mocks.updateManyBroadcast,
    },
    speakerComm: {
      updateMany: mocks.updateManySpeaker,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({});
  mocks.updateManyBroadcast.mockResolvedValue({ count: 1 });
  mocks.updateManySpeaker.mockResolvedValue({ count: 2 });
  delete process.env.RESEND_WEBHOOK_SECRET;
  delete process.env.RESEND_API_KEY;
});

describe('extractEventRecipients', () => {
  it('normalizes and dedupes to[]', () => {
    expect(
      extractEventRecipients({
        type: 'email.bounced',
        data: { to: ['Ada@Example.COM', 'ada@example.com', 'bad'] },
      })
    ).toEqual(['ada@example.com']);
  });

  it('accepts a single string to', () => {
    expect(
      extractEventRecipients({ data: { to: 'person@example.org' } })
    ).toEqual(['person@example.org']);
  });
});

describe('isEmailDeliverabilityEvent', () => {
  it('flags bounce, complaint, suppressed only', () => {
    expect(isEmailDeliverabilityEvent('email.bounced')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.complained')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.suppressed')).toBe(true);
    expect(isEmailDeliverabilityEvent('email.delivered')).toBe(false);
    expect(isEmailDeliverabilityEvent('email.opened')).toBe(false);
  });
});

describe('bounceErrorMessage', () => {
  it('joins bounce type and message', () => {
    expect(
      bounceErrorMessage({
        data: { bounce: { type: 'Permanent', message: 'No such user' } },
      })
    ).toBe('Permanent: No such user');
  });
});

describe('applyEmailDeliverabilityEvent', () => {
  it('opts out non-transactional email categories and marks comm rows', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.bounced',
      'Ada@Example.com',
      db,
      { errorDetail: 'Permanent: mailbox gone' }
    );

    expect(result.ok).toBe(true);
    expect(result.email).toBe('ada@example.com');
    expect(result.suppressedCategories).toEqual([
      'marketing',
      'event_updates',
      'community',
    ]);
    expect(mocks.upsert).toHaveBeenCalledTimes(3);
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          email: 'ada@example.com',
          channel: 'email',
          category: 'marketing',
          optedIn: false,
        }),
      })
    );
    expect(mocks.updateManyBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: 'BOUNCED',
          error: 'Permanent: mailbox gone',
        },
      })
    );
    expect(mocks.updateManySpeaker).toHaveBeenCalled();
    expect(result.broadcastRecipientsUpdated).toBe(1);
    expect(result.speakerCommsUpdated).toBe(2);
  });

  it('ignores non-suppress event types', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.delivered',
      'ada@example.com',
      db
    );
    expect(result.ok).toBe(true);
    expect(result.email).toBeNull();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const db = makeDb();
    const result = await applyEmailDeliverabilityEvent(
      'email.complained',
      'not-an-email',
      db
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Invalid/i);
  });
});

describe('verifyResendWebhookPayload', () => {
  it('delegates to Resend webhooks.verify', () => {
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_test';
    mocks.verify.mockReturnValue({ type: 'email.bounced', data: { to: [] } });
    const out = verifyResendWebhookPayload({
      payload: '{}',
      id: 'msg_1',
      timestamp: '123',
      signature: 'v1,sig',
    });
    expect(out).toEqual({ type: 'email.bounced', data: { to: [] } });
    expect(mocks.verify).toHaveBeenCalledWith({
      payload: '{}',
      headers: {
        id: 'msg_1',
        timestamp: '123',
        signature: 'v1,sig',
      },
      webhookSecret: 'whsec_test',
    });
  });

  it('throws when secret missing', () => {
    expect(() =>
      verifyResendWebhookPayload({
        payload: '{}',
        id: 'a',
        timestamp: 'b',
        signature: 'c',
      })
    ).toThrow(/RESEND_WEBHOOK_SECRET/);
  });
});

describe('isResendWebhookConfigured', () => {
  it('reflects env', () => {
    expect(isResendWebhookConfigured()).toBe(false);
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_x';
    expect(isResendWebhookConfigured()).toBe(true);
  });
});
