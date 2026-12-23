/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHECK_IN_BATCH_SIZE } from '@/lib/checkin-contract';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  registrationCount: vi.fn(),
  validateApiKey: vi.fn(),
  requireCheckinOrAdminApi: vi.fn(),
  reconcileBatch: vi.fn(),
  reconcileSingle: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { count: mocks.registrationCount },
  },
}));
vi.mock('@/lib/api-auth', () => ({
  validateApiKey: mocks.validateApiKey,
}));
vi.mock('@/lib/auth', () => ({
  requireCheckinOrAdminApi: mocks.requireCheckinOrAdminApi,
}));
vi.mock('@/lib/checkin-reconciliation', () => ({
  reconcileCheckInBatch: mocks.reconcileBatch,
  reconcileCheckInScan: mocks.reconcileSingle,
}));

import { POST } from '../../src/app/api/v1/events/[slug]/checkin/route';

function batchRequest(
  scans: unknown[] = [
    {
      clientScanId: 'scan-1',
      qrCode: 'qr-1',
      scannedAt: '2026-07-19T15:00:00.000Z',
    },
  ],
  headers: Record<string, string> = { origin: 'http://localhost' }
) {
  return new NextRequest('http://localhost/api/v1/events/event-one/checkin', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ scans }),
  });
}

function post(request: NextRequest) {
  return POST(request, { params: Promise.resolve({ slug: 'event-one' }) });
}

describe('check-in batch API authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-1' });
    mocks.requireCheckinOrAdminApi.mockResolvedValue(null);
    mocks.reconcileBatch.mockResolvedValue([
      {
        clientScanId: 'scan-1',
        status: 'checked_in',
        message: 'Attendee checked in successfully.',
      },
    ]);
  });

  it('allows the same-origin Clerk organizer scanner without an API key', async () => {
    const response = await post(batchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.summary).toEqual({ checkedIn: 1, duplicates: 0, conflicts: 0 });
    expect(mocks.requireCheckinOrAdminApi).toHaveBeenCalledTimes(2);
    expect(mocks.requireCheckinOrAdminApi).toHaveBeenNthCalledWith(1);
    expect(mocks.requireCheckinOrAdminApi).toHaveBeenNthCalledWith(2, 'event-1');
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).toHaveBeenCalledWith('event-1', expect.any(Array));
  });

  it('rejects cross-origin browser-session writes before checking Clerk', async () => {
    const response = await post(
      batchRequest(undefined, { origin: 'https://attacker.example' })
    );

    expect(response.status).toBe(403);
    expect(mocks.requireCheckinOrAdminApi).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
  });

  it('never falls back to Clerk when an invalid Bearer header is present', async () => {
    mocks.validateApiKey.mockResolvedValue(
      NextResponse.json({ error: 'Invalid API key' }, { status: 401 })
    );
    const response = await post(
      batchRequest(undefined, { authorization: 'Bearer invalid' })
    );

    expect(response.status).toBe(401);
    expect(mocks.validateApiKey).toHaveBeenCalledWith(
      expect.any(NextRequest),
      'checkin:write'
    );
    expect(mocks.requireCheckinOrAdminApi).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
  });

  it('blocks an event-scoped API key from another event', async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-2',
      scopes: ['checkin:write'],
    });
    const response = await post(
      batchRequest(undefined, { authorization: 'Bearer valid-but-wrong-event' })
    );

    expect(response.status).toBe(403);
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
  });

  it('keeps valid API-key clients on the existing Bearer path', async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-1',
      scopes: ['checkin:write'],
    });
    const response = await post(
      batchRequest(undefined, { authorization: 'Bearer valid' })
    );

    expect(response.status).toBe(200);
    expect(mocks.requireCheckinOrAdminApi).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).toHaveBeenCalledOnce();
  });

  it('rejects oversized batches instead of partially applying them', async () => {
    const response = await post(
      batchRequest(Array.from({ length: MAX_CHECK_IN_BATCH_SIZE + 1 }, () => ({})))
    );

    expect(response.status).toBe(400);
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
  });
});
