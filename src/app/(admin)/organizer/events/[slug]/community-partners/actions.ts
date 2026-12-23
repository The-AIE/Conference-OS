'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  parseCommunityPartnerInput,
  parseCommunityPartnerNotes,
  type CommunityPartnerFormInput,
} from '@/lib/community-partners-core';
import {
  createCommunityPartner,
  deleteCommunityPartner,
  updateCommunityPartner,
} from '@/lib/community-partners';
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from '@/lib/org-partner-contacts';
import {
  PartnerDiscountLinkError,
  setPartnerDiscountCode,
} from '@/lib/partner-discount-code-server';

const log = createLogger("slug-community-partners-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/community-partners`);
  revalidatePath(`/organizer/events/${slug}/scholarships`);
  revalidatePath(`/organizer/events/${slug}/sponsorship`);
  revalidatePath(`/events/${slug}`);
  revalidatePath(`/events/${slug}/sponsors`);
}

export async function createCommunityPartnerAction(
  slug: string,
  eventId: string,
  input: CommunityPartnerFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseCommunityPartnerInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const created = await createCommunityPartner(event.id, parsed.value);
    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    log.error('createCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to create community partner',
    };
  }
}

export async function updateCommunityPartnerAction(
  slug: string,
  partnerId: string,
  input: CommunityPartnerFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const parsed = parseCommunityPartnerInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await updateCommunityPartner(event.id, partnerId, parsed.value);
    refresh(slug);
    return { success: true, id: partnerId };
  } catch (error) {
    log.error('updateCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to update community partner',
    };
  }
}

export async function deleteCommunityPartnerAction(
  slug: string,
  partnerId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    await deleteCommunityPartner(event.id, partnerId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to delete community partner',
    };
  }
}

export interface ContactActionResult {
  success: boolean;
  error?: string;
  warning?: string | null;
}

async function requirePartnerOnEvent(slug: string, partnerId: string) {
  const event = await resolveEventBySlug(slug);
  if (!event) throw new Error('Event not found');
  const org = await prisma.affiliateOrganization.findFirst({
    where: { id: partnerId, eventId: event.id },
    select: { id: true, notes: true },
  });
  if (!org || !parseCommunityPartnerNotes(org.notes).isCommunityPartner) {
    throw new Error('Community partner not found for this event');
  }
  return event;
}

export async function addPartnerContactAction(
  slug: string,
  partnerId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requirePartnerOnEvent(slug, partnerId);
    const result = await addOrgPartnerContact(
      { kind: 'partner', id: partnerId },
      input
    );
    refresh(slug);
    return { success: true, warning: result.warning };
  } catch (error) {
    log.error('addPartnerContactAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add contact',
    };
  }
}

export async function updatePartnerContactAction(
  slug: string,
  partnerId: string,
  contactId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requirePartnerOnEvent(slug, partnerId);
    const result = await updateOrgPartnerContact(
      { kind: 'partner', id: partnerId },
      contactId,
      input
    );
    refresh(slug);
    return { success: true, warning: result.warning };
  } catch (error) {
    log.error('updatePartnerContactAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update contact',
    };
  }
}

export async function deletePartnerContactAction(
  slug: string,
  partnerId: string,
  contactId: string
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    await requirePartnerOnEvent(slug, partnerId);
    await deleteOrgPartnerContact({ kind: 'partner', id: partnerId }, contactId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deletePartnerContactAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete contact',
    };
  }
}

export async function setPartnerDiscountCodeAction(
  slug: string,
  eventSponsorId: string,
  discountCodeId: string | null
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!eventSponsorId) {
      return { success: false, error: 'Community partner not found for this event.' };
    }
    await setPartnerDiscountCode(event.id, eventSponsorId, discountCodeId?.trim() || null);
    refresh(slug);
    revalidatePath(`/sponsor/${eventSponsorId}`);
    return { success: true, id: eventSponsorId };
  } catch (error) {
    if (error instanceof PartnerDiscountLinkError) {
      return { success: false, error: error.message };
    }
    log.error('setPartnerDiscountCodeAction failed:', error);
    return { success: false, error: 'Failed to update the partner discount code' };
  }
}
