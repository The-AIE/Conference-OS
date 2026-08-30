/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sweepMocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  logError: vi.fn(),
  createFunction: vi.fn(
    (config: unknown, handler: unknown) => ({ config, handler })
  ),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    broadcast: { findMany: sweepMocks.findMany },
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: sweepMocks.logError,
  }),
}));

vi.mock('@/inngest/client', () => ({
  inngest: { createFunction: sweepMocks.createFunction },
}));

vi.mock('@/lib/broadcast-delivery', () => ({
  BROADCAST_SEND_REQUESTED: 'broadcast/send.requested',
  BROADCAST_CHUNK_DELIVER: 'broadcast/chunk.deliver',
  BROADCAST_DELIVERY_MAX_CHUNKS: 25,
  BROADCAST_DELIVERY_CHUNK_SIZE: 80,
  BROADCAST_SEND_RETRIES_EXHAUSTED_REASON: 'Delivery retries exhausted',
  broadcastChunkEventId: vi.fn(),
  chunkBroadcastRecipientIds: vi.fn(),
  loadBroadcastDeliveryContext: vi.fn(),
  listPendingBroadcastRecipientIds: vi.fn(),
  listPendingBroadcastRecipients: vi.fn(),
  listBroadcastDeliveryRowsByIds: vi.fn(),
  claimBroadcastRecipient: vi.fn(),
  sendAndMarkBroadcastRecipient: vi.fn(),
  failUnresolvedClaimedBroadcastRecipients: vi.fn(),
  deliverBroadcastRecipient: vi.fn(),
  deliverPendingBroadcastChunk: vi.fn(),
  rollupBroadcastDelivery: vi.fn(),
  tryFinalizeBroadcastDelivery: vi.fn(),
}));

import {
  BROADCAST_STUCK_SENDING_THRESHOLD_MS,
  findStuckSendingBroadcasts,
} from '@/inngest/broadcast-delivery';

describe('#1608 stuck-SENDING broadcast watchdog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries only SENDING rows older than 30 minutes and reports them oldest first', async () => {
    const now = new Date('2026-08-29T14:00:00.000Z');
    const createdAt = new Date('2026-08-29T13:20:00.000Z');
    sweepMocks.findMany.mockResolvedValue([
      {
        id: 'broadcast_stuck',
        eventId: 'evt_1',
        recipientCount: 12,
        emailSent: 0,
        smsSent: 0,
        failedCount: 0,
        createdAt,
      },
    ]);

    const result = await findStuckSendingBroadcasts(now);

    expect(BROADCAST_STUCK_SENDING_THRESHOLD_MS).toBe(30 * 60 * 1000);
    expect(sweepMocks.findMany).toHaveBeenCalledWith({
      where: {
        status: 'SENDING',
        createdAt: { lt: new Date('2026-08-29T13:30:00.000Z') },
      },
      select: {
        id: true,
        eventId: true,
        recipientCount: true,
        emailSent: true,
        smsSent: true,
        failedCount: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(result).toEqual([
      {
        id: 'broadcast_stuck',
        eventId: 'evt_1',
        recipientCount: 12,
        emailSent: 0,
        smsSent: 0,
        failedCount: 0,
        createdAt,
        ageMs: now.getTime() - createdAt.getTime(),
      },
    ]);
    expect(sweepMocks.logError).toHaveBeenCalledWith(
      'Broadcast stuck SENDING past threshold — needs manual reconciliation',
      undefined,
      expect.objectContaining({
        code: 'ERR_JOB_LOG_BROADCAST_STUCK_SENDING',
        broadcastId: 'broadcast_stuck',
        eventId: 'evt_1',
        ageMinutes: 40,
      })
    );
  });

  it('does not fire when no SENDING row is older than the threshold', async () => {
    sweepMocks.findMany.mockResolvedValue([]);

    await expect(
      findStuckSendingBroadcasts(new Date('2026-08-29T14:00:00.000Z'))
    ).resolves.toEqual([]);
    expect(sweepMocks.logError).not.toHaveBeenCalled();
  });
});
