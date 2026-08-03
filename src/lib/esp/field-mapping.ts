/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Configurable ConferenceOS → Beehiiv field-mapping engine (#80, backlog
 * B39). Lets an organizer decide which extra ConferenceOS fields (ticket
 * type, checked-in status, per-event custom registration question answers)
 * sync outward as Beehiiv subscriber custom fields, instead of the
 * previously hardcoded organization/jobTitle/eventSlug set baked into each
 * ESP provider (src/lib/esp/providers/*.ts, untouched by this file).
 *
 * Deliberately NOT `server-only`: every export here is a pure data
 * transform with no DB/env access, so the same code can drive a live
 * client-side mapping preview (see the field-mapping editor component)
 * without pulling server-only modules into the client bundle.
 *
 * Scope notes (read before extending):
 * - Only outbound ("push") sync is implemented. A `direction` field
 *   (push/pull/both) is part of B39's own design but nothing in this repo
 *   pulls data FROM Beehiiv back into a Registration today — adding that
 *   selector to the UI would advertise a capability that doesn't exist.
 *   Every mapping rule here is push-only; extending to pull is a distinct,
 *   larger change (an inbound sync path) left for a future issue.
 * - Only two transforms are supported: `copy` (stringify the source value
 *   verbatim) and `mapValues` (substitute via an explicit lookup table,
 *   e.g. a SELECT question's raw option string → a cleaner Beehiiv tag).
 *   Multi-field `concat` (also named in B39's "e.g. concat, map values")
 *   is NOT implemented — every rule here has exactly one source field: no
 *   part of this codebase's mapping storage or UI supports selecting more
 *   than one source per row. Left as a documented future extension.
 * - Guardrail (B39's own "only map fields the attendee consented to
 *   share" — B8, the per-channel/per-category opt-in system that guardrail
 *   is really asking for, doesn't exist in this repo yet): the source-field
 *   catalog intentionally excludes email, phone, SMS-consent state, payment
 *   fields, and every other PII field already sent unconditionally by the
 *   provider layer (email/first/last name) or never sent at all — that
 *   part IS structurally enforced (STATIC_SOURCE_FIELDS is a closed list;
 *   there is no code path to map an arbitrary Registration column).
 *   DECIDED (Mark, 2026-08-03 — see issue #989): a custom registration
 *   question's ANSWER is attendee-submitted free text (TEXT/TEXTAREA/
 *   SELECT/etc.), chosen by the organizer to ask but typed by the
 *   attendee, and can contain sensitive content (health/dietary/
 *   accessibility needs, anything). Organizer authorship of the QUESTION
 *   is not attendee consent to disclose the ANSWER to a third party
 *   (Beehiiv). Rather than building B8-style per-question consent
 *   infrastructure, the decision is to keep this permanently restricted
 *   to the static, structured fields below — question answers are simply
 *   never eligible for Beehiiv sync. This is not a temporary placeholder
 *   awaiting a future consent system; it's the final policy. See
 *   CUSTOM_QUESTION_MAPPING_ENABLED below.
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
 * Every ESP provider's addContact()/updateContact() (see
 * src/lib/esp/providers/*.ts) unconditionally sends these three Beehiiv
 * custom-field keys under fixed names, spread AFTER the caller-supplied
 * customFields object — so a mapping rule targeting one of these would
 * silently win the "last write" and override the hardcoded value with no
 * visible indication of which source produced the final synced value.
 * Reserved so that footgun can't be configured at all (#80 code review).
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
 * Permanently disabled (Mark, 2026-08-03 — issue #989). A custom
 * registration question's ANSWER is attendee-submitted free text the
 * organizer chose to ask but did not write, and can contain sensitive
 * content (health/dietary/accessibility needs, anything). Organizer
 * authorship of the QUESTION is not attendee consent to disclose the
 * ANSWER to a third party (Beehiiv).
 *
 * The decision is to keep this off permanently rather than build B8-style
 * per-question consent infrastructure: only the fixed set of
 * ConferenceOS source fields already vetted as safe (ticket type,
 * checked-in status — see STATIC_SOURCE_FIELDS) may ever be mapped to an
 * organizer-chosen Beehiiv custom field — never free-text question
 * answers. This is not a placeholder awaiting a future flip.
 *
 * The separate "Registration Answers" CSV export
 * (`src/lib/reports/definitions/registration-answers.runner.ts`) DOES
 * still export the raw free-text answers, admin-role-gated with an
 * advisory PII banner — deliberately left as-is (issue #989's resolution):
 * it's an internal, admin-only operational tool organizers rely on for
 * their own event logistics (e.g. seeing dietary/accessibility needs to
 * actually accommodate attendees), not a sync to a third-party platform
 * with no legitimate need to know that content. The two vectors are
 * different in kind, not just degree, so they're held to different bars.
 *
 * Every production call site gates on this flag and passes an empty
 * question list, so only the static fields below (ticket type,
 * checked-in status) are ever offered. The full question-answer plumbing
 * (`buildSourceData`'s answer flattening, `applyFieldMapping`, the
 * editor's per-question rows) stays fully built and unit-tested in case
 * a future, materially different feature needs it — but Beehiiv sync
 * itself will never use it.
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
 * Apply configured mapping rules to one registration's source data,
 * producing the extra Beehiiv custom_fields to sync. Rules are applied in
 * array order; a later rule targeting the same key overwrites an earlier
 * one (documented last-write-wins, matching normal JS object-literal
 * semantics used elsewhere in this codebase). Rules whose source field is
 * absent from `sourceData` (e.g. the question was deleted after the
 * mapping was configured) are silently skipped — fail-safe, never throws.
 * mapValues lookups use `Object.hasOwn` rather than plain `[rawValue]`
 * indexing: an attendee-controlled answer that happens to equal
 * "toString"/"constructor"/etc. would otherwise resolve an INHERITED
 * `Object.prototype` member instead of `undefined`, which is truthy and
 * so bypasses the `?? rawValue` fallback, crashing the next line's
 * `.slice()` call on a non-string (#80 code review, reproduced).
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
 * Structural-only RECONSTRUCTION of one candidate rule — everything
 * `parseStoredRule` checks EXCEPT `source` membership in a live,
 * event-specific catalog (which needs a DB read this function's callers
 * don't have). Returns a FRESH object built from only the expected
 * fields (never the original input's identity/extra properties) or
 * `null` if the input isn't rule-shaped.
 *
 * Used where a caller needs to know "is this well-formed
 * FieldMappingRule-shaped data, and if so give me a clean copy" without
 * event context — specifically `src/lib/integrations/config-fields.ts`'s
 * `KNOWN_FOREIGN_CONFIG_KEYS` registry, whose job is exactly "preserve
 * this value if it's genuinely fieldMappings-shaped data, not some
 * other object smuggled in under that key name."
 *
 * Round 6: a bare `Array.isArray()` check let an array of ARBITRARY
 * objects (e.g. one containing a nested secret) through unchanged once
 * the outer array check passed. Round 7: a boolean-returning shape
 * check that then preserved the ORIGINAL input verbatim still let an
 * extra, unrelated property ride along on an otherwise-valid rule (e.g.
 * `{ id, source, target, transform: "copy", settings: {...} }` — every
 * REQUIRED field present and correctly typed, so the boolean check
 * passed, but the object also carried a `settings` key nothing here
 * ever asked for), and let a `valueMap` survive on a `transform: "copy"`
 * rule (which has no legitimate use for one). RECONSTRUCTING a fresh
 * object with only the fields a given transform actually has closes
 * both: nothing not explicitly copied here can ever survive.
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
