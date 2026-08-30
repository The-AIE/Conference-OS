/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { MAX_CHECK_IN_BATCH_SIZE } from '@/lib/checkin-contract';
import {
  createQueuedScan,
  mergeQueuedScan,
  nextPendingSyncBatch,
  shouldPurgeOfflineQueueOnAuthFailure,
  type QueuedCheckInScan,
} from '@/lib/offline-checkin-queue';

describe('offline check-in queue planning', () => {
  it('uses a stable event-scoped key so repeated scans dedupe locally', () => {
    const first = createQueuedScan(
      'event-one',
      { qrCode: ' qr-1 ' },
      new Date('2026-07-19T15:00:00.000Z')
    );
    const duplicate = createQueuedScan(
      'event-one',
      { qrCode: 'qr-1' },
      new Date('2026-07-19T15:01:00.000Z')
    );
    const otherEvent = createQueuedScan(
      'event-two',
      { qrCode: 'qr-1' },
      new Date('2026-07-19T15:01:00.000Z')
    );

    expect(first.id).toBe(duplicate.id);
    expect(first.id).not.toBe(otherEvent.id);
    expect(mergeQueuedScan(first, duplicate)).toEqual({ scan: first, added: false });
  });

  it('caps each sync batch and leaves scan 51 for the next request', () => {
    const scans: QueuedCheckInScan[] = Array.from(
      { length: MAX_CHECK_IN_BATCH_SIZE + 1 },
      (_, index) =>
        createQueuedScan(
          'event-one',
          { qrCode: `qr-${index}` },
          new Date(`2026-07-19T15:${String(index % 60).padStart(2, '0')}:00.000Z`)
        )
    );

    const firstBatch = nextPendingSyncBatch(scans);
    const secondBatch = nextPendingSyncBatch(
      scans.filter((scan) => !firstBatch.some((sent) => sent.id === scan.id))
    );

    expect(firstBatch).toHaveLength(MAX_CHECK_IN_BATCH_SIZE);
    expect(secondBatch).toHaveLength(1);
  });

  it('purges the local queue only on 401, not other HTTP failures', () => {
    expect(shouldPurgeOfflineQueueOnAuthFailure(401)).toBe(true);
    expect(shouldPurgeOfflineQueueOnAuthFailure(403)).toBe(false);
    expect(shouldPurgeOfflineQueueOnAuthFailure(429)).toBe(false);
    expect(shouldPurgeOfflineQueueOnAuthFailure(500)).toBe(false);
    expect(shouldPurgeOfflineQueueOnAuthFailure(200)).toBe(false);
  });

  it('never retries conflicts until staff explicitly returns them to pending', () => {
    const pending = createQueuedScan('event-one', { qrCode: 'qr-pending' });
    const conflict: QueuedCheckInScan = {
      ...createQueuedScan('event-one', { qrCode: 'qr-conflict' }),
      status: 'conflict',
    };

    expect(nextPendingSyncBatch([conflict, pending])).toEqual([pending]);
  });
});
