/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail, normalizeSubjectEmail, subjectLedgerKey,
} from './alias';
import { phoneDigits, phoneDigitVariants } from './phone-lookup';

const REDACTED_TEXT = '[redacted]';
// URL path/query delimiters also bound addresses in free text.
const ADDRESS_ATOM = /[A-Za-z0-9!#$%'*+\^_`{|}~.-]/u;
const DOMAIN_ATOM = /[A-Za-z0-9.-]/u;
const EMAIL_WRAPPER = /['`{}*_~|]/;
/** Glue that would make a digit run part of a longer token. */
const PHONE_GLUE = /[A-Za-z0-9!#$%'*+\^_`{|}~]/;
// Unicode separators and ASCII whitespace, excluding invisible format controls
// such as BOM (which JavaScript's \s also accepts).
const PLUS_WHITESPACE = /[\t\n\v\f\r\p{Z}]/u;
const ID_ATOM = /[A-Za-z0-9_-]/;
/** Horizontal whitespace and punctuation can join complete digit groups. */
const PHONE_SEPARATOR = /^[\t\p{Zs}().－．-]+$/u;
/** Only an uninterrupted hyphen/period join makes adjacent groups one number. */
const PHONE_CONTINUATION = /^[.－．-]+$/;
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
  /** A literal/encoded plus allows an optional trunk even in attached prose. */
  plusPrefixed: boolean;
  /** Raw digits from the beginning of this run through this group. */
  rawEnd: number;
  trunk: boolean;
  areaClose: number;
  /** ASCII fallback starts inside a width-folded international number. */
  countryRunEnd?: number;
};

/** Tokenize maximal runs without splitting a digit group or absorbing encoded +. */
function phoneRuns(value: string, asciiOnly = false): PhoneGroup[][] {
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
  // Keep an ASCII view as well as the width-folded view. Width folding must
  // not turn a boundary of an existing ASCII subject span into extra digits.
  // In that view a full-width plus remains a boundary, including after glue.
  const tokens = asciiOnly
    ? /(?:(\+|%2[bB])([\t\p{Zs}]*))?[0-9]+/gu
    : /(?:(\+|＋|%2[bB])([\t\p{Zs}]*))?[0-9０-９]+/gu;
  const separator = asciiOnly ? /^[\t\p{Zs}().-]+$/u : PHONE_SEPARATOR;
  for (const match of value.matchAll(tokens)) {
    const prefixLength = (match[1]?.length ?? 0) + (match[2]?.length ?? 0);
    const spaced = (match[2]?.length ?? 0) > 0;
    // The token requires digits immediately after the plus/horizontal spaces.
    // Retain spaced punctuation in output. Only start-of-input or immediately
    // preceding whitespace makes a spaced plus an unambiguous country prefix.
    // Inspect one unit: all these separators are BMP; no earlier line can vote.
    const international = !!match[1] &&
      (!spaced || match.index === 0 || PLUS_WHITESPACE.test(value[match.index - 1]!)) &&
      isOutside(value[match.index - 1], PHONE_GLUE);
    const start = match.index + (spaced ? prefixLength : 0);
    const end = match.index + match[0].length;
    const previous = run.at(-1);
    if (!previous || !!match[1] || !separator.test(value.slice(previous.end, start))) run = [];
    // A letter-digit token such as v1 is not a phone group. The next group
    // starts a fresh run, allowing v1.15551234567 without matching inside v1.
    if (!isOutside(value[start - 1], PHONE_GLUE)) {
      run = [];
      continue;
    }
    if (run.length === 0) runs.push(run);
    // Width folding is local and one code unit for one code unit; all spans
    // still address the original text, including unchanged neighbours.
    const digits = match[0].slice(prefixLength).replace(/[０-９]/g,
      digit => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
    const prior = run.at(-1);
    run.push({
      start, end, digits, areaClose: areaClose(start), leadingZeros: /^0*/.exec(digits)![0].length,
      international,
      plusPrefixed: !!match[1],
      rawEnd: (prior?.rawEnd ?? 0) + digits.length,
      trunk: digits === '0' && prior?.plusPrefixed === true &&
        /^[\t\p{Zs}]*\($/u.test(value.slice(prior.end, start)) && value[end] === ')',
    });
  }
  if (!asciiOnly && /[０-９－．＋]/u.test(value)) {
    const asciiRuns = phoneRuns(value, true);
    // The ASCII boundary view must not lose a full-width country prefix.
    // Carry its protected suffix interval forward in source order (linear time).
    const countries = runs.filter(groups => groups[0]!.international).map(groups => {
      const last = groups.find(group => group.rawEnd >= 15) ?? groups.at(-1)!;
      // Folding preserves offsets: locate digit 15 inside its group, even
      // when that group extends beyond the protected international span.
      return { start: groups[0]!.start, end: last.end - Math.max(0, last.rawEnd - 15) };
    });
    let country = 0;
    for (const groups of asciiRuns) {
      for (const group of groups) {
        while (country < countries.length && countries[country]!.end < group.start) country += 1;
        const prefix = countries[country];
        if (prefix && prefix.start < group.start && group.start < prefix.end) group.countryRunEnd = prefix.end;
      }
    }
    runs.push(...asciiRuns);
  }
  return runs;
}

/** Consider contiguous whole-group spans; discovery and redaction share this matcher. */
function matchingPhoneSpans(value: string, subjectPhone: string, runs: PhoneGroup[][]): PhoneSpan[] {
  const hasTrunk = runs.some(groups => groups.some(group => group.trunk));
  return phoneDigitVariants(subjectPhone).flatMap((digits) => [
    ...exactPhoneSpans(value, digits, runs),
    // A parenthesized zero is optional, not unconditionally discarded. Keep
    // the literal sequence available, including spaced and full-width plus.
    ...(hasTrunk ? exactPhoneSpans(value, digits, runs, false) : []),
  ]);
}

/** Include a numeric attached extension in the redacted phone token. */
function phoneEnd(value: string, end: number): number | undefined {
  if (isOutside(value[end], PHONE_GLUE)) return end;
  const extension = /^(?:x|ext\.?)[0-9]+/i.exec(value.slice(end));
  return extension !== null && isOutside(value[end + extension[0].length], PHONE_GLUE)
    ? end + extension[0].length : undefined;
}

/** Match one digit form while preserving country-code and whole-group boundaries. */
function exactPhoneSpans(value: string, subjectDigits: string, runs: PhoneGroup[][], skipTrunk = true): PhoneSpan[] {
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
        if (skipTrunk && last === first + 1 && group.trunk) continue;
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
            !(groups[first]!.countryRunEnd !== undefined && end <= groups[first]!.countryRunEnd!) &&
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
