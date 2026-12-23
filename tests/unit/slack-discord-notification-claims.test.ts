/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as secrets from '@/lib/secrets-encryption';
import { deliverSlackEvent, retryFailedSlackRegistrationConfirmation } from '@/lib/integrations/slack-notifications';
import { deliverDiscordEvent, retryFailedDiscordRegistrationConfirmation } from '@/lib/integrations/discord-notifications';

const db = vi.hoisted(() => ({
  integration: { findUnique: vi.fn() },
  delivery: { create: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: {
  slackIntegration: db.integration, discordIntegration: db.integration,
  slackDelivery: db.delivery, discordDelivery: db.delivery,
} }));

type Row = { id: string; status: string; attempts: number; claimedAt: Date; sentAt: Date | null; lastError: string | null };
const input = {
  eventId: 'event-fixture', trigger: 'ANNOUNCEMENT' as const,
  idempotencyKey: 'announcement:fixture',
  message: { eventName: 'Fixture', title: 'Update', body: 'Fixture message' },
};
const providers = [
  { name: 'Slack', deliver: deliverSlackEvent, retry: retryFailedSlackRegistrationConfirmation,
    webhook: ['https://hooks.slack.com', 'services', 'fixture', 'fixture', 'fixture'].join('/') },
  { name: 'Discord', deliver: deliverDiscordEvent, retry: retryFailedDiscordRegistrationConfirmation,
    webhook: ['https://discord.com', 'api', 'webhooks', '1'.repeat(18), 'fixture'.repeat(5)].join('/') },
];

describe.each(providers)('$name notification claims', ({ name, deliver, retry, webhook }) => {
  let row: Row | null;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.resetAllMocks();
    row = null;
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
    db.integration.findUnique.mockResolvedValue({ id: 'integration-fixture', enabled: true, triggers: ['ANNOUNCEMENT'], webhookUrl: webhook });
    db.delivery.create.mockImplementation(async ({ data }) => {
      if (row) throw { code: 'P2002' };
      row = { id: 'claimed-delivery', status: 'PENDING', attempts: 1, claimedAt: data.claimedAt, sentAt: null, lastError: null };
      return { id: row.id };
    });
    db.delivery.findUnique.mockImplementation(async () => row);
    db.delivery.updateMany.mockImplementation(async ({ where, data }) => {
      if (!row || (where.id && where.id !== row.id) || where.status !== row.status) return { count: 0 };
      row = { ...row, ...data, attempts: data.attempts ? row.attempts + data.attempts.increment : row.attempts };
      return { count: 1 };
    });
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each(['malformed', 'wrong-aad', 'raw-exception'])('settles a new %s credential failure with only a fixed reason', async (failure) => {
    const credential = failure === 'wrong-aad'
      ? secrets.encryptSecret(webhook, 'wrong-field') : 'enc:v1:broken';
    db.integration.findUnique.mockResolvedValue({ id: 'integration-fixture', enabled: true, triggers: ['ANNOUNCEMENT'], webhookUrl: credential });
    if (failure === 'raw-exception') vi.spyOn(secrets, 'openSecret').mockImplementation(() => {
      throw new Error(`${credential} ${webhook} ${input.eventId} raw decrypt exception`);
    });
    const started = new Date();
    expect(await deliver(input)).toEqual({ success: false, error: `Stored ${name} webhook could not be decrypted` });
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(row).toEqual({ id: 'claimed-delivery', status: 'FAILED', attempts: 1, claimedAt: expect.any(Date), sentAt: null, lastError: `Stored ${name} webhook could not be decrypted` });
    expect(row!.claimedAt.getTime()).toBeGreaterThanOrEqual(started.getTime());
    expect(db.delivery.updateMany).toHaveBeenCalledWith({ where: { id: 'claimed-delivery', status: 'PENDING' }, data: { status: 'FAILED', sentAt: null, lastError: `Stored ${name} webhook could not be decrypted` } });
  });

  it('sends once after repair and preserves the sent replay', async () => {
    db.integration.findUnique.mockResolvedValueOnce({ id: 'integration-fixture', enabled: true, triggers: ['ANNOUNCEMENT'], webhookUrl: 'enc:v1:broken' });
    await deliver(input);
    const failedAt = row!.claimedAt;
    const results = await Promise.all([deliver(input), deliver(input)]);
    expect(results.filter(result => result.success)).toHaveLength(1);
    expect(results.filter(result => result.duplicate)).toHaveLength(1);
    expect(row).toMatchObject({ status: 'SENT', attempts: 2, sentAt: expect.any(Date), lastError: null });
    expect(row!.claimedAt.getTime()).toBeGreaterThanOrEqual(failedAt.getTime());
    const sent = { ...row! };
    expect(await deliver(input)).toEqual({ success: false, skipped: true, duplicate: true });
    expect(row).toEqual(sent);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['PENDING', 'SENT', 'SKIPPED'])('never reclaims %s or decrypts its credential', async status => {
    row = { id: 'claimed-delivery', status, attempts: 3, claimedAt: new Date(0), sentAt: status === 'SENT' ? new Date(1) : null, lastError: null };
    const prior = { ...row };
    const decrypt = vi.spyOn(secrets, 'openSecret');
    expect(await deliver(input)).toEqual({ success: false, skipped: true, duplicate: true });
    expect(row).toEqual(prior);
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it.each(['network', 'timeout'])('keeps an unknown %s transport outcome PENDING on replay', async failure => {
    fetchMock.mockRejectedValue(failure === 'timeout' ? new DOMException('fixture', 'TimeoutError') : new Error('uncertain transport'));
    expect(await deliver(input)).toEqual({ success: false, error: failure === 'timeout' ? `${name} request timed out` : `${name} provider request failed` });
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1, sentAt: null, lastError: null });
    expect(await deliver(input)).toEqual({ success: false, skipped: true, duplicate: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves explicit provider rejection retries', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await deliver(input);
    expect(row).toMatchObject({ status: 'FAILED', attempts: 1, sentAt: null, lastError: `${name} rejected the message (400)` });
    await deliver(input);
    expect(row).toMatchObject({ status: 'SENT', attempts: 2, sentAt: expect.any(Date), lastError: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(['', 'https://invalid.example/destination'])('preserves pre-transport destination validation for %s', async webhookUrl => {
    db.integration.findUnique.mockResolvedValue({ id: 'integration-fixture', enabled: true, triggers: ['ANNOUNCEMENT'], webhookUrl });
    await deliver(input);
    expect(row).toMatchObject({ status: 'FAILED', attempts: 1, sentAt: null, lastError: webhookUrl ? `${name} webhook URL is invalid` : `${name} not configured` });
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  it('contains settlement failures after a committed mutation without resending', async () => {
    db.delivery.updateMany.mockRejectedValue(new Error('bookkeeping fixture'));
    expect(await deliver(input)).toEqual({ success: false, error: `${name} delivery bookkeeping failed` });
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1, sentAt: null, lastError: null });
    db.delivery.updateMany.mockResolvedValue({ count: 0 });
    await deliver(input);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('contains a failed pre-transport settlement without exposing exceptions', async () => {
    db.integration.findUnique.mockResolvedValue({ id: 'integration-fixture', enabled: true, triggers: ['ANNOUNCEMENT'], webhookUrl: 'enc:v1:broken' });
    db.delivery.updateMany.mockRejectedValue(new Error('private bookkeeping fixture'));
    expect(await deliver(input)).toEqual({ success: false, error: `${name} delivery bookkeeping failed` });
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1, sentAt: null, lastError: null });
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  it.each([null, 'PENDING', 'SENT', 'SKIPPED', 'FAILED'])('preserves producer replay eligibility for %s', async status => {
    const notify = vi.fn();
    const findStatus = vi.fn().mockResolvedValue(status);
    expect(await retry({ eventId: input.eventId, sourceKey: 'fixture' }, { findStatus, notify })).toBe(status === 'FAILED');
    expect(notify).toHaveBeenCalledTimes(status === 'FAILED' ? 1 : 0);
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });
});
