/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe registry of non-secret per-event integration config fields.
 *
 * Secrets (API keys, tokens, SIDs used as credentials) stay in deployment env
 * and are never rendered as inputs or persisted to EventIntegration.config.
 *
 * Adding a future integration's fields is a one-place change here; unknown
 * integration ids automatically fall back to GENERIC_CONFIG_FIELDS.
 */

import { reconstructPlausibleFieldMappingsArray } from "@/lib/esp/field-mapping";
import { reconstructSignupRoutingConfig } from "@/lib/esp/signup-routing";

export type IntegrationConfigFieldType = "text" | "email" | "tel";

export interface IntegrationConfigField {
  key: string;
  label: string;
  type?: IntegrationConfigFieldType;
  placeholder?: string;
  helpText?: string;
  autoComplete?: string;
}

/** Catalog keys that have a dedicated config form. Unknown ids use generic. */
export const INTEGRATION_CONFIG_FIELDS: Readonly<
  Record<string, readonly IntegrationConfigField[]>
> = {
  resend: [
    {
      key: "fromEmail",
      label: "From email",
      type: "email",
      placeholder: "events@example.com",
      helpText: "Default From address for transactional and organizer email.",
      autoComplete: "email",
    },
    {
      key: "fromName",
      label: "From name",
      type: "text",
      placeholder: "ConferenceOS Events",
      helpText: "Display name shown beside the From address.",
    },
    {
      key: "replyTo",
      label: "Reply-to (default / attendee)",
      type: "email",
      placeholder: "hello@example.com",
      helpText:
        "Default reply-to for attendees and any role without a specific mapping.",
      autoComplete: "email",
    },
    {
      key: "replyToVendor",
      label: "Reply-to (vendor)",
      type: "email",
      placeholder: "vendors@example.com",
      helpText: "Optional reply-to for vendor / exhibitor ticket holders.",
      autoComplete: "email",
    },
    {
      key: "replyToVolunteer",
      label: "Reply-to (volunteer)",
      type: "email",
      placeholder: "volunteers@example.com",
      helpText: "Optional reply-to for volunteer ticket holders.",
      autoComplete: "email",
    },
    {
      key: "replyToSpeakerGuest",
      label: "Reply-to (speaker guest)",
      type: "email",
      placeholder: "speakers@example.com",
      helpText: "Optional reply-to for speaker-guest ticket holders.",
      autoComplete: "email",
    },
  ],
  twilio: [
    {
      key: "fromNumberOrService",
      label: "From number / messaging service label",
      type: "text",
      placeholder: "+15551234567 or Messaging Service",
      helpText:
        "Human-readable label for the sender used on this event. Credentials stay in environment variables.",
    },
    {
      key: "defaultSenderName",
      label: "Default sender name",
      type: "text",
      placeholder: "Conference team",
      helpText: "Optional friendly name shown in organizer UI for this sender.",
    },
  ],
  // Monday.com CRM (#47): board mapping only. MONDAY_API_TOKEN stays in env.
  monday: [
    {
      key: "boardId",
      label: "Default board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Monday.com board used when a record-type-specific board is not set. Find it in the board URL.",
    },
    {
      key: "registrationsBoardId",
      label: "Registrations board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Optional board for registration / contact pushes. Falls back to the default board.",
    },
    {
      key: "sponsorsBoardId",
      label: "Sponsors board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Optional board for sponsor / deal pushes. Falls back to the default board.",
    },
  ],
  // Twenty CRM export valve (#881): object name mapping only.
  // TWENTY_API_KEY + TWENTY_BASE_URL stay in deployment env (Tier C decision
  // pending for per-event encrypted storage — see ADR-002).
  twenty: [
    {
      key: "peopleObjectName",
      label: "People / registrations object",
      type: "text",
      placeholder: "people",
      helpText:
        "Twenty object plural name for registration exports (default: people). Custom objects are provisioned via Metadata API when missing.",
    },
    {
      key: "companiesObjectName",
      label: "Companies / sponsors object",
      type: "text",
      placeholder: "companies",
      helpText:
        "Twenty object plural name for sponsor exports (default: companies).",
    },
    {
      key: "objectName",
      label: "Default object (fallback)",
      type: "text",
      placeholder: "people",
      helpText:
        "Optional fallback object plural when a record-type-specific name is not set.",
    },
  ],
  // Luma checkout path (#781): non-secret event/calendar ids only.
  // LUMA_API_KEY stays in deployment env (calendar key, 200 req/min).
  luma: [
    {
      key: "lumaEventId",
      label: "Luma event ID",
      type: "text",
      placeholder: "evt-…",
      helpText:
        "Luma event id for this ConferenceOS event (usually starts with evt-). Find it in the Luma event URL or API. The calendar API key stays in LUMA_API_KEY.",
    },
    {
      key: "lumaCalendarId",
      label: "Luma calendar ID",
      type: "text",
      placeholder: "cal-…",
      helpText:
        "Optional calendar id when you manage multiple Luma calendars. Leave blank if the deployment key is already scoped to the right calendar.",
    },
  ],
};

/** Fallback fields for integrations without a dedicated form. */
export const GENERIC_CONFIG_FIELDS: readonly IntegrationConfigField[] = [
  {
    key: "notes",
    label: "Notes / label",
    type: "text",
    placeholder: "Optional organizer note for this integration",
    helpText:
      "Non-secret label or note for this event. Credentials are configured via environment variables.",
  },
];

/**
 * Resolve editable fields for an integration. Unknown ids get the generic
 * notes field so every future catalog entry always has a way to engage.
 *
 * `Object.hasOwn` (not a plain bracket lookup) matters here: `integrationId`
 * is an unconstrained `EventIntegration.integrationId` string with no enum
 * constraint at the schema level, so a value like `"constructor"` or
 * `"toString"` would otherwise resolve to an INHERITED `Object.prototype`
 * member (e.g. the `Object` constructor function itself) instead of
 * `undefined` — and the caller's `?? GENERIC_CONFIG_FIELDS` fallback never
 * triggers for a non-nullish value, so a `.map()` a few lines up the call
 * stack would throw on that inherited, non-array value. Found by cross-
 * vendor review (#988 PR #1012, round 1) after this function became
 * reachable from a manually-corrupted or future-writer row on the read
 * path this PR added, not just the previously-existing write-time check.
 */
export function getConfigFieldsForIntegration(
  integrationId: string,
): readonly IntegrationConfigField[] {
  return Object.hasOwn(INTEGRATION_CONFIG_FIELDS, integrationId)
    ? INTEGRATION_CONFIG_FIELDS[integrationId]
    : GENERIC_CONFIG_FIELDS;
}

/** Allowlisted config keys for a given integration id (from the field registry). */
export function getAllowlistedConfigKeys(integrationId: string): ReadonlySet<string> {
  return new Set(
    getConfigFieldsForIntegration(integrationId).map((field) => field.key),
  );
}

/**
 * Keys that look like secrets and must never be persisted, even if somehow
 * present on a smuggled payload. Checked case-insensitively against the
 * full key and common substrings.
 *
 * Includes a bare `token` match (#80 code review round 4): the original
 * pattern only caught specific compounds (authToken, accessToken,
 * refreshToken), missing "token" on its own and other common compounds
 * like apiToken/sessionToken/idToken that don't share one of those exact
 * prefixes. This gap was always latent here, but `sanitizeIntegrationConfig`
 * (the original, sole caller) also independently requires allowlist
 * membership, so a bare "token"/"apiToken" key was already rejected there
 * regardless of this pattern. `partitionExistingConfig` (#80) is a NEW
 * caller that intentionally preserves non-allowlisted ("foreign") keys —
 * this pattern is its ONLY defense for those, so the gap became directly
 * exploitable through it specifically. Reproduced and confirmed by Codex.
 */
const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|webhook[_-]?url|account[_-]?sid|client[_-]?secret|bearer|credential)/i;

export function isSecretLookingConfigKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export interface SanitizeIntegrationConfigResult {
  /** Only allowlisted non-secret string values, trimmed. Empty strings omitted. */
  config: Record<string, string>;
  /** Keys that were present but rejected (secret-looking or not allowlisted). */
  rejectedKeys: string[];
}

/**
 * Strip secret-looking and non-allowlisted keys; coerce values to trimmed
 * strings. This is the single choke point before EventIntegration.config writes.
 */
export function sanitizeIntegrationConfig(
  integrationId: string,
  raw: Record<string, unknown> | null | undefined,
): SanitizeIntegrationConfigResult {
  const allowlist = getAllowlistedConfigKeys(integrationId);
  const config: Record<string, string> = {};
  const rejectedKeys: string[] = [];

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config, rejectedKeys };
  }

  for (const [key, value] of Object.entries(raw)) {
    if (isSecretLookingConfigKey(key) || !allowlist.has(key)) {
      rejectedKeys.push(key);
      continue;
    }
    if (value === null || value === undefined) continue;
    if (typeof value !== "string" && typeof value !== "number") {
      rejectedKeys.push(key);
      continue;
    }
    const trimmed = String(value).trim();
    if (!trimmed) continue;
    config[key] = trimmed;
  }

  rejectedKeys.sort();
  return { config, rejectedKeys };
}

/**
 * Read-only env status copy for the configure modal. Never includes secret
 * values — only variable names / high-level credential labels.
 */
export function getIntegrationEnvStatusMessage(
  integrationId: string,
  requiredEnv: readonly string[] = [],
): string {
  if (integrationId === "resend") {
    return "API key: provided via environment (RESEND_API_KEY)";
  }
  if (integrationId === "twilio") {
    return "Account SID / Auth Token: provided via environment";
  }
  if (integrationId === "monday") {
    return "API token: provided via environment (MONDAY_API_TOKEN). Never store the token here.";
  }
  if (integrationId === "twenty") {
    return "API key / base URL: provided via environment (TWENTY_API_KEY, TWENTY_BASE_URL). Never store the key here. Rate limit: 100 requests/minute; batch max 60.";
  }
  if (integrationId === "luma") {
    return "Calendar API key: provided via environment (LUMA_API_KEY). Never store the key here. Rate limit: 200 requests/minute per calendar.";
  }
  if (requiredEnv.length === 0) {
    return "Credentials: configured via environment or provider settings (no secret fields on this form)";
  }
  return `Configured via environment: ${requiredEnv.join(", ")}`;
}

/**
 * A "canonicalize" parser, not a boolean predicate (#80 code review
 * round 7): returns a FRESH, minimal reconstruction of `value` containing
 * only the fields this codebase actually recognizes, or `undefined` if
 * `value` isn't the expected shape at all. A boolean-returning validator
 * that then preserves the ORIGINAL input verbatim is a bypass waiting to
 * happen — round 6 closed "an array of arbitrary objects" (the outer
 * shape passed, contents didn't matter), and round 7 found even a
 * per-element boolean shape-check still let an EXTRA, unrelated property
 * ride along on an otherwise-valid element, since "has all the required
 * fields, correctly typed" doesn't mean "has ONLY those fields." Parse-
 * and-reconstruct closes the whole class: nothing not explicitly copied
 * into the fresh object can ever survive, no matter what else the input
 * carried.
 */
type ForeignConfigKeyParser = (value: unknown) => unknown | undefined;

/**
 * Explicit, POSITIVE registry of "foreign" EventIntegration.config keys —
 * keys some OTHER feature/action legitimately writes onto a row whose
 * scalar fields are primarily owned by a different integration id's
 * generic config form. Add an entry here the moment a new feature starts
 * writing structured (non-scalar, or otherwise not describable by
 * `INTEGRATION_CONFIG_FIELDS`) data onto an existing EventIntegration row.
 *
 * Deliberately a closed allowlist, not a blocklist (#80 code review round
 * 5, replacing an earlier "preserve everything except secret-looking"
 * design): a blocklist can only ever catch secret NAMES it happens to
 * recognize, and a naive blocklist checks the top-level key only — a
 * secret nested inside an unrecognized wrapper object
 * (`{ settings: { databaseUrl: "..." } }`) sails through untouched
 * either way. A positive allowlist closes the whole class at once: any
 * key not explicitly listed here (or in `INTEGRATION_CONFIG_FIELDS`, this
 * integration id's own SCALAR allowlist) is always dropped, full stop, no
 * matter what it's named or what it contains.
 */
const KNOWN_FOREIGN_CONFIG_KEYS: Readonly<
  Record<string, Readonly<Record<string, ForeignConfigKeyParser>>>
> = {
  beehiiv: {
    // #80: the configurable field-mapping engine's rules, written by
    // src/app/(admin)/organizer/events/[slug]/esp/actions.ts's
    // saveBeehiivFieldMappingsAction — a different action than this
    // integration id's own generic config form. Returns a freshly
    // reconstructed array (every element rebuilt from only its known
    // fields — see reconstructPlausibleFieldMappingsArray's own doc
    // comment for the round 6 and 7 bypasses this closes), or
    // `null` (falsy) if anything doesn't fit.
    fieldMappings: (value) =>
      reconstructPlausibleFieldMappingsArray(value) ?? undefined,
    // #79: the newsletter-box → Beehiiv-signup-flow routing choice,
    // written by the SAME esp/actions.ts file's
    // saveBeehiivSignupRoutingAction — a third action sharing this
    // integration row alongside the ESP-config form and the field-mapping
    // engine above. Same reconstruct-not-preserve discipline.
    signupRouting: (value) => reconstructSignupRoutingConfig(value),
  },
};

function isValidScalarConfigValue(value: unknown): boolean {
  return (
    (typeof value === "string" && value.trim().length > 0) ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * Preserve every EXISTING EventIntegration.config key this codebase
 * explicitly knows is legitimate for `integrationId` — either its own
 * scalar allowlist (`INTEGRATION_CONFIG_FIELDS`, e.g. Beehiiv's generic
 * `notes`) or its registered foreign structural keys
 * (`KNOWN_FOREIGN_CONFIG_KEYS`, e.g. Beehiiv's `fieldMappings`) — MINUS
 * whatever `excludeKeys` the calling action is about to write itself
 * (so its own fresh value isn't shadowed by a stale preserved one).
 *
 * The caller spreads the result ahead of its own fresh write so a save
 * from one feature's form doesn't wholesale-replace the whole JSON
 * column and silently delete another feature's data (#80 code review).
 * This is a POSITIVE allowlist across both known-legitimate sources —
 * any key not recognized by either is always dropped, and a
 * secret-looking KEY NAME is dropped even if it happens to be
 * registered (deliberately redundant defense-in-depth, since every
 * entry in this file's own registries is one this codebase controls,
 * never attacker-named — kept because this column's own doc comment
 * promises it will "never accept or store API keys/tokens"
 * unconditionally, not only when the key came from an expected source).
 */
export function preserveKnownConfigKeys(
  existingConfigRaw: unknown,
  integrationId: string,
  excludeKeys: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  if (
    !existingConfigRaw ||
    typeof existingConfigRaw !== "object" ||
    Array.isArray(existingConfigRaw)
  ) {
    return {};
  }

  const existing = existingConfigRaw as Record<string, unknown>;
  const scalarAllowlist = getAllowlistedConfigKeys(integrationId);
  // Own-property guard (same reason as getConfigFieldsForIntegration()
  // above): `integrationId` is unconstrained, so a bare bracket lookup on
  // KNOWN_FOREIGN_CONFIG_KEYS for e.g. "constructor" would resolve to an
  // inherited Object.prototype member instead of undefined.
  const foreignRegistry = Object.hasOwn(KNOWN_FOREIGN_CONFIG_KEYS, integrationId)
    ? KNOWN_FOREIGN_CONFIG_KEYS[integrationId]
    : {};

  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (excludeKeys.has(key) || isSecretLookingConfigKey(key)) continue;

    if (scalarAllowlist.has(key) && isValidScalarConfigValue(value)) {
      preserved[key] = value;
      continue;
    }

    // Same own-property guard on the per-integration foreign registry
    // itself: `key` here comes straight from the stored JSON's own keys
    // (`Object.entries(existing)`), so it's equally unconstrained. Without
    // this, a stored key like "constructor" or "toString" would resolve to
    // an inherited, CALLABLE Object.prototype member and get treated as a
    // "registered parser" (garbage output, closed-allowlist violation);
    // "hasOwnProperty" or "__proto__" would throw instead (a fail-open ->
    // fail-crash flip, still a real bug). Found by cross-vendor review
    // while auditing #988's sibling lookups (PR #1012 round 2).
    if (!Object.hasOwn(foreignRegistry, key)) continue;
    const parseForeignValue = foreignRegistry[key];
    if (parseForeignValue) {
      const canonical = parseForeignValue(value);
      if (canonical !== undefined) {
        preserved[key] = canonical;
      }
    }
  }
  return preserved;
}

/**
 * Coerce Prisma Json config into a plain string map for form defaults and
 * for any read path (Resend/CRM adapter resolution, the admin inventory
 * page) that needs the saved values back out.
 *
 * `integrationId` is REQUIRED (#988) and enforced with the same defense
 * -in-depth this file's own write-side choke point (`sanitizeIntegrationConfig`)
 * already applies: a key is dropped if it's secret-looking (regardless of
 * allowlist membership) OR not on that integration's own allowlist. Nothing
 * in this codebase is known to currently write a secret-looking key into
 * `EventIntegration.config` via the scalar admin config form — that path
 * always goes through `sanitizeIntegrationConfig`. Other, structured
 * feature-specific writers (ESP field-mapping actions, support-desk
 * actions) use their own canonicalization rather than this exact function,
 * and were independently checked to not persist secret-looking scalars
 * either — but this read-side function carried
 * no such guarantee of its own, so a bug elsewhere, a manual DB edit, or a
 * future write path that forgets to sanitize would have had this function
 * echo it straight back, including to a client component's props
 * (`integrations/page.tsx`) that crosses the server→client boundary.
 */
export function parseStoredIntegrationConfig(
  value: unknown,
  integrationId: string,
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const allowlist = getAllowlistedConfigKeys(integrationId);
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSecretLookingConfigKey(key) || !allowlist.has(key)) continue;
    if (typeof entry === "string" && entry.trim()) {
      out[key] = entry.trim();
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      out[key] = String(entry);
    }
  }
  return out;
}

/**
 * Build a plain object keyed by each row's own key — safe against a
 * prototype-collision key name (e.g. `"__proto__"`, `"constructor"`) that
 * an unconstrained DB string like `EventIntegration.integrationId` could
 * carry. A `{}` literal plus a bracket-assignment loop
 * (`map[row.someUnconstrainedField] = value`) is NOT safe for this: a
 * `"__proto__"` key hits the inherited `Object.prototype.__proto__`
 * accessor instead of creating an own property — for an object value this
 * repoints the whole map's prototype chain (letting one row's data leak
 * out under every other lookup key that isn't its own property); for a
 * scalar value the accessor silently no-ops instead, dropping that row.
 * `Object.create(null)` looks like the fix but ISN'T one here: this
 * codebase's installed React/Next version's RSC flight serializer
 * explicitly rejects a null-prototype object as Client Component props
 * ("Classes or null prototypes are not supported"), so a null-proto map
 * would crash the render the moment it's passed as a prop, regardless of
 * whether any row's key actually collided. `Object.fromEntries()` is safe
 * on both counts: it builds a normal `Object.prototype`-based object via
 * `CreateDataProperty` (not `[[Set]]`/bracket assignment), so a
 * `"__proto__"`-named row becomes a genuine own property AND the result
 * still passes the serializer's plain-object check. Same reasoning
 * `reconstructPlausibleRule()` (src/lib/esp/field-mapping.ts) already
 * documents for the identical class of write. Found by cross-vendor
 * review auditing #988's own unconstrained-integrationId threat model for
 * the render path that consumes `parseStoredIntegrationConfig()`'s output
 * (PR #1012, rounds 2-3 — round 2's first attempted fix used
 * `Object.create(null)` and was itself caught wrong by round 3).
 */
export function buildKeyedMap<Row, Value>(
  rows: readonly Row[],
  keyFn: (row: Row) => string,
  valueFn: (row: Row) => Value,
): Record<string, Value> {
  return Object.fromEntries(rows.map((row) => [keyFn(row), valueFn(row)]));
}
