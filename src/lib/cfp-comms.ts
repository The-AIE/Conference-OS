/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from './db';
import { sendEmail } from './resend';
import { createLogger } from '@/lib/logger';
import { normalizeEmailSubject, prepareEmailContent } from '@/lib/email-content';
import { publicAppUrl } from '@/lib/public-app-url';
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
const RETRYABLE_STATUSES: CommStatus[] = ['PENDING', 'FAILED'];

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

export function buildCfpAcceptedEmail(
  target: CfpNotificationTarget,
  settings: CfpCommunicationSettingsInput = DEFAULT_CFP_COMMUNICATION_SETTINGS
): RenderedCfpEmail {
  return renderEmail(
    settings.acceptedSubject,
    settings.acceptedBody,
    'CFP_ACCEPTED',
    target,
    settings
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
  let status: CommStatus | null = null;
  try {
    const row = await prisma.speakerComm.create({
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
    status = row.status;
  } catch (error) {
    if (!hasPrismaCode(error, 'P2002')) {
      log.error('Failed to create CFP email delivery claim', error);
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
    } catch (lookupError) {
      log.error('Failed to inspect existing CFP email delivery claim', lookupError);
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
    status = existing.status;
  }

  if (!status || !RETRYABLE_STATUSES.includes(status)) {
    return { emailed: false, commType: email.commType, skipped: true };
  }

  let delivery: Awaited<ReturnType<typeof sendEmail>>;
  try {
    delivery = await sendEmail({
      to: target.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      idempotencyKey: deliveryKey,
    });
  } catch (error) {
    log.error('Unexpected CFP email provider failure', error);
    delivery = { success: false, error: 'Email delivery failed', code: 'ERR_EMAIL_002' };
  }

  try {
    await prisma.speakerComm.updateMany({
      where: { id: deliveryKey, status: { in: RETRYABLE_STATUSES } },
      data: delivery.success
        ? { status: 'SENT', sentAt: new Date(), subject: email.subject, body: email.text }
        : { status: 'FAILED', sentAt: null, subject: email.subject, body: email.text },
    });
  } catch (error) {
    log.error('Failed to update CFP email delivery log', error);
  }

  return {
    emailed: delivery.success,
    commType: email.commType,
    skipped: 'skipped' in delivery ? delivery.skipped : undefined,
    error: delivery.success ? undefined : delivery.error,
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
  } catch (error) {
    log.error('Failed to prepare CFP received email', error);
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
  } catch (error) {
    log.error('Failed to prepare CFP status email', error);
    return {
      emailed: false,
      commType: commTypeForStatus(status),
      error: 'Email preparation failed',
    };
  }
}

export { formatTalkFormatLabel, formatTalkLevelLabel } from '@/lib/cfp-templates';
