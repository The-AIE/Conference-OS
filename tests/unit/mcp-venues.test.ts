/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomType } from '@prisma/client';
import type { McpAuthContext } from '@/lib/mcp-acl';
const db = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() });
  return { venue: model(), room: model(), event: model(), auditLog: { create: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn() };
});
vi.mock('@/lib/db', () => ({ prisma: db }));
import { handleMcpRequest, toolsForRole } from '@/lib/mcp-server';
import { BY_NAME } from '@/lib/mcp-tools/registry';
const venueKeys = 'id name address city state zip country website mapUrl parkingInfo accessibilityInfo wifiNetwork emergencyContact floorPlanUrl rooms'.split(' ').sort();
const roomKeys = 'id venueId name capacity softCapacity roomType floor building avEquipment accessibleEntrance notes isActive'.split(' ').sort();
const room = { id: 'r', venueId: 'v', name: 'Room', capacity: 20, softCapacity: 10, roomType: 'BREAKOUT', floor: null, building: null, avEquipment: null, accessibleEntrance: false, notes: null, isActive: true };
const venue = { id: 'v', name: 'Venue', address: 'Street', city: 'City', state: 'State', zip: '12345', country: 'USA', website: null, mapUrl: null, parkingInfo: null, accessibilityInfo: null, wifiNetwork: null, emergencyContact: null, floorPlanUrl: null, rooms: [room] };
const admin: McpAuthContext = { keyId: 'test-principal', role: 'cos_admin', eventId: null, scopes: ['mcp'] };
const scoped: McpAuthContext = { ...admin, role: 'event_admin', eventId: 'event-a' };
const creates = { create_venue: { name: 'Venue', address: 'Street', city: 'City', state: 'State', zip: '12345' }, create_room: { venueId: 'v', name: 'Room', roomType: 'BREAKOUT' } };
const writes = { ...creates, update_venue: { id: 'v', name: 'Changed' }, update_room: { id: 'r', name: 'Changed' } };
const names = ['list_venues', 'list_rooms', ...Object.keys(writes)];
async function call(name: string, args: Record<string, unknown> = {}, ctx = admin) {
  return handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
}
function data(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
}
function noWrites() {
  for (const method of [db.venue.create, db.venue.update, db.room.create, db.room.update, db.auditLog.create]) expect(method).not.toHaveBeenCalled();
}
function noBusiness() {
  noWrites();
  for (const model of [db.venue, db.room, db.event]) for (const method of [model.findMany, model.findFirst, model.findUnique]) expect(method).not.toHaveBeenCalled();
  expect(db.$transaction).not.toHaveBeenCalled(); expect(db.$queryRaw).not.toHaveBeenCalled();
}
it.each([
  [{ name: '' }, 'VALIDATION: name, capacity: Invalid field'],
  [{ notes: 'x'.repeat(2001) }, 'VALIDATION: capacity, notes: Invalid field'],
] as const)('classifies mixed MCP room validation failures safely: %j', async (patch, message) => {
  expect((await call('create_room', { ...creates.create_room, capacity: 0, ...patch, confirm: true })).error).toEqual({ code: -32000, message });
  noBusiness();
});
it.each(['list_venues', 'list_rooms'])('%s hides unknown event read failures at the MCP boundary', async tool => {
  db.event.findUnique.mockRejectedValue(new Error('Invalid prisma.event.findUnique() invocation: private-host'));
  const response = await call(tool, {}, scoped);
  expect(response.error).toEqual({ code: -32000, message: 'Internal server error' });
  expect(JSON.stringify(response)).not.toMatch(/prisma|private-host|invocation|Failed to read venues/);
  expect(db.room.findMany).not.toHaveBeenCalled(); noWrites();
});
it('list_rooms hides unknown room read failures at the MCP boundary', async () => {
  db.room.findMany.mockRejectedValue(new Error('Invalid prisma.room.findMany() invocation: private-host'));
  const response = await call('list_rooms', {}, scoped);
  expect(response.error).toEqual({ code: -32000, message: 'Internal server error' });
  expect(JSON.stringify(response)).not.toMatch(/prisma|private-host|invocation/); noWrites();
});
it.each(['list_venues', 'list_rooms'])('%s preserves typed authorization and scope denials before reads', async tool => {
  for (const role of [null, 'speaker_admin'] as const) {
    expect((await call(tool, {}, { ...scoped, role })).error).toEqual({ code: -32003, message: 'This tool requires the Event Administrator role or higher.' });
    noBusiness();
  }
  expect((await call(tool, { eventId: 'event-b' }, scoped)).error).toEqual({ code: -32602, message: "eventId does not match this API key's event scope." });
  noBusiness();
});
beforeEach(() => {
  vi.resetAllMocks();
  db.venue.findUnique.mockResolvedValue(Object.fromEntries(Object.entries(venue).filter(([key]) => key !== 'rooms'))); db.venue.findFirst.mockResolvedValue(venue); db.venue.findMany.mockResolvedValue([venue]);
  db.room.findUnique.mockResolvedValue(room); db.room.findFirst.mockResolvedValue(room); db.room.findMany.mockResolvedValue([room]);
  db.event.findUnique.mockResolvedValue({ venueId: 'v', venue });
  for (const [model, row] of [[db.venue, venue], [db.room, room]] as const) {
    model.create.mockImplementation(async ({ data: fields }) => ({ ...row, ...fields }));
    model.update.mockImplementation(async ({ data: fields }) => ({ ...row, ...fields }));
  }
  db.$transaction.mockImplementation(async fn => fn(db));
  db.auditLog.create.mockResolvedValue({ id: 'persisted-audit', createdAt: new Date('2026-12-01') });
});
describe('venue MCP contract #172', () => {
  it.each([null, 'event_admin', 'cos_admin'] as const)('exact venue exposure for role %s', role => {
    expect(toolsForRole(role).map(t => t.name).filter(n => names.includes(n)).sort()).toEqual((role === null ? [] : role === 'event_admin' ? names.slice(0, 2) : names).sort());
  });
  it('registers event reads and no-event system writes with truthful descriptions', () => {
    for (const name of names) {
      const tool = BY_NAME.get(name)!;
      expect(tool).toBeDefined();
      expect(tool.tier).toBe(name.startsWith('list_') ? 'event' : 'system');
      expect(tool.write).toBe(!name.startsWith('list_'));
      if (tool.write) { expect(tool.noEventTarget).toBe(true); expect(tool.def.description).toBe(`${name.startsWith('create_') ? 'Create a new' : 'Partially update a'} shared ${name.endsWith('venue') ? 'venue' : 'room'}. Last-write-wins updates; no version precondition. Requires an unscoped cos_admin API key. Omitted flags preview; dryRun false or confirm true applies; true/true is invalid. Omitted fields preserve values on update; null clears nullable fields. No writable Wi-Fi or booth fields.`); }
      else expect(tool.def.description).toBe(`Read only the targeted event’s linked venue${name === 'list_rooms' ? ' rooms' : ''}. Event-scoped keys inherit their event. System-wide keys must supply eventId. No Wi-Fi password or booth data.`);
      expect(tool.def.behaviorSummary).toBe(tool.def.description);
    }
  });
  it.each(['list_venues', 'list_rooms'])('%s requires event target and inherits only scoped event', async name => {
    expect((await call(name)).error?.code).toBe(-32602); noBusiness();
    data(await call(name, {}, scoped));
    expect(db.event.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'event-a' } }));
    vi.clearAllMocks();
    expect((await call(name, { eventId: 'event-b' }, scoped)).error?.code).toBe(-32602); noBusiness();
    data(await call(name, { eventId: 'event-b' }));
    expect(db.event.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'event-b' } }));
  });
  it('reads exact fields with name ordering and keeps legacy Wi-Fi output', async () => {
    const venues = data(await call('list_venues', {}, scoped));
    expect(Object.keys(venues[0]).sort()).toEqual(venueKeys);
    expect(Object.keys(venues[0].rooms[0]).sort()).toEqual(roomKeys);
    expect(Object.keys(data(await call('list_rooms', {}, scoped))[0]).sort()).toEqual(roomKeys);
    const queries = JSON.stringify([db.venue.findMany.mock.calls, db.event.findUnique.mock.calls, db.room.findMany.mock.calls]);
    expect(queries).toContain('"name":"asc"');
    expect(queries).not.toMatch(/wifiPassword|boothLayouts|VenueBooth/);
    db.event.findUnique.mockResolvedValue({ venue: { ...venue, wifiPassword: 'fixture-only' } });
    expect(data(await call('get_venue_info', {}, scoped)).wifiPassword).toBe('fixture-only');
  });
  it.each([{ venueId: null, venue: null }])('no linked venue returns empty lists: %j', async event => {
    db.event.findUnique.mockResolvedValue(event);
    expect(data(await call('list_venues', {}, scoped))).toEqual([]);
    expect(data(await call('list_rooms', {}, scoped))).toEqual([]);
  });
  it('validates selectors before reads and hides foreign/unknown venues', async () => {
    expect((await call('list_rooms', { venueId: 'v' })).error?.code).toBe(-32602); noBusiness();
    expect((await call('list_rooms', { eventId: 'event-a', venueId: 'v' }, scoped)).error).toEqual({ code: -32000, message: 'Internal server error' }); noBusiness();
    for (const args of [{ eventId: ' ' }, { eventId: 1 }, { venueId: ' ' }, { venueId: 1 }]) {
      const error = (await call('list_rooms', args, args.eventId === undefined ? scoped : admin)).error;
      if (error?.code === -32602) expect(error.message).toMatch(/eventId is required/);
      else {
        expect(error).toEqual({ code: -32000, message: 'Internal server error' });
        expect(error?.message).not.toMatch(/VALIDATION/);
      }
      noBusiness();
    }
    for (const venueId of ['foreign', 'unknown']) expect((await call('list_rooms', { venueId }, scoped)).error).toEqual({ code: -32000, message: 'Internal server error' });
    data(await call('list_rooms', { venueId: 'v' }, scoped));
    expect(db.event.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'event-a' } }));
    vi.clearAllMocks();
    data(await call('list_venues', { eventId: '  event-a  ' }));
    expect(db.event.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'event-a' } }));
    vi.clearAllMocks();
    data(await call('list_rooms', { venueId: '  v  ' }, scoped));
    expect(db.event.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'event-a' } }));
    expect(db.room.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { venueId: 'v' } }));
  });
  it.each(Object.keys(writes))('%s rejects all event principals before handler', async name => {
    for (const role of [null, 'speaker_admin', 'event_admin', 'cos_admin'] as const) {
      expect((await call(name, {}, { ...scoped, role })).error?.code).toBe(-32003); noBusiness();
    }
    expect((await call(name, {}, { ...admin, principalType: 'CLERK' })).error?.code).toBe(-32003); noBusiness();
  });
  it.each(Object.entries(writes).flatMap(([name, fields]) =>
    [undefined, null, 'true', 'false', 0, 1, [], {}].map(bad => ({ name, fields, bad })),
  ))('$name rejects nonboolean $bad flags before access', async ({ name, fields, bad }) => {
      for (const flag of ['dryRun', 'confirm']) { expect((await call(name, { ...fields, [flag]: bad })).error?.message).toContain('VALIDATION'); noBusiness(); }
    });
  it.each(Object.entries(writes).flatMap(([name, fields]) => [
    [{}, true], [{ dryRun: true }, true], [{ dryRun: false }, false], [{ confirm: true }, false], [{ confirm: false }, true],
    [{ dryRun: false, confirm: false }, false], [{ dryRun: false, confirm: true }, false], [{ dryRun: true, confirm: false }, true],
  ].map(([flags, preview]) => ({ name, fields, flags: flags as Record<string, boolean>, preview }))))('$name flags $flags preview=$preview', async ({ name, fields, flags, preview }) => {
    const value = data(await call(name, { ...fields, ...flags }));
    if (preview) { expect(value.dryRun).toBe(true); expect(value.current).toEqual(name.startsWith('create_') ? null : name.endsWith('venue') ? { ...venue, rooms: undefined } : room); noWrites(); }
    else { expect(value.name).toBe(fields.name); expect(db.auditLog.create).toHaveBeenCalledTimes(1); expect(db.$transaction).toHaveBeenCalledTimes(1); }
  });
  it.each(Object.entries(writes))('%s rejects contradictory flags and unknown fields', async (name, fields) => {
    expect((await call(name, { ...fields, dryRun: true, confirm: true })).error).toEqual({ code: -32000, message: 'VALIDATION: dryRun and confirm must be booleans and cannot both be true.' }); noBusiness();
    for (const key of ['wifiNetwork', 'wifiPassword', 'boothLayouts', 'events', 'rooms', 'updatedAt', 'floorPlanUrls', 'extra']) {
      expect((await call(name, { ...fields, [key]: 'bad' })).error?.message).toContain('VALIDATION'); noBusiness();
    }
  });
  it.each(['', ' ', '\u00a0\u2003\u202f', '\ufeff', '\u0085'])('rejects blank names %j', async name => {
    for (const [tool, fields] of Object.entries(writes)) { expect((await call(tool, { ...fields, name, confirm: true })).error?.message).toContain('VALIDATION'); noWrites(); }
  });
  it.each([0, -1, 1.5, '10', true, Number.NaN, Infinity, 2147483648])('rejects invalid capacities %j', async capacity => {
    for (const key of ['capacity', 'softCapacity']) for (const tool of ['create_room', 'update_room']) {
      expect((await call(tool, { ...writes[tool as keyof typeof writes], [key]: capacity, confirm: true })).error?.message).toContain('VALIDATION'); noWrites();
    }
  });
  it.each(Object.values(RoomType))('accepts room type %s', async roomType => {
    expect(data(await call('create_room', { ...creates.create_room, roomType })).wouldBe.roomType).toBe(roomType); noWrites();
    expect(BY_NAME.get('create_room')!.def.inputSchema.properties.roomType.description).toContain(roomType);
  });
  it('validates merged capacities and JSON-only equipment before writing', async () => {
    for (const params of [{ roomType: 'INVALID' }, { softCapacity: 21 }, { capacity: 5 }, { accessibleEntrance: null }, { isActive: null }]) {
      expect((await call('update_room', { id: 'r', ...params, confirm: true })).error?.message).toContain('VALIDATION'); noWrites();
    }
    for (const params of [{ capacity: null, softCapacity: 50 }, { capacity: 10, softCapacity: 10 }, { capacity: null, softCapacity: null }]) expect(data(await call('update_room', { id: 'r', ...params })).wouldBe).toMatchObject(params);
    for (const avEquipment of [1, true, 'screen', new Date(), new Map(), { bad: undefined }, { bad: NaN }, [undefined], { bad: () => 1 }]) {
      expect((await call('create_room', { ...creates.create_room, avEquipment, confirm: true })).error?.message).toContain('VALIDATION'); noWrites();
    }
    for (const avEquipment of [null, {}, [], { nested: [true, null, 2, 'screen'] }]) expect(data(await call('create_room', { ...creates.create_room, avEquipment })).wouldBe.avEquipment).toEqual(avEquipment);
  });
  it('preserves omitted values, clears nullable values, and audits only changed fields', async () => {
    const preview = data(await call('update_room', { id: 'r', notes: 'Note' }));
    expect(preview.wouldBe).toEqual({ ...room, notes: 'Note' }); noWrites();
    const saved = data(await call('update_venue', { id: 'v', name: 'Renamed', website: null, confirm: true }));
    expect(saved).toMatchObject({ name: 'Renamed', city: venue.city });
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorType: 'AGENT', actorId: admin.keyId, action: 'MCP_UPDATE_VENUE', entityType: 'venue', entityId: 'v', diff: { name: { before: 'Venue', after: 'Renamed' }, principalType: 'API_KEY' } }) });
  });
  it.each([{ notes: 'Repair' }, { capacity: 5 }, { softCapacity: 5 }, { softCapacity: null }])('preserves stored zero with patch %j', async patch => {
    const stored = { ...room, capacity: null, softCapacity: 0 };
    db.room.findFirst.mockResolvedValue(stored);
    db.room.update.mockImplementation(async ({ data }) => ({ ...stored, ...data }));
    expect(data(await call('update_room', { id: 'r', ...patch })).wouldBe).toEqual({ ...stored, ...patch }); noWrites();
    expect(data(await call('update_room', { id: 'r', ...patch, confirm: true }))).toEqual({ ...stored, ...patch, receipt: {
      auditId: 'persisted-audit', at: '2026-12-01T00:00:00.000Z', tool: 'update_room', changed: [{ entityType: 'room', entityId: 'r', fields: Object.keys(patch).sort() }],
    } });
  });
  it.each([null, '', ' ', '\u00a0\u2003\u202f', '\ufeff', '\u0085'])('rejects postal code %j in preview and apply without writes', async zip => {
    for (const confirm of [false, true]) {
      expect((await call('update_venue', { id: 'v', zip, confirm })).error?.message).toContain('VALIDATION'); noWrites();
      db.venue.findUnique.mockResolvedValue({ ...venue, zip });
      db.venue.update.mockImplementation(async ({ data }) => ({ ...venue, zip, ...data }));
      expect(data(await call('update_venue', { id: 'v', name: 'Repair', confirm }))).toMatchObject(confirm ? { name: 'Repair', zip } : { wouldBe: { name: 'Repair', zip } });
      vi.clearAllMocks();
    }
  });
  it.each([null, 'Replacement Contact, +1 202 555 0199'])('redacts emergency contact replacement %j from audit payload', async emergencyContact => {
    const before = 'Original Contact, +1 202 555 0188';
    db.venue.findUnique.mockResolvedValue({ ...venue, emergencyContact: before });
    expect(data(await call('update_venue', { id: 'v', emergencyContact, confirm: true })).emergencyContact).toBe(emergencyContact);
    const payload = db.auditLog.create.mock.calls[0][0].data;
    expect(payload).toMatchObject({ actorType: 'AGENT', actorId: admin.keyId, diff: { emergencyContact: { changed: true }, principalType: 'API_KEY' } });
    for (const value of ['Original Contact', '+1 202 555 0188', 'Replacement Contact', '+1 202 555 0199']) expect(JSON.stringify(payload)).not.toContain(value);
  });
  it('uses fixed not-found errors for missing, unknown and foreign update targets', async () => {
    for (const [tool, message] of [['update_venue', 'Venue not found.'], ['update_room', 'Room not found.']] as const) expect((await call(tool)).error).toEqual({ code: -32000, message });
    db.venue.findUnique.mockResolvedValue(null); db.room.findUnique.mockResolvedValue(null); db.room.findFirst.mockResolvedValue(null);
    expect((await call('create_room', creates.create_room)).error?.message).toBe('Venue not found.');
    expect((await call('update_venue', { id: 'missing' })).error?.message).toBe('Venue not found.');
    expect((await call('update_room', { id: 'r', venueId: 'foreign' })).error?.message).toBe('Room not found.'); noWrites();
  });
  it('requires create fields, defaults country and normalizes URLs', async () => {
    for (const [tool, input] of Object.entries(creates)) for (const key of Object.keys(input)) {
      const fields: Record<string, unknown> = { ...input }; delete fields[key]; expect((await call(tool, fields)).error?.message).toContain('VALIDATION'); noWrites();
    }
    expect(data(await call('create_venue', { ...creates.create_venue, website: ' HTTPS://EXAMPLE.COM ', floorPlanUrl: ' https://example.com/plan.png ' })).wouldBe).toMatchObject({ country: 'USA', website: 'https://example.com/', floorPlanUrl: 'https://example.com/plan.png' });
    expect((await call('create_venue', { ...creates.create_venue, floorPlanUrl: 'http://example.com/plan.png' })).error).toBeDefined(); noWrites();
  });
  it('clears every nullable field and rejects null on required scalar fields', async () => {
    for (const tool of ['update_venue', 'update_room']) {
      const properties = BY_NAME.get(tool)!.def.inputSchema.properties;
      for (const [key, field] of Object.entries(properties)) {
        if (['dryRun', 'confirm', 'id', 'venueId'].includes(key)) continue;
        const response = await call(tool, { id: tool.endsWith('venue') ? 'v' : 'r', [key]: null });
        if (Array.isArray(field.type) && field.type.includes('null')) expect(data(response).wouldBe[key]).toBeNull();
        else expect(response.error?.message).toContain('VALIDATION');
        noWrites();
      }
    }
  });
  it('denies read calls from null and speaker roles before business access', async () => {
    for (const role of [null, 'speaker_admin'] as const) for (const name of ['list_venues', 'list_rooms']) {
      expect((await call(name, {}, { ...scoped, role })).error?.code).toBe(-32003); noBusiness();
    }
  });
  it('keeps Prisma access out of the new MCP module', () => {
    expect(readFileSync('src/lib/mcp-tools/venues.ts', 'utf8')).not.toMatch(/\b(?:prisma|tx)\s*\.|auditLog\s*\.\s*create/);
  });
});

it.each([undefined, false])('defaults accessibleEntrance while preserving explicit %s', async accessibleEntrance => {
  const fields = { ...creates.create_room, ...(accessibleEntrance === undefined ? {} : { accessibleEntrance }) };
  expect(data(await call('create_room', fields)).wouldBe.accessibleEntrance).toBe(accessibleEntrance ?? true);
  expect(data(await call('create_room', { ...fields, confirm: true })).accessibleEntrance).toBe(accessibleEntrance ?? true);
  expect(BY_NAME.get('create_room')!.def.inputSchema.properties.accessibleEntrance.description).toBe('Defaults to true on create; omission preserves the value on update.');
});
it.each(['venue', 'room'])('skips id-only and normalized equal %s updates', async entity => {
  const { rooms: _rooms, ...venueRow } = venue;
  const row = entity === 'venue' ? venueRow : room;
  for (const patch of [{}, { name: row.name }, { name: `  ${row.name}  ` }]) {
    expect(data(await call(`update_${entity}`, { id: row.id, ...patch, confirm: true }))).toMatchObject(row);
    noWrites();
  }
  if (entity === 'room') {
    db.room.findFirst.mockResolvedValue({ ...room, avEquipment: { a: 1, b: 2 } });
    data(await call('update_room', { id: 'r', avEquipment: { b: 2, a: 1 }, confirm: true })); noWrites();
  }
});
it.each(['list_venues', 'list_rooms'])('%s distinguishes unknown and empty events for both authorized callers', async tool => {
  for (const ctx of [admin, scoped]) {
    const args = ctx.eventId ? {} : { eventId: 'missing' };
    vi.clearAllMocks();
    db.event.findUnique.mockResolvedValue(null);
    expect((await call(tool, args, ctx)).error).toEqual({ code: -32000, message: 'Internal server error' }); noWrites();
    db.event.findUnique.mockResolvedValue({ venueId: null, venue: null });
    expect(data(await call(tool, args, ctx))).toEqual([]);
    expect(db.auditLog.create).toHaveBeenCalledOnce();
    expect(db.auditLog.create.mock.calls[0][0].data.action).toBe('MCP_TOOL_CALL');
  }
});
it('reports stable paths without echoing rejected field values', async () => {
  for (const [tool, field, value] of [['update_venue', 'wifiNetwork', 'private'], ['update_venue', 'eventId', 'dummy'], ['update_room', 'capacity', 0], ['update_venue', 'website', 'javascript:bad']]) {
    const response = await call(tool as string, { id: 'v', [field]: value, confirm: true });
    expect(response.error?.message).toContain(`VALIDATION: ${field}`); noWrites();
  }
});
it('bounds text, equipment bytes, counts and depth before writes or audits', async () => {
  const nested = (depth: number) => { let value: unknown = true; while (depth--) value = [value]; return value; };
  const bytes = (size: number) => { const value = Array(8).fill('x'.repeat(2000)); value.push('x'.repeat(size - JSON.stringify([...value, '']).length)); return value; };
  const boundaries = [{ name: 'x'.repeat(200) }, { notes: 'x'.repeat(2000) }, { avEquipment: Array(128).fill(true) }, { avEquipment: nested(8) }, { avEquipment: bytes(16384) }, { avEquipment: [Array(128).fill(0), Array(128).fill(0), Array(128).fill(0), Array(123).fill(0)] }, { avEquipment: { ['x'.repeat(200)]: 'x'.repeat(2000) } }];
  for (const patch of boundaries) expect(data(await call('create_room', { ...creates.create_room, ...patch })).wouldBe).toMatchObject(patch);
  for (const patch of [{ name: 'x'.repeat(201) }, { name: ' '.repeat(201) + 'Name' }, { avEquipment: { ['x'.repeat(201)]: true } }, { avEquipment: ['x'.repeat(2001)] }, { avEquipment: Array(5).fill('é'.repeat(2000)) }, { notes: 'x'.repeat(2001) }, { avEquipment: Array(129).fill(true) }, { avEquipment: nested(9) }, { avEquipment: nested(20000) }, { avEquipment: bytes(16385) }, { avEquipment: Array(5).fill(Array(128).fill(0)) }]) {
    expect((await call('create_room', { ...creates.create_room, ...patch, confirm: true })).error?.message).toContain('VALIDATION'); noWrites();
  }
});
it('derives the exact room enum and permission reference from the registered tools', () => {
  for (const tool of ['create_room', 'update_room']) expect(BY_NAME.get(tool)!.def.inputSchema.properties.roomType.description).toBe(`${Object.values(RoomType).join(', ')}.`);
  const doc = readFileSync('docs/MCP-RBAC.md', 'utf8');
  const rows = doc.split('\n').filter(line => /^\| `(list_venues|list_rooms|create_venue|update_venue|create_room|update_room)` \|/.test(line));
  expect(rows).toHaveLength(6);
  for (const name of names) {
    const tool = BY_NAME.get(name)!;
    expect(rows).toContain(`| \`${name}\` | ${tool.tier} | ${tool.write ? 'write' : 'read'} | ${tool.noEventTarget ? 'Unscoped cos_admin API key only; no event target.' : 'event_admin or cos_admin; authorized event required.'} |`);
  }
});

it('bounds direct-call JSON and redacts oversized legacy audit before-values', async () => {
  const { writeVenueEntity } = await import('@/lib/services/venues');
  const audit = (id: string) => ({ actorType: 'AGENT' as const, actorId: 'fixture', action: 'TEST', entityType: 'room', entityId: id });
  const cycle: unknown[] = []; cycle.push(cycle);
  const accessor = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('not JSON'); } });
  for (const avEquipment of [cycle, accessor, Array(3), { [Symbol('key')]: true }]) {
    await expect(writeVenueEntity('room', false, { id: 'r', avEquipment }, false, audit)).rejects.toMatchObject({ fields: ['avEquipment'], reason: 'invalid' }); noWrites();
  }
  db.room.findFirst.mockResolvedValue({ ...room, notes: 'x'.repeat(20000) });
  data(await call('update_room', { id: 'r', notes: 'Repair', confirm: true }));
  expect(db.auditLog.create.mock.calls[0][0].data.diff).toEqual({ notes: { changed: true }, principalType: 'API_KEY' });
});

it('advertises the exact room enum and nullable positive integer range', async () => {
  for (const tool of ['create_room', 'update_room']) {
    const schema = BY_NAME.get(tool)!.def.inputSchema.properties;
    expect(schema.roomType).toMatchObject({ type: 'string', enum: Object.values(RoomType) });
    for (const field of ['capacity', 'softCapacity']) expect(schema[field]).toMatchObject({ type: ['integer', 'null'], minimum: 1, maximum: 2147483647 });
  }
  expect(data(await call('update_room', { id: 'r', softCapacity: null, confirm: true })).softCapacity).toBeNull();
  expect(db.auditLog.create.mock.calls[0][0].data.diff.softCapacity).toEqual({ before: 10, after: null });
});
it('separates invalid selectors, conflicting selectors and missing target without disclosing authorization', async () => {
  const cases = [
    ['list_venues', { eventId: 'event-a', limit: 10 }, 'VALIDATION: Invalid or unknown selector fields.'],
    ['list_rooms', { eventId: 'event-a', venueId: 'v' }, 'VALIDATION: Supply eventId or venueId, not both.'],
    ['list_venues', { venueId: 'v' }, 'VALIDATION: list_venues accepts eventId only.'],
    ['list_rooms', { venueId: 1 }, 'VALIDATION: Invalid or unknown selector fields.'],
    ['list_rooms', { eventId: 'x'.repeat(201) }, 'VALIDATION: Invalid or unknown selector fields.'],
  ] as const;
  for (const [tool, args, message] of cases) {
    const error = (await call(tool, args, 'eventId' in args ? admin : scoped)).error;
    expect(error).toEqual({ code: -32000, message: 'Internal server error' });
    expect(error?.message).not.toBe(message); noBusiness();
    expect((await call(tool, args, { ...scoped, role: 'speaker_admin' })).error?.code).toBe(-32003); noBusiness();
  }
  for (const args of [{}, { venueId: 'v' }]) {
    expect((await call('list_rooms', args)).error).toEqual({ code: -32602, message: 'eventId is required for this tool when using a system-wide key.' }); noBusiness();
  }
  expect(BY_NAME.get('list_rooms')!.def.inputSchema.properties.venueId.description).toBe('Optional ownership check for event-scoped keys only. System-wide keys must use eventId instead. Cannot be combined with eventId.');
  expect(data(await call('list_rooms', { venueId: 'v' }, scoped))).toEqual([room]);
});
it.each(['create_venue', 'update_venue'])('%s preserves strict MCP country and field paths', async tool => {
  const fields = tool === 'create_venue' ? creates.create_venue : { id: 'v' };
  for (const country of [undefined, 'Canada']) expect(data(await call(tool, { ...fields, ...(country === undefined ? {} : { country }) })).wouldBe.country).toBe(country ?? 'USA');
  expect((await call(tool, { ...fields, country: '' })).error?.message).toBe('VALIDATION: country: Invalid field');
  expect((await call(tool, { ...fields, mapUrl: 'ftp://example.com/map' })).error?.message).toBe('VALIDATION: mapUrl: Invalid URL'); noWrites();
});

it.each(['venue', 'room'])('masks unknown %s write failures', async entity => {
  db[entity as 'venue' | 'room'].create.mockRejectedValue(new Error('private driver failure'));
  const name = `create_${entity}` as keyof typeof creates;
  expect((await call(name, { ...creates[name], confirm: true })).error?.message).toBe(`Failed to save ${entity}.`);
  expect(db.auditLog.create).not.toHaveBeenCalled();
});
