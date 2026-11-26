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

/** First/last pairs stored as two columns. Joined when they name the subject. */
export const NAME_PAIRS = [
  ['firstName', 'lastName'],
  ['purchaserFirstName', 'purchaserLastName'],
  ['incomingFirstName', 'incomingLastName'],
  ['existingFirstName', 'existingLastName'],
] as const;

type Row = Record<string, unknown> & { id: string };

type RedactSubject = {
  subjectEmail: string;
  emails: readonly string[];
  names: ReadonlySet<string>;
  phones: ReadonlySet<string>;
  clerk: ReadonlySet<string>;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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
  let out = replaceSubjectTokens(value, emails, phones, alias);
  for (const name of bag.names) {
    const pattern = name.trim().split(/\s+/).map(escapeRegExp).join('[\\s._-]+');
    if (pattern.length === 0) continue;
    out = out.replace(new RegExp(pattern, 'gi'), REDACTED_NAME);
  }
  return out;
}

function redactStructuredNames(out: Record<string, unknown>, bag: RedactSubject): void {
  for (const [left, right] of NAME_PAIRS) {
    if (typeof out[left] !== 'string' || typeof out[right] !== 'string') continue;
    const full = `${out[left]} ${out[right]}`.trim().toLowerCase();
    const hit = [...bag.names].some((name) => name.toLowerCase() === full);
    if (!hit) continue;
    out[left] = REDACTED_NAME;
    out[right] = REDACTED_NAME;
  }
}

function redactJson(value: unknown, bag: RedactSubject): unknown {
  if (typeof value === 'string') return redactString(value, bag);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, bag));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactJson(item, bag);
    }
    redactStructuredNames(out, bag);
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

/** Someone else named on a row that also names the subject. */
export const OTHER_PERSON = '[other person]';

export type ExportSubject = {
  emails: readonly string[];
  names: readonly string[];
  phones: readonly string[];
};

const PERSON_KEYS = new Set(
  'name firstName lastName contactName attendeeName visitorName fromName promoterName authorName purchaserFirstName purchaserLastName incomingFirstName incomingLastName existingFirstName existingLastName'.split(
    ' ',
  ),
);

const SECRET_KEY = /token|secret|key|hash|endpoint|auth|session/i;
const EMAIL_SOURCE =
  "[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+";
const NAME_PHRASE = /\b[A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)+\b/g;

function nameTokens(names: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const name of names) {
    const trimmed = name.trim().toLowerCase();
    if (trimmed.length === 0) continue;
    tokens.add(trimmed);
    for (const part of trimmed.split(/\s+/)) tokens.add(part);
  }
  return tokens;
}

function shieldNames(value: string, names: readonly string[]): { text: string; held: string[] } {
  const held: string[] = [];
  let text = value;
  const ordered = [...names].filter((name) => name.trim().length > 0).sort(byLengthDesc);
  for (const name of ordered) {
    const pattern = name.trim().split(/\s+/).map(escapeRegExp).join('[\\s._-]+');
    if (pattern.length === 0) continue;
    text = text.replace(new RegExp(pattern, 'gi'), (match) => {
      const token = `\u0000${held.length}\u0000`;
      held.push(match);
      return token;
    });
  }
  return { text, held };
}

function restoreNames(value: string, held: readonly string[]): string {
  return value.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => held[Number(index)] ?? '');
}

function replaceOtherEmails(value: string, emails: readonly string[]): string {
  return value.replace(new RegExp(EMAIL_SOURCE, 'g'), (found) => {
    const normalized = normalizeSubjectEmail(found);
    return emails.some((email) => normalizeSubjectEmail(email) === normalized) ? found : OTHER_PERSON;
  });
}

function replaceOtherPhones(value: string, phones: readonly string[]): string {
  const subjectDigits = new Set<string>();
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length > 0) subjectDigits.add(digits);
  }
  const ranges: Replacement[] = [];
  for (const span of phoneSpans(value)) {
    const slice = value.slice(span.start, span.end);
    if (/^\d{4}-\d{2}-\d{2}/.test(slice)) continue;
    if (span.digits.length < 7 || subjectDigits.has(span.digits)) continue;
    ranges.push({ start: span.start, end: span.end, text: OTHER_PERSON });
  }
  return applyReplacements(value, ranges);
}

function projectSharedString(value: string, subject: ExportSubject, key?: string): string {
  const shielded = shieldNames(value, subject.names);
  let text = replaceOtherEmails(shielded.text, subject.emails);
  text = replaceOtherPhones(text, subject.phones);
  NAME_PHRASE.lastIndex = 0;
  text = restoreNames(text.replace(NAME_PHRASE, OTHER_PERSON), shielded.held);
  if (!key || !PERSON_KEYS.has(key)) return text;
  const trimmed = text.trim();
  if (nameTokens(subject.names).has(trimmed.toLowerCase())) return text;
  if (/^[A-Za-z]+(?:[ \t]+[A-Za-z]+){0,3}$/.test(trimmed)) return OTHER_PERSON;
  return text;
}

function projectSharedValue(value: unknown, subject: ExportSubject, key?: string): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value;
  if (typeof value === 'string') return projectSharedString(value, subject, key);
  if (Array.isArray(value)) return value.map((item) => projectSharedValue(item, subject));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [child, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(child) && !PERSON_KEYS.has(child)) continue;
      out[child] = projectSharedValue(item, subject, child);
    }
    return out;
  }
  return null;
}

/** Copy allowlisted columns. Shared rows keep this subject's leaves only. */
export function projectExportedRow(
  spec: CoverageModel,
  row: Row,
  subject: ExportSubject,
): Row {
  const shared = spec.shared === true || spec.scan === true;
  const out: Record<string, unknown> = {};
  for (const field of spec.exportFields) {
    if (!Object.prototype.hasOwnProperty.call(row, field)) continue;
    const value = row[field];
    out[field] = shared && field !== 'id' ? projectSharedValue(value, subject, field) : value;
  }
  return out as Row;
}
