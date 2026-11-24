'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission, requireSiteAdmin } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import type { Venue, Room, VenueBoothLayout, VenueBooth } from '@prisma/client';
import { normalizeOptionalRoomCapacity } from '@/lib/room-capacity';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import {
  geometryFromFormFields,
  type BoothGeometry,
} from '@/lib/venue-booth-layout';
import * as venueBoothLayouts from '@/lib/services/venue-booth-layout';

const log = createLogger("organizer-venues-actions");

export type VenueLayoutWithBooths = VenueBoothLayout & { booths: VenueBooth[] };

interface VenueWithRooms extends Venue {
  rooms: Room[];
  boothLayouts: VenueLayoutWithBooths[];
}

interface GetVenuesResult {
  success: boolean;
  venues?: VenueWithRooms[];
  error?: string;
}

interface CreateVenueInput {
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

interface UpdateVenueInput extends CreateVenueInput {
  id: string;
}

interface CreateRoomInput {
  venueId: string;
  name: string;
  /** Null/undefined = no capacity set (unlimited / unknown). Not a zero sentinel. */
  capacity?: number | null;
  softCapacity?: number | null;
  roomType: "MAIN_STAGE" | "BREAKOUT" | "WORKSHOP" | "KEYNOTE" | "EXPO" | "NETWORKING" | "GREEN_ROOM" | "REGISTRATION";
  floor?: string;
  building?: string;
  avEquipment?: Record<string, boolean>;
  accessibleEntrance?: boolean;
  notes?: string;
  isActive?: boolean;
}

interface UpdateRoomInput extends CreateRoomInput {
  id: string;
}

interface ActionResult {
  success: boolean;
  error?: string;
}

export async function getVenues(): Promise<GetVenuesResult> {
  try {
    await requireSiteAdmin();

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
  } catch (error) {
    log.error('Failed to get venues:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to load venues',
    };
  }
}

export async function createVenue(input: CreateVenueInput): Promise<ActionResult & { venueId?: string }> {
  try {
    await requireSiteAdmin();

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
  } catch (error) {
    log.error('Failed to create venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create venue',
    };
  }
}

export async function updateVenue(input: UpdateVenueInput): Promise<ActionResult> {
  try {
    await requireSiteAdmin();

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
  } catch (error) {
    log.error('Failed to update venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update venue',
    };
  }
}

export async function deleteVenue(venueId: string): Promise<ActionResult> {
  try {
    await requireSiteAdmin();

    if (!venueId) {
      return { success: false, error: 'Venue ID is required' };
    }

    await prisma.venue.delete({
      where: { id: venueId },
    });

    return { success: true };
  } catch (error) {
    log.error('Failed to delete venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete venue',
    };
  }
}

export async function createRoom(input: CreateRoomInput): Promise<ActionResult & { roomId?: string }> {
  try {
    await requireSiteAdmin();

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
        avEquipment: input.avEquipment ? JSON.parse(JSON.stringify(input.avEquipment)) : undefined,
        accessibleEntrance: input.accessibleEntrance ?? false,
        notes: input.notes,
        isActive: input.isActive ?? true,
      },
    });

    return { success: true, roomId: room.id };
  } catch (error) {
    log.error('Failed to create room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create room',
    };
  }
}

export async function updateRoom(input: UpdateRoomInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'room', id: input.id });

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
        avEquipment: input.avEquipment ? JSON.parse(JSON.stringify(input.avEquipment)) : undefined,
        accessibleEntrance: input.accessibleEntrance ?? false,
        notes: input.notes,
        isActive: input.isActive ?? true,
      },
    });

    return { success: true };
  } catch (error) {
    log.error('Failed to update room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update room',
    };
  }
}

export async function deleteRoom(roomId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'room', id: roomId });

    if (!roomId) {
      return { success: false, error: 'Room ID is required' };
    }

    await prisma.room.delete({
      where: { id: roomId },
    });

    return { success: true };
  } catch (error) {
    log.error('Failed to delete room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete room',
    };
  }
}

// ─── Venue booth layouts (#276) ───────────────────────────

export interface LayoutInput {
  venueId: string;
  name: string;
  floorPlanUrl?: string | null;
  displayOrder?: number;
}

export interface UpdateLayoutInput {
  id: string;
  name: string;
  floorPlanUrl?: string | null;
  displayOrder?: number;
}

export interface BoothInput {
  layoutId: string;
  boothNumber: string;
  sizeLabel: string;
  displayOrder?: number;
  /** Percentage geometry; omit/empty = null. */
  geometryX?: string | number | null;
  geometryY?: string | number | null;
  geometryW?: string | number | null;
  geometryH?: string | number | null;
}

export interface UpdateBoothInput {
  id: string;
  boothNumber: string;
  sizeLabel: string;
  displayOrder?: number;
  geometryX?: string | number | null;
  geometryY?: string | number | null;
  geometryW?: string | number | null;
  geometryH?: string | number | null;
}

function geometryFromBoothInput(input: {
  geometryX?: string | number | null;
  geometryY?: string | number | null;
  geometryW?: string | number | null;
  geometryH?: string | number | null;
}): BoothGeometry | null {
  return geometryFromFormFields({
    x: input.geometryX,
    y: input.geometryY,
    w: input.geometryW,
    h: input.geometryH,
  });
}

export async function createLayoutAction(
  input: LayoutInput
): Promise<ActionResult & { layoutId?: string }> {
  try {
    await requireSiteAdmin();
    const layout = await venueBoothLayouts.createLayout(input);
    return { success: true, layoutId: layout.id };
  } catch (error) {
    log.error('Failed to create layout:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create layout',
    };
  }
}

export async function updateLayoutAction(input: UpdateLayoutInput): Promise<ActionResult> {
  try {
    await requireSiteAdmin();
    await venueBoothLayouts.updateLayout(input);
    return { success: true };
  } catch (error) {
    log.error('Failed to update layout:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update layout',
    };
  }
}

export async function deleteLayoutAction(layoutId: string): Promise<ActionResult> {
  try {
    await requireSiteAdmin();
    if (!layoutId) return { success: false, error: 'Layout ID is required' };
    await venueBoothLayouts.deleteLayout(layoutId);
    return { success: true };
  } catch (error) {
    log.error('Failed to delete layout:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete layout',
    };
  }
}

export async function createVenueBoothAction(
  input: BoothInput
): Promise<ActionResult & { boothId?: string }> {
  try {
    await requireSiteAdmin();
    const booth = await venueBoothLayouts.createVenueBooth({
      layoutId: input.layoutId,
      boothNumber: input.boothNumber,
      sizeLabel: input.sizeLabel,
      displayOrder: input.displayOrder,
      geometry: geometryFromBoothInput(input),
    });
    return { success: true, boothId: booth.id };
  } catch (error) {
    log.error('Failed to create booth:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create booth',
    };
  }
}

export async function updateVenueBoothAction(input: UpdateBoothInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'booth', id: input.id });
    await venueBoothLayouts.updateVenueBooth({
      id: input.id,
      boothNumber: input.boothNumber,
      sizeLabel: input.sizeLabel,
      displayOrder: input.displayOrder,
      geometry: geometryFromBoothInput(input),
    });
    return { success: true };
  } catch (error) {
    log.error('Failed to update booth:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update booth',
    };
  }
}

export async function deleteVenueBoothAction(boothId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'booth', id: boothId });
    if (!boothId) return { success: false, error: 'Booth ID is required' };
    await venueBoothLayouts.deleteVenueBooth(boothId);
    return { success: true };
  } catch (error) {
    log.error('Failed to delete booth:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete booth',
    };
  }
}

export async function setVenueBoothArchivedAction(
  boothId: string,
  archived: boolean
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'booth', id: boothId });
    if (!boothId) return { success: false, error: 'Booth ID is required' };
    await venueBoothLayouts.setVenueBoothArchived(boothId, archived);
    return { success: true };
  } catch (error) {
    log.error('Failed to archive booth:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to archive booth',
    };
  }
}
