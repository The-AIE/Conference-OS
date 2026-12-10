'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { HttpUrlValidationError } from "@/lib/url-validation";
import { normalizeAttendeeOrgLogo } from "@/lib/attendee-org-logo";
import { headers } from "next/headers";
import { CSP_REQUEST_ORIGIN_HEADER } from "@/lib/security-headers";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";

export type AttendeeOrganizationDto = {
  id: string;
  name: string;
  logoUrl: string | null;
  displayOrder: number;
};

class OrganizationNameError extends Error {}

function revalidateEventPublicSurfaces(slug: string) {
  revalidatePath(`/organizer/events/${slug}/settings`);
  revalidatePath(`/events/${slug}`);
}

export async function createAttendeeOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireEventPermission("event:manage", { eventId });
  return createAuthorizedOrganization(eventId, data);
}

async function createAuthorizedOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, customDomain: true },
  });
  if (!event) throw new Error('Event not found');

  const name = data.name?.trim() ?? '';
  if (!name) throw new OrganizationNameError('Organization name is required.');
  if (name.length > 200) throw new OrganizationNameError('Organization name is too long.');

  const logoUrl = normalizeAttendeeOrgLogo(data.logoUrl, {
    installOrigin: resolvePublicAppOrigin(),
    currentOrigin: (await headers()).get(CSP_REQUEST_ORIGIN_HEADER) ?? undefined,
    customDomain: event.customDomain,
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
  data: { name: string; logoUrl?: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireEventPermission("event:manage", { eventId });
  return updateAuthorizedOrganization(eventId, orgId, data);
}

async function updateAuthorizedOrganization(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl?: string | null }
): Promise<AttendeeOrganizationDto> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, customDomain: true },
  });
  if (!event) throw new Error('Event not found');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
  });
  if (!existing) throw new Error('Organization not found.');

  const name = data.name?.trim() ?? '';
  if (!name) throw new OrganizationNameError('Organization name is required.');
  if (name.length > 200) throw new OrganizationNameError('Organization name is too long.');

  const logoUrl = normalizeAttendeeOrgLogo(data.logoUrl, {
    installOrigin: resolvePublicAppOrigin(),
    currentOrigin: (await headers()).get(CSP_REQUEST_ORIGIN_HEADER) ?? undefined,
    customDomain: event.customDomain,
    existingLogoUrl: existing.logoUrl,
  });

  const row = await prisma.eventAttendeeOrganization.update({
    where: { id: orgId },
    data: { name, ...(logoUrl === undefined ? {} : { logoUrl }) },
  });

  revalidateEventPublicSurfaces(event.slug);
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logoUrl,
    displayOrder: row.displayOrder,
  };
}

type AttendeeOrganizationFormResult =
  | { success: true; organization: AttendeeOrganizationDto }
  | { success: false; field: 'name' | 'logo'; error: string };

// Expected field validation failures must cross the production Server Action
// boundary as data; Next.js redacts thrown errors. Other failures still throw.
export async function createAttendeeOrganizationForForm(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationFormResult> {
  await requireEventPermission("event:manage", { eventId });
  try {
    return { success: true, organization: await createAuthorizedOrganization(eventId, data) };
  } catch (error) {
    if (error instanceof HttpUrlValidationError) return { success: false, field: 'logo', error: error.message };
    if (error instanceof OrganizationNameError) return { success: false, field: 'name', error: error.message };
    throw error;
  }
}

export async function updateAttendeeOrganizationForForm(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl?: string | null }
): Promise<AttendeeOrganizationFormResult> {
  await requireEventPermission("event:manage", { eventId });
  try {
    return { success: true, organization: await updateAuthorizedOrganization(eventId, orgId, data) };
  } catch (error) {
    if (error instanceof HttpUrlValidationError) return { success: false, field: 'logo', error: error.message };
    if (error instanceof OrganizationNameError) return { success: false, field: 'name', error: error.message };
    throw error;
  }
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
  // Require an exact set of unique IDs before reordering. Length and membership alone would accept
  // duplicates that update one item twice while leaving another's order stale.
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
