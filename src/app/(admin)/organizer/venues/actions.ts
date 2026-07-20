'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { Venue, Room } from '@prisma/client';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

interface VenueWithRooms extends Venue {
  rooms: Room[];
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
  capacity: number;
  softCapacity?: number;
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
    await requireAdmin();

    const venues = await prisma.venue.findMany({
      include: {
        rooms: {
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    return {
      success: true,
      venues,
    };
  } catch (error) {
    console.error('Failed to get venues:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to load venues',
    };
  }
}

export async function createVenue(input: CreateVenueInput): Promise<ActionResult & { venueId?: string }> {
  try {
    await requireAdmin();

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
    console.error('Failed to create venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create venue',
    };
  }
}

export async function updateVenue(input: UpdateVenueInput): Promise<ActionResult> {
  try {
    await requireAdmin();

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
    console.error('Failed to update venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update venue',
    };
  }
}

export async function deleteVenue(venueId: string): Promise<ActionResult> {
  try {
    await requireAdmin();

    if (!venueId) {
      return { success: false, error: 'Venue ID is required' };
    }

    await prisma.venue.delete({
      where: { id: venueId },
    });

    return { success: true };
  } catch (error) {
    console.error('Failed to delete venue:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete venue',
    };
  }
}

export async function createRoom(input: CreateRoomInput): Promise<ActionResult & { roomId?: string }> {
  try {
    await requireAdmin();

    if (!input.venueId || !input.name || !input.capacity || !input.roomType) {
      return { success: false, error: 'Venue ID, name, capacity, and room type are required' };
    }

    const room = await prisma.room.create({
      data: {
        venueId: input.venueId,
        name: input.name,
        capacity: input.capacity,
        softCapacity: input.softCapacity,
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
    console.error('Failed to create room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create room',
    };
  }
}

export async function updateRoom(input: UpdateRoomInput): Promise<ActionResult> {
  try {
    await requireAdmin();

    if (!input.id || !input.name || !input.capacity || !input.roomType) {
      return { success: false, error: 'ID, name, capacity, and room type are required' };
    }

    await prisma.room.update({
      where: { id: input.id },
      data: {
        name: input.name,
        capacity: input.capacity,
        softCapacity: input.softCapacity,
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
    console.error('Failed to update room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update room',
    };
  }
}

export async function deleteRoom(roomId: string): Promise<ActionResult> {
  try {
    await requireAdmin();

    if (!roomId) {
      return { success: false, error: 'Room ID is required' };
    }

    await prisma.room.delete({
      where: { id: roomId },
    });

    return { success: true };
  } catch (error) {
    console.error('Failed to delete room:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete room',
    };
  }
}
