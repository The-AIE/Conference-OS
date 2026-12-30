/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isSealedJsonField } from "@/lib/field-encryption";
import { openRegistrationAnswerValue } from "@/lib/registration-answer-encryption";
import { isValidSubjectEmail, normalizeSubjectEmail } from "./alias";
import { emailValueMatches } from "./redact";
import { phoneDigits, phoneValueMatches, subjectPhoneDigits } from "./phone-lookup";
import { EXPORT_POLICIES } from "./export-fields";
import type { FieldTreatment } from "./export-fields";

export type ExportIdentity = {
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly clerkUserIds: readonly string[];
};
/** Caller-verified ownership; actor, receipt and unverified-parent proofs cannot grant authored text. */
export type ExportProvenance = {
  readonly rowCreatedAt?: Date | null;
} & (
  | { readonly by: "parent"; readonly parentTransferredAt: Date | null }
  | { readonly by: "email" | "clerk" | "phone-only" | "actor" | "receipt" | "unverified-parent"; readonly parentTransferredAt?: Date | null }
);
export const EXPORT_PROJECTION_LIMITS = Object.freeze({ depth: 32, nodes: 10_000, text: 16_384, totalText: 262_144 });
export const EXPORT_PROJECTION_KNOWN_LIMITS = Object.freeze([
  "Subject and identity fields are exported as stored only when caller-supplied provenance establishes ownership by email or Clerk id, directly or through an authorized parent, and the row is not a pre-transfer child. Such content may include third-party details. Rows with a createdAt field are rejected if provenance omits its creation time or supplies a different time. Phone-only matches and rows created at or before a parent transfer use the strict allowlist for those fields. Rows without a createdAt field and without provenance creation time also use that strict allowlist after a parent transfer. Billing text is exported as stored only to the purchaser under those ownership rules; billing-contact-only subjects receive the strict allowlist. TicketOrder requires a matching purchaser or billing email regardless of provenance. Other free text and payloads retain only whole subject identifiers and canonical four-digit-year ISO timestamps under JSON date keys; other JSON scalars are masked. Declared scalar and enum fields use their separate allowlists, and nullable text may remain null; name-only matching is not attempted. Sealed values require a field-specific opener and otherwise are never emitted. Unsealed scalar text exceeding the per-string limit or starting with the sealed prefix is masked; structured payload, decryption, and aggregate-limit failures reject the row.",
]);
const REDACTED = "[redacted]";
function invalid(): never { throw new Error("EXPORT_PROJECTION_INVALID"); }
const contextKeys = new Set(["type", "action", "entityType", "createdAt", "updatedAt", "timestamp"]);
const dateKeys = new Set(["createdAt", "updatedAt", "timestamp"]);
function identitySnapshot(identity: ExportIdentity): ExportIdentity {
  if (!Array.isArray(identity.emails) || !Array.isArray(identity.phones) ||
      !Array.isArray(identity.clerkUserIds) ||
      identity.emails.some(value => typeof value !== "string" || !isValidSubjectEmail(value)) ||
      identity.phones.some(value => typeof value !== "string") ||
      identity.clerkUserIds.some(value => typeof value !== "string" || !/^user_[A-Za-z0-9]+$/.test(value))) invalid();
  return { emails: identity.emails.map(normalizeSubjectEmail), phones: identity.phones.filter(value => subjectPhoneDigits(value) !== null), clerkUserIds: [...identity.clerkUserIds] };
}
function exactIdentifier(value: string, identity: ExportIdentity): string | undefined {
  if (emailValueMatches(value, identity.emails)) return verbatim(normalizeSubjectEmail(value));
  const phone = matchingPhone(value, identity);
  if (phone !== undefined) return verbatim(phoneDigits(phone));
  return identity.clerkUserIds.includes(value) ? verbatim(value) : undefined;
}
/** Free-text leaves require phone-only syntax; phone columns use lookup normalization. */
function matchingPhone(value: string, identity: ExportIdentity, phoneColumn = false): string | undefined {
  // Consume leading whitespace once so overlapping repetitions cannot backtrack quadratically.
  value = value.replace(/^[\t\p{Zs}]+/u, "").replace(/^%2b/i, "+");
  if (!phoneColumn && !/^(?:\+|00)?[0-9\t\p{Zs}().-]+$/u.test(value)) return undefined;
  // Inspect the prefix before phoneDigits removes international access zeros.
  const international = value.includes("+") || value.replace(/[^0-9]/g, "").startsWith("00");
  const digits = phoneDigits(value);
  return identity.phones.find(phone => {
    // Layer 2 alone authorizes equivalence (notably only explicit +1 permits
    // national forms). Projection may reject ambiguous country-code intent.
    if (!phoneValueMatches(value, [phone])) return false;
    const ownDigits = phoneDigits(phone);
    const ownInternational = phone.includes("+") || /^\s*%2b/i.test(phone) || phone.replace(/[^0-9]/g, "").startsWith("00");
    // A ten-digit international number can collide with a bare NANP number.
    // Require explicit intent on both sides for that ambiguous international case.
    if (international) return digits === (!ownInternational && ownDigits.length === 10 ? `1${ownDigits}` : ownDigits);
    if (ownInternational && ownDigits.length === 10) return false;
    return true;
  });
}
function verbatim(value: string): string {
  if (value.length > EXPORT_PROJECTION_LIMITS.text || isSealedJsonField(value)) invalid();
  return value;
}

type Budget = { nodes: number; text: number; seen: Set<object> };
function charge(value: unknown, budget: Budget, depth: number): void {
  if (++budget.nodes > EXPORT_PROJECTION_LIMITS.nodes || depth > EXPORT_PROJECTION_LIMITS.depth) invalid();
  if (typeof value === "string") {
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
/** Missing child creation time after a transfer cannot prove current ownership. */
function restrictOwnership(provenance: ExportProvenance): boolean {
  if (!provenance || typeof provenance !== "object") invalid();
  const props = descriptors(provenance);
  const by = props.by?.value;
  if (!["email", "clerk", "parent", "phone-only", "actor", "receipt", "unverified-parent"].includes(by) ||
      Object.keys(props).some(key => !["by", "parentTransferredAt", "rowCreatedAt"].includes(key))) invalid();
  const transferred = props.parentTransferredAt?.value;
  const created = props.rowCreatedAt?.value;
  if (by === "parent" && (!Object.hasOwn(props, "parentTransferredAt") || transferred === undefined)) invalid();
  for (const date of [transferred, created]) {
    if (date != null && (!(date instanceof Date) || Object.getPrototypeOf(date) !== Date.prototype ||
        Reflect.ownKeys(date).length || !Number.isFinite(date.getTime()))) invalid();
  }
  return ["phone-only", "actor", "receipt", "unverified-parent"].includes(by) ||
    (transferred != null && (created == null || created <= transferred));
}
function contextValue(key: string | undefined, value: string): string | undefined {
  // No arbitrary string is accepted as an enum solely because of its key. The
  // only JSON context vocabulary currently retained is canonical ISO time.
  if (key && dateKeys.has(key) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime()) && date.toISOString() === value) return verbatim(value);
  }
  return undefined;
}
function jsonValue(value: unknown, identity: ExportIdentity, budget: Budget, depth = 0, key?: string, emitVerbatim = false): unknown {
  charge(value, budget, depth);
  if (typeof value === "string") return emitVerbatim ? verbatim(value)
    : exactIdentifier(value, identity) ?? contextValue(key, value) ?? REDACTED;
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return emitVerbatim ? value : REDACTED;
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
        return jsonValue(entry.value, identity, budget, depth + 1, undefined, emitVerbatim);
      });
    }
    const entries = Object.entries(props).map(([rawKey, entry], index) => {
      // Keys have their own text charge without changing the node-depth contract.
      budget.text += rawKey.length;
      if (budget.text > EXPORT_PROJECTION_LIMITS.totalText) invalid();
      const safeKey = emitVerbatim ? verbatim(rawKey)
        : exactIdentifier(rawKey, identity) ?? (contextKeys.has(rawKey) ? rawKey : `_redacted_${index + 1}`);
      return { key: safeKey, value: jsonValue(entry.value, identity, budget, depth + 1, rawKey, emitVerbatim) };
    });
    return emitVerbatim ? Object.fromEntries(entries.map(({ key, value }) => [key, value])) : { entries };
  } finally {
    budget.seen.delete(value);
  }
}
function budget(): Budget { return { nodes: 0, text: 0, seen: new Set() }; }
export function maskExportJson(value: unknown, identity: ExportIdentity): unknown {
  return jsonValue(value, identitySnapshot(identity), budget());
}

function fieldValue(value: unknown, treatment: FieldTreatment, identity: ExportIdentity, rowNumber: number, limits: Budget): unknown {
  const type = typeof treatment === "string" ? treatment : "kind" in treatment ? treatment.kind : "enum";
  const nullable = type.endsWith("?") || (typeof treatment === "object" && "values" in treatment && treatment.nullable);
  const kind = type.replace(/\?$/, "");
  const emitVerbatim = typeof treatment === "object" && "authored" in treatment && treatment.authored !== "other";
  if (value === null && nullable) return kind === "json" && !emitVerbatim ? REDACTED : null;
  if (kind === "answer") {
    if (value === undefined) invalid();
    return jsonValue(value, identity, limits, 0, undefined, emitVerbatim);
  }
  if (kind === "json" || kind === "strings") {
    if (kind === "strings") {
      if (!Array.isArray(value)) invalid();
      const props = descriptors(value, true);
      if (Object.entries(props).some(([key, entry]) => key !== "length" && typeof entry.value !== "string")) invalid();
    }
    return jsonValue(value, identity, limits, 0, undefined, emitVerbatim);
  }
  if (kind === "enum" && typeof treatment === "object" && "values" in treatment) {
    if (typeof value !== "string") invalid();
    const known = treatment.values.includes(value);
    if (!known && treatment.unknown !== "redact") invalid();
    const emitted = known ? verbatim(value) : REDACTED;
    charge(emitted, limits, 0);
    return emitted;
  }
  // Oversize or prefix-shaped scalar prose contributes only its emitted marker to the text budget.
  if (kind === "text" && typeof value === "string" &&
      (value.length > EXPORT_PROJECTION_LIMITS.text || isSealedJsonField(value))) {
    charge(REDACTED, limits, 0);
    return REDACTED;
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
  if (kind === "email") return emailValueMatches(normalizeSubjectEmail(value), identity.emails) ? verbatim(normalizeSubjectEmail(value)) : REDACTED;
  if (kind === "phone") {
    const phone = matchingPhone(value, identity, true);
    return phone === undefined ? REDACTED : verbatim(phoneDigits(phone));
  }
  if (kind === "text") {
    if (emitVerbatim) return verbatim(value);
    return exactIdentifier(value, identity) ?? REDACTED;
  }
  return invalid();
}

/** Project an already authorized row; no discovery, identity expansion, or source writes.
 * Callers must supply a stable 1-based ordinal within each model/export; this
 * helper does not sort rows or verify that ordinals are unique. Provenance must
 * reflect the selector that authorized this row and actual parent transfer time;
 * a parent must itself be owned by email or Clerk id. This helper does not query ownership.
 */
export function projectExportRow(model: string, row: Record<string, unknown>, identity: ExportIdentity, rowNumber: number, provenance: ExportProvenance): Record<string, unknown> {
  const restricted = restrictOwnership(provenance);
  const policy = EXPORT_POLICIES.find(item => item.model === model);
  if (!policy || !Number.isSafeInteger(rowNumber) || rowNumber < 1 || !row || typeof row !== "object") invalid();
  // Frozen catalog policies are validated once when their module loads.
  if (provenance.by === "email" && !Object.values(policy.fields).some(field => field === "email" || field === "email?")) invalid();
  const fixed = identitySnapshot(identity);
  const props = descriptors(row);
  if (policy.exportFields.some(field => !Object.hasOwn(props, field))) invalid();
  if (Object.hasOwn(props, "createdAt") &&
      (provenance.rowCreatedAt == null || !(props.createdAt.value instanceof Date) ||
       props.createdAt.value.getTime() !== provenance.rowCreatedAt.getTime())) invalid();
  const partyMatches = (field: string) => typeof props[field]?.value === "string" &&
    emailValueMatches(normalizeSubjectEmail(props[field]!.value), fixed.emails);
  if (model === "CommunityPartnerOrganizer" && !partyMatches("email")) invalid();
  if (model === "TicketOrder" && !partyMatches("purchaserEmail") && !partyMatches("billingEmail")) invalid();
  const pass = model === "SponsorCompTicket";
  const assigned = pass && partyMatches("assigneeEmail");
  if (pass && !assigned && !partyMatches("claimedByEmail")) invalid();
  const limits = budget();
  return Object.fromEntries(policy.exportFields.map(field => {
    // A claimant must not learn whether another recipient exists, has a name or was sent a link.
    if (pass && !assigned) {
      if (field === "lastSentAt") return [field, null];
      if (field === "assigneeName") return [field, REDACTED];
      // Keep non-null email values on the validated email projection path.
      if (field === "assigneeEmail" && props[field]!.value === null) return [field, REDACTED];
    }
    const declared = policy.fields[field]!;
    // Downgrade before traversal; ambiguous ownership never authorizes prose.
    const authored = typeof declared === "object" && "authored" in declared;
    const treatment = authored && (restricted || (declared.ownerEmailField !== undefined && !partyMatches(declared.ownerEmailField)))
      ? { ...declared, authored: "other" as const } : declared;
    let value = props[field]!.value;
    if (model === 'RegistrationAnswer' && field === 'value') {
      try { value = openRegistrationAnswerValue(value, { registrationId: String(row.registrationId ?? ''), questionId: String(row.questionId ?? '') }); }
      catch { return invalid(); } // Decryption details must never reach an artifact or receipt.
    }
    return [field, fieldValue(value, treatment, fixed, rowNumber, limits)];
  }));
}
