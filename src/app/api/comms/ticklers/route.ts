import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/resend";
import crypto from "crypto";

function verifySecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const prefix = "Bearer ";
  const token = provided.startsWith(prefix) ? provided.slice(prefix.length) : provided;
  if (token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

// Vercel Cron endpoint for speaker deadline tickler reminders
// Runs daily at 9 AM — sends up to 3 reminders per deadline:
//   1st reminder: 7 days before due
//   2nd reminder: 3 days before due
//   3rd reminder: 1 day before due
// Protected by CRON_SECRET

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!verifySecret(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  try {
    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    // Find all deadlines that are:
    // - Not completed
    // - Due within 7 days
    // - Have fewer than 3 reminders sent
    const deadlines = await prisma.speakerDeadline.findMany({
      where: {
        completed: false,
        dueDate: { lte: sevenDaysFromNow },
        remindersSent: { lt: 3 },
      },
      include: {
        event: true,
        cfpSubmission: true,
      },
    });

    let sent = 0;
    let skipped = 0;

    for (const deadline of deadlines) {
      const daysUntilDue = Math.ceil(
        (deadline.dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
      );

      // Determine if we should send a reminder based on spacing rules
      let shouldSend = false;
      if (deadline.remindersSent === 0 && daysUntilDue <= 7) {
        shouldSend = true;
      } else if (deadline.remindersSent === 1 && daysUntilDue <= 3) {
        shouldSend = true;
      } else if (deadline.remindersSent === 2 && daysUntilDue <= 1) {
        shouldSend = true;
      }

      if (!shouldSend) {
        skipped++;
        continue;
      }

      // Determine recipient email and name
      const recipientEmail = deadline.cfpSubmission?.email;
      const recipientName = deadline.cfpSubmission
        ? `${deadline.cfpSubmission.firstName} ${deadline.cfpSubmission.lastName}`
        : "Speaker";

      if (!recipientEmail) {
        skipped++;
        continue;
      }

      // Build urgency label
      let urgency = "Reminder";
      if (daysUntilDue <= 1) {
        urgency = "URGENT - Due Tomorrow";
      } else if (daysUntilDue <= 3) {
        urgency = `Due in ${daysUntilDue} days`;
      } else {
        urgency = `Due in ${daysUntilDue} days`;
      }

      const deadlineTypeLabels: Record<string, string> = {
        SLIDE_SUBMISSION: "Slide Submission",
        BIO_PHOTO: "Bio & Photo",
        TRAVEL_DETAILS: "Travel Details",
        AV_REQUIREMENTS: "A/V Requirements",
        TALK_CONFIRMATION: "Talk Confirmation",
        CUSTOM: deadline.description || "Deadline",
      };

      const deadlineLabel = deadlineTypeLabels[deadline.deadlineType] || deadline.deadlineType;

      const subject = `[${urgency}] ${deadlineLabel} - ${deadline.event.name}`;
      const html = `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
          <h2>Hi ${recipientName},</h2>
          <p>This is a reminder about an upcoming deadline for <strong>${deadline.event.name}</strong>.</p>
          <div style="background: #f8f9fa; border-left: 4px solid ${daysUntilDue <= 1 ? '#dc2626' : daysUntilDue <= 3 ? '#f59e0b' : '#3b82f6'}; padding: 16px; margin: 16px 0; border-radius: 4px;">
            <p style="margin: 0 0 8px; font-weight: bold; font-size: 16px;">${deadlineLabel}</p>
            <p style="margin: 0 0 4px; color: #666;">Due: ${deadline.dueDate.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</p>
            ${deadline.description ? `<p style="margin: 8px 0 0; color: #666;">${deadline.description}</p>` : ""}
          </div>
          <p style="color: ${daysUntilDue <= 1 ? '#dc2626' : '#666'}; font-weight: ${daysUntilDue <= 1 ? 'bold' : 'normal'};">
            ${daysUntilDue <= 0 ? 'This deadline has passed. Please submit as soon as possible.' : `You have ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'} remaining.`}
          </p>
          <p>If you have already completed this, you can disregard this message.</p>
          <p style="color: #999; font-size: 12px; margin-top: 24px;">
            Reminder ${deadline.remindersSent + 1} of 3 &mdash; ${deadline.event.name}
          </p>
        </div>
      `;

      try {
        await sendEmail({ to: recipientEmail, subject, html });

        await prisma.speakerDeadline.update({
          where: { id: deadline.id },
          data: {
            remindersSent: { increment: 1 },
            lastReminderAt: now,
          },
        });

        sent++;
      } catch {
        // Log but continue with other deadlines
        console.error(`Failed to send deadline reminder for ${deadline.id}`);
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        processed: deadlines.length,
        sent,
        skipped,
      },
    });
  } catch (err) {
    console.error("Tickler cron error:", err);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
