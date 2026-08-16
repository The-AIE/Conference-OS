/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Email bodies for the existing-user sign-in-token path (#1222).
 * New users get Clerk's own invitation email (notify: true).
 *
 * The sign-in URL contains Clerk's ticket — callers must not log it.
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildPartnerOnboardingSignInEmailHtml(input: {
  companyName: string;
  eventName: string | null;
  signInUrl: string;
}): string {
  const company = escapeHtml(input.companyName);
  const event = input.eventName ? escapeHtml(input.eventName) : null;
  const href = escapeHtml(input.signInUrl);
  const eventLine = event
    ? ` for <strong>${event}</strong>`
    : "";
  return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>Hello,</p>
<p>You've been invited to finish onboarding for <strong>${company}</strong>${eventLine}.</p>
<p>Open the secure link below to sign in and complete your company profile, contacts, and logo. The link is single-use and expires in 24 hours.</p>
<p><a href="${href}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Continue onboarding</a></p>
<p style="font-size:12px;color:#888">If you were not expecting this, ignore the email and tell the event organizer.</p>
</body></html>`;
}

export function buildPartnerOnboardingSignInEmailText(input: {
  companyName: string;
  eventName: string | null;
  signInUrl: string;
}): string {
  const eventLine = input.eventName ? ` for ${input.eventName}` : "";
  return [
    "Hello,",
    "",
    `You've been invited to finish onboarding for ${input.companyName}${eventLine}.`,
    "Open the secure link below to sign in and complete your company profile, contacts, and logo.",
    "The link is single-use and expires in 24 hours.",
    "",
    `Continue onboarding: ${input.signInUrl}`,
    "",
    "If you were not expecting this, ignore the email and tell the event organizer.",
  ].join("\n");
}
