/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatDiscordMessage,
  normalizeDiscordWebhookUrl,
  sendDiscordMessage,
  toDiscordSettingsDto,
} from '@/lib/integrations/discord';
import {
  claimDiscordDelivery,
  retryFailedDiscordRegistrationConfirmation,
} from '@/lib/integrations/discord-notifications';

const WEBHOOK =
  'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Discord webhook boundary', () => {
  it('accepts only exact Discord HTTPS webhook origins and paths', () => {
    expect(normalizeDiscordWebhookUrl(`  ${WEBHOOK}  `)).toBe(WEBHOOK);
    expect(
      normalizeDiscordWebhookUrl(
        'https://discordapp.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345'
      )
    ).toBe(
      'https://discordapp.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345'
    );

    const rejected = [
      'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345',
      'https://discord.com.evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345',
      'https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345',
      'https://user:pass@discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345',
      'https://discord.com:444/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345',
      'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345?wait=true',
      'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345#fragment',
      'https://discord.com/api/webhooks/123456789012345678',
      'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345/extra',
      'https://discord.com/api/webhooks/123/shorttoken',
    ];
    for (const value of rejected) {
      expect(normalizeDiscordWebhookUrl(value), value).toBeNull();
    }
  });

  it('formats content fallback and embeds within Discord limits', () => {
    const payload = formatDiscordMessage({
      eventName: 'Example Conf',
      title: 'Schedule update',
      body: 'Doors open at 8:00 AM.',
      details: [{ label: 'Audience', value: 'Confirmed attendees' }],
    });

    expect(payload.content).toBe(
      'Example Conf: Schedule update — Doors open at 8:00 AM.'
    );
    expect(payload.embeds).toEqual([
      {
        title: 'Example Conf: Schedule update',
        description: 'Doors open at 8:00 AM.',
        fields: [
          {
            name: 'Audience',
            value: 'Confirmed attendees',
            inline: false,
          },
        ],
      },
    ]);
  });

  it('skips cleanly when no per-event webhook is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendDiscordMessage({
        webhookUrl: null,
        message: { eventName: 'Event', title: 'Update', body: 'Hello' },
      })
    ).resolves.toEqual({
      success: false,
      skipped: true,
      error: 'Discord not configured',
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
      sendDiscordMessage({ webhookUrl: WEBHOOK, message })
    ).resolves.toEqual({
      success: false,
      error: 'Discord provider request failed',
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      redirect: 'error',
    });

    await expect(
      sendDiscordMessage({ webhookUrl: WEBHOOK, message })
    ).resolves.toEqual({
      success: false,
      status: 400, code: 'provider_rejected',
      error: 'Discord rejected the message (400)',
    });
  });

  it.each([403, 404])('returns a stable refusal for revoked/deleted webhooks (%s) without retry', async status => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('SENTINEL_INTERNAL_ERROR', { status })); vi.stubGlobal('fetch', fetchMock);
    const result = await sendDiscordMessage({ webhookUrl: WEBHOOK, message: { eventName: 'Event', title: 'Test', body: 'Test' } });
    expect(result).toEqual({ success: false, code: 'provider_rejected', status, error: `Discord rejected the message (${status})` });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(JSON.stringify(result)).not.toContain('SENTINEL_INTERNAL_ERROR');
  });

  it('never serializes the saved webhook into the client settings DTO', () => {
    const secret = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN012345';
    const storedConfig = {
      enabled: true,
      triggers: ['ANNOUNCEMENT'],
      webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${secret}`,
    };
    const dto = toDiscordSettingsDto(storedConfig);

    expect(dto).toEqual({
      configured: true,
      enabled: true,
      triggers: ['ANNOUNCEMENT'],
    });
    expect(JSON.stringify(dto)).not.toContain(secret);
    expect(dto).not.toHaveProperty('webhookUrl');
  });
});

describe('Discord delivery idempotency', () => {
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

    await expect(claimDiscordDelivery(store, input)).resolves.toEqual({
      claimed: true,
      deliveryId: 'delivery-1',
      retry: false,
    });
    await expect(claimDiscordDelivery(store, input)).resolves.toEqual({
      claimed: false,
      duplicate: true,
    });

    rows.get('event-1:announcement:broadcast-1')!.status = 'FAILED';
    await expect(claimDiscordDelivery(store, input)).resolves.toEqual({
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
      retryFailedDiscordRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(false);
    await expect(
      retryFailedDiscordRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(false);
    await expect(
      retryFailedDiscordRegistrationConfirmation(input, dependencies)
    ).resolves.toBe(true);

    expect(findStatus).toHaveBeenCalledWith({
      eventId: 'event-1',
      idempotencyKey: 'new-registration:registration:registration-1',
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(input);
  });
});
