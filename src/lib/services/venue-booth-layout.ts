/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  normalizeOptionalFloorPlanUrl,
  parseBoothGeometry,
  planVenueBoothInstantiation,
  type BoothGeometry,
  type InstantiationPlan,
} from '@/lib/venue-booth-layout';

export type LayoutWithBooths = Prisma.VenueBoothLayoutGetPayload<{
  include: { booths: true };
}>;

export async function listLayoutsForVenue(venueId: string): Promise<LayoutWithBooths[]> {
  return prisma.venueBoothLayout.findMany({
    where: { venueId },
    include: {
      booths: { orderBy: [{ displayOrder: 'asc' }, { boothNumber: 'asc' }] },
    },
    orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
  });
}

export async function getLayoutWithBooths(
  layoutId: string
): Promise<LayoutWithBooths | null> {
  return prisma.venueBoothLayout.findUnique({
    where: { id: layoutId },
    include: {
      booths: { orderBy: [{ displayOrder: 'asc' }, { boothNumber: 'asc' }] },
    },
  });
}

export async function createLayout(input: {
  venueId: string;
  name: string;
  floorPlanUrl?: string | null;
  displayOrder?: number;
}) {
  const name = input.name.trim();
  if (!name) throw new Error('Layout name is required.');
  const venue = await prisma.venue.findUnique({ where: { id: input.venueId } });
  if (!venue) throw new Error('Venue not found.');

  return prisma.venueBoothLayout.create({
    data: {
      venueId: input.venueId,
      name,
      floorPlanUrl: normalizeOptionalFloorPlanUrl(input.floorPlanUrl ?? null),
      displayOrder: input.displayOrder ?? 0,
    },
  });
}

export async function updateLayout(input: {
  id: string;
  name: string;
  floorPlanUrl?: string | null;
  displayOrder?: number;
}) {
  const name = input.name.trim();
  if (!name) throw new Error('Layout name is required.');

  return prisma.venueBoothLayout.update({
    where: { id: input.id },
    data: {
      name,
      ...(input.floorPlanUrl !== undefined && {
        floorPlanUrl: normalizeOptionalFloorPlanUrl(input.floorPlanUrl),
      }),
      ...(input.displayOrder !== undefined && { displayOrder: input.displayOrder }),
    },
  });
}

export async function deleteLayout(layoutId: string) {
  return prisma.venueBoothLayout.delete({ where: { id: layoutId } });
}

export async function createVenueBooth(input: {
  layoutId: string;
  boothNumber: string;
  sizeLabel: string;
  geometry?: BoothGeometry | null;
  displayOrder?: number;
}) {
  const boothNumber = input.boothNumber.trim();
  const sizeLabel = input.sizeLabel.trim();
  if (!boothNumber) throw new Error('Booth number is required.');
  if (!sizeLabel) throw new Error('Size label is required.');

  const layout = await prisma.venueBoothLayout.findUnique({
    where: { id: input.layoutId },
  });
  if (!layout) throw new Error('Layout not found.');

  const geometry =
    input.geometry === undefined
      ? undefined
      : input.geometry === null
        ? Prisma.JsonNull
        : (input.geometry as Prisma.InputJsonValue);

  return prisma.venueBooth.create({
    data: {
      layoutId: input.layoutId,
      boothNumber,
      sizeLabel,
      ...(geometry !== undefined && { geometry }),
      displayOrder: input.displayOrder ?? 0,
    },
  });
}

export async function updateVenueBooth(input: {
  id: string;
  boothNumber: string;
  sizeLabel: string;
  geometry?: BoothGeometry | null;
  displayOrder?: number;
}) {
  const boothNumber = input.boothNumber.trim();
  const sizeLabel = input.sizeLabel.trim();
  if (!boothNumber) throw new Error('Booth number is required.');
  if (!sizeLabel) throw new Error('Size label is required.');

  const data: Prisma.VenueBoothUpdateInput = {
    boothNumber,
    sizeLabel,
  };
  if (input.displayOrder !== undefined) data.displayOrder = input.displayOrder;
  if (input.geometry !== undefined) {
    data.geometry =
      input.geometry === null
        ? Prisma.JsonNull
        : (input.geometry as Prisma.InputJsonValue);
  }

  return prisma.venueBooth.update({
    where: { id: input.id },
    data,
  });
}

export async function deleteVenueBooth(boothId: string) {
  return prisma.venueBooth.delete({ where: { id: boothId } });
}

export async function setVenueBoothArchived(boothId: string, archived: boolean) {
  return prisma.venueBooth.update({
    where: { id: boothId },
    data: { archived },
  });
}

export type InstantiateResult = InstantiationPlan & {
  createdCount: number;
};

/**
 * Copy selected venue template booths into event-scoped BoothSpace inventory.
 * Skips booth numbers already on the event (unique [eventId, boothNumber]).
 */
export async function instantiateVenueBoothsForEvent(args: {
  eventId: string;
  layoutId: string;
  venueBoothIds: string[];
}): Promise<InstantiateResult> {
  const event = await prisma.event.findUnique({
    where: { id: args.eventId },
    select: { id: true, venueId: true },
  });
  if (!event) throw new Error('Event not found.');

  const layout = await prisma.venueBoothLayout.findUnique({
    where: { id: args.layoutId },
    include: { booths: true },
  });
  if (!layout) throw new Error('Venue booth layout not found.');
  if (event.venueId && layout.venueId !== event.venueId) {
    throw new Error('That layout belongs to a different venue than this event.');
  }
  if (!event.venueId) {
    throw new Error('Assign a venue to this event before importing booth layouts.');
  }

  const existing = await prisma.boothSpace.findMany({
    where: { eventId: args.eventId },
    select: { boothNumber: true },
  });

  const plan = planVenueBoothInstantiation({
    selectedVenueBoothIds: args.venueBoothIds,
    venueBooths: layout.booths.map((b) => ({
      id: b.id,
      boothNumber: b.boothNumber,
      sizeLabel: b.sizeLabel,
      geometry: b.geometry,
      displayOrder: b.displayOrder,
      archived: b.archived,
    })),
    floorPlanUrl: layout.floorPlanUrl,
    existingEventBoothNumbers: existing.map((b) => b.boothNumber),
  });

  if (plan.toCreate.length === 0) {
    return { ...plan, createdCount: 0 };
  }

  const result = await prisma.boothSpace.createMany({
    data: plan.toCreate.map((row) => ({
      eventId: args.eventId,
      boothNumber: row.boothNumber,
      sizeLabel: row.sizeLabel,
      geometry:
        row.geometry === null
          ? undefined
          : (row.geometry as Prisma.InputJsonValue),
      mapUrl: row.mapUrl,
      sourceVenueBoothId: row.sourceVenueBoothId,
    })),
    skipDuplicates: true,
  });

  return { ...plan, createdCount: result.count };
}

/** Re-export geometry parser for action layers. */
export { parseBoothGeometry };
