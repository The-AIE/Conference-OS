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

/**
 * Replace `token` only when it is a whole token. A shorter address must not
 * rewrite the inside of a longer address that merely contains it.
 */
function replaceWholeToken(value: string, token: string, replacement: string): string {
  if (token.length === 0) return value;
  const pattern = new RegExp(
    `(^|[^A-Za-z0-9._%+\\-])${escapeRegExp(token)}(?![A-Za-z0-9._%+\\-])`,
    'gi',
  );
  return value.replace(pattern, (_match, prefix: string) => `${prefix}${replacement}`);
}

function byLengthDesc(left: string, right: string): number {
  return right.length - left.length || (left < right ? -1 : left > right ? 1 : 0);
}

export function redactString(value: string, bag: RedactSubject): string {
  const alias = anonymizeEmail(bag.subjectEmail);
  let out = value;
  const emails = bag.emails
    .filter((email) => normalizeSubjectEmail(email) !== alias)
    .sort(byLengthDesc);
  for (const email of emails) out = replaceWholeToken(out, email, alias);
  const phones = [...bag.phones].sort(byLengthDesc);
  for (const phone of phones) out = replaceWholeToken(out, phone, REDACTED_TEXT);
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
      return emailHit(value, bag.emails) ? anonymizeEmail(bag.subjectEmail) : value;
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
        return emailHit(value, bag.emails) ? anonymizeEmail(bag.subjectEmail) : value;
      }
      if (!Array.isArray(value)) return value;
      return value.map((item) => {
        if (typeof item !== 'string') return item;
        if (isAnonymizedEmail(item)) return normalizeSubjectEmail(item);
        return emailHit(item, bag.emails) ? anonymizeEmail(bag.subjectEmail) : item;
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

function emailHit(value: unknown, emails: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = normalizeSubjectEmail(value);
  return emails.some((email) => normalizeSubjectEmail(email) === normalized);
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
