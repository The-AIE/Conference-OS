/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Post-purchase registration confirmation email (#20 chargeback defense).
 * Includes event name, date, and a refund-policy link. Delivery is best-effort:
 * callers must not fail the Stripe webhook on email errors.
 */

import { format } from 'date-fns';
import { buildConfirmationUrl } from '@/lib/confirmation-token';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { escapeHtml } from '@/lib/safe-html';
import {
  formatEventDateInTimeZone,
  formatTicketRefundTransferDeadline,
} from '@/lib/ticket-refund-deadline';

export type RegistrationConfirmationEmailInput = {
  to: string;
  firstName: string;
  lastName: string;
  eventName: string;
  eventStartDate: Date;
  /** Event IANA timezone; used to compute the refund/transfer deadline. */
  eventTimezone?: string;
  eventSlug: string;
  registrationId: string;
  ticketName: string;
  /** Optional absolute origin; falls back to NEXT_PUBLIC_APP_URL. */
  appOrigin?: string;
  /** Test seam. */
  send?: typeof sendEmail;
};

function resolveOrigin(appOrigin?: string): string {
  const raw =
    appOrigin?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    'https://conferenceos.app';
  return raw.replace(/\/$/, '');
}

export function buildRegistrationConfirmationEmailContent(input: {
  firstName: string;
  lastName: string;
  eventName: string;
  eventStartDate: Date;
  eventTimezone?: string;
  ticketName: string;
  registrationId: string;
  refundsUrl: string;
  confirmationUrl: string;
}): { subject: string; html: string; text: string } {
  const name = `${input.firstName} ${input.lastName}`.trim() || 'there';
  // Event date and refund deadline must be expressed in the same zone: with
  // the date in server-local time and the deadline in event-local time, a
  // cross-midnight event reads as an eight-day window (#1129).
  const eventDate =
    (input.eventTimezone
      ? formatEventDateInTimeZone(input.eventStartDate, input.eventTimezone)
      : null) ?? format(input.eventStartDate, 'MMMM d, yyyy');
  const deadlineLabel = input.eventTimezone
    ? formatTicketRefundTransferDeadline(
        input.eventStartDate,
        input.eventTimezone
      )
    : null;
  const subject = `Registration confirmed — ${input.eventName}`;
  const safeName = escapeHtml(name);
  const safeEvent = escapeHtml(input.eventName);
  const safeDate = escapeHtml(eventDate);
  const safeTicket = escapeHtml(input.ticketName);
  const safeRegId = escapeHtml(input.registrationId);
  const safeRefunds = escapeHtml(input.refundsUrl);
  const safeConfirm = escapeHtml(input.confirmationUrl);
  const deadlineClause = deadlineLabel
    ? ` through ${escapeHtml(deadlineLabel)}`
    : '';
  const deadlineText = deadlineLabel ? ` through ${deadlineLabel}` : '';

  const html = `
<p>Hi ${safeName},</p>
<p>Your registration for <strong>${safeEvent}</strong> is confirmed.</p>
<ul>
  <li><strong>Event:</strong> ${safeEvent}</li>
  <li><strong>Date:</strong> ${safeDate}</li>
  <li><strong>Ticket:</strong> ${safeTicket}</li>
  <li><strong>Confirmation ID:</strong> ${safeRegId}</li>
</ul>
<p><a href="${safeConfirm}">View your confirmation</a></p>
<p>Refunds and transfers are governed by our
<a href="${safeRefunds}">refund policy</a>${deadlineClause}.</p>
<p>See you at the event.</p>
`.trim();

  const text = [
    `Hi ${name},`,
    '',
    `Your registration for ${input.eventName} is confirmed.`,
    `Event: ${input.eventName}`,
    `Date: ${eventDate}`,
    `Ticket: ${input.ticketName}`,
    `Confirmation ID: ${input.registrationId}`,
    '',
    `View your confirmation: ${input.confirmationUrl}`,
    `Refund policy: ${input.refundsUrl}`,
    `Refunds and transfers are governed by our refund policy${deadlineText}.`,
    '',
    'See you at the event.',
  ].join('\n');

  return { subject, html, text };
}

export async function sendRegistrationConfirmationEmail(
  input: RegistrationConfirmationEmailInput
): Promise<
  | { sent: true; id?: string }
  | { sent: false; reason: 'resend_unconfigured' | 'delivery_failed' }
> {
  if (!isResendConfigured() && !input.send) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const origin = resolveOrigin(input.appOrigin);
  const refundsUrl = `${origin}/refunds`;
  // Guests have no Clerk session; bare registrationId is not a capability.
  // Match checkout success_url: signed token via issueConfirmationToken.
  const confirmationUrl = buildConfirmationUrl(
    input.eventSlug,
    input.registrationId,
    { baseUrl: origin }
  );
  const content = buildRegistrationConfirmationEmailContent({
    firstName: input.firstName,
    lastName: input.lastName,
    eventName: input.eventName,
    eventStartDate: input.eventStartDate,
    eventTimezone: input.eventTimezone,
    ticketName: input.ticketName,
    registrationId: input.registrationId,
    refundsUrl,
    confirmationUrl,
  });

  const send = input.send ?? sendEmail;
  const delivery = await send({
    to: input.to,
    subject: content.subject,
    html: content.html,
    text: content.text,
    idempotencyKey: `registration-confirmation:${input.registrationId}`,
  });

  if (delivery.success) {
    return { sent: true };
  }
  if ('skipped' in delivery && delivery.skipped) {
    return { sent: false, reason: 'resend_unconfigured' };
  }
  return { sent: false, reason: 'delivery_failed' };
}

/**
 * #2001: sent to an existing registrant when someone tried to register the
 * same email again without proving they own it. Same sender and signed
 * confirmation link as the confirmation email.
 */
export function buildRegistrationRecoveryEmailContent(input: {
  firstName: string;
  eventName: string;
  confirmationUrl: string;
}): { subject: string; html: string; text: string } {
  const name = input.firstName.trim() || 'there';
  const subject = `Your registration for ${input.eventName}`;
  const html = `
<p>Hi ${escapeHtml(name)},</p>
<p>Someone just tried to register for <strong>${escapeHtml(input.eventName)}</strong> with this email address. You already have a registration for this event, so no second ticket was created.</p>
<p><a href="${escapeHtml(input.confirmationUrl)}">View your registration</a></p>
<p>If this wasn't you, you can ignore this email.</p>
`.trim();
  const text = [
    `Hi ${name},`,
    '',
    `Someone just tried to register for ${input.eventName} with this email address. You already have a registration for this event, so no second ticket was created.`,
    '',
    `View your registration: ${input.confirmationUrl}`,
    '',
    "If this wasn't you, you can ignore this email.",
  ].join('\n');
  return { subject, html, text };
}

export async function sendRegistrationRecoveryEmail(input: {
  to: string;
  firstName: string;
  eventName: string;
  eventSlug: string;
  registrationId: string;
  /** Throttle window index; one delivery per registration per window. */
  windowStart: number;
  appOrigin?: string;
  send?: typeof sendEmail;
}): Promise<{ sent: true } | { sent: false; reason: 'resend_unconfigured' | 'delivery_failed' }> {
  if (!isResendConfigured() && !input.send) {
    return { sent: false, reason: 'resend_unconfigured' };
  }
  const origin = resolveOrigin(input.appOrigin);
  const content = buildRegistrationRecoveryEmailContent({
    firstName: input.firstName,
    eventName: input.eventName,
    confirmationUrl: buildConfirmationUrl(input.eventSlug, input.registrationId, {
      baseUrl: origin,
    }),
  });
  const delivery = await (input.send ?? sendEmail)({
    to: input.to,
    ...content,
    idempotencyKey: `registration-recovery:${input.registrationId}:${input.windowStart}`,
  });
  if (delivery.success) return { sent: true };
  if ('skipped' in delivery && delivery.skipped) {
    return { sent: false, reason: 'resend_unconfigured' };
  }
  return { sent: false, reason: 'delivery_failed' };
}
