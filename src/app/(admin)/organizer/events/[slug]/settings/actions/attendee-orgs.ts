'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { appError, isAppError, type PublicErrorBody } from "@/lib/errors";
import { HttpUrlValidationError } from "@/lib/url-validation";
import { normalizeAttendeeOrgLogo } from "@/lib/attendee-org-logo";
import { headers } from "next/headers";
import { publicServingOrigin } from "@/lib/custom-domain-core";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";

export type AttendeeOrganizationDto = {
  id: string;
  name: string;
  logoUrl: string | null;
  displayOrder: number;
};

class OrganizationNameError extends Error {}

async function logoContext(customDomain: string | null) {
  const installOrigin = resolvePublicAppOrigin();
  // Raw x-csp-request-origin is forgeable on matcher-excluded action paths.
  const currentOrigin = publicServingOrigin({ headers: await headers(), nextUrl: new URL(installOrigin) });
  return { installOrigin, currentOrigin: currentOrigin || undefined, customDomain };
}

function revalidateEventPublicSurfaces(slug: string) {
  revalidatePath(`/organizer/events/${slug}/settings`);
  revalidatePath(`/events/${slug}`);
}

async function createAuthorizedOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, customDomain: true },
  });
  if (!event) throw appError('ERR_API_002');

  const name = data.name?.trim() ?? '';
  if (!name) throw new OrganizationNameError('Organization name is required.');
  if (name.length > 200) throw new OrganizationNameError('Organization name is too long.');

  const logoUrl = normalizeAttendeeOrgLogo(data.logoUrl, {
    ...await logoContext(event.customDomain),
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

async function updateAuthorizedOrganization(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl?: string | null }
): Promise<AttendeeOrganizationDto> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, customDomain: true },
  });
  if (!event) throw appError('ERR_API_002');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
  });
  if (!existing) throw appError('ERR_API_002');

  const name = data.name?.trim() ?? '';
  if (!name) throw new OrganizationNameError('Organization name is required.');
  if (name.length > 200) throw new OrganizationNameError('Organization name is too long.');

  const logoUrl = normalizeAttendeeOrgLogo(data.logoUrl, {
    ...await logoContext(event.customDomain),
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
  | ({ success: false; field: 'name' | 'logo' } & PublicErrorBody);

async function organizationResult(save: () => Promise<AttendeeOrganizationDto>): Promise<AttendeeOrganizationFormResult> {
  try {
    return { success: true, organization: await save() };
  } catch (error) {
    // Only curated field errors may override registry copy; unexpected errors
    // never expose their message, even to a direct action caller.
    if (error instanceof HttpUrlValidationError || error instanceof OrganizationNameError) {
      return { success: false, field: error instanceof HttpUrlValidationError ? 'logo' : 'name',
        ...appError('ERR_API_001', { message: error.message }).toPublicJSON() };
    }
    if (isAppError(error)) throw error;
    throw appError('ERR_API_004', { cause: error });
  }
}

export async function createAttendeeOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationFormResult> {
  await requireEventPermission("event:manage", { eventId });
  return organizationResult(() => createAuthorizedOrganization(eventId, data));
}

export async function updateAttendeeOrganization(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl?: string | null }
): Promise<AttendeeOrganizationFormResult> {
  await requireEventPermission("event:manage", { eventId });
  return organizationResult(() => updateAuthorizedOrganization(eventId, orgId, data));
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
