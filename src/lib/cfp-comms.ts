/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from './db';
import { sendEmail } from './resend';
import { speakerCommSendTag } from '@/lib/resend-webhooks';
import { createLogger } from '@/lib/logger';
import { MAX_EMAIL_TEXT_LENGTH, normalizeEmailSubject, prepareEmailContent } from '@/lib/email-content';
import { publicAppUrl } from '@/lib/public-app-url';
import { speakerResponsePath } from '@/lib/speaker-invitation';
import {
  DEFAULT_CFP_COMMUNICATION_SETTINGS,
  formatTalkFormatLabel,
  formatTalkLevelLabel,
  renderCfpTemplate,
  type CfpCommunicationSettingsInput,
  type CfpTemplateMergeValues,
} from '@/lib/cfp-templates';
import type { CommStatus, SpeakerCommType } from '@prisma/client';

const log = createLogger('cfp-comms');
// PENDING is an exclusive in-flight claim, also retained after an unknown outcome.
// Never reclaim it automatically: a process can stop after the provider accepts mail.
const RETRYABLE_STATUSES: CommStatus[] = ['FAILED'];
export const CFP_DELIVERY_UNKNOWN = 'Email delivery outcome unknown. Check delivery before taking manual action.';

export interface CfpNotificationTarget {
  submissionId: string;
  eventId: string;
  eventSlug: string;
  email: string;
  firstName: string;
  lastName: string;
  talkTitle: string;
  talkFormat: string;
  talkLevel: string;
  eventName: string;
}

export type RenderedCfpEmail = {
  subject: string;
  html: string;
  text: string;
  commType: SpeakerCommType;
};

type NotifyCfpResult = {
  emailed: boolean;
  commType?: SpeakerCommType;
  alreadySent?: boolean;
  skipped?: boolean;
  error?: string;
  outcome?: "unknown";
};

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

async function loadSettings(eventId: string): Promise<CfpCommunicationSettingsInput> {
  const row = await prisma.cfpCommunicationSettings.findUnique({
    where: { eventId },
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
  return row ?? DEFAULT_CFP_COMMUNICATION_SETTINGS;
}

function mergeValues(
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput
): CfpTemplateMergeValues {
  return {
    firstName: target.firstName,
    eventName: target.eventName,
    talkTitle: target.talkTitle,
    talkFormat: formatTalkFormatLabel(target.talkFormat),
    talkLevel: formatTalkLevelLabel(target.talkLevel),
    reviewWindow: settings.reviewWindowText,
    decisionDate: settings.decisionDateText,
    statusUrl: publicAppUrl('/speaker'),
    nextSteps: settings.acceptedNextStepsText,
  };
}

function renderEmail(
  subjectTemplate: string,
  bodyTemplate: string,
  commType: SpeakerCommType,
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput
): RenderedCfpEmail {
  const values = mergeValues(target, settings);
  const subject = normalizeEmailSubject(renderCfpTemplate(subjectTemplate, values));
  const body = prepareEmailContent(renderCfpTemplate(bodyTemplate, values), 'plain');
  if (!subject || !body.ok) {
    throw new Error(body.ok ? 'Rendered CFP subject is empty' : body.error);
  }
  return { subject, html: body.html, text: body.text, commType };
}

export function buildCfpReceivedEmail(
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput = DEFAULT_CFP_COMMUNICATION_SETTINGS
): RenderedCfpEmail {
  return renderEmail(
    settings.receivedSubject,
    settings.receivedBody,
    'CFP_RECEIVED',
    target,
    settings
  );
}

/** True when `url` is its own token. A longer path that only shares a prefix does not count. */
function responseUrlAlreadyPresent(text: string, url: string): boolean {
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(url, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : text.charAt(at - 1);
    if (!continuesResponsePath(before) && !continuesResponsePathAt(text, at + url.length)) {
      return true;
    }
    from = at + url.length;
  }
  return false;
}

function continuesResponsePath(char: string): boolean {
  return char !== '' && /[A-Za-z0-9_~%/-]/.test(char);
}

function continuesResponsePathAt(text: string, index: number): boolean {
  const next = text.charAt(index);
  if (continuesResponsePath(next)) return true;
  return next === '.' && /[A-Za-z0-9_~%]/.test(text.charAt(index + 1));
}

function includeSpeakerResponseLink(
  email: RenderedCfpEmail,
  submissionId: string,
): RenderedCfpEmail {
  const url = publicAppUrl(speakerResponsePath(submissionId));
  if (responseUrlAlreadyPresent(email.text, url)) return email;
  const suffix = `\n\nRespond to this invitation: ${url}`;
  // A template that already filled the text limit must still send. Keep the
  // response link and shorten the preceding copy so the notice stays valid.
  const room = MAX_EMAIL_TEXT_LENGTH - suffix.length;
  const marker = '…';
  const base = email.text.length <= room
    ? email.text
    : `${email.text.slice(0, Math.max(0, room - marker.length)).trimEnd()}${marker}`;
  const prepared = prepareEmailContent(`${base}${suffix}`, 'plain');
  if (!prepared.ok) {
    throw new Error(prepared.error);
  }
  return { ...email, html: prepared.html, text: prepared.text };
}

export function buildCfpAcceptedEmail(
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput = DEFAULT_CFP_COMMUNICATION_SETTINGS
): RenderedCfpEmail {
  return includeSpeakerResponseLink(
    renderEmail(
      settings.acceptedSubject,
      settings.acceptedBody,
      'CFP_ACCEPTED',
      target,
      settings
    ),
    target.submissionId,
  );
}

export function buildCfpDeclinedEmail(
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput = DEFAULT_CFP_COMMUNICATION_SETTINGS
): RenderedCfpEmail {
  return renderEmail(
    settings.declinedSubject,
    settings.declinedBody,
    'CFP_DECLINED',
    target,
    settings
  );
}

function buildCfpWaitlistedEmail(target: CfpNotificationTarget): RenderedCfpEmail {
  const subject = normalizeEmailSubject(`Your ${target.eventName} proposal is waitlisted`);
  const body = prepareEmailContent(
    `Hi ${target.firstName},\n\nYour proposal “${target.talkTitle}” is on the waitlist for ${target.eventName}. We will contact you if a place becomes available.\n\nThe ${target.eventName} team`,
    'plain'
  );
  if (!body.ok) throw new Error(body.error);
  return { subject, html: body.html, text: body.text, commType: 'CFP_WAITLISTED' };
}

export function templateForStatus(
  target: CfpNotificationTarget,
  status: string,
  settings: CfpCommunicationSettingsInput = DEFAULT_CFP_COMMUNICATION_SETTINGS
): RenderedCfpEmail | null {
  if (status === 'ACCEPTED') return buildCfpAcceptedEmail(target, settings);
  if (status === 'DECLINED') return buildCfpDeclinedEmail(target, settings);
  if (status === 'WAITLISTED') return buildCfpWaitlistedEmail(target);
  return null;
}

function commTypeForStatus(status: string): SpeakerCommType | undefined {
  if (status === 'ACCEPTED') return 'CFP_ACCEPTED';
  if (status === 'DECLINED') return 'CFP_DECLINED';
  if (status === 'WAITLISTED') return 'CFP_WAITLISTED';
  return undefined;
}

async function deliverCfpEmail(
  target: CfpNotificationTarget,
  email: RenderedCfpEmail,
  deliveryKey: string,
  triggeredBy?: string
): Promise<NotifyCfpResult> {
  let claimed = false;
  try {
    await prisma.speakerComm.create({
      data: {
        id: deliveryKey,
        eventId: target.eventId,
        cfpSubmissionId: target.submissionId,
        recipientEmail: target.email,
        recipientName: `${target.firstName} ${target.lastName}`.trim(),
        commType: email.commType,
        subject: email.subject,
        body: email.text,
        status: 'PENDING',
        triggeredBy: triggeredBy ?? null,
      },
      select: { status: true },
    });
    claimed = true;
  } catch (error) {
    if (!hasPrismaCode(error, 'P2002')) {
      log.error('Failed to create CFP email delivery claim');
      return { emailed: false, commType: email.commType, error: 'Delivery log unavailable' };
    }
    let existing: {
      eventId: string;
      cfpSubmissionId: string | null;
      commType: SpeakerCommType;
      status: CommStatus;
    } | null;
    try {
      existing = await prisma.speakerComm.findUnique({
        where: { id: deliveryKey },
        select: {
          eventId: true,
          cfpSubmissionId: true,
          commType: true,
          status: true,
        },
      });
    } catch {
      log.error('Failed to inspect existing CFP email delivery claim');
      return {
        emailed: false,
        commType: email.commType,
        error: 'Delivery log unavailable',
      };
    }
    if (
      !existing ||
      existing.eventId !== target.eventId ||
      existing.cfpSubmissionId !== target.submissionId ||
      existing.commType !== email.commType
    ) {
      log.error('CFP email delivery key collision');
      return { emailed: false, commType: email.commType, error: 'Delivery key collision' };
    }
    if (existing.status === 'SENT' || existing.status === 'DELIVERED') {
      return { emailed: false, commType: email.commType, alreadySent: true };
    }
    if (existing.status === 'PENDING') {
      return { emailed: false, commType: email.commType, error: CFP_DELIVERY_UNKNOWN, outcome: 'unknown' };
    }
    if (RETRYABLE_STATUSES.includes(existing.status)) {
      const retry = await prisma.speakerComm.updateMany({
        where: { id: deliveryKey, status: { in: RETRYABLE_STATUSES } },
        data: { status: 'PENDING' },
      });
      claimed = retry.count === 1;
      if (!claimed) return { emailed: false, commType: email.commType, error: CFP_DELIVERY_UNKNOWN, outcome: 'unknown' };
    }
  }

  if (!claimed) {
    return { emailed: false, commType: email.commType, skipped: true };
  }

  let delivery: Awaited<ReturnType<typeof sendEmail>>;
  try {
    const tag = speakerCommSendTag(deliveryKey);
    delivery = await sendEmail({
      to: target.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      idempotencyKey: deliveryKey,
      ...(tag ? { tags: [tag] } : {}),
    });
  } catch {
    log.error('Unexpected CFP email provider failure');
    delivery = { success: false, error: 'Email delivery failed', code: 'ERR_EMAIL_002', outcome: 'unknown' };
  }

  const unknown = !delivery.success && !('skipped' in delivery && delivery.skipped) &&
    (!('outcome' in delivery) || delivery.outcome !== 'refused');
  try {
    const recorded = await prisma.speakerComm.updateMany({
      where: { id: deliveryKey, status: { in: ['PENDING'] } },
      data: delivery.success
        ? { status: 'SENT', sentAt: new Date(), subject: email.subject, body: email.text }
        : { status: unknown ? 'PENDING' : 'FAILED', sentAt: null, subject: email.subject, body: email.text },
    });
    // A tagged bounce can mark the in-flight acceptance BOUNCED before this
    // write. The provider already accepted the message, so the send time must
    // still start the response window. Leave the bounce status in place.
    if (delivery.success && recorded.count === 0) {
      await prisma.speakerComm.updateMany({
        where: { id: deliveryKey, status: 'BOUNCED', sentAt: null },
        data: { sentAt: new Date() },
      });
    }
  } catch {
    log.error('Failed to update CFP email delivery log');
    return { emailed: delivery.success, commType: email.commType, error: CFP_DELIVERY_UNKNOWN, outcome: 'unknown' };
  }

  return {
    emailed: delivery.success,
    commType: email.commType,
    skipped: 'skipped' in delivery ? delivery.skipped : undefined,
    error: unknown ? CFP_DELIVERY_UNKNOWN : delivery.success ? undefined : delivery.error,
    ...(unknown ? { outcome: 'unknown' as const } : {}),
  };
}

export async function notifyCfpReceived(
  target: CfpNotificationTarget
): Promise<NotifyCfpResult> {
  try {
    const settings = await loadSettings(target.eventId);
    return await deliverCfpEmail(
      target,
      buildCfpReceivedEmail(target, settings),
      `cfp-received-${target.submissionId}`
    );
  } catch {
    log.error('Failed to prepare CFP received email');
    return { emailed: false, commType: 'CFP_RECEIVED', error: 'Email preparation failed' };
  }
}

export async function notifyCfpStatusChange(
  target: CfpNotificationTarget,
  status: string,
  opts?: { triggeredBy?: string }
): Promise<NotifyCfpResult> {
  try {
    const settings = await loadSettings(target.eventId);
    const email = templateForStatus(target, status, settings);
    if (!email) return { emailed: false };
    return await deliverCfpEmail(
      target,
      email,
      `cfp-${email.commType.toLowerCase().replace('cfp_', '')}-${target.submissionId}`,
      opts?.triggeredBy
    );
  } catch {
    log.error('Failed to prepare CFP status email');
    return {
      emailed: false,
      commType: commTypeForStatus(status),
      error: 'Email preparation failed',
    };
  }
}

export { formatTalkFormatLabel, formatTalkLevelLabel } from '@/lib/cfp-templates';
