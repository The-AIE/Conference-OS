/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isDeepStrictEqual } from "node:util";
import {
  anonymizeEmail, isAnonymizedEmail, isErasedCapability, normalizeSubjectEmail,
  parseErasedAlias, subjectEmailLookupValues, volunteerErasedAlias,
} from "./alias";
import type { CoverageContext } from "./coverage";
import { COVERAGE_MODELS } from "./coverage-models";
import { PRIMARY_MODELS, type PrimaryModel, type PrimaryOperation } from "./primary-models";
import { emailValueMatches, redactString, valueMentionsSubject } from "./redact";
import { COPIED_REGISTRATION_MODELS, copiedEmailMatches } from "./copied-identity";
import { REDACTED_NAME } from "./subject";

export type ErasurePolicy = PrimaryModel;
export type ErasureOwnership = { readonly owned: true };
/** Apply adapters must materialize this marker with freshErasedCapability, never persist it. */
export const ERASURE_TOKEN = Symbol("erasure capability required");
export type ErasureDelta = Record<string, unknown>;
type Row = Readonly<Record<string, unknown>> & { readonly id: string };
type Bag = Parameters<typeof redactString>[1];
// Keep the validation authority private: mutating an exported catalog must not grant writes.
const DECLARED_POLICIES = structuredClone([...PRIMARY_MODELS, ...COVERAGE_MODELS]);

function fail(): never { throw new Error("Invalid erasure planning observation"); }
// Run before terminal conversion so an excluded partition cannot hide a malformed observation.
function present(value: unknown): void {
  if (value === undefined || ["symbol", "function"].includes(typeof value)) fail();
  if (value === null || typeof value !== "object" || value instanceof Date) return;
  if (Array.isArray(value)) {
    for (const item of value) present(item);
    return;
  }
  // Prisma omission sentinels are class instances, not scalar database values.
  if (Object.getPrototypeOf(value) !== Object.prototype) fail();
  for (const item of Object.values(value)) present(item);
}
function selected(row: Row, field: string): unknown {
  if (!Object.hasOwn(row, field)) fail();
  const value = row[field];
  present(value);
  return value;
}
function scalar(value: unknown): string | null {
  if (value !== null && typeof value !== "string") fail();
  return value as string | null;
}
function keyed(value: string): boolean {
  const alias = parseErasedAlias(value);
  return alias !== null && alias.hash.length === 32;
}
function aliases(subject: CoverageContext, row: Row): string[] {
  const emails = subjectEmailLookupValues(subject.subjectEmail);
  if (!isAnonymizedEmail(subject.subjectEmail)) emails.push(volunteerErasedAlias(subject.subjectEmail, row.id));
  return emails;
}
function redactTokens(value: string, bag: Bag): string {
  // An alias supplied as the request identity is already terminal, including in JSON.
  return redactString(value, isAnonymizedEmail(bag.subjectEmail) ? { ...bag, emails: [] } : bag);
}

/** JSON null is represented as null here; Prisma null sentinels belong at the write adapter. */
function redactJson(value: unknown, bag: Bag, redact = true): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return redact ? redactTokens(value, bag) : value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail();
    return redact && valueMentionsSubject(value, bag.emails, bag.phones) ? "[redacted]" : value;
  }
  if (Array.isArray(value)) return Array.from(value, (item) => redactJson(item, bag, redact));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) fail();
  // Match the shared redactor's collision grouping: preserve each entry in insertion order.
  const groups = new Map<string, unknown[]>();
  for (const [key, item] of Object.entries(value)) {
    const nextKey = redact ? redactTokens(key, bag) : key;
    const group = groups.get(nextKey) ?? [];
    group.push(redactJson(item, bag, redact));
    groups.set(nextKey, group);
  }
  return Object.fromEntries([...groups].map(([key, items]) => [key, items.length === 1 ? items[0] : items]));
}

function terminal(
  op: PrimaryOperation, value: unknown, row: Row, bag: Bag, alias: string, field: string, spec: ErasurePolicy,
): unknown {
  if (typeof op === "object" && op !== null) {
    if (op.op === "literal") {
      // Fixed JSON terminals validate the complete input without token rewriting.
      const text = op.input === "json" ? redactJson(value, bag, false) : scalar(value);
      if (typeof op.value !== "string") fail();
      return op.preserveEmpty && (text === null || text === "") ? text : op.value;
    }
    if (op.op === "pairedAlias") {
      scalar(value);
      if (!Array.isArray(op.fields) || op.fields.length === 0) fail();
      const values = op.fields.map((key) => scalar(selected(row, key)));
      const existing = values.find((item) => item !== null && keyed(item));
      return existing !== undefined ? normalizeSubjectEmail(existing!) :
        isAnonymizedEmail(bag.subjectEmail) ? alias : volunteerErasedAlias(bag.subjectEmail, row.id);
    }
    fail();
  }
  switch (op) {
    case "null": return null;
    case "name": return scalar(value) === null ? null : REDACTED_NAME;
    case "text": {
      const text = scalar(value);
      if (text === null || text === "") return text;
      if (spec.actor && field === "actorId") return keyed(text) ? text : redactTokens(text, bag);
      return "[redacted]";
    }
    case "alias": {
      const email = scalar(value);
      return emailValueMatches(email, bag.emails) ? alias : email;
    }
    case "aliasAny": {
      const email = scalar(value);
      if (email === null) return null;
      // Independent row ownership does not make another subject's keyed alias ours.
      if (keyed(email) && !emailValueMatches(email, bag.emails)) return normalizeSubjectEmail(email);
      return alias;
    }
    case "aliasRow": {
      const email = scalar(value);
      if (email === null) return null;
      if (keyed(email)) return normalizeSubjectEmail(email);
      return isAnonymizedEmail(bag.subjectEmail) ? alias : volunteerErasedAlias(bag.subjectEmail, row.id);
    }
    case "empty":
      if (!Array.isArray(value)) fail();
      return [];
    case "json": return redactJson(value, bag);
    case "token": {
      const text = scalar(value);
      return text !== null && isErasedCapability(text) ? text : ERASURE_TOKEN;
    }
    case "off":
      if (typeof value !== "boolean") fail();
      return false;
    default: return fail();
  }
}

/**
 * The caller supplies current ownership after re-reading the row and its parents.
 * This pure delta is also the pending predicate: only nonempty maps need a write.
 * No database calls, clock reads, token generation, or mutation of inputs occur here.
 */
export function planErasure(
  spec: ErasurePolicy, row: Row, ownership: ErasureOwnership, subject: CoverageContext,
): ErasureDelta {
  if (ownership?.owned !== true || !Object.hasOwn(ownership, "owned") ||
      !row || typeof row.id !== "string" || row.id.length === 0) fail();
  const declared = DECLARED_POLICIES.find((item) => item.model === spec.model);
  if (!declared || !isDeepStrictEqual(spec, declared)) fail();
  for (const field of Object.keys(spec.redact)) {
    if (!Object.hasOwn(declared.redact, field) || (declared.ownedColumns && !declared.ownedColumns.includes(field))) fail();
  }
  if (spec.ownership === "config") return {};
  const fields = Object.keys(spec.redact);
  if (fields.length === 0) return {};
  const emails = aliases(subject, row);
  // Only this owned row's identity enters token redaction, never a global mailbox expansion.
  const contactId = spec.model === "CrmContact" ? row.id : row.contactId;
  const contactEmail = typeof contactId === "string" ? subject.contactEmails?.[contactId] : undefined;
  if (contactEmail) emails.push(...subjectEmailLookupValues(contactEmail));
  const parentEmail = spec.model === "SpeakerComm" ? subject.cfpEmails?.[String(row.cfpSubmissionId)]
    : COPIED_REGISTRATION_MODELS.has(spec.model) ? subject.registrationEmails?.[String(row.registrationId)] : undefined;
  const copy = spec.model === "SpeakerComm" ? row.recipientEmail : row.email;
  if (parentEmail && copiedEmailMatches(copy, parentEmail, row.id)) {
    emails.push(...subjectEmailLookupValues(parentEmail));
    if (typeof copy === "string") emails.push(...subjectEmailLookupValues(copy));
  }
  const bag: Bag = { subjectEmail: subject.subjectEmail, emails, phones: new Set(subject.phones),
    clerk: new Set(subject.clerkIds), ids: [...subject.registrationIds, ...subject.cfpIds, ...subject.volunteerIds] };
  const alias = isAnonymizedEmail(subject.subjectEmail) ? normalizeSubjectEmail(subject.subjectEmail) : anonymizeEmail(subject.subjectEmail);
  const allowed = new Set(fields);
  for (const partition of spec.mailboxPartitions ?? []) {
    if (!fields.includes(partition.email) || partition.fields.some((field) => !fields.includes(field))) fail();
    if (!emailValueMatches(scalar(selected(row, partition.email)), emails)) {
      for (const field of partition.fields) allowed.delete(field);
    }
  }
  const delta: ErasureDelta = {};
  for (const [field, op] of Object.entries(spec.redact)) {
    const value = selected(row, field);
    // Validate even a non-owned partition so an incomplete observation cannot pass verification.
    const next = terminal(op, value, row, bag, alias, field, spec);
    if (allowed.has(field) && !isDeepStrictEqual(value, next)) delta[field] = next;
  }
  return delta;
}
