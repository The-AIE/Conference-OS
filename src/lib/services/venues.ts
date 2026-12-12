/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { Prisma, type VenueBoothLayout, type VenueBooth } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { boundedVenueJson, parseVenueInput, venueCreate, venueUpdate, organizerVenueCreate, organizerVenueUpdate, roomCreate, roomUpdate, validateMergedRoom, roomData, normalizeOrganizerVenue } from './venue-validation';
import type { z } from 'zod';
import { committedWrite, writtenColumns, type PersistedAudit } from '../mcp-tools/receipt';
import { safeAuditWrite } from '../mcp-tools/audit-write';
export type VenueLayoutWithBooths = VenueBoothLayout & { booths: VenueBooth[] };
export type CreateVenueInput = z.input<typeof organizerVenueCreate>;
export type UpdateVenueInput = z.input<typeof organizerVenueUpdate>;
export type CreateRoomInput = z.input<typeof roomCreate>;
export type UpdateRoomInput = z.input<typeof roomUpdate>;

export interface ActionResult {
  success: boolean;
  error?: string;
}

// MCP projections are deliberately independent of the organizer's broader view.
export const ROOM_SELECT = {
  id: true, venueId: true, name: true, capacity: true, softCapacity: true,
  roomType: true, floor: true, building: true, avEquipment: true,
  accessibleEntrance: true, notes: true, isActive: true,
} satisfies Prisma.RoomSelect;
export const VENUE_SELECT = {
  id: true, name: true, address: true, city: true, state: true, zip: true,
  country: true, website: true, mapUrl: true, parkingInfo: true,
  accessibilityInfo: true, wifiNetwork: true, emergencyContact: true, floorPlanUrl: true,
} satisfies Prisma.VenueSelect;
export async function listEventVenues(eventId: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { venue: {
    select: { ...VENUE_SELECT, rooms: { select: ROOM_SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }] } },
  } } });
  if (!event) throw new Error('Event not found.');
  return event.venue ? [event.venue] : [];
}
export async function listEventRooms(eventId: string, venueId?: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { venueId: true } });
  if (!event) throw new Error('Event not found.');
  if (venueId && venueId !== event.venueId) throw new Error('Venue not found.');
  if (!event.venueId) return [];
  return prisma.room.findMany({ where: { venueId: event.venueId }, select: ROOM_SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
}

type VenueAuditData = (id: string, diff: Record<string, unknown>) => Prisma.AuditLogCreateInput;
type WriteContext = { dryRun: boolean; auditLogCreateData: VenueAuditData; wifi?: boolean; capture?: (audit: PersistedAudit, id: string, data: object) => void };
type VenueRow = Prisma.VenueGetPayload<{ select: typeof VENUE_SELECT }> & { wifiPassword?: string | null };
type RoomRow = Prisma.RoomGetPayload<{ select: typeof ROOM_SELECT }>;
const venueDefaults = { country: 'USA', website: null, mapUrl: null, parkingInfo: null, accessibilityInfo: null, wifiNetwork: null, emergencyContact: null, floorPlanUrl: null };
const roomDefaults = { floor: null, building: null, avEquipment: null, notes: null };
function transaction<T>(ctx: WriteContext, work: (client: Prisma.TransactionClient) => Promise<T>) {
  return ctx.dryRun ? work(prisma) : prisma.$transaction(work);
}
function changes(before: object | null, after: object, fields: object) {
  const previous = Object.fromEntries(Object.entries(before ?? {}));
  const next = Object.fromEntries(Object.entries(after));
  const diff: Record<string, unknown> = {};
  for (const key of Object.keys(fields)) {
    if (key === 'id' || (key === 'venueId' && before !== null) || next[key] === undefined) continue;
    const a = before ? previous[key] : null; const b = next[key];
    const bounded = boundedVenueJson(a) && boundedVenueJson(b);
    if (a === b || (bounded && isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))))) continue;
    diff[key] = ['emergencyContact', 'wifiNetwork', 'wifiPassword'].includes(key) || !bounded
      ? { changed: true } : { before: a, after: b };
  }
  return diff;
}
function withoutPassword<T extends object>(row: T) {
  const { wifiPassword: _password, ...safe } = row as T & { wifiPassword?: unknown };
  return safe;
}
async function finish<T extends { id: string }>(client: Prisma.TransactionClient, { dryRun, auditLogCreateData, capture }: WriteContext, current: T | null, wouldBe: object, patch: object, save: () => Promise<T>, persisted: object) {
  if (dryRun) return { dryRun: true, current: current && withoutPassword(current), wouldBe: withoutPassword(wouldBe) };
  const diff = changes(current, wouldBe, patch);
  if (current && !Object.keys(diff).length) return withoutPassword(current);
  const saved = await save();
  const writeAudit = () => client.auditLog.create({ data: auditLogCreateData(saved.id, diff) });
  const primary = await (capture ? safeAuditWrite(writeAudit) : writeAudit());
  capture?.(primary, saved.id, persisted);
  return withoutPassword(saved);
}
function createVenueRow(input: z.infer<typeof organizerVenueCreate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    const wouldBe = { ...venueDefaults, ...input };
    return finish<VenueRow>(client, ctx, null, wouldBe, wouldBe,
      () => client.venue.create({ data: input, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } }), input);
  });
}
function updateVenueRow({ id, ...patch }: z.infer<typeof organizerVenueUpdate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!ctx.dryRun) await client.$queryRaw(Prisma.sql`SELECT "id" FROM "Venue" WHERE "id" = ${id} FOR UPDATE`);
    const current = await client.venue.findUnique({ where: { id }, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } });
    if (!current) throw new Error('Venue not found.');
    // Organizer forms resubmit legacy values: validate only actual changes under the row lock.
    if (ctx.wifi) {
      const supplied = normalizeOrganizerVenue(patch);
      const changed = Object.fromEntries(Object.entries(supplied).filter(([key, value]) => !Object.hasOwn(organizerVenueUpdate.shape, key) || value !== current[key as keyof typeof current]));
      const { id: _id, ...validated } = parseVenueInput(organizerVenueUpdate, { id, ...changed });
      patch = validated;
    }
    return finish(client, ctx, current, { ...current, ...patch }, patch,
      () => client.venue.update({ where: { id }, data: patch, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } }), patch);
  });
}
function createRoomRow(input: z.infer<typeof roomCreate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!await client.venue.findUnique({ where: { id: input.venueId }, select: { id: true } })) throw new Error('Venue not found.');
    validateMergedRoom(input);
    const wouldBe = { ...roomDefaults, ...input };
    return finish(client, ctx, null, wouldBe, wouldBe,
      () => client.room.create({ data: roomData(input), select: ROOM_SELECT }), input);
  });
}
function updateRoomRow({ id, venueId, ...patch }: z.infer<typeof roomUpdate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!ctx.dryRun) await client.$queryRaw(Prisma.sql`SELECT "id" FROM "Room" WHERE "id" = ${id} FOR UPDATE`);
    const current = await client.room.findFirst({ where: { id, ...(venueId ? { venueId } : {}) }, select: ROOM_SELECT });
    if (!current) throw new Error('Room not found.');
    if (ctx.wifi) {
      // Organizer forms resubmit legacy text; compare against the locked row before validation.
      const unchanged = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
        ['name', 'floor', 'building', 'notes'].includes(key) && typeof value === 'string' && value === current[key as keyof typeof current]));
      const changed = Object.fromEntries(Object.entries(patch).filter(([key]) => !Object.hasOwn(unchanged, key)));
      const { id: _id, venueId: _venueId, ...validated } = parseVenueInput(roomUpdate, { id, venueId, ...changed });
      patch = { ...unchanged, ...validated };
    }
    const wouldBe = { ...current, ...patch };
    if (patch.capacity !== undefined || patch.softCapacity !== undefined) validateMergedRoom(wouldBe);
    return finish<RoomRow>(client, ctx, current, wouldBe, patch,
      () => client.room.update({ where: { id }, data: roomData(patch), select: ROOM_SELECT }), patch);
  });
}
/** Authorization remains at each caller; all mutations share typed validation and atomic auditing. */
export async function writeVenueEntity(entity: 'venue' | 'room', create: boolean, input: Record<string, unknown>, dryRun: boolean, auditLogCreateData: VenueAuditData) {
  if (!create && !input.id) throw new Error(entity === 'venue' ? 'Venue not found.' : 'Room not found.');
  const receipt: { audit?: PersistedAudit; id?: string; fields?: string[] } = {};
  const columns = entity === 'venue'
    ? ['name', 'address', 'city', 'state', 'zip', 'country', 'website', 'mapUrl', 'parkingInfo', 'accessibilityInfo', 'emergencyContact', 'floorPlanUrl']
    : ['venueId', 'name', 'capacity', 'softCapacity', 'roomType', 'floor', 'building', 'avEquipment', 'accessibleEntrance', 'notes', 'isActive'];
  const ctx = { dryRun, auditLogCreateData, capture: (audit: PersistedAudit, id: string, data: object) => Object.assign(receipt, { audit, id, fields: writtenColumns(data, columns) }) };
  const business = entity === 'venue'
    ? await (create ? createVenueRow(parseVenueInput(venueCreate, input), ctx) : updateVenueRow(parseVenueInput(venueUpdate, input), ctx))
    : await (create ? createRoomRow(parseVenueInput(roomCreate, input), ctx) : updateRoomRow(parseVenueInput(roomUpdate, input), ctx));
  return receipt.audit ? committedWrite(business, receipt.audit, [{ entityType: entity, entityId: receipt.id!, fields: receipt.fields! }]) : business;
}
function organizerContext(actorId: string, action: string, entityType: string): WriteContext {
  return { dryRun: false, wifi: true, auditLogCreateData: (entityId, diff) => ({ actorType: 'HUMAN', actorId, action, entityType, entityId, diff: diff as Prisma.InputJsonObject }) };
}
export async function createVenue(input: CreateVenueInput, actorId: string): Promise<ActionResult & { venueId?: string }> {
  const saved = await createVenueRow(parseVenueInput(organizerVenueCreate, normalizeOrganizerVenue(input)), organizerContext(actorId, 'CREATE_VENUE', 'venue'));
  return { success: true, venueId: 'id' in saved ? saved.id : undefined };
}
export async function updateVenue(input: UpdateVenueInput, actorId: string): Promise<ActionResult> {
  await updateVenueRow({ ...input, id: parseVenueInput(organizerVenueUpdate.shape.id, input.id) }, organizerContext(actorId, 'UPDATE_VENUE', 'venue'));
  return { success: true };
}
export async function createRoom(input: CreateRoomInput, actorId: string): Promise<ActionResult & { roomId?: string }> {
  const saved = await createRoomRow(parseVenueInput(roomCreate, input), organizerContext(actorId, 'CREATE_ROOM', 'room'));
  return { success: true, roomId: 'id' in saved ? saved.id : undefined };
}
export async function updateRoom(input: UpdateRoomInput, actorId: string): Promise<ActionResult> {
  await updateRoomRow({ ...input, ...parseVenueInput(roomUpdate.pick({ id: true, venueId: true }), { id: input.id, venueId: input.venueId }) }, organizerContext(actorId, 'UPDATE_ROOM', 'room'));
  return { success: true };
}
