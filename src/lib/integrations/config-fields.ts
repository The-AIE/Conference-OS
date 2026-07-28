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
 */
const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|passwd|private[_-]?key|webhook[_-]?url|account[_-]?sid|client[_-]?secret|bearer|credential)/i;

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
