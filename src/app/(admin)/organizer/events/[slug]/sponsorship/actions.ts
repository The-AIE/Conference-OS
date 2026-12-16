'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isPrismaSerializationConflict, SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import { createLogger } from "@/lib/logger";
import { getCurrentUser } from '@/lib/auth';
import { requireEventPermission } from '@/lib/event-permission';
import { revalidatePath } from 'next/cache';
import * as sponsorship from '@/lib/services/sponsorship';
import * as venueBoothLayouts from '@/lib/services/venue-booth-layout';
import { prisma } from '@/lib/db';
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from '@/lib/org-partner-contacts';

const log = createLogger("slug-sponsorship-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  code?: string; status?: number;
}

function fail(error: unknown, classifier: "prisma" | "driver" = "prisma"): ActionResult {
  if (isPrismaSerializationConflict(error, classifier)) return { success: false, ...SERIALIZABLE_CONFLICT };
  log.error('Sponsorship action failed:', error);
  return { success: false, error: error instanceof Error ? error.message : 'Something went wrong' };
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/sponsorship`);
  revalidatePath(`/events/${slug}/sponsors`);
  revalidatePath(`/events/${slug}/sponsors/prospectus`);
  revalidatePath(`/events/${slug}/sponsors/prospectus/pdf`);
}

/** Resolve the route slug to an event id (event-scoped money mutations). */
async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

/** Slug is the route's event. A missing slug is not a wildcard. */
async function eventForSlug(slug: string) {
  const event = await resolveEventBySlug(slug);
  if (!event) return null;
  return event;
}

// ─── Levels ───────────────────────────────────────────────

export interface TierInput {
  name: string;
  description?: string | null;
  kind?: 'LEVEL' | 'ORGANIZING' | 'MEDIA';
  price: number; // cents
  maxSponsors?: number | null;
  logoSize?: string;
  boothIncluded?: boolean;
  boothSizeOptions?: string[];
  ticketsIncluded?: number;
  emailMailings?: number;
  displayOrder?: number;
  isPublished?: boolean;
}

export async function createTierAction(slug: string, eventId: string, input: TierInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await eventForSlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await sponsorship.createTier(event.id, {
      logoSize: 'medium',
      kind: 'LEVEL',
      boothIncluded: false,
      boothSizeOptions: [],
      ticketsIncluded: 0,
      emailMailings: 0,
      displayOrder: 0,
      isPublished: true,
      ...input,
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateTierAction(slug: string, tierId: string, input: Partial<TierInput>): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.updateTier(event.id, tierId, input);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteTierAction(slug: string, tierId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.deleteTier(event.id, tierId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Benefits ─────────────────────────────────────────────

export interface BenefitInput {
  name: string;
  description: string;
  quantity?: number | null;
  displayOrder?: number;
  /** Include add-on IDs whose purchases also grant this benefit. */
  alsoGrantedByAddOnIds?: string[];
}

export async function createBenefitAction(slug: string, tierId: string, input: BenefitInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.createBenefit(event.id, tierId, {
      displayOrder: 0,
      alsoGrantedByAddOnIds: [],
      ...input,
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateBenefitAction(slug: string, benefitId: string, input: Partial<BenefitInput>): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.updateBenefit(event.id, benefitId, input);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteBenefitAction(slug: string, benefitId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.deleteBenefit(event.id, benefitId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Add-ons ──────────────────────────────────────────────

export interface AddOnInput {
  name: string;
  description?: string | null;
  price: number; // cents
  inventory?: number;
  displayOrder?: number;
  isActive?: boolean;
}

export async function createAddOnAction(slug: string, eventId: string, input: AddOnInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    // Count existing add-ons so new ones append in stable display order.
    const existingCount = await prisma.sponsorAddOn.count({ where: { eventId: event.id } });
    await sponsorship.createAddOn(event.id, {
      inventory: 1,
      displayOrder: existingCount,
      isActive: true,
      ...input,
      // Always use slug-resolved event id (never trust client alone).
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateAddOnAction(slug: string, addOnId: string, input: Partial<AddOnInput>): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.updateAddOn(event.id, addOnId, input);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteAddOnAction(slug: string, addOnId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.deleteAddOn(event.id, addOnId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function assignAddOnAction(slug: string, eventSponsorId: string, addOnId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    // Bind both rows to the route event before claiming inventory.
    const [es, addOn] = await Promise.all([
      prisma.eventSponsor.findFirst({
        where: { id: eventSponsorId, eventId: event.id },
        select: { id: true },
      }),
      prisma.sponsorAddOn.findFirst({
        where: { id: addOnId, eventId: event.id },
        select: { id: true },
      }),
    ]);
    if (!es) return { success: false, error: 'Sponsor not found for this event.' };
    if (!addOn) return { success: false, error: 'Add-on not found for this event.' };
    await sponsorship.purchaseAddOn(event.id, eventSponsorId, addOnId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function removeAddOnAssignmentAction(slug: string, eventSponsorId: string, addOnId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const es = await prisma.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId: event.id },
      select: { id: true },
    });
    if (!es) return { success: false, error: 'Sponsor not found for this event.' };
    await sponsorship.removeAddOnPurchase(event.id, eventSponsorId, addOnId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Booths ───────────────────────────────────────────────

export interface BoothBulkInput {
  sizeLabel: string;
  prefix?: string;
  startNumber: number;
  count: number;
  price?: number | null;
  tierIds?: string[];
}

export async function createBoothsAction(slug: string, eventId: string, input: BoothBulkInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await eventForSlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await sponsorship.createBooths(event.id, { prefix: '', tierIds: [], ...input });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteBoothAction(slug: string, boothId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.deleteBooth(event.id, boothId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function releaseBoothAction(slug: string, boothId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.releaseBooth(event.id, boothId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function blockBoothAction(slug: string, boothId: string, blocked: boolean): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.updateBooth(event.id, boothId, { status: blocked ? 'BLOCKED' : 'AVAILABLE' });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

/** Venue layouts available to import for this event (must share the event's venue). */
export async function getVenueLayoutsForEventAction(
  eventId: string
): Promise<
  ActionResult & {
    layouts?: Awaited<ReturnType<typeof venueBoothLayouts.listLayoutsForVenue>>;
    venueName?: string | null;
  }
> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: {
        venueId: true,
        venue: { select: { id: true, name: true } },
      },
    });
    if (!event) return { success: false, error: 'Event not found' };
    if (!event.venueId || !event.venue) {
      return {
        success: true,
        layouts: [],
        venueName: null,
        error: undefined,
      };
    }
    const layouts = await venueBoothLayouts.listLayoutsForVenue(event.venueId);
    // Exclude archived booth templates when instantiating event layouts.
    return {
      success: true,
      layouts: layouts.map((layout) => ({
        ...layout,
        booths: layout.booths.filter((b) => !b.archived),
      })),
      venueName: event.venue.name,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function instantiateVenueBoothsAction(
  slug: string,
  eventId: string,
  layoutId: string,
  venueBoothIds: string[]
): Promise<
  ActionResult & {
    createdCount?: number;
    skippedAlreadyInstantiated?: string[];
  }
> {
  try {
    await requireEventPermission('event:manage', { eventId });
    if (!layoutId) return { success: false, error: 'Select a venue layout.' };
    if (!venueBoothIds.length) {
      return { success: false, error: 'Select at least one booth to import.' };
    }
    const result = await venueBoothLayouts.instantiateVenueBoothsForEvent({
      eventId,
      layoutId,
      venueBoothIds,
    });
    refresh(slug);
    return {
      success: true,
      createdCount: result.createdCount,
      skippedAlreadyInstantiated: result.skippedAlreadyInstantiated,
    };
  } catch (error) {
    return fail(error);
  }
}

// ─── Sponsors ─────────────────────────────────────────────

export interface SponsorInput {
  companyName: string;
  website?: string | null;
  contactName: string;
  contactEmail: string;
  logoUrl?: string | null;
  description?: string | null;
  tierId: string;
}

export async function addSponsorAction(slug: string, eventId: string, input: SponsorInput): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await eventForSlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await sponsorship.addSponsorToEvent(event.id, {
      ...input,
      website: input.website || '',
      logoUrl: input.logoUrl || '',
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setSponsorPaidAction(slug: string, eventSponsorId: string, paid: boolean): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.setSponsorPaid(event.id, eventSponsorId, paid);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setEventSponsorLogoAction(
  slug: string,
  eventSponsorId: string,
  logoUrl: string | null
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.setEventSponsorLogoUrl(event.id, eventSponsorId, logoUrl);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function removeSponsorAction(slug: string, eventSponsorId: string): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.removeSponsorFromEvent(event.id, eventSponsorId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setBenefitStatusAction(
  slug: string,
  eventSponsorId: string,
  benefitId: string,
  completed: boolean
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const user = await getCurrentUser();
    await sponsorship.setBenefitStatus({
      eventId: event.id,
      eventSponsorId,
      benefitId,
      completed,
      byUserId: user?.id,
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Inventory / revenue tracker ──────────────────────────

export async function setInventoryCommitmentAction(
  slug: string,
  eventId: string,
  itemKind: 'TIER' | 'ADDON',
  itemId: string,
  committed: number
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await eventForSlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const user = await getCurrentUser();
    await sponsorship.setInventoryCommitment(event.id, itemKind, itemId, committed, user?.id);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setProspectusAvailabilityAction(
  slug: string,
  eventId: string,
  visible: boolean
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await eventForSlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await sponsorship.setProspectusAvailabilityVisible(event.id, visible);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// Manage sponsor comp-ticket allotments and claims.

/**
 * Override this EventSponsor's comp allotment (stored in customBenefits).
 * Pass null to clear and use tier.ticketsIncluded.
 */
export async function setCompAllotmentOverrideAction(
  slug: string,
  eventSponsorId: string,
  allotment: number | null
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.setCompTicketAllotmentOverride(event.id, eventSponsorId, allotment);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export interface OrganizerAllocateCompResult extends ActionResult {
  seats?: Array<{
    id: string;
    claimToken: string;
    claimPath: string;
    claimUrl: string;
  }>;
  remaining?: number;
}

export async function allocateCompTicketsAction(
  slug: string,
  eventSponsorId: string,
  input: { ticketTypeId: string; count: number; expiryDays?: number | null }
): Promise<OrganizerAllocateCompResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    let expiresAt: Date | null = null;
    if (input.expiryDays != null && input.expiryDays > 0) {
      expiresAt = new Date(Date.now() + input.expiryDays * 24 * 60 * 60 * 1000);
    }
    const result = await sponsorship.allocateCompTickets({
      eventId: event.id,
      eventSponsorId,
      ticketTypeId: input.ticketTypeId,
      count: input.count,
      expiresAt,
    });
    refresh(slug);
    return {
      success: true,
      seats: result.seats.map((s) => ({
        id: s.id,
        claimToken: s.claimToken,
        claimPath: s.claimPath,
        claimUrl: s.claimUrl,
      })),
      remaining: result.usage.remaining,
    };
  } catch (error) {
    const failed = fail(error, "driver");
    return failed;
  }
}

export async function revokeCompTicketAction(
  slug: string,
  compTicketId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await sponsorship.revokeCompTicket(event.id, compTicketId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// Manage contacts only after resolving the sponsor on the current event.

export interface ContactActionResult {
  success: boolean;
  error?: string;
  warning?: string | null;
}

async function requireSponsorOnEvent(slug: string, sponsorId: string) {
  const event = await resolveEventBySlug(slug);
  if (!event) throw new Error('Event not found');
  const link = await prisma.eventSponsor.findFirst({
    where: { eventId: event.id, sponsorId },
    select: { id: true },
  });
  if (!link) throw new Error('Sponsor not found for this event');
  return event;
}

export async function addSponsorContactAction(
  slug: string,
  sponsorId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requireSponsorOnEvent(slug, sponsorId);
    const result = await addOrgPartnerContact(
      { kind: 'sponsor', id: sponsorId },
      input
    );
    refresh(slug);
    return { success: true, warning: result.warning };
  } catch (error) {
    return fail(error);
  }
}

export async function updateSponsorContactAction(
  slug: string,
  sponsorId: string,
  contactId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requireSponsorOnEvent(slug, sponsorId);
    const result = await updateOrgPartnerContact(
      { kind: 'sponsor', id: sponsorId },
      contactId,
      input
    );
    refresh(slug);
    return { success: true, warning: result.warning };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteSponsorContactAction(
  slug: string,
  sponsorId: string,
  contactId: string
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requireSponsorOnEvent(slug, sponsorId);
    await deleteOrgPartnerContact({ kind: 'sponsor', id: sponsorId }, contactId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}
