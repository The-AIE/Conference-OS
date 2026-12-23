/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

import { parseCfpSubmissionTags } from "@/lib/esp/cfp-submission-tags";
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
  // Allow Monday board mappings in config while keeping MONDAY_API_TOKEN in the environment.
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
  // Store only Twenty object-name mappings here. Keep TWENTY_API_KEY and TWENTY_BASE_URL in
  // deployment configuration under ADR-002.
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
 * Use Object.hasOwn because integration IDs are unconstrained strings that may collide with
 * inherited names such as constructor. Unknown IDs must receive generic fields rather than a
 * non-array prototype member.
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
 * Reject secret-looking keys case-insensitively, including bare token and token compounds. This
 * defense complements positive config allowlists and must also apply when preserving fields owned
 * by other features.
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
  if (requiredEnv.length === 0) {
    return "Credentials: configured via environment or provider settings (no secret fields on this form)";
  }
  return `Configured via environment: ${requiredEnv.join(", ")}`;
}

/**
 * Return a fresh minimal reconstruction containing only recognized fields, or undefined for an
 * invalid shape. Boolean validation followed by preserving the original object would allow
 * unrelated properties or nested secrets to survive.
 */
type ForeignConfigKeyParser = (value: unknown) => unknown | undefined;

/**
 * Explicitly register structured config owned by other features before preserving it across saves.
 * Drop every unrecognized key rather than relying on a secret-name blocklist that cannot detect
 * secrets hidden in arbitrary nested objects.
 */
const KNOWN_FOREIGN_CONFIG_KEYS: Readonly<
  Record<string, Readonly<Record<string, ForeignConfigKeyParser>>>
> = {
  beehiiv: {
    // Preserve field mappings written by saveBeehiivFieldMappingsAction only after reconstructing each
    // rule from recognized fields. Reject the entire value if any element is malformed.
    fieldMappings: (value) =>
      reconstructPlausibleFieldMappingsArray(value) ?? undefined,
    // Reconstruct newsletter signup routing written by saveBeehiivSignupRoutingAction while preserving
    // other features' shared integration fields.
    signupRouting: (value) => reconstructSignupRoutingConfig(value),
    // Parse CFP submission tags written by saveBeehiivCfpSubmissionTagsAction as an all-string array.
    // Drop malformed values instead of preserving raw input.
    cfpSubmissionTags: (value) => parseCfpSubmissionTags(value),
  },
};

function isValidScalarConfigValue(value: unknown): boolean {
  return (
    (typeof value === "string" && value.trim().length > 0) ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * Preserve only recognized scalar or reconstructed structured config, excluding keys the caller
 * will freshly write so unrelated feature saves do not erase each other's data. Drop unknown and
 * secret-looking names even if registered, and spread preserved values before the fresh write.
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

    // Require an own-property parser entry for each stored key. Otherwise constructor or other
    // inherited names could bypass the closed registry or crash parsing.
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
 * Read scalar config through the integration's allowlist and reject secret-looking keys regardless
 * of membership. Apply this defense again on reads so manual edits or future unsafe writers cannot
 * leak secrets into client props or adapter configuration.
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
 * Build maps with Object.fromEntries so unconstrained keys such as __proto__ become own properties
 * without mutating the prototype or disappearing. Keep a normal object prototype because React
 * Server Component serialization rejects null-prototype objects passed to client components.
 */
export function buildKeyedMap<Row, Value>(
  rows: readonly Row[],
  keyFn: (row: Row) => string,
  valueFn: (row: Row) => Value,
): Record<string, Value> {
  return Object.fromEntries(rows.map((row) => [keyFn(row), valueFn(row)]));
}
