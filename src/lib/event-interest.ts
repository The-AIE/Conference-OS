/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Schema-free interest signup encoding on Event.earlyAccessEmails (#26).
 *
 * Plain emails = save-the-date / early access.
 * Prefixed `cfp:` entries = pre-CFP speaker interest ("notify me when CFP opens").
 */

export type InterestKind = 'save_the_date' | 'cfp_interest';

export const CFP_INTEREST_PREFIX = 'cfp:';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInterestEmail(email: string): string {
  return email.toLowerCase().trim();
}

export function isValidInterestEmail(email: string): boolean {
  return EMAIL_RE.test(normalizeInterestEmail(email));
}

/** Encode a list entry for storage in earlyAccessEmails. */
export function encodeInterestEntry(kind: InterestKind, email: string): string {
  const normalized = normalizeInterestEmail(email);
  return kind === 'cfp_interest'
    ? `${CFP_INTEREST_PREFIX}${normalized}`
    : normalized;
}

/** Extract the email portion of a stored entry (plain or cfp-prefixed). */
export function emailFromInterestEntry(entry: string): string {
  const trimmed = entry.trim();
  if (trimmed.toLowerCase().startsWith(CFP_INTEREST_PREFIX)) {
    return trimmed.slice(CFP_INTEREST_PREFIX.length).toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function interestEntryKind(entry: string): InterestKind {
  return entry.trim().toLowerCase().startsWith(CFP_INTEREST_PREFIX)
    ? 'cfp_interest'
    : 'save_the_date';
}

/** True when this exact kind+email is already on the list. */
export function hasInterestEntry(
  entries: string[],
  kind: InterestKind,
  email: string
): boolean {
  const target = encodeInterestEntry(kind, email).toLowerCase();
  return entries.some((entry) => entry.trim().toLowerCase() === target);
}

export function parseInterestKind(raw: unknown): InterestKind {
  if (raw === 'cfp_interest' || raw === 'cfp' || raw === 'speaker') {
    return 'cfp_interest';
  }
  return 'save_the_date';
}
