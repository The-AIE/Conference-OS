/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  site: vi.fn(), event: vi.fn(),
  venue: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() }, room: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('@/lib/event-permission', () => ({ requireSiteAdmin: mocks.site, requireEventPermission: mocks.event }));
vi.mock('@/lib/db', () => ({ prisma: { venue: mocks.venue, room: mocks.room } }));
import { getVenues, createVenue, updateVenue, createRoom, updateRoom } from '@/app/(admin)/organizer/venues/actions';
const fields = { name: 'Venue', address: 'Street', city: 'City', state: 'State', zip: '12345', country: '', wifiNetwork: 'Guest', wifiPassword: 'fixture-only' };
beforeEach(() => { vi.resetAllMocks(); mocks.venue.create.mockResolvedValue({ id: 'v' }); mocks.room.create.mockResolvedValue({ id: 'r' }); });
it('preserves site-admin venue authorization, returns, defaults, URL normalization and writable Wi-Fi', async () => {
  expect(await createVenue({ ...fields, website: ' HTTPS://EXAMPLE.COM ' })).toEqual({ success: true, venueId: 'v' });
  expect(mocks.site).toHaveBeenCalledTimes(1);
  expect(mocks.venue.create).toHaveBeenCalledWith({ data: { ...fields, country: 'USA', website: 'https://example.com/', mapUrl: null, floorPlanUrl: null, parkingInfo: undefined, accessibilityInfo: undefined, emergencyContact: undefined } });
  expect(await updateVenue({ ...fields, id: 'v' })).toEqual({ success: true });
  expect(mocks.venue.update).toHaveBeenCalledWith({ where: { id: 'v' }, data: { ...fields, country: 'USA', parkingInfo: undefined, accessibilityInfo: undefined, emergencyContact: undefined } });
  mocks.site.mockRejectedValue(new Error('Unauthorized'));
  mocks.venue.create.mockClear(); mocks.venue.update.mockClear();
  expect(await createVenue(fields)).toEqual({ success: false, error: 'Unauthorized' });
  expect(await updateVenue({ ...fields, id: 'v' })).toEqual({ success: false, error: 'Unauthorized' });
  expect(mocks.venue.create).not.toHaveBeenCalled(); expect(mocks.venue.update).not.toHaveBeenCalled();
});
it('retains booth layouts, nested ordering and unrestricted organizer venue output', async () => {
  const venues = [{ ...fields, id: 'v', rooms: [], boothLayouts: [{ id: 'layout', booths: [{ id: 'booth' }] }] }];
  mocks.venue.findMany.mockResolvedValue(venues);
  expect(await getVenues()).toEqual({ success: true, venues });
  expect(mocks.site).toHaveBeenCalledTimes(1);
  expect(mocks.venue.findMany).toHaveBeenCalledWith({ include: { rooms: { orderBy: { name: 'asc' } }, boothLayouts: { orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], include: { booths: { orderBy: [{ displayOrder: 'asc' }, { boothNumber: 'asc' }] } } } }, orderBy: { name: 'asc' } });
});
it('preserves room defaults, event permission, omitted capacity and organizer softCapacity permissiveness', async () => {
  const input = { venueId: 'v', name: 'Room', roomType: 'BREAKOUT' as const, softCapacity: 0 };
  expect(await createRoom(input)).toEqual({ success: true, roomId: 'r' });
  const data = { ...input, capacity: null, floor: undefined, building: undefined, avEquipment: undefined, accessibleEntrance: false, notes: undefined, isActive: true };
  expect(mocks.room.create).toHaveBeenCalledWith({ data });
  expect(await updateRoom({ ...input, id: 'r' })).toEqual({ success: true });
  const { venueId: _venueId, ...updated } = data;
  expect(mocks.event).toHaveBeenCalledWith('event:manage', { resource: 'room', id: 'r' });
  expect(mocks.room.update).toHaveBeenCalledWith({ where: { id: 'r' }, data: { ...updated, capacity: undefined } });
});
it.each([0, -1, 1.5])('invalid organizer capacity %s returns the original error and never writes', async capacity => {
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity })).toEqual({ success: false, error: 'Capacity must be a positive whole number when set' });
  expect(mocks.room.create).not.toHaveBeenCalled();
});
