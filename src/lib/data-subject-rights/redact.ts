/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail,
  freshErasedCapability,
  isAnonymizedEmail,
  isErasedCapability,
  normalizeSubjectEmail,
} from './alias';
import type { CoverageModel } from './coverage-models';
import { REDACTED_NAME } from './subject';

const REDACTED_TEXT = '[redacted]';

/**
 * Characters that can continue an address. A match must be bounded by something
 * outside this set, or by the string edge. `-` and `.` stay in the set, so
 * `not-ada@…`, `…com.evil`, and `xada@…` do not match.
 * `/ ? & =` are left out: they delimit a URL path segment or query value, and
 * an attachment URL stores the address as that whole segment.
 */
const ADDRESS_ATOM = /[A-Za-z0-9!#$%'*+\^_`{|}~.-]/;

/** Glue that would make a digit run part of a longer token. `.` `-` and URL delimiters stay boundaries. */
const PHONE_GLUE = /[A-Za-z0-9!#$%'*+\^_`{|}~]/;

const ID_ATOM = /[A-Za-z0-9_-]/;

const PHONE_SEPARATOR = /[().\-\s]/;

type Row = Record<string, unknown> & { id: string };

type RedactSubject = {
  subjectEmail: string;
  emails: readonly string[];
  phones: ReadonlySet<string>;
  clerk: ReadonlySet<string>;
};

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function phoneDigits(value: string): string {
  let digits = '';
  for (const char of value) {
    if (isDigit(char)) digits += char;
  }
  return digits;
}

function isOutside(char: string | undefined, atom: RegExp): boolean {
  return char === undefined || !atom.test(char);
}

function byLengthDesc(left: string, right: string): number {
  return right.length - left.length || (left < right ? -1 : left > right ? 1 : 0);
}

/** Whole-token ranges of `needle` (already lowercased) bounded by `atom`. */
function tokenRanges(value: string, needle: string, atom: RegExp): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (needle.length === 0 || needle.length > value.length) return ranges;
  const lower = value.toLowerCase();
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
    const before = at === 0 ? undefined : value[at - 1];
    const afterAt = at + needle.length;
    const after = afterAt >= value.length ? undefined : value[afterAt];
    if (isOutside(before, atom) && isOutside(after, atom)) {
      ranges.push([at, afterAt]);
      from = afterAt;
    } else {
      from = at + 1;
    }
  }
  return ranges;
}

type PhoneSpan = { start: number; end: number; digits: string };

/**
 * Maximal phone spans. Separators sit only between digits, so a longer
 * number is one span and a shorter digit sequence cannot match inside it.
 * A span glued to a letter or local-part symbol is not a whole number.
 */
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
  return tokenRanges(value, normalizeSubjectEmail(email), ADDRESS_ATOM);
}

/** True when `value` is exactly one of the normalized addresses. */
export function emailValueMatches(value: unknown, emails: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = normalizeSubjectEmail(value);
  return emails.some((email) => normalizeSubjectEmail(email) === normalized);
}

function stringMentionsSubject(
  value: string,
  emails: readonly string[],
  phones: Iterable<string>,
  ids: readonly string[],
): boolean {
  if (emails.some((email) => emailRanges(value, email).length > 0)) return true;
  const spans = phoneSpans(value);
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length > 0 && spans.some((span) => span.digits === digits)) return true;
  }
  return ids.some((id) => id.length > 0 && tokenRanges(value, id.toLowerCase(), ID_ATOM).length > 0);
}

/**
 * Walk a JSON value. A leaf matches as a whole value or as a whole token.
 * Discovery, export, and redaction all use this so they cannot disagree.
 */
export function valueMentionsSubject(
  value: unknown,
  emails: readonly string[],
  phones: Iterable<string>,
  ids: readonly string[] = [],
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
    return Object.values(value as Record<string, unknown>).some((item) =>
      valueMentionsSubject(item, emails, phones, ids),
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
  value: string,
  emails: readonly string[],
  phones: readonly string[],
  alias: string,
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
  return applyReplacements(value, ranges);
}

export function redactString(value: string, bag: RedactSubject): string {
  const alias = anonymizeEmail(bag.subjectEmail);
  const emails = bag.emails
    .filter((email) => normalizeSubjectEmail(email) !== alias)
    .sort(byLengthDesc);
  const phones = [...bag.phones].sort(byLengthDesc);
  return replaceSubjectTokens(value, emails, phones, alias);
}

function redactJson(value: unknown, bag: RedactSubject): unknown {
  if (typeof value === 'string') return redactString(value, bag);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, bag));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactJson(item, bag);
    }
    return out;
  }
  return value;
}

function redactValue(op: string, key: string, value: unknown, bag: RedactSubject): unknown {
  if (key === 'actorId') {
    return typeof value === 'string' && value.length > 0 && bag.clerk.has(value)
      ? REDACTED_TEXT
      : value;
  }
  switch (op) {
    case 'alias':
    case 'aliasAny':
      if (typeof value !== 'string' || value.length === 0) return value;
      if (isAnonymizedEmail(value)) return normalizeSubjectEmail(value);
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
  spec: CoverageModel,
  row: Row,
  bag: RedactSubject,
): Record<string, unknown> | null {
  const data: Record<string, unknown> = {};
  let changed = false;
  for (const [key, op] of Object.entries(spec.redact)) {
    const next = redactValue(op, key, row[key], bag);
    if (same(row[key], next)) continue;
    data[key] = next;
    changed = true;
  }
  return changed ? data : null;
}

/** Placeholder for a shared-export leaf that is not this subject's. */
export const OTHER_PERSON = '[other person]';

export type ExportSubject = {
  emails: readonly string[];
  phones: readonly string[];
  /** Exact ids already tied to the subject. Never a name. */
  ids: readonly string[];
};

const SECRET_KEY = /token|secret|key|hash|endpoint|auth|session/i;

/** Context keys a shared payload may keep. `name` is dropped: it is often a person. */
export function sharedContextKey(key: string): boolean {
  if (key === 'type' || key === 'action' || key === 'kind' || key === 'status' || key === 'channel') {
    return true;
  }
  if (key === 'actorType' || key === 'entityType' || key === 'timestamp' || key === 'date') return true;
  return /At$/.test(key) || /Date$/.test(key);
}

function leafIsSubjectIdentifier(value: string, subject: ExportSubject): boolean {
  if (emailValueMatches(value, subject.emails)) return true;
  if (subject.ids.some((id) => id.length > 0 && id === value)) return true;
  const spans = phoneSpans(value);
  const span = spans.length === 1 ? spans[0] : undefined;
  if (!span || span.start !== 0 || span.end !== value.length) return false;
  return subject.phones.some((phone) => {
    const digits = phoneDigits(phone);
    return digits.length > 0 && span.digits === digits;
  });
}

/** Name columns kept only when the email beside them is this subject's. */
const NAME_BESIDE_EMAIL: Readonly<Record<string, readonly string[]>> = {
  name: ['email'], firstName: ['email'], lastName: ['email'],
  fromName: ['fromEmail'], contactName: ['contactEmail'],
  promoterName: ['promoterEmail'], reporterName: ['reporterEmail'],
  visitorName: ['visitorEmail'], attendeeName: ['email', 'attendeeEmail'],
  incomingFirstName: ['incomingEmail'], incomingLastName: ['incomingEmail'],
  purchaserFirstName: ['purchaserEmail'],
  purchaserLastName: ['purchaserEmail'],
};

const AUTHORED_CONTENT = new Set([
  'body', 'bodyText', 'bodyHtmlSanitized', 'bodyMarkdown', 'content',
  'subject', 'summary', 'title', 'description', 'notes', 'comment',
  'csatComment', 'failureReason',
]);

function nameColumnBelongsToSubject(field: string, row: Row, subject: ExportSubject): boolean {
  return (NAME_BESIDE_EMAIL[field] ?? []).some((emailField) =>
    emailValueMatches(row[emailField], subject.emails),
  );
}

function contentBelongsToSubject(
  field: string,
  spec: CoverageModel,
  row: Row,
  subject: ExportSubject,
): boolean {
  if (!AUTHORED_CONTENT.has(field) || spec.model === 'AttendeeMessage') return false;
  const ownMailbox = (spec.email ?? []).some(
    (emailField) =>
      emailField !== 'toEmail' &&
      emailField !== 'toEmails' &&
      emailValueMatches(row[emailField], subject.emails),
  );
  if (ownMailbox) return true;
  return (spec.id ?? []).some(([idField]) => {
    if (idField !== 'fromRegistrationId' && idField !== 'authorClerkId' && idField !== 'authorId') {
      return false;
    }
    const value = row[idField];
    return typeof value === 'string' && subject.ids.includes(value);
  });
}

function projectSharedPayload(value: unknown, subject: ExportSubject): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number' || value instanceof Date) {
    return value;
  }
  if (typeof value === 'bigint') {
    const text = value.toString();
    return leafIsSubjectIdentifier(text, subject) ? text : OTHER_PERSON;
  }
  if (typeof value === 'string') return leafIsSubjectIdentifier(value, subject) ? value : OTHER_PERSON;
  if (Array.isArray(value)) return value.map((item) => projectSharedPayload(item, subject));
  if (typeof value !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const [child, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(child)) continue;
    out[child] =
      typeof item === 'string' && sharedContextKey(child) ? item : projectSharedPayload(item, subject);
  }
  return out;
}

function projectSharedScalar(
  spec: CoverageModel,
  row: Row,
  field: string,
  value: unknown,
  subject: ExportSubject,
): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number' || value instanceof Date) {
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'string') return projectSharedPayload(value, subject);
  if (sharedContextKey(field) || (spec.model === 'DomainEvent' && field === 'name')) return value;
  if (leafIsSubjectIdentifier(value, subject)) return value;
  if (nameColumnBelongsToSubject(field, row, subject)) return value;
  if (contentBelongsToSubject(field, spec, row, subject)) return value;
  return OTHER_PERSON;
}

function projectAttendeeMessage(row: Row, subject: ExportSubject): Row {
  const fromId = typeof row.fromRegistrationId === 'string' ? row.fromRegistrationId : '';
  const sent = fromId.length > 0 && subject.ids.includes(fromId);
  const out: Record<string, unknown> = { direction: sent ? 'sent' : 'received' };
  if (Object.prototype.hasOwnProperty.call(row, 'id')) out.id = row.id;
  for (const field of ['status', 'deliveredAt', 'createdAt', 'updatedAt']) {
    if (Object.prototype.hasOwnProperty.call(row, field)) out[field] = row[field];
  }
  if (sent && Object.prototype.hasOwnProperty.call(row, 'body')) out.body = row.body;
  return out as Row;
}

/** Copy allowlisted columns. Shared payloads keep subject identifiers and context keys. */
export function projectExportedRow(spec: CoverageModel, row: Row, subject: ExportSubject): Row {
  if (spec.model === 'AttendeeMessage') return projectAttendeeMessage(row, subject);
  const shared = spec.shared === true || spec.scan === true;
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
