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
const FOLDED_PHONE_GLUE = /[A-Za-zＡ-Ｚａ-ｚ0-9!#$%'*+\^_`{|}~]/;
const ID_ATOM = /[A-Za-z0-9_-]/;
/** Horizontal whitespace and punctuation can join complete digit groups. */
const ASCII_PHONE_SEPARATOR = /^[\t\p{Zs}().-]+$/u;
const PHONE_SEPARATOR = /^[\t\p{Zs}()（）.－．‐–−-]+$/u;
/** Only an uninterrupted hyphen/period join makes adjacent groups one number. */
const PHONE_CONTINUATION = /^[.－．‐–−-]+$/;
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
  /** A literal/encoded plus allows an optional trunk even in attached prose. */
  plusPrefixed: boolean;
  /** Raw digits from the beginning of this run through this group. */
  rawEnd: number;
  trunk: boolean;
  areaClose: number;
};

type PhoneRun = { groups: PhoneGroup[]; glue: RegExp; international: boolean };
type PhoneRuns = PhoneRun[];
type RunBuilder = { runs: PhoneRuns; current: PhoneGroup[]; separator: RegExp; glue: RegExp };

/** One tokenizer records folded groups and ASCII subspans with both separator rules. */
function phoneRuns(value: string): PhoneRuns {
  const ascii: RunBuilder = { runs: [], current: [], separator: ASCII_PHONE_SEPARATOR, glue: PHONE_GLUE };
  // Most JSON leaves need only the ASCII view. Neither Unicode prose nor an
  // ASCII-only value needs duplicate groups, normalization or deduplication.
  const folded: RunBuilder | undefined = /[０-９]/u.test(value)
    ? { runs: [], current: [], separator: PHONE_SEPARATOR, glue: FOLDED_PHONE_GLUE } : undefined;
  const asciiUnicode: RunBuilder | undefined = /[（）－．‐–−]/u.test(value)
    ? { runs: [], current: [], separator: PHONE_SEPARATOR, glue: PHONE_GLUE } : undefined;
  let closes: Map<number, number> | undefined;
  const areaClose = (start: number): number => {
    if (value[start - 1] !== '(' && value[start - 1] !== '（') return Infinity;
    if (!closes) {
      closes = new Map<number, number>();
      const opens: number[] = [];
      for (let at = 0; at < value.length; at += 1) {
        const char = value[at];
        if (char === '(' || char === '（') opens.push(at);
        else if ((char === ')' || char === '）') && opens.length) {
          const open = opens.pop()!;
          if ((value[open] === '(') === (value[at] === ')')) closes.set(open, at);
        }
      }
    }
    return closes.get(start - 1) ?? Infinity;
  };
  // Folded tokens keep full-width letter glue; ASCII spans retain main boundaries.
  const append = (view: RunBuilder, start: number, end: number, digits: string,
    international: boolean, plusPrefixed: boolean) => {
    const previous = view.current.at(-1);
    const gap = previous ? value.slice(previous.end, start) : '';
    if (!previous || plusPrefixed || !view.separator.test(gap)) view.current = [];
    if (!isOutside(value[start - 1], view.glue)) { view.current = []; return; }
    if (!view.current.length) view.runs.push({ groups: view.current, glue: view.glue, international });
    const prior = view.current.at(-1);
    view.current.push({
      start, end, digits, plusPrefixed, areaClose: areaClose(start),
      leadingZeros: /^0*/.exec(digits)![0].length, rawEnd: (prior?.rawEnd ?? 0) + digits.length,
      trunk: digits === '0' && prior?.plusPrefixed === true &&
        /^[\t\p{Zs}]*[（(]$/u.test(gap) && closes?.get(start - 1) === end,
    });
  };
  for (const match of value.matchAll(/(?:(\+|＋|%2[bB])([\t\p{Zs}]*))?[0-9０-９]+/gu)) {
    const prefixLength = (match[1]?.length ?? 0) + (match[2]?.length ?? 0);
    const digitStart = match.index + prefixLength;
    const spaced = (match[2]?.length ?? 0) > 0;
    // Keep main's ASCII boundary after a full-width plus attached to token glue.
    const gluedPlus = match[1] === '＋' && !spaced &&
      !isOutside(value[match.index - 1], PHONE_GLUE);
    const start = spaced || gluedPlus ? digitStart : match.index;
    const end = match.index + match[0].length;
    const raw = match[0].slice(prefixLength);
    const digits = folded ? raw.replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)) : raw;
    // Preserve main's prefix classification; width folding cannot create one.
    const international = !!match[1] && !spaced && match[1] !== '＋' &&
      isOutside(value[match.index - 1], PHONE_GLUE) && /^[0-9]+$/.test(raw);
    // Each view owns its prefix boundary and raw-digit budget. The ASCII view
    // splits at width transitions and Unicode punctuation, just as the frozen
    // tokenizer does; protection from a folded run must not cross those splits.
    if (folded) append(folded, start, end, digits, international, !!match[1]);
    if (!folded) {
      append(ascii, start, end, raw, international, !!match[1]);
      if (asciiUnicode) append(asciiUnicode, start, end, raw, international, !!match[1]);
      continue;
    }
    // Width transitions preserve main's ASCII boundaries without retokenizing
    // the string. No substring of a longer same-width digit group is emitted.
    for (let offset = 0; offset < raw.length;) {
      const begin = offset;
      const narrow = raw[offset]! <= '9';
      while (offset < raw.length && (raw[offset]! <= '9') === narrow) offset += 1;
      const groupStart = begin === 0 ? start : digitStart + begin;
      const groupEnd = digitStart + offset;
      const groupDigits = raw.slice(begin, offset);
      const plusPrefixed = begin === 0 && !!match[1];
      if (narrow) append(ascii, groupStart, groupEnd, groupDigits, international, plusPrefixed);
      // Keep wide groups opaque in the Unicode-separator ASCII view. They
      // cannot match ASCII subject digits, but still join hyphens/periods so
      // skipping them cannot expose the tail of a different complete number.
      if (asciiUnicode) append(asciiUnicode, groupStart, groupEnd, groupDigits, international, plusPrefixed);
    }
  }
  // Prefer ASCII boundaries for identical numeric runs. Opaque wide groups
  // are barriers, not folded numbers, so they cannot replace a folded run.
  if (!folded && !asciiUnicode) return ascii.runs;
  const key = (groups: PhoneGroup[]) => `${groups[0]!.start}:${groups.at(-1)!.end}:${groups.length}`;
  const seen = new Set<string>();
  const all: PhoneRuns = [];
  for (const run of [...ascii.runs, ...(asciiUnicode?.runs ?? []), ...(folded?.runs ?? [])]) {
    const id = key(run.groups);
    if (run.groups.some(group => /[０-９]/u.test(group.digits))) {
      all.push(run);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    all.push(run);
  }
  return all;
}

/** Consider contiguous whole-group spans; discovery and redaction share this matcher. */
function matchingPhoneSpans(value: string, subjectPhone: string, runs: PhoneRuns): PhoneSpan[] {
  return phoneDigitVariants(subjectPhone).flatMap(digits => exactPhoneSpans(value, digits, runs));
}

/** Include a numeric attached extension in the redacted phone token. */
function phoneEnd(value: string, end: number, glue: RegExp): number | undefined {
  if (isOutside(value[end], glue)) return end;
  const extension = /^(?:x|ext\.?)[0-9０-９]+/i.exec(value.slice(end));
  return extension !== null && isOutside(value[end + extension[0].length], glue)
    ? end + extension[0].length : undefined;
}

/** Match one digit form while preserving country-code and whole-group boundaries. */
function exactPhoneSpans(value: string, subjectDigits: string, runs: PhoneRuns): PhoneSpan[] {
  const spans: PhoneSpan[] = [];
  for (const { groups, glue, international } of runs) {
    const continuesAt = (index: number): boolean => index > 0 && index < groups.length &&
      PHONE_CONTINUATION.test(value.slice(groups[index - 1]!.end, groups[index]!.start));
    // Explicit plus prefixes begin new runs. Suppress their local suffixes only
    // through 15 raw digits; longer runs can contain a separate subject phone.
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
      let maxDigits = subjectDigits.length + Math.max(2, groups[begin]!.leadingZeros) + joinedZeros + skippedZeros % 2;
      let digits = '0'.repeat(skippedZeros % 2);
      let leadingZeros = digits.length;
      let inPrefix = true;
      let trunkOffset: number | undefined;
      for (let last = begin; last < groups.length && last - begin < maxDigits; last += 1) {
        const group = groups[last]!;
        // Only a literal (0) immediately after an explicit country-code group
        // is a trunk prefix. It remains inside the eventual replacement span.
        if (last === first + 1 && group.trunk) {
          trunkOffset = digits.length;
          maxDigits += 1;
        }
        if (digits.length + group.digits.length > maxDigits) break;
        digits += group.digits;
        if (inPrefix) {
          leadingZeros += group.leadingZeros;
          inPrefix = group.leadingZeros === group.digits.length;
        }
        const prefixLength = leadingZeros - leadingZeros % 2;
        const canonicalLength = digits.length - prefixLength;
        // Removing a trunk inside the leading zero run changes its parity.
        // Compute both lengths before comparing characters; do not materialize
        // canonical strings for every subject × run × start × end candidate.
        const trunkZeros = leadingZeros - (trunkOffset !== undefined && trunkOffset < leadingZeros ? 1 : 0);
        const trunkPrefix = trunkZeros - trunkZeros % 2;
        const trunkLength = trunkOffset === undefined ? Infinity : digits.length - 1 - trunkPrefix;
        if (Math.min(canonicalLength, trunkLength) > subjectDigits.length) break;
        if ((international && first > 0 && group.rawEnd <= 15) ||
            continuesAt(last + 1)) continue;
        let matches = canonicalLength === subjectDigits.length && digits.startsWith(subjectDigits, prefixLength);
        if (!matches && trunkOffset !== undefined && trunkLength === subjectDigits.length) {
          matches = true;
          for (let at = 0; at < subjectDigits.length; at += 1) {
            const rawAt = trunkPrefix + at;
            if (digits[rawAt + (rawAt >= trunkOffset ? 1 : 0)] !== subjectDigits[at]) {
              matches = false;
              break;
            }
          }
        }
        const end = group.end;
        if (matches) {
          const matchedEnd = phoneEnd(value, end, glue);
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
  let runs: PhoneRuns | undefined;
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
  let runs: PhoneRuns | undefined;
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
