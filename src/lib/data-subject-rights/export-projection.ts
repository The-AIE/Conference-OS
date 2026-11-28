/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { openRegistrationAnswerValue } from "@/lib/registration-answer-encryption";
import { isValidSubjectEmail, normalizeSubjectEmail } from "./alias";
import { emailValueMatches } from "./redact";
import { phoneDigits, phoneValueMatches } from "./phone-lookup";
import { EXPORT_POLICIES, validateExportPolicy } from "./export-fields";
import type { FieldTreatment } from "./primary-export";

export type ExportIdentity = {
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly clerkUserIds: readonly string[];
};
export const EXPORT_PROJECTION_LIMITS = Object.freeze({ depth: 32, nodes: 10_000, text: 16_384, totalText: 262_144 });
export const EXPORT_PROJECTION_KNOWN_LIMITS = Object.freeze([
  "Owned scalar text is retained with foreign email-shaped and phone-shaped tokens redacted. Name-only mentions of other people in that text remain; see #421.",
  "Shared text and unattributed JSON keys/leaves are masked. Entries preserve collisions and array/object structure remains visible; shape is not evidence of identity.",
  "Projection requires rows and parent ownership already verified by the collector. It does not discover or authorize rows. Row handles are local to each model and export.",
]);
const REDACTED = "[redacted]";
function invalid(): never { throw new Error("EXPORT_PROJECTION_INVALID"); }
const contextKeys = new Set(["type", "action", "entityType", "createdAt", "updatedAt", "timestamp"]);
const dateKeys = new Set(["createdAt", "updatedAt", "timestamp"]);
// Extraction is deliberately conservative. Shared email/phone equality decides
// contact preservation; unknown tokens never expand the fixed person set.
// Consuming non-mailbox atoms too avoids quadratic retries on long plain text.
const mailboxCandidates = /[\p{L}\p{N}.!#$%&'*+\/=?^_`{|}~-]+(?:@[\p{L}\p{N}.-]+)?/gu;
const phoneCandidates = /(?:(?:\+|%2[bB])[\t\p{Zs}]*)?\(?[0-9]+(?:[\t\p{Zs}().-]+[0-9]+)*(?:[xX#][0-9]+)?/gu;
const phoneOnly = /^(?:\+|%2[bB])?[\t\p{Zs}()0-9.-]+$/u;

function identitySnapshot(identity: ExportIdentity): ExportIdentity {
  if (!Array.isArray(identity.emails) || !identity.emails.length || !Array.isArray(identity.phones) ||
      !Array.isArray(identity.clerkUserIds) ||
      identity.emails.some(value => typeof value !== "string" || !isValidSubjectEmail(value)) ||
      identity.phones.some(value => typeof value !== "string" || !phoneOnly.test(value) ||
        phoneDigits(value).length < 7 || phoneDigits(value).length > 15) ||
      identity.clerkUserIds.some(value => typeof value !== "string" || !/^user_[A-Za-z0-9]+$/.test(value))) invalid();
  return { emails: identity.emails.map(normalizeSubjectEmail), phones: [...identity.phones], clerkUserIds: [...identity.clerkUserIds] };
}
function exactIdentifier(value: string, identity: ExportIdentity): string | undefined {
  if (emailValueMatches(value, identity.emails)) return normalizeSubjectEmail(value);
  if (phoneOnly.test(value.trim())) {
    const phone = identity.phones.find(item => phoneValueMatches(value, [item]));
    if (phone !== undefined) return phoneDigits(phone);
  }
  return identity.clerkUserIds.includes(value) ? value : undefined;
}
function checkedText(value: string): void {
  if (value.length > EXPORT_PROJECTION_LIMITS.text) invalid();
}
function maskPhones(value: string, identity: ExportIdentity): string {
  let result = "";
  let cursor = 0;
  for (const match of value.matchAll(phoneCandidates)) {
    if (match.index < cursor || phoneDigits(match[0]).length < 7) continue;
    let start = match.index;
    let end = start + match[0].length;
    // Consume token labels/extensions so a foreign identifier leaves no tail.
    while (start > cursor && /[A-Za-z_#]/.test(value[start - 1]!)) start -= 1;
    while (end < value.length && /[A-Za-z0-9_#]/.test(value[end]!)) end += 1;
    result += value.slice(cursor, start) + (exactIdentifier(value.slice(start, end), identity) ?? REDACTED);
    cursor = end;
  }
  return result + value.slice(cursor);
}
function maskText(value: string, identity: ExportIdentity): string {
  checkedText(value);
  let result = "";
  let cursor = 0;
  for (const match of value.matchAll(mailboxCandidates)) {
    if (!match[0].includes("@")) continue;
    const token = match[0].replace(/\.+$/, "");
    // Scan phone tokens only outside mailboxes: numeric local parts must not
    // consume a preceding phone or lose the subject's own email address.
    result += maskPhones(value.slice(cursor, match.index), identity) + (exactIdentifier(token, identity) ?? REDACTED);
    cursor = match.index + token.length;
  }
  return result + maskPhones(value.slice(cursor), identity);
}
export function maskExportText(value: string, identity: ExportIdentity): string {
  if (typeof value !== "string") invalid();
  return maskText(value, identitySnapshot(identity));
}

type Budget = { nodes: number; text: number; seen: Set<object> };
function charge(value: unknown, budget: Budget, depth: number): void {
  if (++budget.nodes > EXPORT_PROJECTION_LIMITS.nodes || depth > EXPORT_PROJECTION_LIMITS.depth) invalid();
  if (typeof value === "string") {
    checkedText(value);
    budget.text += value.length;
    if (budget.text > EXPORT_PROJECTION_LIMITS.totalText) invalid();
  }
}
function descriptors(value: object, array = false): Record<string, PropertyDescriptor> {
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype) &&
      !(Object.getPrototypeOf(value) === null && !array)) invalid();
  if (Object.getOwnPropertySymbols(value).length) invalid();
  const entries = Object.getOwnPropertyDescriptors(value);
  for (const [key, entry] of Object.entries(entries)) {
    if (!("value" in entry) || (!entry.enumerable && !(array && key === "length"))) invalid();
  }
  return entries;
}
function contextValue(key: string | undefined, value: string): string | undefined {
  // No arbitrary string is accepted as an enum solely because of its key. The
  // only JSON context vocabulary currently retained is canonical ISO time.
  if (key && dateKeys.has(key) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime()) && date.toISOString() === value) return value;
  }
  return undefined;
}
function jsonValue(value: unknown, identity: ExportIdentity, budget: Budget, depth = 0, key?: string): unknown {
  charge(value, budget, depth);
  if (typeof value === "string") return exactIdentifier(value, identity) ?? contextValue(key, value) ?? REDACTED;
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return REDACTED;
  if (!value || typeof value !== "object" || budget.seen.has(value)) invalid();
  budget.seen.add(value);
  try {
    const array = Array.isArray(value);
    const props = descriptors(value, array);
    if (array) {
      if (Object.keys(props).length !== value.length + 1 ||
          value.length > EXPORT_PROJECTION_LIMITS.nodes - budget.nodes) invalid();
      return Array.from({ length: value.length }, (_, index) => {
        const entry = props[String(index)];
        if (!entry) invalid();
        return jsonValue(entry.value, identity, budget, depth + 1);
      });
    }
    return { entries: Object.entries(props).map(([rawKey, entry], index) => {
      // Keys have their own text charge without changing the node-depth contract.
      checkedText(rawKey);
      budget.text += rawKey.length;
      if (budget.text > EXPORT_PROJECTION_LIMITS.totalText) invalid();
      const safeKey = exactIdentifier(rawKey, identity) ?? (contextKeys.has(rawKey) ? rawKey : `_redacted_${index + 1}`);
      return { key: safeKey, value: jsonValue(entry.value, identity, budget, depth + 1, rawKey) };
    }) };
  } finally {
    budget.seen.delete(value);
  }
}
function budget(): Budget { return { nodes: 0, text: 0, seen: new Set() }; }
export function maskExportJson(value: unknown, identity: ExportIdentity): unknown {
  return jsonValue(value, identitySnapshot(identity), budget());
}

const orderParties: Readonly<Record<string, string>> = Object.freeze({
  purchaserFirstName: "purchaserEmail", purchaserLastName: "purchaserEmail", purchaserEmail: "purchaserEmail",
  billingCompany: "billingEmail", billingContactName: "billingEmail", billingEmail: "billingEmail",
  billingAddress: "billingEmail", taxId: "billingEmail",
});
function fieldValue(value: unknown, treatment: FieldTreatment, identity: ExportIdentity, shared: boolean, rowNumber: number, limits: Budget): unknown {
  const nullable = typeof treatment === "string" ? treatment.endsWith("?") : treatment.nullable;
  const kind = typeof treatment === "string" ? treatment.replace(/\?$/, "") : "enum";
  if (value === null && nullable) return kind === "json" ? REDACTED : null;
  if (kind === "answer") {
    if (value === undefined) invalid();
    let opened: unknown;
    try { opened = openRegistrationAnswerValue(value); }
    catch { return invalid(); } // Decryption details must never reach an artifact or receipt.
    return typeof opened === "string" ? maskText(opened, identity) : jsonValue(opened, identity, limits);
  }
  if (kind === "json" || kind === "strings") {
    if (kind === "strings") {
      if (!Array.isArray(value)) invalid();
      const props = descriptors(value, true);
      if (Object.entries(props).some(([key, entry]) => key !== "length" && typeof entry.value !== "string")) invalid();
    }
    return jsonValue(value, identity, limits);
  }
  charge(value, limits, 0);
  if (kind === "date") {
    if (!(value instanceof Date) || Object.getPrototypeOf(value) !== Date.prototype ||
        Reflect.ownKeys(value).length || !Number.isFinite(value.getTime())) invalid();
    return value.toISOString();
  }
  if (kind === "boolean") { if (typeof value !== "boolean") invalid(); return value; }
  if (kind === "integer" || kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || (kind === "integer" && !Number.isSafeInteger(value))) invalid();
    return value;
  }
  if (typeof value !== "string") invalid();
  if (kind === "handle") { if (!value) invalid(); return `row-${rowNumber}`; }
  if (kind === "enum" && typeof treatment === "object") {
    if (!treatment.values.includes(value)) invalid();
    return value;
  }
  if (kind === "email") return emailValueMatches(value, identity.emails) ? normalizeSubjectEmail(value) : REDACTED;
  if (kind === "phone") return phoneOnly.test(value.trim()) ? exactIdentifier(value, identity) ?? REDACTED : REDACTED;
  if (kind === "text") return shared ? exactIdentifier(value, identity) ?? REDACTED : maskText(value, identity);
  return invalid();
}

/** Project an already authorized row; no discovery, identity expansion, or source writes.
 * The collector sorts each model by source id before supplying a 1-based ordinal.
 */
export function projectExportRow(model: string, row: Record<string, unknown>, identity: ExportIdentity, rowNumber: number): Record<string, unknown> {
  const policy = EXPORT_POLICIES.find(item => item.model === model);
  if (!policy || !Number.isSafeInteger(rowNumber) || rowNumber < 1 || !row || typeof row !== "object") invalid();
  validateExportPolicy(policy);
  const fixed = identitySnapshot(identity);
  const props = descriptors(row);
  if (policy.exportFields.some(field => !Object.hasOwn(props, field))) invalid();
  const partyMatches = (field: string) => emailValueMatches(props[field]?.value, fixed.emails);
  if (model === "TicketOrder" && !partyMatches("purchaserEmail") && !partyMatches("billingEmail")) invalid();
  const limits = budget();
  return Object.fromEntries(policy.exportFields.map(field => {
    const party = model === "TicketOrder" ? orderParties[field] : undefined;
    const value = fieldValue(props[field]!.value, policy.fields[field]!, fixed, policy.shared === true, rowNumber, limits);
    return [field, party && !partyMatches(party) ? REDACTED : value];
  }));
}
