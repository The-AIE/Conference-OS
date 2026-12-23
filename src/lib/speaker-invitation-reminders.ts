/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { normalizeEmailSubject, prepareEmailContent } from '@/lib/email-content';
import { publicAppUrl } from '@/lib/public-app-url';
import {
  speakerInvitationState,
  speakerResponsePath,
} from '@/lib/speaker-invitation';
import { speakerInvitationHasOtherPresenters } from '@/lib/speaker-response';

export const SPEAKER_INVITATION_REMINDER_DAYS = [3, 6] as const;
export type SpeakerInvitationReminderDay = (typeof SPEAKER_INVITATION_REMINDER_DAYS)[number];

export type SpeakerInvitationSession = {
  id?: string;
  eventId: string;
  title?: string | null;
  speakerName: string | null;
  speakerClerkUserId: string | null;
  speakers: { id: string; name: string; clerkUserId: string | null }[];
};

/** Acceptance-notice row plus the talk fields the reminder decision reads. */
export type SpeakerAcceptanceNotice = {
  id: string;
  eventId: string;
  recipientEmail: string;
  status: string;
  sentAt: Date | null;
  commType: string;
  cfpSubmission: null | {
    id: string;
    eventId: string;
    sessionId?: string | null;
    email: string;
    status: string;
    firstName: string;
    lastName: string;
    talkTitle: string;
    coPresentersJson: string | null;
    clerkUserId: string | null;
    event: {
      name: string;
      slug: string;
      demoMode: boolean | null;
      startDate: Date;
    };
    session: SpeakerInvitationSession | null;
  };
};

export type SpeakerInvitationReminderChoice = {
  day: SpeakerInvitationReminderDay;
  deadline: Date;
};

/**
 * One reminder window, or none. The clock already refuses unsent, bounced,
 * answered, and overdue notices, and it never asks for both days at once.
 * Demo events, started events, and ambiguous recipients are skipped here.
 */
export function selectSpeakerInvitationReminder(
  notice: SpeakerAcceptanceNotice,
  now: Date,
): SpeakerInvitationReminderChoice | null {
  const talk = notice.cfpSubmission;
  if (!talk) return null;
  if (notice.commType !== 'CFP_ACCEPTED') return null;
  if (notice.id !== `cfp-accepted-${talk.id}`) return null;
  if (talk.eventId !== notice.eventId) return null;
  if (talk.event.demoMode === true) return null;
  if (!(talk.event.startDate instanceof Date) || !Number.isFinite(talk.event.startDate.getTime())) {
    return null;
  }
  if (!(talk.event.startDate > now)) return null;
  if (talk.email.trim().toLowerCase() !== notice.recipientEmail.trim().toLowerCase()) return null;
  if (notice.recipientEmail.trim().toLowerCase().endsWith('@erased.invalid')) return null;
  if (talk.email.trim().toLowerCase().endsWith('@erased.invalid')) return null;
  if (speakerInvitationHasOtherPresenters(talk, talk.session)) return null;

  const window = speakerInvitationState(
    { sentAt: notice.sentAt, status: notice.status, submissionStatus: talk.status },
    now,
  );
  if (window.state !== 'pending' || window.reminder === null) return null;
  return { day: window.reminder, deadline: window.deadline };
}

export function speakerInvitationReminderDeliveryKey(
  submissionId: string,
  day: SpeakerInvitationReminderDay,
): string {
  return `cfp-accepted-reminder-${day}-${submissionId}`;
}

export function buildSpeakerInvitationReminderEmail(input: {
  firstName: string;
  eventName: string;
  talkTitle: string;
  submissionId: string;
  deadline: Date;
}): { subject: string; text: string; html: string; url: string } | null {
  const url = publicAppUrl(speakerResponsePath(input.submissionId));
  const subject = normalizeEmailSubject(
    `Reminder: please respond to your ${input.eventName} invitation`,
  );
  const prepared = prepareEmailContent(
    [
      `Hi ${input.firstName},`,
      '',
      `Your talk “${input.talkTitle}” was accepted for ${input.eventName}. Please accept or decline by ${input.deadline.toUTCString()}.`,
      '',
      `Respond to this invitation: ${url}`,
      '',
      `The ${input.eventName} team`,
    ].join('\n'),
    'plain',
  );
  if (!subject || !prepared.ok || !prepared.text.includes(url)) return null;
  return { subject, text: prepared.text, html: prepared.html, url };
}
