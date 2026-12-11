/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { Prisma, type Venue, type Room, type VenueBoothLayout, type VenueBooth } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { boundedVenueJson, parseVenueInput, venueCreate, venueUpdate, organizerVenueCreate, organizerVenueUpdate, roomCreate, roomUpdate, validateMergedRoom, roomData } from './venue-validation';
import type { z } from 'zod';
type VenueLayoutWithBooths = VenueBoothLayout & { booths: VenueBooth[] };
export interface VenueWithRooms extends Venue {
  rooms: Room[];
  boothLayouts: VenueLayoutWithBooths[];
}

export interface GetVenuesResult {
  success: boolean;
  venues?: VenueWithRooms[];
  error?: string;
}

export type CreateVenueInput = z.input<typeof organizerVenueCreate>;
export type UpdateVenueInput = z.input<typeof organizerVenueUpdate>;
export type CreateRoomInput = z.input<typeof roomCreate>;
export type UpdateRoomInput = z.input<typeof roomUpdate>;

export interface ActionResult {
  success: boolean;
  error?: string;
}

export async function getVenues(): Promise<GetVenuesResult> {
  const venues = await prisma.venue.findMany({
    include: {
      rooms: {
        orderBy: { name: 'asc' },
      },
      boothLayouts: {
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
        include: {
          booths: {
            orderBy: [{ displayOrder: 'asc' }, { boothNumber: 'asc' }],
          },
        },
      },
    },
    orderBy: { name: 'asc' },
  });

  return {
    success: true,
    venues,
  };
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
  if (!event?.venueId) return [];
  return prisma.room.findMany({ where: { venueId: event.venueId }, select: ROOM_SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
}

type VenueAuditData = (id: string, diff: Record<string, unknown>) => Prisma.AuditLogCreateInput;
type WriteContext = { dryRun: boolean; auditData: VenueAuditData; wifi?: boolean };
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
    if (key === 'id' || key === 'venueId' || next[key] === undefined) continue;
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
async function finish<T extends { id: string }>(client: Prisma.TransactionClient, ctx: WriteContext, current: T | null, wouldBe: object, patch: object, save: () => Promise<T>) {
  if (ctx.dryRun) return { dryRun: true, current: current && withoutPassword(current), wouldBe: withoutPassword(wouldBe) };
  const diff = changes(current, wouldBe, patch);
  if (current && !Object.keys(diff).length) return withoutPassword(current);
  const saved = await save();
  const audit = ctx.auditData(saved.id, diff);
  await client.auditLog.create({ data: { ...audit, actorType: audit.actorType } });
  return withoutPassword(saved);
}
function createVenueRow(input: z.infer<typeof organizerVenueCreate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    const wouldBe = { ...venueDefaults, ...input };
    return finish<VenueRow>(client, ctx, null, wouldBe, wouldBe,
      () => client.venue.create({ data: input, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } }));
  });
}
function updateVenueRow({ id, ...patch }: z.infer<typeof organizerVenueUpdate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!ctx.dryRun) await client.$queryRaw(Prisma.sql`SELECT "id" FROM "Venue" WHERE "id" = ${id} FOR UPDATE`);
    const current = await client.venue.findUnique({ where: { id }, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } });
    if (!current) throw new Error('Venue not found.');
    // Only supplied fields need repair; unrelated nullable legacy fields remain untouched.
    return finish(client, ctx, current, { ...current, ...patch }, patch,
      () => client.venue.update({ where: { id }, data: patch, select: { ...VENUE_SELECT, wifiPassword: ctx.wifi === true } }));
  });
}
function createRoomRow(input: z.infer<typeof roomCreate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!await client.venue.findUnique({ where: { id: input.venueId }, select: { id: true } })) throw new Error('Venue not found.');
    validateMergedRoom(input);
    const wouldBe = { ...roomDefaults, ...input };
    return finish(client, ctx, null, wouldBe, wouldBe,
      () => client.room.create({ data: roomData(input), select: ROOM_SELECT }));
  });
}
function updateRoomRow({ id, venueId, ...patch }: z.infer<typeof roomUpdate>, ctx: WriteContext) {
  return transaction(ctx, async client => {
    if (!ctx.dryRun) await client.$queryRaw(Prisma.sql`SELECT "id" FROM "Room" WHERE "id" = ${id} FOR UPDATE`);
    const current = await client.room.findFirst({ where: { id, ...(venueId ? { venueId } : {}) }, select: ROOM_SELECT });
    if (!current) throw new Error('Room not found.');
    const wouldBe = { ...current, ...patch };
    if (patch.capacity !== undefined || patch.softCapacity !== undefined) validateMergedRoom(wouldBe);
    return finish<RoomRow>(client, ctx, current, wouldBe, patch,
      () => client.room.update({ where: { id }, data: roomData(patch), select: ROOM_SELECT }));
  });
}
/** Authorization remains at each caller; all mutations share typed validation and atomic auditing. */
export async function writeVenueEntity(entity: 'venue' | 'room', create: boolean, input: Record<string, unknown>, dryRun: boolean, auditData: VenueAuditData) {
  if (!create && !input.id) throw new Error(entity === 'venue' ? 'Venue not found.' : 'Room not found.');
  const ctx = { dryRun, auditData };
  if (entity === 'venue') return create ? createVenueRow(parseVenueInput(venueCreate, input), ctx) : updateVenueRow(parseVenueInput(venueUpdate, input), ctx);
  return create ? createRoomRow(parseVenueInput(roomCreate, input), ctx) : updateRoomRow(parseVenueInput(roomUpdate, input), ctx);
}
function organizerContext(actorId: string, action: string, entityType: string): WriteContext {
  return { dryRun: false, wifi: true, auditData: (entityId, diff) => ({ actorType: 'HUMAN', actorId, action, entityType, entityId, diff: diff as Prisma.InputJsonObject }) };
}
export async function createVenue(input: CreateVenueInput, actorId: string): Promise<ActionResult & { venueId?: string }> {
  const saved = await createVenueRow(parseVenueInput(organizerVenueCreate, input), organizerContext(actorId, 'CREATE_VENUE', 'venue'));
  return { success: true, venueId: 'id' in saved ? saved.id : undefined };
}
export async function updateVenue(input: UpdateVenueInput, actorId: string): Promise<ActionResult> {
  await updateVenueRow(parseVenueInput(organizerVenueUpdate, input), organizerContext(actorId, 'UPDATE_VENUE', 'venue'));
  return { success: true };
}
export async function createRoom(input: CreateRoomInput, actorId: string): Promise<ActionResult & { roomId?: string }> {
  const saved = await createRoomRow(parseVenueInput(roomCreate, input), organizerContext(actorId, 'CREATE_ROOM', 'room'));
  return { success: true, roomId: 'id' in saved ? saved.id : undefined };
}
export async function updateRoom(input: UpdateRoomInput, actorId: string): Promise<ActionResult> {
  await updateRoomRow(parseVenueInput(roomUpdate, input), organizerContext(actorId, 'UPDATE_ROOM', 'room'));
  return { success: true };
}
