/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep field mapping pure and push-only, with one static structured source per rule and only copy
 * or mapValues transforms; expose neither inbound sync nor multi-field concatenation. Permanently
 * exclude custom-question answers because organizer authorship does not constitute attendee consent
 * to disclose potentially sensitive free text, and keep the source catalog closed to arbitrary
 * registration columns, contact details, SMS consent, and payment fields.
 */

export type FieldMappingTransform = "copy" | "mapValues";

/** Maximum stored rules per event — bounds config size and UI complexity. */
export const MAX_FIELD_MAPPINGS = 25;

/** Maximum entries in a single rule's value-substitution table. */
export const MAX_VALUE_MAP_ENTRIES = 50;

/** Maximum length of a single mapped/substituted string value. */
const MAX_VALUE_LENGTH = 500;

/**
 * Beehiiv custom-field-key-safe pattern: must start with a letter, ASCII
 * letters/digits/underscore only, capped length. Deliberately conservative
 * — Beehiiv's own key rules aren't publicly documented in detail, so this
 * mirrors typical custom-field-key conventions (snake_case identifiers)
 * rather than accepting arbitrary text.
 */
const TARGET_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

/**
 * Reserve the provider-owned organization, job_title, and event_slug targets. Configurable mappings
 * must not collide with fixed provider fields and make their final source depend on object spread
 * order.
 */
const RESERVED_TARGET_KEYS: ReadonlySet<string> = new Set([
  "organization",
  "job_title",
  "event_slug",
]);

/** Registration-answer-derived source keys use this prefix + questionId. */
const QUESTION_SOURCE_PREFIX = "question:";

export interface FieldMappingRule {
  /** Stable row id (for UI list keys / stable ordering) — not sent to Beehiiv. */
  id: string;
  /** A key from the event's source-field catalog (see buildSourceFieldCatalog). */
  source: string;
  /** The Beehiiv custom-field key this rule writes to. */
  target: string;
  transform: FieldMappingTransform;
  /** Required and non-empty only when transform === "mapValues". */
  valueMap?: Record<string, string>;
}

export interface SourceFieldDescriptor {
  key: string;
  label: string;
  kind: "static" | "question";
}

/**
 * Fields always available regardless of an event's custom registration
 * questions. Deliberately excludes organization/jobTitle/eventSlug — those
 * are already unconditionally sent by every ESP provider's addContact()
 * under fixed key names; remapping them here would silently duplicate
 * data under two different Beehiiv custom-field keys with no way for the
 * organizer to tell which one "wins" without reading this file's source.
 */
export const STATIC_SOURCE_FIELDS: readonly SourceFieldDescriptor[] = [
  { key: "ticketTypeName", label: "Ticket type", kind: "static" },
  { key: "checkedIn", label: "Checked in", kind: "static" },
];

export interface RegistrationQuestionSummary {
  id: string;
  label: string;
}

/**
 * Permanently disable Beehiiv mapping of question answers because attendee-submitted text may
 * contain sensitive needs and organizer authorship is not disclosure consent; production callers
 * must pass no questions, even though generic plumbing remains testable. The separate
 * administrator-only Registration Answers CSV supports internal event logistics with a PII advisory
 * and does not justify third-party synchronization.
 */
export const CUSTOM_QUESTION_MAPPING_ENABLED = false;

/**
 * Combine the static catalog with an event's own active custom
 * registration questions. Callers (server actions / the sync path) supply
 * `questions` freshly from the DB — this function itself does no I/O.
 * Every production call site currently passes `[]` here regardless of
 * what it queried, gated on `CUSTOM_QUESTION_MAPPING_ENABLED` above (see
 * that flag's doc comment — permanently disabled, not a pending flip);
 * this function's own behavior with a non-empty `questions` array is
 * exercised only by tests, which exist so the plumbing stays correct in
 * case a future, materially different feature needs it.
 */
export function buildSourceFieldCatalog(
  questions: readonly RegistrationQuestionSummary[],
): SourceFieldDescriptor[] {
  const questionFields: SourceFieldDescriptor[] = questions.map((q) => ({
    key: `${QUESTION_SOURCE_PREFIX}${q.id}`,
    label: q.label,
    kind: "question",
  }));
  return [...STATIC_SOURCE_FIELDS, ...questionFields];
}

function stringifyAnswerValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

export interface RegistrationSourceInput {
  ticketType: { name: string };
  checkInAt: Date | null;
  answers: readonly { questionId: string; value: unknown }[];
}

/**
 * Build the flat source-data record `applyFieldMapping` reads from, for
 * one registration. Keys match `buildSourceFieldCatalog`'s `key`s exactly.
 */
export function buildSourceData(
  registration: RegistrationSourceInput,
): Record<string, string> {
  const data: Record<string, string> = {
    ticketTypeName: registration.ticketType.name,
    checkedIn: registration.checkInAt ? "true" : "false",
  };
  for (const answer of registration.answers) {
    data[`${QUESTION_SOURCE_PREFIX}${answer.questionId}`] = stringifyAnswerValue(
      answer.value,
    );
  }
  return data;
}

/**
 * Apply mappings in order with later targets winning, skipping absent source values. Use
 * Object.hasOwn for value-map lookups so attacker-controlled names such as constructor cannot
 * resolve inherited prototype members and cause non-string failures.
 */
export function applyFieldMapping(
  sourceData: Readonly<Record<string, string>>,
  mappings: readonly FieldMappingRule[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rule of mappings) {
    const rawValue = sourceData[rule.source];
    if (rawValue === undefined) continue;
    const hasMappedValue =
      rule.transform === "mapValues" &&
      rule.valueMap !== undefined &&
      Object.hasOwn(rule.valueMap, rawValue);
    const value = hasMappedValue ? rule.valueMap![rawValue] : rawValue;
    result[rule.target] = value.slice(0, MAX_VALUE_LENGTH);
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidValueMap(value: unknown): value is Record<string, string> {
  if (!isPlainObject(value)) return false;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > MAX_VALUE_MAP_ENTRIES) {
    return false;
  }
  return entries.every(
    ([k, v]) =>
      typeof k === "string" &&
      k.length > 0 &&
      k.length <= MAX_VALUE_LENGTH &&
      typeof v === "string" &&
      v.length <= MAX_VALUE_LENGTH,
  );
}

/**
 * Defensive parse of a single stored rule. Returns null (never throws) for
 * anything malformed — used when READING previously-saved config, since a
 * future app version, hand edit, or partially-written row must never crash
 * the sync path. Strict validation for WRITES lives in
 * `validateFieldMappingInput` below.
 */
function parseStoredRule(
  raw: unknown,
  allowedSourceKeys: ReadonlySet<string>,
): FieldMappingRule | null {
  if (!isPlainObject(raw)) return null;
  const { id, source, target, transform, valueMap } = raw;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof source !== "string" || !allowedSourceKeys.has(source)) {
    return null;
  }
  if (
    typeof target !== "string" ||
    !TARGET_KEY_PATTERN.test(target) ||
    RESERVED_TARGET_KEYS.has(target)
  ) {
    return null;
  }
  if (transform !== "copy" && transform !== "mapValues") return null;
  if (transform === "mapValues") {
    if (!isValidValueMap(valueMap)) return null;
    return { id, source, target, transform, valueMap };
  }
  return { id, source, target, transform: "copy" };
}

/**
 * Reconstruct only expected fields for the selected transform, rejecting malformed rules without
 * checking membership in a live event catalog. KNOWN_FOREIGN_CONFIG_KEYS must preserve this clean
 * copy rather than the original object so extra properties, nested secrets, or a valueMap on a copy
 * rule cannot survive.
 */
function reconstructPlausibleRule(raw: unknown): FieldMappingRule | null {
  if (!isPlainObject(raw)) return null;
  const { id, source, target, transform, valueMap } = raw;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof source !== "string" || source.length === 0) return null;
  if (
    typeof target !== "string" ||
    !TARGET_KEY_PATTERN.test(target) ||
    RESERVED_TARGET_KEYS.has(target)
  ) {
    return null;
  }
  if (transform !== "copy" && transform !== "mapValues") return null;

  if (transform === "mapValues") {
    if (!isValidValueMap(valueMap)) return null;
    // Object.fromEntries uses CreateDataPropertyOrThrow internally, NOT
    // ordinary [[Set]] — unlike `obj[key] = value` bracket assignment,
    // it's immune to a key literally named "__proto__" hitting
    // Object.prototype's exotic accessor setter instead of becoming a
    // genuine own property (the same class of bug fixed in the editor's
    // own textToValueMap, below).
    const cleanValueMap = Object.fromEntries(
      Object.entries(valueMap as Record<string, string>),
    );
    return { id, source, target, transform, valueMap: cleanValueMap };
  }

  // A `copy` rule has exactly these 4 fields. Anything else the input
  // carried (an extra property, or a `valueMap` a `copy` rule has no
  // use for) is dropped by constructing a fresh object with only what
  // a `copy` rule actually has.
  return { id, source, target, transform: "copy" };
}

/**
 * Reconstruct a whole stored `fieldMappings` array into fresh,
 * canonical `FieldMappingRule` objects, or return `null` if ANY element
 * isn't rule-shaped or the array exceeds the stored size cap.
 * Deliberately does NOT check `source` against a live event catalog
 * (see `reconstructPlausibleRule`) — that happens separately, with real
 * event context, via `parseStoredFieldMappings` whenever the data is
 * actually READ for use. This is the narrower "safe to preserve during
 * an unrelated config save" reconstruction.
 */
export function reconstructPlausibleFieldMappingsArray(
  raw: unknown,
): FieldMappingRule[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_FIELD_MAPPINGS) return null;
  const reconstructed: FieldMappingRule[] = [];
  for (const entry of raw) {
    const rule = reconstructPlausibleRule(entry);
    if (!rule) return null;
    reconstructed.push(rule);
  }
  return reconstructed;
}

/**
 * Defensive read: parse `EventIntegration.config.fieldMappings` (or any
 * unknown value) into a valid rule list, dropping — never throwing on —
 * anything malformed. `allowedSourceKeys` should be the event's CURRENT
 * source-field catalog (from `buildSourceFieldCatalog`); a rule pointing at
 * a since-deleted custom question is dropped rather than crashing sync.
 */
export function parseStoredFieldMappings(
  raw: unknown,
  allowedSourceKeys: ReadonlySet<string>,
): FieldMappingRule[] {
  if (!Array.isArray(raw)) return [];
  const parsed: FieldMappingRule[] = [];
  for (const entry of raw) {
    const rule = parseStoredRule(entry, allowedSourceKeys);
    if (rule) parsed.push(rule);
    if (parsed.length >= MAX_FIELD_MAPPINGS) break;
  }
  return parsed;
}

export type ValidateFieldMappingInputResult =
  | { ok: true; mappings: FieldMappingRule[] }
  | { ok: false; error: string };

/**
 * Strict validation for a SAVE (organizer-submitted mapping list). Unlike
 * the defensive read path, this rejects the whole save with a specific
 * error rather than silently dropping bad rows — an organizer actively
 * saving deserves to know which row is wrong, not a config that quietly
 * saved fewer rules than they submitted.
 */
export function validateFieldMappingInput(
  raw: unknown,
  allowedSourceKeys: ReadonlySet<string>,
): ValidateFieldMappingInputResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "Field mappings must be a list" };
  }
  if (raw.length > MAX_FIELD_MAPPINGS) {
    return {
      ok: false,
      error: `A maximum of ${MAX_FIELD_MAPPINGS} field mappings is supported`,
    };
  }

  const mappings: FieldMappingRule[] = [];
  const seenTargets = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!isPlainObject(entry)) {
      return { ok: false, error: `Mapping row ${i + 1} is invalid` };
    }
    const { id, source, target, transform, valueMap } = entry;

    if (typeof id !== "string" || id.length === 0) {
      return { ok: false, error: `Mapping row ${i + 1} is missing an id` };
    }
    if (typeof source !== "string" || !allowedSourceKeys.has(source)) {
      return {
        ok: false,
        error: `Mapping row ${i + 1} has an unknown source field`,
      };
    }
    if (typeof target !== "string" || !TARGET_KEY_PATTERN.test(target)) {
      return {
        ok: false,
        error: `Mapping row ${i + 1}'s Beehiiv field name must start with a letter and contain only letters, numbers, and underscores (max 64 characters)`,
      };
    }
    if (RESERVED_TARGET_KEYS.has(target)) {
      return {
        ok: false,
        error: `Mapping row ${i + 1} targets "${target}", which is already sent by every ESP provider and can't be overridden here`,
      };
    }
    if (seenTargets.has(target)) {
      return {
        ok: false,
        error: `Mapping row ${i + 1} targets "${target}", which is already used by an earlier row`,
      };
    }
    seenTargets.add(target);

    if (transform !== "copy" && transform !== "mapValues") {
      return {
        ok: false,
        error: `Mapping row ${i + 1} has an unknown transform`,
      };
    }
    if (transform === "mapValues") {
      if (!isValidValueMap(valueMap)) {
        return {
          ok: false,
          error: `Mapping row ${i + 1}'s value map must be a non-empty object of string-to-string pairs (max ${MAX_VALUE_MAP_ENTRIES} entries)`,
        };
      }
      mappings.push({ id, source, target, transform, valueMap });
    } else {
      mappings.push({ id, source, target, transform: "copy" });
    }
  }

  return { ok: true, mappings };
}
