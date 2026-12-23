/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdentityActor } from '@/lib/identity/types';
import type { SpeakerAcceptanceNotice } from '@/lib/speaker-invitation-reminders';
import { submissionIdFromSpeakerResponseUrl } from '@/lib/speaker-invitation';
type Talk = NonNullable<SpeakerAcceptanceNotice['cfpSubmission']>;
type StoredComm = {
  id: string;
  eventId: string;
  cfpSubmissionId: string | null;
  recipientEmail: string;
  recipientName: string;
  commType: string;
  subject: string | null;
  body: string;
  status: string;
  sentAt: Date | null;
  triggeredBy: string | null;
};
type MailMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
};
const harness = vi.hoisted(() => {
  const rows = new Map<string, StoredComm>();
  const talks = new Map<string, Talk>();
  const queries: unknown[] = [];
  const sendEmail = vi.fn();
  function statusMatches(status: string, expected: unknown): boolean {
    if (expected === undefined) return true;
    if (typeof expected === 'string') return status === expected;
    if (
      expected &&
      typeof expected === 'object' &&
      'in' in expected &&
      Array.isArray((expected as { in: unknown }).in)
    ) {
      return (expected as { in: string[] }).in.includes(status);
    }
    return false;
  }
  const prisma = {
    cfpCommunicationSettings: { findUnique: vi.fn(async () => null) },
    speakerComm: {
      async findMany(args: {
        where: unknown;
        take: number;
        skip?: number;
        cursor?: { id: string };
      }) {
        queries.push(args.where);
        const where = args.where as { commType?: string; id?: { in?: string[] } };
        const reminderScan = where.commType === 'CONFIRM_ATTENDANCE';
        const idFilter = where.id?.in;
        const notices = [...rows.values()]
          .filter((row) => idFilter ? idFilter.includes(row.id) : row.commType === (reminderScan ? 'CONFIRM_ATTENDANCE' : 'CFP_ACCEPTED'))
          .filter((row) => {
            if (reminderScan || idFilter) return true;
            const talk = row.cfpSubmissionId ? talks.get(row.cfpSubmissionId) : undefined;
            return demoQueryAllows(args.where, talk?.event.demoMode ?? null);
          })
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((row) => ({
            id: row.id,
            eventId: row.eventId,
            recipientEmail: row.recipientEmail,
            status: row.status,
            sentAt: row.sentAt,
            commType: row.commType,
            subject: row.subject,
            body: row.body,
            cfpSubmissionId: row.cfpSubmissionId,
            cfpSubmission: row.cfpSubmissionId ? talks.get(row.cfpSubmissionId) ?? null : null,
          }));
        let start = 0;
        if (args.cursor?.id) {
          const index = notices.findIndex((row) => row.id === args.cursor?.id);
          start = index < 0 ? notices.length : index + (args.skip ?? 0);
        }
        return notices.slice(start, start + args.take);
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const id = String(data.id);
        if (rows.has(id)) {
          const error = new Error('Unique constraint failed') as Error & { code: string };
          error.code = 'P2002';
          throw error;
        }
        rows.set(id, {
          id,
          eventId: String(data.eventId),
          cfpSubmissionId: typeof data.cfpSubmissionId === 'string' ? data.cfpSubmissionId : null,
          recipientEmail: String(data.recipientEmail),
          recipientName: String(data.recipientName),
          commType: String(data.commType),
          subject: typeof data.subject === 'string' ? data.subject : null,
          body: String(data.body),
          status: String(data.status),
          sentAt: data.sentAt instanceof Date ? data.sentAt : null,
          triggeredBy: typeof data.triggeredBy === 'string' ? data.triggeredBy : null,
        });
        return { status: data.status };
      },
      async findUnique({ where }: { where: { id: string } }) {
        const row = rows.get(where.id);
        if (!row) return null;
        return {
          ...row,
          cfpSubmission: row.cfpSubmissionId ? talks.get(row.cfpSubmissionId) ?? null : null,
        };
      },
      async updateMany({
        where,
        data,
      }: {
        where: {
          id: string;
          status?: unknown;
          recipientEmail?: string;
          subject?: string;
          body?: string;
        };
        data: Record<string, unknown>;
      }) {
        const row = rows.get(where.id);
        if (!row || !statusMatches(row.status, where.status)) return { count: 0 };
        if (typeof where.recipientEmail === 'string' && row.recipientEmail !== where.recipientEmail) {
          return { count: 0 };
        }
        if (typeof where.subject === 'string' && row.subject !== where.subject) return { count: 0 };
        if (typeof where.body === 'string' && row.body !== where.body) return { count: 0 };
        if (typeof data.status === 'string') row.status = data.status;
        if ('sentAt' in data) row.sentAt = data.sentAt instanceof Date ? data.sentAt : null;
        if (typeof data.subject === 'string') row.subject = data.subject;
        if (typeof data.body === 'string') row.body = data.body;
        if (typeof data.recipientEmail === 'string') row.recipientEmail = data.recipientEmail;
        if (typeof data.recipientName === 'string') row.recipientName = data.recipientName;
        return { count: 1 };
      },
    },
  };
  return { rows, talks, queries, sendEmail, prisma };
});
vi.mock('@/lib/db', () => ({ prisma: harness.prisma }));
vi.mock('@/lib/resend', () => ({ sendEmail: harness.sendEmail }));
vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => `https://app.example${path}`,
}));
import { notifyCfpStatusChange } from '@/lib/cfp-comms';
import { loadSpeakerInvitation } from '@/lib/speaker-response';
import {
  runSpeakerInvitationReminderScan,
  speakerInvitationReminderCron,
} from '@/inngest/speaker-invitation-reminders';
const DAY = 24 * 60 * 60 * 1000;
const SENT_AT = new Date('2027-03-12T14:00:00.000Z');
const EVENT_START = new Date('2027-09-01T15:00:00.000Z');
const actor: IdentityActor = {
  id: 'speaker-ada',
  email: 'ada@example.com',
  verifiedEmails: ['ada@example.com'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'attendee',
};
const target = {
  submissionId: 'sub-1',
  eventId: 'event-a',
  eventSlug: 'harbor-forum',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  talkTitle: 'Routing packets with care',
  talkFormat: 'SESSION',
  talkLevel: 'ALL_LEVELS',
  eventName: 'Harbor Forum',
};
function talkFor(id: string, patch: Partial<Talk> = {}): Talk {
  const event = {
    name: 'Harbor Forum',
    slug: 'harbor-forum',
    demoMode: false,
    startDate: EVENT_START,
    ...patch.event,
  };
  return {
    id,
    eventId: 'event-a',
    email: 'ada@example.com',
    status: 'ACCEPTED',
    firstName: 'Ada',
    lastName: 'Lovelace',
    talkTitle: `Talk ${id}`,
    coPresentersJson: null,
    clerkUserId: null,
    session: null,
    ...patch,
    event,
  };
}
function seedNotice(
  submissionId: string,
  sentAt: Date | null,
  patch: Partial<Talk> = {},
  rowPatch: Partial<StoredComm> = {},
) {
  const talk = talkFor(submissionId, patch);
  harness.talks.set(submissionId, talk);
  const id = rowPatch.id ?? `cfp-accepted-${submissionId}`;
  const row: StoredComm = {
    id,
    eventId: rowPatch.eventId ?? talk.eventId,
    cfpSubmissionId: submissionId,
    recipientEmail: rowPatch.recipientEmail ?? talk.email,
    recipientName: `${talk.firstName} ${talk.lastName}`,
    commType: 'CFP_ACCEPTED',
    subject: 'Accepted',
    body: 'Accepted',
    status: rowPatch.status ?? 'SENT',
    sentAt: rowPatch.sentAt === undefined ? sentAt : rowPatch.sentAt,
    triggeredBy: 'organizer',
  };
  harness.rows.set(id, row);
}
/** `demoMode <> true` drops null; false-or-null keeps an unset demo flag. */
function demoQueryAllows(where: unknown, demoMode: boolean | null): boolean {
  const event = (where as {
    cfpSubmission?: { event?: { demoMode?: { not?: boolean }; OR?: { demoMode?: boolean | null }[] } };
  }).cfpSubmission?.event;
  if (!event) return true;
  if (event.OR) return event.OR.some((clause) => clause.demoMode === demoMode);
  if (event.demoMode && 'not' in event.demoMode) {
    return demoMode !== null && demoMode !== event.demoMode.not;
  }
  return true;
}
function reminderMessages(): MailMessage[] {
  return harness.sendEmail.mock.calls
    .map((call) => call[0] as MailMessage)
    .filter((message) => message.idempotencyKey?.startsWith('cfp-accepted-reminder-'));
}
async function scanAt(
  now: Date,
  deps?: Parameters<typeof runSpeakerInvitationReminderScan>[1],
) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  return runSpeakerInvitationReminderScan(now, deps);
}
describe('speaker invitation reminders (#817)', () => {
  beforeEach(() => {
    harness.rows.clear();
    harness.talks.clear();
    harness.queries.length = 0;
    harness.sendEmail.mockReset();
    harness.sendEmail.mockImplementation(async (message: MailMessage & { beforeProviderSend?: () => Promise<boolean> }) => {
      if (message.beforeProviderSend) {
        try {
          if (!(await message.beforeProviderSend())) return { success: false, skipped: true, closed: true };
        } catch {
          return { success: false, skipped: true };
        }
      }
      return { success: true, data: { id: 'mail-1' } };
    });
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('sends one day-3 and one day-6 reminder after the acceptance notice, including across retries', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(SENT_AT);
    harness.talks.set('sub-1', talkFor('sub-1', { email: target.email, firstName: target.firstName, lastName: target.lastName, talkTitle: target.talkTitle }));
    await expect(notifyCfpStatusChange(target, 'ACCEPTED')).resolves.toMatchObject({ emailed: true, commType: 'CFP_ACCEPTED' });
    const acceptance = harness.sendEmail.mock.calls[0]?.[0] as MailMessage;
    const linkedId = submissionIdFromSpeakerResponseUrl(acceptance.text);
    expect(linkedId).toBe('sub-1');
    expect(acceptance.html).toContain('https://app.example/speaker/respond/sub-1');
    const invitation = await loadSpeakerInvitation('sub-1', actor);
    expect(invitation?.talk.id).toBe('sub-1');
    expect(invitation?.talk.talkTitle).toBe(target.talkTitle);
    expect(invitation?.available).toBe(true);
    expect(harness.rows.get('cfp-accepted-sub-1')?.status).toBe('SENT');
    const day3 = new Date(SENT_AT.getTime() + 3 * DAY);
    const day6 = new Date(SENT_AT.getTime() + 6 * DAY);
    await scanAt(day3);
    await scanAt(day3);
    await scanAt(new Date(SENT_AT.getTime() + 4 * DAY));
    await scanAt(day6);
    await scanAt(day6);
    await scanAt(new Date(SENT_AT.getTime() + 7 * DAY));
    expect(reminderMessages().map((message) => message.idempotencyKey)).toEqual(['cfp-accepted-reminder-3-sub-1', 'cfp-accepted-reminder-6-sub-1']);
    for (const message of reminderMessages()) {
      expect(message.to).toBe('ada@example.com');
      expect(submissionIdFromSpeakerResponseUrl(message.text)).toBe('sub-1');
      expect(message.text).toContain(target.talkTitle);
      expect(message.html).toContain('https://app.example/speaker/respond/sub-1');
    }
    expect(harness.rows.get('cfp-accepted-reminder-3-sub-1')).toMatchObject({ status: 'SENT', sentAt: day3, commType: 'CONFIRM_ATTENDANCE' });
    expect(harness.rows.get('cfp-accepted-reminder-6-sub-1')?.status).toBe('SENT');
    expect(harness.queries[0]).toMatchObject({ commType: 'CFP_ACCEPTED', status: { in: ['SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED'] }, cfpSubmission: { status: 'ACCEPTED', event: { OR: [{ demoMode: false }, { demoMode: null }] } } });
    expect(harness.sendEmail).toHaveBeenCalledTimes(3);
  });
  it('skips ineligible invitations and does not backfill an earlier reminder', async () => {
    const now = new Date('2027-06-10T12:00:00.000Z');
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    seedNotice('clean-day3', ago(3));
    seedNotice('late-day6', ago(6));
    seedNotice('delivered-day3', ago(3), {}, { status: 'DELIVERED' });
    seedNotice('email-case', ago(3), {}, { recipientEmail: 'Ada@Example.com' });
    seedNotice('solo-session', ago(3), { coPresentersJson: '[]', session: { eventId: 'event-a', speakerName: null, speakerClerkUserId: null, speakers: [{ id: 'own', name: 'Ada Lovelace', clerkUserId: null }] } });
    seedNotice('renamed-linked', ago(3), { clerkUserId: 'speaker-ada', session: { eventId: 'event-a', speakerName: 'Ada L.', speakerClerkUserId: 'speaker-ada', speakers: [{ id: 'linked', name: 'Ada L.', clerkUserId: 'speaker-ada' }] } });
    seedNotice('day4', ago(4));
    seedNotice('overdue', ago(7));
    seedNotice('future-send', new Date(now.getTime() + DAY));
    seedNotice('missing-send', null, {}, { status: 'SENT', sentAt: null });
    seedNotice('unsent-pending', null, {}, { status: 'PENDING', sentAt: null });
    seedNotice('unsent-failed', null, {}, { status: 'FAILED', sentAt: null });
    seedNotice('bounced', ago(3), {}, { status: 'BOUNCED' });
    seedNotice('confirmed', ago(3), { status: 'CONFIRMED' });
    seedNotice('withdrawn', ago(6), { status: 'WITHDRAWN' });
    seedNotice('demo', ago(3), { event: { ...talkFor('demo').event, demoMode: true } });
    seedNotice('unset-demo', ago(3), { event: { ...talkFor('unset-demo').event, demoMode: null } });
    seedNotice('started', ago(3), { event: { ...talkFor('started').event, startDate: now } });
    seedNotice('other-email', ago(3), {}, { recipientEmail: 'other@example.com' });
    seedNotice('co-presenter', ago(3), { coPresentersJson: '[{"name":"Grace Hopper"}]' });
    seedNotice('bad-lineup', ago(3), { coPresentersJson: '{' });
    seedNotice('extra-speaker', ago(3), { session: { eventId: 'event-a', speakerName: 'Ada Lovelace', speakerClerkUserId: null, speakers: [{ id: 'own', name: 'Ada Lovelace', clerkUserId: null }, { id: 'co', name: 'Grace Hopper', clerkUserId: null }] } });
    seedNotice('other-primary', ago(3), { session: { eventId: 'event-a', speakerName: 'Grace Hopper', speakerClerkUserId: null, speakers: [] } });
    seedNotice('wrong-event', ago(3), {}, { eventId: 'event-b' });
    seedNotice('stale-key', ago(3), {}, { id: 'cfp-accepted-not-the-talk' });
    await scanAt(now);
    await scanAt(now);
    expect(reminderMessages().map((message) => message.idempotencyKey).sort()).toEqual(['cfp-accepted-reminder-3-clean-day3', 'cfp-accepted-reminder-3-delivered-day3', 'cfp-accepted-reminder-3-email-case', 'cfp-accepted-reminder-3-other-primary', 'cfp-accepted-reminder-3-renamed-linked', 'cfp-accepted-reminder-3-solo-session', 'cfp-accepted-reminder-3-unset-demo', 'cfp-accepted-reminder-6-late-day6']);
    expect(reminderMessages().some((message) => message.idempotencyKey?.includes('reminder-3-late-day6'))).toBe(false);
    const late = reminderMessages().find((message) => message.idempotencyKey?.endsWith('late-day6'));
    expect(submissionIdFromSpeakerResponseUrl(late?.text ?? '')).toBe('late-day6');
    expect(reminderMessages().every((message) => message.to.endsWith('@example.com') || message.to === 'Ada@Example.com')).toBe(true);
  });
  it('retries a refused reminder once and does not send the successful sibling again', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('alpha', SENT_AT, { email: 'alpha@example.com' }, { recipientEmail: 'alpha@example.com' });
    seedNotice('beta', SENT_AT, { email: 'beta@example.com' }, { recipientEmail: 'beta@example.com' });
    let refuseBeta = true;
    harness.sendEmail.mockImplementation(async (message: MailMessage) => {
      if (refuseBeta && message.idempotencyKey === 'cfp-accepted-reminder-3-beta') {
        refuseBeta = false;
        return { success: false, outcome: 'refused', error: 'Email delivery failed', code: 'ERR_EMAIL_002' };
      }
      return { success: true, data: { id: 'mail-1' } };
    });
    await expect(scanAt(now)).rejects.toThrow(/were refused/);
    await scanAt(now);
    await scanAt(now);
    const keys = reminderMessages().map((message) => message.idempotencyKey);
    expect(keys.filter((key) => key === 'cfp-accepted-reminder-3-alpha')).toEqual([
      'cfp-accepted-reminder-3-alpha',
    ]);
    expect(keys.filter((key) => key === 'cfp-accepted-reminder-3-beta')).toHaveLength(2);
    expect(harness.rows.get('cfp-accepted-reminder-3-alpha')?.status).toBe('SENT');
    expect(harness.rows.get('cfp-accepted-reminder-3-beta')?.status).toBe('SENT');
  });
  it('does not retry an unknown provider outcome', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('unknown-talk', SENT_AT);
    harness.sendEmail.mockResolvedValue({
      success: false,
      outcome: 'unknown',
      error: 'Email delivery failed',
      code: 'ERR_EMAIL_002',
    });
    await scanAt(now);
    await scanAt(now);
    expect(reminderMessages()).toHaveLength(1);
    expect(harness.rows.get('cfp-accepted-reminder-3-unknown-talk')?.status).toBe('PENDING');
  });
  it('sends both eligible talks when the scan is paged, still one reminder each', async () => {
    const now = new Date('2027-06-10T12:00:00.000Z');
    seedNotice('page-day3', new Date(now.getTime() - 3 * DAY));
    seedNotice('page-day6', new Date(now.getTime() - 6 * DAY));
    await scanAt(now, { pageSize: 1 });
    await scanAt(now, { pageSize: 1 });
    expect(reminderMessages().map((message) => message.idempotencyKey).sort()).toEqual([
      'cfp-accepted-reminder-3-page-day3',
      'cfp-accepted-reminder-6-page-day6',
    ]);
    expect(harness.queries.length).toBeGreaterThanOrEqual(2);
  });
  it('does not restore a redacted pending reminder on writeback or retry', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    seedNotice('erased-talk', SENT_AT, { talkTitle: 'Private routing notes' });
    const key = 'cfp-accepted-reminder-3-erased-talk';
    const erased = {
      recipientName: 'Redacted',
      recipientEmail: 'erased+0123456789ab@erased.invalid',
      subject: '[redacted]',
      body: '[redacted]',
    };
    harness.sendEmail.mockImplementation(async (message: MailMessage) => {
      const row = harness.rows.get(message.idempotencyKey ?? '');
      // Erasure redacts recipient, subject, and body and leaves delivery status.
      if (row) Object.assign(row, erased);
      return { success: true, data: { id: 'mail-1' } };
    });
    const first = await runSpeakerInvitationReminderScan(now);
    expect(harness.rows.get(key)).toMatchObject(erased);
    expect(harness.rows.get(key)?.body).not.toContain('Private routing notes');
    expect(first.sent).toBe(0);
    await runSpeakerInvitationReminderScan(now);
    expect(harness.rows.get(key)).toMatchObject(erased);
    expect(harness.rows.get(key)?.body).not.toContain('Private routing notes');
    expect(reminderMessages()).toHaveLength(1);
  });
  it('does not send when the speaker answers after selection', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    seedNotice('answered-late', SENT_AT);
    const original = harness.prisma.speakerComm.create;
    harness.prisma.speakerComm.create = async (args) => {
      const created = await original(args);
      const talk = harness.talks.get('answered-late');
      if (talk) talk.status = 'CONFIRMED';
      return created;
    };
    try {
      await runSpeakerInvitationReminderScan(now);
      expect(reminderMessages()).toEqual([]);
      expect(harness.rows.get('cfp-accepted-reminder-3-answered-late')).toBeTruthy();
      await runSpeakerInvitationReminderScan(now);
      expect(reminderMessages()).toEqual([]);
    } finally {
      harness.prisma.speakerComm.create = original;
    }
  });
  it('does not send when the deadline or the event start passes before the provider call', async () => {
    const now = new Date(SENT_AT.getTime() + 6 * DAY);
    const deadline = new Date(SENT_AT.getTime() + 7 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    seedNotice('deadline-race', SENT_AT);
    seedNotice('started-race', SENT_AT, {
      event: { ...talkFor('started-race').event, startDate: new Date(now.getTime() + 60_000) },
    });
    const original = harness.prisma.speakerComm.create;
    harness.prisma.speakerComm.create = async (args) => {
      const created = await original(args);
      const id = String(args.data.id);
      if (id.endsWith('deadline-race')) vi.setSystemTime(deadline);
      if (id.endsWith('started-race')) vi.setSystemTime(new Date(now.getTime() + 60_000));
      return created;
    };
    try {
      await runSpeakerInvitationReminderScan(now);
      expect(reminderMessages()).toEqual([]);
      expect(harness.rows.has('cfp-accepted-reminder-6-deadline-race')).toBe(true);
      expect(harness.rows.has('cfp-accepted-reminder-6-started-race')).toBe(true);
      vi.setSystemTime(deadline);
      await runSpeakerInvitationReminderScan(now);
      expect(reminderMessages()).toEqual([]);
    } finally {
      harness.prisma.speakerComm.create = original;
    }
  });
  it('does not lose a later reminder window when an earlier claim is skipped', async () => {
    const day3 = new Date(SENT_AT.getTime() + 3 * DAY);
    const day4 = new Date(SENT_AT.getTime() + 4 * DAY);
    const day6 = new Date(SENT_AT.getTime() + 6 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(day3);
    seedNotice('later-window', SENT_AT);
    const original = harness.prisma.speakerComm.create;
    harness.prisma.speakerComm.create = async (args) => {
      const created = await original(args);
      if (String(args.data.id).endsWith('-3-later-window')) vi.setSystemTime(day4);
      return created;
    };
    try {
      await runSpeakerInvitationReminderScan(day3);
      expect(reminderMessages()).toEqual([]);
      vi.setSystemTime(day6);
      await runSpeakerInvitationReminderScan(day6);
      expect(reminderMessages().map((message) => message.idempotencyKey)).toEqual([
        'cfp-accepted-reminder-6-later-window',
      ]);
    } finally {
      harness.prisma.speakerComm.create = original;
    }
  });
  it('retries a claim abandoned before the provider call once', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    seedNotice('crash-talk', SENT_AT);
    let stop = true;
    const findUnique = harness.prisma.speakerComm.findUnique;
    harness.prisma.speakerComm.findUnique = async (args) => {
      if (
        stop &&
        args.where.id === 'cfp-accepted-crash-talk' &&
        harness.rows.has('cfp-accepted-reminder-3-crash-talk')
      ) {
        stop = false;
        throw new Error('stopped before provider');
      }
      return findUnique(args);
    };
    try {
      await expect(runSpeakerInvitationReminderScan(now)).rejects.toThrow(/stopped before provider/);
      expect(harness.rows.get('cfp-accepted-reminder-3-crash-talk')).toMatchObject({
        status: 'SCHEDULED',
        sentAt: null,
      });
      expect(reminderMessages()).toEqual([]);
      await runSpeakerInvitationReminderScan(now);
      expect(reminderMessages().map((message) => message.idempotencyKey)).toEqual([
        'cfp-accepted-reminder-3-crash-talk',
      ]);
      expect(harness.rows.get('cfp-accepted-reminder-3-crash-talk')?.status).toBe('SENT');
    } finally {
      harness.prisma.speakerComm.findUnique = findUnique;
    }
  });
  it('does not count a reminder as sent when outcome writeback fails', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    seedNotice('writeback-talk', SENT_AT);
    const updateMany = harness.prisma.speakerComm.updateMany;
    harness.prisma.speakerComm.updateMany = async (args) => {
      if (args.data.status === 'SENT') throw new Error('writeback failed');
      return updateMany(args);
    };
    try {
      const result = await runSpeakerInvitationReminderScan(now);
      expect(result.sent).toBe(0);
      expect(result.reminders).toEqual([]);
      expect(harness.rows.get('cfp-accepted-reminder-3-writeback-talk')?.status).not.toBe('SENT');
    } finally {
      harness.prisma.speakerComm.updateMany = updateMany;
    }
  });
  it('redacts a leftover reminder claim after the invitation is erased', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    const alias = 'erased+0123456789ab@erased.invalid';
    seedNotice('erased-leftover', SENT_AT, { email: alias, talkTitle: 'Private routing notes' }, { recipientEmail: alias });
    harness.rows.set('cfp-accepted-reminder-3-erased-leftover', {
      id: 'cfp-accepted-reminder-3-erased-leftover',
      eventId: 'event-a',
      cfpSubmissionId: 'erased-leftover',
      recipientEmail: 'ada@example.com',
      recipientName: 'Ada Lovelace',
      commType: 'CONFIRM_ATTENDANCE',
      subject: 'Reminder: please respond to your Harbor Forum invitation',
      body: 'Private routing notes',
      status: 'SCHEDULED',
      sentAt: null,
      triggeredBy: 'speaker-invitation-reminder-3',
    });
    await scanAt(now);
    expect(reminderMessages()).toEqual([]);
    expect(harness.rows.get('cfp-accepted-reminder-3-erased-leftover')).toMatchObject({
      recipientEmail: alias,
      recipientName: 'Redacted',
      subject: '[redacted]',
      body: '[redacted]',
      status: 'SCHEDULED',
    });
  });
  it('does not restore or send a redacted reminder when the notice uses the same alias', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    const alias = 'erased+0123456789ab@erased.invalid';
    seedNotice('erased-retry', SENT_AT, { email: alias, talkTitle: 'Private routing notes' }, { recipientEmail: alias });
    harness.rows.set('cfp-accepted-reminder-3-erased-retry', {
      id: 'cfp-accepted-reminder-3-erased-retry',
      eventId: 'event-a',
      cfpSubmissionId: 'erased-retry',
      recipientEmail: alias,
      recipientName: 'Redacted',
      commType: 'CONFIRM_ATTENDANCE',
      subject: '[redacted]',
      body: '[redacted]',
      status: 'FAILED',
      sentAt: null,
      triggeredBy: 'speaker-invitation-reminder-3',
    });
    await scanAt(now);
    expect(reminderMessages()).toEqual([]);
    expect(harness.rows.get('cfp-accepted-reminder-3-erased-retry')).toMatchObject({
      recipientEmail: alias,
      subject: '[redacted]',
      body: '[redacted]',
      status: 'FAILED',
    });
  });
  it('retries an unsent reminder after the talk title changes', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('renamed-talk', SENT_AT, { talkTitle: 'Original title' });
    harness.rows.set('cfp-accepted-reminder-3-renamed-talk', {
      id: 'cfp-accepted-reminder-3-renamed-talk',
      eventId: 'event-a',
      cfpSubmissionId: 'renamed-talk',
      recipientEmail: 'ada@example.com',
      recipientName: 'Ada Lovelace',
      commType: 'CONFIRM_ATTENDANCE',
      subject: 'Reminder: please respond to your Harbor Forum invitation',
      body: 'Earlier reminder text',
      status: 'FAILED',
      sentAt: null,
      triggeredBy: 'speaker-invitation-reminder-3',
    });
    const talk = harness.talks.get('renamed-talk');
    if (talk) talk.talkTitle = 'Updated title';
    const updateMany = harness.prisma.speakerComm.updateMany;
    const writes: Record<string, unknown>[] = [];
    harness.prisma.speakerComm.updateMany = async (args) => {
      writes.push(args.data);
      return updateMany(args);
    };
    try {
      await scanAt(now);
      expect(reminderMessages()).toHaveLength(1);
      expect(reminderMessages()[0]?.text).toContain('Updated title');
      expect(harness.rows.get('cfp-accepted-reminder-3-renamed-talk')?.status).toBe('SENT');
      expect(harness.rows.get('cfp-accepted-reminder-3-renamed-talk')?.recipientEmail).toBe('ada@example.com');
      expect(writes.some((data) => Object.hasOwn(data, 'recipientEmail'))).toBe(false);
    } finally {
      harness.prisma.speakerComm.updateMany = updateMany;
    }
  });
  it('does not resend after an unknown outcome whose status write fails once', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('unknown-writeback', SENT_AT);
    harness.sendEmail.mockResolvedValue({
      success: false,
      outcome: 'unknown',
      error: 'Email delivery failed',
      code: 'ERR_EMAIL_002',
    });
    const updateMany = harness.prisma.speakerComm.updateMany;
    let failPending = true;
    harness.prisma.speakerComm.updateMany = async (args) => {
      if (failPending && args.where.status === 'PENDING' && args.data.status === 'PENDING') {
        failPending = false;
        throw new Error('pending write failed');
      }
      return updateMany(args);
    };
    try {
      await scanAt(now);
      expect(harness.rows.get('cfp-accepted-reminder-3-unknown-writeback')?.status).toBe('PENDING');
      await scanAt(now);
      expect(reminderMessages()).toHaveLength(1);
    } finally {
      harness.prisma.speakerComm.updateMany = updateMany;
    }
  });
  it('does not send when erasure commits before the refreshed eligibility check', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('erased-refresh', SENT_AT, { talkTitle: 'Private routing notes' });
    const alias = 'erased+0123456789ab@erased.invalid';
    const key = 'cfp-accepted-reminder-3-erased-refresh';
    const findUnique = harness.prisma.speakerComm.findUnique;
    harness.prisma.speakerComm.findUnique = async (args) => {
      // Alias only after the claim exists, so the first acceptance read after create is erased.
      if (args.where.id === 'cfp-accepted-erased-refresh' && harness.rows.has(key)) {
        const notice = harness.rows.get(args.where.id);
        const talk = harness.talks.get('erased-refresh');
        if (notice) notice.recipientEmail = alias;
        if (talk) talk.email = alias;
      }
      return findUnique(args);
    };
    try {
      await scanAt(now);
      expect(reminderMessages()).toEqual([]);
      const claim = harness.rows.get(key);
      expect(claim?.status).toBe('SCHEDULED');
      expect(JSON.stringify(claim)).not.toContain('ada@example.com');
      expect(JSON.stringify(claim)).not.toContain('Private routing notes');
      expect(claim?.recipientName).not.toContain('Ada');
    } finally {
      harness.prisma.speakerComm.findUnique = findUnique;
    }
  });
  it('retries a claim when the final pre-send reload fails', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('reload-crash', SENT_AT);
    let loads = 0;
    const findUnique = harness.prisma.speakerComm.findUnique;
    harness.prisma.speakerComm.findUnique = async (args) => {
      if (args.where.id === 'cfp-accepted-reload-crash') {
        loads += 1;
        if (loads === 2) throw new Error('reload failed before provider');
      }
      return findUnique(args);
    };
    try {
      await expect(scanAt(now)).rejects.toThrow(/reload failed before provider/);
      expect(reminderMessages()).toEqual([]);
      expect(harness.rows.get('cfp-accepted-reminder-3-reload-crash')?.status).toBe('SCHEDULED');
      await scanAt(now);
      expect(reminderMessages().map((message) => message.idempotencyKey)).toEqual([
        'cfp-accepted-reminder-3-reload-crash',
      ]);
    } finally {
      harness.prisma.speakerComm.findUnique = findUnique;
    }
  });
  it('retries a refused reminder when the failed-status write throws', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('refuse-writeback', SENT_AT);
    harness.sendEmail.mockResolvedValueOnce({
      success: false,
      outcome: 'refused',
      error: 'Email delivery failed',
      code: 'ERR_EMAIL_002',
    });
    const updateMany = harness.prisma.speakerComm.updateMany;
    let failFailed = true;
    harness.prisma.speakerComm.updateMany = async (args) => {
      if (failFailed && args.data.status === 'FAILED') {
        failFailed = false;
        throw new Error('failed write failed');
      }
      return updateMany(args);
    };
    try {
      await expect(scanAt(now)).rejects.toThrow(/were refused/);
      expect(harness.rows.get('cfp-accepted-reminder-3-refuse-writeback')?.status).toBe('FAILED');
      await scanAt(now);
      expect(reminderMessages()).toHaveLength(2);
      expect(harness.rows.get('cfp-accepted-reminder-3-refuse-writeback')?.status).toBe('SENT');
    } finally {
      harness.prisma.speakerComm.updateMany = updateMany;
    }
  });
  it('does not send again when both outcome writes fail after the provider attempt', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('lost-outcome', SENT_AT);
    const updateMany = harness.prisma.speakerComm.updateMany;
    harness.prisma.speakerComm.updateMany = async (args) => {
      if (args.data.status === 'SENT' || (args.where.status === 'PENDING' && args.data.status === 'PENDING')) {
        throw new Error('outcome write failed');
      }
      return updateMany(args);
    };
    try {
      await scanAt(now);
      expect(reminderMessages()).toHaveLength(1);
      expect(harness.rows.get('cfp-accepted-reminder-3-lost-outcome')?.status).toBe('PENDING');
      await scanAt(now);
      expect(reminderMessages()).toHaveLength(1);
    } finally {
      harness.prisma.speakerComm.updateMany = updateMany;
    }
  });
  it('redacts a leftover reminder claim after the invitation leaves the scan window', async () => {
    const alias = 'erased+0123456789ab@erased.invalid';
    const sentAt = new Date(SENT_AT.getTime() - 8 * DAY);
    seedNotice('aged-erased', sentAt, { email: alias }, { recipientEmail: alias, sentAt });
    harness.rows.set('cfp-accepted-reminder-3-aged-erased', {
      id: 'cfp-accepted-reminder-3-aged-erased',
      eventId: 'event-a',
      cfpSubmissionId: 'aged-erased',
      recipientEmail: 'ada@example.com',
      recipientName: 'Ada Lovelace',
      commType: 'CONFIRM_ATTENDANCE',
      subject: 'Reminder: please respond to your Harbor Forum invitation',
      body: 'Private routing notes',
      status: 'SCHEDULED',
      sentAt: null,
      triggeredBy: 'speaker-invitation-reminder-3',
    });
    await scanAt(SENT_AT);
    expect(reminderMessages()).toEqual([]);
    expect(harness.rows.get('cfp-accepted-reminder-3-aged-erased')).toMatchObject({
      recipientEmail: alias,
      recipientName: 'Redacted',
      subject: '[redacted]',
      body: '[redacted]',
    });
  });
  it('does not send when the deadline passes while waiting for a send slot', async () => {
    const now = new Date(SENT_AT.getTime() + 6 * DAY);
    const deadline = new Date(SENT_AT.getTime() + 7 * DAY);
    seedNotice('slot-deadline', SENT_AT);
    harness.sendEmail.mockImplementation(async (message: MailMessage & { beforeProviderSend?: () => Promise<boolean> }) => {
      vi.setSystemTime(deadline);
      if (message.beforeProviderSend && !(await message.beforeProviderSend())) {
        return { success: false, skipped: true, closed: true };
      }
      return { success: true, data: { id: 'mail-1' } };
    });
    await scanAt(now);
    await expect(harness.sendEmail.mock.results[0]?.value).resolves.toMatchObject({ skipped: true, closed: true });
    expect(harness.rows.get('cfp-accepted-reminder-6-slot-deadline')?.status).toBe('PENDING');
    await scanAt(now);
    expect(harness.sendEmail).toHaveBeenCalledTimes(1);
  });
  it('retries a reminder when the post-wait recheck throws before the provider call', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    seedNotice('recheck-throw', SENT_AT);
    let fail = true;
    const findUnique = harness.prisma.speakerComm.findUnique;
    harness.prisma.speakerComm.findUnique = async (args) => {
      const claim = harness.rows.get('cfp-accepted-reminder-3-recheck-throw');
      if (fail && claim?.status === 'PENDING' && args.where.id === 'cfp-accepted-reminder-3-recheck-throw') {
        fail = false;
        throw new Error('recheck unavailable');
      }
      return findUnique(args);
    };
    try {
      await scanAt(now);
      expect(harness.rows.get('cfp-accepted-reminder-3-recheck-throw')?.status).toBe('FAILED');
      await scanAt(now);
      expect(harness.rows.get('cfp-accepted-reminder-3-recheck-throw')?.status).toBe('SENT');
    } finally {
      harness.prisma.speakerComm.findUnique = findUnique;
    }
  });
  it('records the reminder send time when the provider accepts it', async () => {
    const now = new Date(SENT_AT.getTime() + 3 * DAY);
    const acceptedAt = new Date(now.getTime() + 5 * 60_000);
    seedNotice('sent-at', SENT_AT);
    harness.sendEmail.mockImplementation(async (message: MailMessage & { beforeProviderSend?: () => Promise<boolean> }) => {
      if (message.beforeProviderSend && !(await message.beforeProviderSend())) {
        return { success: false, skipped: true, closed: true };
      }
      vi.setSystemTime(acceptedAt);
      return { success: true, data: { id: 'mail-1' } };
    });
    await scanAt(now);
    expect(harness.rows.get('cfp-accepted-reminder-3-sent-at')?.sentAt).toEqual(acceptedAt);
  });
  it('registers the hourly reminder cron', () => {
    expect(speakerInvitationReminderCron.opts).toMatchObject({
      id: 'speaker-invitation-reminders',
      triggers: [{ cron: '0 * * * *' }],
      concurrency: { limit: 1 },
      retries: 2,
    });
  });
});
