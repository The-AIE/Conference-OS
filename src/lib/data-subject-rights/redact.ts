/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail, freshErasedCapability, isAnonymizedEmail, isErasedCapability,
  normalizeSubjectEmail, subjectLedgerKey, volunteerErasedAlias,
} from './alias';
import type { CoverageModel } from './coverage-models';
import { REDACTED_NAME } from './subject';
import { phoneDigits } from './phone-lookup';

const REDACTED_TEXT = '[redacted]';
const ADDRESS_ATOM = /[A-Za-z0-9!#$%'*+\^_`{|}~.-]/;
const DOMAIN_ATOM = /[A-Za-z0-9.-]/;
const EMAIL_WRAPPER = /['`{}*_~|]/;
/** Glue that would make a digit run part of a longer token. */
const PHONE_GLUE = /[A-Za-z0-9!#$%'*+\^_`{|}~]/;
const ID_ATOM = /[A-Za-z0-9_-]/;
const PHONE_SEPARATOR = /[().\-\s]/;
type Row = Record<string, unknown> & { id: string };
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
      while (beforeAt >= 0 && EMAIL_WRAPPER.test(value[beforeAt]!)) beforeAt -= 1;
      // A run of final dots is punctuation only if no domain continuation follows.
      while (value[boundaryAfter] === '.') boundaryAfter += 1;
    }
    if (isOutside(value[beforeAt], atom) &&
        isOutside(value[boundaryAfter], emailBoundary ? DOMAIN_ATOM : atom)) {
      ranges.push([at, afterAt]);
      from = afterAt;
    } else {
      from = at + 1;
    }
  }
  return ranges;
}

type PhoneSpan = { start: number; end: number; digits: string };

/** Maximal phone spans. A shorter digit run cannot match inside a longer number. */
function phoneSpans(value: string): PhoneSpan[] {
  const spans: PhoneSpan[] = [];
  const length = value.length;
  let index = 0;
  while (index < length) {
    if (value[index] !== '+' && !isDigit(value[index]!)) {
      index += 1;
      continue;
    }
    let cursor = index;
    let digits = '';
    let end = index;
    let seenDigit = false;
    if (value[cursor] === '+') cursor += 1;
    while (cursor < length) {
      const char = value[cursor]!;
      if (isDigit(char)) {
        digits += char;
        seenDigit = true;
        end = cursor + 1;
        cursor += 1;
        continue;
      }
      if (seenDigit && PHONE_SEPARATOR.test(char)) {
        let ahead = cursor;
        while (ahead < length && PHONE_SEPARATOR.test(value[ahead]!)) ahead += 1;
        if (ahead < length && isDigit(value[ahead]!)) {
          cursor = ahead;
          continue;
        }
        break;
      }
      break;
    }
    if (!seenDigit) {
      index += 1;
      continue;
    }
    const before = index === 0 ? undefined : value[index - 1];
    const after = end >= length ? undefined : value[end];
    if (isOutside(before, PHONE_GLUE) && isOutside(after, PHONE_GLUE)) {
      spans.push({ start: index, end, digits });
    }
    index = end;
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
  const spans = phoneSpans(value);
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length > 0 && spans.some((span) => span.digits === digits)) return true;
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
function isExactSubjectId(value: string, bag: RedactSubject): boolean {
  return value.length > 0 && (bag.clerk.has(value) || (bag.ids ?? []).includes(value));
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
  const spans = phoneSpans(value);
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length === 0) continue;
    for (const span of spans) {
      if (span.digits === digits) ranges.push({ start: span.start, end: span.end, text: REDACTED_TEXT });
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
function redactJson(value: unknown, bag: RedactSubject): unknown {
  if (typeof value === 'string') {
    if (isExactSubjectId(value, bag)) return REDACTED_TEXT;
    return redactString(value, bag);
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    const digits = String(Math.abs(value));
    for (const phone of bag.phones) {
      const needle = phoneDigits(phone);
      if (needle.length > 0 && needle === digits) return REDACTED_TEXT;
    }
    return value;
  }
  if (typeof value === 'boolean' || value == null) return value;
  if (Array.isArray(value)) return value.map((item) => redactJson(item, bag));
  if (value && typeof value === 'object') {
    return rewriteJsonEntries(value, (item) => redactJson(item, bag));
  }
  return value;
}
function redactValue(
  op: string, key: string, value: unknown, bag: RedactSubject, row: Row,
): unknown {
  const actorSubject =
    typeof row.actorId === 'string' &&
    (isExactSubjectId(row.actorId, bag) || emailValueMatches(row.actorId, bag.emails));
  if (key === 'actorId') {
    return actorSubject ? REDACTED_TEXT : value;
  }
  if (key === 'ip' && op === 'null') {
    return typeof row.actorId === 'string' && row.actorId.length > 0 && !actorSubject
      ? value
      : null;
  }
  switch (op) {
    case 'alias':
    case 'aliasAny':
    case 'aliasRow':
      if (typeof value !== 'string' || value.length === 0) return value;
      if (isAnonymizedEmail(value)) return normalizeSubjectEmail(value);
      if (op === 'aliasRow') return volunteerErasedAlias(bag.subjectEmail, row.id);
      if (op === 'aliasAny') return anonymizeEmail(bag.subjectEmail);
      return emailValueMatches(value, bag.emails) ? anonymizeEmail(bag.subjectEmail) : value;
    case 'name':
      return typeof value === 'string' && value.length > 0 ? REDACTED_NAME : value;
    case 'text':
      return typeof value === 'string' && value.length > 0 ? REDACTED_TEXT : value;
    case 'null':
      return null;
    case 'empty':
      return [];
    case 'emails':
      if (typeof value === 'string') {
        if (isAnonymizedEmail(value)) return normalizeSubjectEmail(value);
        return emailValueMatches(value, bag.emails) ? anonymizeEmail(bag.subjectEmail) : value;
      }
      if (!Array.isArray(value)) return value;
      return value.map((item) => {
        if (typeof item !== 'string') return item;
        if (isAnonymizedEmail(item)) return normalizeSubjectEmail(item);
        return emailValueMatches(item, bag.emails) ? anonymizeEmail(bag.subjectEmail) : item;
      });
    case 'token':
      return typeof value === 'string' && isErasedCapability(value)
        ? value
        : freshErasedCapability();
    case 'off':
      return false;
    case 'json':
      return redactJson(value, bag);
    default:
      throw new Error(`unknown redact op ${op} on ${key}`);
  }
}
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return false;
}
export function nextData(
  spec: CoverageModel, row: Row, bag: RedactSubject,
): Record<string, unknown> | null {
  const data: Record<string, unknown> = {};
  let changed = false;
  for (const [key, op] of Object.entries(spec.redact)) {
    const next = redactValue(op, key, row[key], bag, row);
    if (same(row[key], next)) continue;
    data[key] = next;
    changed = true;
  }
  return changed ? data : null;
}
export const OTHER_PERSON = '[other person]';
export type ExportSubject = {
  emails: readonly string[];
  phones: readonly string[];
  ids: readonly string[];
  clerkIds?: readonly string[];
};
const SECRET_KEY = /token|secret|key|hash|endpoint|auth|session/i;

export function sharedContextKey(key: string): boolean {
  if (key === 'type' || key === 'action' || key === 'entityType' || key === 'actorType') return true;
  if (key === 'timestamp' || key === 'date') return true;
  return /At$/.test(key) || /Date$/.test(key);
}
function leafIsSubjectIdentifier(value: string, subject: ExportSubject): boolean {
  if (emailValueMatches(value, subject.emails)) return true;
  if (subject.ids.some((id) => id.length > 0 && id === value)) return true;
  const spans = phoneSpans(value);
  const span = spans.length === 1 ? spans[0] : undefined;
  if (!span) return false;
  const before = value.slice(0, span.start);
  const after = value.slice(span.end);
  if (!/^\s*\(?$/.test(before) || !/^\)?\s*$/.test(after)) return false;
  return subject.phones.some((phone) => {
    const digits = phoneDigits(phone);
    return digits.length > 0 && span.digits === digits;
  });
}
const NAME_BESIDE_EMAIL: Readonly<Record<string, readonly string[]>> = {
  name: ['email'], firstName: ['email'], lastName: ['email'], fromName: ['fromEmail'], contactName: ['contactEmail'], promoterName: ['promoterEmail'], reporterName: ['reporterEmail'],
  visitorName: ['visitorEmail'], attendeeName: ['email', 'attendeeEmail'], incomingFirstName: ['incomingEmail'], incomingLastName: ['incomingEmail'],
  purchaserFirstName: ['purchaserEmail'], purchaserLastName: ['purchaserEmail'],
};
const AUTHORED_CONTENT = new Set([
  'body', 'bodyText', 'bodyHtmlSanitized', 'bodyMarkdown', 'content',
  'subject', 'summary', 'title', 'description', 'notes', 'comment',
  'csatComment', 'failureReason',
]);

function nameColumnBelongsToSubject(field: string, row: Row, subject: ExportSubject): boolean {
  if (field === 'reporterName' && typeof row.reporterClerkId === 'string' &&
      subject.clerkIds?.includes(row.reporterClerkId)) return true;
  return (NAME_BESIDE_EMAIL[field] ?? []).some((emailField) =>
    emailValueMatches(row[emailField], subject.emails),
  );
}
function maskForeignIdentifiers(value: string, subject: ExportSubject): string {
  const ranges: Replacement[] = [];
  const emails = new Set(subject.emails.map(normalizeSubjectEmail));
  const phones = new Set(subject.phones.map(phoneDigits).filter((digits) => digits.length > 0));
  for (let at = 0; (at = value.indexOf('@', at)) >= 0;) {
    let start = at, end = at + 1;
    while (start > 0 && ADDRESS_ATOM.test(value[start - 1]!)) start -= 1;
    while (end < value.length && ADDRESS_ATOM.test(value[end]!)) end += 1;
    let tokenEnd = end;
    while (tokenEnd > at + 1 && value[tokenEnd - 1] === '.') tokenEnd -= 1;
    const token = value.slice(start, tokenEnd);
    const domain = token.slice(at - start + 1);
    if (start < at && tokenEnd > at + 1 && domain.includes('.') &&
      emailRanges(value, value.slice(start, end)).some(([from, to]) => from === start && to === end) &&
      !emails.has(normalizeSubjectEmail(token))) {
      ranges.push({ start, end: tokenEnd, text: '[other-email]' });
    }
    at = end;
  }
  for (const span of phoneSpans(value)) {
    const raw = value.slice(span.start, span.end);
    const shaped = (raw.startsWith('+') && span.digits.length >= 8 && span.digits.length <= 15) ||
      span.digits.length === 10 || (span.digits.length === 11 && span.digits.startsWith('1'));
    if (shaped && !phones.has(span.digits)) ranges.push({ start: span.start, end: span.end, text: '[other-phone]' });
  }
  return applyReplacements(value, ranges);
}
function contentBelongsToSubject(
  field: string, spec: CoverageModel, row: Row, subject: ExportSubject,
): boolean {
  if (!AUTHORED_CONTENT.has(field)) return false;
  const ownMailbox = (spec.email ?? []).some(
    (emailField) =>
      emailField !== 'toEmail' &&
      emailField !== 'toEmails' &&
      emailValueMatches(row[emailField], subject.emails),
  );
  if (ownMailbox) return true;
  if (spec.model === 'BugReport' && typeof row.reporterClerkId === 'string' &&
      subject.clerkIds?.includes(row.reporterClerkId)) return true;
  return (spec.id ?? []).some(([idField]) => {
    if (idField !== 'fromRegistrationId' && idField !== 'authorClerkId' && idField !== 'authorId') {
      return false;
    }
    const value = row[idField];
    return typeof value === 'string' && subject.ids.includes(value);
  });
}
function numberIsSubjectIdentifier(value: number, subject: ExportSubject): boolean {
  if (!Number.isSafeInteger(value)) return false;
  const digits = String(Math.abs(value));
  return digits.length > 0 && subject.phones.some((phone) => phoneDigits(phone) === digits);
}
function projectSharedLeaf(value: unknown, subject: ExportSubject): unknown {
  const text = typeof value === 'bigint' ? value.toString() : value;
  if (typeof text === 'string' && leafIsSubjectIdentifier(text, subject)) return text;
  if (typeof text === 'number' && numberIsSubjectIdentifier(text, subject)) return text;
  return OTHER_PERSON;
}
function projectSharedPayload(value: unknown, subject: ExportSubject, key: string | null = null): unknown {
  if (Array.isArray(value)) return value.map((item) => projectSharedPayload(item, subject, null));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [child, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(child)) continue;
      out[child] = projectSharedPayload(item, subject, child);
    }
    return out;
  }
  if (key && sharedContextKey(key)) return value;
  return projectSharedLeaf(value, subject);
}
function projectSharedScalar(
  spec: CoverageModel, row: Row, field: string, value: unknown, subject: ExportSubject,
): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number' || value instanceof Date) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'string') return projectSharedPayload(value, subject);
  if (sharedContextKey(field) || (spec.model === 'DomainEvent' && field === 'name')) return value;
  if (leafIsSubjectIdentifier(value, subject)) return value;
  if (nameColumnBelongsToSubject(field, row, subject)) return value;
  if (contentBelongsToSubject(field, spec, row, subject)) return maskForeignIdentifiers(value, subject);
  return OTHER_PERSON;
}
export function projectExportedRow(spec: CoverageModel, row: Row, subject: ExportSubject): Row {
  const shared = spec.shared === true;
  const out: Record<string, unknown> = {};
  for (const field of spec.exportFields) {
    if (!Object.prototype.hasOwnProperty.call(row, field)) continue;
    const value = row[field];
    if (!shared || field === 'id') {
      out[field] = value;
    } else if (value && typeof value === 'object' && !(value instanceof Date)) {
      out[field] = projectSharedPayload(value, subject);
    } else {
      out[field] = projectSharedScalar(spec, row, field, value, subject);
    }
  }
  return out as Row;
}
