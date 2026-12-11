/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  site: vi.fn(), event: vi.fn(),
  venue: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() }, room: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() }, auditLog: { create: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn(),
}));
vi.mock('@/lib/event-permission', () => ({ requireSiteAdmin: mocks.site, requireEventPermission: mocks.event }));
vi.mock('@/lib/db', () => ({ prisma: mocks }));
import { VENUE_SELECT, ROOM_SELECT } from '@/lib/services/venues';
import { handleMcpRequest } from '@/lib/mcp-server';
import { getVenues, createVenue, updateVenue, createRoom, updateRoom } from '@/app/(admin)/organizer/venues/actions';
const fields = { name: 'Venue', address: 'Street', city: 'City', state: 'State', zip: '12345', country: 'USA', wifiNetwork: 'Guest', wifiPassword: 'fixture-only' };
beforeEach(() => { vi.resetAllMocks(); mocks.site.mockResolvedValue('organizer-fixture'); mocks.event.mockResolvedValue('organizer-fixture');
  mocks.$transaction.mockImplementation(async fn => fn(mocks));
  mocks.venue.findUnique.mockResolvedValue({ ...fields, id: 'v', country: 'USA' });
  mocks.room.findFirst.mockResolvedValue({ id: 'r', venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity: 20, softCapacity: 10 });
  for (const [model, id] of [[mocks.venue, 'v'], [mocks.room, 'r']] as const) for (const method of ['create', 'update'] as const) model[method].mockImplementation(async ({ data }) => ({ id, ...data })); });
it('preserves site-admin venue authorization, returns, defaults, URL normalization and writable Wi-Fi', async () => {
  expect(await createVenue({ ...fields, country: undefined, website: ' HTTPS://EXAMPLE.COM ' })).toEqual({ success: true, venueId: 'v' });
  expect(mocks.site).toHaveBeenCalledTimes(1);
  expect(mocks.venue.create).toHaveBeenCalledWith({ data: { ...fields, country: 'USA', website: 'https://example.com/' }, select: { ...VENUE_SELECT, wifiPassword: true } });
  expect(await updateVenue({ ...fields, name: 'Changed', id: 'v' })).toEqual({ success: true });
  expect(mocks.venue.update).toHaveBeenCalledWith({ where: { id: 'v' }, data: { ...fields, name: 'Changed', country: 'USA' }, select: { ...VENUE_SELECT, wifiPassword: true } });
  mocks.site.mockRejectedValue(new Error('Unauthorized'));
  mocks.venue.create.mockClear(); mocks.venue.update.mockClear();
  expect(await createVenue(fields)).toEqual({ success: false, error: 'Unauthorized' });
  expect(await updateVenue({ ...fields, name: 'Changed', id: 'v' })).toEqual({ success: false, error: 'Unauthorized' });
  expect(mocks.venue.create).not.toHaveBeenCalled(); expect(mocks.venue.update).not.toHaveBeenCalled();
});
it('retains booth layouts, nested ordering and unrestricted organizer venue output', async () => {
  const venues = [{ ...fields, id: 'v', rooms: [], boothLayouts: [{ id: 'layout', booths: [{ id: 'booth' }] }] }];
  mocks.venue.findMany.mockResolvedValue(venues);
  expect(await getVenues()).toEqual({ success: true, venues });
  expect(mocks.site).toHaveBeenCalledTimes(1);
  expect(mocks.venue.findMany).toHaveBeenCalledWith({ include: { rooms: { orderBy: { name: 'asc' } }, boothLayouts: { orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], include: { booths: { orderBy: [{ displayOrder: 'asc' }, { boothNumber: 'asc' }] } } } }, orderBy: { name: 'asc' } });
});
it('preserves room defaults, event permission and omitted capacity with shared softCapacity validation', async () => {
  const input = { venueId: 'v', name: 'Room', roomType: 'BREAKOUT' as const, softCapacity: 5 };
  expect(await createRoom(input)).toEqual({ success: true, roomId: 'r' });
  const data = { ...input, capacity: null, accessibleEntrance: true, isActive: true };
  expect(mocks.room.create).toHaveBeenCalledWith({ data, select: ROOM_SELECT });
  expect(await updateRoom({ ...input, id: 'r' })).toEqual({ success: true });
  expect(mocks.event).toHaveBeenCalledWith('event:manage', { resource: 'room', id: 'r' });
  expect(mocks.room.update).toHaveBeenCalledWith({ where: { id: 'r' }, data: { name: 'Room', roomType: 'BREAKOUT', softCapacity: 5 }, select: ROOM_SELECT });
});
it.each([0, -1, 1.5])('invalid organizer capacity %s returns a field-specific error and never writes', async capacity => {
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity })).toEqual({ success: false, error: 'VALIDATION: capacity: Capacity must be a positive whole number when set' });
  expect(mocks.room.create).not.toHaveBeenCalled();
});

it.each([{ name: '  ' }, { softCapacity: 0 }, { softCapacity: 21 }])('organizer and MCP reject the same room patch %j without mutation', async patch => {
  expect((await updateRoom({ id: 'r', venueId: 'v', name: 'Room', roomType: 'BREAKOUT', ...patch })).success).toBe(false);
  const result = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_room', arguments: { id: 'r', ...patch, confirm: true } } }, { keyId: 'fixture', role: 'cos_admin', eventId: null, scopes: ['mcp'] });
  expect(result.error?.message).toContain('VALIDATION');
  expect(mocks.room.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it('organizer normalizes and locks updates and audits authenticated actors without Wi-Fi values', async () => {
  await updateVenue({ ...fields, name: '  Renamed  ', id: 'v', wifiPassword: 'changed-fixture' });
  expect(mocks.$transaction).toHaveBeenCalledOnce(); expect(mocks.$queryRaw).toHaveBeenCalledOnce();
  expect(mocks.venue.update.mock.calls[0][0].data.name).toBe('Renamed');
  const audit = mocks.auditLog.create.mock.calls[0][0].data;
  expect(audit).toMatchObject({ actorType: 'HUMAN', actorId: 'organizer-fixture', action: 'UPDATE_VENUE', diff: { name: { before: 'Venue', after: 'Renamed' }, wifiPassword: { changed: true } } });
  expect(JSON.stringify(audit)).not.toContain('changed-fixture');
});
it('rejects explicit blank country identically for organizer and MCP', async () => {
  expect((await createVenue({ ...fields, country: '' })).success).toBe(false);
  const result = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_venue', arguments: { name: 'Venue', address: 'Street', city: 'City', state: 'State', zip: '12345', country: '', confirm: true } } }, { keyId: 'fixture', role: 'cos_admin', eventId: null, scopes: ['mcp'] });
  expect(result.error?.message).toContain('VALIDATION: country');
  expect(mocks.venue.create).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
