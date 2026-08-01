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
 */
export function getConfigFieldsForIntegration(
  integrationId: string,
): readonly IntegrationConfigField[] {
  return INTEGRATION_CONFIG_FIELDS[integrationId] ?? GENERIC_CONFIG_FIELDS;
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
  const foreignRegistry = KNOWN_FOREIGN_CONFIG_KEYS[integrationId] ?? {};

  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (excludeKeys.has(key) || isSecretLookingConfigKey(key)) continue;

    if (scalarAllowlist.has(key) && isValidScalarConfigValue(value)) {
      preserved[key] = value;
      continue;
    }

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

/** Coerce Prisma Json config into a plain string map for form defaults. */
export function parseStoredIntegrationConfig(
  value: unknown,
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" && entry.trim()) {
      out[key] = entry.trim();
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      out[key] = String(entry);
    }
  }
  return out;
}
