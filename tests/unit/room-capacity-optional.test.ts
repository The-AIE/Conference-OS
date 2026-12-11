/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeOptionalRoomCapacity,
  validateRoomCapacityField,
} from '../../src/lib/room-capacity';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  roomCreate: vi.fn(),
  roomUpdate: vi.fn(), roomFind: vi.fn(), venueFind: vi.fn(), transaction: vi.fn(), query: vi.fn(), audit: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction, $queryRaw: mocks.query, auditLog: { create: mocks.audit }, venue: { findUnique: mocks.venueFind },
    room: {
      create: mocks.roomCreate,
      update: mocks.roomUpdate, findFirst: mocks.roomFind,
    },
  },
}));

import { createRoom, updateRoom } from '../../src/app/(admin)/organizer/venues/actions';

describe('validateRoomCapacityField (client)', () => {
  it('allows blank/null capacity (optional)', () => {
    expect(validateRoomCapacityField(null, undefined)).toBeNull();
  });

  it('allows a positive capacity', () => {
    expect(validateRoomCapacityField(100, undefined)).toBeNull();
    expect(validateRoomCapacityField(100, 80)).toBeNull();
  });

  it('rejects non-positive capacity when a value is entered', () => {
    expect(validateRoomCapacityField(0, undefined)).toMatch(/positive/i);
    expect(validateRoomCapacityField(-5, undefined)).toMatch(/positive/i);
  });

  it('rejects soft capacity above hard capacity only when hard is set', () => {
    expect(validateRoomCapacityField(50, 80)).toMatch(/soft capacity/i);
    // Soft alone with no hard capacity is allowed
    expect(validateRoomCapacityField(null, 80)).toBeNull();
  });
});

describe('normalizeOptionalRoomCapacity (server)', () => {
  it('maps blank/null/undefined to null (unlimited/unknown)', () => {
    expect(normalizeOptionalRoomCapacity(null)).toEqual({
      ok: true,
      capacity: null,
    });
    expect(normalizeOptionalRoomCapacity(undefined)).toEqual({
      ok: true,
      capacity: null,
    });
  });

  it('accepts positive integers', () => {
    expect(normalizeOptionalRoomCapacity(42)).toEqual({
      ok: true,
      capacity: 42,
    });
  });

  it('rejects 0 and non-integers (no zero sentinel)', () => {
    expect(normalizeOptionalRoomCapacity(0).ok).toBe(false);
    expect(normalizeOptionalRoomCapacity(1.5).ok).toBe(false);
  });
});

describe('createRoom / updateRoom without capacity (#1251)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.transaction.mockImplementation(async fn => fn({ room: { findFirst: mocks.roomFind, create: mocks.roomCreate, update: mocks.roomUpdate }, venue: { findUnique: mocks.venueFind }, $queryRaw: mocks.query, auditLog: { create: mocks.audit } }));
    mocks.roomFind.mockResolvedValue({ id: 'room-1', name: 'Original', venueId: 'venue-1', capacity: 20, softCapacity: null, roomType: 'BREAKOUT' });
    mocks.venueFind.mockResolvedValue({ id: 'venue-1' });
    mocks.roomCreate.mockResolvedValue({ id: 'room-1' });
    mocks.roomUpdate.mockResolvedValue({ id: 'room-1' });
  });

  it('creates a room with null capacity when capacity is omitted', async () => {
    const result = await createRoom({
      venueId: 'venue-1',
      name: 'Uncapped Hall',
      roomType: 'BREAKOUT',
    });

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ success: true, roomId: 'room-1' });
    expect(mocks.roomCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'venue-1',
          name: 'Uncapped Hall',
          capacity: null,
          roomType: 'BREAKOUT',
        }),
      })
    );
  });

  it('creates a room when capacity is explicitly null', async () => {
    const result = await createRoom({
      venueId: 'venue-1',
      name: 'Null Capacity Room',
      roomType: 'WORKSHOP',
      capacity: null,
    });

    expect(result.success).toBe(true);
    expect(mocks.roomCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ capacity: null }),
      })
    );
  });

  it('updates a room clearing capacity to null', async () => {
    const result = await updateRoom({
      id: 'room-1',
      venueId: 'venue-1',
      name: 'Updated Room',
      roomType: 'BREAKOUT',
      capacity: null,
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'room',
      id: 'room-1',
    });
    expect(result).toEqual({ success: true });
    expect(mocks.roomUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'room-1' },
        data: expect.objectContaining({
          name: 'Updated Room',
          capacity: null,
        }),
      })
    );
  });

  it('preserves the existing capacity when the field is omitted from the update', async () => {
    // Regression guard: omitting `capacity` must leave the stored value
    // alone (Prisma treats `undefined` as "don't touch this field"), not
    // silently wipe it to null the way passing an explicit null does above.
    const result = await updateRoom({
      id: 'room-1',
      venueId: 'venue-1',
      name: 'Renamed Only',
      roomType: 'BREAKOUT',
    });

    expect(result).toEqual({ success: true });
    expect(mocks.roomUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'room-1' },
        data: expect.objectContaining({
          name: 'Renamed Only',
        }),
      })
    );
    expect(mocks.roomUpdate.mock.calls[0][0].data).not.toHaveProperty('capacity');
  });

  it('still rejects create when name is missing (capacity no longer required)', async () => {
    const result = await createRoom({
      venueId: 'venue-1',
      name: '',
      roomType: 'BREAKOUT',
      capacity: null,
    });

    expect(result.success).toBe(false);
    expect(mocks.roomCreate).not.toHaveBeenCalled();
  });

  it('rejects non-positive capacity values on write', async () => {
    const result = await createRoom({
      venueId: 'venue-1',
      name: 'Bad Cap',
      roomType: 'BREAKOUT',
      capacity: 0,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/positive/i);
    expect(mocks.roomCreate).not.toHaveBeenCalled();
  });

  it('does not create or update a room when the gate denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const created = await createRoom({
      venueId: 'venue-1',
      name: 'Uncapped Hall',
      roomType: 'BREAKOUT',
    });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(created).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.roomCreate).not.toHaveBeenCalled();

    const updated = await updateRoom({
      id: 'room-1',
      venueId: 'venue-1',
      name: 'Updated Room',
      roomType: 'BREAKOUT',
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'room',
      id: 'room-1',
    });
    expect(updated).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.roomUpdate).not.toHaveBeenCalled();
  });
});
