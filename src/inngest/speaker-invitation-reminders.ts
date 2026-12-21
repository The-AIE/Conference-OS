/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Hourly scan of acceptance notices. Each run sends only the reminder the
 * invitation clock requests for that instant (day 3 or day 6, never both,
 * and never after the seven-day deadline). A SpeakerComm row keyed by
 * submission and day is claimed before the provider call, so a retry of a
 * successful send does not send again.
 */

import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import { SPEAKER_INVITATION_RESPONSE_WINDOW_MS } from '@/lib/speaker-invitation';
import {
  buildSpeakerInvitationReminderEmail,
  selectSpeakerInvitationReminder,
  speakerInvitationReminderDeliveryKey,
  type SpeakerAcceptanceNotice,
  type SpeakerInvitationReminderDay,
} from '@/lib/speaker-invitation-reminders';
import { inngest } from './client';

const log = createLogger('speaker-invitation-reminders');

export const SPEAKER_INVITATION_REMINDER_CRON_ID = 'speaker-invitation-reminders';
export const SPEAKER_INVITATION_REMINDER_PAGE_SIZE = 100;

const REMINDER_COMM_TYPE = 'CONFIRM_ATTENDANCE';
const SENT_NOTICE_STATUSES = ['SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED'] as const;
const FINISHED_REMINDER_STATUSES = ['SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'PENDING', 'BOUNCED', 'SCHEDULED'] as const;

export type SpeakerReminderMail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
};

export type SpeakerReminderDelivery =
  | { success: true }
  | { success: false; outcome?: 'refused' | 'unknown'; skipped?: boolean };

export type SpeakerReminderMailer = (
  message: SpeakerReminderMail,
) => Promise<SpeakerReminderDelivery>;

type ReminderCommClaim = {
  eventId: string;
  cfpSubmissionId: string | null;
  commType: string;
  status: string;
};

export type SpeakerReminderDb = {
  speakerComm: {
    findMany(args: {
      where: unknown;
      select: unknown;
      orderBy: unknown;
      take: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<SpeakerAcceptanceNotice[]>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
    findUnique(args: {
      where: { id: string };
      select: unknown;
    }): Promise<ReminderCommClaim | null>;
    updateMany(args: {
      where: { id: string; status?: string | { in: string[] } };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
};

const ACCEPTANCE_SELECT = {
  id: true,
  eventId: true,
  recipientEmail: true,
  status: true,
  sentAt: true,
  commType: true,
  cfpSubmission: {
    select: {
      id: true,
      eventId: true,
      email: true,
      status: true,
      firstName: true,
      lastName: true,
      talkTitle: true,
      coPresentersJson: true,
      clerkUserId: true,
      event: { select: { name: true, slug: true, demoMode: true, startDate: true } },
      session: {
        select: {
          speakerName: true,
          speakerClerkUserId: true,
          speakers: { select: { id: true, name: true, clerkUserId: true } },
        },
      },
    },
  },
} as const;

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

async function deliverWithResend(message: SpeakerReminderMail): Promise<SpeakerReminderDelivery> {
  try {
    const delivery = await sendEmail(message);
    if (delivery.success) return { success: true };
    if ('skipped' in delivery && delivery.skipped) return { success: false, skipped: true };
    if ('outcome' in delivery && delivery.outcome === 'refused') {
      return { success: false, outcome: 'refused' };
    }
    return { success: false, outcome: 'unknown' };
  } catch {
    return { success: false, outcome: 'unknown' };
  }
}

async function claimReminder(
  db: SpeakerReminderDb,
  notice: SpeakerAcceptanceNotice,
  day: SpeakerInvitationReminderDay,
  email: { subject: string; text: string },
): Promise<'send' | 'skip'> {
  const talk = notice.cfpSubmission;
  if (!talk) return 'skip';
  const id = speakerInvitationReminderDeliveryKey(talk.id, day);
  const data = {
    id,
    eventId: notice.eventId,
    cfpSubmissionId: talk.id,
    recipientEmail: notice.recipientEmail,
    recipientName: `${talk.firstName} ${talk.lastName}`.trim() || notice.recipientEmail,
    commType: REMINDER_COMM_TYPE,
    subject: email.subject,
    body: email.text,
    status: 'PENDING',
    triggeredBy: `speaker-invitation-reminder-${day}`,
  };
  try {
    await db.speakerComm.create({ data });
    return 'send';
  } catch (error) {
    if (!hasPrismaCode(error, 'P2002')) throw error;
  }

  const existing = await db.speakerComm.findUnique({
    where: { id },
    select: { eventId: true, cfpSubmissionId: true, commType: true, status: true },
  });
  if (
    !existing ||
    existing.eventId !== notice.eventId ||
    existing.cfpSubmissionId !== talk.id ||
    existing.commType !== REMINDER_COMM_TYPE
  ) {
    log.error('Speaker invitation reminder delivery key collision', undefined, { id });
    return 'skip';
  }
  if ((FINISHED_REMINDER_STATUSES as readonly string[]).includes(existing.status)) return 'skip';
  if (existing.status !== 'FAILED') return 'skip';
  const retry = await db.speakerComm.updateMany({
    where: { id, status: 'FAILED' },
    data: { status: 'PENDING', sentAt: null, subject: email.subject, body: email.text },
  });
  return retry.count === 1 ? 'send' : 'skip';
}

export async function runSpeakerInvitationReminderScan(
  now: Date,
  deps: {
    db?: SpeakerReminderDb;
    mail?: SpeakerReminderMailer;
    pageSize?: number;
  } = {},
): Promise<{
  scanned: number;
  sent: number;
  skipped: number;
  reminders: { submissionId: string; day: SpeakerInvitationReminderDay }[];
}> {
  const db = deps.db ?? (prisma as unknown as SpeakerReminderDb);
  const mail = deps.mail ?? deliverWithResend;
  const pageSize = deps.pageSize ?? SPEAKER_INVITATION_REMINDER_PAGE_SIZE;
  const where = {
    commType: 'CFP_ACCEPTED',
    sentAt: {
      gt: new Date(now.getTime() - SPEAKER_INVITATION_RESPONSE_WINDOW_MS),
      lte: now,
    },
    status: { in: [...SENT_NOTICE_STATUSES] },
    cfpSubmission: {
      status: 'ACCEPTED',
      // demoMode is nullable. SQL inequality with true drops null, and null
      // means demo mode is off, the same as the response page.
      event: {
        startDate: { gt: now },
        OR: [{ demoMode: false }, { demoMode: null }],
      },
    },
  };

  let scanned = 0;
  let skipped = 0;
  let transientFailures = 0;
  const reminders: { submissionId: string; day: SpeakerInvitationReminderDay }[] = [];
  let cursor: string | null = null;

  for (;;) {
    const page = await db.speakerComm.findMany({
      where,
      select: ACCEPTANCE_SELECT,
      orderBy: { id: 'asc' },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1]?.id ?? cursor;
    scanned += page.length;

    for (const notice of page) {
      const choice = selectSpeakerInvitationReminder(notice, now);
      const talk = notice.cfpSubmission;
      if (!choice || !talk) {
        skipped += 1;
        continue;
      }
      const email = buildSpeakerInvitationReminderEmail({
        firstName: talk.firstName,
        eventName: talk.event.name,
        talkTitle: talk.talkTitle,
        submissionId: talk.id,
        deadline: choice.deadline,
      });
      if (!email) {
        skipped += 1;
        continue;
      }
      const claimed = await claimReminder(db, notice, choice.day, email);
      if (claimed !== 'send') {
        skipped += 1;
        continue;
      }

      const key = speakerInvitationReminderDeliveryKey(talk.id, choice.day);
      let delivery: SpeakerReminderDelivery;
      try {
        delivery = await mail({
          to: notice.recipientEmail,
          subject: email.subject,
          html: email.html,
          text: email.text,
          idempotencyKey: key,
        });
      } catch {
        delivery = { success: false, outcome: 'unknown' };
      }

      try {
        if (delivery.success) {
          await db.speakerComm.updateMany({
            where: { id: key, status: 'PENDING' },
            data: { status: 'SENT', sentAt: now, subject: email.subject, body: email.text },
          });
          reminders.push({ submissionId: talk.id, day: choice.day });
        } else if (delivery.skipped || delivery.outcome === 'refused') {
          await db.speakerComm.updateMany({
            where: { id: key, status: 'PENDING' },
            data: { status: 'FAILED', sentAt: null, subject: email.subject, body: email.text },
          });
          if (delivery.outcome === 'refused') transientFailures += 1;
          else skipped += 1;
        } else {
          await db.speakerComm.updateMany({
            where: { id: key, status: 'PENDING' },
            data: { status: 'PENDING', sentAt: null, subject: email.subject, body: email.text },
          });
          skipped += 1;
        }
      } catch {
        log.error('Failed to record speaker invitation reminder outcome');
        if (delivery.success) reminders.push({ submissionId: talk.id, day: choice.day });
        else skipped += 1;
      }
    }

    if (page.length < pageSize) break;
  }

  if (transientFailures > 0) {
    log.error('Speaker invitation reminder sends were refused', undefined, {
      transientFailures,
      scanned,
      sent: reminders.length,
    });
    throw new Error(
      `speaker invitation reminders: ${transientFailures} send(s) were refused`,
    );
  }

  return { scanned, sent: reminders.length, skipped, reminders };
}

export const speakerInvitationReminderCron = inngest.createFunction(
  {
    id: SPEAKER_INVITATION_REMINDER_CRON_ID,
    triggers: { cron: '0 * * * *' },
    concurrency: { limit: 1 },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const result = await step.run('scan-and-remind', async () =>
      runSpeakerInvitationReminderScan(new Date(nowIso)),
    );
    return { at: nowIso, ...result };
  },
);
