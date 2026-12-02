/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Frozen from origin/main (263e816c), before #491. All behavioral helpers are
// local frozen copies; only the platform crypto primitive is imported.
// Tests import this fixture; they never read Git objects at runtime.
import { createHmac } from 'node:crypto';

function normalizeSubjectEmail(email: string): string { return email.trim().toLowerCase(); }
const DATA_SUBJECT_ERASURE_KEY_ENV = 'DATA_SUBJECT_ERASURE_KEY';
const MIN_KEY_BYTES = 32;
function erasureKeyRejection(value: string | undefined): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} is not set; erasure cannot run`;
  }
  const key = value.trim();
  const hex = /^[0-9a-fA-F]+$/.test(key);
  const bytes = hex ? Math.floor(key.length / 2) : Buffer.byteLength(key, 'utf8');
  if (bytes < MIN_KEY_BYTES) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} is shorter than ${MIN_KEY_BYTES} bytes (${hex ? 'decoded hex' : 'UTF-8'}); use at least 64 hex characters or 32 UTF-8 bytes; erasure cannot run`;
  }
  if (hex && key.length % 2 !== 0) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} must contain complete hex byte pairs; erasure cannot run`;
  }
  return null;
}

/**
 * Server secret for aliases and the ledger. A missing, blank, or short
 * value throws. Callers must not treat that throw as "no alias".
 */
function erasureKeyBytes(): Buffer {
  const raw = process.env[DATA_SUBJECT_ERASURE_KEY_ENV];
  const problem = erasureKeyRejection(raw);
  if (problem) throw new Error(problem);
  const key = (raw ?? '').trim();
  if (/^[0-9a-fA-F]+$/.test(key)) return Buffer.from(key, 'hex');
  return Buffer.from(key, 'utf8');
}

function keyedHex(purpose: string, value: string): string {
  return createHmac('sha256', erasureKeyBytes()).update(`${purpose}\0${value}`, 'utf8').digest('hex');
}
function anonymizeEmail(email: string): string {
  return `erased+${keyedHex('alias', normalizeSubjectEmail(email)).slice(0, 32)}@erased.invalid`;
}
function subjectLedgerKey(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  return /^dsr1\.[0-9a-f]{64}$/.test(normalized) ? normalized : `dsr1.${keyedHex('ledger', normalized)}`;
}

/** Normalized digits shared by lookup and token redaction, before NANP expansion. */
function phoneDigits(value: string): string {
  return value.replace(/^[ \t\n\r\f\v]*%2b/i, '').replace(/[^0-9]/g, '').replace(/^(?:00)+/, '');
}

/** Subject-side variants: only an explicit +1 authorizes dropping the country code. */
function phoneDigitVariants(value: string): string[] {
  const digits = phoneDigits(value);
  if (digits.length === 10) return [digits, `1${digits}`];
  const national = digits.slice(1);
  if (digits.length === 11 && /^(?:\+1|%2b1)/i.test(value.trimStart()) &&
      national.length >= 7 && phoneDigits(national) === national) return [digits, national];
  return [digits];
}

const REDACTED_TEXT = '[redacted]';
// URL path/query delimiters also bound addresses in free text.
const ADDRESS_ATOM = /[A-Za-z0-9!#$%'*+\^_`{|}~.-]/u;
const DOMAIN_ATOM = /[A-Za-z0-9.-]/u;
const EMAIL_WRAPPER = /['`{}*_~|]/;
/** Glue that would make a digit run part of a longer token. */
const PHONE_GLUE = /[A-Za-z0-9!#$%'*+\^_`{|}~]/;
const ID_ATOM = /[A-Za-z0-9_-]/;
/** Horizontal whitespace and punctuation can join complete digit groups. */
const PHONE_SEPARATOR = /^[\t\p{Zs}().-]+$/u;
/** Only an uninterrupted hyphen/period join makes adjacent groups one number. */
const PHONE_CONTINUATION = /^[.-]+$/;
type RedactSubject = {
  subjectEmail: string;
  emails: readonly string[];
  phones: ReadonlySet<string>;
  clerk: ReadonlySet<string>;
  /** Exact record ids already tied to the subject (registration, contact, …). */
  ids?: readonly string[];
};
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
      let wrapperStart = beforeAt;
      while (wrapperStart >= 0 && EMAIL_WRAPPER.test(value[wrapperStart]!)) wrapperStart -= 1;
      const opening = value.slice(wrapperStart + 1, at);
      const closing = [...opening].reverse().map((char) => char === '{' ? '}' : char === '}' ? '{' : char).join('');
      if (opening && value.startsWith(closing, afterAt)) beforeAt = wrapperStart;
      // A run of final dots is punctuation only if no domain continuation follows.
      while (value[boundaryAfter] === '.') boundaryAfter += 1;
    }
    // ASCII boundaries preserve Unicode prose adjacency, but also permit matches
    // inside a different SMTPUTF8 mailbox (see KNOWN_LIMITS).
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

type PhoneSpan = { start: number; end: number };
type PhoneGroup = PhoneSpan & {
  digits: string;
  leadingZeros: number;
  international: boolean;
  /** Raw digits from the beginning of this run through this group. */
  rawEnd: number;
  trunk: boolean;
  areaClose: number;
};

/** Tokenize maximal runs without splitting a digit group or absorbing encoded +. */
function phoneRuns(value: string): PhoneGroup[][] {
  const runs: PhoneGroup[][] = [];
  let run: PhoneGroup[] = [];
  // Pair parentheses lazily: ordinary text and unparenthesized digit groups
  // need no extra walk. Once needed, matching starts use O(1) closing lookups.
  let closes: Map<number, number> | undefined;
  const areaClose = (start: number): number => {
    if (value[start - 1] !== '(') return Infinity;
    if (!closes) {
      closes = new Map<number, number>();
      const opens: number[] = [];
      for (let at = 0; at < value.length; at += 1) {
        if (value[at] === '(') opens.push(at);
        else if (value[at] === ')' && opens.length) closes.set(opens.pop()!, at);
      }
    }
    return closes.get(start - 1) ?? Infinity;
  };
  for (const match of value.matchAll(/(?:\+|%2[bB])?[0-9]+/g)) {
    const start = match.index;
    const end = start + match[0].length;
    const previous = run.at(-1);
    if (!previous || /^[+%]/.test(match[0]) || !PHONE_SEPARATOR.test(value.slice(previous.end, start))) run = [];
    // A letter-digit token such as v1 is not a phone group. The next group
    // starts a fresh run, allowing v1.15551234567 without matching inside v1.
    if (!isOutside(value[start - 1], PHONE_GLUE)) {
      run = [];
      continue;
    }
    if (run.length === 0) runs.push(run);
    const digits = match[0].replace(/^(?:\+|%2[bB])/, '');
    const prior = run.at(-1);
    run.push({
      start, end, digits, areaClose: areaClose(start), leadingZeros: /^0*/.exec(digits)![0].length,
      international: /^(?:\+|%2[bB])/.test(match[0]),
      rawEnd: (prior?.rawEnd ?? 0) + digits.length,
      trunk: digits === '0' && prior?.international === true &&
        /^[\t\p{Zs}]*\($/u.test(value.slice(prior.end, start)) && value[end] === ')',
    });
  }
  return runs;
}

/** Consider contiguous whole-group spans; discovery and redaction share this matcher. */
function matchingPhoneSpans(value: string, subjectPhone: string, runs: PhoneGroup[][]): PhoneSpan[] {
  return phoneDigitVariants(subjectPhone).flatMap((digits) => exactPhoneSpans(value, digits, runs));
}

/** Include a numeric attached extension in the redacted phone token. */
function phoneEnd(value: string, end: number): number | undefined {
  if (isOutside(value[end], PHONE_GLUE)) return end;
  const extension = /^(?:x|ext\.?)[0-9]+/i.exec(value.slice(end));
  return extension !== null && isOutside(value[end + extension[0].length], PHONE_GLUE)
    ? end + extension[0].length : undefined;
}

/** Match one digit form while preserving country-code and whole-group boundaries. */
function exactPhoneSpans(value: string, subjectDigits: string, runs: PhoneGroup[][]): PhoneSpan[] {
  const spans: PhoneSpan[] = [];
  for (const groups of runs) {
    const continuesAt = (index: number): boolean => index > 0 && index < groups.length &&
      PHONE_CONTINUATION.test(value.slice(groups[index - 1]!.end, groups[index]!.start));
    // Explicit plus prefixes begin new runs. Suppress their local suffixes only
    // through 15 raw digits; longer runs can contain a separate subject phone.
    const international = groups[0]!.international;
    // Jump over zero-only groups in constant time per start. Their parity is
    // enough to normalize arbitrarily many split 00 pairs without rescanning.
    const nextNonzero = new Array<number>(groups.length + 1);
    nextNonzero[groups.length] = groups.length;
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      nextNonzero[index] = groups[index]!.leadingZeros === groups[index]!.digits.length
        ? nextNonzero[index + 1]! : index;
    }
    for (let first = 0; first < groups.length; first += 1) {
      if (continuesAt(first)) continue;
      // Keep the final zero-only group so odd zero prefixes remain significant.
      const begin = Math.max(first, nextNonzero[first]! - 1);
      const skippedZeros = (groups[begin - 1]?.rawEnd ?? 0) - (groups[first - 1]?.rawEnd ?? 0);
      const joinedZeros = nextNonzero[first]! > begin ? (groups[nextNonzero[first]!]?.leadingZeros ?? 0) : 0;
      const maxDigits = subjectDigits.length + Math.max(2, groups[begin]!.leadingZeros) + joinedZeros + skippedZeros % 2;
      let digits = '0'.repeat(skippedZeros % 2);
      let leadingZeros = digits.length;
      let inPrefix = true;
      for (let last = begin; last < groups.length && last - begin < maxDigits; last += 1) {
        const group = groups[last]!;
        // Only a literal (0) immediately after an explicit country-code group
        // is a trunk prefix. It remains inside the eventual replacement span.
        if (last === first + 1 && group.trunk) continue;
        if (digits.length + group.digits.length > maxDigits) break;
        digits += group.digits;
        if (inPrefix) {
          leadingZeros += group.leadingZeros;
          inPrefix = group.leadingZeros === group.digits.length;
        }
        const prefixLength = leadingZeros - leadingZeros % 2;
        const canonicalLength = digits.length - prefixLength;
        if (canonicalLength > subjectDigits.length) break;
        const end = groups[last]!.end;
        if (!(international && first > 0 && group.rawEnd <= 15) &&
            canonicalLength === subjectDigits.length && digits.slice(prefixLength) === subjectDigits &&
            !continuesAt(last + 1)) {
          const matchedEnd = phoneEnd(value, end);
          if (matchedEnd === undefined) continue;
          const groupStart = groups[first]!;
          // Include a consumed area-code opener, but keep whole-phone wrappers.
          const start = groupStart.start - (groupStart.areaClose < end ? 1 : 0);
          spans.push({ start, end: matchedEnd });
        }
      }
    }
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
  let runs: PhoneGroup[][] | undefined;
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length > 0 && matchingPhoneSpans(value, phone, runs ??= phoneRuns(value)).length > 0) return true;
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
      if (needle.length > 0 && phoneDigitVariants(phone).includes(digits)) return true;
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
    if (range.start < cursor) {
      // Keep the first replacement, but consume every overlapping token's tail.
      cursor = Math.max(cursor, range.end);
      continue;
    }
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
  let runs: PhoneGroup[][] | undefined;
  for (const phone of phones) {
    const digits = phoneDigits(phone);
    if (digits.length === 0) continue;
    for (const span of matchingPhoneSpans(value, phone, runs ??= phoneRuns(value))) {
      ranges.push({ ...span, text: REDACTED_TEXT });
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
