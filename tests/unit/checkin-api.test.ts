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
  memberFindMany: vi.fn(),
  memberUpdateMany: vi.fn(),
  validateApiKey: vi.fn(),
  resolveCurrentIdentity: vi.fn(),
  reconcileBatch: vi.fn(),
  reconcileSingle: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { count: mocks.registrationCount },
    eventMember: {
      findMany: mocks.memberFindMany,
      updateMany: mocks.memberUpdateMany,
    },
  },
}));
vi.mock('@/lib/api-auth', () => ({
  validateApiKey: mocks.validateApiKey,
}));
vi.mock('@/lib/auth', () => ({
  resolveCurrentIdentity: mocks.resolveCurrentIdentity,
  isIdentityProviderConfigured: () => true,
  redirectFailClosed: vi.fn(),
  requireCheckinAdminOrDemoSession: vi.fn(),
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
    mocks.memberFindMany.mockResolvedValue([]);
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    mocks.resolveCurrentIdentity.mockResolvedValue({
      status: 'ok',
      subject: 'user_admin',
      actor: {
        id: 'user_admin',
        email: 'admin@example.com',
        verifiedEmails: ['admin@example.com'],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: 'admin',
      },
    });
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
    expect(mocks.resolveCurrentIdentity).toHaveBeenCalledOnce();
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).toHaveBeenCalledWith('event-1', expect.any(Array));
  });

  it('rejects cross-origin browser-session writes before checking Clerk', async () => {
    const response = await post(
      batchRequest(undefined, { origin: 'https://attacker.example' })
    );

    expect(response.status).toBe(403);
    expect(mocks.resolveCurrentIdentity).not.toHaveBeenCalled();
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
    expect(mocks.resolveCurrentIdentity).not.toHaveBeenCalled();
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
    expect(mocks.resolveCurrentIdentity).not.toHaveBeenCalled();
    expect(mocks.reconcileBatch).toHaveBeenCalledOnce();
  });

  it('denies an install-wide checkin role with no membership on this event', async () => {
    mocks.resolveCurrentIdentity.mockResolvedValue({
      status: 'ok',
      subject: 'user_door',
      actor: {
        id: 'user_door',
        email: 'door@example.com',
        verifiedEmails: ['door@example.com'],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: 'checkin',
      },
    });
    mocks.memberFindMany.mockResolvedValue([]);

    const response = await post(batchRequest());

    expect(response.status).toBe(403);
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
    expect(mocks.memberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: 'event-1', status: 'ACTIVE' }),
      }),
    );
  });

  it('allows a CHECKIN membership on this event and ignores a different event', async () => {
    mocks.resolveCurrentIdentity.mockResolvedValue({
      status: 'ok',
      subject: 'user_door',
      actor: {
        id: 'user_door',
        email: 'door@example.com',
        verifiedEmails: ['door@example.com'],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: 'checkin',
      },
    });
    mocks.memberFindMany.mockImplementation(async (query: { where: { eventId: string } }) =>
      query.where.eventId === 'event-1'
        ? [{ id: 'em_1', role: 'CHECKIN', status: 'ACTIVE', userId: 'user_door' }]
        : [],
    );

    const response = await post(batchRequest());

    expect(response.status).toBe(200);
    expect(mocks.reconcileBatch).toHaveBeenCalledWith('event-1', expect.any(Array));
    expect(mocks.memberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: 'event-1' }),
      }),
    );
  });

  it('omits attendee email for CHECKIN when the scan has no QR code', async () => {
    mocks.resolveCurrentIdentity.mockResolvedValue({
      status: 'ok',
      subject: 'user_door',
      actor: {
        id: 'user_door',
        email: 'door@example.com',
        verifiedEmails: ['door@example.com'],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: 'checkin',
      },
    });
    mocks.memberFindMany.mockResolvedValue([
      {
        id: 'em_1',
        role: 'CHECKIN',
        status: 'ACTIVE',
        userId: 'user_door',
        email: 'door@example.com',
      },
    ]);
    mocks.reconcileBatch.mockResolvedValue([
      {
        clientScanId: 'scan-1',
        status: 'checked_in',
        message: 'Attendee checked in successfully.',
        attendee: {
          id: 'reg_1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          avatarUrl: null,
          ticketTypeName: 'General',
          status: 'CHECKED_IN',
          checkInAt: '2026-07-19T15:00:00.000Z',
        },
      },
    ]);

    const response = await post(
      batchRequest([
        {
          clientScanId: 'scan-1',
          registrationId: 'reg_1',
          scannedAt: '2026-07-19T15:00:00.000Z',
        },
      ]),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.results[0].attendee.email).toBe('');
  });

  it('keeps attendee email for CHECKIN when the scan includes a QR code', async () => {
    mocks.resolveCurrentIdentity.mockResolvedValue({
      status: 'ok',
      subject: 'user_door',
      actor: {
        id: 'user_door',
        email: 'door@example.com',
        verifiedEmails: ['door@example.com'],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: 'checkin',
      },
    });
    mocks.memberFindMany.mockResolvedValue([
      {
        id: 'em_1',
        role: 'CHECKIN',
        status: 'ACTIVE',
        userId: 'user_door',
        email: 'door@example.com',
      },
    ]);
    mocks.reconcileBatch.mockResolvedValue([
      {
        clientScanId: 'scan-1',
        status: 'checked_in',
        message: 'Attendee checked in successfully.',
        attendee: {
          id: 'reg_1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          avatarUrl: null,
          ticketTypeName: 'General',
          status: 'CHECKED_IN',
          checkInAt: '2026-07-19T15:00:00.000Z',
        },
      },
    ]);

    const response = await post(batchRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.results[0].attendee.email).toBe('ada@example.com');
  });

  it('rejects oversized batches instead of partially applying them', async () => {
    const response = await post(
      batchRequest(Array.from({ length: MAX_CHECK_IN_BATCH_SIZE + 1 }, () => ({})))
    );

    expect(response.status).toBe(400);
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
  });
  it.each(['batch', 'single'])('rejects a %s body event id that disagrees with the resolved event', async (mode) => {
    const response = await post(new NextRequest('http://localhost/api/v1/events/event-one/checkin', {
      method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ eventId: 'other-event', ...(mode === 'batch' ? { scans: [{}] } : { registrationId: 'reg-1' }) }),
    }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'You do not have permission to perform this action' });
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
    expect(mocks.reconcileSingle).not.toHaveBeenCalled();
  });

  it.each(['REVOKED', 'REMOVED', 'missing', 'different-user', 'different-email'])('denies %s membership before registration writes', async (state) => {
    mocks.resolveCurrentIdentity.mockResolvedValue({ status: 'ok', subject: 'staff', actor: { id: 'staff', role: 'checkin', email: 'staff@example.com' } });
    mocks.memberFindMany.mockResolvedValue(state === 'missing' ? [] : [{ id: 'member', role: 'CHECKIN',
      status: ['REVOKED', 'REMOVED'].includes(state) ? state : 'ACTIVE',
      userId: state === 'different-user' ? 'another' : 'staff',
      email: state === 'different-email' ? 'another@example.com' : 'staff@example.com' }]);
    const response = await post(batchRequest());
    expect(response.status).toBe(403);
    expect(mocks.reconcileBatch).not.toHaveBeenCalled();
    expect(mocks.reconcileSingle).not.toHaveBeenCalled();
  });

});
