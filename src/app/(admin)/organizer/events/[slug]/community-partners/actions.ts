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
import { mirrorCommunityPartnerPrimaryToSponsor } from '@/lib/community-partner-contact-mirror';
import { invitePartnerToOnboardingAction } from '../sponsorship/invite-actions';
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from '@/lib/org-partner-contacts';
import { listCommunityPartners } from '@/lib/community-partners';
import {
  PartnerDiscountLinkError,
  createMissingPartnerDiscountCodes,
  createPartnerDiscountCode,
  eventSponsorCompanyName,
  setPartnerCodePublished,
  setPartnerDiscountCode,
} from '@/lib/partner-discount-code-server';
import { slugify } from '@/lib/slug';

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
  revalidatePath(`/events/${slug}/partners`);
  revalidatePath(`/organizer/events/${slug}/discount-codes`);
}

/** #27: the public pages that show a partner's code-aware Register button. */
function refreshPartnerPages(
  slug: string,
  partners: Array<{ eventSponsorId: string; name: string }>
) {
  for (const { eventSponsorId, name } of partners) {
    const segments = [eventSponsorId, slugify(name)].filter(Boolean);
    for (const segment of segments) {
      revalidatePath(`/events/${slug}/partners/${segment}`);
      revalidatePath(`/events/${slug}/sponsors/${segment}`);
    }
  }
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

/** #27: create and link this partner's community code (default 25% off). */
export async function createPartnerCodeAction(
  slug: string,
  partnerId: string,
  code?: string | null
): Promise<ActionResult> {
  try {
    const actorId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await requirePartnerOnEvent(slug, partnerId);
    const org = await prisma.affiliateOrganization.findFirst({
      where: { id: partnerId, eventId: event.id },
      select: { notes: true, name: true },
    });
    const eventSponsorId = parseCommunityPartnerNotes(org?.notes).eventSponsorId;
    if (!eventSponsorId) {
      return { success: false, error: 'This partner has no listing record.' };
    }
    const result = await createPartnerDiscountCode({
      eventId: event.id,
      eventSponsorId,
      actorId,
      code,
    });
    if (result.status === 'error') return { success: false, error: result.error };
    refresh(slug);
    revalidatePath(`/sponsor/${eventSponsorId}`);
    refreshPartnerPages(slug, [{ eventSponsorId, name: org?.name ?? '' }]);
    return { success: true };
  } catch (error) {
    log.error('createPartnerCodeAction failed:', error);
    return { success: false, error: 'Could not create the code.' };
  }
}

export interface BulkCodeActionResult {
  success: boolean;
  error?: string;
  lines?: Array<{ name: string; outcome: string }>;
}

/** #27: create a 25% community code for every partner that lacks one. */
export async function createAllPartnerCodesAction(
  slug: string
): Promise<BulkCodeActionResult> {
  try {
    const actorId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const partners = await listCommunityPartners(event.id);
    const targets = partners.map((p) => ({ eventSponsorId: p.eventSponsorId, name: p.name }));
    const results = await createMissingPartnerDiscountCodes({
      eventId: event.id,
      actorId,
      partners: targets,
    });
    refresh(slug);
    const linked = targets.filter((t) => t.eventSponsorId);
    for (const { eventSponsorId } of linked) revalidatePath(`/sponsor/${eventSponsorId}`);
    refreshPartnerPages(slug, linked);
    return {
      success: true,
      lines: results.map(({ name, result }) => ({
        name,
        outcome:
          result.status === 'error'
            ? result.error
            : result.status === 'created'
              ? `Created ${result.code}`
              : `Already had ${result.code}`,
      })),
    };
  } catch (error) {
    log.error('createAllPartnerCodesAction failed:', error);
    return { success: false, error: 'Could not create the codes.' };
  }
}

export async function addPartnerContactAction(
  slug: string,
  partnerId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ContactActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await requirePartnerOnEvent(slug, partnerId);
    const result = await addOrgPartnerContact(
      { kind: 'partner', id: partnerId },
      input
    );
    await mirrorCommunityPartnerPrimaryToSponsor(event.id, partnerId);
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
    const event = await requirePartnerOnEvent(slug, partnerId);
    const result = await updateOrgPartnerContact(
      { kind: 'partner', id: partnerId },
      contactId,
      input
    );
    await mirrorCommunityPartnerPrimaryToSponsor(event.id, partnerId);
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
    const event = await requirePartnerOnEvent(slug, partnerId);
    await deleteOrgPartnerContact({ kind: 'partner', id: partnerId }, contactId);
    await mirrorCommunityPartnerPrimaryToSponsor(event.id, partnerId);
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
    const name = (await eventSponsorCompanyName(event.id, eventSponsorId)) ?? '';
    refresh(slug);
    revalidatePath(`/sponsor/${eventSponsorId}`);
    refreshPartnerPages(slug, [{ eventSponsorId, name }]);
    return { success: true, id: eventSponsorId };
  } catch (error) {
    if (error instanceof PartnerDiscountLinkError) {
      return { success: false, error: error.message };
    }
    log.error('setPartnerDiscountCodeAction failed:', error);
    return { success: false, error: 'Failed to update the partner discount code' };
  }
}

/**
 * Opt a partner in or out of putting its code in the partner page's Register
 * link. Publishing names the DiscountCode whose warnings the organizer confirmed.
 */
export async function setPartnerCodePublishedAction(
  slug: string,
  eventSponsorId: string,
  publish: boolean,
  expectedDiscountCodeId: string | null = null
): Promise<ActionResult> {
  try {
    const actorId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!eventSponsorId) {
      return { success: false, error: 'Community partner not found for this event.' };
    }
    const { companyName } = await setPartnerCodePublished({
      eventId: event.id,
      eventSponsorId,
      publish: publish === true,
      expectedDiscountCodeId:
        typeof expectedDiscountCodeId === 'string' ? expectedDiscountCodeId : null,
      actorId,
    });
    refresh(slug);
    revalidatePath(`/sponsor/${eventSponsorId}`);
    refreshPartnerPages(slug, [{ eventSponsorId, name: companyName }]);
    return { success: true, id: eventSponsorId };
  } catch (error) {
    if (error instanceof PartnerDiscountLinkError) {
      return { success: false, error: error.message };
    }
    log.error('setPartnerCodePublishedAction failed:', error);
    return { success: false, error: 'Failed to update the partner page setting' };
  }
}

/**
 * Invite a community partner to the portal at the primary contact shown in
 * the Community Partners manager. The partner-side primary is mirrored onto
 * the sponsor record first, because onboarding only authorizes addresses on
 * the Sponsor record; the invite itself then resolves the sponsor primary.
 */
export async function inviteCommunityPartnerToPortalAction(
  slug: string,
  partnerId: string
): Promise<{ success: boolean; error?: string }> {
  let eventSponsorId: string | null = null;
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await requirePartnerOnEvent(slug, partnerId);
    const org = await prisma.affiliateOrganization.findFirst({
      where: { id: partnerId, eventId: event.id },
      select: { notes: true },
    });
    eventSponsorId = parseCommunityPartnerNotes(org?.notes).eventSponsorId ?? null;
    if (!eventSponsorId) {
      return { success: false, error: 'This partner has no listing record.' };
    }
    await mirrorCommunityPartnerPrimaryToSponsor(event.id, partnerId);
  } catch (error) {
    log.error('inviteCommunityPartnerToPortalAction failed:', error);
    return { success: false, error: 'Could not prepare the portal invite.' };
  }
  const result = await invitePartnerToOnboardingAction(slug, eventSponsorId);
  return result.success
    ? { success: true }
    : { success: false, error: result.error };
}
