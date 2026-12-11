/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { render, screen } from '../helpers/component-render';
import { RoomForm } from '@/app/(admin)/organizer/venues/room-form';
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn(async () => 'organizer-fixture'), requireSiteAdmin: vi.fn(async () => 'organizer-fixture') }));
import * as organizer from '@/app/(admin)/organizer/venues/actions';
import { handleMcpRequest } from '@/lib/mcp-server';
const ctx = { keyId: 'venue-integration-principal', role: 'cos_admin' as const, eventId: null, scopes: ['mcp'] };
async function call(name: string, args: Record<string, unknown>) {
  return handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
}
function data(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
}
describeWithPostgres('venue MCP real transactions #172', getDb => {
  async function fixture() {
    const db = getDb().client; state.client = db;
    const venue = await db.venue.create({ data: { name: randomUUID(), address: 'Street', city: 'City', state: 'State', zip: '12345', wifiPassword: 'fixture-only' } });
    const room = await db.room.create({ data: { venueId: venue.id, name: 'Zulu', capacity: 20, softCapacity: 10, avEquipment: { screen: true } } });
    const event = await db.event.create({ data: { name: 'Venue proof', slug: randomUUID(), startDate: new Date(), endDate: new Date(), venueId: venue.id } });
    return { db, venue, room, event };
  }
  it.each([{ notes: 'Repair' }, { capacity: 5 }, { softCapacity: 5 }, { softCapacity: null }])('updates organizer-created zero with patch %j', async patch => {
    const { db, venue } = await fixture();
    // Legacy organizer rows predate the shared positive-capacity validator.
    const created = await db.room.create({ data: { venueId: venue.id, name: 'Zero', roomType: 'BREAKOUT', softCapacity: 0 } });
    const id = created.id;
    const original = await db.room.findUniqueOrThrow({ where: { id } });
    expect(data(await call('update_room', { id, ...patch })).wouldBe).toMatchObject({ capacity: null, softCapacity: 0, ...patch });
    expect(await db.room.findUniqueOrThrow({ where: { id } })).toEqual(original);
    data(await call('update_room', { id, ...patch, confirm: true }));
    expect(await db.room.findUniqueOrThrow({ where: { id } })).toMatchObject({ capacity: null, softCapacity: 0, ...patch });
  });
  it.each([['name', 201], ['notes', 2001]] as const)('organizer capacity edit preserves legacy room %s and audits only capacity', async (field, length) => {
    const { db, room } = await fixture();
    const legacy = 'x'.repeat(length);
    const before = await db.room.update({ where: { id: room.id }, data: { [field]: legacy } });
    expect(await organizer.updateRoom({ id: room.id, [field]: legacy, capacity: 30 })).toEqual({ success: true });
    const saved = await db.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(saved).toEqual({ ...before, capacity: 30 });
    const audits = await db.auditLog.findMany({ where: { entityId: room.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'UPDATE_ROOM', diff: { capacity: { before: 20, after: 30 } } });
    expect(Object.keys(audits[0].diff as object)).toEqual(['capacity']);
    expect(JSON.stringify(audits)).not.toContain(legacy);
    expect(await organizer.updateRoom({ id: room.id, [field]: 'y'.repeat(length), capacity: 40 })).toEqual({ success: false, error: field === 'name' ? 'Name is invalid.' : 'Notes is invalid.' });
    expect(await db.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(saved);
    expect(await db.auditLog.count({ where: { entityId: room.id } })).toBe(1);
  });
  it.each([{ capacity: 5 }, { softCapacity: 21 }, { capacity: 5, softCapacity: 6 }, { softCapacity: 0 }])('rejects invalid resulting capacity patch %j without writes', async patch => {
    const { db, room } = await fixture();
    const count = await db.auditLog.count();
    for (const confirm of [false, true]) {
      expect((await call('update_room', { id: room.id, ...patch, confirm })).error?.message).toContain('VALIDATION');
      expect(await db.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(room);
      expect(await db.auditLog.count()).toBe(count);
    }
  });
  it.each([null, '', ' ', '\u00a0\u2003\u202f', '\ufeff', '\u0085'])('rejects invalid postal code %j without writes in preview and apply', async zip => {
    const { db, venue } = await fixture();
    const count = await db.auditLog.count();
    for (const confirm of [false, true]) {
      expect((await call('update_venue', { id: venue.id, zip, confirm })).error?.message).toContain('VALIDATION');
      expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toEqual(venue);
      expect(await db.auditLog.count()).toBe(count);
    }
  });
  it.each([null, 'Replacement Contact, +1 202 555 0199'])('keeps contact values out of persisted audit on replacement %j', async emergencyContact => {
    const { db, venue } = await fixture();
    await db.venue.update({ where: { id: venue.id }, data: { emergencyContact: 'Original Contact, +1 202 555 0188' } });
    data(await call('update_venue', { id: venue.id, emergencyContact, confirm: true }));
    expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toMatchObject({ emergencyContact, zip: '12345' });
    const audits = await db.auditLog.findMany({ where: { entityId: venue.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: ctx.keyId, actorType: 'AGENT', diff: { emergencyContact: { changed: true }, principalType: 'API_KEY' } });
    for (const value of ['Original Contact', '+1 202 555 0188', 'Replacement Contact', '+1 202 555 0199']) expect(JSON.stringify(audits)).not.toContain(value);
  });
  it('organizer resubmits legacy fields and blank nulls without writes, then audits only a real edit', async () => {
    const { db, venue } = await fixture();
    const legacy = { address: 'x'.repeat(201), parkingInfo: 'p'.repeat(2001), accessibilityInfo: 'a'.repeat(2001) };
    const before = await db.venue.update({ where: { id: venue.id }, data: { ...legacy, wifiPassword: null, country: 'USA' } });
    const input = { id: venue.id, name: venue.name, city: venue.city, state: venue.state, zip: venue.zip!, country: '', ...legacy, wifiNetwork: '', wifiPassword: '', emergencyContact: '' };
    expect(await organizer.updateVenue(input)).toEqual({ success: true });
    expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toEqual(before);
    expect(await db.auditLog.count({ where: { entityId: venue.id } })).toBe(0);
    expect(await organizer.updateVenue({ ...input, name: 'Repair', emergencyContact: 'contact-fixture' })).toEqual({ success: true });
    expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toMatchObject({ ...legacy, name: 'Repair', emergencyContact: 'contact-fixture', wifiNetwork: null, wifiPassword: null, country: 'USA' });
    const audits = await db.auditLog.findMany({ where: { entityId: venue.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0].diff).toEqual({ name: { before: venue.name, after: 'Repair' }, emergencyContact: { changed: true } });
  });
  it('renders MCP object equipment and persists an unrelated organizer edit without losing configuration', async () => {
    const { db, room } = await fixture();
    const avEquipment = { SCREEN: true, PROJECTOR: false, custom: { channels: [1, 2] } };
    data(await call('update_room', { id: room.id, avEquipment, confirm: true }));
    const stored = await db.room.findUniqueOrThrow({ where: { id: room.id } });
    const onSuccess = vi.fn();
    render(createElement(RoomForm, { venueId: room.venueId, room: stored, onSuccess, onCancel: vi.fn() }));
    expect((screen.getByLabelText('SCREEN') as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Organizer repair' } });
    fireEvent.change(screen.getByLabelText('Soft Capacity'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update Room' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(await db.room.findUniqueOrThrow({ where: { id: room.id } })).toMatchObject({ notes: 'Organizer repair', avEquipment, softCapacity: null });
  });
  it('selects exact public keys and sorted rooms while retaining legacy Wi-Fi', async () => {
    const { db, venue, event } = await fixture();
    await db.room.create({ data: { venueId: venue.id, name: 'Alpha' } });
    await db.venueBoothLayout.create({ data: { venueId: venue.id, name: 'Private layout' } });
    const venues = data(await call('list_venues', { eventId: event.id }));
    expect(Object.keys(venues[0]).sort()).toEqual('id name address city state zip country website mapUrl parkingInfo accessibilityInfo wifiNetwork emergencyContact floorPlanUrl rooms'.split(' ').sort());
    const rooms = data(await call('list_rooms', { eventId: event.id }));
    expect(rooms.map((r: { name: string }) => r.name)).toEqual(['Alpha', 'Zulu']);
    expect(venues[0].rooms).toEqual(rooms);
    for (const row of rooms) expect(Object.keys(row).sort()).toEqual('id venueId name capacity softCapacity roomType floor building avEquipment accessibleEntrance notes isActive'.split(' ').sort());
    expect(data(await call('get_venue_info', { eventId: event.id })).wifiPassword).toBe('fixture-only');
  });
  it.each([['venue', 'mcp'], ['room', 'mcp'], ['venue', 'organizer'], ['room', 'organizer']] as const)('serializes overlapping %s snapshots for valid merged rows and accurate audit before values (%s)', async (entity, caller) => {
    const { db, venue, room } = await fixture();
    let reached!: () => void; let release!: () => void;
    const firstRead = new Promise<void>(resolve => { reached = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    async function pauseFirst<T>(row: T): Promise<T> {
      if (++reads === 1) { reached(); await resume; }
      return row;
    }
    state.client = db.$extends({ query: {
      venue: { async findUnique({ args, query }) { return pauseFirst(await query(args)); } },
      room: { async findFirst({ args, query }) { return pauseFirst(await query(args)); } },
    } });
    const id = entity === 'venue' ? venue.id : room.id;
    const first = call(`update_${entity}`, { id, confirm: true, ...(entity === 'venue' ? { name: 'First' } : { capacity: 15 }) });
    await firstRead;
    const second = caller === 'mcp' ? call(`update_${entity}`, { id, confirm: true, ...(entity === 'venue' ? { name: 'Second' } : { softCapacity: 18 }) })
      : entity === 'venue' ? organizer.updateVenue({ id, name: 'Second', address: venue.address, city: venue.city, state: venue.state, zip: venue.zip!, country: venue.country })
      : organizer.updateRoom({ id, venueId: venue.id, name: room.name, roomType: room.roomType, softCapacity: 18 });
    // A locked second writer waits here; without the lock it can commit against the old snapshot.
    const timer = setTimeout(release, 250);
    try {
      const results = await Promise.all([first, second]);
      data(results[0]);
      if (entity === 'room') {
        const failure = results[1].error;
        expect(typeof failure === 'string' ? failure : failure?.message).toBe(caller === 'mcp' ? 'VALIDATION: softCapacity: Soft capacity cannot exceed capacity' : 'Soft capacity cannot exceed capacity');
        expect(await db.room.findUniqueOrThrow({ where: { id } })).toMatchObject({ capacity: 15, softCapacity: 10 });
      } else {
        if ('jsonrpc' in results[1]) data(results[1]); else expect(results[1]).toEqual({ success: true });
        expect(await db.venue.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: 'Second' });
      }
      const audits = await db.auditLog.findMany({ where: { entityId: id, action: { in: [`MCP_UPDATE_${entity.toUpperCase()}`, `UPDATE_${entity.toUpperCase()}`] } }, orderBy: { createdAt: 'asc' } });
      expect(audits.map(audit => audit.diff)).toEqual(entity === 'room'
        ? [{ capacity: { before: 20, after: 15 }, principalType: 'API_KEY' }]
        : [{ name: { before: venue.name, after: 'First' }, principalType: 'API_KEY' }, { name: { before: 'First', after: 'Second' }, ...(caller === 'mcp' ? { principalType: 'API_KEY' } : {}) }]);
    } finally { clearTimeout(timer); release(); }
  });
  it('preserves true defaults, legacy zip repairs and no-op timestamps with no audit', async () => {
    const { db, venue, room } = await fixture();
    for (const accessibleEntrance of [undefined, false]) {
      const saved = data(await call('create_room', { venueId: venue.id, name: 'Default', roomType: 'BREAKOUT', ...(accessibleEntrance === undefined ? {} : { accessibleEntrance }), confirm: true }));
      expect((await db.room.findUniqueOrThrow({ where: { id: saved.id } })).accessibleEntrance).toBe(accessibleEntrance ?? true);
    }
    for (const zip of [null, '']) {
      await db.venue.update({ where: { id: venue.id }, data: { zip } });
      data(await call('update_venue', { id: venue.id, name: `Repair${zip}`, confirm: true }));
      expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toMatchObject({ name: `Repair${zip}`, zip });
    }
    const beforeVenue = await db.venue.findUniqueOrThrow({ where: { id: venue.id } });
    const count = await db.auditLog.count();
    for (const [entity, row] of [['venue', beforeVenue], ['room', room]] as const) {
      for (const patch of [{}, { name: `  ${row.name}  ` }]) data(await call(`update_${entity}`, { id: row.id, ...patch, confirm: true }));
    }
    expect(await db.venue.findUniqueOrThrow({ where: { id: venue.id } })).toEqual(beforeVenue);
    expect(await db.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(room);
    expect(await db.auditLog.count()).toBe(count);
  });
  it.each(['createVenue', 'updateVenue', 'createRoom', 'updateRoom'] as const)('organizer %s rolls back on audit failure and commits one authenticated audit', async operation => {
    const { db, venue, room } = await fixture();
    const name = randomUUID();
    const invoke = () => operation === 'createVenue' ? organizer.createVenue({ name, address: 'Street', city: 'City', state: 'State', zip: '12345', country: 'USA' })
      : operation === 'updateVenue' ? organizer.updateVenue({ id: venue.id, name, address: venue.address, city: venue.city, state: venue.state, zip: venue.zip!, country: venue.country })
      : operation === 'createRoom' ? organizer.createRoom({ venueId: venue.id, name, roomType: 'BREAKOUT' })
      : organizer.updateRoom({ id: room.id, venueId: venue.id, name, roomType: room.roomType });
    const venues = await db.venue.findMany(); const rooms = await db.room.findMany(); const count = await db.auditLog.count();
    state.client = db.$extends({ query: { auditLog: { async create() { throw new Error('injected audit failure'); } } } });
    expect((await invoke()).success).toBe(false);
    expect(await db.venue.findMany()).toEqual(venues); expect(await db.room.findMany()).toEqual(rooms); expect(await db.auditLog.count()).toBe(count);
    state.client = db;
    expect((await invoke()).success).toBe(true);
    const saved = operation.endsWith('Venue') ? await db.venue.findFirstOrThrow({ where: { name } }) : await db.room.findFirstOrThrow({ where: { name } });
    expect(saved.name).toBe(name);
    const audits = await db.auditLog.findMany({ where: { entityId: saved.id } });
    expect(audits).toHaveLength(1); expect(audits[0]).toMatchObject({ actorType: 'HUMAN', actorId: 'organizer-fixture', diff: { name: { after: name } } });
    if (operation === 'createRoom') expect(audits[0].diff).toMatchObject({ venueId: { before: null, after: venue.id } });
    else expect(audits[0].diff).not.toHaveProperty('venueId');
    if (operation.startsWith('update')) {
      const snapshot = saved; const count = await db.auditLog.count();
      expect((await invoke()).success).toBe(true);
      const unchanged = operation.endsWith('Venue') ? await db.venue.findUniqueOrThrow({ where: { id: saved.id } }) : await db.room.findUniqueOrThrow({ where: { id: saved.id } });
      expect(unchanged).toEqual(snapshot); expect(await db.auditLog.count()).toBe(count);
    }
  });
  it.each([
    ['create_venue', 'venue', true], ['update_venue', 'venue', false],
    ['create_room', 'room', true], ['update_room', 'room', false],
  ] as const)('%s previews without writes, applies one audit, and rolls back on audit failure', async (tool, entity, create) => {
      const { db, venue, room } = await fixture();
      const name = randomUUID();
      const fields = create ? entity === 'venue' ? { name, address: 'Street', city: 'City', state: 'State', zip: '12345' } : { name, venueId: venue.id, roomType: 'WORKSHOP', avEquipment: { screen: true } }
        : { id: entity === 'venue' ? venue.id : room.id, name, ...(entity === 'room' ? { avEquipment: null } : {}) };
      const venuesBefore = await db.venue.findMany(); const roomsBefore = await db.room.findMany(); const auditsBefore = await db.auditLog.count();
      expect(data(await call(tool, fields)).dryRun).toBe(true);
      expect(await db.venue.findMany()).toEqual(venuesBefore); expect(await db.room.findMany()).toEqual(roomsBefore); expect(await db.auditLog.count()).toBe(auditsBefore);
      let entityWritten = false;
      state.client = db.$extends({ query: {
        venue: { async create({ args, query }) { const row = await query(args); entityWritten = true; return row; }, async update({ args, query }) { const row = await query(args); entityWritten = true; return row; } },
        room: { async create({ args, query }) { const row = await query(args); entityWritten = true; return row; }, async update({ args, query }) { const row = await query(args); entityWritten = true; return row; } },
        auditLog: { async create() { throw new Error('injected audit failure'); } },
      } });
      expect((await call(tool, { ...fields, confirm: true })).error).toBeDefined();
      expect(entityWritten).toBe(true);
      expect(await db.venue.findMany()).toEqual(venuesBefore); expect(await db.room.findMany()).toEqual(roomsBefore); expect(await db.auditLog.count()).toBe(auditsBefore);
      state.client = db;
      const saved = data(await call(tool, { ...fields, confirm: true }));
      const persisted = entity === 'venue' ? await db.venue.findUniqueOrThrow({ where: { id: saved.id } }) : await db.room.findUniqueOrThrow({ where: { id: saved.id } });
      expect(persisted.name).toBe(name);
      if (!create && entity === 'room') expect(persisted).toHaveProperty('avEquipment', null);
      expect(saved).not.toHaveProperty('wifiPassword'); expect(saved).not.toHaveProperty('createdAt'); expect(saved).not.toHaveProperty('rooms');
      const audits = await db.auditLog.findMany({ where: { entityId: saved.id, action: `MCP_${tool.toUpperCase()}` } });
      expect(audits).toHaveLength(1); expect(await db.auditLog.count()).toBe(auditsBefore + 1);
      expect(audits[0]).toMatchObject({ actorType: 'AGENT', actorId: ctx.keyId, entityType: entity });
      expect(audits[0].diff).toMatchObject({ name: { before: create ? null : entity === 'venue' ? venue.name : room.name, after: name }, principalType: 'API_KEY' });
      expect(JSON.stringify(audits[0].diff)).not.toMatch(/wifiPassword|fixture-only|booth/);
      if (entity === 'room' && create) expect(audits[0].diff).toMatchObject({ venueId: { before: null, after: venue.id } });
      else expect(audits[0].diff).not.toHaveProperty('venueId');
      if (!create) expect(Object.keys(audits[0].diff as object).sort()).toEqual(entity === 'room' ? ['avEquipment', 'name', 'principalType'] : ['name', 'principalType']);
    });
}, { runChild: createSetsidPostgresRunner() });
