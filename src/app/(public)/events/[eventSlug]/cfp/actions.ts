'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import { getCurrentUser, requireAdmin, requireRole } from '@/lib/auth';
import { resolveAvatarUrl } from '@/lib/person-avatar';
import type { CfpStatus } from '@prisma/client';
import { notifySlackCfpSubmission } from '@/lib/integrations/slack-notifications';
import {
  cfpEventIdSchema,
  cfpRequestIdSchema,
  cfpSubmissionSchema,
} from '@/lib/cfp-validation';
import { escapeHtml } from '@/lib/safe-html';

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
  try {
    const parsedEventId = cfpEventIdSchema.safeParse(eventId);
    const parsedRequestId = cfpRequestIdSchema.safeParse(requestId);
    const parsedData = cfpSubmissionSchema.safeParse(data);
    if (!parsedEventId.success || !parsedRequestId.success || !parsedData.success) {
      return { success: false, error: 'Check the highlighted proposal fields and try again' };
    }

    const input = parsedData.data;

    // Verify event exists and CFP is open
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

    const currentUser = await getCurrentUser().catch(() => null);

    // The browser keeps this UUID stable across double-clicks and retries. Using
    // it as the primary key makes proposal creation atomic without a new schema
    // field or a check-then-create race.
    let submission;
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
          photoUrl: resolveAvatarUrl(input.photoUrl, currentUser?.imageUrl),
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
    } catch (error) {
      if (!hasPrismaCode(error, 'P2002')) throw error;

      const existing = await prisma.cfpSubmission.findUnique({
        where: { id: parsedRequestId.data },
        select: {
          id: true,
          eventId: true,
          email: true,
          talkTitle: true,
          talkAbstract: true,
          talkFormat: true,
          talkLevel: true,
        },
      });
      if (
        !existing ||
        existing.eventId !== event.id ||
        existing.email !== input.email ||
        existing.talkTitle !== input.talkTitle ||
        existing.talkAbstract !== input.talkAbstract ||
        existing.talkFormat !== input.talkFormat ||
        existing.talkLevel !== input.talkLevel
      ) {
        throw error;
      }
      submission = existing;
    }

    // Send confirmation email to speaker
    const headerEventName = toEmailHeaderText(event.name);
    const emailSubject = `CFP Submission Received - ${headerEventName}`;
    const emailValues = {
      firstName: escapeHtml(input.firstName),
      eventName: escapeHtml(event.name),
      talkTitle: escapeHtml(input.talkTitle),
      talkFormat: escapeHtml(input.talkFormat),
      talkLevel: escapeHtml(input.talkLevel),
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
    let confirmationStatus: string | null = null;

    try {
      const comm = await prisma.speakerComm.create({
        data: {
          id: confirmationCommId,
          eventId: event.id,
          cfpSubmissionId: submission.id,
          recipientEmail: input.email,
          recipientName: `${input.firstName} ${input.lastName}`,
          commType: 'CFP_RECEIVED',
          subject: emailSubject,
          body: `Confirmation email pending for ${input.email}`,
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
            confirmationStatus = 'SENT';
            console.error('CFP confirmation delivery key collision');
          }
        } catch (lookupError) {
          console.error('Failed to inspect CFP confirmation delivery:', lookupError);
        }
      } else {
        console.error('Failed to create CFP confirmation delivery log:', error);
      }
    }

    if (confirmationStatus !== 'SENT') {
      let delivery: Awaited<ReturnType<typeof sendEmail>>;
      try {
        delivery = await sendEmail({
          to: input.email,
          subject: emailSubject,
          html: emailHtml,
          idempotencyKey: `cfp-confirmation-${submission.id}`,
        });
      } catch (error) {
        console.error('Unexpected CFP confirmation delivery failure:', error);
        delivery = { success: false, error: 'Email provider request failed' };
      }

      try {
        await prisma.speakerComm.updateMany({
          where: { id: confirmationCommId, status: { not: 'SENT' } },
          data: delivery.success
            ? {
                status: 'SENT',
                sentAt: new Date(),
                body: `Confirmation email sent to ${input.email}`,
              }
            : {
                status: 'FAILED',
                sentAt: null,
                body: `Confirmation email delivery failed for ${input.email}`,
              },
        });
      } catch (error) {
        console.error('Failed to update CFP confirmation delivery log:', error);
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
      console.error('Failed to send CFP Slack notification:', error);
    }

    return {
      success: true,
      data: {
        submissionId: submission.id,
        message: 'Your CFP submission has been received successfully',
      },
    };
  } catch (error) {
    console.error('Error submitting CFP proposal:', error);
    return {
      success: false,
      error: 'An error occurred while submitting your proposal. Please try again.',
    };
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

    const submission = await prisma.cfpSubmission.update({
      where: { id: submissionId },
      data: {
        status: status as CfpStatus,
        updatedAt: new Date(),
      },
      include: {
        event: {
          select: { name: true },
        },
      },
    });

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
    console.error('Error updating CFP submission status:', error);
    return { success: false, error: 'Failed to update submission status' };
  }
}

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
    // Reviewer-appropriate check: requireRole('reviewer') also permits
    // admins (see requireRole in src/lib/auth.ts), matching the pattern
    // used by src/app/(public)/reviewer/page.tsx.
    const userId = await requireRole('reviewer').catch(() => null);

    if (!userId) {
      return { success: false, error: 'Unauthorized' };
    }

    // Check if reviewer already scored this submission
    const existingScore = await prisma.cfpScore.findUnique({
      where: {
        submissionId_reviewerClerkId: {
          submissionId,
          reviewerClerkId: userId,
        },
      },
    });

    let score;
    if (existingScore) {
      // Update existing score
      score = await prisma.cfpScore.update({
        where: { id: existingScore.id },
        data: {
          relevance: scores.relevance,
          clarity: scores.clarity,
          speakerCred: scores.speakerCred,
          overall: scores.overall,
          notes: scores.notes || null,
        },
      });
    } else {
      // Create new score
      score = await prisma.cfpScore.create({
        data: {
          submissionId,
          reviewerClerkId: userId,
          relevance: scores.relevance,
          clarity: scores.clarity,
          speakerCred: scores.speakerCred,
          overall: scores.overall,
          notes: scores.notes || null,
        },
      });
    }

    return { success: true, data: score };
  } catch (error) {
    console.error('Error scoring CFP submission:', error);
    return { success: false, error: 'Failed to save score' };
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
    console.error('Error withdrawing CFP submission:', error);
    return { success: false, error: 'Failed to withdraw submission' };
  }
}
