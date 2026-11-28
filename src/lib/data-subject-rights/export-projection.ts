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
  "Owned non-shared text, answer strings, string lists and JSON strings retain prose with foreign email-shaped and phone-shaped tokens redacted; verified subject contacts are canonicalized. Owned JSON keeps non-contact keys, booleans, null and numbers that are not phone-shaped. Name-only mentions of other people remain in owned prose and non-contact keys; see #421.",
  "Email tokens include Unicode marks/format characters, quoted local parts and percent-encoded @. Phone tokens contain 7+ digits (including NFKC fullwidth and Arabic-Indic forms) separated by spaces, tabs, parentheses, dots, hyphens, slashes, underscores, commas, en/em/non-breaking/figure dashes or one newline between groups. ISO dates/times and IPv4 addresses are retained. This is token masking, not detection of all identifiers or obfuscations.",
  "Shared text retains only exact verified identifiers. Shared JSON strings additionally retain canonical ISO timestamps under createdAt/updatedAt/timestamp. Other shared JSON scalars are masked; keys retain only exact verified identifiers and type/action/entityType/createdAt/updatedAt/timestamp. JSON entries preserve collisions and array/object structure remains visible; shape is not evidence of identity.",
  "Projection requires rows and parent ownership already verified by the collector. It does not discover or authorize rows. Row handles are local to each model and export.",
]);
const REDACTED = "[redacted]";
function invalid(): never { throw new Error("EXPORT_PROJECTION_INVALID"); }
const contextKeys = new Set(["type", "action", "entityType", "createdAt", "updatedAt", "timestamp"]);
const dateKeys = new Set(["createdAt", "updatedAt", "timestamp"]);
// Consume non-mailbox atoms too, avoiding quadratic retries on long plain text.
// Marks and format characters belong to the token even when they are invisible.
// Keep an email= parameter label outside its address; '=' otherwise is a local atom.
const mailboxCandidates = /\bemail=|(?:"(?:[^"\\\r\n]|\\[^\r\n])*"|[\p{L}\p{M}\p{N}\p{Cf}.!#$%&'*+\/=?^_`{|}~-]+)(?:(?:@|%40)[\p{L}\p{M}\p{N}\p{Cf}.%_-]+)?/giu;
const phoneCandidates = /(?:(?:\+|%2[bB])[\t\p{Zs}]*)?\(?[0-9]+(?:(?:[\t\p{Zs}()./_,–—‑‒-]+|[\t\p{Zs}()./_,–—‑‒-]*\r?\n[\t\p{Zs}()./_,–—‑‒-]*)[0-9]+)*\)?(?:[xX#][0-9]+)?/gu;
const phoneOnly = /^(?:\+|%2[bB])?[\t\r\n\p{Zs}()0-9./_,–—‑‒-]+$/u;
// Exclude complete date/time and IPv4 tokens before scanning adjacent phone runs.
const nonPhoneCandidates = /(?<![\p{L}\p{M}\p{N}_.])(?:[0-9]{4}([-\/])[0-9]{2}\1[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-][0-9]{2}:[0-9]{2})?)?|[0-9]{2}:[0-9]{2}(?::[0-9]{2})?|[0-9]{1,3}(?:\.[0-9]{1,3}){3})(?![\p{L}\p{M}\p{N}_.])/gu;
function canonicalEmail(value: string): string {
  return normalizeSubjectEmail(value).normalize("NFC");
}
function normalizePhoneText(value: string): string {
  // NFKC phone glyphs have one UTF-16 unit each, preserving source offsets and
  // verbatim prose. Arabic-Indic digits additionally need explicit decimal folding.
  return value.replace(/[０-９＋（）．／＿，－]/g, char => char.normalize("NFKC"))
    .replace(/[٠-٩۰-۹]/g, char => String(char.charCodeAt(0) - (char <= "٩" ? 0x660 : 0x6f0)));
}

function identitySnapshot(identity: ExportIdentity): ExportIdentity {
  if (!Array.isArray(identity.emails) || !identity.emails.length || !Array.isArray(identity.phones) ||
      !Array.isArray(identity.clerkUserIds) ||
      identity.emails.some(value => typeof value !== "string" || !isValidSubjectEmail(value)) ||
      identity.phones.some(value => typeof value !== "string" || !phoneOnly.test(normalizePhoneText(value)) ||
        phoneDigits(normalizePhoneText(value)).length < 7 || phoneDigits(normalizePhoneText(value)).length > 15) ||
      identity.clerkUserIds.some(value => typeof value !== "string" || !/^user_[A-Za-z0-9]+$/.test(value))) invalid();
  return { emails: identity.emails.map(canonicalEmail), phones: identity.phones.map(normalizePhoneText), clerkUserIds: [...identity.clerkUserIds] };
}
function exactIdentifier(value: string, identity: ExportIdentity): string | undefined {
  if (emailValueMatches(canonicalEmail(value), identity.emails)) return canonicalEmail(value);
  const normalizedPhone = normalizePhoneText(value);
  if (phoneOnly.test(normalizedPhone.trim())) {
    const phone = identity.phones.find(item => phoneValueMatches(normalizedPhone, [item]));
    if (phone !== undefined) return phoneDigits(phone);
  }
  return identity.clerkUserIds.includes(value) ? value : undefined;
}
function checkedText(value: string): void {
  if (value.length > EXPORT_PROJECTION_LIMITS.text) invalid();
}
function maskPhoneRuns(value: string, identity: ExportIdentity): string {
  const normalized = normalizePhoneText(value);
  let result = "";
  let cursor = 0;
  const candidates = new RegExp(phoneCandidates);
  for (let match; (match = candidates.exec(normalized));) {
    // Count the original run, before equality strips international 00 prefixes.
    if (match[0].replace(/^%2b/i, "").replace(/[^0-9]/g, "").length < 7) continue;
    let start = match.index;
    let end = start + match[0].length;
    // Include adjacent ASCII labels/extensions in the masked identifier.
    while (start > cursor && /[A-Za-z_#]/.test(value[start - 1]!)) start -= 1;
    while (end < value.length && /[A-Za-z0-9_#]/.test(value[end]!)) end += 1;
    result += value.slice(cursor, start) + (exactIdentifier(value.slice(start, end), identity) ?? REDACTED);
    cursor = end;
    candidates.lastIndex = cursor;
  }
  return result + value.slice(cursor);
}
function maskPhones(value: string, identity: ExportIdentity): string {
  let result = "";
  let cursor = 0;
  for (const match of normalizePhoneText(value).matchAll(nonPhoneCandidates)) {
    if (/^[0-9.]+$/.test(match[0]) && match[0].split(".").some(part => Number(part) > 255)) continue;
    result += maskPhoneRuns(value.slice(cursor, match.index), identity) + value.slice(match.index, match.index + match[0].length);
    cursor = match.index + match[0].length;
  }
  return result + maskPhoneRuns(value.slice(cursor), identity);
}
function maskText(value: string, identity: ExportIdentity): string {
  checkedText(value);
  let result = "";
  let cursor = 0;
  for (const match of value.matchAll(mailboxCandidates)) {
    if (!/@|%40/i.test(match[0])) continue;
    const token = match[0].replace(/\.+$/, "");
    let decoded = token;
    try { decoded = decodeURIComponent(token); }
    catch { /* Malformed percent encoding remains an untrusted mailbox token. */ }
    // Scan phone tokens only outside mailboxes: numeric local parts must not
    // consume a preceding phone or lose the subject's own email address.
    result += maskPhones(value.slice(cursor, match.index), identity) + (exactIdentifier(decoded, identity) ?? REDACTED);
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
function jsonValue(value: unknown, identity: ExportIdentity, budget: Budget, depth = 0, key?: string, shared = true): unknown {
  charge(value, budget, depth);
  if (typeof value === "string") return shared
    ? exactIdentifier(value, identity) ?? contextValue(key, value) ?? REDACTED : maskText(value, identity);
  if (value === null || typeof value === "boolean") return shared ? REDACTED : value;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (shared) return REDACTED;
    const masked = maskText(String(value), identity);
    return masked === String(value) ? value : masked;
  }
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
        return jsonValue(entry.value, identity, budget, depth + 1, undefined, shared);
      });
    }
    return { entries: Object.entries(props).map(([rawKey, entry], index) => {
      // Keys have their own text charge without changing the node-depth contract.
      checkedText(rawKey);
      budget.text += rawKey.length;
      if (budget.text > EXPORT_PROJECTION_LIMITS.totalText) invalid();
      const safeKey = shared
        ? exactIdentifier(rawKey, identity) ?? (contextKeys.has(rawKey) ? rawKey : `_redacted_${index + 1}`)
        : maskText(rawKey, identity);
      return { key: safeKey, value: jsonValue(entry.value, identity, budget, depth + 1, rawKey, shared) };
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
  if (value === null && nullable) return kind === "json" && shared ? REDACTED : null;
  if (kind === "answer") {
    if (value === undefined) invalid();
    let opened: unknown;
    try { opened = openRegistrationAnswerValue(value); }
    catch { return invalid(); } // Decryption details must never reach an artifact or receipt.
    return jsonValue(opened, identity, limits, 0, undefined, shared);
  }
  if (kind === "json" || kind === "strings") {
    if (kind === "strings") {
      if (!Array.isArray(value)) invalid();
      const props = descriptors(value, true);
      if (Object.entries(props).some(([key, entry]) => key !== "length" && typeof entry.value !== "string")) invalid();
    }
    return jsonValue(value, identity, limits, 0, undefined, shared);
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
  if (kind === "email") return emailValueMatches(canonicalEmail(value), identity.emails) ? canonicalEmail(value) : REDACTED;
  if (kind === "phone") return phoneOnly.test(normalizePhoneText(value).trim()) ? exactIdentifier(value, identity) ?? REDACTED : REDACTED;
  if (kind === "text") return shared ? exactIdentifier(value, identity) ?? REDACTED : maskText(value, identity);
  return invalid();
}

/** Project an already authorized row; no discovery, identity expansion, or source writes.
 * Callers must supply a stable 1-based ordinal within each model/export; this
 * helper does not sort rows or verify that ordinals are unique.
 */
export function projectExportRow(model: string, row: Record<string, unknown>, identity: ExportIdentity, rowNumber: number): Record<string, unknown> {
  const policy = EXPORT_POLICIES.find(item => item.model === model);
  if (!policy || !Number.isSafeInteger(rowNumber) || rowNumber < 1 || !row || typeof row !== "object") invalid();
  validateExportPolicy(policy);
  const fixed = identitySnapshot(identity);
  const props = descriptors(row);
  if (policy.exportFields.some(field => !Object.hasOwn(props, field))) invalid();
  const partyMatches = (field: string) => typeof props[field]?.value === "string" &&
    emailValueMatches(canonicalEmail(props[field]!.value), fixed.emails);
  if (model === "TicketOrder" && !partyMatches("purchaserEmail") && !partyMatches("billingEmail")) invalid();
  const limits = budget();
  return Object.fromEntries(policy.exportFields.map(field => {
    const party = model === "TicketOrder" ? orderParties[field] : undefined;
    const value = fieldValue(props[field]!.value, policy.fields[field]!, fixed, policy.shared === true, rowNumber, limits);
    return [field, party && !partyMatches(party) ? REDACTED : value];
  }));
}
