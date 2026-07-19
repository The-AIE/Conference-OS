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
import type { TalkFormat, TalkLevel, CfpStatus } from '@prisma/client';
import { notifySlackCfpSubmission } from '@/lib/integrations/slack-notifications';

export interface CfpSubmissionData {
  firstName: string;
  lastName: string;
  email: string;
  bio: string;
  photoUrl?: string;
  organization?: string;
  jobTitle?: string;
  linkedinUrl?: string;
  xHandle?: string;
  youtubeUrl?: string;
  websiteUrl?: string;
  talkTitle: string;
  talkAbstract: string;
  talkFormat: 'KEYNOTE' | 'SESSION' | 'LIGHTNING' | 'WORKSHOP' | 'PANEL';
  talkLevel: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'ALL_LEVELS';
  trackPreference?: string;
  slidesUrl?: string;
  videoUrl?: string;
  speakerNotes?: string;
  travelNeeds: boolean;
  travelDetails?: string;
  avNeeds?: string;
  shirtSize?: string;
}

export async function submitCfpProposal(
  eventId: string,
  data: CfpSubmissionData
) {
  try {
    const currentUser = await getCurrentUser().catch(() => null);

    // Verify event exists and CFP is open
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        cfpOpen: true,
        cfpCloseDate: true,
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

    // Create CFP submission
    const submission = await prisma.cfpSubmission.create({
      data: {
        eventId,
        clerkUserId: currentUser?.id || undefined,
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        bio: data.bio,
        photoUrl: resolveAvatarUrl(data.photoUrl, currentUser?.imageUrl),
        organization: data.organization || null,
        jobTitle: data.jobTitle || null,
        linkedinUrl: data.linkedinUrl || null,
        xHandle: data.xHandle || null,
        youtubeUrl: data.youtubeUrl || null,
        websiteUrl: data.websiteUrl || null,
        talkTitle: data.talkTitle,
        talkAbstract: data.talkAbstract,
        talkFormat: data.talkFormat as TalkFormat,
        talkLevel: data.talkLevel as TalkLevel,
        trackPreference: data.trackPreference || null,
        slidesUrl: data.slidesUrl || null,
        videoUrl: data.videoUrl || null,
        speakerNotes: data.speakerNotes || null,
        travelNeeds: data.travelNeeds,
        travelDetails: data.travelDetails || null,
        avNeeds: data.avNeeds || null,
        shirtSize: data.shirtSize || null,
        status: 'SUBMITTED',
      },
    });

    // Send confirmation email to speaker
    await sendEmail({
      to: data.email,
      subject: `CFP Submission Received - ${event.name}`,
      html: `
        <h2>Thank you for your submission!</h2>
        <p>Hi ${data.firstName},</p>
        <p>We've received your talk proposal for ${event.name}. Our review team will evaluate your submission and get back to you within 2-3 weeks.</p>
        <p><strong>Talk Title:</strong> ${data.talkTitle}</p>
        <p><strong>Format:</strong> ${data.talkFormat}</p>
        <p><strong>Experience Level:</strong> ${data.talkLevel}</p>
        <p>We appreciate you taking the time to share your ideas with us!</p>
        <p>Best regards,<br/>The ${event.name} Team</p>
      `,
    });

    // Create speaker comms log entry
    await prisma.speakerComm.create({
      data: {
        eventId,
        cfpSubmissionId: submission.id,
        recipientEmail: data.email,
        recipientName: `${data.firstName} ${data.lastName}`,
        commType: 'CFP_RECEIVED',
        subject: `CFP Submission Received - ${event.name}`,
        body: `Confirmation email sent to ${data.email}`,
        status: 'SENT',
        sentAt: new Date(),
      },
    });

    await notifySlackCfpSubmission({
      eventId,
      eventName: event.name,
      submissionId: submission.id,
      talkTitle: submission.talkTitle,
      talkFormat: submission.talkFormat,
    });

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
