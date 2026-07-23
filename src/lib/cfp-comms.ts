/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "./db";
import { sendEmail } from "./resend";
import type { SpeakerCommType } from "@prisma/client";

/**
 * Single source of truth for the speaker-facing email sent when a CFP
 * submission changes status. Used by the MCP `set_cfp_status` tool (and
 * available for organizer web actions). Only ACCEPTED / DECLINED / WAITLISTED
 * produce an email; every other status transition is silent.
 */

export interface CfpNotificationTarget {
  submissionId: string;
  eventId: string;
  email: string;
  firstName: string;
  lastName: string;
  talkTitle: string;
  eventName: string;
}

type EmailTemplate = { subject: string; html: string; commType: SpeakerCommType };

function templateFor(t: CfpNotificationTarget, status: string): EmailTemplate | null {
  if (status === "ACCEPTED") {
    return {
      subject: `Your Talk Was Accepted - ${t.eventName}`,
      commType: "CFP_ACCEPTED",
      html: `
        <h2>Congratulations!</h2>
        <p>We're thrilled to let you know that your talk "${t.talkTitle}" has been accepted for ${t.eventName}!</p>
        <p>We'll be reaching out soon with more details about the event and next steps.</p>
        <p>Best regards,<br/>The ${t.eventName} Team</p>
      `,
    };
  }
  if (status === "DECLINED") {
    return {
      subject: `About Your Submission - ${t.eventName}`,
      commType: "CFP_DECLINED",
      html: `
        <h2>Thank You for Your Submission</h2>
        <p>Thank you for submitting your talk proposal "${t.talkTitle}" to ${t.eventName}. We received many excellent proposals and unfortunately couldn't accept every one.</p>
        <p>We hope you'll apply again in the future!</p>
        <p>Best regards,<br/>The ${t.eventName} Team</p>
      `,
    };
  }
  if (status === "WAITLISTED") {
    return {
      subject: `Your Talk Submission - ${t.eventName}`,
      commType: "CFP_WAITLISTED",
      html: `
        <h2>Thank You</h2>
        <p>Your talk proposal "${t.talkTitle}" has been added to our waitlist for ${t.eventName}. We'll let you know if a spot becomes available.</p>
        <p>Best regards,<br/>The ${t.eventName} Team</p>
      `,
    };
  }
  return null;
}

/**
 * Send the status email (if the status warrants one) and record a SpeakerComm
 * row. Returns whether an email was applicable/sent. Never throws — a failed
 * send is logged to SpeakerComm with status FAILED so the trail is complete.
 */
export async function notifyCfpStatusChange(
  target: CfpNotificationTarget,
  status: string,
  opts?: { triggeredBy?: string }
): Promise<{ emailed: boolean; commType?: SpeakerCommType }> {
  const tmpl = templateFor(target, status);
  if (!tmpl) return { emailed: false };

  const res = await sendEmail({ to: target.email, subject: tmpl.subject, html: tmpl.html });

  await prisma.speakerComm.create({
    data: {
      eventId: target.eventId,
      cfpSubmissionId: target.submissionId,
      recipientEmail: target.email,
      recipientName: `${target.firstName} ${target.lastName}`,
      commType: tmpl.commType,
      subject: tmpl.subject,
      body: tmpl.html,
      status: res.success ? "SENT" : "FAILED",
      sentAt: res.success ? new Date() : null,
      triggeredBy: opts?.triggeredBy ?? null,
    },
  });

  return { emailed: res.success, commType: tmpl.commType };
}
