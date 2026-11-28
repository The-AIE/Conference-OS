/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail, normalizeSubjectEmail, subjectLedgerKey,
} from './alias';
import { phoneDigits } from './phone-lookup';

const REDACTED_TEXT = '[redacted]';
// URL path/query delimiters also bound addresses in free text.
const ADDRESS_ATOM = /[A-Za-z0-9!#$%'*+\^_`{|}~.-]/u;
const DOMAIN_ATOM = /[A-Za-z0-9.-]/u;
const EMAIL_WRAPPER = /['`{}*_~|]/;
/** Glue that would make a digit run part of a longer token. */
const PHONE_GLUE = /[A-Za-z0-9!#$%'*+\^_`{|}~]/;
const ID_ATOM = /[A-Za-z0-9_-]/;
/** Spaces join multi-digit groups (optionally parenthesized), not single prose digits.
 * Periods join digits directly; sentence punctuation and newlines end a number. */
function phoneSeparatorAt(value: string, at: number): boolean {
  const char = value[at];
  if (char === '-' || char === '(' || char === ')') return true;
  if (char === '.') return isDigit(value[at + 1] ?? '');
  if (char !== ' ') return false;
  const next = at + (value[at + 1] === '(' ? 2 : 1);
  return isDigit(value[next] ?? '') && isDigit(value[next + 1] ?? '');
}
type RedactSubject = {
  subjectEmail: string;
  emails: readonly string[];
  phones: ReadonlySet<string>;
  clerk: ReadonlySet<string>;
  /** Exact record ids already tied to the subject (registration, contact, …). */
  ids?: readonly string[];
};
function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}
function isOutside(char: string | undefined, atom: RegExp): boolean {
  return char === undefined || !atom.test(char);
}
/** Read complete Unicode boundaries even when looking backward at a low surrogate. */
function boundaryCharacter(value: string, index: number): string | undefined {
  if (index < 0 || index >= value.length) return undefined;
  const unit = value.charCodeAt(index);
  const start = unit >= 0xdc00 && unit <= 0xdfff && index > 0 ? index - 1 : index;
  return String.fromCodePoint(value.codePointAt(start)!);
}
function byLengthDesc(left: string, right: string): number {
  return right.length - left.length || (left < right ? -1 : left > right ? 1 : 0);
}

/** Whole-token ranges of `needle` (lowercased only for email) bounded by `atom`, with email prose punctuation when requested. */
function tokenRanges(value: string, needle: string, atom: RegExp, emailBoundary = false): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (needle.length === 0 || needle.length > value.length) return ranges;
  const lower = emailBoundary ? value.toLowerCase() : value;
  const direct = lower.length === value.length;
  let from = 0;
  while (from <= value.length - needle.length) {
    let at = -1;
    if (direct) {
      at = lower.indexOf(needle, from);
      if (at < 0) break;
    } else {
      at = from;
      let found = false;
      while (at <= value.length - needle.length) {
        let same = true;
        for (let index = 0; index < needle.length; index += 1) {
          if (value[at + index]!.toLowerCase() !== needle[index]) {
            same = false;
            break;
          }
        }
        if (same) {
          found = true;
          break;
        }
        at += 1;
      }
      if (!found) break;
    }
    let beforeAt = at - 1;
    const afterAt = at + needle.length;
    let boundaryAfter = afterAt;
    if (emailBoundary) {
      // Quotes, braces, and Markdown wrap addresses, but may also occur inside a
      // different local part: not'ada@example.com must remain a different person.
      let wrapperStart = beforeAt;
      while (wrapperStart >= 0 && EMAIL_WRAPPER.test(value[wrapperStart]!)) wrapperStart -= 1;
      const opening = value.slice(wrapperStart + 1, at);
      const closing = [...opening].reverse().map((char) => char === '{' ? '}' : char === '}' ? '{' : char).join('');
      if (opening && value.startsWith(closing, afterAt)) beforeAt = wrapperStart;
      // A run of final dots is punctuation only if no domain continuation follows.
      while (value[boundaryAfter] === '.') boundaryAfter += 1;
    }
    if (isOutside(boundaryCharacter(value, beforeAt), atom) &&
        isOutside(boundaryCharacter(value, boundaryAfter), emailBoundary ? DOMAIN_ATOM : atom)) {
      ranges.push([at, afterAt]);
      from = afterAt;
    } else {
      from = at + 1;
    }
  }
  return ranges;
}

type PhoneSpan = { start: number; end: number; digits: string };

/** Scan each complete digit run once, including all accepted separators. */
function matchingPhoneSpans(value: string, subjectDigits: string): PhoneSpan[] {
  const spans: PhoneSpan[] = [];
  for (let start = 0; start < value.length; start += 1) {
    if (value[start] !== '+' && !isDigit(value[start]!)) continue;
    const boundary = isOutside(value[start - 1], PHONE_GLUE);
    let cursor = start + (value[start] === '+' ? 1 : 0);
    let end = cursor;
    let digits = '';
    while (cursor < value.length) {
      const char = value[cursor]!;
      if (isDigit(char)) {
        digits += char;
        end = cursor + 1;
      } else if (!digits.length || !phoneSeparatorAt(value, cursor)) break;
      cursor += 1;
    }
    if (boundary && digits && isOutside(value[end], PHONE_GLUE) && phoneDigits(digits) === subjectDigits) {
      spans.push({ start, end, digits });
    }
    // Never reconsider the suffix of a longer number as a separate phone.
    start = Math.max(start, end - 1);
  }
  return spans;
}

function emailRanges(value: string, email: string): Array<[number, number]> {
  return tokenRanges(value, normalizeSubjectEmail(email), ADDRESS_ATOM, true);
}
/** True when `value` is exactly one of the normalized addresses. */
export function emailValueMatches(value: unknown, emails: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = normalizeSubjectEmail(value);
  return emails.some((email) => normalizeSubjectEmail(email) === normalized);
}
function stringMentionsSubject(
  value: string, emails: readonly string[], phones: Iterable<string>, ids: readonly string[],
): boolean {
  if (emails.some((email) => emailRanges(value, email).length > 0)) return true;
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length > 0 && matchingPhoneSpans(value, digits).length > 0) return true;
  }
  return ids.some((id) => id.length > 0 && tokenRanges(value, id, ID_ATOM).length > 0);
}
/** Walk a JSON value. A leaf matches as a whole value or as a whole token. */
export function valueMentionsSubject(
  value: unknown, emails: readonly string[], phones: Iterable<string>, ids: readonly string[] = [],
): boolean {
  if (typeof value === 'string') return stringMentionsSubject(value, emails, phones, ids);
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    const digits = String(Math.abs(value));
    for (const phone of phones) {
      const needle = phoneDigits(phone);
      if (needle.length > 0 && needle === digits) return true;
    }
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => valueMentionsSubject(item, emails, phones, ids));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(([key, item]) =>
      stringMentionsSubject(key, emails, phones, ids) || valueMentionsSubject(item, emails, phones, ids),
    );
  }
  return false;
}
type Replacement = { start: number; end: number; text: string };
function applyReplacements(value: string, ranges: readonly Replacement[]): string {
  const ordered = [...ranges].sort((left, right) => left.start - right.start || right.end - left.end);
  let out = '';
  let cursor = 0;
  for (const range of ordered) {
    if (range.start < cursor) continue;
    out += value.slice(cursor, range.start) + range.text;
    cursor = range.end;
  }
  return out + value.slice(cursor);
}
function replaceSubjectTokens(
  value: string, emails: readonly string[], phones: readonly string[], ids: readonly string[], alias: string,
): string {
  const ranges: Replacement[] = [];
  for (const email of emails) {
    for (const [start, end] of emailRanges(value, email)) {
      ranges.push({ start, end, text: alias });
    }
  }
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length === 0) continue;
    for (const span of matchingPhoneSpans(value, digits)) {
      ranges.push({ start: span.start, end: span.end, text: REDACTED_TEXT });
    }
  }
  for (const id of ids) {
    for (const [start, end] of tokenRanges(value, id, ID_ATOM)) {
      ranges.push({ start, end, text: REDACTED_TEXT });
    }
  }
  return applyReplacements(value, ranges);
}
export function redactString(value: string, bag: RedactSubject): string {
  const alias = anonymizeEmail(bag.subjectEmail);
  const emails = bag.emails
    .filter((email) => normalizeSubjectEmail(email) !== alias)
    .sort(byLengthDesc);
  const phones = [...bag.phones].sort(byLengthDesc);
  const ids = [...bag.clerk, ...(bag.ids ?? [])].filter((id) => id.length > 0).sort(byLengthDesc);
  return replaceSubjectTokens(value, emails, phones, ids, alias);
}
/** Group rewritten keys so collisions preserve every original entry. */
function rewriteJsonEntries(value: object, rewrite: (value: unknown) => unknown): unknown {
  const entries = new Map<string, unknown[]>();
  for (const [key, item] of Object.entries(value)) {
    const rewrittenKey = rewrite(key) as string;
    const group = entries.get(rewrittenKey) ?? [];
    group.push(rewrite(item));
    entries.set(rewrittenKey, group);
  }
  return Object.fromEntries([...entries].map(([key, items]) => [key, items.length === 1 ? items[0] : items]));
}
/** Preserve process evidence while replacing only plaintext subject email tokens. */
export function rewriteReceiptEmails(value: unknown, subjectEmail: string): unknown {
  if (value instanceof Date) return value;
  if (typeof value === 'string') {
    return applyReplacements(value, emailRanges(value, subjectEmail).map(([start, end]) => ({
      start, end, text: subjectLedgerKey(subjectEmail),
    })));
  }
  if (Array.isArray(value)) return value.map((item) => rewriteReceiptEmails(item, subjectEmail));
  if (value && typeof value === 'object') {
    return rewriteJsonEntries(value, (item) => rewriteReceiptEmails(item, subjectEmail));
  }
  return value;
}
