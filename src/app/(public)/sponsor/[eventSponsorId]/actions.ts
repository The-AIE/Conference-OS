'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { boundedErrorFields } from '@/lib/bounded-error-fields';
import { sponsorshipActionFailure, type SponsorshipActionResult as ActionResult } from '@/lib/services/sponsorship-action-result';
import { appError } from '@/lib/errors';
import { createLogger } from "@/lib/logger";
import { requireAuthOrDemoEventSponsor } from '@/lib/auth';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { prisma } from '@/lib/db';
import { isRetiredCommunityPartnerSponsor } from '@/lib/community-partner-retirement';
import { recheckPortalSponsorWrite } from '@/lib/sponsor-portal-actor';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import { revalidatePath } from 'next/cache';
import * as sponsorship from '@/lib/services/sponsorship';
import {
  consentedAttendeesToCsv,
  discloseConsenteeAttendees,
  lockSponsorConsentForExport,
  type DisclosableAttendee,
} from '@/lib/sponsor-consent';
import { resolveConsentSourceIp } from '@/lib/sponsor-consent-server';

const log = createLogger("sponsor-eventsponsorid-actions");

const DEMO_MUTATION_ERROR = 'Demo preview cannot change this sponsorship.';


function fail(error: unknown): ActionResult {
  log.error('Sponsor portal action failed:', undefined, boundedErrorFields(error));
  return sponsorshipActionFailure(error);
}

/**
 * Authorize the signed-in user for this EventSponsor: linked Clerk id,
 * contact-email match (auto-links), or admin. Throws when not allowed.
 */
async function authorize(eventSponsorId: string) {
  const user = await getCurrentUserOrTestIdentity();
  if (!user) throw appError('ERR_AUTH_001', { message: 'Sign in to manage your sponsorship.' });

  // Admins may open any sponsorship. Everyone else is loaded only when the
  // row's sponsorId is their own, so a signed-in non-owner does not receive
  // another sponsor's record.
  if (user.role === 'admin') {
    const es = await prisma.eventSponsor.findUnique({
      where: { id: eventSponsorId },
      include: { sponsor: true, event: { select: { id: true, slug: true } }, tier: true },
    });
    if (!es) throw appError('ERR_API_001', { message: 'Sponsorship not found.' });
    return { user, es };
  }

  const es = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId },
    include: { sponsor: { include: { contacts: true } }, event: { select: { id: true, slug: true } }, tier: true },
  });
  if (
    !es ||
    !user.email ||
    es.sponsor.clerkUserId !== user.id ||
    !emailIsOnSponsorRecord(user.email, es.sponsor, es.sponsor.contacts)
  ) {
    throw appError('ERR_AUTH_002', { message: 'You do not have access to this sponsorship.' });
  }
  if (await isRetiredCommunityPartnerSponsor({
    id: es.id,
    eventId: es.event.id,
    notes: es.notes ?? null,
  })) {
    throw appError('ERR_AUTH_002', { message: 'You do not have access to this sponsorship.' });
  }

  // Demo Mode: reject mutations against demo-enabled events.
  // Admin users are allowed through — they are managing, not demoing.
  await assertNotDemoEvent(es.event.id);
  return { user, es };
}

function portalWriteAuth(
  user: { id: string; email?: string | null; role?: string | null },
  sponsorId: string,
) {
  if (user.role === "admin") return sponsorId;
  return { sponsorId, clerkUserId: user.id, email: user.email ?? "" };
}

function refresh(eventSponsorId: string, eventSlug: string) {
  revalidatePath(`/sponsor/${eventSponsorId}`);
  revalidatePath(`/events/${eventSlug}/sponsors`);
  revalidatePath(`/events/${eventSlug}/sponsors/${eventSponsorId}`);
}

// ─── Benefit checklist ────────────────────────────────────

export async function toggleBenefitAction(eventSponsorId: string, benefitId: string, completed: boolean): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.setBenefitStatus({
      eventId: es.event.id,
      eventSponsorId,
      benefitId,
      completed,
      byUserId: user.id,
      portal: portalWriteAuth(user, es.sponsorId),
    });
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Booth picker ─────────────────────────────────────────

export async function holdBoothAction(eventSponsorId: string, boothId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.holdBooth(es.event.id, eventSponsorId, boothId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function confirmBoothAction(eventSponsorId: string, boothId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.confirmBooth(es.event.id, eventSponsorId, boothId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function releaseMyBoothAction(eventSponsorId: string, boothId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const booth = await prisma.boothSpace.findFirst({
      where: { id: boothId, eventId: es.event.id, eventSponsorId },
    });
    if (!booth) {
      throw appError('ERR_API_001', { message: 'That booth is not yours to release.' });
    }
    await sponsorship.releaseBooth(
      es.event.id,
      boothId,
      user.role === "admin"
        ? { eventSponsorId, sponsorId: es.sponsorId }
        : { eventSponsorId, sponsorId: es.sponsorId, clerkUserId: user.id, email: user.email ?? "" },
    );
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Add-ons ──────────────────────────────────────────────

export async function claimAddOnAction(eventSponsorId: string, addOnId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.purchaseAddOn(es.event.id, eventSponsorId, addOnId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Virtual booth ────────────────────────────────────────

export interface VirtualBoothInput {
  headline?: string | null;
  body?: string | null;
  videoUrl?: string | null;
  isPublished?: boolean;
}

export async function saveVirtualBoothAction(eventSponsorId: string, input: VirtualBoothInput): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.upsertVirtualBooth(es.event.id, eventSponsorId, {
      headline: input.headline ?? null,
      body: input.body ?? null,
      videoUrl: input.videoUrl ?? '',
      isPublished: input.isPublished ?? true,
    }, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export interface OfferInput {
  title: string;
  description?: string | null;
  url: string;
  ctaLabel?: string;
}

export async function addOfferAction(eventSponsorId: string, input: OfferInput): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.addOffer(es.event.id, eventSponsorId, { ctaLabel: 'Learn more', ...input }, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteOfferAction(eventSponsorId: string, offerId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const offer = await prisma.virtualBoothOffer.findFirst({
      where: {
        id: offerId,
        booth: { eventSponsor: { id: eventSponsorId, eventId: es.event.id } },
      },
      select: { id: true },
    });
    if (!offer) {
      throw appError('ERR_API_001', { message: 'Offer not found.' });
    }
    await sponsorship.deleteOffer(es.event.id, offerId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export interface AssetInput {
  kind: 'IMAGE' | 'VIDEO' | 'PDF' | 'LINK';
  title?: string | null;
  url: string;
}

export async function addAssetAction(eventSponsorId: string, input: AssetInput): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    await sponsorship.addAsset(es.event.id, eventSponsorId, input, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteAssetAction(eventSponsorId: string, assetId: string): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const asset = await prisma.virtualBoothAsset.findFirst({
      where: {
        id: assetId,
        booth: { eventSponsor: { id: eventSponsorId, eventId: es.event.id } },
      },
      select: { id: true },
    });
    if (!asset) {
      throw appError('ERR_API_001', { message: 'Asset not found.' });
    }
    await sponsorship.deleteAsset(es.event.id, assetId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// Allocate comp tickets within the sponsorship allotment.

export interface AllocateCompTicketsResult extends ActionResult {
  seats?: Array<{
    id: string;
    claimToken: string;
    claimPath: string;
    claimUrl: string;
  }>;
  remaining?: number;
}

/**
 * Sponsor (or admin) generates claim links within allotment for this
 * EventSponsor. Raw tokens returned once for copy/share.
 */
export async function allocateCompTicketsAction(
  eventSponsorId: string,
  input: { ticketTypeId: string; count: number; expiryDays?: number | null }
): Promise<AllocateCompTicketsResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    let expiresAt: Date | null = null;
    if (input.expiryDays != null && input.expiryDays > 0) {
      expiresAt = new Date(Date.now() + input.expiryDays * 24 * 60 * 60 * 1000);
    }
    const current = await authorize(eventSponsorId);
    const result = await sponsorship.allocateCompTickets({
      eventId: current.es.event.id,
      eventSponsorId,
      ticketTypeId: input.ticketTypeId,
      count: input.count,
      expiresAt,
    }, portalWriteAuth(user, current.es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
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
    const failed = fail(error);
    return failed;
  }
}

export async function revokeCompTicketAction(
  eventSponsorId: string,
  compTicketId: string
): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const seat = await prisma.sponsorCompTicket.findFirst({
      where: { id: compTicketId, eventSponsorId, eventId: es.event.id },
      select: { id: true },
    });
    if (!seat) {
      throw appError('ERR_API_001', { message: 'Pass not found for this sponsorship.' });
    }
    await sponsorship.revokeCompTicket(es.event.id, compTicketId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function markCompTicketSentAction(
  eventSponsorId: string,
  compTicketId: string
): Promise<ActionResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const seat = await prisma.sponsorCompTicket.findFirst({
      where: { id: compTicketId, eventSponsorId, eventId: es.event.id },
      select: { id: true },
    });
    if (!seat) {
      throw appError('ERR_API_001', { message: 'Pass not found for this sponsorship.' });
    }
    await sponsorship.markCompTicketSent(es.event.id, compTicketId, portalWriteAuth(user, es.sponsorId));
    refresh(eventSponsorId, es.event.slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// Disclose attendee details only with current sharing consent.

export type DiscloseAttendeesResult = {
  success: boolean;
  error?: string;
  attendees?: DisclosableAttendee[];
  csv?: string;
  excludedCount?: number;
  totalRegistrations?: number;
  auditLogId?: string;
  disclosedAt?: string;
};

/**
 * Export consented attendee PII for this sponsorship. Only attendees with
 * current (not withdrawn) sponsor_data_sharing consent are included.
 * Every call writes an AuditLog entry. Gated by owning sponsor or admin.
 */
export async function discloseConsenteeAttendeesAction(
  eventSponsorId: string
): Promise<DiscloseAttendeesResult> {
  const portalAccess = await requireAuthOrDemoEventSponsor(
    eventSponsorId,
    `/sponsor/${eventSponsorId}`
  );
  if (portalAccess.readOnly) {
    return { success: false, error: DEMO_MUTATION_ERROR };
  }

  try {
    const { user, es } = await authorize(eventSponsorId);
    const sourceIp = await resolveConsentSourceIp();

    // The event's consent lock, exclusive: a withdrawal that commits first is
    // seen here, and one that starts later waits for this export and its
    // audit to commit. Badge scans don't take this lock, so they never wait.
    const result = await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForExport(tx, es.event.id);
        await recheckPortalSponsorWrite(tx, es.event.id, es.id, portalWriteAuth(user, es.sponsorId));
        return discloseConsenteeAttendees(tx, {
          eventId: es.event.id,
          actorId: user.id,
          actorType: 'HUMAN',
          eventSponsorId: es.id,
          sponsorId: es.sponsorId,
          sourceIp: sourceIp ?? null,
        });
      },
      { maxWait: 10_000, timeout: 30_000 }
    );

    return {
      success: true,
      attendees: result.attendees,
      csv: consentedAttendeesToCsv(result.attendees),
      excludedCount: result.excludedCount,
      totalRegistrations: result.totalRegistrations,
      auditLogId: result.auditLogId,
      disclosedAt: result.disclosedAt,
    };
  } catch (error) {
    log.error('discloseConsenteeAttendeesAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not load attendees',
    };
  }
}
