'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

export type AttendeeOrganizationDto = {
  id: string;
  name: string;
  logoUrl: string | null;
  displayOrder: number;
};

function revalidateEventPublicSurfaces(slug: string) {
  revalidatePath(`/organizer/events/${slug}/settings`);
  revalidatePath(`/events/${slug}`);
}

export async function createAttendeeOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const name = data.name?.trim() ?? '';
  if (!name) throw new Error('Organization name is required.');
  if (name.length > 200) throw new Error('Organization name is too long.');

  const logoUrl = normalizeOptionalHttpUrl(data.logoUrl?.trim() || null, {
    label: 'Organization logo URL',
    kind: 'image',
  });

  const maxOrder = await prisma.eventAttendeeOrganization.aggregate({
    where: { eventId: event.id },
    _max: { displayOrder: true },
  });
  const displayOrder = (maxOrder._max.displayOrder ?? -1) + 1;

  const row = await prisma.eventAttendeeOrganization.create({
    data: {
      eventId: event.id,
      name,
      logoUrl,
      displayOrder,
    },
  });

  revalidateEventPublicSurfaces(event.slug);
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logoUrl,
    displayOrder: row.displayOrder,
  };
}

export async function updateAttendeeOrganization(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
  });
  if (!existing) throw new Error('Organization not found.');

  const name = data.name?.trim() ?? '';
  if (!name) throw new Error('Organization name is required.');
  if (name.length > 200) throw new Error('Organization name is too long.');

  const logoUrl = normalizeOptionalHttpUrl(data.logoUrl?.trim() || null, {
    label: 'Organization logo URL',
    kind: 'image',
  });

  const row = await prisma.eventAttendeeOrganization.update({
    where: { id: orgId },
    data: { name, logoUrl },
  });

  revalidateEventPublicSurfaces(event.slug);
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logoUrl,
    displayOrder: row.displayOrder,
  };
}

export async function deleteAttendeeOrganization(
  eventId: string,
  orgId: string
): Promise<void> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
    select: { id: true },
  });
  if (!existing) throw new Error('Organization not found.');

  await prisma.eventAttendeeOrganization.delete({ where: { id: orgId } });
  revalidateEventPublicSurfaces(event.slug);
}

/**
 * Reorder attendee organizations. `orderedIds` is the full id list in the
 * desired display order (0-based displayOrder assigned by index).
 */

export async function reorderAttendeeOrganizations(
  eventId: string,
  orderedIds: string[]
): Promise<void> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new Error('orderedIds is required.');
  }

  const existing = await prisma.eventAttendeeOrganization.findMany({
    where: { eventId: event.id },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((r) => r.id));
  // #322 round-1 fix (Codex MEDIUM): the length + membership checks alone
  // let a forged payload like [A, A] (missing B) sneak through when the
  // event has exactly {A, B} — same length, every id is a member — and
  // double-update A while leaving B's displayOrder stale/desynced. Require
  // orderedIds to also be internally unique (an exact-set match, not just a
  // same-size/all-members match).
  const uniqueOrderedIds = new Set(orderedIds);
  if (
    orderedIds.length !== existingIds.size ||
    uniqueOrderedIds.size !== orderedIds.length ||
    orderedIds.some((id) => !existingIds.has(id))
  ) {
    throw new Error('orderedIds must list every organization for this event.');
  }

  await prisma.$transaction(
    orderedIds.map((id, index) =>
      prisma.eventAttendeeOrganization.update({
        where: { id },
        data: { displayOrder: index },
      })
    )
  );

  revalidateEventPublicSurfaces(event.slug);
}
