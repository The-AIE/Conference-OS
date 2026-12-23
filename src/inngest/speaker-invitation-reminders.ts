/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** Hourly day-3 or day-6 reminder. Claim before send, recheck the live window, and retry only an unattempted claim. */
import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import { speakerCommSendTag } from '@/lib/resend-webhooks';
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
/** SCHEDULED is the pre-provider claim and stays retryable. PENDING means the provider was attempted. */
const CLAIM_STATUS = 'SCHEDULED';
const ATTEMPTED_STATUS = 'PENDING';
const FINISHED_REMINDER_STATUSES = ['SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'PENDING', 'BOUNCED'] as const;
export type SpeakerReminderMail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
};
export type SpeakerReminderDelivery =
  | { success: true }
  | { success: false; outcome?: 'refused' | 'unknown'; skipped?: boolean; closed?: boolean };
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
    }): Promise<unknown>;
    updateMany(args: {
      where: {
        id: string;
        status?: string | { in: string[] };
        recipientEmail?: string;
        subject?: string;
        body?: string;
      };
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
      sessionId: true,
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
          id: true,
          eventId: true,
          title: true,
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
    const tag = speakerCommSendTag(message.idempotencyKey);
    const delivery = await sendEmail({
      ...message,
      ...(tag ? { tags: [tag] } : {}),
      beforeProviderSend: () => reminderStillSendable(message.idempotencyKey),
    });
    if (delivery.success) return { success: true };
    if ('skipped' in delivery && delivery.skipped) {
      return { success: false, skipped: true, closed: 'closed' in delivery && delivery.closed === true };
    }
    if ('outcome' in delivery && delivery.outcome === 'refused') {
      return { success: false, outcome: 'refused' };
    }
    return { success: false, outcome: 'unknown' };
  } catch {
    return { success: false, outcome: 'unknown' };
  }
}
function recipientErased(email: string): boolean {
  return email.trim().toLowerCase().endsWith('@erased.invalid');
}
function claimWasErased(row: { recipientEmail?: unknown; subject?: unknown; body?: unknown }): boolean {
  const email = typeof row.recipientEmail === 'string' ? row.recipientEmail : '';
  return recipientErased(email) || row.subject === '[redacted]' || row.body === '[redacted]';
}
function erasedMailbox(notice: SpeakerAcceptanceNotice): string | null {
  if (recipientErased(notice.recipientEmail)) return notice.recipientEmail;
  const email = notice.cfpSubmission?.email;
  return typeof email === 'string' && recipientErased(email) ? email : null;
}
async function withholdErasedClaim(db: SpeakerReminderDb, id: string, alias: string): Promise<void> {
  const existing = await db.speakerComm.findUnique({
    where: { id },
    select: { status: true, recipientEmail: true, recipientName: true, subject: true, body: true },
  });
  const row = existing && typeof existing === 'object'
    ? existing as {
      recipientEmail?: unknown;
      recipientName?: unknown;
      subject?: unknown;
      body?: unknown;
    }
    : null;
  if (!row) return;
  const alreadyErased = typeof row.recipientEmail === 'string'
    && recipientErased(row.recipientEmail)
    && row.recipientName === 'Redacted'
    && row.subject === '[redacted]'
    && row.body === '[redacted]';
  if (alreadyErased) return;
  // A later scan skips an erased notice, so an interrupted erasure must still
  // lose the claim's original recipient and talk details here.
  await db.speakerComm.updateMany({
    where: { id },
    data: {
      recipientEmail: alias,
      recipientName: 'Redacted',
      subject: '[redacted]',
      body: '[redacted]',
    },
  });
}
async function scrubErasedReminderClaims(
  db: SpeakerReminderDb,
  submissionId: string,
  alias: string,
): Promise<void> {
  for (const day of [3, 6] as const) {
    await withholdErasedClaim(db, speakerInvitationReminderDeliveryKey(submissionId, day), alias);
  }
}
async function parkUnsentClaim(
  db: SpeakerReminderDb,
  key: string,
  notice: SpeakerAcceptanceNotice | null,
  checkedAt: Date,
): Promise<void> {
  const alias = notice ? erasedMailbox(notice) : null;
  if (alias) {
    await withholdErasedClaim(db, key, alias);
    return;
  }
  if (notice && invitationWindowClosed(notice, checkedAt)) {
    await db.speakerComm.updateMany({
      where: { id: key, status: CLAIM_STATUS },
      data: { status: ATTEMPTED_STATUS, sentAt: null },
    });
  }
}
function reminderEmailFor(notice: SpeakerAcceptanceNotice, deadline: Date) {
  const talk = notice.cfpSubmission;
  if (!talk) return null;
  return buildSpeakerInvitationReminderEmail({
    firstName: talk.firstName, eventName: talk.event.name, talkTitle: talk.talkTitle, submissionId: talk.id, deadline,
  });
}
function isAcceptanceNotice(value: unknown): value is SpeakerAcceptanceNotice {
  if (!value || typeof value !== 'object') return false;
  const row = value as SpeakerAcceptanceNotice;
  return typeof row.id === 'string' && typeof row.eventId === 'string' && typeof row.recipientEmail === 'string'
    && typeof row.status === 'string' && typeof row.commType === 'string'
    && (row.sentAt === null || row.sentAt instanceof Date)
    && (row.cfpSubmission === null || (!!row.cfpSubmission && typeof row.cfpSubmission === 'object'));
}
async function loadAcceptanceNotice(db: SpeakerReminderDb, id: string): Promise<SpeakerAcceptanceNotice | null> {
  const row = await db.speakerComm.findUnique({ where: { id }, select: ACCEPTANCE_SELECT });
  return isAcceptanceNotice(row) ? row : null;
}
async function reminderStillSendable(key: string): Promise<boolean> {
  const match = /^cfp-accepted-reminder-([36])-(.+)$/.exec(key);
  if (!match?.[1] || !match[2]) return false;
  const db = prisma as unknown as SpeakerReminderDb;
  const claim = await db.speakerComm.findUnique({ where: { id: key }, select: { recipientEmail: true, subject: true, body: true } });
  const claimRow = claim && typeof claim === 'object' ? claim as { recipientEmail?: unknown; subject?: unknown; body?: unknown } : null;
  if (!claimRow || claimWasErased(claimRow) || typeof claimRow.recipientEmail !== 'string') return false;
  const notice = await loadAcceptanceNotice(db, `cfp-accepted-${match[2]}`);
  if (!notice || erasedMailbox(notice) || claimRow.recipientEmail !== notice.recipientEmail) return false;
  return reminderStillEligible(notice, Number(match[1]) as SpeakerInvitationReminderDay, new Date());
}
async function scrubAgedErasedReminderClaims(db: SpeakerReminderDb): Promise<void> {
  let cursor: string | null = null;
  for (;;) {
    const page = await db.speakerComm.findMany({
      where: { commType: REMINDER_COMM_TYPE },
      select: { id: true, recipientEmail: true, subject: true, body: true, cfpSubmissionId: true },
      orderBy: { id: 'asc' }, take: SPEAKER_INVITATION_REMINDER_PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1]?.id ?? cursor;
    const claims = page.flatMap((row) => {
      const claim = row as unknown as { id?: string; cfpSubmissionId?: string | null; recipientEmail?: string; subject?: string; body?: string };
      if (!claim.id?.startsWith('cfp-accepted-reminder-') || !claim.cfpSubmissionId || claimWasErased(claim)) return [];
      return [{ id: claim.id, submissionId: claim.cfpSubmissionId }];
    });
    const noticeIds = [...new Set(claims.map((claim) => `cfp-accepted-${claim.submissionId}`))];
    const notices = noticeIds.length === 0 ? [] : await db.speakerComm.findMany({
      where: { id: { in: noticeIds } },
      select: ACCEPTANCE_SELECT,
      orderBy: { id: 'asc' },
      take: noticeIds.length,
    });
    const byId = new Map(notices.filter(isAcceptanceNotice).map((notice) => [notice.id, notice]));
    for (const claim of claims) {
      const notice = byId.get(`cfp-accepted-${claim.submissionId}`);
      const alias = notice ? erasedMailbox(notice) : null;
      if (alias) await withholdErasedClaim(db, claim.id, alias);
    }
    if (page.length < SPEAKER_INVITATION_REMINDER_PAGE_SIZE) break;
  }
}
function reminderStillEligible(
  notice: SpeakerAcceptanceNotice,
  day: SpeakerInvitationReminderDay,
  checkedAt: Date,
): boolean {
  const choice = selectSpeakerInvitationReminder(notice, checkedAt);
  const talk = notice.cfpSubmission;
  if (!choice || choice.day !== day || !talk || talk.status !== 'ACCEPTED') return false;
  return talk.event.startDate > checkedAt && choice.deadline > checkedAt;
}
function invitationWindowClosed(notice: SpeakerAcceptanceNotice, checkedAt: Date): boolean {
  const talk = notice.cfpSubmission;
  if (!talk || talk.status !== 'ACCEPTED') return true;
  if (!(talk.event.startDate instanceof Date) || !(talk.event.startDate > checkedAt)) return true;
  if (!(notice.sentAt instanceof Date)) return true;
  return notice.sentAt.getTime() + SPEAKER_INVITATION_RESPONSE_WINDOW_MS <= checkedAt.getTime();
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
    status: CLAIM_STATUS,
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
    select: {
      eventId: true,
      cfpSubmissionId: true,
      commType: true,
      status: true,
      recipientEmail: true,
      subject: true,
      body: true,
    },
  });
  const row = existing && typeof existing === 'object'
    ? existing as ReminderCommClaim & { recipientEmail?: unknown; subject?: unknown; body?: unknown }
    : null;
  if (
    !row ||
    row.eventId !== notice.eventId ||
    row.cfpSubmissionId !== talk.id ||
    row.commType !== REMINDER_COMM_TYPE
  ) {
    log.error('Speaker invitation reminder delivery key collision', undefined, { id });
    return 'skip';
  }
  if ((FINISHED_REMINDER_STATUSES as readonly string[]).includes(row.status)) return 'skip';
  if (row.status !== 'FAILED' && row.status !== CLAIM_STATUS) return 'skip';
  // A redacted claim stays redacted. A title change on an unredacted claim can still retry.
  if (claimWasErased(row) || row.recipientEmail !== notice.recipientEmail) return 'skip';
  if (row.subject !== email.subject || row.body !== email.text) {
    const refreshed = await db.speakerComm.updateMany({
      where: { id, status: row.status, recipientEmail: notice.recipientEmail },
      data: { subject: email.subject, body: email.text },
    });
    if (refreshed.count !== 1) return 'skip';
  }
  if (row.status === CLAIM_STATUS) return 'send';
  const retry = await db.speakerComm.updateMany({
    where: { id, status: 'FAILED', recipientEmail: notice.recipientEmail },
    data: { status: CLAIM_STATUS, sentAt: null, subject: email.subject, body: email.text },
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
      // demoMode null means off. SQL `<> true` would drop those rows.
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
      const erasedAlias = erasedMailbox(notice);
      if (erasedAlias && talk) {
        await scrubErasedReminderClaims(db, talk.id, erasedAlias);
        skipped += 1;
        continue;
      }
      if (!choice || !talk) {
        skipped += 1;
        continue;
      }
      const email = reminderEmailFor(notice, choice.deadline);
      if (!email) {
        skipped += 1;
        continue;
      }
      const fresh = await loadAcceptanceNotice(db, notice.id);
      const freshAlias = fresh ? erasedMailbox(fresh) : null;
      if (freshAlias) {
        await scrubErasedReminderClaims(db, talk.id, freshAlias);
        skipped += 1;
        continue;
      }
      const freshChoice = fresh ? selectSpeakerInvitationReminder(fresh, now) : null;
      const freshEmail = fresh && freshChoice ? reminderEmailFor(fresh, freshChoice.deadline) : null;
      if (!fresh || !freshChoice || freshChoice.day !== choice.day || !freshEmail) {
        skipped += 1;
        continue;
      }
      const claimed = await claimReminder(db, fresh, freshChoice.day, freshEmail);
      if (claimed !== 'send') {
        skipped += 1;
        continue;
      }
      const key = speakerInvitationReminderDeliveryKey(talk.id, choice.day);
      const current = await loadAcceptanceNotice(db, notice.id);
      const checkedAt = new Date();
      const liveEmail = current ? reminderEmailFor(current, choice.deadline) : null;
      if (
        !current ||
        recipientErased(current.recipientEmail) ||
        current.recipientEmail !== fresh.recipientEmail ||
        !liveEmail ||
        !reminderStillEligible(current, choice.day, checkedAt)
      ) {
        await parkUnsentClaim(db, key, current, checkedAt);
        skipped += 1;
        continue;
      }
      const claim = await db.speakerComm.findUnique({
        where: { id: key },
        select: { status: true, recipientEmail: true, subject: true, body: true },
      });
      const claimRow = claim && typeof claim === 'object'
        ? claim as { status?: unknown; recipientEmail?: unknown; subject?: unknown; body?: unknown }
        : null;
      if (
        !claimRow ||
        claimRow.status !== CLAIM_STATUS ||
        claimWasErased(claimRow) ||
        claimRow.recipientEmail !== current.recipientEmail
      ) {
        skipped += 1;
        continue;
      }
      if (claimRow.subject !== liveEmail.subject || claimRow.body !== liveEmail.text) {
        const refreshed = await db.speakerComm.updateMany({
          where: { id: key, status: CLAIM_STATUS, recipientEmail: current.recipientEmail },
          data: { subject: liveEmail.subject, body: liveEmail.text },
        });
        if (refreshed.count !== 1) {
          skipped += 1;
          continue;
        }
      }
      const latest = await loadAcceptanceNotice(db, notice.id);
      const sendAt = new Date();
      const sendEmailContent = latest ? reminderEmailFor(latest, choice.deadline) : null;
      if (
        !latest ||
        recipientErased(latest.recipientEmail) ||
        latest.recipientEmail !== current.recipientEmail ||
        !sendEmailContent ||
        !reminderStillEligible(latest, choice.day, sendAt)
      ) {
        await parkUnsentClaim(db, key, latest, sendAt);
        skipped += 1;
        continue;
      }
      if (sendEmailContent.subject !== liveEmail.subject || sendEmailContent.text !== liveEmail.text) {
        const rewritten = await db.speakerComm.updateMany({
          where: { id: key, status: CLAIM_STATUS, recipientEmail: latest.recipientEmail },
          data: { subject: sendEmailContent.subject, body: sendEmailContent.text },
        });
        if (rewritten.count !== 1) {
          skipped += 1;
          continue;
        }
      }
      // Mark the attempt only after the pre-send checks so a database error stays retryable.
      const attempted = await db.speakerComm.updateMany({
        where: { id: key, status: CLAIM_STATUS, recipientEmail: latest.recipientEmail },
        data: { status: ATTEMPTED_STATUS, sentAt: null },
      });
      if (attempted.count !== 1) {
        skipped += 1;
        continue;
      }
      let delivery: SpeakerReminderDelivery;
      try {
        delivery = await mail({
          to: latest.recipientEmail,
          subject: sendEmailContent.subject,
          html: sendEmailContent.html,
          text: sendEmailContent.text,
          idempotencyKey: key,
        });
      } catch {
        delivery = { success: false, outcome: 'unknown' };
      }
      if (delivery.success === false && delivery.closed) {
        const closedNotice = await loadAcceptanceNotice(db, notice.id);
        await parkUnsentClaim(db, key, closedNotice, new Date());
        skipped += 1;
        continue;
      }
      const claimWhere = {
        id: key,
        status: ATTEMPTED_STATUS,
        recipientEmail: latest.recipientEmail,
        subject: sendEmailContent.subject,
        body: sendEmailContent.text,
      };
      try {
        if (delivery.success) {
          const updated = await db.speakerComm.updateMany({
            where: claimWhere,
            data: { status: 'SENT', sentAt: new Date() },
          });
          if (updated.count === 1) reminders.push({ submissionId: talk.id, day: choice.day });
          else skipped += 1;
        } else if (delivery.skipped || delivery.outcome === 'refused') {
          await db.speakerComm.updateMany({
            where: claimWhere,
            data: { status: 'FAILED', sentAt: null },
          });
          if (delivery.outcome === 'refused') transientFailures += 1;
          else skipped += 1;
        } else {
          await db.speakerComm.updateMany({
            where: { id: key, status: ATTEMPTED_STATUS },
            data: { status: ATTEMPTED_STATUS, sentAt: null },
          });
          skipped += 1;
        }
      } catch {
        log.error('Failed to record speaker invitation reminder outcome');
        // Refused or skipped stays retryable. Success and unknown stay PENDING so they are not sent again.
        const refused = !delivery.success && delivery.outcome === 'refused';
        const retryable = !delivery.success && Boolean(delivery.skipped || refused);
        try {
          await db.speakerComm.updateMany({
            where: { id: key, status: ATTEMPTED_STATUS },
            data: { status: retryable ? 'FAILED' : ATTEMPTED_STATUS, sentAt: null },
          });
        } catch {
          log.error('Failed to record speaker invitation reminder outcome');
        }
        if (refused) transientFailures += 1;
        else skipped += 1;
      }
    }
    if (page.length < pageSize) break;
  }
  await scrubAgedErasedReminderClaims(db);
  if (transientFailures > 0) {
    log.error('Speaker invitation reminder sends were refused', undefined, { transientFailures, scanned, sent: reminders.length });
    throw new Error(`speaker invitation reminders: ${transientFailures} send(s) were refused`);
  }
  return { scanned, sent: reminders.length, skipped, reminders };
}
export const speakerInvitationReminderCron = inngest.createFunction(
  { id: SPEAKER_INVITATION_REMINDER_CRON_ID, triggers: { cron: '0 * * * *' }, concurrency: { limit: 1 }, retries: 2 },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const result = await step.run('scan-and-remind', async () => runSpeakerInvitationReminderScan(new Date(nowIso)));
    return { at: nowIso, ...result };
  },
);
