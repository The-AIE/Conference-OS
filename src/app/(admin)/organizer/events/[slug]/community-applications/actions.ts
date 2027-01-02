'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { declineApplication, type ApplicationStatus } from '@/lib/community-partner-application-review';
import { approveApplication, type ApprovalMatch, type ApproveFailure } from '@/lib/community-partner-provision';
import { retryOrganizerInvite, type DispatchOutcome } from '@/lib/community-partner-invites/dispatch';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import { createLogger } from '@/lib/logger';
import { requestCommunityPartnerDelivery } from '@/inngest/community-partner-invite-delivery';

const log = createLogger('community-applications-actions');

export type DeclineActionResult =
  | { success: true; status: 'DECLINED' }
  | { success: false; error: string; status?: ApplicationStatus };

const MESSAGES = {
  forbidden: 'Not authorized for this event',
  not_found: 'Application not found',
  demo: 'Changes are not saved in Demo Mode.',
} as const;

/**
 * Refresh the queue after a decision that is already final. A cache failure here must not turn a
 * committed decline, or a decision someone else already made, into a reported write failure.
 */
function refreshQueue(slug: string): void {
  try {
    revalidatePath(`/organizer/events/${slug}/community-applications`);
  } catch (error) {
    log.error('community applications queue refresh failed', undefined, {
      name: error instanceof Error ? error.name : 'unknown',
    });
  }
}

/** Decline one pending application. */
export async function declineCommunityApplicationAction(
  slug: string,
  eventId: string,
  applicationId: string,
): Promise<DeclineActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'event:manage', { linkIdentity: false });
    if (!access) return { success: false, error: MESSAGES.forbidden };
    if (typeof slug !== 'string' || typeof applicationId !== 'string') {
      return { success: false, error: MESSAGES.not_found };
    }
    const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
    if (!event || event.id !== eventId) return { success: false, error: MESSAGES.not_found };

    const result = await declineApplication({ eventId: event.id, applicationId });
    if (result.ok) {
      refreshQueue(slug);
      return { success: true, status: 'DECLINED' };
    }
    if (result.reason === 'already_decided') {
      refreshQueue(slug);
      return {
        success: false, status: result.status,
        error: result.status === 'DECLINED'
          ? 'This application was already declined. Nothing changed.'
          : 'This application was already decided. Nothing changed.',
      };
    }
    return { success: false, error: MESSAGES[result.reason] };
  } catch (error) {
    // Applicant details must never reach the log.
    log.error('declineCommunityApplicationAction failed', undefined, {
      name: error instanceof Error ? error.name : 'unknown',
    });
    return { success: false, error: 'Could not decline the application. Try again.' };
  }
}

export type ApproveActionInput = {
  /** 'new' creates a partner with `quota` passes. 'existing' attaches the chosen sponsorship. */
  match: 'new' | 'existing';
  quota?: number;
  eventSponsorId?: string;
  discountCodeId?: string | null;
};

export type ApproveActionResult =
  | { success: true; status: 'APPROVED'; createdPartner: boolean }
  | { success: false; error: string; status?: ApplicationStatus };

const APPROVE_MESSAGES: Record<Exclude<ApproveFailure, 'already_decided'>, string> = {
  ...MESSAGES,
  invalid: 'Check the pass limit, the partner and the discount code you chose, then try again.',
  name_taken:
    'A partner or affiliate organization in this event already has this name. Choose that partner explicitly, or rename it first.',
  match_not_found: 'That partner is not a community partner of this event.',
  contact_conflict:
    'These organizers could not be added safely: that partner already has a signed-in account or a live invitation, or its primary contact is incomplete. Nothing was changed.',
  budget_conflict: 'The pass limit for that partner could not be verified. Nothing was changed.',
  page_conflict: 'A page could not be started for this partner. Nothing was changed.',
  code_unavailable: 'That discount code cannot be linked to this partner. Nothing was changed.',
};

/**
 * Approve one pending application into exactly one partner (#888). No invitation or message is
 * sent here: each organizer is queued and delivery happens afterwards.
 */
export async function approveCommunityApplicationAction(
  slug: string,
  eventId: string,
  applicationId: string,
  input: ApproveActionInput,
): Promise<ApproveActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'event:manage', { linkIdentity: false });
    if (!access) return { success: false, error: MESSAGES.forbidden };
    if (typeof slug !== 'string' || typeof applicationId !== 'string') {
      return { success: false, error: MESSAGES.not_found };
    }
    const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
    if (!event || event.id !== eventId) return { success: false, error: MESSAGES.not_found };

    let match: ApprovalMatch;
    if (input?.match === 'new' && typeof input.quota === 'number') {
      match = { kind: 'new', quota: input.quota };
    } else if (input?.match === 'existing' && typeof input.eventSponsorId === 'string') {
      match = { kind: 'existing', eventSponsorId: input.eventSponsorId };
    } else {
      return { success: false, error: APPROVE_MESSAGES.invalid };
    }
    const requestedCode = input.discountCodeId;
    if (requestedCode != null && typeof requestedCode !== 'string') {
      return { success: false, error: APPROVE_MESSAGES.invalid };
    }
    // A code is chosen only for a new partner. An existing partner keeps whatever it has.
    if (match.kind === 'existing' && requestedCode) {
      return { success: false, error: APPROVE_MESSAGES.invalid };
    }
    const discountCodeId = requestedCode || null;

    const result = await approveApplication({ eventId: event.id, applicationId, match, discountCodeId });
    if (result.ok) {
      // Approval has committed. Delivery runs afterwards on its own claims, and the sweep
      // resumes the queue if this request is lost.
      await requestCommunityPartnerDelivery(event.id, applicationId);
      refreshQueue(slug);
      return { success: true, status: 'APPROVED', createdPartner: result.createdPartner };
    }
    if (result.reason === 'already_decided') {
      refreshQueue(slug);
      return {
        success: false, status: result.status,
        error: result.status === 'APPROVED'
          ? 'This application was already approved. Nothing changed.'
          : 'This application was already decided. Nothing changed.',
      };
    }
    return { success: false, error: APPROVE_MESSAGES[result.reason] };
  } catch (error) {
    // Applicant details must never reach the log.
    log.error('approveCommunityApplicationAction failed', undefined, {
      name: error instanceof Error ? error.name : 'unknown',
    });
    return { success: false, error: 'Could not approve the application. Nothing was changed. Try again.' };
  }
}

export type RetryInviteActionResult = { success: true; message: string } | { success: false; error: string };

const RETRY_MESSAGES: Record<DispatchOutcome | 'refused', string> = {
  sent: 'A new invitation was sent.',
  covered: 'This person already holds an invitation for this partner. Nothing new was sent.',
  refused:
    'This invitation cannot be retried right now. Only a failed or expired invitation can be retried, and the same address can be invited again only after 15 minutes, up to three times a day.',
  throttled: 'The invitation limit for this address was reached. Nothing was sent. Try again later.',
  failed: 'The invitation could not be sent. Nothing was issued. You can retry it later.',
  unknown:
    'The sign-in service did not answer, so it is not known whether an invitation went out. It is marked for checking and will not be resent automatically.',
  lost: 'This recipient changed while the invitation was being sent. Nothing was recorded.',
};

/**
 * Retry one failed or expired invitation (#891). The recipient, the event and the manager's
 * permission are all rechecked on the server; nothing from the client is trusted beyond the ids.
 */
export async function retryCommunityInviteAction(
  slug: string,
  eventId: string,
  applicationId: string,
  organizerId: string,
): Promise<RetryInviteActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'event:manage', { linkIdentity: false });
    if (!access?.clerkUserId) return { success: false, error: MESSAGES.forbidden };
    if ([slug, applicationId, organizerId].some(value => typeof value !== 'string' || !value)) {
      return { success: false, error: MESSAGES.not_found };
    }
    const event = await prisma.event.findUnique({ where: { slug }, select: { id: true, demoMode: true } });
    if (!event || event.id !== eventId) return { success: false, error: MESSAGES.not_found };
    if (event.demoMode === true) return { success: false, error: MESSAGES.demo };

    const outcome = await retryOrganizerInvite({ eventId: event.id, applicationId, organizerId }, access.clerkUserId);
    refreshQueue(slug);
    return outcome === 'sent' || outcome === 'covered'
      ? { success: true, message: RETRY_MESSAGES[outcome] }
      : { success: false, error: RETRY_MESSAGES[outcome] };
  } catch (error) {
    // Recipient details must never reach the log.
    log.error('retryCommunityInviteAction failed', undefined, {
      name: error instanceof Error ? error.name : 'unknown',
    });
    return { success: false, error: 'Could not retry the invitation. Check the status shown here before you try again.' };
  }
}
