/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { Prisma, type Venue, type Room, type VenueBoothLayout, type VenueBooth } from '@prisma/client';
import { normalizeOptionalRoomCapacity } from '@/lib/room-capacity';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { z } from 'zod';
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

export interface CreateVenueInput {
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  website?: string;
  mapUrl?: string;
  parkingInfo?: string;
  accessibilityInfo?: string;
  wifiNetwork?: string;
  wifiPassword?: string;
  emergencyContact?: string;
  floorPlanUrl?: string;
}

export interface UpdateVenueInput extends CreateVenueInput {
  id: string;
}

export interface CreateRoomInput {
  venueId: string;
  name: string;
  /** Null/undefined = no capacity set (unlimited / unknown). Not a zero sentinel. */
  capacity?: number | null;
  softCapacity?: number | null;
  roomType: "MAIN_STAGE" | "BREAKOUT" | "WORKSHOP" | "KEYNOTE" | "EXPO" | "NETWORKING" | "GREEN_ROOM" | "REGISTRATION";
  floor?: string;
  building?: string;
  avEquipment?: Prisma.InputJsonObject | Prisma.InputJsonArray | null;
  accessibleEntrance?: boolean;
  notes?: string;
  isActive?: boolean;
}

export interface UpdateRoomInput extends CreateRoomInput {
  id: string;
}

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

export async function createVenue(input: CreateVenueInput): Promise<ActionResult & { venueId?: string }> {
  if (!input.name || !input.address || !input.city || !input.state || !input.zip) {
    return { success: false, error: 'Name, address, city, state, and zip are required' };
  }

  const venue = await prisma.venue.create({
    data: {
      name: input.name,
      address: input.address,
      city: input.city,
      state: input.state,
      zip: input.zip,
      country: input.country || 'USA',
      website: normalizeOptionalHttpUrl(input.website, {
        label: 'Venue website',
      }),
      mapUrl: normalizeOptionalHttpUrl(input.mapUrl, {
        label: 'Venue map URL',
      }),
      parkingInfo: input.parkingInfo,
      accessibilityInfo: input.accessibilityInfo,
      wifiNetwork: input.wifiNetwork,
      wifiPassword: input.wifiPassword,
      emergencyContact: input.emergencyContact,
      floorPlanUrl: normalizeOptionalHttpUrl(input.floorPlanUrl, {
        label: 'Venue floor plan URL',
        kind: 'image',
      }),
    },
  });

  return { success: true, venueId: venue.id };
}

export async function updateVenue(input: UpdateVenueInput): Promise<ActionResult> {
  if (!input.id || !input.name || !input.address || !input.city || !input.state || !input.zip) {
    return { success: false, error: 'ID, name, address, city, state, and zip are required' };
  }

  await prisma.venue.update({
    where: { id: input.id },
    data: {
      name: input.name,
      address: input.address,
      city: input.city,
      state: input.state,
      zip: input.zip,
      country: input.country || 'USA',
      ...(input.website !== undefined && {
        website: normalizeOptionalHttpUrl(input.website, {
          label: 'Venue website',
        }),
      }),
      ...(input.mapUrl !== undefined && {
        mapUrl: normalizeOptionalHttpUrl(input.mapUrl, {
          label: 'Venue map URL',
        }),
      }),
      parkingInfo: input.parkingInfo,
      accessibilityInfo: input.accessibilityInfo,
      wifiNetwork: input.wifiNetwork,
      wifiPassword: input.wifiPassword,
      emergencyContact: input.emergencyContact,
      ...(input.floorPlanUrl !== undefined && {
        floorPlanUrl: normalizeOptionalHttpUrl(input.floorPlanUrl, {
          label: 'Venue floor plan URL',
          kind: 'image',
        }),
      }),
    },
  });

  return { success: true };
}

export async function createRoom(input: CreateRoomInput): Promise<ActionResult & { roomId?: string }> {
  if (!input.venueId || !input.name || !input.roomType) {
    return { success: false, error: 'Venue ID, name, and room type are required' };
  }

  const capacityResult = normalizeOptionalRoomCapacity(input.capacity);
  if (!capacityResult.ok) {
    return { success: false, error: capacityResult.error };
  }

  if (
    input.softCapacity != null &&
    capacityResult.capacity != null &&
    input.softCapacity > capacityResult.capacity
  ) {
    return { success: false, error: 'Soft capacity cannot exceed capacity' };
  }

  const room = await prisma.room.create({
    data: {
      venueId: input.venueId,
      name: input.name,
      capacity: capacityResult.capacity,
      softCapacity: input.softCapacity ?? null,
      roomType: input.roomType,
      floor: input.floor,
      building: input.building,
      avEquipment: input.avEquipment === null ? Prisma.DbNull : input.avEquipment ? JSON.parse(JSON.stringify(input.avEquipment)) : undefined,
      accessibleEntrance: input.accessibleEntrance ?? false,
      notes: input.notes,
      isActive: input.isActive ?? true,
    },
  });

  return { success: true, roomId: room.id };
}

export async function updateRoom(input: UpdateRoomInput): Promise<ActionResult> {
  if (!input.id || !input.name || !input.roomType) {
    return { success: false, error: 'ID, name, and room type are required' };
  }

  // Distinguish "capacity key omitted" (leave the existing value alone)
  // from an explicit `capacity: null` (clear it) -- undefined written to
  // a Prisma `data` field is omitted from the update, not written as NULL.
  const hasCapacityField = 'capacity' in input;
  let capacityToWrite: number | null | undefined;
  if (hasCapacityField) {
    const capacityResult = normalizeOptionalRoomCapacity(input.capacity);
    if (!capacityResult.ok) {
      return { success: false, error: capacityResult.error };
    }
    capacityToWrite = capacityResult.capacity;

    if (
      input.softCapacity != null &&
      capacityToWrite != null &&
      input.softCapacity > capacityToWrite
    ) {
      return { success: false, error: 'Soft capacity cannot exceed capacity' };
    }
  } else {
    capacityToWrite = undefined;
  }

  await prisma.room.update({
    where: { id: input.id },
    data: {
      name: input.name,
      capacity: capacityToWrite,
      softCapacity: input.softCapacity ?? null,
      roomType: input.roomType,
      floor: input.floor,
      building: input.building,
      avEquipment: input.avEquipment === null ? Prisma.DbNull : input.avEquipment ? JSON.parse(JSON.stringify(input.avEquipment)) : undefined,
      accessibleEntrance: input.accessibleEntrance ?? false,
      notes: input.notes,
      isActive: input.isActive ?? true,
    },
  });

  return { success: true };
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
  return event?.venue ? [event.venue] : [];
}
export async function listEventRooms(eventId: string, venueId?: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { venueId: true } });
  if (venueId && venueId !== event?.venueId) throw new Error('Venue not found.');
  if (!event?.venueId) return [];
  return prisma.room.findMany({ where: { venueId: event.venueId }, select: ROOM_SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
}

const nonblank = z.string().refine(value => value.replace(/[\s\p{White_Space}]/gu, '').length > 0);
const nullableText = z.string().nullable();
const capacity = z.number().max(2_147_483_647).nullable().refine(value => normalizeOptionalRoomCapacity(value).ok);
const roomTypes = ['MAIN_STAGE', 'BREAKOUT', 'WORKSHOP', 'KEYNOTE', 'EXPO', 'NETWORKING', 'GREEN_ROOM', 'REGISTRATION'] as const;
// Validate the original value: JSON.stringify would silently discard undefined/functions.
function isJson(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const valid = Reflect.ownKeys(value).every(key => {
    if (Array.isArray(value) && key === 'length') return true;
    if (typeof key !== 'string' || (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) || !descriptors[key].enumerable || !('value' in descriptors[key])) return false;
    return isJson(descriptors[key].value, seen);
  }) && (!Array.isArray(value) || Object.keys(value).length === value.length);
  seen.delete(value);
  return valid;
}
const equipment = z.custom<Prisma.InputJsonObject | Prisma.InputJsonArray | null>(value =>
  (value === null || typeof value === 'object') && isJson(value));
const venueFields = z.object({
  name: nonblank, address: nonblank, city: nonblank, state: nonblank, zip: nonblank,
  country: nonblank, website: nullableText, mapUrl: nullableText, parkingInfo: nullableText,
  accessibilityInfo: nullableText, emergencyContact: nullableText, floorPlanUrl: nullableText,
}).strict();
const roomFields = z.object({
  name: nonblank, capacity, softCapacity: capacity, roomType: z.enum(roomTypes),
  floor: nullableText, building: nullableText, avEquipment: equipment,
  accessibleEntrance: z.boolean(), notes: nullableText, isActive: z.boolean(),
}).strict();
const venueCreate = venueFields.partial().extend({ name: nonblank, address: nonblank, city: nonblank, state: nonblank, zip: nonblank });
const roomCreate = roomFields.partial().extend({ name: nonblank, roomType: z.enum(roomTypes), venueId: nonblank });
const venueUpdate = venueFields.partial().extend({ id: nonblank });
const roomUpdate = roomFields.partial().extend({ id: nonblank, venueId: nonblank.optional() });
type VenueRow = Prisma.VenueGetPayload<{ select: typeof VENUE_SELECT }>;
type RoomRow = Prisma.RoomGetPayload<{ select: typeof ROOM_SELECT }>;
type Snapshot = VenueRow | RoomRow;
type VenuePatch = z.infer<typeof venueFields>;
type RoomPatch = z.infer<typeof roomFields>;
type VenueAuditData = (id: string, diff: Record<string, unknown>) => Prisma.AuditLogCreateInput;

/** Caller supplies authorization and authenticated audit data; this service owns every write. */
export async function writeVenueEntity(
  entity: 'venue' | 'room', create: boolean, input: Record<string, unknown>, dryRun: boolean, auditData: VenueAuditData,
) {
  if (!create && !input.id) throw new Error(entity === 'venue' ? 'Venue not found.' : 'Room not found.');
  const schema = entity === 'venue' ? (create ? venueCreate : venueUpdate) : (create ? roomCreate : roomUpdate);
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error('VALIDATION: Invalid venue or room fields.');
  const patch = { ...parsed.data } as Record<string, unknown>;
  delete patch.id; delete patch.venueId;
  for (const [key, label, kind] of [
    ['website', 'Venue website', 'link'], ['mapUrl', 'Venue map URL', 'link'], ['floorPlanUrl', 'Venue floor plan URL', 'image'],
  ] as const) if (key in patch) patch[key] = normalizeOptionalHttpUrl(patch[key], { label, kind });

  async function execute(client: Prisma.TransactionClient) {
    let current: Snapshot | null = null;
    if (!create && !dryRun) {
      // Serialize the snapshot with the mutation so merged validation and audit before-values
      // see the preceding writer. Only supplied fields are written; updates remain last-write-wins.
      await client.$queryRaw(entity === 'venue'
        ? Prisma.sql`SELECT "id" FROM "Venue" WHERE "id" = ${input.id as string} FOR UPDATE`
        : Prisma.sql`SELECT "id" FROM "Room" WHERE "id" = ${input.id as string} FOR UPDATE`);
    }
    if (!create) {
      current = entity === 'venue'
        ? await client.venue.findUnique({ where: { id: input.id as string }, select: VENUE_SELECT })
        : await client.room.findFirst({ where: { id: input.id as string, ...(input.venueId ? { venueId: input.venueId as string } : {}) }, select: ROOM_SELECT });
      if (!current) throw new Error(entity === 'venue' ? 'Venue not found.' : 'Room not found.');
    } else if (entity === 'room' && !await client.venue.findUnique({ where: { id: input.venueId as string }, select: { id: true } })) {
      throw new Error('Venue not found.');
    }
    const defaults = entity === 'venue'
      ? { country: 'USA', website: null, mapUrl: null, parkingInfo: null, accessibilityInfo: null, wifiNetwork: null, emergencyContact: null, floorPlanUrl: null }
      : { capacity: null, softCapacity: null, floor: null, building: null, avEquipment: null, accessibleEntrance: false, notes: null, isActive: true, venueId: input.venueId };
    const wouldBe = { ...(current ?? defaults), ...patch };
    if ((create || entity === 'venue') && !(entity === 'room' ? roomFields.strip() : venueFields.strip()).safeParse(wouldBe).success) throw new Error('VALIDATION: Invalid merged venue or room fields.');
    if (entity === 'room' && (create || 'capacity' in patch || 'softCapacity' in patch)) {
      const merged = wouldBe as RoomPatch;
      if (merged.capacity != null && merged.softCapacity != null && merged.softCapacity > merged.capacity) throw new Error('VALIDATION: Soft capacity cannot exceed capacity');
    }
    if (dryRun) return { dryRun: true, current, wouldBe };
    let saved: Snapshot;
    if (entity === 'venue') {
      saved = create
        ? await client.venue.create({ data: wouldBe as VenuePatch, select: VENUE_SELECT })
        : await client.venue.update({ where: { id: input.id as string }, data: patch, select: VENUE_SELECT });
    } else {
      const fields = (create ? wouldBe : patch) as Partial<RoomPatch>;
      const { avEquipment, ...scalarFields } = fields;
      const data = { ...scalarFields, ...('avEquipment' in fields ? { avEquipment: avEquipment === null ? Prisma.DbNull : avEquipment } : {}) };
      saved = create
        ? await client.room.create({ data: { ...data, venueId: input.venueId as string, name: patch.name as string, roomType: patch.roomType as RoomPatch['roomType'] }, select: ROOM_SELECT })
        : await client.room.update({ where: { id: input.id as string }, data, select: ROOM_SELECT });
    }
    const diff: Record<string, unknown> = {};
    for (const key of Object.keys(entity === 'venue' ? VENUE_SELECT : ROOM_SELECT)) {
      if (key === 'id' || key === 'venueId') continue;
      const before = current ? current[key as keyof Snapshot] : null;
      const after = saved[key as keyof Snapshot];
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        // Contacts can name people other than the audit actor; never copy their PII.
        diff[key] = key === 'emergencyContact' ? { changed: true } : { before, after };
      }
    }
    const audit = auditData(saved.id, diff);
    await client.auditLog.create({ data: { ...audit, actorType: audit.actorType } });
    return saved;
  }
  return dryRun ? execute(prisma) : prisma.$transaction(execute);
}
