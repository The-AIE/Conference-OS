/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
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
    const venue = await db.venue.create({ data: { name: randomUUID(), address: 'Street', city: 'City', state: 'State', wifiPassword: 'fixture-only' } });
    const room = await db.room.create({ data: { venueId: venue.id, name: 'Zulu', capacity: 20, softCapacity: 10, avEquipment: { screen: true } } });
    const event = await db.event.create({ data: { name: 'Venue proof', slug: randomUUID(), startDate: new Date(), endDate: new Date(), venueId: venue.id } });
    return { db, venue, room, event };
  }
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
  it.each(['venue', 'room'] as const)('serializes overlapping %s snapshots for valid merged rows and accurate audit before values', async entity => {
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
    const second = call(`update_${entity}`, { id, confirm: true, ...(entity === 'venue' ? { name: 'Second' } : { softCapacity: 18 }) });
    // A locked second writer waits here; without the lock it can commit against the old snapshot.
    const timer = setTimeout(release, 250);
    try {
      const results = await Promise.all([first, second]);
      data(results[0]);
      if (entity === 'room') {
        expect(results[1].error?.message).toBe('VALIDATION: Soft capacity cannot exceed capacity');
        expect(await db.room.findUniqueOrThrow({ where: { id } })).toMatchObject({ capacity: 15, softCapacity: 10 });
      } else {
        data(results[1]);
        expect(await db.venue.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: 'Second' });
      }
      const audits = await db.auditLog.findMany({ where: { entityId: id, action: `MCP_UPDATE_${entity.toUpperCase()}` }, orderBy: { createdAt: 'asc' } });
      expect(audits.map(audit => audit.diff)).toEqual(entity === 'room'
        ? [{ capacity: { before: 20, after: 15 }, principalType: 'API_KEY' }]
        : [{ name: { before: venue.name, after: 'First' }, principalType: 'API_KEY' }, { name: { before: 'First', after: 'Second' }, principalType: 'API_KEY' }]);
    } finally { clearTimeout(timer); release(); }
  });
  for (const entity of ['venue', 'room'] as const) for (const create of [true, false]) {
    const tool = `${create ? 'create' : 'update'}_${entity}`;
    it(`${tool} previews without writes, applies one audit, and rolls back on audit failure`, async () => {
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
      expect(JSON.stringify(audits[0].diff)).not.toMatch(/wifiPassword|fixture-only|booth|venueId/);
      if (!create) expect(Object.keys(audits[0].diff as object).sort()).toEqual(entity === 'room' ? ['avEquipment', 'name', 'principalType'] : ['name', 'principalType']);
    });
  }
}, { runChild: createSetsidPostgresRunner() });
