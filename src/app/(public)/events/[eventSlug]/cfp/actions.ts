'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import { assertNotBot } from '@/lib/bot-protection';
import { requireAdmin } from '@/lib/auth';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { getEventCfpReviewerAccess } from '@/lib/cfp-reviewer-access';
import { CFP_RECUSAL_REASON_MAX, isActiveRecusal } from '@/lib/cfp-recusal';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { resolveAvatarUrl } from '@/lib/person-avatar';
import type { CfpStatus, CommStatus } from '@prisma/client';
import { notifySlackCfpSubmission } from '@/lib/integrations/slack-notifications';
import { notifyDiscordCfpSubmission } from '@/lib/integrations/discord-notifications';
import {
  cfpEventIdSchema,
  cfpRequestIdSchema,
  cfpSubmissionSchema,
  matchesCfpRequestId,
} from '@/lib/cfp-validation';
import { normalizeSafeText } from '@/lib/input-security';
import { recordRecordingPhotoRelease } from '@/lib/recording-release-consent';
import { tryAwardEligibleBadges } from '@/lib/badges';
import { tryAwardKarma } from '@/lib/karma';
import { escapeHtml } from '@/lib/safe-html';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { revalidatePath } from 'next/cache';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';

const log = createLogger("eventslug-cfp-actions");

const RETRYABLE_CONFIRMATION_STATUSES: CommStatus[] = ['PENDING', 'FAILED'];

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function toEmailHeaderText(value: string): string {
  return (
    value
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160) || 'Conference event'
  );
}

export async function submitCfpProposal(
  eventId: unknown,
  requestId: unknown,
  data: unknown
) {
  const rl = await assertPublicActionRateLimit('public:cfp', 'publicForm');
  if (!rl.ok) return { success: false, error: rl.error };

  // #960: additive bot classification, checked before any DB write (Phase 2
  // of #951 — CFP submission was one of the three lower-stakes flows
  // deferred out of Phase 1 there).
  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  try {
    const parsedEventId = cfpEventIdSchema.safeParse(eventId);
    const parsedRequestId = cfpRequestIdSchema.safeParse(requestId);
    const parsedData = cfpSubmissionSchema.safeParse(data);
    if (!parsedEventId.success || !parsedRequestId.success || !parsedData.success) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }

    const input = parsedData.data;
    if (
      !(await matchesCfpRequestId(
        parsedRequestId.data,
        parsedEventId.data,
        input
      ))
    ) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }

    // Recognize a committed replay before applying mutable CFP eligibility.
    // The request ID digest covers the full normalized payload, so a changed
    // proposal cannot reuse an existing submission identity.
    let submission = await prisma.cfpSubmission.findUnique({
      where: { id: parsedRequestId.data },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        talkFormat: true,
        talkLevel: true,
      },
    });
    // Track brand-new creates so karma is not re-awarded on request-id replay.
    let createdThisRequest = false;

    // Verify the event still exists for both new requests and replays.
    const event = await prisma.event.findUnique({
      where: { id: parsedEventId.data },
      select: {
        id: true,
        name: true,
        cfpOpen: true,
        cfpCloseDate: true,
        tracks: { select: { id: true, name: true } },
      },
    });

    if (!event) {
      return {
        success: false,
        error: 'Event not found',
      };
    }

    // Demo Mode: reject all mutations against demo-enabled events.
    // Uses the server-side DB flag, not any client-supplied parameter.
    await assertNotDemoEvent(event.id);

    if (submission && submission.eventId !== event.id) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }

    if (!submission) {
      if (!event.cfpOpen) {
        return {
          success: false,
          error: 'CFP is not currently open for this event',
        };
      }

      if (event.cfpCloseDate && new Date() > event.cfpCloseDate) {
        return {
          success: false,
          error: 'CFP submission deadline has passed',
        };
      }

      const preferredTrack = input.trackPreference
        ? event.tracks.find((track) => track.id === input.trackPreference)
        : null;
      if (input.trackPreference && !preferredTrack) {
        return { success: false, error: 'Choose a track from this event' };
      }

      const currentUser = await getCurrentUserOrTestIdentity().catch(() => null);

      // The payload-bound request ID is also the primary key, so concurrent
      // double-clicks resolve through the database's atomic uniqueness check.
      try {
        submission = await prisma.cfpSubmission.create({
          data: {
            id: parsedRequestId.data,
            eventId: event.id,
            clerkUserId: currentUser?.id || undefined,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            bio: input.bio,
            photoUrl: normalizeOptionalHttpUrl(
              resolveAvatarUrl(input.photoUrl, currentUser?.imageUrl),
              { label: 'Photo URL', kind: 'image' }
            ),
            organization: input.organization || null,
            jobTitle: input.jobTitle || null,
            linkedinUrl: input.linkedinUrl || null,
            xHandle: input.xHandle || null,
            youtubeUrl: input.youtubeUrl || null,
            websiteUrl: input.websiteUrl || null,
            talkTitle: input.talkTitle,
            talkAbstract: input.talkAbstract,
            talkFormat: input.talkFormat,
            talkLevel: input.talkLevel,
            trackPreference: preferredTrack?.name || null,
            slidesUrl: input.slidesUrl || null,
            videoUrl: input.videoUrl || null,
            speakerNotes: input.speakerNotes || null,
            travelNeeds: input.travelNeeds,
            travelDetails: input.travelDetails || null,
            avNeeds: input.avNeeds || null,
            shirtSize: input.shirtSize || null,
            status: 'SUBMITTED',
          },
        });
        createdThisRequest = true;

        // #795: evidence row for recording/photo release at CFP commit.
        try {
          await recordRecordingPhotoRelease(prisma, {
            eventId: event.id,
            attendeeEmail: input.email,
            clerkUserId: currentUser?.id ?? null,
            eventName: event.name,
            surface: 'cfp',
            granted: true,
            subjectId: submission.id,
          });
        } catch (error) {
          log.error('Failed to record CFP recording/photo release:', error);
        }
      } catch (error) {
        if (!hasPrismaCode(error, 'P2002')) throw error;

        submission = await prisma.cfpSubmission.findUnique({
          where: { id: parsedRequestId.data },
          select: {
            id: true,
            eventId: true,
            firstName: true,
            lastName: true,
            email: true,
            talkTitle: true,
            talkFormat: true,
            talkLevel: true,
          },
        });
        if (!submission || submission.eventId !== event.id) throw error;
      }
    }

    // Send confirmation email to speaker
    const headerEventName = toEmailHeaderText(event.name);
    const emailSubject = `CFP Submission Received - ${headerEventName}`;
    const emailValues = {
      firstName: escapeHtml(submission.firstName),
      eventName: escapeHtml(event.name),
      talkTitle: escapeHtml(submission.talkTitle),
      talkFormat: escapeHtml(submission.talkFormat),
      talkLevel: escapeHtml(submission.talkLevel),
    };
    const emailHtml = `
        <h2>Thank you for your submission!</h2>
        <p>Hi ${emailValues.firstName},</p>
        <p>We've received your talk proposal for ${emailValues.eventName}. Our review team will evaluate your submission and get back to you within 2-3 weeks.</p>
        <p><strong>Talk Title:</strong> ${emailValues.talkTitle}</p>
        <p><strong>Format:</strong> ${emailValues.talkFormat}</p>
        <p><strong>Experience Level:</strong> ${emailValues.talkLevel}</p>
        <p>We appreciate you taking the time to share your ideas with us!</p>
        <p>Best regards,<br/>The ${emailValues.eventName} Team</p>
      `;
    const confirmationCommId = `cfp-received-${submission.id}`;
    let confirmationStatus: CommStatus | null = null;

    try {
      const comm = await prisma.speakerComm.create({
        data: {
          id: confirmationCommId,
          eventId: event.id,
          cfpSubmissionId: submission.id,
          recipientEmail: submission.email,
          recipientName: `${submission.firstName} ${submission.lastName}`,
          commType: 'CFP_RECEIVED',
          subject: emailSubject,
          body: `Confirmation email pending for ${submission.email}`,
          status: 'PENDING',
        },
      });
      confirmationStatus = comm.status;
    } catch (error) {
      if (hasPrismaCode(error, 'P2002')) {
        try {
          const comm = await prisma.speakerComm.findUnique({
            where: { id: confirmationCommId },
            select: { eventId: true, cfpSubmissionId: true, status: true },
          });
          if (
            comm &&
            comm.eventId === event.id &&
            comm.cfpSubmissionId === submission.id
          ) {
            confirmationStatus = comm.status;
          } else {
            log.error('CFP confirmation delivery key collision');
          }
        } catch (lookupError) {
          log.error('Failed to inspect CFP confirmation delivery:', lookupError);
        }
      } else {
        log.error('Failed to create CFP confirmation delivery log:', error);
      }
    }

    if (
      confirmationStatus &&
      RETRYABLE_CONFIRMATION_STATUSES.includes(confirmationStatus)
    ) {
      let delivery: Awaited<ReturnType<typeof sendEmail>>;
      try {
        delivery = await sendEmail({
          to: submission.email,
          subject: emailSubject,
          html: emailHtml,
          idempotencyKey: `cfp-confirmation-${submission.id}`,
        });
      } catch (error) {
        log.error('Unexpected CFP confirmation delivery failure:', error);
        delivery = {
          success: false,
          error: 'Email delivery failed',
          code: 'ERR_EMAIL_002',
        };
      }

      try {
        await prisma.speakerComm.updateMany({
          where: delivery.success
            ? { id: confirmationCommId, status: { in: RETRYABLE_CONFIRMATION_STATUSES } }
            : { id: confirmationCommId, status: confirmationStatus },
          data: delivery.success
            ? {
                status: 'SENT',
                sentAt: new Date(),
                body: `Confirmation email sent to ${submission.email}`,
              }
            : {
                status: 'FAILED',
                sentAt: null,
                body: `Confirmation email delivery failed for ${submission.email}`,
              },
        });
      } catch (error) {
        log.error('Failed to update CFP confirmation delivery log:', error);
      }
    }

    try {
      await notifySlackCfpSubmission({
        eventId: event.id,
        eventName: event.name,
        submissionId: submission.id,
        talkTitle: submission.talkTitle,
        talkFormat: submission.talkFormat,
      });
    } catch (error) {
      log.error('Failed to send CFP Slack notification:', error);
    }

    try {
      await notifyDiscordCfpSubmission({
        eventId: event.id,
        eventName: event.name,
        submissionId: submission.id,
        talkTitle: submission.talkTitle,
        talkFormat: submission.talkFormat,
      });
    } catch (error) {
      log.error('Failed to send CFP Discord notification:', error);
    }

    // Best-effort karma for a brand-new CFP create (never blocks submit).
    if (createdThisRequest) {
      const awardUser = await getCurrentUserOrTestIdentity().catch(() => null);
      if (awardUser?.id) {
        await tryAwardKarma(awardUser.id, 'cfp_submit', {
          eventId: event.id,
          metadata: { submissionId: submission.id, source: 'cfp_submit' },
        });
        await tryAwardEligibleBadges(awardUser.id, {
          roles: awardUser.role ? [awardUser.role] : [],
        });
      }

      // #789: feed-visible CFP submission (only on true creates, not request-id replay).
      const speakerName =
        `${submission.firstName} ${submission.lastName}`.trim();
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.cfpSubmitted,
        summary: submission.talkTitle
          ? `CFP submitted: ${submission.talkTitle}`
          : 'CFP submitted',
        subject: { kind: 'cfp_submission', id: submission.id },
        fields: {
          email: submission.email,
          firstName: submission.firstName,
          lastName: submission.lastName,
          speakerName: speakerName || null,
          talkTitle: submission.talkTitle,
          talkFormat: submission.talkFormat,
          talkLevel: submission.talkLevel,
        },
        actorType: awardUser?.id ? 'HUMAN' : 'SYSTEM',
        actorId: awardUser?.id ?? null,
        idempotencyKey: `${ACTIVITY_EVENT_NAMES.cfpSubmitted}:${submission.id}`,
      });
    }

    return {
      success: true,
      data: {
        submissionId: submission.id,
        message: 'Your CFP submission has been received successfully',
      },
    };
  } catch (error) {
    // #1666: a Server Action cannot carry a custom HTTP status for a thrown
    // error — Next.js masks it to a generic 500, so the caller never sees the
    // real reason. Return the normal action-result shape instead, matching
    // schedule/actions.ts's existing pattern for this same guard.
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('Error submitting CFP proposal:', error);
    return {
      success: false,
      error: 'An error occurred while submitting your proposal. Please try again.',
    };
  }
}

const CFP_STATUS_VALUES: readonly CfpStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'ACCEPTED',
  'DECLINED',
  'WAITLISTED',
  'WITHDRAWN',
  'CONFIRMED',
  'NO_SHOW',
] as const;

function isCfpStatus(status: string): status is CfpStatus {
  return (CFP_STATUS_VALUES as readonly string[]).includes(status);
}

export async function updateCfpSubmissionStatus(
  submissionId: string,
  status: string
) {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: 'Unauthorized' };
    }

    if (!isCfpStatus(status)) {
      return { success: false, error: 'Invalid status' };
    }

    const submission = await prisma.cfpSubmission.update({
      where: { id: submissionId },
      data: {
        status,
        updatedAt: new Date(),
      },
      include: {
        event: {
          select: { name: true },
        },
      },
    });

    // #789: feed-visible CFP decision (accept / decline / waitlist / other).
    // Idempotent per (submission, status) so re-saves do not duplicate rows.
    if (
      status === 'ACCEPTED' ||
      status === 'DECLINED' ||
      status === 'WAITLISTED'
    ) {
      const speakerName =
        `${submission.firstName} ${submission.lastName}`.trim();
      await recordActivity({
        eventId: submission.eventId,
        name: ACTIVITY_EVENT_NAMES.cfpDecided,
        summary: submission.talkTitle
          ? `CFP ${status.toLowerCase()}: ${submission.talkTitle}`
          : `CFP ${status.toLowerCase()}`,
        subject: { kind: 'cfp_submission', id: submission.id },
        fields: {
          email: submission.email,
          speakerName: speakerName || null,
          talkTitle: submission.talkTitle,
          status,
        },
        actorType: 'HUMAN',
        actorId: adminId,
        idempotencyKey: `${ACTIVITY_EVENT_NAMES.cfpDecided}:${submission.id}:${status}`,
      });
    }

    // Send notification email based on status
    let emailSubject = '';
    let emailBody = '';

    if (status === 'ACCEPTED') {
      emailSubject = `Your Talk Was Accepted - ${submission.event.name}`;
      emailBody = `
        <h2>Congratulations!</h2>
        <p>We're thrilled to let you know that your talk "${submission.talkTitle}" has been accepted for ${submission.event.name}!</p>
        <p>We'll be reaching out soon with more details about the event and next steps.</p>
        <p>Best regards,<br/>The ${submission.event.name} Team</p>
      `;
    } else if (status === 'DECLINED') {
      emailSubject = `About Your Submission - ${submission.event.name}`;
      emailBody = `
        <h2>Thank You for Your Submission</h2>
        <p>Thank you for submitting your talk proposal "${submission.talkTitle}" to ${submission.event.name}. We received many excellent proposals and unfortunately couldn't accept every one.</p>
        <p>We hope you'll apply again in the future!</p>
        <p>Best regards,<br/>The ${submission.event.name} Team</p>
      `;
    } else if (status === 'WAITLISTED') {
      emailSubject = `Your Talk Submission - ${submission.event.name}`;
      emailBody = `
        <h2>Thank You</h2>
        <p>Your talk proposal "${submission.talkTitle}" has been added to our waitlist for ${submission.event.name}. We'll let you know if a spot becomes available.</p>
        <p>Best regards,<br/>The ${submission.event.name} Team</p>
      `;
    }

    if (emailSubject && emailBody) {
      await sendEmail({
        to: submission.email,
        subject: emailSubject,
        html: emailBody,
      });

      // Log communication
      await prisma.speakerComm.create({
        data: {
          eventId: submission.eventId,
          cfpSubmissionId: submission.id,
          recipientEmail: submission.email,
          recipientName: `${submission.firstName} ${submission.lastName}`,
          commType:
            status === 'ACCEPTED'
              ? 'CFP_ACCEPTED'
              : status === 'DECLINED'
                ? 'CFP_DECLINED'
                : 'CFP_WAITLISTED',
          subject: emailSubject,
          body: emailBody,
          status: 'SENT',
          sentAt: new Date(),
        },
      });
    }

    return { success: true, data: submission };
  } catch (error) {
    log.error('Error updating CFP submission status:', error);
    return { success: false, error: 'Failed to update submission status' };
  }
}

/**
 * Bulk status change for selected CFP submissions. Sequential so each
 * acceptance/decline still runs notification side-effects from
 * updateCfpSubmissionStatus without racing inventory-style side effects.
 */
export async function bulkUpdateCfpSubmissionStatus(
  submissionIds: string[],
  status: string
): Promise<{
  success: boolean;
  error?: string;
  updatedCount?: number;
  errors?: string[];
}> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: 'Unauthorized' };
    }

    if (!Array.isArray(submissionIds) || submissionIds.length === 0) {
      return { success: false, error: 'No submissions selected' };
    }

    if (!isCfpStatus(status)) {
      return { success: false, error: 'Invalid status' };
    }

    const uniqueIds = [...new Set(submissionIds.filter(Boolean))];
    let updatedCount = 0;
    const errors: string[] = [];

    for (const id of uniqueIds) {
      const result = await updateCfpSubmissionStatus(id, status);
      if (result.success) {
        updatedCount++;
      } else {
        errors.push(`${id}: ${result.error || 'Failed'}`);
      }
    }

    return {
      success: errors.length === 0,
      updatedCount,
      errors: errors.length ? errors : undefined,
      error:
        errors.length > 0
          ? `${updatedCount} updated, ${errors.length} failed — ${errors[0]}`
          : undefined,
    };
  } catch (error) {
    log.error('Error bulk updating CFP statuses:', error);
    return { success: false, error: 'Failed to update submission statuses' };
  }
}

function clampScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.round(value);
  if (n < 1 || n > 5) return null;
  return n;
}

/**
 * Submit or update the caller's own CfpScore for a submission.
 * Allowed for event-assigned reviewers and admins only. Never changes CfpStatus.
 * Blind review: each reviewer only writes their own row (@@unique submission+reviewer).
 */
export async function scoreCfpSubmission(
  submissionId: string,
  scores: {
    relevance: number;
    clarity: number;
    speakerCred: number;
    overall: number;
    notes?: string;
  }
) {
  try {
    if (!submissionId) {
      return { success: false, error: 'Submission not found' };
    }

    const relevance = clampScore(scores?.relevance);
    const clarity = clampScore(scores?.clarity);
    const speakerCred = clampScore(scores?.speakerCred);
    const overall = clampScore(scores?.overall);
    if (
      relevance === null ||
      clarity === null ||
      speakerCred === null ||
      overall === null
    ) {
      return { success: false, error: 'Scores must be integers from 1 to 5' };
    }

    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: submissionId },
      select: { id: true, eventId: true },
    });
    if (!submission) {
      return { success: false, error: 'Submission not found' };
    }

    // Event-scoped gate: assigned reviewer or admin. Does NOT grant status changes.
    const access = await getEventCfpReviewerAccess(submission.eventId);
    if (!access) {
      return { success: false, error: 'Unauthorized' };
    }

    const reviewerClerkId = access.clerkUserId;

    // COI recusal blocks score writes for this submission+reviewer.
    const recusal = await prisma.cfpReviewRecusal.findUnique({
      where: {
        submissionId_reviewerClerkId: {
          submissionId: submission.id,
          reviewerClerkId,
        },
      },
      select: { clearedAt: true },
    });
    if (isActiveRecusal(recusal)) {
      return {
        success: false,
        error:
          'You have recused yourself from this submission due to a conflict of interest',
      };
    }

    // Review notes: length + control-char sanitization (not AI-facing).
    let notes: string | null = null;
    if (typeof scores.notes === 'string' && scores.notes.trim()) {
      const cleaned = normalizeSafeText(scores.notes);
      if (cleaned.length > 4000) {
        return {
          success: false,
          error: 'Review notes must be 4,000 characters or fewer',
        };
      }
      notes = cleaned || null;
    }

    // Upsert own score only — never touch other reviewers' rows or CfpStatus.
    const score = await prisma.cfpScore.upsert({
      where: {
        submissionId_reviewerClerkId: {
          submissionId: submission.id,
          reviewerClerkId,
        },
      },
      create: {
        submissionId: submission.id,
        reviewerClerkId,
        relevance,
        clarity,
        speakerCred,
        overall,
        notes,
      },
      update: {
        relevance,
        clarity,
        speakerCred,
        overall,
        notes,
      },
    });

    return { success: true, data: score };
  } catch (error) {
    log.error('Error scoring CFP submission:', error);
    return { success: false, error: 'Failed to save score' };
  }
}

/**
 * Self-recuse from scoring a submission (conflict of interest).
 * Assigned reviewers and admins only. Clears any existing score for this
 * pair so aggregates never include a conflicted reviewer's marks.
 */
export async function recuseCfpSubmission(
  submissionId: string,
  reason?: string
) {
  try {
    if (!submissionId) {
      return { success: false, error: 'Submission not found' };
    }

    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: submissionId },
      select: {
        id: true,
        eventId: true,
        event: { select: { slug: true } },
      },
    });
    if (!submission) {
      return { success: false, error: 'Submission not found' };
    }

    const access = await getEventCfpReviewerAccess(submission.eventId);
    if (!access) {
      return { success: false, error: 'Unauthorized' };
    }

    let reasonClean: string | null = null;
    if (typeof reason === 'string' && reason.trim()) {
      const cleaned = normalizeSafeText(reason);
      if (cleaned.length > CFP_RECUSAL_REASON_MAX) {
        return {
          success: false,
          error: `Reason must be ${CFP_RECUSAL_REASON_MAX} characters or fewer`,
        };
      }
      reasonClean = cleaned || null;
    }

    const reviewerClerkId = access.clerkUserId;

    // Upsert active recusal (re-recuse after organizer clear is allowed).
    const recusal = await prisma.cfpReviewRecusal.upsert({
      where: {
        submissionId_reviewerClerkId: {
          submissionId: submission.id,
          reviewerClerkId,
        },
      },
      create: {
        submissionId: submission.id,
        reviewerClerkId,
        reason: reasonClean,
      },
      update: {
        reason: reasonClean,
        recusedAt: new Date(),
        clearedAt: null,
        clearedByClerkId: null,
        clearNote: null,
      },
    });

    // Drop any score from this conflicted reviewer so aggregates stay clean.
    await prisma.cfpScore.deleteMany({
      where: {
        submissionId: submission.id,
        reviewerClerkId,
      },
    });

    const slug = submission.event.slug;
    revalidatePath('/reviewer');
    revalidatePath(`/organizer/events/${slug}/cfp`);
    revalidatePath(`/organizer/events/${slug}/cfp/review`);

    return { success: true, data: recusal };
  } catch (error) {
    log.error('Error recusing from CFP submission:', error);
    return { success: false, error: 'Failed to record recusal' };
  }
}

/**
 * Organizer-only: clear (un-recuse) a reviewer's COI flag so they can score
 * again. Records who cleared and an optional audit note.
 */
export async function clearCfpRecusal(
  submissionId: string,
  reviewerClerkId: string,
  clearNote?: string
) {
  try {
    if (!submissionId || !reviewerClerkId) {
      return { success: false, error: 'Submission or reviewer not found' };
    }

    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: 'Unauthorized' };
    }

    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: submissionId },
      select: {
        id: true,
        eventId: true,
        event: { select: { slug: true } },
      },
    });
    if (!submission) {
      return { success: false, error: 'Submission not found' };
    }

    await assertNotDemoEvent(submission.eventId);

    let noteClean: string | null = null;
    if (typeof clearNote === 'string' && clearNote.trim()) {
      const cleaned = normalizeSafeText(clearNote);
      if (cleaned.length > CFP_RECUSAL_REASON_MAX) {
        return {
          success: false,
          error: `Note must be ${CFP_RECUSAL_REASON_MAX} characters or fewer`,
        };
      }
      noteClean = cleaned || null;
    }

    const existing = await prisma.cfpReviewRecusal.findUnique({
      where: {
        submissionId_reviewerClerkId: {
          submissionId: submission.id,
          reviewerClerkId,
        },
      },
    });
    if (!existing || !isActiveRecusal(existing)) {
      return { success: false, error: 'No active recusal to clear' };
    }

    const updated = await prisma.cfpReviewRecusal.update({
      where: { id: existing.id },
      data: {
        clearedAt: new Date(),
        clearedByClerkId: adminId,
        clearNote: noteClean,
      },
    });

    const slug = submission.event.slug;
    revalidatePath(`/organizer/events/${slug}/cfp`);
    revalidatePath('/reviewer');

    return { success: true, data: updated };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('Error clearing CFP recusal:', error);
    return { success: false, error: 'Failed to clear recusal' };
  }
}

export async function withdrawCfpSubmission(submissionId: string) {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: 'Unauthorized' };
    }

    const submission = await prisma.cfpSubmission.update({
      where: { id: submissionId },
      data: {
        status: 'WITHDRAWN',
        updatedAt: new Date(),
      },
      include: {
        event: {
          select: { name: true },
        },
      },
    });

    // Send withdrawal confirmation
    await sendEmail({
      to: submission.email,
      subject: `Submission Withdrawn - ${submission.event.name}`,
      html: `
        <h2>Submission Withdrawn</h2>
        <p>Your talk proposal "${submission.talkTitle}" has been withdrawn from ${submission.event.name}.</p>
        <p>If you'd like to resubmit, please contact us at the event email.</p>
        <p>Best regards,<br/>The ${submission.event.name} Team</p>
      `,
    });

    return { success: true };
  } catch (error) {
    log.error('Error withdrawing CFP submission:', error);
    return { success: false, error: 'Failed to withdraw submission' };
  }
}
