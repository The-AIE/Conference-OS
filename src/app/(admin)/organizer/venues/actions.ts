'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission, requireSiteAdmin } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import type { Venue, Room } from '@prisma/client';
import type { VenueLayoutWithBooths } from '@/lib/services/venues';
import { organizerVenueError } from '@/lib/services/venue-validation';
import * as venues from '@/lib/services/venues';
import type { CreateVenueInput, UpdateVenueInput, CreateRoomInput, UpdateRoomInput, ActionResult } from '@/lib/services/venues';
import {
  geometryFromFormFields,
  type BoothGeometry,
} from '@/lib/venue-booth-layout';
import * as venueBoothLayouts from '@/lib/services/venue-booth-layout';

const log = createLogger("organizer-venues-actions");

export type { VenueLayoutWithBooths } from '@/lib/services/venues';

interface VenueWithRooms extends Venue {
  rooms: Room[];
  boothLayouts: VenueLayoutWithBooths[];
}

interface GetVenuesResult {
  success: boolean;
  venues?: VenueWithRooms[];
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
    const actorId = await requireSiteAdmin();
    return await venues.createVenue(input, actorId);
  } catch (error) {
    log.error('Failed to create venue');
    return {
      success: false,
      error: organizerVenueError(error, 'Failed to create venue'),
    };
  }
}

export async function updateVenue(input: UpdateVenueInput): Promise<ActionResult> {
  try {
    const actorId = await requireSiteAdmin();
    return await venues.updateVenue(input, actorId);
  } catch (error) {
    log.error('Failed to update venue');
    return {
      success: false,
      error: organizerVenueError(error, 'Failed to update venue'),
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
    const actorId = await requireSiteAdmin();
    return await venues.createRoom(input, actorId);
  } catch (error) {
    log.error('Failed to create room');
    return {
      success: false,
      error: organizerVenueError(error, 'Failed to create room'),
    };
  }
}

export async function updateRoom(input: UpdateRoomInput): Promise<ActionResult> {
  try {
    const actorId = await requireEventPermission('event:manage', { resource: 'room', id: input.id });
    return await venues.updateRoom(input, actorId);
  } catch (error) {
    log.error('Failed to update room');
    return {
      success: false,
      error: organizerVenueError(error, 'Failed to update room'),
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

// Manage booth layouts within a venue.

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
