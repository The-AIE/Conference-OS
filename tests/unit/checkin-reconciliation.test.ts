/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { RegistrationStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {
      findFirst: mocks.findFirst,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

import {
  parseCheckInScan,
  reconcileCheckInScan,
} from '@/lib/checkin-reconciliation';

const now = new Date('2026-07-19T16:00:00.000Z');

function registration(overrides: Record<string, unknown> = {}) {
  return {
    id: 'registration-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    avatarUrl: null,
    status: RegistrationStatus.CONFIRMED,
    checkInAt: null,
    clerkUserId: 'user_native_1',
    ticketType: { name: 'General admission' },
    ...overrides,
  };
}

function scan(overrides: Record<string, unknown> = {}) {
  return {
    clientScanId: 'scan-1',
    scannedAt: '2026-07-19T15:55:00.000Z',
    qrCode: 'qr-1',
    ...overrides,
  };
}

describe('check-in reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordActivity.mockResolvedValue({ ok: true, id: 'act_1', created: true });
  });

  it('atomically checks in a confirmed attendee with the offline capture time', async () => {
    mocks.findFirst.mockResolvedValue(registration());
    mocks.updateMany.mockResolvedValue({ count: 1 });

    const result = await reconcileCheckInScan('event-1', scan(), now);

    expect(result.status).toBe('checked_in');
    expect(result.attendee?.checkInAt).toBe('2026-07-19T15:55:00.000Z');
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'event-1', qrCode: 'qr-1' } })
    );
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'registration-1',
        eventId: 'event-1',
        status: RegistrationStatus.CONFIRMED,
        checkInAt: null,
      },
      data: {
        status: RegistrationStatus.CHECKED_IN,
        checkInAt: new Date('2026-07-19T15:55:00.000Z'),
      },
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-1',
        name: 'checkin.completed',
        subject: { kind: 'registration', id: 'registration-1' },
        idempotencyKey: 'checkin.completed:registration-1',
      })
    );
  });

  it('does not write activity for already-checked-in or failed scans', async () => {
    mocks.findFirst.mockResolvedValue(
      registration({
        status: RegistrationStatus.CHECKED_IN,
        checkInAt: new Date('2026-07-19T15:40:00.000Z'),
      })
    );
    await reconcileCheckInScan('event-1', scan(), now);
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('blocks a cancelled or refunded registration as a visible conflict', async () => {
    mocks.findFirst.mockResolvedValue(
      registration({ status: RegistrationStatus.CANCELLED })
    );

    const result = await reconcileCheckInScan('event-1', scan(), now);

    expect(result).toMatchObject({
      status: 'conflict',
      code: 'REGISTRATION_CANCELLED',
      attendee: { firstName: 'Ada', lastName: 'Lovelace' },
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('treats a late duplicate as success without another write', async () => {
    mocks.findFirst.mockResolvedValue(
      registration({
        status: RegistrationStatus.CHECKED_IN,
        checkInAt: new Date('2026-07-19T15:40:00.000Z'),
      })
    );

    const result = await reconcileCheckInScan('event-1', scan(), now);

    expect(result.status).toBe('already_checked_in');
    expect(result.attendee?.checkInAt).toBe('2026-07-19T15:40:00.000Z');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('resolves a concurrent scanner race as an idempotent duplicate', async () => {
    mocks.findFirst
      .mockResolvedValueOnce(registration())
      .mockResolvedValueOnce(
        registration({
          status: RegistrationStatus.CHECKED_IN,
          checkInAt: new Date('2026-07-19T15:54:00.000Z'),
        })
      );
    mocks.updateMany.mockResolvedValue({ count: 0 });

    const result = await reconcileCheckInScan('event-1', scan(), now);

    expect(result.status).toBe('already_checked_in');
    expect(mocks.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: 'registration-1', eventId: 'event-1' },
      })
    );
  });

  it('rejects stale, future, or ambiguous client scans before database access', async () => {
    expect(
      parseCheckInScan(scan({ scannedAt: '2026-07-01T00:00:00.000Z' }), now)
    ).toMatchObject({ ok: false, result: { code: 'INVALID_SCAN' } });
    expect(
      parseCheckInScan(scan({ scannedAt: '2026-07-19T16:06:00.000Z' }), now)
    ).toMatchObject({ ok: false, result: { code: 'INVALID_SCAN' } });
    expect(
      parseCheckInScan(scan({ registrationId: 'registration-1' }), now)
    ).toMatchObject({ ok: false, result: { code: 'INVALID_SCAN' } });
    expect(
      parseCheckInScan(scan({ clientScanId: '' }), now)
    ).toMatchObject({ ok: false, result: { code: 'INVALID_SCAN' } });
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('checks in a Luma-imported registration by qrCode without native purchase (#783)', async () => {
    mocks.findFirst.mockResolvedValue(
      registration({
        id: 'reg-luma-1',
        clerkUserId: 'luma:gst-ada',
        qrCode: 'LUMA-DOOR-QR-1',
      })
    );
    mocks.updateMany.mockResolvedValue({ count: 1 });

    const result = await reconcileCheckInScan(
      'event-1',
      scan({ qrCode: 'LUMA-DOOR-QR-1', clientScanId: 'scan-luma-1' }),
      now
    );

    expect(result.status).toBe('checked_in');
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'event-1', qrCode: 'LUMA-DOOR-QR-1' },
      })
    );
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'checkin.completed',
        idempotencyKey: 'checkin.completed:reg-luma-1',
        fields: expect.objectContaining({ source: 'conference-os-door' }),
      })
    );
  });

  it('is idempotent for a second scan of a Luma-imported registration (#783)', async () => {
    mocks.findFirst.mockResolvedValue(
      registration({
        id: 'reg-luma-1',
        clerkUserId: 'luma:gst-ada',
        status: RegistrationStatus.CHECKED_IN,
        checkInAt: new Date('2026-07-19T15:40:00.000Z'),
      })
    );

    const result = await reconcileCheckInScan('event-1', scan(), now);
    expect(result.status).toBe('already_checked_in');
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });
});
