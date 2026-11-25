'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { assertNotBot } from '@/lib/bot-protection';
import { getCurrentUser, requireAdmin, requireAuth } from '@/lib/auth';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { getEventCfpReviewerAccess } from '@/lib/cfp-reviewer-access';
import { CFP_RECUSAL_REASON_MAX, isActiveRecusal } from '@/lib/cfp-recusal';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { resolveAvatarUrl } from '@/lib/person-avatar';
import type { CfpStatus } from '@prisma/client';
import { notifySlackCfpSubmission } from '@/lib/integrations/slack-notifications';
import { notifyDiscordCfpSubmission } from '@/lib/integrations/discord-notifications';
import {
  cfpEventIdSchema,
  cfpRequestIdSchema,
  cfpLegacyReplaySchema,
  cfpSubmissionSchema,
  matchesCfpRequestId,
} from '@/lib/cfp-validation';
import { normalizeSafeText } from '@/lib/input-security';
import { recordRecordingPhotoRelease } from '@/lib/recording-release-consent';
import { subscribeCfpSubmitterToEsp } from '@/lib/esp/cfp-submission-subscribe';
import { tryAwardEligibleBadges } from '@/lib/badges';
import { tryAwardKarma } from '@/lib/karma';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { notifyCfpReceived, notifyCfpStatusChange } from '@/lib/cfp-comms';
import { cfpIneligibleMessage, resolveCfpEligibility } from '@/lib/cfp-eligibility';
import { parseCfpCommunicationSettingsInput } from '@/lib/cfp-templates';
import { sendEmail } from '@/lib/resend';
import { findIdsByEmail } from '@/lib/people/email-match';
import { callerHasVerifiedEmail } from '@/lib/people/normalize';
import { actorVerifiedEmails } from '@/lib/identity/verified-emails';
import type { VerifiedEmailSource } from '@/lib/identity/verified-emails';

const log = createLogger("eventslug-cfp-actions");

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * #2001: people legitimately send several talks, so a repeat email is
 * accepted — this only builds a non-blocking notice. Shown only to a caller
 * signed in with that email verified, so nobody learns another person's
 * proposal count. Null on zero, not the owner, or failure.
 */
async function priorCfpSubmissionNotice(
  eventId: string,
  email: string,
  submissionId: string,
  actor: VerifiedEmailSource | null
): Promise<string | null> {
  if (!callerHasVerifiedEmail(actor, email)) return null;
  try {
    const matchIds = await findIdsByEmail('CfpSubmission', eventId, [email]);
    const prior = matchIds.filter((id) => id !== submissionId).length;
    if (prior < 1) return null;
    return `You've already sent us ${prior} ${prior === 1 ? 'proposal' : 'proposals'} for this event with this email.`;
  } catch (error) {
    log.error('CFP prior-submission count failed (submission still accepted):', error instanceof Error ? error.name : 'unknown');
    return null;
  }
}

// server-action-guard: public — public page /events/[eventSlug]/cfp creates the caller's own proposal after assertPublicActionRateLimit('public:cfp') and assertNotBot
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
    if (!parsedEventId.success || !parsedRequestId.success) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }

    // A payload missing the now-required profile fields is acceptable only as
    // a replay of a submission that already exists under this exact request ID.
    let parsedInput = parsedData.success ? parsedData.data : null;
    let legacyReplayOnly = false;
    if (!parsedInput) {
      const legacy = cfpLegacyReplaySchema.safeParse(data);
      if (!legacy.success) {
        return { success: false, error: 'Check the highlighted proposal fields and try again' };
      }
      parsedInput = legacy.data;
      legacyReplayOnly = true;
    }

    const input = parsedInput;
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
    if (legacyReplayOnly && !submission) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }
    // Track brand-new creates so karma is not re-awarded on request-id replay.
    let createdThisRequest = false;

    // Verify the event still exists for both new requests and replays.
    const event = await prisma.event.findUnique({
      where: { id: parsedEventId.data },
      select: {
        id: true,
        name: true,
        slug: true,
        cfpOpen: true,
        cfpCloseDate: true,
        status: true,
        endDate: true,
        timezone: true,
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
      const eligibility = resolveCfpEligibility({
        cfpOpen: event.cfpOpen,
        cfpCloseDate: event.cfpCloseDate,
        status: event.status,
        endDate: event.endDate,
        now: new Date(),
      });
      if (!eligibility.eligible) {
        return {
          success: false,
          error: cfpIneligibleMessage(eligibility.reason),
        };
      }

      const preferredTrack = input.trackPreference
        ? event.tracks.find((track) => track.id === input.trackPreference)
        : null;
      if (input.trackPreference && !preferredTrack) {
        return { success: false, error: 'Choose a track from this event' };
      }

      const currentUser = await getCurrentUserOrTestIdentity().catch(() => null);
      // New proposals require an account: the speaker profile is tied to a
      // signed-in identity (replays of an already-created submission skip this).
      if (!currentUser) {
        return {
          success: false,
          error: 'Sign in or create an account to submit a proposal',
        };
      }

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

        // #2309: schedule the Beehiiv push after the response so two provider
        // round trips cannot hold the speaker's submit. Only `after()`
        // registration is caught here; the helper never throws. This line
        // runs only after create succeeded, so a replay never schedules it.
        try {
          // Captured before the callback: `submission` is a let, so TS will
          // not narrow it inside a closure that runs after this function.
          // The helper refuses an address this account has not verified.
          const submissionId = submission.id;
          const verifiedAccountEmails = actorVerifiedEmails(currentUser);
          after(() =>
            subscribeCfpSubmitterToEsp({ submissionId, verifiedAccountEmails }),
          );
        } catch (error) {
          log.error('Failed to schedule CFP submitter ESP subscribe:', error, {
            eventSlug: event.slug,
            submissionId: submission.id,
          });
        }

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

    // #739: event-scoped organizer copy with a deterministic delivery claim.
    // Email/provider failure never rolls back or disguises the committed CFP.
    await notifyCfpReceived({
      submissionId: submission.id,
      eventId: event.id,
      eventSlug: event.slug,
      email: submission.email,
      firstName: submission.firstName,
      lastName: submission.lastName,
      talkTitle: submission.talkTitle,
      talkFormat: submission.talkFormat,
      talkLevel: submission.talkLevel,
      eventName: event.name,
    });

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

    const notice = await priorCfpSubmissionNotice(
      event.id,
      submission.email,
      submission.id,
      // A replayed request never reads identity; no notice on replays.
      createdThisRequest ? await getCurrentUserOrTestIdentity().catch(() => null) : null
    );

    if (notice) {
      return {
        success: true,
        data: {
          submissionId: submission.id,
          message: 'Your CFP submission has been received successfully',
          notice,
        },
      };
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

const CFP_ORGANIZER_NOTE_MAX = 4_000;

/** Append an author-attributed organizer note at the submission's current stage. */
export async function addCfpSubmissionNote(
  submissionId: string,
  body: string
) {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) return { success: false, error: 'Unauthorized' };

    const cleanSubmissionId = submissionId?.trim();
    const cleanBody = body?.trim();
    if (!cleanSubmissionId) {
      return { success: false, error: 'Submission not found' };
    }
    if (!cleanBody) return { success: false, error: 'Note is required' };
    if (cleanBody.length > CFP_ORGANIZER_NOTE_MAX) {
      return {
        success: false,
        error: `Note must be ${CFP_ORGANIZER_NOTE_MAX.toLocaleString()} characters or fewer`,
      };
    }

    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: cleanSubmissionId },
      select: {
        id: true,
        eventId: true,
        status: true,
        event: { select: { slug: true } },
      },
    });
    if (!submission) return { success: false, error: 'Submission not found' };

    await assertNotDemoEvent(submission.eventId);
    const actor = await getCurrentUser().catch(() => null);
    const actorName = [actor?.firstName, actor?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const note = await prisma.cfpSubmissionNote.create({
      data: {
        submissionId: submission.id,
        authorClerkId: adminId,
        authorName: actorName || actor?.email || 'Organizer',
        stage: submission.status,
        body: cleanBody,
      },
      select: {
        id: true,
        authorClerkId: true,
        authorName: true,
        stage: true,
        body: true,
        createdAt: true,
      },
    });

    revalidatePath(`/organizer/events/${submission.event.slug}/cfp`);
    return {
      success: true,
      data: { ...note, createdAt: note.createdAt.toISOString() },
    };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('Error adding CFP organizer note:', error);
    return { success: false, error: 'Failed to add organizer note' };
  }
}

/** Save validated CFP communication copy for exactly one event. */
export async function saveCfpCommunicationSettings(
  eventId: string,
  input: unknown
) {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) return { success: false, error: 'Unauthorized' };

    const cleanEventId = eventId?.trim();
    if (!cleanEventId) return { success: false, error: 'Event not found' };
    const parsed = parseCfpCommunicationSettingsInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const event = await prisma.event.findUnique({
      where: { id: cleanEventId },
      select: { id: true, slug: true },
    });
    if (!event) return { success: false, error: 'Event not found' };

    await assertNotDemoEvent(event.id);
    const settings = await prisma.cfpCommunicationSettings.upsert({
      where: { eventId: event.id },
      create: {
        eventId: event.id,
        ...parsed.value,
        updatedByClerkId: adminId,
      },
      update: {
        ...parsed.value,
        updatedByClerkId: adminId,
      },
      select: {
        receivedSubject: true,
        receivedBody: true,
        acceptedSubject: true,
        acceptedBody: true,
        declinedSubject: true,
        declinedBody: true,
        reviewWindowText: true,
        decisionDateText: true,
        acceptedNextStepsText: true,
      },
    });

    revalidatePath(`/organizer/events/${event.slug}/cfp`);
    return { success: true, data: settings };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('Error saving CFP communication settings:', error);
    return { success: false, error: 'Failed to save communication settings' };
  }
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

    const existing = await prisma.cfpSubmission.findUnique({
      where: { id: submissionId },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        talkFormat: true,
        talkLevel: true,
        status: true,
        event: {
          select: { name: true, slug: true },
        },
      },
    });
    if (!existing) return { success: false, error: 'Submission not found' };

    await assertNotDemoEvent(existing.eventId);
    const submission = await prisma.cfpSubmission.update({
      where: { id: existing.id },
      data: { status, updatedAt: new Date() },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        talkFormat: true,
        talkLevel: true,
        status: true,
        updatedAt: true,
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
      try {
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
      } catch (error) {
        log.error('Failed to record committed CFP decision activity:', error);
      }
    }

    const email = await notifyCfpStatusChange(
      {
        submissionId: submission.id,
        eventId: submission.eventId,
        eventSlug: existing.event.slug,
        email: submission.email,
        firstName: submission.firstName,
        lastName: submission.lastName,
        talkTitle: submission.talkTitle,
        talkFormat: submission.talkFormat,
        talkLevel: submission.talkLevel,
        eventName: existing.event.name,
      },
      status,
      { triggeredBy: adminId }
    );

    revalidatePath(`/organizer/events/${existing.event.slug}/cfp`);
    return {
      success: true,
      data: submission,
      emailSent: email.emailed,
      emailApplicable: Boolean(email.commType),
      emailError: email.error,
      emailAlreadySent: email.alreadySent,
    };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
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
  emailFailedCount?: number;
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
    let emailFailedCount = 0;
    const errors: string[] = [];

    for (const id of uniqueIds) {
      const result = await updateCfpSubmissionStatus(id, status);
      if (result.success) {
        updatedCount++;
        if (result.emailError) emailFailedCount++;
      } else {
        errors.push(`${id}: ${result.error || 'Failed'}`);
      }
    }

    return {
      success: errors.length === 0,
      updatedCount,
      emailFailedCount,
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
  },
  eventId: string
) {
  try {
    if (!submissionId || typeof eventId !== 'string' || !eventId.trim()) {
      return { success: false, error: 'Unauthorized' };
    }
    const scopedEventId = eventId.trim();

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

    // requireAuth is the recognized gate. A magic-link reviewer has no Clerk
    // subject, so a redirect is caught and getEventCfpReviewerAccess decides.
    // That access check runs before any submission read.
    await requireAuth('/reviewer').catch(() => null);
    const access = await getEventCfpReviewerAccess(scopedEventId);
    if (!access) {
      return { success: false, error: 'Unauthorized' };
    }

    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: submissionId },
      select: { id: true, eventId: true },
    });
    if (!submission || submission.eventId !== scopedEventId) {
      return { success: false, error: 'Submission not found' };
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
  reason: string | undefined,
  eventId: string
) {
  try {
    if (!submissionId || typeof eventId !== 'string' || !eventId.trim()) {
      return { success: false, error: 'Unauthorized' };
    }
    const scopedEventId = eventId.trim();

    await requireAuth('/reviewer').catch(() => null);
    const access = await getEventCfpReviewerAccess(scopedEventId);
    if (!access) {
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
    if (!submission || submission.eventId !== scopedEventId) {
      return { success: false, error: 'Submission not found' };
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
