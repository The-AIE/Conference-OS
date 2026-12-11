/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatSlackMessage,
  normalizeSlackWebhookUrl,
  sendSlackMessage,
  toSlackSettingsDto,
} from '@/lib/integrations/slack';
import {
  claimSlackDelivery,
  crossedTicketMilestones,
  reachedTicketMilestones,
  retryFailedSlackRegistrationConfirmation,
} from '@/lib/integrations/slack-notifications';

const WEBHOOK =
  'https://hooks.slack.com/services/T01234567/B01234567/abc_DEF-123';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Slack webhook boundary', () => {
  it('accepts only exact Slack HTTPS webhook origins and paths', () => {
    expect(normalizeSlackWebhookUrl(`  ${WEBHOOK}  `)).toBe(WEBHOOK);
    expect(
      normalizeSlackWebhookUrl(
        'https://hooks.slack-gov.com/services/T1/B2/secret_3'
      )
    ).toBe('https://hooks.slack-gov.com/services/T1/B2/secret_3');

    const rejected = [
      'http://hooks.slack.com/services/T1/B2/secret',
      'https://hooks.slack.com.evil.example/services/T1/B2/secret',
      'https://evil.example/services/T1/B2/secret',
      'https://user:pass@hooks.slack.com/services/T1/B2/secret',
      'https://hooks.slack.com:444/services/T1/B2/secret',
      'https://hooks.slack.com/services/T1/B2/secret?next=https://evil.example',
      'https://hooks.slack.com/services/T1/B2/secret#fragment',
      'https://hooks.slack.com/services/T1/B2',
      'https://hooks.slack.com/services/T1/B2/secret/extra',
      'https://hooks.slack.com/services/T1/B2/secret/',
    ];
    for (const value of rejected) {
      expect(normalizeSlackWebhookUrl(value), value).toBeNull();
    }
  });

  it('formats plain-text fallback and Slack blocks within provider limits', () => {
    const payload = formatSlackMessage({
      eventName: 'Example Conf',
      title: 'Schedule update',
      body: 'Doors open at 8:00 AM.',
      details: [{ label: 'Audience', value: 'Confirmed attendees' }],
    });

    expect(payload.text).toBe(
      'Example Conf: Schedule update — Doors open at 8:00 AM.'
    );
    expect(payload.blocks).toEqual([
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: 'Example Conf: Schedule update',
          emoji: true,
        },
      },
      {
        type: 'section',
        text: {
          type: 'plain_text',
          text: 'Doors open at 8:00 AM.\nAudience: Confirmed attendees',
          emoji: true,
        },
      },
    ]);
  });

  it('skips cleanly when no per-event webhook is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendSlackMessage({
        webhookUrl: null,
        message: { eventName: 'Event', title: 'Update', body: 'Hello' },
      })
    ).resolves.toEqual({
      success: false,
      skipped: true,
      error: 'Slack not configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses redirects and degrades provider failures without throwing', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('redirect refused'))
      .mockResolvedValueOnce(new Response('invalid_payload', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    const message = { eventName: 'Event', title: 'Update', body: 'Hello' };

    await expect(
      sendSlackMessage({ webhookUrl: WEBHOOK, message })
    ).resolves.toEqual({
      success: false,
      error: 'Slack provider request failed',
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      redirect: 'error',
    });

    await expect(
      sendSlackMessage({ webhookUrl: WEBHOOK, message })
    ).resolves.toEqual({
      success: false,
      status: 400, code: 'provider_rejected',
      error: 'Slack rejected the message (400)',
    });
  });

  it.each([403, 404])('returns a stable refusal for revoked/deleted webhooks (%s) without retry', async status => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('SENTINEL_INTERNAL_ERROR', { status })); vi.stubGlobal('fetch', fetchMock);
    const result = await sendSlackMessage({ webhookUrl: WEBHOOK, message: { eventName: 'Event', title: 'Test', body: 'Test' } });
    expect(result).toEqual({ success: false, code: 'provider_rejected', status, error: `Slack rejected the message (${status})` });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(JSON.stringify(result)).not.toContain('SENTINEL_INTERNAL_ERROR');
  });

  it('never serializes the saved webhook into the client settings DTO', () => {
    const secret = 'super-secret-webhook-token';
    const storedConfig = {
      enabled: true,
      triggers: ['ANNOUNCEMENT'],
      webhookUrl: `https://hooks.slack.com/services/T/B/${secret}`,
    };
    const dto = toSlackSettingsDto(storedConfig);

    expect(dto).toEqual({
      configured: true,
      enabled: true,
      triggers: ['ANNOUNCEMENT'],
    });
    expect(JSON.stringify(dto)).not.toContain(secret);
    expect(dto).not.toHaveProperty('webhookUrl');
  });
});

describe('Slack delivery idempotency', () => {
  it('deduplicates in-flight/sent producer retries and atomically reclaims failures', async () => {
    const rows = new Map<
      string,
      { id: string; status: 'PENDING' | 'SENT' | 'FAILED'; attempts: number }
    >();
    const store = {
      async create(input: { eventId: string; idempotencyKey: string }) {
        const key = `${input.eventId}:${input.idempotencyKey}`;
        if (rows.has(key)) throw { code: 'P2002' };
        const row = { id: 'delivery-1', status: 'PENDING' as const, attempts: 1 };
        rows.set(key, row);
        return { id: row.id };
      },
      async reclaimFailed(input: {
        eventId: string;
        idempotencyKey: string;
      }) {
        const key = `${input.eventId}:${input.idempotencyKey}`;
        const row = rows.get(key);
        if (!row || row.status !== 'FAILED') return 0;
        rows.set(key, {
          ...row,
          status: 'PENDING',
          attempts: row.attempts + 1,
        });
        return 1;
      },
      async findId(input: { eventId: string; idempotencyKey: string }) {
        return rows.get(`${input.eventId}:${input.idempotencyKey}`)?.id ?? null;
      },
    };
    const input = {
      eventId: 'event-1',
      integrationId: 'integration-1',
      trigger: 'ANNOUNCEMENT' as const,
      idempotencyKey: 'announcement:broadcast-1',
    };

    await expect(claimSlackDelivery(store, input)).resolves.toEqual({
      claimed: true,
      deliveryId: 'delivery-1',
      retry: false,
    });
    await expect(claimSlackDelivery(store, input)).resolves.toEqual({
      claimed: false,
      duplicate: true,
    });

    rows.get('event-1:announcement:broadcast-1')!.status = 'FAILED';
    await expect(claimSlackDelivery(store, input)).resolves.toEqual({
      claimed: true,
      deliveryId: 'delivery-1',
      retry: true,
    });
    expect(rows.get('event-1:announcement:broadcast-1')?.attempts).toBe(2);
  });

  it('retries only a recorded failed registration delivery', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    const findStatus = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('SENT')
      .mockResolvedValueOnce('FAILED');
    const dependencies = { findStatus, notify };
    const input = {
      eventId: 'event-1',
      sourceKey: 'registration:registration-1',
    };

    await expect(
      retryFailedSlackRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(false);
    await expect(
      retryFailedSlackRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(false);
    await expect(
      retryFailedSlackRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(true);

    expect(findStatus).toHaveBeenCalledWith({
      eventId: 'event-1',
      idempotencyKey: 'new-registration:registration:registration-1',
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(input);
  });
});

describe('ticket milestone calculation', () => {
  it('reports every threshold crossed by a single or group confirmation', () => {
    expect(
      crossedTicketMilestones({ beforeCount: 2, afterCount: 3, capacity: 10 })
    ).toEqual([25]);
    expect(
      crossedTicketMilestones({ beforeCount: 4, afterCount: 8, capacity: 10 })
    ).toEqual([50, 75]);
    expect(
      crossedTicketMilestones({ beforeCount: 9, afterCount: 10, capacity: 10 })
    ).toEqual([100]);
    expect(
      reachedTicketMilestones({ confirmedCount: 8, capacity: 10 })
    ).toEqual([25, 50, 75]);
  });
});
