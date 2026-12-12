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
import { organizerVenueError, VenueValidationError } from '@/lib/services/venue-validation';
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
  expect(mocks.venue.update).toHaveBeenCalledWith({ where: { id: 'v' }, data: { name: 'Changed' }, select: { ...VENUE_SELECT, wifiPassword: true } });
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
it('preserves room defaults, site-admin permission and omitted capacity with shared softCapacity validation', async () => {
  const input = { venueId: 'v', name: 'Room', roomType: 'BREAKOUT' as const, softCapacity: 5 };
  expect(await createRoom(input)).toEqual({ success: true, roomId: 'r' });
  const data = { ...input, capacity: null, accessibleEntrance: true, isActive: true };
  expect(mocks.room.create).toHaveBeenCalledWith({ data, select: ROOM_SELECT });
  expect(await updateRoom({ ...input, id: 'r' })).toEqual({ success: true });
  expect(mocks.site).toHaveBeenCalledTimes(2);
  expect(mocks.event).not.toHaveBeenCalled();
  expect(mocks.room.update).toHaveBeenCalledWith({ where: { id: 'r' }, data: { name: 'Room', roomType: 'BREAKOUT', softCapacity: 5 }, select: ROOM_SELECT });
});
it.each([0, -1, 1.5])('invalid organizer capacity %s returns a field-specific error and never writes', async capacity => {
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity })).toEqual({ success: false, error: 'Capacity must be a positive whole number when set' });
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
it.each([undefined, '', 'Canada'])('organizer defaults absent/blank country %j on create and update', async country => {
  expect((await createVenue({ ...fields, country })).success).toBe(true);
  expect(mocks.venue.create.mock.calls[0][0].data.country).toBe(country || 'USA');
  mocks.venue.findUnique.mockResolvedValue({ ...fields, id: 'v', country: 'France' });
  expect(await updateVenue({ id: 'v', country })).toEqual({ success: true });
  expect(mocks.venue.update.mock.calls[0][0].data.country).toBe(country || 'USA');
});
it('organizer blank nullable fields are null and unchanged saves have no write or audit', async () => {
  const empty = { parkingInfo: null, accessibilityInfo: null, wifiNetwork: null, wifiPassword: null, emergencyContact: null };
  mocks.venue.findUnique.mockResolvedValue({ ...fields, id: 'v', ...empty });
  const input = { ...fields, id: 'v', ...Object.fromEntries(Object.keys(empty).map(key => [key, ''])) };
  expect(await updateVenue(input)).toEqual({ success: true });
  expect(mocks.venue.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
  expect(await updateVenue({ ...input, name: 'Repair', emergencyContact: 'contact-fixture' })).toEqual({ success: true });
  expect(mocks.venue.update.mock.calls[0][0].data).toEqual({ name: 'Repair', emergencyContact: 'contact-fixture' });
  expect(mocks.auditLog.create.mock.calls[0][0].data.diff).toEqual({ name: { before: fields.name, after: 'Repair' }, emergencyContact: { changed: true } });
  expect((await createVenue(input)).success).toBe(false); // id is not a create field.
  const { id: _id, ...create } = input;
  expect((await createVenue(create)).success).toBe(true);
  expect(mocks.venue.create.mock.calls[0][0].data).toMatchObject(empty);
});
it.each(['address', 'parkingInfo', 'accessibilityInfo'])('organizer can resubmit unchanged legacy %s but cannot replace it with oversized text', async field => {
  const legacy = 'x'.repeat(3000);
  mocks.venue.findUnique.mockResolvedValue({ ...fields, id: 'v', [field]: legacy });
  expect(await updateVenue({ ...fields, id: 'v', [field]: legacy, website: 'https://example.com' })).toEqual({ success: true });
  expect(mocks.venue.update.mock.calls[0][0].data).toEqual({ website: 'https://example.com/' });
  vi.clearAllMocks();
  expect((await updateVenue({ id: 'v', [field]: legacy + 'x' })).success).toBe(false);
  expect(mocks.venue.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it('organizer errors retain required fields and URL reasons and hide unknown failures', async () => {
  for (const field of ['name', 'address', 'city', 'state', 'zip']) {
    for (const value of ['', undefined]) expect(await createVenue({ ...fields, [field]: value })).toEqual({ success: false, error: 'Name, address, city, state, and zip are required' });
  }
  expect(await createRoom({ venueId: 'v', name: '', roomType: 'BREAKOUT' })).toEqual({ success: false, error: 'Room name is required' });
  expect(await updateVenue({ id: 'v', mapUrl: 'ftp://example.com/map' })).toEqual({ success: false, error: 'Venue map URL must use HTTP or HTTPS.' });
  mocks.venue.create.mockRejectedValue(new Error('private database failure'));
  expect(await createVenue(fields)).toEqual({ success: false, error: 'Failed to create venue' });
  expect(mocks.venue.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it.each([
  ['name', 'x'.repeat(201), 'Name is invalid.'],
  ['address', 'x'.repeat(201), 'Address is invalid.'],
  ['parkingInfo', 'x'.repeat(2001), 'Parking information is invalid.'],
] as const)('organizer venue validation identifies invalid %s without writing', async (field, value, error) => {
  expect(await createVenue({ ...fields, [field]: value })).toEqual({ success: false, error });
  expect(mocks.venue.create).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it('does not mix separate venue issues when classifying a required-field error', async () => {
  expect(await createVenue({ ...fields, name: 'x'.repeat(201), zip: '' })).toEqual({ success: false, error: 'Name, Zip are invalid.' });
  expect(mocks.venue.create).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it('organizer room validation identifies invalid room type and equipment without writing', async () => {
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'INVALID' as 'BREAKOUT' })).toEqual({ success: false, error: 'Room type is invalid.' });
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', avEquipment: 'projector' as never })).toEqual({ success: false, error: 'AV equipment is invalid.' });
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', notes: 'x'.repeat(2001) })).toEqual({ success: false, error: 'Notes is invalid.' });
  expect(mocks.room.create).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it('formats nested organizer fields safely and preserves the MCP machine contract', () => {
  const nested = new VenueValidationError(['avEquipment.0'], 'invalid', 'Invalid field');
  expect(organizerVenueError(nested, 'Failed to create room')).toBe('AV equipment is invalid.');
  expect(nested.machineMessage()).toBe('VALIDATION: avEquipment.0: Invalid field');

  const unknown = new VenueValidationError(['hostile.value'], 'invalid', 'Invalid field');
  expect(organizerVenueError(unknown, 'Failed to create room')).toBe('A submitted field is invalid.');
  expect(organizerVenueError(new Error('private validation failure'), 'Failed to create room')).toBe('Failed to create room');
});
it.each([['name', 201], ['notes', 2001]] as const)('organizer preserves unchanged legacy room %s during a capacity edit', async (field, length) => {
  const legacy = 'x'.repeat(length);
  const stored = { id: 'r', venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity: 20, softCapacity: 10, [field]: legacy };
  mocks.room.findFirst.mockResolvedValue(stored);
  mocks.room.update.mockImplementation(async ({ data }) => ({ ...stored, ...data }));
  expect(await updateRoom({ id: 'r', [field]: legacy, capacity: 30 })).toEqual({ success: true });
  expect(await mocks.room.update.mock.results[0].value).toMatchObject({ [field]: legacy, capacity: 30, softCapacity: 10 });
  expect(mocks.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.room.findFirst.mock.invocationCallOrder[0]);
  expect(mocks.auditLog.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ action: 'UPDATE_ROOM', diff: { capacity: { before: 20, after: 30 } } }) });
  expect(JSON.stringify(mocks.auditLog.create.mock.calls)).not.toContain(legacy);
  vi.clearAllMocks();
  expect(await updateRoom({ id: 'r', [field]: 'y'.repeat(length), capacity: 30 })).toEqual({ success: false, error: field === 'name' ? 'Name is invalid.' : 'Notes is invalid.' });
  expect(mocks.room.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
  expect(await updateRoom({ id: 'r', [field]: legacy, capacity: 5 })).toEqual({ success: false, error: 'Soft capacity cannot exceed capacity' });
  expect(mocks.room.update).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
it.each([
  [{ name: '' }, 'Name, Capacity are invalid.'],
  [{ notes: 'x'.repeat(2001) }, 'Capacity, Notes are invalid.'],
] as const)('classifies mixed room validation failures safely: %j', async (patch, error) => {
  expect(await createRoom({ venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity: 0, ...patch })).toEqual({ success: false, error });
  expect(mocks.room.create).not.toHaveBeenCalled(); expect(mocks.auditLog.create).not.toHaveBeenCalled();
});
