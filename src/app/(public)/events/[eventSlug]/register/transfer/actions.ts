'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { headers } from 'next/headers';
import { nanoid } from 'nanoid';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { resolveCurrentIdentity } from '@/lib/auth';
import { actorVerifiedEmails } from '@/lib/identity/verified-emails';
import { readAnonymousOwnerProof } from '@/lib/registration-owner-proof';
import { canAccessRegistrationAsOwner } from '@/lib/registration-verify';
import { assertNotBot } from '@/lib/bot-protection';
import { assertNotDemoEventBySlug, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { sendEmail } from '@/lib/resend';
import {
  auditFingerprint,
  escapeEmailHtml,
  hashTransferToken,
  isTransferTokenShape,
  issueTransferToken,
  isTransferTokenUnexpired,
  TRANSFER_LINK_COOLDOWN_MS,
  transferUnavailableReason,
  validateTransferIdentity,
  type TransferIdentityInput,
} from '@/lib/ticket-transfer';
import { refundTransferDeadlineInstant } from '@/lib/ticket-refund-deadline';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

const log = createLogger("register-transfer-actions");

const TRANSFER_ACTION = 'REGISTRATION_TRANSFERRED';
const GENERIC_LINK_MESSAGE =
  'If this ticket is eligible, a transfer link will be sent to its current attendee email.';

interface RequestTransferLinkInput {
  eventSlug: string;
  registrationId: string;
  /** Signed confirmation capability, never a bare owner id. */
  confirmationToken?: string | null;
}

interface TransferTicketInput extends TransferIdentityInput {
  eventSlug: string;
  token: string;
}

class TransferError extends Error {}

function validIdentifier(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

async function getRequestOrigin(): Promise<string | null> {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // Fall through to trusted request headers.
    }
  }

  const requestHeaders = await headers();
  const forwardedHost = requestHeaders.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || requestHeaders.get('host')?.trim();
  if (!host || !/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) return null;
  const forwardedProtocol = requestHeaders
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  const protocol = forwardedProtocol === 'http' ? 'http' : 'https';
  return `${protocol}://${host}`;
}

function transferUrl(origin: string, eventSlug: string, token: string) {
  return `${origin}/events/${encodeURIComponent(eventSlug)}/register/transfer/${encodeURIComponent(token)}`;
}

// server-action-guard: public — /events/[eventSlug]/register/transfer rate-limits public:transfer-request-link and calls assertNotBot
export async function requestTicketTransferLink(
  input: RequestTransferLinkInput,
): Promise<{ data?: { message: string }; error?: string }> {
  const rl = await assertPublicActionRateLimit(
    'public:transfer-request-link',
    'publicSensitive',
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before transfer-link requests read or write database records.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  if (!validIdentifier(input.registrationId) || !validIdentifier(input.eventSlug)) {
    return { data: { message: GENERIC_LINK_MESSAGE } };
  }

  // Reject demo-event mutations and return their reason through the normal action-result shape.
  // Uncaught Server Action errors would be masked as generic server failures.
  try {
    await assertNotDemoEventBySlug(input.eventSlug);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: error.message };
    }
    throw error;
  }

  try {
    const now = new Date();
    const registration = await prisma.registration.findFirst({
      where: { id: input.registrationId, event: { slug: input.eventSlug } },
      include: {
        event: {
          select: {
            name: true,
            slug: true,
            ticketTransfersEnabled: true,
            startDate: true,
            timezone: true,
          },
        },
      },
    });
    if (!registration) return { data: { message: GENERIC_LINK_MESSAGE } };

    const identity = await resolveCurrentIdentity().catch(() => null);
    const user = identity?.status === 'ok' && identity.actor?.id === identity.subject ? identity.actor : null;
    const hasAnonProof = await readAnonymousOwnerProof(
      input.eventSlug, input.registrationId, input.confirmationToken, registration.transferCount
    );
    if (!canAccessRegistrationAsOwner({
      registrationClerkUserId: registration.clerkUserId,
      actorClerkUserId: user?.id,
      hasAnonymousOwnerProof: hasAnonProof && (identity?.status === 'unauthenticated' || identity?.status === 'unconfigured'),
      registrationEmail: registration.email,
      actorVerifiedEmails: actorVerifiedEmails(user),
    })) return { data: { message: GENERIC_LINK_MESSAGE } };

    // Enforce the same computed one-week deadline shown to attendees. An independently editable cutoff
    // could disagree with the advertised transfer policy.
    const transferDeadline = refundTransferDeadlineInstant(
      registration.event.startDate,
      registration.event.timezone
    );
    const unavailable = transferUnavailableReason({
      transfersEnabled: registration.event.ticketTransfersEnabled ?? false,
      cutoffAt: transferDeadline,
      status: registration.status,
      checkInAt: registration.checkInAt,
      now,
    });
    if (unavailable || !transferDeadline) {
      return { data: { message: GENERIC_LINK_MESSAGE } };
    }

    const origin = await getRequestOrigin();
    if (!origin) return { error: 'Could not create a safe transfer link' };
    const issued = issueTransferToken(transferDeadline, now);
    const linked = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        email: registration.email,
        transferCount: registration.transferCount,
        transferTokenHash: registration.transferTokenHash,
        status: 'CONFIRMED',
        checkInAt: null,
        OR: [
          { transferLinkSentAt: null },
          {
            transferLinkSentAt: {
              lt: new Date(now.getTime() - TRANSFER_LINK_COOLDOWN_MS),
            },
          },
        ],
      },
      data: {
        transferTokenHash: issued.tokenHash,
        transferTokenExpiresAt: issued.expiresAt,
        transferLinkSentAt: now,
      },
    });
    if (linked.count !== 1) return { data: { message: GENERIC_LINK_MESSAGE } };

    const eventName = escapeEmailHtml(registration.event.name);
    const link = transferUrl(origin, registration.event.slug, issued.token);
    const delivery = await sendEmail({
      to: registration.email,
      subject: `Manage your ${registration.event.name} ticket`,
      html: `<p>Use the secure link below to transfer your ${eventName} ticket to another attendee.</p><p><a href="${link}">Transfer this ticket</a></p><p>This single-use link expires ${escapeEmailHtml(issued.expiresAt.toUTCString())} and never later than the organizer's transfer deadline. If you did not request it, you can ignore this email.</p>`,
    });
    if (!delivery.success) {
      return {
        error: delivery.skipped
          ? 'Email delivery is not configured. Contact the event organizer for help.'
          : 'The transfer email could not be delivered. Please try again later.',
      };
    }
    return { data: { message: GENERIC_LINK_MESSAGE } };
  } catch (error) {
    log.error('Ticket transfer link request failed:', error instanceof Error ? error.name : 'unknown');
    return { error: 'Could not send a transfer link. Please try again later.' };
  }
}

async function performTransfer(input: TransferTicketInput) {
  const tokenHash = hashTransferToken(input.token);
  const identity = validateTransferIdentity(input);
  if (!identity.value) throw new TransferError(identity.error);
  const newIdentity = identity.value;

  const completed = await prisma.auditLog.findFirst({
    where: { actorId: `transfer:${tokenHash}`, action: TRANSFER_ACTION },
    select: { entityId: true },
  });
  if (completed) {
    const completedForEvent = await prisma.registration.findFirst({
      where: { id: completed.entityId, event: { slug: input.eventSlug } },
      select: { id: true },
    });
    if (completedForEvent) return { alreadyCompleted: true as const };
    throw new TransferError('This transfer link is invalid or has expired');
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const now = new Date();
          const registration = await tx.registration.findFirst({
            where: { transferTokenHash: tokenHash },
            include: {
              event: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  ticketTransfersEnabled: true,
                  startDate: true,
                  timezone: true,
                },
              },
              ticketType: { select: { name: true } },
            },
          });
          if (!registration || registration.event.slug !== input.eventSlug) {
            throw new TransferError('This transfer link is invalid or has already been used');
          }
          if (!isTransferTokenUnexpired(registration.transferTokenExpiresAt, now)) {
            throw new TransferError('This transfer link has expired');
          }
          const acceptDeadline = refundTransferDeadlineInstant(
            registration.event.startDate,
            registration.event.timezone
          );
          const unavailable = transferUnavailableReason({
            transfersEnabled: registration.event.ticketTransfersEnabled ?? false,
            cutoffAt: acceptDeadline,
            status: registration.status,
            checkInAt: registration.checkInAt,
            now,
          });
          if (unavailable || !acceptDeadline) {
            throw new TransferError(unavailable || 'This ticket cannot be transferred');
          }

          const next = issueTransferToken(acceptDeadline, now);
          const nextQrCode = `transfer_${nanoid(32)}`;
          const updated = await tx.registration.updateMany({
            where: {
              id: registration.id,
              eventId: registration.eventId,
              transferTokenHash: tokenHash,
              transferTokenExpiresAt: { gte: now },
              status: 'CONFIRMED',
              checkInAt: null,
            },
            data: {
              firstName: newIdentity.firstName,
              lastName: newIdentity.lastName,
              email: newIdentity.email,
              avatarUrl: null,
              organization: null,
              jobTitle: null,
              xHandle: null,
              linkedinUrl: null,
              phone: null,
              smsConsent: false,
              smsConsentAt: null,
              smsConsentSource: null,
              emailVerifiedAt: null,
              emailVerifyTokenHash: null,
              emailVerifyExpiresAt: null,
              phoneVerifiedAt: null,
              phoneVerifyCodeHash: null,
              phoneVerifyExpiresAt: null,
              eventbriteBarcode: null,
              attributionVisitorId: null,
              firstTouchUtmSource: null,
              firstTouchUtmMedium: null,
              firstTouchUtmCampaign: null,
              firstTouchUtmContent: null,
              firstTouchUtmTerm: null,
              lastTouchUtmSource: null,
              lastTouchUtmMedium: null,
              lastTouchUtmCampaign: null,
              lastTouchUtmContent: null,
              lastTouchUtmTerm: null,
              firstTouchClickIds: Prisma.DbNull,
              lastTouchClickIds: Prisma.DbNull,
              peerMessagingDisabled: false,
              isScholarship: false,
              isMediaCredential: false,
              clerkUserId: `anon_transfer_${nanoid()}`,
              espSynced: false,
              qrCode: nextQrCode,
              transferTokenHash: next.tokenHash,
              transferTokenExpiresAt: next.expiresAt,
              transferLinkSentAt: now,
              transferredAt: now,
              transferCount: (registration.transferCount ?? 0) + 1,
            },
          });
          if (updated.count !== 1) {
            throw new TransferError('This ticket changed while the transfer was submitted');
          }

          // These rows describe the holder, not the transferable admission entitlement.
          const where = { registrationId: registration.id };
          const eventWhere = { ...where, eventId: registration.eventId };
          await tx.registrationAnswer.deleteMany({ where });
          await tx.directoryProfile.deleteMany({ where: eventWhere });
          await tx.sessionSignup.deleteMany({ where: eventWhere });
          await tx.virtualRegistration.deleteMany({ where });
          await tx.sessionReview.deleteMany({ where });
          await tx.eventReview.deleteMany({ where: eventWhere });
          await tx.broadcastRecipient.deleteMany({ where });
          await tx.pushSubscription.deleteMany({ where });
          await tx.directoryConnectToken.deleteMany({ where: eventWhere });
          await tx.ceParticipantProfile.deleteMany({ where: eventWhere });
          await tx.sessionAttendanceEvidence.deleteMany({ where: eventWhere });
          await tx.attendanceException.deleteMany({ where: eventWhere });
          await tx.termsAcceptance.deleteMany({ where });
          await tx.messageReport.deleteMany({
            where: { eventId: registration.eventId, OR: [
              { reporterRegistrationId: registration.id },
              { reportedRegistrationId: registration.id },
            ] },
          });
          await tx.messageBlock.deleteMany({
            where: { eventId: registration.eventId, OR: [
              { blockerRegistrationId: registration.id },
              { blockedRegistrationId: registration.id },
            ] },
          });
          const eitherParty = { eventId: registration.eventId, OR: [
            { fromRegistrationId: registration.id },
            { toRegistrationId: registration.id },
          ] };
          await tx.attendeeMessage.deleteMany({ where: eitherParty });
          await tx.directoryConnection.deleteMany({ where: eitherParty });

          // Preserve claimed capacity without retaining the previous holder's invite credentials.
          await tx.groupSeat.updateMany({
            where, data: { inviteEmail: null, claimToken: nanoid(32) },
          });
          await tx.sponsorCompTicket.updateMany({
            where: { claimedByRegistrationId: registration.id, eventId: registration.eventId },
            data: { claimedByEmail: null, claimTokenHash: hashTransferToken(nanoid(32)), claimTokenExpiresAt: now },
          });
          // Applications remain attributable to their own applicant identity, not the new holder.
          await tx.scholarshipApplication.updateMany({ where: eventWhere, data: { registrationId: null } });
          await tx.mediaRegistration.updateMany({ where: eventWhere, data: { registrationId: null, revokedAt: now } });
          await tx.invitee.updateMany({
            where, data: { registrationId: null, claimTokenHash: null, claimTokenExpiresAt: null },
          });

          // CRM uses polymorphic subject ids rather than registrationId foreign keys.
          const crmSubject = {
            eventId: registration.eventId,
            subjectId: registration.id,
            OR: [{ subjectKind: 'REGISTRATION' as const }, { subjectKindKey: 'registration' }],
          };
          await tx.crmContactLink.deleteMany({ where: crmSubject });
          await tx.crmNote.deleteMany({ where: crmSubject });
          await tx.crmTask.deleteMany({ where: crmSubject });
          await tx.crmTagAssignment.deleteMany({ where: crmSubject });
          await tx.crmActivity.deleteMany({ where: crmSubject });
          await tx.crmDeliverable.deleteMany({ where: crmSubject });
          await tx.crmContactCollision.deleteMany({
            where: {
              incomingSubjectId: registration.id,
              OR: [{ incomingSubjectKind: 'REGISTRATION' }, { incomingSubjectKindKey: 'registration' }],
            },
          });
          await tx.supportCase.updateMany({
            where: crmSubject, data: { subjectId: null, subjectKind: null, subjectKindKey: null },
          });

          // Prior sync success must not identify or suppress syncing the replacement holder.
          const syncedRegistration = {
            eventId: registration.eventId,
            recordId: registration.id,
            OR: [{ recordType: 'REGISTRATION' }, { recordType: 'registration' }],
          };
          await tx.espSync.deleteMany({ where: syncedRegistration });
          await tx.crmSync.deleteMany({ where: syncedRegistration });

          await tx.auditLog.create({
            data: {
              actorType: 'HUMAN',
              actorId: `transfer:${tokenHash}`,
              action: TRANSFER_ACTION,
              entityType: 'Registration',
              entityId: registration.id,
              diff: {
                oldEmailHash: auditFingerprint(registration.email),
                newEmailHash: auditFingerprint(newIdentity.email),
                oldQrHash: auditFingerprint(registration.qrCode),
                newQrHash: auditFingerprint(nextQrCode),
                firstNameChanged: registration.firstName !== newIdentity.firstName,
                lastNameChanged: registration.lastName !== newIdentity.lastName,
                emailChanged: registration.email !== newIdentity.email,
                ticketTypeId: registration.ticketTypeId,
                transferCount: (registration.transferCount ?? 0) + 1,
              },
            },
          });

          return {
            alreadyCompleted: false as const,
            registrationId: registration.id,
            eventName: registration.event.name,
            eventSlug: registration.event.slug,
            ticketTypeName: registration.ticketType.name,
            oldEmail: registration.email,
            newEmail: newIdentity.email,
            newFirstName: newIdentity.firstName,
            newQrCode: nextQrCode,
            nextTransferToken: next.token,
            nextTransferExpiresAt: next.expiresAt,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034' &&
        attempt < 2
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new TransferError('This ticket changed while the transfer was submitted');
}

// server-action-guard: public — /events/[eventSlug]/register/transfer rate-limits public:transfer-ticket, calls assertNotBot, and checks the caller's transfer token
export async function transferTicket(
  input: TransferTicketInput,
): Promise<{ data?: { completed: true; emailWarning?: string }; error?: string }> {
  const rl = await assertPublicActionRateLimit(
    'public:transfer-ticket',
    'publicForm',
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before transfer writes.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  if (!validIdentifier(input.eventSlug) || !isTransferTokenShape(input.token)) {
    return { error: 'This transfer link is invalid or has expired' };
  }

  // Reject demo-event mutations and return their reason through the normal action-result shape.
  // Uncaught Server Action errors would be masked as generic server failures.
  try {
    await assertNotDemoEventBySlug(input.eventSlug);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: error.message };
    }
    throw error;
  }

  try {
    const origin = await getRequestOrigin();
    if (!origin) return { error: 'Could not verify the transfer destination' };
    const result = await performTransfer(input);
    if (result.alreadyCompleted) return { data: { completed: true } };

    const eventName = escapeEmailHtml(result.eventName);
    const ticketName = escapeEmailHtml(result.ticketTypeName);
    const manageLink = transferUrl(
      origin,
      result.eventSlug,
      result.nextTransferToken,
    );
    const [oldDelivery, newDelivery] = await Promise.all([
      sendEmail({
        to: result.oldEmail,
        subject: `Your ${result.eventName} ticket was transferred`,
        html: `<p>Your ${eventName} ${ticketName} registration was transferred to another attendee.</p><p>Your previous QR credential is now void. If you did not authorize this transfer, contact the event organizer immediately.</p>`,
      }),
      sendEmail({
        to: result.newEmail,
        subject: `Your ${result.eventName} ticket is confirmed`,
        html: `<p>Hi ${escapeEmailHtml(result.newFirstName)},</p><p>Your ${eventName} ${ticketName} registration is confirmed.</p><p>Confirmation ID: <strong>${escapeEmailHtml(result.registrationId)}</strong><br>New QR credential: <strong>${escapeEmailHtml(result.newQrCode)}</strong></p><p><a href="${manageLink}">Manage or transfer this ticket</a></p><p>The management link expires ${escapeEmailHtml(result.nextTransferExpiresAt.toUTCString())} and never later than the organizer's transfer deadline.</p>`,
      }),
    ]);
    const emailWarning =
      oldDelivery.success && newDelivery.success
        ? undefined
        : 'The ticket was transferred, but one or more confirmation emails could not be delivered.';
    return { data: { completed: true, emailWarning } };
  } catch (error) {
    if (error instanceof TransferError) return { error: error.message };
    log.error('Ticket transfer failed:', error instanceof Error ? error.name : 'unknown');
    return { error: 'The ticket could not be transferred. Please try again.' };
  }
}
