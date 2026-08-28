/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for the public contact form (#1123).
 *
 * Categories drive event-scoped support queue routing and tag the best-effort
 * organizer notification. Persistence itself lives in support/form-intake.
 */

import { escapeHtml } from '@/lib/safe-html';

/** Exact labels from issue #1123. */
export const CONTACT_CATEGORIES = [
  'General',
  'Sponsor',
  'Speak',
  'Volunteer',
  'Partner',
] as const;

export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];

export type ContactQueueSlug = 'sponsors' | 'speakers' | 'partners' | 'general';

export const CONTACT_MESSAGE_MAX = 2_000;
export const CONTACT_NAME_MAX = 120;

export function isContactCategory(value: unknown): value is ContactCategory {
  return (
    typeof value === 'string' &&
    (CONTACT_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Fixed public-form category routing; callers still scope the lookup by event. */
export function contactQueueSlug(category: ContactCategory): ContactQueueSlug {
  switch (category) {
    case 'Sponsor':
      return 'sponsors';
    case 'Speak':
      return 'speakers';
    case 'Partner':
      return 'partners';
    case 'Volunteer':
    case 'General':
      return 'general';
  }
}

export function contactSubject(params: {
  category: ContactCategory;
  orgName?: string | null;
}): string {
  const org = params.orgName?.trim() || 'Website';
  return `[Contact · ${params.category}] ${org}`;
}

export function buildContactEmailBodies(params: {
  category: ContactCategory;
  visitorEmail: string;
  visitorName?: string | null;
  message?: string | null;
  orgName?: string | null;
}): { subject: string; html: string; text: string } {
  const subject = contactSubject({
    category: params.category,
    orgName: params.orgName,
  });
  const name = params.visitorName?.trim() || null;
  const message = params.message?.trim() || null;

  const textLines = [
    'New contact form submission',
    '',
    `Category: ${params.category}`,
    `From: ${params.visitorEmail}`,
    name ? `Name: ${name}` : null,
    '',
    message ? `Message:\n${message}` : 'Message: (none)',
    '',
    '—',
    'Reply directly to this email to reach the visitor.',
  ].filter((line): line is string => line !== null);

  const text = textLines.join('\n');

  const html = `<p>New contact form submission</p>
<ul>
<li><strong>Category:</strong> ${escapeHtml(params.category)}</li>
<li><strong>From:</strong> ${escapeHtml(params.visitorEmail)}</li>
${name ? `<li><strong>Name:</strong> ${escapeHtml(name)}</li>` : ''}
</ul>
${
  message
    ? `<p><strong>Message:</strong></p><p style="white-space:pre-wrap">${escapeHtml(message)}</p>`
    : '<p><em>No message provided.</em></p>'
}
<p style="color:#666;font-size:12px">Reply directly to this email to reach the visitor.</p>`;

  return { subject, html, text };
}

export function buildContactOrganizerNotification(params: {
  category: ContactCategory;
  visitorEmail: string;
  visitorName?: string | null;
  message?: string | null;
  orgName?: string | null;
  caseNumber: number;
  caseUrl: string;
}): { subject: string; html: string; text: string } {
  const base = buildContactEmailBodies(params);
  const caseToken = `[CASE-${params.caseNumber}]`;
  const safeCaseUrl = escapeHtml(params.caseUrl);
  const replyInstruction = `Open ${caseToken} in the support desk to reply: ${params.caseUrl}`;

  return {
    subject: `${caseToken} ${base.subject}`,
    text: base.text.replace(
      'Reply directly to this email to reach the visitor.',
      replyInstruction,
    ),
    html: base.html.replace(
      '<p style="color:#666;font-size:12px">Reply directly to this email to reach the visitor.</p>',
      `<p><a href="${safeCaseUrl}">Open ${escapeHtml(caseToken)} in the support desk to reply</a></p>`,
    ),
  };
}
