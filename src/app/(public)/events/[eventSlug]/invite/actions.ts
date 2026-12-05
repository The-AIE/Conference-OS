/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use server';

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { assertNotBot } from '@/lib/bot-protection';
import {
  hashInviteClaimToken,
  inviteClaimUnavailableReason,
  isInviteClaimTokenShape,
  isValidInviteEmail,
  normalizeInviteEmail,
} from '@/lib/invite-lists';
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from '@/lib/registration-questions';
import { toRegistrationAnswerCreateRows } from '@/lib/registration-answer-encryption';
import {
  createRegistrationInInventoryTransaction,
  runInventoryTransaction,
  TicketInventoryError,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import { publiclyPurchasableTicketTypeWhere } from '@/lib/public-tickets';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { captureCommunityOptInAfterRegistration } from '@/lib/community-opt-in';
import {
  AlreadyRegisteredError,
  assertNoActiveRegistration,
} from '@/lib/registrations/existing';
import { respondToDuplicateRegistration } from '@/lib/registrations/duplicate-response';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';

const log = createLogger("eventslug-invite-actions");

// server-action-guard: public — public page /events/[eventSlug]/invite rate-limits public:invite-claim, rejects bots, and redeems a hashed claim token
export async function claimInviteRegistrationAction(input: {
  claimToken: string;
  eventSlug: string;
  firstName: string;
  lastName: string;
  email: string;
  ticketTypeId: string;
  answers?: RegistrationAnswerInput;
  /**
   * Optional community invitation consent defaults to unchecked. Only explicit true records the
   * email-by-community CommPreference.
   */
  communityInviteConsent?: boolean;
}): Promise<
  | {
      data: {
        registrationId: string;
        eventId: string;
        eventSlug: string;
        confirmationToken: string | null;
      };
      error?: undefined;
    }
  | { error: string; code?: 'ALREADY_REGISTERED'; data?: undefined }
> {
  const rl = await assertPublicActionRateLimit(
    'public:invite-claim',
    'publicForm'
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before reading or writing invitation data.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  try {
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const email = normalizeInviteEmail(input.email);
    if (
      !firstName ||
      !lastName ||
      firstName.length > 100 ||
      lastName.length > 100 ||
      !isValidInviteEmail(email)
    ) {
      return { error: 'Enter a valid name and email.' };
    }
    if (!isInviteClaimTokenShape(input.claimToken)) {
      return { error: 'This claim link is invalid.' };
    }
    if (!input.ticketTypeId?.trim()) {
      return { error: 'Select a ticket type.' };
    }

    const tokenHash = hashInviteClaimToken(input.claimToken);

    const result = await runInventoryTransaction(async (tx) => {
      const invitee = await tx.invitee.findUnique({
        where: { claimTokenHash: tokenHash },
        include: {
          inviteList: {
            select: {
              id: true,
              eventId: true,
              event: {
                select: {
                  id: true,
                  slug: true,
                  name: true,
                },
              },
            },
          },
        },
      });

      if (!invitee) {
        throw new Error('CLAIM:This claim link is invalid.');
      }

      const unavailable = inviteClaimUnavailableReason({
        status: invitee.status,
        suppressed: invitee.suppressed,
        claimTokenHash: invitee.claimTokenHash,
        claimTokenExpiresAt: invitee.claimTokenExpiresAt,
        eventSlug: invitee.inviteList.event.slug,
        expectedEventSlug: input.eventSlug,
        registrationId: invitee.registrationId,
      });
      if (unavailable) throw new Error(`CLAIM:${unavailable}`);

      const eventId = invitee.inviteList.eventId;

      // Only public purchasable tickets (not comp/scholarship).
      const ticketType = await tx.ticketType.findFirst({
        where: {
          id: input.ticketTypeId,
          eventId,
          ...publiclyPurchasableTicketTypeWhere(),
        },
        select: { id: true, price: true, name: true },
      });
      if (!ticketType) {
        throw new Error('CLAIM:That ticket type is not available.');
      }

      const questions = await tx.registrationQuestion.findMany({
        where: { eventId, active: true },
        select: {
          id: true,
          label: true,
          helpText: true,
          type: true,
          options: true,
          required: true,
          displayOrder: true,
          ticketTypeIds: true,
          conditionalQuestionId: true,
          conditionalEquals: true,
        },
      });
      const validation = validateRegistrationAnswers(
        questions,
        ticketType.id,
        input.answers ?? {}
      );
      if (!validation.ok) throw new Error(`CLAIM:${validation.error}`);

      // Reject an existing active registration for this email rather than creating another row.
      await assertNoActiveRegistration(eventId, email, tx);

      // Invite redemption creates a free CONFIRMED registration (organizer
      // invitation path), occupying inventory like a sponsor comp claim.
      const registration = await createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: false,
        data: {
          eventId,
          ticketTypeId: ticketType.id,
          clerkUserId: `invite_claim_${invitee.id}`,
          firstName,
          lastName,
          email,
          status: 'CONFIRMED',
          paidAmountCents: 0,
          organization: null,
        },
      });

      if (validation.values.length) {
        await tx.registrationAnswer.createMany({
          data: toRegistrationAnswerCreateRows(
            registration.id,
            validation.values,
            questions
          ),
        });
      }

      const claimed = await tx.invitee.updateMany({
        where: {
          id: invitee.id,
          registrationId: null,
          suppressed: false,
          status: { not: 'REGISTERED' },
        },
        data: {
          status: 'REGISTERED',
          registeredAt: new Date(),
          registrationId: registration.id,
          openedAt: invitee.openedAt ?? new Date(),
        },
      });
      if (claimed.count !== 1) {
        await tx.registration.update({
          where: { id: registration.id },
          data: { status: 'CANCELLED' },
        });
        throw new Error(
          'CLAIM:This invitation has already been used to register.'
        );
      }

      return {
        registrationId: registration.id,
        eventId,
        eventSlug: invitee.inviteList.event.slug,
        clerkUserId: `invite_claim_${invitee.id}`,
      };
    });

    // Capture community consent after the claim succeeds; a preference failure must not invalidate
    // registration.
    await captureCommunityOptInAfterRegistration({
      attendeeEmail: email,
      communityInviteConsent: input.communityInviteConsent === true,
      clerkUserId: result.clerkUserId,
    });

    const { issueConfirmationToken } = await import('@/lib/confirmation-token');
    const confirmationToken = issueConfirmationToken(
      result.registrationId,
      result.eventSlug
    );

    return {
      data: {
        registrationId: result.registrationId,
        eventId: result.eventId,
        eventSlug: result.eventSlug,
        confirmationToken,
      },
    };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('CLAIM:')) {
      return { error: error.message.slice(6) };
    }
    if (error instanceof TicketInventoryError) {
      return { error: error.message };
    }
    if (error instanceof AlreadyRegisteredError) {
      // Return the duplicate-registration response with ownership-aware detail and send recovery guidance
      // only to the stored email address.
      const actor = await getCurrentUserOrTestIdentity().catch(() => null);
      const { error: message, code } = respondToDuplicateRegistration(error, actor, input.email);
      return { error: message, code };
    }
    log.error('Invite claim failed:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to complete registration from invitation.' };
  }
}

/**
 * Mark invitee OPENED when the claim page is viewed (idempotent).
 * Safe to call from the server page; no-op if already registered/suppressed.
 */
// server-action-guard: public — public page /events/[eventSlug]/invite rate-limits public:invite-opened and looks up a hashed claim token
export async function markInviteOpenedByToken(
  claimToken: string,
  eventSlug: string
): Promise<void> {
  if (!isInviteClaimTokenShape(claimToken)) return;
  const tokenHash = hashInviteClaimToken(claimToken);
  try {
    const rl = await assertPublicActionRateLimit(
      'public:invite-opened',
      'publicForm'
    );
    if (!rl.ok) return;

    const invitee = await prisma.invitee.findUnique({
      where: { claimTokenHash: tokenHash },
      select: {
        id: true,
        status: true,
        suppressed: true,
        openedAt: true,
        registrationId: true,
        claimTokenExpiresAt: true,
        claimTokenHash: true,
        inviteList: {
          select: { event: { select: { slug: true } } },
        },
      },
    });
    if (!invitee) return;

    const unavailable = inviteClaimUnavailableReason({
      status: invitee.status,
      suppressed: invitee.suppressed,
      claimTokenHash: invitee.claimTokenHash,
      claimTokenExpiresAt: invitee.claimTokenExpiresAt,
      eventSlug: invitee.inviteList.event.slug,
      expectedEventSlug: eventSlug,
      registrationId: invitee.registrationId,
    });
    // Still mark opened for valid-but-not-yet-registered links only
    if (unavailable) return;
    if (invitee.openedAt && invitee.status === 'OPENED') return;
    if (invitee.status === 'REGISTERED' || invitee.registrationId) return;

    await prisma.invitee.update({
      where: { id: invitee.id },
      data: {
        openedAt: invitee.openedAt ?? new Date(),
        status: 'OPENED',
      },
    });
  } catch (err) {
    log.error('markInviteOpenedByToken failed (non-fatal):', err instanceof Error ? err.message : 'unknown');
  }
}
