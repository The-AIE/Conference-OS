/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001 PR 3: one comparison key for "is this the same person?" checks when
 * people are added (registrations, CFP, importers, Possible duplicates).
 * These are comparison keys, not display values — never write them back over
 * what the person typed.
 */

import {
  actorVerifiedEmails,
  type VerifiedEmailSource,
} from '@/lib/identity/verified-emails';

/**
 * Exactly the characters `String.prototype.trim` removes: ECMAScript
 * WhiteSpace plus LineTerminator. SQL email matching trims this same set
 * (normalized-email-sql.ts), so a stored "\tJane@Example.com\r\n" and a typed
 * "jane@example.com" normalize alike on both sides. people-normalize.test.ts
 * pins it against the JavaScript engine for every BMP code point.
 */
export const EMAIL_TRIM_CHARACTERS =
  '\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680' +
  '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A' +
  '\u2028\u2029\u202F\u205F\u3000\uFEFF';

/** Trim (EMAIL_TRIM_CHARACTERS) + lowercase; empty or non-string → null. */
export function normalizeEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized || null;
}

/**
 * True only when `email` is one of the signed-in actor's verified addresses,
 * primary or secondary. The identity adapter keeps only verified addresses in
 * `email` and `verifiedEmails` (src/lib/identity/clerk.ts), so a match means
 * the caller owns the address; an unverified address on the account never
 * counts.
 */
export function callerHasVerifiedEmail(
  actor: VerifiedEmailSource | null | undefined,
  email: string | null | undefined,
): boolean {
  const submitted = normalizeEmail(email);
  return submitted !== null && actorVerifiedEmails(actor).includes(submitted);
}

/** A lone middle initial such as "r" or "r." between first and last name. */
const MIDDLE_INITIAL = /^\p{L}\.?$/u;

/**
 * Trim, collapse whitespace, lowercase, and drop middle initials so
 * "Mark R. Hinkle" and "mark  hinkle" compare equal. First and last tokens are
 * always kept, so a two-token name like "J. Smith" is unchanged.
 */
export function normalizePersonName(
  value: string | null | undefined,
): string | null {
  if (typeof value !== 'string') return null;
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (tokens.length <= 2) return tokens.join(' ');
  const middle = tokens.slice(1, -1).filter((token) => !MIDDLE_INITIAL.test(token));
  return [tokens[0], ...middle, tokens[tokens.length - 1]].join(' ');
}

/** Name key from separate first/last fields ("Mark R." + "Hinkle"). */
export function personNameKey(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): string | null {
  return normalizePersonName([firstName ?? '', lastName ?? ''].join(' '));
}
